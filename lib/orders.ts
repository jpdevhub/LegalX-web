/**
 * Document orders — the API calls behind the lawyer-priced document flow.
 *
 * Every call goes through `apiFetch`, which adds the x-csrf-token header to
 * every mutation and handles session refresh; the one multipart upload does the
 * same by hand (see apiDeliverOrder). None of these swallow errors: a failed read
 * must reach the screen as a failure, not as an empty list. The rules that decide
 * what to send and what to do with the answer live in lib/orderLogic.ts.
 */

import { ApiError, apiFetch as rawApiFetch, apiCsrfHeaders, apiGetMe } from './api'
import type { RefundPreview } from './walletText'
import type { CreateResponse, PlaceOrderInput, RefundMethod } from './orderLogic'

/**
 * apiFetch with the stock sign-up wording taken out. When the server sends no
 * message, apiFetch falls back to lines written for the login form ("An account
 * with this email already exists", "Invalid email or password"), which make no
 * sense on a cancel or approve button. Messages the server did send pass through.
 */
export async function orderFetch<T>(path: string, options?: Parameters<typeof rawApiFetch>[1]): Promise<T> {
  try {
    return await rawApiFetch<T>(path, options)
  } catch (err) {
    if (err instanceof ApiError && err.serverMessage === undefined) {
      if (err.status === 401) throw new ApiError('Please sign in again to continue.', err.status, err.body)
      if (err.status === 409) throw new ApiError('That is no longer possible for this order. Please refresh and check its status.', err.status, err.body)
    }
    throw err
  }
}

// ── Shapes (see docs/W1A_API_MAP.md) ──────────────────────────────────────────

export interface AppConfig {
  accept_window_hours: number
  max_revisions: number
  document_min_price_paise: number
  platform_fee_rate: number
  deliverable_max_mb: number
  /** These three are absent from a backend that charges no platform fee and bills by the second. */
  order_platform_fee_paise?: number
  consultation_platform_fee_paise?: number
  billing_grace_seconds?: number
}

export interface ServiceLawyer {
  /** The lawyer's account id — what POST /api/orders calls `lawyerId`. */
  slug: string
  name: string
  initials: string
  photoUrl: string | null
  experience: number
  rating: number
  reviewCount: number
  languages: string[]
  pricePaise: number
  priceRupees: number
  turnaroundDays: number | null
}

export interface ServiceLawyersResponse {
  slug: string
  available: boolean
  lawyers: ServiceLawyer[]
  govtDuty?: string | null
}

export interface OrderSummary {
  id: string
  orderNumber: string
  serviceSlug: string
  lawyerId: string | null
  status: string
  pricePaise: number | null
  priceRupees: number | null
  payMethod: string
  acceptDeadline: string | null
  openOfferConsent?: boolean
  /** Set while no lawyer has the order and other verified lawyers may take it. */
  openOffer?: { expiresAt: string } | null
  /** Set while a cancelled card payment waits for the client to say where it goes. */
  refundChoice?: { until: string; amountPaise: number } | null
  /** When the client's silence becomes acceptance. */
  autoAcceptAt?: string | null
  /** Where the work stands, in the lawyer's words (see workLabel). */
  workStatus?: string | null
  /** A revision is waiting for the lawyer. */
  revisionPending?: boolean
  createdAt: string
  /** Absent from a backend that charges no platform fee. */
  receipt_summary?: { base_charge_paise: number; platform_fee_paise: number; total_charged_paise: number }
}

export interface OrderDetail extends OrderSummary {
  customerNotes: string | null
  revisionCount: number
  maxRevisions: number
  rating: number | null
  ratingComment: string | null
  deliveredAt: string | null
  completedAt: string | null
  cancelledAt: string | null
  counterpartyName: string | null
  underReview?: boolean
  /** What cancelling would return, while the client still can. */
  refundPreview?: RefundPreview | null
  /** Client only: what they paid, and any difference returned as LX coins after a change of lawyer. */
  paidPaise?: number | null
  offerCreditPaise?: number
  /** Client only: what they paid on top, for a lawyer who charges more. */
  offerExtraPaise?: number
  /** Client only: lawyers asking for the difference, while one can still be paid. */
  offerRequests?: OfferRequest[]
  /** Lawyer only. */
  earning?: OrderEarning | null
  refund: {
    method: string | null
    amountPaise: number | null
    bonusPaise: number | null
    refundedAt: string | null
  }
}

/** A lawyer who charges more than was paid, asking for the difference. */
export interface OfferRequest {
  id: string
  state: 'open' | 'paid' | 'taken' | 'over'
  extraPaise: number
  createdAt: string
  /** Why it can no longer be paid; shown as it is. */
  message: string | null
  /** A late payment that went back to the client's wallet. */
  returnedPaise: number | null
  lawyer: ServiceLawyer
}

export interface OrderEarning {
  lines: { kind: 'document' | 'addon' | 'revision' | 'refund'; title: string; grossPaise: number; netPaise: number }[]
  grossPaise: number
  netPaise: number
  state: 'after_acceptance' | 'on_hold' | 'payable' | 'paid'
}

export interface OrderTimelineEntry { status: string; note: string | null; createdAt: string }

export interface Deliverable {
  id: string
  version: number
  fileName: string
  mimeType: string
  sizeBytes: number
  /** A signed link, valid for ten minutes. Fetch it at the moment of opening. */
  url: string | null
  createdAt: string
}

export type CancelRefund =
  | { ok: true; method: string; amountPaise: number; bonusPaise: number }
  | { ok: false; pending: true; message: string }

export interface DocumentOffering {
  slug: string
  title: string
  govtDutyNote: string | null
  enabled: boolean
  pricePaise: number | null
  priceRupees: number | null
  turnaroundDays: number | null
  /** The server's own "You will receive ₹X…" sentence; null until a price is saved. */
  takeHome: string | null
  updatedAt: string | null
}

// ── Public reads ──────────────────────────────────────────────────────────────

export async function apiGetConfig(): Promise<AppConfig> {
  return (await orderFetch<{ config: AppConfig }>('/api/config')).config
}

export async function apiGetServiceLawyers(slug: string): Promise<ServiceLawyersResponse> {
  return orderFetch<ServiceLawyersResponse>(`/api/services/${encodeURIComponent(slug)}/lawyers`)
}

// ── Client: place, pay, read ──────────────────────────────────────────────────

/**
 * Creates the order. `expectedPricePaise` (the price on screen) and
 * `clientRequestId` (one per purchase attempt) are what make this safe to call
 * again after a timeout; see placeOrder in orderLogic.ts.
 */
export async function apiPostOrder(body: PlaceOrderInput): Promise<CreateResponse> {
  return orderFetch<CreateResponse>('/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      serviceSlug: body.serviceSlug,
      lawyerId: body.lawyerId,
      payMethod: body.payMethod,
      ...(body.customerNotes?.trim() ? { customerNotes: body.customerNotes.trim() } : {}),
      expectedPricePaise: body.expectedPricePaise,
      clientRequestId: body.clientRequestId,
      // Every order may pass to another lawyer; checkout says so before payment.
      open_offer_consent: true,
    }),
  })
}

export async function apiVerifyOrderPayment(input: {
  razorpayOrderId: string; razorpayPaymentId: string; razorpaySignature: string
}): Promise<{ ok: true; order: OrderSummary }> {
  return orderFetch('/api/orders/razorpay/verify', { method: 'POST', body: JSON.stringify(input) })
}

export async function apiListOrders(): Promise<OrderSummary[]> {
  return (await orderFetch<{ orders: OrderSummary[] }>('/api/orders')).orders
}

export async function apiGetOrder(id: string): Promise<{ order: OrderDetail; timeline: OrderTimelineEntry[] }> {
  return orderFetch(`/api/orders/${encodeURIComponent(id)}`)
}

export async function apiGetDeliverables(id: string): Promise<Deliverable[]> {
  return (await orderFetch<{ deliverables: Deliverable[] }>(`/api/orders/${encodeURIComponent(id)}/deliverables`)).deliverables
}

export async function apiCancelOrder(id: string, refundMethod: RefundMethod): Promise<{ order: OrderSummary; refund: CancelRefund }> {
  return orderFetch(`/api/orders/${encodeURIComponent(id)}/cancel`, {
    method: 'POST', body: JSON.stringify({ refundMethod }),
  })
}

/** Nobody took the order: where the card payment goes. Only the first answer counts. */
export async function apiChooseRefund(id: string, refundMethod: RefundMethod): Promise<{ order: OrderSummary; refund: CancelRefund }> {
  return orderFetch(`/api/orders/${encodeURIComponent(id)}/refund-choice`, {
    method: 'POST', body: JSON.stringify({ refundMethod }),
  })
}

/** One lawyer's request for the difference, open or not. */
export async function apiGetOfferRequest(id: string, requestId: string): Promise<{ order: OrderSummary; serviceTitle: string; request: OfferRequest }> {
  return orderFetch(`/api/orders/${encodeURIComponent(id)}/offer-requests/${encodeURIComponent(requestId)}`)
}

/** `awaitingLawyerChoice`: past the free revisions, so the lawyer decides what happens. */
export async function apiRequestRevision(id: string, note: string): Promise<{ order: OrderSummary; awaitingLawyerChoice?: boolean }> {
  return orderFetch(`/api/orders/${encodeURIComponent(id)}/request-revision`, {
    method: 'POST', body: JSON.stringify({ note: note.trim() }),
  })
}

export async function apiApproveOrder(id: string): Promise<{ order: OrderSummary }> {
  return orderFetch(`/api/orders/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify({}) })
}

export async function apiRateOrder(id: string, rating: number, comment: string): Promise<{ ok: true; rating: number; comment: string | null }> {
  const trimmed = comment.trim()
  return orderFetch(`/api/orders/${encodeURIComponent(id)}/rate`, {
    method: 'POST', body: JSON.stringify({ rating, ...(trimmed ? { comment: trimmed } : {}) }),
  })
}

// ── Lawyer: offerings and the order queue ─────────────────────────────────────

export async function apiGetOfferings(): Promise<DocumentOffering[]> {
  return (await orderFetch<{ offerings: DocumentOffering[] }>('/api/lawyers/me/document-offerings')).offerings
}

export async function apiPutOffering(
  slug: string,
  body: { enabled: boolean; pricePaise?: number; turnaroundDays?: number },
): Promise<DocumentOffering> {
  return (await orderFetch<{ offering: DocumentOffering }>(
    `/api/lawyers/me/document-offerings/${encodeURIComponent(slug)}`,
    { method: 'PUT', body: JSON.stringify(body) },
  )).offering
}

export async function apiAcceptOrder(id: string): Promise<{ order: OrderSummary }> {
  return orderFetch(`/api/orders/${encodeURIComponent(id)}/accept`, { method: 'POST', body: JSON.stringify({}) })
}

export async function apiStartOrder(id: string): Promise<{ order: OrderSummary }> {
  return orderFetch(`/api/orders/${encodeURIComponent(id)}/start`, { method: 'POST', body: JSON.stringify({}) })
}

// ── Lawyer: saying no, and open offers ────────────────────────────────────────

export async function apiDeclineOrder(id: string, reason: string): Promise<{ ok: true; outcome: 'offered' | 'cancelled' }> {
  return orderFetch(`/api/orders/${encodeURIComponent(id)}/decline`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) })
}

export interface OpenOffer {
  id: string
  serviceSlug: string
  serviceTitle: string
  /** What the client paid — not what the lawyer who takes it will earn. */
  amountPaise: number
  expiresAt: string
}

/** An order this lawyer's listed price is above: the client can be asked for the difference. */
export interface AboveBudgetOffer extends OpenOffer {
  yourPricePaise: number
  extraPaise: number
  /** This lawyer's request, while it is waiting for the client. */
  requestId: string | null
}

export async function apiGetOpenOffers(): Promise<{ offers: OpenOffer[]; aboveBudget: AboveBudgetOffer[] }> {
  const r = await orderFetch<{ offers: OpenOffer[]; aboveBudget?: AboveBudgetOffer[] }>('/api/orders/open-offers')
  return { offers: r.offers, aboveBudget: r.aboveBudget ?? [] }
}

export async function apiAskForDifference(id: string): Promise<void> {
  await orderFetch(`/api/orders/${encodeURIComponent(id)}/offer-request`, { method: 'POST', body: JSON.stringify({}) })
}

export async function apiWithdrawAsk(id: string): Promise<void> {
  await orderFetch(`/api/orders/${encodeURIComponent(id)}/offer-request/withdraw`, { method: 'POST', body: JSON.stringify({}) })
}

export async function apiAcceptOffer(id: string): Promise<{ order: OrderSummary }> {
  return orderFetch(`/api/orders/${encodeURIComponent(id)}/accept-offer`, { method: 'POST', body: JSON.stringify({}) })
}

// ── Uploads ───────────────────────────────────────────────────────────────────

/**
 * A multipart upload. It cannot use apiFetch's JSON headers, but it sends the
 * same x-csrf-token. One 401 is recovered by refreshing the session and sending
 * once more; anything else is reported as is.
 */
export async function postFile<T>(path: string, file: File): Promise<T> {
  const send = async (): Promise<Response> => {
    const form = new FormData()
    form.append('file', file)
    return fetch(path, {
      method: 'POST',
      credentials: 'include',
      headers: await apiCsrfHeaders(), // no Content-Type: the browser sets the multipart boundary
      body: form,
    })
  }

  let res: Response
  try {
    res = await send()
    if (res.status === 401) {
      await apiGetMe({ fresh: true }) // spends the refresh cookie if it can
      res = await send()
    }
  } catch {
    throw new Error('The upload did not finish. Check your connection and try again.')
  }

  if (!res.ok) {
    let msg = ''
    try { msg = ((await res.json()) as { error?: string }).error ?? '' } catch { /* not JSON */ }
    if (res.status === 413) msg = 'That file is too large to upload.'
    throw new Error(msg || `Upload failed (${res.status}). Please try again.`)
  }
  return res.json()
}

/** Uploads one PDF. The client sees nothing until apiDeliverFiles. */
export async function apiUploadDeliverable(id: string, file: File): Promise<string> {
  return (await postFile<{ fileId: string }>(`/api/orders/${encodeURIComponent(id)}/deliverables/files`, file)).fileId
}

/** Delivers the uploaded files together, as the order's next version. Safe to repeat. */
export async function apiDeliverFiles(id: string, fileIds: string[]): Promise<{ order: OrderSummary; version: number }> {
  return orderFetch(`/api/orders/${encodeURIComponent(id)}/deliverables`, { method: 'POST', body: JSON.stringify({ fileIds }) })
}

// ── Browser helpers ───────────────────────────────────────────────────────────

/** sessionStorage, or null where the browser blocks it (access itself can throw). */
export function safeSessionStore(): import('./orderLogic').KeyValueStore | null {
  try {
    if (typeof window === 'undefined') return null
    const s = window.sessionStorage
    s.getItem('lx:probe')
    return s
  } catch {
    return null
  }
}

/**
 * Durable storage for what must outlive the tab: the order attempt's key and a
 * captured-but-unconfirmed payment. Two tabs share it, so they share one key and
 * cannot make two orders; closing the tab does not lose a paid-for order's
 * reference. Null when the browser refuses storage (the logic then keeps a copy
 * in memory for the page).
 */
export function safeLocalStore(): import('./orderLogic').KeyValueStore | null {
  try {
    if (typeof window === 'undefined') return null
    const s = window.localStorage
    s.getItem('lx:probe')
    return s
  } catch {
    return null
  }
}

/** A fresh idempotency key. crypto.randomUUID needs a secure context; fall back if absent. */
export function newRequestId(): string {
  const c = (typeof globalThis !== 'undefined' ? globalThis.crypto : undefined) as Crypto | undefined
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  const b = new Uint8Array(16)
  if (c) c.getRandomValues(b)
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

// ── Admin: act on an order ────────────────────────────────────────────────────

export type AdminRefund =
  | { ok: true; method: string; amountPaise: number; bonusPaise: number; addonsPaise?: number; duplicate?: boolean }
  | { ok: false; error: string }

/** Cancels and refunds the order's price. The cancellation can stand while `refund.ok` is false. */
export async function apiAdminCancelOrder(id: string, refundMethod: RefundMethod): Promise<{ ok: true; refund: AdminRefund }> {
  return orderFetch(`/api/admin/orders/${id}/cancel`, { method: 'POST', body: JSON.stringify({ refundMethod }) })
}

/** Without `amountPaise` the server returns everything not yet refunded. */
export async function apiAdminRefundOrder(
  id: string,
  body: { method: RefundMethod; reason: string; amountPaise?: number },
): Promise<{ ok: true; refund: AdminRefund }> {
  return orderFetch(`/api/admin/orders/${id}/refund`, { method: 'POST', body: JSON.stringify(body) })
}

export async function apiAdminReassignOrder(id: string, lawyerId: string): Promise<void> {
  await orderFetch(`/api/admin/orders/${id}/reassign`, { method: 'POST', body: JSON.stringify({ lawyerId }) })
}

export async function apiAdminReleaseEarning(id: string): Promise<void> {
  await orderFetch(`/api/admin/orders/${id}/release-earning`, { method: 'POST' })
}
