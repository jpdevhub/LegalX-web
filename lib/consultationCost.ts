/** A new minute is billed only once this much of it has passed. */
const BILLING_GRACE_SECONDS = 10

/**
 * What the time in a consultation costs so far, in paise, for the running meter
 * only. Whole minutes, one at least; the platform fee is separate.
 *
 * The same formula as the server, which settles the real charge, so any figure it
 * has sent is shown instead of this one.
 */
export function estimateCostPaise(seconds: number, feePerMinuteRupees: number): number {
  return Math.round(Math.max(1, Math.ceil((seconds - BILLING_GRACE_SECONDS) / 60)) * feePerMinuteRupees * 100)
}

export interface ServerCost {
  startedAt: string | null
  status: string
  base_charge_paise?: number
  total_charged_paise?: number
  /** All an older backend sends. */
  charged_paise?: number | null
}

/**
 * The server's own figure, when it has one. It sends one while the meter is still
 * running too, so only a finished consultation's is final. The platform fee is
 * between the client and LegalX: the advocate's figure leaves it out.
 */
export function serverCost(m: ServerCost, viewer: 'client' | 'lawyer'): { paise: number; final: boolean } | null {
  const paise = (viewer === 'lawyer' ? m.base_charge_paise : m.total_charged_paise) ?? m.charged_paise
  if (!m.startedAt || paise == null) return null
  return { paise, final: m.status === 'completed' }
}
