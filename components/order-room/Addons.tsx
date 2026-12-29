'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ApiError, CheckoutCancelled, openRazorpayCheckout } from '@/lib/api'
import { apiCloseAddon, apiGetAddons, apiPayAddon, apiQuoteAddon, apiVerifyAddon, type Addon, type Room } from '@/lib/orderRoom'
import { newRequestId } from '@/lib/orders'
import {
  classifyVerifyError, createSubmitGate, formatPaise, parseRupeesToPaise, VERIFY_RETRY_DELAYS_MS, type PayMethod,
} from '@/lib/orderLogic'
import { addonView, reusableSendId, type SendAttempt } from '@/lib/orderRoomLogic'
import { formatWhen } from '@/components/sections/orders/OrderBits'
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

/** Extra work the lawyer proposes; the client pays or declines. */
export function Addons({ orderId, room, onChanged }: { orderId: string; room: Room; onChanged: () => void }) {
  const [addons, setAddons] = useState<Addon[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [short, setShort] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState<string[]>([])
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const gate = useRef(createSubmitGate())
  const attempt = useRef<SendAttempt | null>(null)

  const load = useCallback(async () => {
    try { setAddons(await apiGetAddons(orderId)) } catch (err) { setError(message(err)) }
  }, [orderId])

  useEffect(() => {
    let cancelled = false
    apiGetAddons(orderId).then(a => { if (!cancelled) setAddons(a) }).catch(() => {})
    return () => { cancelled = true }
  }, [orderId, room.openAddons, room.orderStatus])

  async function run(fn: () => Promise<void>) {
    if (!gate.current.tryEnter()) return
    setBusy(true)
    setError(null)
    setNotice(null)
    setShort(false)
    try {
      await fn()
    } catch (err) {
      if (err instanceof CheckoutCancelled) { /* closing the sheet is a decision, not a fault */ }
      else if (err instanceof ApiError && err.code === 'INSUFFICIENT_FUNDS') { setShort(true); setError(err.message) }
      else if (err instanceof ApiError && err.code === 'BELOW_MINIMUM' && typeof err.body.minPaise === 'number') setError(`The smallest add-on is ${formatPaise(err.body.minPaise)}.`)
      else setError(message(err)) // PRICE_CHANGED and friends: the reload below shows the new figure
    } finally {
      await load()
      onChanged()
      gate.current.leave()
      setBusy(false)
    }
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
      description: 'Add-on for your document order', closeOnFailure: true,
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
              ? 'This add-on was no longer open, so the amount is now in your LX coins.'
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

  function quote() {
    const paise = parseRupeesToPaise(amount)
    const text = note.trim()
    if (paise === null || paise <= 0) { setError('Enter the amount in rupees, for example 200.'); return }
    if (!text) { setError('Say what the add-on is for.'); return }
    attempt.current = reusableSendId(attempt.current, `${paise}|${text}`, newRequestId)
    const clientRequestId = attempt.current.id
    void run(async () => {
      await apiQuoteAddon(orderId, { amountPaise: paise, note: text, clientRequestId })
      attempt.current = null
      setAmount('')
      setNote('')
      setNotice('Sent to your client.')
    })
  }

  const lawyer = room.role === 'lawyer'
  const canQuote = lawyer && room.actions.quoteAddon === true
  if (!canQuote && !addons?.length && !error) return <div id="addons" />

  return (
    <section id="addons" className={card} aria-label="Add-ons">
      <h2 className={heading}>Add-ons</h2>
      {notice && <p role="status" className="text-body-sm text-emerald-700 dark:text-emerald-300 mb-3">{notice}</p>}
      {error && <p role="alert" className={`${errorText} mb-3`}>{error}</p>}
      {short && <p className={`${body} mb-3`}><Link href="/wallet" target="_blank" className="underline font-semibold">Top up your wallet</Link> and try again, or pay by card. The free ₹100 credit cannot pay for this.</p>}

      <ul className="space-y-3">
        {(addons ?? []).map(a => {
          const view = addonView(a)
          return (
            <li key={a.id} className="rounded-lg bg-surface-soft dark:bg-white/5 p-3">
              <div className="flex justify-between gap-3">
                <p className={`${body} whitespace-pre-wrap`}>{a.note}</p>
                <p className="font-bold text-ink dark:text-white whitespace-nowrap">{formatPaise(a.amountPaise)}</p>
              </div>
              <p className={small}>{view.label} · {formatWhen(a.createdAt)}</p>
              {view.open && !lawyer && (unconfirmed.includes(a.id) || isConfirming(a.id)) && (
                <p role="status" className="text-body-sm text-amber-700 dark:text-amber-400 mt-2">Your card payment is being confirmed. Please do not pay again.</p>
              )}
              {view.open && !lawyer && !unconfirmed.includes(a.id) && !isConfirming(a.id) && (
                <div className="flex flex-wrap gap-2 mt-2">
                  {room.actions.payAddon && <>
                    <button onClick={() => void run(() => pay(a, 'coins'))} disabled={busy} className={primary}>Accept and pay with LX coins</button>
                    <button onClick={() => void run(() => pay(a, 'razorpay'))} disabled={busy} className={primary}>Accept and pay by UPI or card</button>
                  </>}
                  <button onClick={() => void run(() => apiCloseAddon(orderId, a.id, 'decline'))} disabled={busy} className={secondary}>Decline</button>
                </div>
              )}
              {view.open && lawyer && <button onClick={() => void run(() => apiCloseAddon(orderId, a.id, 'withdraw'))} disabled={busy} className={`${secondary} mt-2`}>Withdraw</button>}
            </li>
          )
        })}
      </ul>

      {canQuote && (
        <div className="mt-4 space-y-2">
          <p className="font-semibold text-ink dark:text-white">Quote extra work</p>
          <input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" placeholder="Amount in ₹" aria-label="Add-on amount in rupees" className={field} />
          <textarea value={note} onChange={e => setNote(e.target.value)} maxLength={1000} rows={2} placeholder="What it is for" aria-label="What the add-on is for" className={field} />
          <button onClick={quote} disabled={busy} className={primary}>Send quote</button>
        </div>
      )}
    </section>
  )
}
