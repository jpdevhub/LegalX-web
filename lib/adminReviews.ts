/** Admin calls for document orders and app_settings (legalX-backend/docs/API_ORDER_ROOM.md, "Admin"). */

import { orderFetch } from './orders'
import type { RefundMethod } from './orderLogic'

export interface OrderReview {
  id: string
  orderId: string
  orderNumber: string
  serviceSlug: string
  orderStatus: string
  payMethod: string
  pricePaise: number | null
  refundedPaise: number
  paidAddonsPaise: number
  revisionsUsed: number
  revisionNote: string | null
  lawyerReply: string | null
  documentCorrect: boolean | null
  reviewNote: string | null
  requestedAt: string
  deliverables: { fileName: string; mimeType: string; url: string | null; createdAt: string }[]
}

export type ReviewDecision = 'approve' | 'free_revision' | 'refund'

export interface DecisionResult {
  ok: true
  decision: ReviewDecision
  orderStatus: string
  /** `addonsPaise`: paid add-ons returned on top of `amountPaise`. */
  refund: null | { ok: true; method: string; amountPaise: number; bonusPaise: number; addonsPaise?: number } | { ok: false; error: string }
}

export interface RevealedMessage {
  id: string
  seq: number
  senderRole: 'client' | 'lawyer'
  body: string | null
  /** The text before contact details were hidden; null when nothing was. */
  original: string | null
  maskCategories: string[]
  attachment: { name: string; mime: string; url: string | null } | null
  createdAt: string
}

export async function apiGetOrderReviews(): Promise<OrderReview[]> {
  return (await orderFetch<{ reviews: OrderReview[] }>('/api/admin/order-reviews')).reviews
}

export async function apiDecideReview(
  id: string, body: { decision: ReviewDecision; note?: string; refundMethod?: RefundMethod },
): Promise<DecisionResult> {
  return orderFetch(`/api/admin/order-reviews/${encodeURIComponent(id)}/decide`, { method: 'POST', body: JSON.stringify(body) })
}

/** Audited with the reason before anything is returned. Only for disputed or in-review orders. */
export async function apiRevealChat(orderId: string, reason: string): Promise<{ orderNumber: string; messages: RevealedMessage[] }> {
  return orderFetch(`/api/admin/orders/${encodeURIComponent(orderId)}/reveal-chat`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) })
}

export async function apiGetSettings(): Promise<{ settings: Record<string, number>; defaults: Record<string, number> }> {
  return orderFetch('/api/admin/settings')
}

export async function apiPutSettings(changes: Record<string, number>): Promise<void> {
  await orderFetch('/api/admin/settings', { method: 'PUT', body: JSON.stringify(changes) })
}
