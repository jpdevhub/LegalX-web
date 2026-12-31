/** Words for the wallet's three buckets. The server owns every figure in here. */
import { formatPaise } from './orderLogic.ts'

export interface WalletBuckets {
  purchasedPaise: number
  welcome: { paise: number; expiresAt: string | null }
  /** Several credits can sit in here. `expiresAt` is the first to go, `lastExpiresAt` the last. */
  bonus: { paise: number; expiresAt: string | null; lastExpiresAt?: string | null }
}

/** "31 Mar", as the calendar in India has it. */
export function dayMonth(iso: string): string {
  return new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' })
}

function expiry(first: string | null, last?: string | null): string {
  if (!first) return ''
  const from = dayMonth(first)
  return last && dayMonth(last) !== from ? ` (expires from ${from})` : ` (expires ${from})`
}

/** "Purchased ₹X · Welcome ₹Y (expires DD MMM) · Bonus ₹Z (expires DD MMM)", without the empty ones. */
export function bucketLine(b: WalletBuckets): string {
  return [
    b.purchasedPaise > 0 && `Purchased ${formatPaise(b.purchasedPaise)}`,
    b.welcome.paise > 0 && `Welcome ${formatPaise(b.welcome.paise)}${expiry(b.welcome.expiresAt)}`,
    b.bonus.paise > 0 && `Bonus ${formatPaise(b.bonus.paise)}${expiry(b.bonus.expiresAt, b.bonus.lastExpiresAt)}`,
  ].filter(Boolean).join(' · ')
}

export interface RefundPreview {
  amountPaise: number
  /** False for anything paid from the wallet: that money does not go to a bank. */
  canChooseBank: boolean
  purchasedPaise: number
  bonusPaise: number
  welcomePaise: number
}

/** Where a wallet refund lands. Null when it all goes to one place and needs no explaining. */
export function refundSplitLine(p: RefundPreview): string | null {
  if (p.bonusPaise === 0 && p.welcomePaise === 0) return null
  const parts = [
    p.purchasedPaise > 0 && `${formatPaise(p.purchasedPaise)} purchased`,
    p.bonusPaise > 0 && `${formatPaise(p.bonusPaise)} bonus`,
    p.welcomePaise > 0 && `${formatPaise(p.welcomePaise)} welcome credit`,
  ].filter(Boolean)
  return `It goes back where it came from: ${parts.join(', ')}. Credit keeps its original expiry date.`
}

export const TOPUP_MIN = 100
export const TOPUP_MAX = 1_00_000
/** A top-up typed in by hand, or what is wrong with it. The server has the last word. */
export function customTopUp(text: string): { rupees: number } | { error: string } {
  const n = /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN
  if (!(n >= TOPUP_MIN && n <= TOPUP_MAX)) return { error: 'Enter a whole amount from ₹100 to ₹1,00,000' }
  return { rupees: n }
}
