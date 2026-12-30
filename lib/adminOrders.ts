/**
 * What the admin order screens may offer, with no React and no fetch.
 * The backend decides every action again; this only avoids buttons it refuses.
 */
import { parseRupeesToPaise } from './orderLogic.ts'

/** Tabs of the admin orders list. Each id is a `doc_status` the backend filters by. */
export const DOC_STATUS_TABS = [
  { id: 'new',             label: 'New' },
  { id: 'accepted',        label: 'Accepted' },
  { id: 'in_progress',     label: 'In Progress' },
  { id: 'awaiting_client', label: 'Awaiting Client' },
  { id: 'delivered',       label: 'Delivered' },
  { id: 'completed',       label: 'Completed' },
  { id: 'cancelled',       label: 'Cancelled' },
  { id: 'refunded',        label: 'Refunded' },
] as const

export function docStatusLabel(status: string): string {
  return DOC_STATUS_TABS.find(t => t.id === status)?.label ?? status.replace(/_/g, ' ')
}

const CLOSED = ['completed', 'cancelled', 'refunded']

/** Same rule as POST /api/admin/orders/:id/cancel. */
export function canAdminCancel(status: string): boolean {
  return !CLOSED.includes(status)
}

/** The backend does not refuse a closed order, but there is no work left to move. */
export function canAdminReassign(status: string): boolean {
  return !CLOSED.includes(status)
}

/** Once the money has gone back there is no earning to release. */
export function canReleaseEarning(status: string): boolean {
  return status !== 'cancelled' && status !== 'refunded'
}

/** A partial refund typed in rupees, checked against what is left of the order's price. */
export function parsePartialRefund(
  input: string,
  order: { pricePaise: number | null; refundedPaise: number | null },
): { amountPaise: number } | { error: string } {
  const amountPaise = parseRupeesToPaise(input)
  if (!amountPaise || amountPaise <= 0) return { error: 'Enter an amount in rupees, for example 250.' }
  if (order.pricePaise !== null && amountPaise > order.pricePaise - (order.refundedPaise ?? 0)) {
    return { error: 'That is more than what is left to refund on this order.' }
  }
  return { amountPaise }
}
