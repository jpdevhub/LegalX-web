/**
 * The rules of the document-order flow, with no React, no fetch and no imports.
 *
 * Everything here is a decision that touches money or order state, kept out of
 * the components so it can be tested directly (lib/orderLogic.test.ts). The
 * server owns every price and every refund; this module only decides how the
 * browser behaves around them — what it sends, what it refuses to send, and what
 * it tells the person when something is unclear.
 *
 * The recurring principle: the person is never charged for a number they did not
 * see, and a retry of one purchase can never become a second purchase.
 */

// ── Vocabulary ────────────────────────────────────────────────────────────────

export type OrderStatus =
  | 'new' | 'accepted' | 'in_progress' | 'awaiting_client'
  | 'delivered' | 'completed' | 'cancelled' | 'refunded'

export type PayMethod = 'coins' | 'razorpay'

export const STATUS_LABEL: Record<OrderStatus, string> = {
  new: 'Waiting for the lawyer to accept',
  accepted: 'Accepted',
  in_progress: 'In progress',
  awaiting_client: 'Waiting for your input',
  delivered: 'Delivered — please review',
  completed: 'Completed',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
}

/** A backend status string we may not know yet degrades to readable text. */
export function statusLabel(status: string): string {
  return (STATUS_LABEL as Record<string, string>)[status] ?? status.replace(/_/g, ' ')
}

// ── Reads: an error is not an empty list ──────────────────────────────────────

export type LoadState<T> =
  | { status: 'loading' }
  | { status: 'ok'; data: T }
  | { status: 'error'; message: string; /** HTTP status when the server answered; absent for a network failure. */ httpStatus?: number }

/**
 * Runs a read and reports success or failure explicitly. The existing helpers
 * in lib/api.ts swallow errors and return `[]`, which makes a failed request
 * look like "you have no orders" — wrong, and alarming when the orders hold
 * someone's money. Anything that shows orders goes through this instead, so the
 * screen can only show an empty state when the server actually said "empty".
 */
export async function toLoadState<T>(read: () => Promise<T>): Promise<LoadState<T>> {
  try {
    return { status: 'ok', data: await read() }
  } catch (err) {
    const message = err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.'
    const httpStatus = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : undefined
    return { status: 'error', message, httpStatus }
  }
}

// ── Money formatting ──────────────────────────────────────────────────────────

/**
 * `₹1,499` or `₹1,499.50`. Display only — the figure always comes from the
 * server in paise; nothing here derives a price.
 */
export function formatPaise(paise: number): string {
  if (!Number.isFinite(paise)) return '—'
  const rupees = paise / 100
  const whole = Number.isInteger(rupees)
  return `₹${rupees.toLocaleString('en-IN', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`
}

/** A rupee amount typed by a person → whole paise, or null if it is not a clean amount. */
export function parseRupeesToPaise(input: string): number | null {
  const s = input.trim()
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null
  const [whole, frac = ''] = s.split('.')
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'))
}

// ── Lawyer cards ──────────────────────────────────────────────────────────────

export type LawyerSort = 'price' | 'rating' | 'turnaround'

export interface SortableLawyer {
  slug: string
  name: string
  pricePaise: number
  rating: number
  reviewCount: number
  turnaroundDays: number | null
}

/**
 * Neutral orderings only — the platform makes no "best lawyer" claim, so every
 * sort is by a plain fact the lawyer or the client set. Ties fall back to price
 * then name so the list never reshuffles between renders.
 */
export function sortLawyers<T extends SortableLawyer>(list: readonly T[], sort: LawyerSort): T[] {
  const byPrice = (a: T, b: T) => a.pricePaise - b.pricePaise
  const byName = (a: T, b: T) => a.name.localeCompare(b.name)
  const cmp = (a: T, b: T): number => {
    if (sort === 'rating') {
      // Someone with no reviews is unrated, not "rated zero" — they go last.
      const ar = a.reviewCount > 0 ? a.rating : -1
      const br = b.reviewCount > 0 ? b.rating : -1
      if (br !== ar) return br - ar
    } else if (sort === 'turnaround') {
      const at = a.turnaroundDays ?? Number.POSITIVE_INFINITY
      const bt = b.turnaroundDays ?? Number.POSITIVE_INFINITY
      if (at !== bt) return at < bt ? -1 : 1
    }
    return byPrice(a, b) || byName(a, b)
  }
  return [...list].sort(cmp)
}

// ── One purchase attempt = one idempotency key ────────────────────────────────

/** The two methods of storage we need; sessionStorage satisfies it. */
export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

// Used only if the browser refuses storage (private mode, blocked cookies), so a
// retry in the same tab still reuses its key rather than minting a new one.
const memoryKeys = new Map<string, string>()

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v)
}

/** An attempt that was never confirmed is forgotten after this long. */
export const ATTEMPT_TTL_MS = 24 * 60 * 60 * 1000

export interface AttemptOpts {
  /** Whose attempt. Two people on one browser never share a key. */
  userId?: string
  /** Injected so tests can move the clock. */
  now?: number
}

interface AttemptRecord { id: string; at: number; uncertain?: boolean }

/**
 * The key is per (user, service, lawyer, payment method), and survives price
 * changes and page reloads until the order is confirmed.
 *
 * Why not a fresh key whenever the price changes: if the first request actually
 * went through but its answer was lost, and the lawyer then changed the price,
 * a new key on the confirm click would buy the document a second time. The same
 * key lets the server hand back the order that already exists.
 *
 * Why per payment method: the key makes a coins order idempotent. Reusing it for
 * a Razorpay attempt could settle the payment into the earlier coins order and
 * leave the person charged with nothing new to show for it.
 */
export function requestKeyName(slug: string, lawyerId: string, payMethod: PayMethod, userId = ''): string {
  return `lx:order-attempt:${userId}:${slug}:${lawyerId}:${payMethod}`
}

function parseAttempt(raw: string | null | undefined, now: number): AttemptRecord | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<AttemptRecord>
    if (!isUuid(v.id) || typeof v.at !== 'number') return null
    if (now - v.at > ATTEMPT_TTL_MS || v.at > now + 60_000) return null
    return { id: v.id, at: v.at, uncertain: v.uncertain === true }
  } catch { return null }
}

function readAttempt(store: KeyValueStore | null, name: string, now: number): AttemptRecord | null {
  try {
    const rec = parseAttempt(store?.getItem(name), now)
    if (rec) return rec
  } catch { /* fall through to memory */ }
  return parseAttempt(memoryKeys.get(name), now)
}

function writeAttempt(store: KeyValueStore | null, name: string, rec: AttemptRecord): void {
  const raw = JSON.stringify(rec)
  memoryKeys.set(name, raw)
  try { store?.setItem(name, raw) } catch { /* memory copy is enough */ }
}

export function getRequestId(
  store: KeyValueStore | null,
  newId: () => string,
  slug: string,
  lawyerId: string,
  payMethod: PayMethod,
  opts: AttemptOpts = {},
): string {
  const name = requestKeyName(slug, lawyerId, payMethod, opts.userId)
  const now = opts.now ?? Date.now()
  const existing = readAttempt(store, name, now)
  if (existing) return existing.id
  const fresh = newId()
  writeAttempt(store, name, { id: fresh, at: now })
  return fresh
}

/**
 * Remembers that the last request for this attempt got no clear answer, so the
 * order may exist. Survives a reload: the screen stays locked to "retry the same
 * order" instead of letting the person start something different.
 */
export function markAttemptUncertain(
  store: KeyValueStore | null, slug: string, lawyerId: string, payMethod: PayMethod, opts: AttemptOpts = {},
): void {
  const name = requestKeyName(slug, lawyerId, payMethod, opts.userId)
  const now = opts.now ?? Date.now()
  const rec = readAttempt(store, name, now)
  if (rec) writeAttempt(store, name, { ...rec, uncertain: true })
}

export function isAttemptUncertain(
  store: KeyValueStore | null, slug: string, lawyerId: string, payMethod: PayMethod, opts: AttemptOpts = {},
): boolean {
  const name = requestKeyName(slug, lawyerId, payMethod, opts.userId)
  return readAttempt(store, name, opts.now ?? Date.now())?.uncertain === true
}

/** Call once the order is confirmed (or the person starts over on purpose). */
export function clearRequestId(
  store: KeyValueStore | null,
  slug: string,
  lawyerId: string,
  payMethod: PayMethod,
  opts: AttemptOpts = {},
): void {
  const name = requestKeyName(slug, lawyerId, payMethod, opts.userId)
  memoryKeys.delete(name)
  try { store?.removeItem(name) } catch { /* nothing to clear */ }
}

// ── No double submit ──────────────────────────────────────────────────────────

/**
 * A synchronous latch. React state updates are asynchronous, so two quick clicks
 * can both see `busy === false` and both fire. The latch flips immediately, in
 * the same tick as the first click, so the second one is refused outright.
 */
export function createSubmitGate() {
  let inFlight = false
  return {
    tryEnter(): boolean {
      if (inFlight) return false
      inFlight = true
      return true
    },
    leave(): void { inFlight = false },
    get busy(): boolean { return inFlight },
  }
}

// ── Placing an order ──────────────────────────────────────────────────────────

export interface PlaceOrderInput {
  serviceSlug: string
  lawyerId: string
  payMethod: PayMethod
  customerNotes?: string
  /** The price (paise) on screen when the person pressed Pay. */
  expectedPricePaise: number
  /** What the platform adds on top of it, as shown beside it. */
  platformFeePaise?: number
  clientRequestId: string
}

/** What an order costs in all. The note is null where no platform fee is charged. */
export function orderCost(pricePaise: number, platformFeePaise: number): { totalPaise: number; feeNote: string | null } {
  return {
    totalPaise: pricePaise + platformFeePaise,
    feeNote: platformFeePaise > 0 ? `Platform fee ${formatPaise(platformFeePaise)} is non-refundable, even if the order is cancelled` : null,
  }
}

export interface RazorpayHandoff {
  orderId: string
  amount: number
  currency: string
  keyId: string
  testMode?: boolean
}

export interface CreatedOrder {
  id: string
  orderNumber?: string
  serviceSlug?: string
  lawyerId?: string | null
  status: string
  pricePaise: number | null
  payMethod?: string
}

export type CreateResponse =
  | { paid: true; order: CreatedOrder; deduped?: boolean }
  | { paid: false; razorpay: RazorpayHandoff }

export type PlaceOrderFailure =
  /** The lawyer changed the price. Show `pricePaise` and ask again. Nothing was charged. */
  | { ok: false; kind: 'price_changed'; pricePaise: number; message: string }
  | { ok: false; kind: 'insufficient_funds'; message: string }
  | { ok: false; kind: 'not_signed_in'; message: string }
  | { ok: false; kind: 'wrong_account'; message: string }
  /** The lawyer or service is no longer available. Nothing was charged. */
  | { ok: false; kind: 'unavailable'; message: string }
  /**
   * We cannot tell whether the order went through (no answer, or a server error
   * after the request may have been processed). The person must NOT start a new
   * order; retrying with the same key is safe and "My orders" shows the truth.
   */
  | { ok: false; kind: 'unknown_outcome'; message: string }
  /** A refusal we have no special handling for. Nothing was charged. */
  | { ok: false; kind: 'rejected'; message: string }

export type PlaceOrderResult =
  | { ok: true; kind: 'paid'; order: CreatedOrder; deduped: boolean }
  | { ok: true; kind: 'needs_payment'; razorpay: RazorpayHandoff }
  | PlaceOrderFailure

interface ApiErrorLike { status: number; code?: string; body?: Record<string, unknown>; message: string }

function isApiErrorLike(e: unknown): e is ApiErrorLike {
  return typeof e === 'object' && e !== null
    && typeof (e as { status?: unknown }).status === 'number'
    && typeof (e as { message?: unknown }).message === 'string'
}

/** Turns whatever the request threw into one of the outcomes the screen handles. */
export function classifyPlaceOrderError(err: unknown): PlaceOrderFailure {
  if (!isApiErrorLike(err)) {
    // A fetch that never got an answer. The request may have reached the server.
    return {
      ok: false, kind: 'unknown_outcome',
      message: 'We could not confirm whether your order was placed. Please check My orders before trying again — retrying here is safe and will not charge you twice.',
    }
  }
  const { status, code, body } = err

  if (status === 409 && code === 'PRICE_CHANGED') {
    const p = body?.pricePaise
    if (typeof p === 'number' && Number.isInteger(p) && p > 0) {
      return { ok: false, kind: 'price_changed', pricePaise: p, message: err.message }
    }
    // A price-changed answer with no usable price: we cannot show a number, so
    // we must not let the person confirm one.
    return { ok: false, kind: 'rejected', message: 'The price changed. Please reload this page to see the current price.' }
  }
  if (status === 402 || code === 'INSUFFICIENT_FUNDS') {
    return { ok: false, kind: 'insufficient_funds', message: err.message }
  }
  if (status === 401) {
    return { ok: false, kind: 'not_signed_in', message: 'Please sign in again to place your order.' }
  }
  if (status === 403) {
    // A missing or stale CSRF token is also a 403. Telling a real client they
    // are "the wrong account" would be both false and a dead end.
    if (/csrf/i.test(err.message)) {
      return { ok: false, kind: 'rejected', message: 'Your session needs refreshing. Please reload this page and try again. Nothing was charged.' }
    }
    return { ok: false, kind: 'wrong_account', message: 'Only client accounts can order documents.' }
  }
  if (status === 409 || status === 404) {
    return { ok: false, kind: 'unavailable', message: err.message }
  }
  if (status >= 500) {
    return {
      ok: false, kind: 'unknown_outcome',
      message: 'Something went wrong on our side, and we cannot tell whether your order was placed. Check My orders before trying again — retrying here is safe.',
    }
  }
  return { ok: false, kind: 'rejected', message: err.message }
}

/**
 * Asks the server to place the order.
 *
 * Refuses to send anything unless the price on screen is a real positive whole
 * number of paise, and returns Razorpay only when the amount Razorpay will charge
 * equals that on-screen price and platform fee — the last line of defence against opening a
 * payment sheet for a number the person did not agree to.
 */
export async function placeOrder(
  post: (body: PlaceOrderInput) => Promise<CreateResponse>,
  input: PlaceOrderInput,
): Promise<PlaceOrderResult> {
  if (!Number.isInteger(input.expectedPricePaise) || input.expectedPricePaise <= 0) {
    return { ok: false, kind: 'rejected', message: 'The price is not available. Please reload this page.' }
  }
  if (!isUuid(input.clientRequestId)) {
    return { ok: false, kind: 'rejected', message: 'Could not start the order safely. Please reload this page.' }
  }

  let res: CreateResponse
  try {
    res = await post(input)
  } catch (err) {
    return classifyPlaceOrderError(err)
  }

  const asString = (v: unknown): v is string => typeof v === 'string' && v.length > 0

  if (res.paid === true) {
    const order = (res as { order?: Partial<CreatedOrder> }).order
    // "Paid" with nothing to open: the money may have moved, so this is not a
    // failure we can call harmless. Send the person to My orders, not a retry.
    if (!order || !asString(order.id)) {
      return {
        ok: false, kind: 'unknown_outcome',
        message: 'We could not read the confirmation for your order. Please check My orders before trying again — retrying here is safe.',
      }
    }
    return { ok: true, kind: 'paid', order: order as CreatedOrder, deduped: Boolean((res as { deduped?: boolean }).deduped) }
  }
  if (res.paid === false && res.razorpay) {
    const r = res.razorpay
    // A coins order must never turn into a card payment.
    if (input.payMethod !== 'razorpay') {
      return { ok: false, kind: 'rejected', message: 'Unexpected answer from the server. Nothing was charged.' }
    }
    if (!asString(r.orderId) || !asString(r.keyId) || r.currency !== 'INR' || !Number.isInteger(r.amount)) {
      return { ok: false, kind: 'rejected', message: 'The payment could not be set up safely, so nothing was charged. Please try again.' }
    }
    if (r.amount !== orderCost(input.expectedPricePaise, input.platformFeePaise ?? 0).totalPaise) {
      return {
        ok: false, kind: 'rejected',
        message: 'The payment amount did not match the price you were shown, so nothing was charged. Please reload this page and try again.',
      }
    }
    return { ok: true, kind: 'needs_payment', razorpay: r }
  }
  return { ok: false, kind: 'rejected', message: 'Unexpected answer from the server. Nothing was charged.' }
}

// ── Razorpay: a payment that went through but is not yet confirmed ────────────

/** What our server needs to confirm a captured payment. */
export interface PendingPayment {
  razorpayOrderId: string
  razorpayPaymentId: string
  razorpaySignature: string
}

/** What we keep: the payment, plus whose it is and what it was for. */
export interface PendingRecord extends PendingPayment {
  userId: string
  serviceSlug: string
  lawyerId: string
  savedAt: number
}

/** After this long the server's own webhook has certainly settled it. */
export const PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000

const pendingName = (userId: string) => `lx:order-pending-payment:${userId}`
const memoryPending = new Map<string, string>()

/**
 * Written the instant Razorpay reports success, BEFORE we ask our server to
 * confirm it. If the confirm call fails or the tab closes, the payment is real
 * but the order may not show yet (the server's webhook usually settles it). This
 * record lets the person retry the confirmation instead of paying again.
 *
 * Kept per person (a second account on the same browser never sees it) and in
 * durable storage, so closing the tab does not lose it.
 */
export function savePendingPayment(store: KeyValueStore | null, p: PendingRecord): void {
  const raw = JSON.stringify(p)
  memoryPending.set(pendingName(p.userId), raw)
  try { store?.setItem(pendingName(p.userId), raw) } catch { /* memory copy is enough */ }
}

function parsePending(raw: string | null | undefined, userId: string, now: number): PendingRecord | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<PendingRecord>
    if (typeof v.razorpayOrderId === 'string' && typeof v.razorpayPaymentId === 'string'
      && typeof v.razorpaySignature === 'string' && v.userId === userId
      && typeof v.savedAt === 'number' && now - v.savedAt <= PENDING_TTL_MS) {
      return {
        razorpayOrderId: v.razorpayOrderId, razorpayPaymentId: v.razorpayPaymentId,
        razorpaySignature: v.razorpaySignature, userId,
        serviceSlug: typeof v.serviceSlug === 'string' ? v.serviceSlug : '',
        lawyerId: typeof v.lawyerId === 'string' ? v.lawyerId : '',
        savedAt: v.savedAt,
      }
    }
  } catch { /* corrupt record: treat as none */ }
  return null
}

export function loadPendingPayment(store: KeyValueStore | null, userId: string, now = Date.now()): PendingRecord | null {
  if (!userId) return null
  try {
    const rec = parsePending(store?.getItem(pendingName(userId)), userId, now)
    if (rec) return rec
  } catch { /* fall through to memory */ }
  return parsePending(memoryPending.get(pendingName(userId)), userId, now)
}

export function clearPendingPayment(store: KeyValueStore | null, userId: string): void {
  memoryPending.delete(pendingName(userId))
  try { store?.removeItem(pendingName(userId)) } catch { /* nothing to clear */ }
}

/** Waits (ms) between automatic attempts to confirm a captured payment. */
export const VERIFY_RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000] as const

export type VerifyFailure =
  /** Network, server error, rate limit: the payment is safe, try again shortly. */
  | 'retry'
  /** Signed out: sign in again, then the confirmation can be retried. */
  | 'sign_in'
  /** The server will not confirm it (bad signature, not found). Retrying will not help; support must look. */
  | 'definitive'

export function classifyVerifyError(err: unknown): VerifyFailure {
  if (!isApiErrorLike(err)) return 'retry'
  if (err.status === 401) return 'sign_in'
  if (err.status >= 500 || err.status === 408 || err.status === 429) return 'retry'
  return 'definitive'
}

// ── Order page: what the person may do ────────────────────────────────────────

export interface OrderFacts {
  status: string
  payMethod?: string
  revisionCount: number
  maxRevisions: number
}

/** Cancel is offered only before the lawyer accepts — the server enforces it too. */
export function canCancel(o: Pick<OrderFacts, 'status'>): boolean {
  return o.status === 'new'
}

export function revisionsLeft(o: Pick<OrderFacts, 'revisionCount' | 'maxRevisions'>): number {
  return Math.max(0, o.maxRevisions - o.revisionCount)
}

export function canRequestRevision(o: OrderFacts): boolean {
  return o.status === 'delivered' && revisionsLeft(o) > 0
}

export function canApprove(o: Pick<OrderFacts, 'status'>): boolean {
  return o.status === 'delivered'
}

export function canRate(o: Pick<OrderFacts, 'status'>): boolean {
  return o.status === 'delivered' || o.status === 'completed'
}

export type RefundMethod = 'coins' | 'razorpay'

/**
 * Where a cancelled order's money can go back to. LX coins is the default. An
 * order paid with coins can only be refunded to coins (the server enforces it);
 * offering "original payment" there would be a choice that does not exist.
 */
export function refundChoices(o: Pick<OrderFacts, 'payMethod'>): RefundMethod[] {
  return o.payMethod === 'razorpay' ? ['coins', 'razorpay'] : ['coins']
}

export const DEFAULT_REFUND_METHOD: RefundMethod = 'coins'

/** The least a client writes when asking for a change. The server checks it too. */
export const MIN_REVISION_NOTE = 5

export function validateRevisionNote(note: string, max = 2000): string | null {
  if (note.trim().length < MIN_REVISION_NOTE) return 'Tell your lawyer what to change.'
  if (note.trim().length > max) return `Keep the note under ${max} characters.`
  return null
}

export function validateRating(rating: number, comment: string): string | null {
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return 'Choose a rating from 1 to 5.'
  if (comment.trim().length > 2000) return 'Keep the comment under 2000 characters.'
  return null
}

// ── The acceptance window ─────────────────────────────────────────────────────

export interface Countdown {
  expired: boolean
  remainingMs: number
  /** "47h 12m left", "Under a minute left", or "" when the deadline is unknown. */
  label: string
}

export function acceptCountdown(deadlineIso: string | null | undefined, nowMs: number): Countdown {
  const deadline = deadlineIso ? Date.parse(deadlineIso) : NaN
  if (!Number.isFinite(deadline)) return { expired: false, remainingMs: 0, label: '' }
  const remainingMs = deadline - nowMs
  if (remainingMs <= 0) return { expired: true, remainingMs: 0, label: 'The acceptance window has ended' }
  const totalMinutes = Math.floor(remainingMs / 60_000)
  if (totalMinutes < 1) return { expired: false, remainingMs, label: 'Under a minute left' }
  const h = Math.floor(totalMinutes / 60)
  const m = totalMinutes % 60
  return { expired: false, remainingMs, label: h > 0 ? `${h}h ${m}m left` : `${m}m left` }
}

// ── Timeline ──────────────────────────────────────────────────────────────────

export interface TimelineEntryIn { status: string; note: string | null; createdAt: string }

export interface TimelineStep {
  key: string
  title: string
  note: string | null
  at: string
  /** True for the "Refund delayed — being reviewed" row, which deserves emphasis. */
  delayed: boolean
}

/** The backend writes this note when a refund could not be completed promptly. */
export function isRefundDelayedNote(note: string | null | undefined): boolean {
  return typeof note === 'string' && /^refund delayed/i.test(note.trim())
}

export function buildTimeline(entries: readonly TimelineEntryIn[]): TimelineStep[] {
  return entries.map((e, i) => {
    const delayed = isRefundDelayedNote(e.note)
    return {
      key: `${i}-${e.createdAt}`,
      title: delayed ? 'Refund delayed' : timelineTitle(e.status),
      // The delayed row's note is its own title plus "being reviewed"; show the
      // explanation rather than repeating the title.
      note: delayed ? 'Your refund is being reviewed. You do not need to do anything.' : e.note,
      at: e.createdAt,
      delayed,
    }
  })
}

function timelineTitle(status: string): string {
  switch (status) {
    case 'new': return 'Order placed'
    case 'accepted': return 'Accepted by the lawyer'
    case 'in_progress': return 'Work in progress'
    case 'awaiting_client': return 'Waiting for your input'
    case 'delivered': return 'Document delivered'
    case 'completed': return 'Completed'
    case 'cancelled': return 'Cancelled'
    case 'refunded': return 'Refunded'
    default: return statusLabel(status)
  }
}

export interface RefundFacts {
  method: string | null
  amountPaise: number | null
  bonusPaise: number | null
  refundedAt: string | null
}

export type RefundState =
  | { state: 'none' }
  | { state: 'pending' }
  | { state: 'delayed' }
  | { state: 'done'; method: string | null; amountPaise: number | null; bonusPaise: number | null }

/** One answer to "where is my money?" for a cancelled or refunded order. */
export function refundState(
  order: { status: string; refund: RefundFacts },
  timeline: readonly TimelineEntryIn[],
): RefundState {
  if (order.refund.refundedAt || order.status === 'refunded') {
    return { state: 'done', method: order.refund.method, amountPaise: order.refund.amountPaise, bonusPaise: order.refund.bonusPaise }
  }
  if (order.status !== 'cancelled') return { state: 'none' }
  if (timeline.some(t => isRefundDelayedNote(t.note))) return { state: 'delayed' }
  return { state: 'pending' }
}

// ── Lawyer queue ──────────────────────────────────────────────────────────────

export type QueueTab = 'new' | 'active' | 'delivered' | 'closed'

export function queueTabFor(status: string): QueueTab {
  switch (status) {
    case 'new': return 'new'
    case 'accepted':
    case 'in_progress':
    case 'awaiting_client': return 'active'
    case 'delivered': return 'delivered'
    default: return 'closed'
  }
}

export type LawyerAction = 'accept' | 'start' | 'deliver'

/** The one next step a lawyer can take on an order, or null when it is not theirs to move. */
export function lawyerActions(status: string): LawyerAction[] {
  switch (status) {
    case 'new': return ['accept']
    case 'accepted': return ['start']
    // awaiting_client can only be reached by the lawyer asking for input (not
    // offered in this release), but the server still lets them deliver from it.
    case 'in_progress':
    case 'awaiting_client': return ['deliver']
    default: return []
  }
}

// ── Files ─────────────────────────────────────────────────────────────────────

interface PickedFile { name: string; size: number; type: string }

/** Checked before uploading, to save a wasted wait. The server remains the authority. */
function validateFile(file: PickedFile, maxMb: number, types: readonly string[], extensions: readonly string[], refusal: string): string | null {
  if (file.size <= 0) return 'That file is empty.'
  if (file.size > maxMb * 1024 * 1024) return `That file is over ${maxMb} MB. Please choose a smaller one.`
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : ''
  // Browsers sometimes report an empty type; accept on extension then and let
  // the server's own check decide. A present-but-wrong type is refused.
  return (file.type ? types.includes(file.type) : extensions.includes(ext)) ? null : refusal
}

/** What can be sent in the order chat. */
export function validateChatFile(file: PickedFile): string | null {
  return validateFile(file, 15, ['application/pdf', 'image/jpeg', 'image/png'], ['pdf', 'jpg', 'jpeg', 'png'], 'Only PDF, JPG or PNG files can be sent.')
}

export const DEFAULT_DELIVERABLE_MAX_MB = 20
/** Files in one version. */
export const MAX_DELIVERABLE_FILES = 10

/** The files of one delivery: 1 to 10 PDFs. The first problem found, or null. */
export function validateDeliverables(files: readonly PickedFile[], maxMb: number = DEFAULT_DELIVERABLE_MAX_MB): string | null {
  if (files.length === 0) return 'Choose the finished document.'
  if (files.length > MAX_DELIVERABLE_FILES) return `You can deliver up to ${MAX_DELIVERABLE_FILES} files at once.`
  const limit = Number.isFinite(maxMb) && maxMb > 0 ? maxMb : DEFAULT_DELIVERABLE_MAX_MB
  for (const f of files) {
    const bad = validateFile(f, limit, ['application/pdf'], ['pdf'], 'Only PDF files can be delivered.')
    if (bad) return files.length > 1 ? `${f.name}: ${bad}` : bad
  }
  return null
}

/** Newest version first, each with its files. */
export function groupVersions<T extends { version: number }>(files: readonly T[]): { version: number; files: T[] }[] {
  const byVersion = new Map<number, T[]>()
  for (const f of files) byVersion.set(f.version, [...(byVersion.get(f.version) ?? []), f])
  return [...byVersion].map(([version, list]) => ({ version, files: list })).sort((a, b) => b.version - a.version)
}

// ── Where the work stands, in the lawyer's words ──────────────────────────────

const WORK_LABEL: Record<string, string> = {
  draft: 'Draft',
  revision_1: 'Revision 1',
  revision_2: 'Revision 2',
  revision_3: 'Revision 3 (free)',
  revision_3_paid: 'Revision 3 (paid)',
  delivered: 'Delivered',
  approved: 'Approved',
  disputed: 'Disputed',
}

/** Null for one we do not know, so the caller falls back to the order's status. */
export function workLabel(status: string | null | undefined): string | null {
  return (status && WORK_LABEL[status]) || null
}

// ── Lawyer pricing ────────────────────────────────────────────────────────────

export const DEFAULT_MIN_OFFERING_PAISE = 9_900

export function validateOfferingPrice(
  paise: number | null,
  minPaise: number = DEFAULT_MIN_OFFERING_PAISE,
): string | null {
  if (paise === null) return 'Enter a price in rupees, for example 499 or 499.50.'
  if (paise < minPaise) return `The minimum price is ${formatPaise(minPaise)}.`
  return null
}

export function validateTurnaround(days: number | null): string | null {
  if (days === null || !Number.isInteger(days) || days < 1 || days > 60) return 'Turnaround must be a whole number of days, from 1 to 60.'
  return null
}

/**
 * What a lawyer keeps of a price before TDS, for the live preview while they
 * type. Same rounding as the server's lawyerTakeHomeBeforeTdsPaise; once saved,
 * the server's own sentence replaces it.
 */
export function takeHomePreviewPaise(pricePaise: number, feeRate: number): number {
  if (!Number.isFinite(pricePaise) || pricePaise <= 0) return 0
  const rate = Number.isFinite(feeRate) && feeRate >= 0 && feeRate < 1 ? feeRate : 0.2
  return Math.round(pricePaise * (1 - rate))
}

// ── What the client asked a lawyer to change ──────────────────────────────────

export interface RevisionRequest {
  number: number
  /** The client's own words; null when they sent none. */
  note: string | null
  at: string
  /** True once the lawyer has delivered again since the request. */
  addressed: boolean
}

/**
 * The most recent revision request in an order's timeline. The backend records
 * it as "Client requested revision #N" with ": <note>" appended when the client
 * wrote one. There is no chat in this release, so this note is the ONLY channel
 * the client has to say what is wrong — the lawyer's screen must show it.
 */
export function latestRevisionRequest(entries: readonly TimelineEntryIn[]): RevisionRequest | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const m = /^Client requested revision #(\d+)(?::\s*([\s\S]*))?$/.exec((entries[i].note ?? '').trim())
    if (!m) continue
    const note = m[2]?.trim()
    return {
      number: Number(m[1]),
      note: note ? note : null,
      at: entries[i].createdAt,
      addressed: entries.slice(i + 1).some(e => e.status === 'delivered'),
    }
  }
  return null
}
