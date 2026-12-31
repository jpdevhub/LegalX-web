'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { LegalDocument } from '@/lib/documents'
import { govtDutyNote } from '@/lib/documents'
import {
  apiCheckSession, apiGetWallet, openRazorpayCheckout, CheckoutCancelled, type WalletSummary,
} from '@/lib/api'
import {
  apiGetConfig, apiGetServiceLawyers, apiPostOrder, apiVerifyOrderPayment,
  newRequestId, safeLocalStore, type ServiceLawyer,
} from '@/lib/orders'
import {
  classifyVerifyError, clearPendingPayment, clearRequestId, createSubmitGate, formatPaise, getRequestId,
  isAttemptUncertain, loadPendingPayment, markAttemptUncertain, orderCost, placeOrder, savePendingPayment, toLoadState,
  VERIFY_RETRY_DELAYS_MS, getAttemptConsent, setAttemptConsent,
  type LoadState, type PayMethod, type PendingRecord, type VerifyFailure,
} from '@/lib/orderLogic'
import { canLeaveCheckout } from '@/lib/orderRoomLogic'

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

/**
 * Order + pay.
 *
 * What keeps this safe, in one place:
 *  - The price sent as `expectedPricePaise` is the price on screen at the moment
 *    of the click. If the lawyer changed it, the server refuses (409) and we show
 *    the NEW price and wait for a second, deliberate click. We never re-send a
 *    price the person has not seen.
 *  - One purchase attempt = one `clientRequestId`, reused on every retry (see
 *    getRequestId), so a slow or repeated request cannot create a second order.
 *  - The pay button is locked by a synchronous latch, not just React state, so a
 *    double-click cannot fire twice.
 *  - After an answer we could not read, the screen stays on that same order
 *    (same key, same payment method, same notes) — never a different way to pay —
 *    until it is confirmed or the person checks My orders.
 *  - A Razorpay payment is recorded the moment it is captured. If confirming it
 *    with our server then fails, the screen locks on "payment received —
 *    confirming" and offers only a retry of the confirmation; it never offers to
 *    pay again.
 */
export function Checkout({ doc, lawyerId }: { doc: LegalDocument; lawyerId: string }) {
  const router = useRouter()

  const [lawyerState, setLawyerState] = useState<LoadState<ServiceLawyer | null>>({ status: 'loading' })
  const [wallet, setWallet] = useState<WalletSummary | null>(null)
  const [walletError, setWalletError] = useState(false)
  const [windowHours, setWindowHours] = useState<number | null>(null)

  // The price on screen. This — and only this — is what gets sent as expected.
  const [shownPricePaise, setShownPricePaise] = useState<number | null>(null)
  const [priceChange, setPriceChange] = useState<{ from: number; to: number } | null>(null)

  const [payMethod, setPayMethod] = useState<PayMethod>('coins')
  const [notes, setNotes] = useState('')
  // Required, and deliberately not pre-selected: null until the client picks.
  const [consent, setConsent] = useState<boolean | null>(null)

  const [busy, setBusy] = useState(false)
  // From the server. Until it is known the total is not, so the form is not shown.
  const [platformFeePaise, setPlatformFeePaise] = useState(0)
  // The backend release that brought the fee also lets welcome credit pay for documents.
  const [creditCounts, setCreditCounts] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [needsTopUp, setNeedsTopUp] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [signedOut, setSignedOut] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  // Held for a moment after the price changes, so a double-click that began on
  // the old price cannot land on the new "Confirm" button before it is read.
  const [priceLocked, setPriceLocked] = useState(false)

  // Whose attempt this is (keys and captured payments are kept per person).
  const [userId, setUserId] = useState<string | null>(null)

  // A captured Razorpay payment that our server has not confirmed yet.
  const [pending, setPending] = useState<PendingRecord | null>(null)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [confirmKind, setConfirmKind] = useState<VerifyFailure | null>(null)

  const gate = useRef(createSubmitGate())
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const description = `${doc.title} — ${lawyerState.status === 'ok' && lawyerState.data ? lawyerState.data.name : 'your lawyer'}`

  // ── A payment that was captured but not yet confirmed with our server ───────
  // Tries again by itself a few times (a slow server or a flaky connection is the
  // usual reason), but only for failures that are worth retrying.
  const confirmCaptured = useCallback(async (rec: PendingRecord): Promise<string> => {
    for (let i = 0; ; i++) {
      try {
        return (await apiVerifyOrderPayment(rec)).order.id
      } catch (err) {
        if (classifyVerifyError(err) !== 'retry' || i >= VERIFY_RETRY_DELAYS_MS.length || !mounted.current) throw err
        await sleep(VERIFY_RETRY_DELAYS_MS[i])
        if (!mounted.current) throw err
      }
    }
  }, [])

  const finishConfirmed = useCallback((rec: PendingRecord, orderId: string) => {
    router.replace(`/orders/${orderId}?placed=1`)
    // Cleared only now that the order is known, and after the move has started.
    clearPendingPayment(safeLocalStore(), rec.userId)
    clearRequestId(safeLocalStore(), doc.slug, lawyerId, 'razorpay', { userId: rec.userId })
  }, [doc.slug, lawyerId, router])

  const explainConfirmError = (err: unknown) => {
    const kind = classifyVerifyError(err)
    setConfirmKind(kind)
    setConfirmError(
      kind === 'definitive'
        ? `Our server could not match this payment to an order (${(err as Error)?.message || 'no reason given'}). Your money is safe. Please open a support ticket from your account and quote the payment reference below.`
        : kind === 'sign_in'
          ? 'You were signed out. Please sign in again; we will then confirm your payment.'
          : 'We could not confirm the payment yet. It is safe — try again in a moment, or check My orders.',
    )
  }

  const confirmPending = useCallback(async (rec: PendingRecord) => {
    if (!gate.current.tryEnter()) return
    setBusy(true)
    setConfirmError(null)
    setConfirmKind(null)
    try {
      finishConfirmed(rec, await confirmCaptured(rec))
    } catch (err) {
      if (mounted.current) explainConfirmError(err)
    } finally {
      gate.current.leave()
      if (mounted.current) setBusy(false)
    }
  }, [confirmCaptured, finishConfirmed])

  // ── Load: who, which lawyer at what price, what the wallet holds ───────────
  // `attempt` re-runs the whole read. The first run starts from the initial
  // 'loading' state; "Try again" shows the skeleton and then bumps it.
  const [attempt, setAttempt] = useState(0)
  const load = useCallback(() => { setLawyerState({ status: 'loading' }); setAttempt(a => a + 1) }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const session = await apiCheckSession()
      if (cancelled) return
      if (session.status === 'unavailable') {
        setLawyerState({ status: 'error', message: 'The service is temporarily unavailable. You have not been signed out. Please try again in a moment.' })
        return
      }
      if (session.status === 'signed-out') {
        router.replace(`/login?redirect_to=${encodeURIComponent(`/checkout/${doc.slug}?lawyer=${lawyerId}`)}`)
        return
      }
      const me = session.user
      if (me.role !== 'client') { router.replace('/'); return }
      setUserId(me.id)

      // A payment from an earlier visit that was never confirmed: lock the form
      // on it and try to confirm, rather than let the person pay a second time.
      const unconfirmed = loadPendingPayment(safeLocalStore(), me.id)
      if (unconfirmed) { setPending(unconfirmed); void confirmPending(unconfirmed) }

      // An order by coins whose answer was lost: stay on that same order.
      if (isAttemptUncertain(safeLocalStore(), doc.slug, lawyerId, 'coins', { userId: me.id })) {
        setPayMethod('coins')
        setUncertain(true)
        setConsent(getAttemptConsent(safeLocalStore(), doc.slug, lawyerId, 'coins', { userId: me.id }))
        setError('Your last attempt to place this order did not get a clear answer, so it may already exist.')
      }

      const [lawyers, w] = await Promise.all([
        toLoadState(async () => {
          const [res, config] = await Promise.all([apiGetServiceLawyers(doc.slug), apiGetConfig()])
          if (!cancelled) {
            setWindowHours(config.accept_window_hours)
            setPlatformFeePaise(config.order_platform_fee_paise ?? 0)
            setCreditCounts(config.order_platform_fee_paise !== undefined)
          }
          return res.lawyers.find(l => l.slug === lawyerId) ?? null
        }),
        toLoadState(() => apiGetWallet()),
      ])
      if (cancelled) return
      setLawyerState(lawyers)
      if (lawyers.status === 'ok' && lawyers.data) setShownPricePaise(lawyers.data.pricePaise)
      if (w.status === 'ok') { setWallet(w.data); setWalletError(false) } else setWalletError(true)
    })()
    return () => { cancelled = true }
  }, [doc.slug, lawyerId, router, confirmPending, attempt])

  // ── Pay ─────────────────────────────────────────────────────────────────────
  async function handlePay() {
    if (shownPricePaise === null || userId === null || priceLocked) return
    if (!canLeaveCheckout(consent) || consent === null) return
    if (!gate.current.tryEnter()) return // a second click in the same tick is refused here
    setBusy(true)
    setError(null)
    setNotice(null)
    setNeedsTopUp(false)
    setSignedOut(false)

    const store = safeLocalStore()
    const scope = { userId }
    const expected = shownPricePaise
    let navigating = false
    let captured = false

    try {
      const clientRequestId = getRequestId(store, newRequestId, doc.slug, lawyerId, payMethod, scope)
      setAttemptConsent(store, doc.slug, lawyerId, payMethod, consent, scope)
      const result = await placeOrder(apiPostOrder, {
        serviceSlug: doc.slug, lawyerId, payMethod, customerNotes: notes,
        expectedPricePaise: expected, platformFeePaise, clientRequestId, openOfferConsent: consent,
      })

      if (!result.ok) {
        switch (result.kind) {
          case 'price_changed':
            // Show the new figure and make the person decide again. Nothing was charged.
            setPriceChange({ from: expected, to: result.pricePaise })
            setShownPricePaise(result.pricePaise)
            setPriceLocked(true)
            setTimeout(() => { if (mounted.current) setPriceLocked(false) }, 1500)
            return
          case 'insufficient_funds': setNeedsTopUp(true); setError(result.message); return
          case 'not_signed_in': setSignedOut(true); setError(result.message); return
          case 'unknown_outcome':
            // The order may exist. For coins, pin the screen to this exact order.
            if (payMethod === 'coins') markAttemptUncertain(store, doc.slug, lawyerId, 'coins', scope)
            setUncertain(payMethod === 'coins')
            setError(result.message)
            return
          default: setError(result.message); return
        }
      }

      if (result.kind === 'paid') {
        navigating = true
        // replace, not push: Back must not return to a page that can order again.
        router.replace(`/orders/${result.order.id}?placed=1`)
        clearRequestId(store, doc.slug, lawyerId, 'coins', scope)
        return
      }

      // Razorpay: the order row is created by the server only after payment lands.
      await openRazorpayCheckout({
        keyId: result.razorpay.keyId,
        orderId: result.razorpay.orderId,
        amount: result.razorpay.amount,
        currency: result.razorpay.currency,
        description,
        closeOnFailure: true,
        onPaid: async resp => {
          captured = true
          const record: PendingRecord = {
            razorpayOrderId: resp.razorpay_order_id,
            razorpayPaymentId: resp.razorpay_payment_id,
            razorpaySignature: resp.razorpay_signature,
            userId, serviceSlug: doc.slug, lawyerId, savedAt: Date.now(),
          }
          // Written BEFORE asking our server, so a failed call or a closed tab
          // can never leave a paid order with no way to confirm it.
          savePendingPayment(store, record)
          if (mounted.current) setPending(record)
          const orderId = await confirmCaptured(record)
          navigating = true
          finishConfirmed(record, orderId)
        },
      })
    } catch (err) {
      if (captured) {
        // Money has moved; only our confirmation failed. Lock on the confirming panel.
        explainConfirmError(err)
      } else if (err instanceof CheckoutCancelled) {
        if (payMethod === 'razorpay') {
          setNotice('The payment window was closed. If you approved the payment in your UPI or banking app, please check My orders before paying again.')
        }
      } else {
        // The gateway's own reason (declined card etc.), or a loader failure.
        setError((err as Error)?.message || 'The payment did not go through.')
      }
    } finally {
      gate.current.leave()
      if (mounted.current && !navigating) setBusy(false)
    }
  }

  // ── Render ──────────────────────────────────────────────────────────────────
  const lawyer = lawyerState.status === 'ok' ? lawyerState.data : null
  const govt = govtDutyNote(doc.slug)
  const balancePaise = (creditCounts ? wallet?.spendablePaise : wallet?.walletPaise) ?? null
  const cost = shownPricePaise !== null ? orderCost(shownPricePaise, platformFeePaise) : null
  const shortOfCoins = payMethod === 'coins' && balancePaise !== null && cost !== null && balancePaise < cost.totalPaise
  const totalLabel = cost ? formatPaise(cost.totalPaise) : '—'
  const ready = lawyerState.status === 'ok' && lawyer !== null && shownPricePaise !== null && pending === null
  // After an unclear answer the form is pinned to that same order.
  const locked = busy || uncertain

  const payLabel = useMemo(() => {
    if (busy) return 'Working…'
    const how = payMethod === 'coins' ? 'with LX coins' : 'with Razorpay'
    if (uncertain) return `Check again: place this same order (${totalLabel}) ${how}`
    return priceChange
      ? `Confirm ${totalLabel} and pay ${how}`
      : `Pay ${totalLabel} ${how}`
  }, [busy, uncertain, payMethod, priceChange, totalLabel])

  return (
    <div className="bg-white dark:bg-[#0d0d0d] min-h-screen">
      <div className="border-b border-hairline dark:border-white/10 bg-surface-soft dark:bg-[#111]">
        <div className="max-w-[1100px] mx-auto px-5 md:px-8 py-3">
          <nav className="text-label-caps text-muted flex items-center gap-1.5" aria-label="Breadcrumb">
            <Link href="/documents" className="hover:text-primary transition-colors">Services</Link>
            <span>/</span>
            <Link href={`/documents/${doc.slug}#lawyers`} className="hover:text-primary transition-colors">{doc.title}</Link>
            <span>/</span>
            <span className="text-ink dark:text-white">Order</span>
          </nav>
        </div>
      </div>

      <div className="max-w-[1100px] mx-auto px-5 md:px-8 py-10">
        <h1 className="text-ink dark:text-white mb-6" style={{ fontSize: 'clamp(22px, 3vw, 32px)', fontWeight: 700, lineHeight: 1.2 }}>
          Order {doc.title}
        </h1>

        {/* A payment is captured but not confirmed: nothing else may be offered. */}
        {pending && (
          <div role="alert" className="mb-6 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700 p-5">
            <p className="font-semibold text-ink dark:text-white mb-1">Your payment was received — we are confirming your order.</p>
            <p className="text-body-sm text-body-text dark:text-slate-300 mb-3">
              Please do not pay again. Confirmation usually takes a few seconds, and your order will also appear in My orders on its own.
            </p>
            {confirmError && <p className="text-body-sm text-red-600 dark:text-red-400 mb-3">{confirmError}</p>}
            <p className="text-[12px] text-muted mb-3">Payment reference: {pending.razorpayPaymentId}</p>
            <div className="flex flex-wrap gap-3">
              {confirmKind === 'sign_in' && (
                <Link
                  href={`/login?redirect_to=${encodeURIComponent(`/checkout/${doc.slug}?lawyer=${lawyerId}`)}`}
                  className="inline-flex items-center gap-2 bg-primary text-white font-semibold px-5 py-2.5 rounded-md text-body-sm"
                >
                  Sign in
                </Link>
              )}
              <button
                onClick={() => void confirmPending(pending)}
                disabled={busy || confirmKind === 'definitive'}
                className="inline-flex items-center gap-2 bg-primary text-white font-semibold px-5 py-2.5 rounded-md hover:bg-primary-hover disabled:opacity-60 disabled:cursor-not-allowed text-body-sm"
              >
                {busy ? 'Confirming…' : 'Try confirming again'}
              </button>
              <Link
                href="/orders"
                className="inline-flex items-center gap-2 border border-hairline dark:border-white/20 text-ink dark:text-white font-semibold px-5 py-2.5 rounded-md text-body-sm"
              >
                Go to My orders
              </Link>
            </div>
          </div>
        )}

        {lawyerState.status === 'loading' && (
          <div className="h-48 rounded-xl bg-surface-soft dark:bg-white/5 border border-hairline dark:border-white/10 animate-pulse" aria-busy="true" />
        )}

        {lawyerState.status === 'error' && (
          <div role="alert" className="rounded-xl border border-hairline dark:border-white/10 p-8 text-center">
            <p className="font-semibold text-ink dark:text-white mb-1">We could not load this lawyer&apos;s offer.</p>
            <p className="text-body-sm text-body-text dark:text-slate-400 mb-4">{lawyerState.message}</p>
            <button onClick={load} className="bg-primary text-white font-semibold px-6 py-2.5 rounded-md text-body-sm">Try again</button>
          </div>
        )}

        {lawyerState.status === 'ok' && lawyer === null && (
          <div role="alert" className="rounded-xl border border-hairline dark:border-white/10 p-8 text-center">
            <p className="font-semibold text-ink dark:text-white mb-1">This lawyer is not offering this service right now.</p>
            <p className="text-body-sm text-body-text dark:text-slate-400 mb-4">They may have paused it. Nothing has been charged.</p>
            <Link href={`/documents/${doc.slug}#lawyers`} className="inline-block bg-primary text-white font-semibold px-6 py-2.5 rounded-md text-body-sm">See other lawyers</Link>
          </div>
        )}

        {ready && lawyer && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            <div className="lg:col-span-2 space-y-8">
              {priceChange && (
                <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700 p-5">
                  <p className="font-semibold text-ink dark:text-white mb-1">
                    The price changed: {formatPaise(priceChange.from)} → {formatPaise(priceChange.to)}
                  </p>
                  <p className="text-body-sm text-body-text dark:text-slate-300">
                    {lawyer.name || 'The lawyer'} updated their price while you were on this page. <strong>Nothing has been charged.</strong>{' '}
                    Check the new price below; press the button to order, or go back to choose another lawyer.
                  </p>
                </div>
              )}

              <section aria-labelledby="notes-h">
                <h2 id="notes-h" className="text-display-md text-ink dark:text-white mb-2">Tell your lawyer what you need</h2>
                <p className="text-body-sm text-body-text dark:text-slate-400 mb-3">
                  Include names, dates, addresses and anything specific you want in the document. After ordering you can also chat with your lawyer and send files from the order page.
                </p>
                <textarea
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  maxLength={2000}
                  rows={6}
                  disabled={locked}
                  className="w-full px-4 py-3 text-body-sm text-ink dark:text-white border border-hairline dark:border-white/15 rounded-md bg-white dark:bg-white/5 placeholder:text-muted focus:outline-none focus:border-primary transition-colors"
                  placeholder="For example: names of the parties, the date, the address, what the document is for…"
                  aria-label="Notes for your lawyer"
                />
                <p className="text-[11px] text-muted text-right mt-1">{notes.length}/2000</p>
              </section>

              <fieldset>
                <legend className="text-display-md text-ink dark:text-white mb-3">How would you like to pay?</legend>
                <div className="space-y-3">
                  <label className={`flex gap-3 p-4 rounded-xl border cursor-pointer ${payMethod === 'coins' ? 'border-primary bg-primary/5' : 'border-hairline dark:border-white/15'}`}>
                    <input type="radio" name="pay" checked={payMethod === 'coins'} onChange={() => setPayMethod('coins')} disabled={locked} className="mt-1" />
                    <span className="flex-1">
                      <span className="block font-semibold text-ink dark:text-white">LX coins</span>
                      <span className="block text-body-sm text-body-text dark:text-slate-400">
                        {walletError
                          ? 'We could not read your balance. You can still try — the order only goes through if you have enough.'
                          : balancePaise === null ? 'Checking your balance…'
                          : <>Your balance: <strong className="text-ink dark:text-white">{formatPaise(balancePaise)}</strong></>}
                      </span>
                      <span className="block text-[12px] text-muted mt-1">
                        {creditCounts
                          ? 'Welcome and bonus credit is used first, then the coins you have bought. A refund goes back where the money came from, and credit keeps its expiry date.'
                          : 'Only coins you have bought can pay for documents, not your free consultation credit.'}
                      </span>
                    </span>
                  </label>
                  <label className={`flex gap-3 p-4 rounded-xl border cursor-pointer ${payMethod === 'razorpay' ? 'border-primary bg-primary/5' : 'border-hairline dark:border-white/15'}`}>
                    <input type="radio" name="pay" checked={payMethod === 'razorpay'} onChange={() => setPayMethod('razorpay')} disabled={locked} className="mt-1" />
                    <span className="flex-1">
                      <span className="block font-semibold text-ink dark:text-white">UPI, card or netbanking</span>
                      <span className="block text-body-sm text-body-text dark:text-slate-400">Pay securely through Razorpay.</span>
                    </span>
                  </label>
                </div>

                {shortOfCoins && balancePaise !== null && (
                  <p className="mt-3 text-body-sm text-amber-700 dark:text-amber-400">
                    You have {formatPaise(balancePaise)} and this order is {totalLabel}.{' '}
                    <Link href="/wallet" className="underline font-semibold">Top up your wallet</Link> or pay with UPI, card or netbanking.
                  </p>
                )}
              </fieldset>

              <fieldset aria-required="true">
                <legend className="text-display-md text-ink dark:text-white mb-1">If this lawyer declines or does not reply in time</legend>
                <p className="text-body-sm text-body-text dark:text-slate-400 mb-3">Choose one to continue.</p>
                <div className="space-y-3">
                  {([
                    [true, 'Another verified lawyer', 'Offer my order to another verified lawyer. I never pay more: any price difference returns to me as LX coins. If nobody takes it, the document price is refunded.'],
                    [false, 'Refund me', 'Cancel the order and refund the document price.'],
                  ] as const).map(([value, title, detail]) => (
                    <label key={title} className={`flex gap-3 p-4 rounded-xl border cursor-pointer ${consent === value ? 'border-primary bg-primary/5' : 'border-hairline dark:border-white/15'}`}>
                      <input type="radio" name="open-offer" required checked={consent === value} onChange={() => setConsent(value)} disabled={busy || (uncertain && consent !== null)} className="mt-1" />
                      <span className="flex-1">
                        <span className="block font-semibold text-ink dark:text-white">{title}</span>
                        <span className="block text-body-sm text-body-text dark:text-slate-400">{detail}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              {notice && (
                <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700 p-4 text-body-sm text-ink dark:text-white">{notice}</div>
              )}

              {error && (
                <div role="alert" className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-4">
                  <p className="text-body-sm text-red-700 dark:text-red-300">{error}</p>
                  {needsTopUp && (
                    <p className="text-body-sm text-red-700 dark:text-red-300 mt-2">
                      Nothing was charged. <Link href="/wallet" className="underline font-semibold">Top up your wallet</Link>, or choose UPI, card or netbanking above.
                    </p>
                  )}
                  {uncertain && (
                    <p className="text-body-sm text-red-700 dark:text-red-300 mt-2">
                      <Link href="/orders" className="underline font-semibold">Check My orders</Link> to see whether it went through. The details above are locked to this order. Pressing the button again is safe: it is the same order, never a second one, and it cannot be paid a different way until it is settled.
                    </p>
                  )}
                  {signedOut && (
                    <p className="text-body-sm mt-2">
                      <Link href={`/login?redirect_to=${encodeURIComponent(`/checkout/${doc.slug}?lawyer=${lawyerId}`)}`} className="underline font-semibold">Sign in</Link>
                    </p>
                  )}
                </div>
              )}

              <div>
                <button
                  onClick={() => void handlePay()}
                  disabled={busy || priceLocked || !canLeaveCheckout(consent)}
                  aria-busy={busy}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 bg-primary hover:bg-primary-hover text-white font-semibold px-8 py-3.5 rounded-lg transition-colors text-body-sm disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {busy && <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />}
                  {payLabel}
                </button>
                {!canLeaveCheckout(consent) && (
                  <p className="text-body-sm text-amber-700 dark:text-amber-400 mt-2">Choose what should happen if this lawyer cannot take your order.</p>
                )}
                <p className="text-[11px] text-muted mt-3 max-w-md">
                  You are charged exactly {totalLabel} — the total shown here. If the lawyer changes it before you pay, we will show you the new price first.
                </p>
              </div>
            </div>

            {/* Summary */}
            <aside className="lg:col-span-1">
              <div className="bg-surface-soft dark:bg-white/5 rounded-xl p-6 border border-hairline dark:border-white/10 lg:sticky lg:top-24">
                <p className="text-label-caps text-muted uppercase tracking-widest mb-4">Order summary</p>
                <p className="text-ink dark:text-white font-semibold">{doc.title}</p>
                <p className="text-body-sm text-body-text dark:text-slate-400 mb-4">
                  by {lawyer.name || 'your lawyer'}
                  {lawyer.turnaroundDays ? ` · ready in about ${lawyer.turnaroundDays} day${lawyer.turnaroundDays === 1 ? '' : 's'}` : ''}
                </p>
                {cost?.feeNote && (
                  <dl className="space-y-2 pb-3 text-body-sm text-body-text dark:text-slate-300">
                    <div className="flex justify-between"><dt>Document price</dt><dd>{formatPaise(shownPricePaise)}</dd></div>
                    <div className="flex justify-between"><dt>Platform fee</dt><dd>{formatPaise(platformFeePaise)}</dd></div>
                  </dl>
                )}
                <div className="flex justify-between items-center py-3 border-t border-b border-hairline dark:border-white/10">
                  <span className="font-bold text-ink dark:text-white">You pay now</span>
                  <span className="font-bold text-primary text-[22px]">{totalLabel}</span>
                </div>
                {cost?.feeNote && (
                  <p className="mt-3 text-body-sm font-semibold text-ink dark:text-white">{cost.feeNote}</p>
                )}
                {govt && (
                  <p className="text-[12px] text-muted mt-3 leading-snug">
                    <strong className="text-body-text dark:text-slate-300">Government fee, paid separately:</strong> {govt}. Not charged here.
                  </p>
                )}
                <ul className="mt-4 space-y-2 text-[12px] text-body-text dark:text-slate-400">
                  <li>The lawyer has {windowHours ? `${windowHours} hours` : 'a set time'} to accept.</li>
                  <li>Until they accept, you can cancel and get the document price back: to your wallet, or to your bank if you paid by UPI, card or netbanking.</li>
                  <li>Review the finished document, ask for revisions, then approve.</li>
                </ul>
              </div>
            </aside>
          </div>
        )}
      </div>
    </div>
  )
}
