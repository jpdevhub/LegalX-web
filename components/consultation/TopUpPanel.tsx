'use client'

/**
 * "Top up to keep talking", without leaving the consultation.
 *
 * The top-up carries the consultation and the total minutes wanted, so the
 * server extends it the moment the money lands, whichever of the browser, the
 * webhook or the reconcile job hears about it first.
 */

import { useState } from 'react'
import {
  apiCreateTopupOrder, apiExtendConsultation, apiVerifyTopup, openRazorpayCheckout, CheckoutCancelled,
} from '@/lib/api'
import { extendTarget, MAX_HELD_MINUTES } from '@/lib/orderRoomLogic'

const AMOUNTS = [100, 200, 500, 1000]

/**
 * What a top-up needs when no session can be fetched (reload after the paid time
 * ran out). Kept current: asking for a total below the real hold adds nothing.
 */
export const holdKey = (consultationId: string) => `lx-consult-${consultationId}`
export function rememberHold(consultationId: string, fee: number, held: number) {
  try { sessionStorage.setItem(holdKey(consultationId), JSON.stringify({ fee, held })) }
  catch { /* storage blocked: only the reload shortcut is lost */ }
}

interface Props {
  consultationId: string
  feePerMinute: number
  /** Whole minutes this consultation is already paid up to. */
  heldMinutes: number
  onExtended: (minutes: number) => void
}

export default function TopUpPanel({ consultationId, feePerMinute, heldMinutes, onExtended }: Props) {
  const [open, setOpen] = useState(false)
  const [rupees, setRupees] = useState(200)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  /** The money landed but the minutes did not: the total to ask for again. */
  const [retryTo, setRetryTo] = useState<number | null>(null)

  const target = extendTarget(heldMinutes, rupees * 100, feePerMinute)
  const adds = target === null ? 0 : target - heldMinutes

  async function pay() {
    if (busy || target === null || adds < 1) return
    setBusy(true)
    setNote(null)
    setRetryTo(null)
    try {
      const order = await apiCreateTopupOrder(rupees * 100, { consultationId, toMinutes: target })
      await openRazorpayCheckout({
        keyId: order.keyId,
        orderId: order.orderId,
        amount: order.amount,
        currency: order.currency,
        description: 'Wallet top-up to continue your consultation',
        // So a retry inside the sheet cannot succeed after this panel reported failure.
        closeOnFailure: true,
        onPaid: async r => {
          const { extension } = await apiVerifyTopup({
            razorpayOrderId: r.razorpay_order_id,
            razorpayPaymentId: r.razorpay_payment_id,
            razorpaySignature: r.razorpay_signature,
          })
          // Judged by the total, not by `extended`: the webhook may have done it first.
          if (extension?.ok && extension.minutes > heldMinutes) {
            setNote('Time added.')
            onExtended(extension.minutes)
          } else if (extension && !extension.ok) {
            setNote('The money is in your wallet, but this consultation could not be extended.')
          } else {
            setNote('The money is in your wallet, but the time was not added yet.')
            setRetryTo(target)
          }
        },
      })
    } catch (err) {
      if (!(err instanceof CheckoutCancelled)) {
        setNote(`${(err as Error)?.message || 'That top-up did not go through.'} If money left your account, it will reach your wallet automatically.`)
      }
    } finally {
      setBusy(false)
    }
  }

  async function retry() {
    if (retryTo === null || busy) return
    setBusy(true)
    try {
      const res = await apiExtendConsultation(consultationId, retryTo)
      setRetryTo(null)
      setNote('Time added.')
      onExtended(res.heldMinutes)
    } catch (err) {
      setNote((err as Error)?.message || 'Could not add the time.')
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="px-4 py-2 rounded-lg bg-[#C9A227] hover:bg-[#E5C050] text-[#0A0D14] font-bold text-xs">
        Top up wallet to continue
      </button>
    )
  }

  return (
    <div className="w-full max-w-sm rounded-xl bg-[#0E1220] border border-white/15 p-3 text-left space-y-2">
      {heldMinutes >= MAX_HELD_MINUTES ? (
        <p className="text-xs text-slate-300">This consultation is at its {MAX_HELD_MINUTES}-minute limit and cannot be extended.</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Top-up amount">
            {AMOUNTS.map(a => (
              <button key={a} type="button" onClick={() => setRupees(a)} aria-pressed={rupees === a} disabled={busy}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${rupees === a ? 'border-[#C9A227] text-[#D4AF37] bg-[#C9A227]/10' : 'border-white/15 text-slate-300'}`}>
                ₹{a}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-slate-400">
            {adds >= 1 ? `Extends this consultation by up to ${adds} min at ₹${feePerMinute}/min.` : 'Choose an amount that covers at least one more minute.'}
          </p>
          <button type="button" onClick={() => void pay()} disabled={busy || adds < 1}
            className="w-full h-10 rounded-lg bg-[#C9A227] hover:bg-[#E5C050] text-[#0A0D14] font-bold text-sm disabled:opacity-50">
            {busy ? 'Please wait…' : `Pay ₹${rupees} and continue`}
          </button>
        </>
      )}
      {note && <p role="status" className="text-[11px] text-amber-200">{note}</p>}
      {retryTo !== null && (
        <button type="button" onClick={() => void retry()} disabled={busy} className="text-xs underline text-[#D4AF37]">Add the time from my wallet</button>
      )}
    </div>
  )
}
