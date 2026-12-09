'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { LegalDocument } from '@/lib/documents'
import { govtDutyNote } from '@/lib/documents'
import {
  apiGetMe, apiGetWallet, openRazorpayCheckout, CheckoutCancelled, type WalletSummary,
} from '@/lib/api'
import {
  apiGetConfig, apiGetServiceLawyers, apiPostOrder, apiVerifyOrderPayment,
  newRequestId, safeSessionStore, type ServiceLawyer,
} from '@/lib/orders'
import {
  clearPendingPayment, clearRequestId, createSubmitGate, formatPaise, getRequestId,
  loadPendingPayment, placeOrder, savePendingPayment, toLoadState,
  type LoadState, type PayMethod, type PendingPayment,
} from '@/lib/orderLogic'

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

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [needsTopUp, setNeedsTopUp] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [signedOut, setSignedOut] = useState(false)

  // A captured Razorpay payment that our server has not confirmed yet.
  const [pending, setPending] = useState<PendingPayment | null>(null)
  const [confirmError, setConfirmError] = useState<string | null>(null)

  const gate = useRef(createSubmitGate())
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const description = `${doc.title} — ${lawyerState.status === 'ok' && lawyerState.data ? lawyerState.data.name : 'your lawyer'}`

  // ── A payment that was captured but not yet confirmed with our server ───────
  const confirmPending = useCallback(async (p: PendingPayment) => {
    if (!gate.current.tryEnter()) return
    setBusy(true)
    setConfirmError(null)
    try {
      const res = await apiVerifyOrderPayment(p)
      clearPendingPayment(safeSessionStore())
      clearRequestId(safeSessionStore(), doc.slug, lawyerId, 'razorpay')
      router.replace(`/orders/${res.order.id}?placed=1`)
    } catch (err) {
      setConfirmError((err as Error)?.message || 'We could not confirm the payment yet.')
    } finally {
      gate.current.leave()
      if (mounted.current) setBusy(false)
    }
  }, [doc.slug, lawyerId, router])

  // ── Load: who, which lawyer at what price, what the wallet holds ───────────
  // `attempt` re-runs the whole read. The first run starts from the initial
  // 'loading' state; "Try again" shows the skeleton and then bumps it.
  const [attempt, setAttempt] = useState(0)
  const load = useCallback(() => { setLawyerState({ status: 'loading' }); setAttempt(a => a + 1) }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const me = await apiGetMe()
      if (cancelled) return
      if (!me) {
        router.replace(`/login?redirect_to=${encodeURIComponent(`/checkout/${doc.slug}?lawyer=${lawyerId}`)}`)
        return
      }
      if (me.role !== 'client') { router.replace('/'); return }

      // A payment from an earlier visit that was never confirmed: lock the form
      // on it and try to confirm, rather than let the person pay a second time.
      const unconfirmed = loadPendingPayment(safeSessionStore())
      if (unconfirmed) { setPending(unconfirmed); void confirmPending(unconfirmed) }

      const [lawyers, w] = await Promise.all([
        toLoadState(async () => {
          const res = await apiGetServiceLawyers(doc.slug)
          return res.lawyers.find(l => l.slug === lawyerId) ?? null
        }),
        toLoadState(() => apiGetWallet()),
        apiGetConfig().then(c => { if (!cancelled) setWindowHours(c.accept_window_hours) }).catch(() => {}),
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
    if (shownPricePaise === null) return
    if (!gate.current.tryEnter()) return // a second click in the same tick is refused here
    setBusy(true)
    setError(null)
    setNeedsTopUp(false)
    setUncertain(false)
    setSignedOut(false)

    const store = safeSessionStore()
    const expected = shownPricePaise
    let navigating = false
    let captured = false

    try {
      const clientRequestId = getRequestId(store, newRequestId, doc.slug, lawyerId, payMethod)
      const result = await placeOrder(apiPostOrder, {
        serviceSlug: doc.slug, lawyerId, payMethod, customerNotes: notes,
        expectedPricePaise: expected, clientRequestId,
      })

      if (!result.ok) {
        switch (result.kind) {
          case 'price_changed':
            // Show the new figure and make the person decide again. Nothing was charged.
            setPriceChange({ from: expected, to: result.pricePaise })
            setShownPricePaise(result.pricePaise)
            return
          case 'insufficient_funds': setNeedsTopUp(true); setError(result.message); return
          case 'not_signed_in': setSignedOut(true); setError(result.message); return
          case 'unknown_outcome': setUncertain(true); setError(result.message); return
          default: setError(result.message); return
        }
      }

      if (result.kind === 'paid') {
        clearRequestId(store, doc.slug, lawyerId, 'coins')
        navigating = true
        router.push(`/orders/${result.order.id}?placed=1`)
        return
      }

      // Razorpay: the order row is created by the server only after payment lands.
      await openRazorpayCheckout({
        keyId: result.razorpay.keyId,
        orderId: result.razorpay.orderId,
        amount: result.razorpay.amount,
        currency: result.razorpay.currency,
        description,
        onPaid: async resp => {
          captured = true
          const record: PendingPayment = {
            razorpayOrderId: resp.razorpay_order_id,
            razorpayPaymentId: resp.razorpay_payment_id,
            razorpaySignature: resp.razorpay_signature,
          }
          // Written BEFORE asking our server, so a failed call or a closed tab
          // can never leave a paid order with no way to confirm it.
          savePendingPayment(store, record)
          if (mounted.current) setPending(record)
          const res = await apiVerifyOrderPayment(record)
          clearPendingPayment(store)
          clearRequestId(store, doc.slug, lawyerId, 'razorpay')
          navigating = true
          router.push(`/orders/${res.order.id}?placed=1`)
        },
      })
    } catch (err) {
      if (captured) {
        // Money has moved; only our confirmation failed. Lock on the confirming panel.
        setConfirmError((err as Error)?.message || 'We could not confirm the payment yet.')
      } else if (!(err instanceof CheckoutCancelled)) {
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
  const walletPaise = wallet?.walletPaise ?? null
  const shortOfCoins = payMethod === 'coins' && walletPaise !== null && shownPricePaise !== null && walletPaise < shownPricePaise
  const priceLabel = shownPricePaise !== null ? formatPaise(shownPricePaise) : '—'
  const ready = lawyerState.status === 'ok' && lawyer !== null && shownPricePaise !== null && pending === null

  const payLabel = useMemo(() => {
    if (busy) return 'Working…'
    const how = payMethod === 'coins' ? 'with LX coins' : 'with Razorpay'
    return priceChange
      ? `Confirm ${priceLabel} and pay ${how}`
      : `Pay ${priceLabel} ${how}`
  }, [busy, payMethod, priceChange, priceLabel])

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
            <div className="flex flex-wrap gap-3">
              <button
                onClick={() => void confirmPending(pending)}
                disabled={busy}
                className="inline-flex items-center gap-2 bg-primary text-white font-semibold px-5 py-2.5 rounded-md hover:bg-primary-hover disabled:opacity-60 disabled:cursor-not-allowed text-body-sm"
              >
                {busy ? 'Confirming…' : 'Try confirming again'}
              </button>
              <Link
                href="/orders"
                onClick={() => clearPendingPayment(safeSessionStore())}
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
                    Check the new price below; press the button to order at {formatPaise(priceChange.to)}, or go back to choose another lawyer.
                  </p>
                </div>
              )}

              <section aria-labelledby="notes-h">
                <h2 id="notes-h" className="text-display-md text-ink dark:text-white mb-2">Tell your lawyer what you need</h2>
                <p className="text-body-sm text-body-text dark:text-slate-400 mb-3">
                  This is the only information your lawyer receives with the order — there is no chat yet. Include names, dates, addresses and anything specific you want in the document.
                </p>
                <textarea
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  maxLength={2000}
                  rows={6}
                  disabled={busy}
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
                    <input type="radio" name="pay" checked={payMethod === 'coins'} onChange={() => setPayMethod('coins')} disabled={busy} className="mt-1" />
                    <span className="flex-1">
                      <span className="block font-semibold text-ink dark:text-white">LX coins</span>
                      <span className="block text-body-sm text-body-text dark:text-slate-400">
                        {walletError
                          ? 'We could not read your balance. You can still try — the order only goes through if you have enough.'
                          : walletPaise === null ? 'Checking your balance…'
                          : <>Your purchased coins: <strong className="text-ink dark:text-white">{formatPaise(walletPaise)}</strong></>}
                      </span>
                      <span className="block text-[12px] text-muted mt-1">
                        Your ₹100 free consultation credit can&apos;t be used to pay for documents — only coins you have bought can.
                      </span>
                    </span>
                  </label>
                  <label className={`flex gap-3 p-4 rounded-xl border cursor-pointer ${payMethod === 'razorpay' ? 'border-primary bg-primary/5' : 'border-hairline dark:border-white/15'}`}>
                    <input type="radio" name="pay" checked={payMethod === 'razorpay'} onChange={() => setPayMethod('razorpay')} disabled={busy} className="mt-1" />
                    <span className="flex-1">
                      <span className="block font-semibold text-ink dark:text-white">UPI, card or netbanking</span>
                      <span className="block text-body-sm text-body-text dark:text-slate-400">Pay securely through Razorpay.</span>
                    </span>
                  </label>
                </div>

                {shortOfCoins && walletPaise !== null && (
                  <p className="mt-3 text-body-sm text-amber-700 dark:text-amber-400">
                    You have {formatPaise(walletPaise)} in purchased coins and this order is {priceLabel}.{' '}
                    <Link href="/wallet" className="underline font-semibold">Top up your wallet</Link> or pay with UPI, card or netbanking.
                  </p>
                )}
              </fieldset>

              {error && (
                <div role="alert" className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-4">
                  <p className="text-body-sm text-red-700 dark:text-red-300">{error}</p>
                  {needsTopUp && (
                    <p className="text-body-sm text-red-700 dark:text-red-300 mt-2">
                      Nothing was charged. <Link href="/wallet" className="underline font-semibold">Top up your wallet</Link>, or choose UPI, card or netbanking above. Remember: the free ₹100 consultation credit cannot pay for documents.
                    </p>
                  )}
                  {uncertain && (
                    <p className="text-body-sm text-red-700 dark:text-red-300 mt-2">
                      <Link href="/orders" className="underline font-semibold">Check My orders</Link> to see whether it went through. Pressing the button again is safe: it is the same order, never a second one.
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
                  disabled={busy}
                  aria-busy={busy}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 bg-primary hover:bg-primary-hover text-white font-semibold px-8 py-3.5 rounded-lg transition-colors text-body-sm disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {busy && <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />}
                  {payLabel}
                </button>
                <p className="text-[11px] text-muted mt-3 max-w-md">
                  You are charged exactly {priceLabel} — the price shown here. If the lawyer changes it before you pay, we will show you the new price first.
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
                <div className="flex justify-between items-center py-3 border-t border-b border-hairline dark:border-white/10">
                  <span className="font-bold text-ink dark:text-white">You pay now</span>
                  <span className="font-bold text-primary text-[22px]">{priceLabel}</span>
                </div>
                {govt && (
                  <p className="text-[12px] text-muted mt-3 leading-snug">
                    <strong className="text-body-text dark:text-slate-300">Government fee, paid separately:</strong> {govt}. Not charged here.
                  </p>
                )}
                <ul className="mt-4 space-y-2 text-[12px] text-body-text dark:text-slate-400">
                  <li>The lawyer has {windowHours ? `${windowHours} hours` : 'a set time'} to accept.</li>
                  <li>Until they accept, you can cancel and choose your refund: LX coins (default) or your original payment.</li>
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
