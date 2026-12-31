/**
 * How many minutes a balance buys. Welcome credit alone carries no platform fee;
 * as soon as the client's own coins are needed, the fee comes out of them.
 * The server decides; this is what the booking panel shows beforehand.
 */
export function affordableMinutes(c: {
  creditPaise: number; walletPaise: number; feePerMinute: number; platformFeePaise: number
}): number {
  const minute = c.feePerMinute * 100
  if (!(minute > 0)) return 0
  const onCredit = Math.floor(c.creditPaise / minute)
  const withCoins = Math.floor((c.creditPaise + c.walletPaise - c.platformFeePaise) / minute)
  return Math.max(onCredit, withCoins, 0)
}
