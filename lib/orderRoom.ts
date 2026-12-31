/**
 * The order room's API calls (legalX-backend/docs/API_ORDER_ROOM.md). Same rules
 * as lib/orders.ts: every mutation goes through apiFetch for CSRF, nothing
 * swallows an error, and decisions live in orderRoomLogic.ts.
 */

import { orderFetch, postFile } from './orders'
import type { PayMethod, RazorpayHandoff } from './orderLogic'
import type { CallState, FilingValue, RoomMessage } from './orderRoomLogic'

const base = (orderId: string) => `/api/orders/${encodeURIComponent(orderId)}`
const post = (body: unknown = {}) => ({ method: 'POST', body: JSON.stringify(body) })

// ── The room ──────────────────────────────────────────────────────────────────

export interface Revision {
  id: string
  status: 'open' | 'replied' | 'in_review' | 'resolved'
  orderedByAdmin: boolean
  note: string | null
  reply: string | null
  documentCorrect: boolean | null
  repliedAt: string | null
  reviewNote: string | null
  reviewRequestedAt: string | null
  outcome: string | null
  decisionNote: string | null
  resolvedAt: string | null
  createdAt: string
}

export interface Room {
  orderId: string
  orderStatus: string
  role: 'client' | 'lawyer'
  readOnly: boolean
  awaitingLawyer: boolean
  underReview: boolean
  chat: { lastReadSeq: number; otherLastReadSeq: number; unread: number }
  call: { available: boolean; remainingSeconds: number; call: CallState | null }
  openAddons: number
  revisionsUsed: number
  maxRevisions: number
  revisions: Revision[]
  actions: Partial<Record<
    'approve' | 'requestRevision' | 'requestReview' | 'payAddon' | 'deliver' | 'quoteAddon' | 'replyToRevision' | 'editFilingDetails',
    boolean
  >>
}

export async function apiGetRoom(orderId: string): Promise<Room> {
  return (await orderFetch<{ room: Room }>(`${base(orderId)}/room`)).room
}

// ── Chat ──────────────────────────────────────────────────────────────────────

export interface MessagePage {
  messages: RoomMessage[]
  hasMore: boolean
  lastReadSeq: number
  otherLastReadSeq: number
  unread: number
  readOnly: boolean
}

export async function apiGetRoomMessages(orderId: string, cursor: { after?: number; before?: number } = {}): Promise<MessagePage> {
  const q = cursor.after !== undefined ? `?after=${cursor.after}` : cursor.before !== undefined ? `?before=${cursor.before}` : ''
  return orderFetch(`${base(orderId)}/messages${q}`)
}

export async function apiSendRoomMessage(
  orderId: string, body: { content?: string; fileId?: string; clientMessageId: string },
): Promise<{ message: RoomMessage; warning: string | null }> {
  return orderFetch(`${base(orderId)}/messages`, post(body))
}

export async function apiMarkRoomRead(orderId: string, seq: number): Promise<void> {
  await orderFetch(`${base(orderId)}/messages/read`, post({ seq }))
}

export async function apiUploadRoomFile(orderId: string, file: File): Promise<{ fileId: string }> {
  return postFile(`${base(orderId)}/attachment`, file)
}

export interface ClientFile { messageId: string; seq: number; name: string; mime: string; url: string | null; createdAt: string }

export async function apiGetClientFiles(orderId: string): Promise<ClientFile[]> {
  return (await orderFetch<{ files: ClientFile[] }>(`${base(orderId)}/files`)).files
}

// ── Voice ─────────────────────────────────────────────────────────────────────

export interface CallToken {
  callId: string
  channel: string
  agoraAppId: string
  uid: number
  token: string
  tokenExpiresInSeconds: number
  status: 'ringing' | 'active'
  startedAt: string | null
  expiresAt: string | null
  remainingSeconds: number
}

/** No callId starts or answers a call; with one it renews the token. */
export async function apiCallToken(orderId: string, callId?: string): Promise<CallToken> {
  return orderFetch(`${base(orderId)}/call/token`, post(callId ? { callId } : {}))
}

export async function apiGetCall(orderId: string): Promise<{ remainingSeconds: number; call: CallState | null }> {
  return orderFetch(`${base(orderId)}/call`)
}

/** Safe to repeat. keepalive lets it survive the tab closing. */
export async function apiEndCall(orderId: string, callId: string): Promise<void> {
  await orderFetch(`${base(orderId)}/call/${encodeURIComponent(callId)}/end`, { ...post(), keepalive: true })
}

// ── Add-ons ───────────────────────────────────────────────────────────────────

export interface Addon {
  id: string
  amountPaise: number
  note: string
  status: 'quoted' | 'paid' | 'declined' | 'cancelled'
  payMethod: string | null
  returnedPaise: number | null
  refundedAt: string | null
  refundMethod: string | null
  createdAt: string
}

export async function apiGetAddons(orderId: string): Promise<Addon[]> {
  return (await orderFetch<{ addons: Addon[] }>(`${base(orderId)}/addons`)).addons
}

export async function apiQuoteAddon(orderId: string, body: { amountPaise: number; note: string; clientRequestId: string }): Promise<void> {
  await orderFetch(`${base(orderId)}/addons`, post(body))
}

export async function apiCloseAddon(orderId: string, addonId: string, how: 'withdraw' | 'decline'): Promise<void> {
  await orderFetch(`${base(orderId)}/addons/${encodeURIComponent(addonId)}/${how}`, post())
}

export async function apiPayAddon(
  orderId: string, addonId: string, body: { payMethod: PayMethod; expectedAmountPaise: number },
): Promise<{ paid: true } | { paid: false; razorpay: RazorpayHandoff }> {
  return orderFetch(`${base(orderId)}/addons/${encodeURIComponent(addonId)}/pay`, post(body))
}

export async function apiVerifyAddon(
  orderId: string, addonId: string,
  body: { razorpayOrderId: string; razorpayPaymentId: string; razorpaySignature: string },
): Promise<{ paid: boolean; returnedAsCoins: boolean }> {
  return orderFetch(`${base(orderId)}/addons/${encodeURIComponent(addonId)}/pay/verify`, post(body))
}

// ── Filing details (lawyer and admin) ─────────────────────────────────────────

export async function apiGetFiling(orderId: string): Promise<{ filingDetails: Record<string, FilingValue> | null; updatedAt: string | null }> {
  return orderFetch(`${base(orderId)}/filing-details`)
}

export async function apiPutFiling(orderId: string, data: Record<string, FilingValue>): Promise<void> {
  await orderFetch(`${base(orderId)}/filing-details`, { method: 'PUT', body: JSON.stringify({ data }) })
}

// ── Revisions ─────────────────────────────────────────────────────────────────

export async function apiReplyRevision(orderId: string, reply: string, documentCorrect: boolean): Promise<void> {
  await orderFetch(`${base(orderId)}/revision-reply`, post({ reply: reply.trim(), documentCorrect }))
}

export async function apiRequestReview(orderId: string, note: string): Promise<void> {
  await orderFetch(`${base(orderId)}/request-review`, post(note.trim() ? { note: note.trim() } : {}))
}
