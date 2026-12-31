'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ApiError, CheckoutCancelled, openRazorpayCheckout } from '@/lib/api'
import { apiDeclineAddon, apiGetAddons, apiPayAddon, apiQuoteAddon, apiVerifyAddon, apiWithdrawAddon, type Addon, type Room } from '@/lib/orderRoom'
import {
  classifyVerifyError, createSubmitGate, formatPaise, VERIFY_RETRY_DELAYS_MS, type PayMethod,
} from '@/lib/orderLogic'
import { addonView, canDecline, MIN_DECLINE_REASON, slotText } from '@/lib/orderRoomLogic'
import { formatWhen } from '@/components/sections/orders/OrderBits'
import { QuoteForm } from './QuoteForm'
import { body, card, errorText, field, heading, message, primary, secondary, small } from './ui'

// A card payment taken but not yet confirmed leaves the quote open on the
// server, which would accept a second payment in coins. Kept across a reload.
const confirmingKey = (addonId: string) => `lx-addon-confirming-${addonId}`
function isConfirming(addonId: string): boolean {
  try { return sessionStorage.getItem(confirmingKey(addonId)) !== null } catch { return false }
}
function setConfirming(addonId: string, on: boolean) {
  try {
    if (on) sessionStorage.setItem(confirmingKey(addonId), '1')
    else sessionStorage.removeItem(confirmingKey(addonId))
  } catch { /* storage blocked: the state below still covers this page */ }
}

/**
 * Paid extra work. The lawyer has two single-use boxes; the client accepts and
 * pays, or declines with a reason. A price for a further revision is answered
 * here too, by the client, and sent from the revisions section by the lawyer.
 */
export function Addons({ orderId, room, onChanged }: { orderId: string; room: Room; onChanged: () => void }) {
  const [addons, setAddons] = useState<Addon[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [short, setShort] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState<string[]>([])
  const [declining, setDeclining] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const gate = useRef(createSubmitGate())

  const load = useCallback(async () => {
    try { setAddons(await apiGetAddons(orderId)) } catch (err) { setError(message(err)) }
  }, [orderId])

  useEffect(() => {
    let cancelled = false
    apiGetAddons(orderId).then(a => { if (!cancelled) setAddons(a) }).catch(() => {})
    return () => { cancelled = true }
  }, [orderId, room.openAddons, room.orderStatus])

  async function run(fn: () => Promise<void>): Promise<boolean> {
    if (!gate.current.tryEnter()) return false
    let ok = false
    setBusy(true)
    setError(null)
    setNotice(null)
    setShort(false)
    try {
      await fn()
      ok = true
    } catch (err) {
      if (err instanceof CheckoutCancelled) { /* closing the sheet is a decision, not a fault */ }
      else if (err instanceof ApiError && err.code === 'INSUFFICIENT_FUNDS') { setShort(true); setError(err.message) }
      else if (err instanceof ApiError && err.code === 'BELOW_MINIMUM' && typeof err.body.minPaise === 'number') setError(`The smallest price is ${formatPaise(err.body.minPaise)}.`)
      else setError(message(err)) // PRICE_CHANGED and friends: the reload below shows the new figure
    } finally {
      await load()
      onChanged()
      gate.current.leave()
      setBusy(false)
    }
    return ok
  }

  async function pay(a: Addon, payMethod: PayMethod) {
    const res = await apiPayAddon(orderId, a.id, { payMethod, expectedAmountPaise: a.amountPaise })
    if (res.paid) { setNotice('Paid. Your lawyer has been notified.'); return }
    const r = res.razorpay
    // Never open a payment sheet for a figure other than the one on screen.
    if (payMethod !== 'razorpay' || r.currency !== 'INR' || r.amount !== a.amountPaise) {
      throw new Error('The payment could not be set up safely, so nothing was charged. Please reload.')
    }
    await openRazorpayCheckout({
      keyId: r.keyId, orderId: r.orderId, amount: r.amount, currency: r.currency,
      description: 'Extra work on your document order', closeOnFailure: true,
      onPaid: async p => {
        setConfirming(a.id, true)
        setUnconfirmed(ids => [...ids, a.id])
        const proof = { razorpayOrderId: p.razorpay_order_id, razorpayPaymentId: p.razorpay_payment_id, razorpaySignature: p.razorpay_signature }
        for (let i = 0; ; i++) {
          try {
            const done = await apiVerifyAddon(orderId, a.id, proof)
            setConfirming(a.id, false)
            setUnconfirmed(ids => ids.filter(id => id !== a.id))
            setNotice(done.returnedAsCoins
              ? 'This request was no longer open, so the amount is now in your LX coins.'
              : 'Paid. Your lawyer has been notified.')
            return
          } catch (err) {
            const pending = err instanceof ApiError && err.code === 'PAYMENT_PENDING'
            if (!pending && classifyVerifyError(err) === 'definitive') {
              throw new Error(`We could not match your payment (${message(err)}). Your money is safe — contact support with reference ${proof.razorpayPaymentId}.`)
            }
            if (i >= VERIFY_RETRY_DELAYS_MS.length) {
              setNotice('Payment received. It is still being confirmed and will show here shortly — please do not pay again.')
              return
            }
            await new Promise(ok => setTimeout(ok, VERIFY_RETRY_DELAYS_MS[i]))
          }
        }
      },
    })
  }

  const lawyer = room.role === 'lawyer'
  const slots = room.addonSlots ?? []
  const shown = (addons ?? []).filter(a => (lawyer ? a.kind !== 'revision' && a.status !== 'cancelled' : true))
  if (lawyer ? !slots.length : !shown.length && !error) return <div id="addons" />

  const item = (a: Addon) => {
    const view = addonView(a)
    const confirming = unconfirmed.includes(a.id) || isConfirming(a.id)
    return (
      <>
        <div className="flex justify-between gap-3">
          <p className="font-semibold text-ink dark:text-white">{a.title || (a.kind === 'revision' ? 'Further revision' : 'Extra work')}</p>
          <p className="font-bold text-ink dark:text-white whitespace-nowrap">{formatPaise(a.amountPaise)}</p>
        </div>
        {a.note && <p className={`${body} whitespace-pre-wrap`}>{a.note}</p>}
        <p className={small}>
          {view.label} · {formatWhen(a.createdAt)}{a.turnaroundDays ? ` · ${a.turnaroundDays} ${a.turnaroundDays === 1 ? 'day' : 'days'} needed` : ''}
        </p>
        {a.declineReason && <p className={`${body} whitespace-pre-wrap mt-1`}>{lawyer ? 'Client declined. Reason' : 'Your reason'}: {a.declineReason}</p>}
        {view.open && !lawyer && confirming && (
          <p role="status" className="text-body-sm text-amber-700 dark:text-amber-400 mt-2">Your card payment is being confirmed. Please do not pay again.</p>
        )}
        {view.open && !lawyer && !confirming && declining !== a.id && (
          <div className="flex flex-wrap gap-2 mt-2">
            {room.actions.payAddon && <>
              <button onClick={() => void run(() => pay(a, 'coins'))} disabled={busy} className={primary}>Accept and pay with LX coins</button>
              <button onClick={() => void run(() => pay(a, 'razorpay'))} disabled={busy} className={primary}>Accept and pay by UPI or card</button>
              <button onClick={() => { setReason(''); setDeclining(a.id) }} disabled={busy} className={secondary}>Decline</button>
            </>}
          </div>
        )}
        {view.open && !lawyer && !confirming && declining === a.id && (
          <div className="mt-2 space-y-2">
            <label className={`${body} block`}>Why are you declining? Your lawyer is shown this. Your order carries on as agreed.
              <textarea value={reason} onChange={e => setReason(e.target.value)} maxLength={500} rows={3} disabled={busy} className={field} />
            </label>
            {!canDecline(reason) && <p className={small}>At least {MIN_DECLINE_REASON} characters.</p>}
            <div className="flex gap-2">
              <button
                onClick={() => void run(async () => { await apiDeclineAddon(orderId, a.id, reason); setDeclining(null); setNotice('Declined. Your lawyer has been told why, and your order carries on.') })}
                disabled={busy || !canDecline(reason)}
                className={primary}
              >Decline it</button>
              <button onClick={() => setDeclining(null)} disabled={busy} className={secondary}>Go back</button>
            </div>
          </div>
        )}
        {view.open && lawyer && <button onClick={() => void run(() => apiWithdrawAddon(orderId, a.id))} disabled={busy} className={`${secondary} mt-2`}>Withdraw</button>}
      </>
    )
  }

  return (
    <section id="addons" className={card} aria-label="Extra work">
      <h2 className={heading}>Extra work</h2>
      {lawyer && <p className={`${body} mb-3`}>Asking for documents or information is free: use the chat. Use these two requests only for work beyond the order.</p>}
      {notice && <p role="status" className="text-body-sm text-emerald-700 dark:text-emerald-300 mb-3">{notice}</p>}
      {error && <p role="alert" className={`${errorText} mb-3`}>{error}</p>}
      {short && <p className={`${body} mb-3`}><Link href="/wallet" target="_blank" className="underline font-semibold">Top up your wallet</Link> and try again, or pay by UPI or card.</p>}

      <ul className="space-y-3">
        {!lawyer && shown.map(a => <li key={a.id} className="rounded-lg bg-surface-soft dark:bg-white/5 p-3">{item(a)}</li>)}
        {lawyer && slots.map(s => {
          const used = s.addonId ? shown.find(a => a.id === s.addonId) : undefined
          const text = slotText(s, room.actions.quoteAddon === true)
          return (
            <li key={s.slot} className="rounded-lg bg-surface-soft dark:bg-white/5 p-3">
              <p className={small}>Request {s.slot} of {slots.length}</p>
              {used && item(used)}
              {text && <p className={body}>{text}</p>}
              {s.state === 'open' && room.actions.quoteAddon && (
                <QuoteForm kind="addon" maxPaise={s.maxPaise} busy={busy}
                  onSend={q => run(async () => { await apiQuoteAddon(orderId, q); setNotice('Sent to your client.') })} />
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
