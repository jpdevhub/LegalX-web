/**
 * What a consultation costs so far, in paise, for the running meter only.
 *
 * Billed by the second with a one-minute minimum. The server settles the real
 * charge, so any figure it has sent is shown instead of this one.
 */
export function estimateCostPaise(seconds: number, feePerMinuteRupees: number): number {
  return Math.round((Math.max(60, seconds) * feePerMinuteRupees * 100) / 60)
}
