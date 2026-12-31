import { ApiError, openRazorpayCheckout } from '@/lib/api'
import { apiPayAddon, apiVerifyAddon } from '@/lib/orderRoom'
import { classifyVerifyError, VERIFY_RETRY_DELAYS_MS, type PayMethod } from '@/lib/orderLogic'
import { message } from './ui'

// A card payment taken but not yet confirmed leaves the request open on the
// server, which would accept a second payment in coins. Kept across a reload.
const confirmingKey = (requestId: string) => `lx-addon-confirming-${requestId}`
export function isConfirming(requestId: string): boolean {
  try { return sessionStorage.getItem(confirmingKey(requestId)) !== null } catch { return false }
}
function setConfirming(requestId: string, on: boolean) {
  try {
    if (on) sessionStorage.setItem(confirmingKey(requestId), '1')
    else sessionStorage.removeItem(confirmingKey(requestId))
  } catch { /* storage blocked: the caller's own state still covers this page */ }
}

/**
 * `returned`: the request had closed by the time the card payment arrived, so all
 * of it is in the wallet. `pending`: taken, not confirmed yet; never offer to pay again.
 */
export type PayOutcome = 'paid' | 'returned' | 'pending'

/**
 * Pays a request on an order: extra work, a further revision, or the difference for
 * a lawyer who charges more. Throws if nothing was paid, or with a reference if a
 * payment cannot be matched. `onCaptured` runs the moment the card payment is taken.
 */
export async function payRequest(input: {
  orderId: string; requestId: string; amountPaise: number; payMethod: PayMethod; description: string; onCaptured: () => void
}): Promise<PayOutcome> {
  const { orderId, requestId, amountPaise, payMethod } = input
  const res = await apiPayAddon(orderId, requestId, { payMethod, expectedAmountPaise: amountPaise })
  if (res.paid) return 'paid'
  const r = res.razorpay
  // Never open a payment sheet for a figure other than the one on screen.
  if (payMethod !== 'razorpay' || r.currency !== 'INR' || r.amount !== amountPaise) {
    throw new Error('The payment could not be set up safely, so nothing was charged. Please reload.')
  }
  let outcome: PayOutcome = 'pending'
  await openRazorpayCheckout({
    keyId: r.keyId, orderId: r.orderId, amount: r.amount, currency: r.currency,
    description: input.description, closeOnFailure: true,
    onPaid: async p => {
      setConfirming(requestId, true)
      input.onCaptured()
      const proof = { razorpayOrderId: p.razorpay_order_id, razorpayPaymentId: p.razorpay_payment_id, razorpaySignature: p.razorpay_signature }
      for (let i = 0; ; i++) {
        try {
          const done = await apiVerifyAddon(orderId, requestId, proof)
          setConfirming(requestId, false)
          outcome = done.returnedAsCoins ? 'returned' : 'paid'
          return
        } catch (err) {
          const pending = err instanceof ApiError && err.code === 'PAYMENT_PENDING'
          if (!pending && classifyVerifyError(err) === 'definitive') {
            throw new Error(`We could not match your payment (${message(err)}). Your money is safe — contact support with reference ${proof.razorpayPaymentId}.`)
          }
          if (i >= VERIFY_RETRY_DELAYS_MS.length) return
          await new Promise(ok => setTimeout(ok, VERIFY_RETRY_DELAYS_MS[i]))
        }
      }
    },
  })
  return outcome
}
