/**
 * Rules of the order room (chat, voice, add-ons, revisions), with no React, no
 * fetch and no imports, so they can be tested directly. The contract is
 * legalX-backend/docs/API_ORDER_ROOM.md; who may do what comes from the server's
 * `room.actions`, never from here.
 */

// ── Shapes ────────────────────────────────────────────────────────────────────

export interface RoomAttachment { name: string; mime: string; url: string | null }

export interface RoomMessage {
  id: string
  /** Increases, but is not consecutive: a gap is not a lost message. */
  seq: number
  mine: boolean
  senderRole: 'client' | 'lawyer'
  body: string | null
  maskCategories: string[]
  attachment: RoomAttachment | null
  createdAt: string
}

export interface CallState {
  id: string
  status: 'ringing' | 'active'
  startedByMe: boolean
  startedAt: string | null
  expiresAt: string | null
}

// ── Chat ──────────────────────────────────────────────────────────────────────

/** Oldest → newest, one of each. The later copy wins: its file link is fresher. */
export function mergeMessages(prev: RoomMessage[], incoming: readonly RoomMessage[]): RoomMessage[] {
  if (incoming.length === 0) return prev
  const byId = new Map(prev.map(m => [m.id, m]))
  for (const m of incoming) byId.set(m.id, m)
  return [...byId.values()].sort((a, b) => a.seq - b.seq)
}

export interface SendAttempt { id: string; fingerprint: string }

/**
 * One `clientMessageId` per message: sending the same thing again after a lost
 * reply must return the first copy rather than post a second.
 */
export function reusableSendId(prev: SendAttempt | null, fingerprint: string, newId: () => string): SendAttempt {
  return prev && prev.fingerprint === fingerprint ? prev : { id: newId(), fingerprint }
}

/** The base interval, or 10 s, 20 s, 40 s after a 429 or a server error. */
export function pollDelayMs(baseMs: number, failures: number): number {
  if (failures <= 0) return baseMs
  return Math.max(baseMs, Math.min(40_000, 10_000 * 2 ** (failures - 1)))
}

// ── Voice ─────────────────────────────────────────────────────────────────────

export function shouldRing(call: Pick<CallState, 'status' | 'startedByMe'> | null | undefined): boolean {
  return !!call && call.status === 'ringing' && !call.startedByMe
}

/** When to fetch the next token: about 60 s early. A missed renewal ends the call. */
export function renewDelayMs(tokenTtlSeconds: number): number {
  if (!Number.isFinite(tokenTtlSeconds) || tokenTtlSeconds <= 0) return 30_000
  const early = tokenTtlSeconds > 90 ? tokenTtlSeconds - 60 : tokenTtlSeconds / 2
  return Math.max(5_000, Math.round(early * 1000))
}

export function secondsUntil(iso: string | null | undefined, nowMs: number): number | null {
  const at = iso ? Date.parse(iso) : NaN
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - nowMs) / 1000)) : null
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

// ── Notifications ─────────────────────────────────────────────────────────────

const SCREEN_HASH: Record<string, string> = {
  order_chat: '#chat',
  order_call: '#chat', // the call controls sit at the top of the chat
  order_addons: '#addons',
  order_revision: '#revision',
}

const ORDER_PATH = /^\/(orders|lawyer-dashboard\/documents)\/[^/?#]+$/

/** Where a tap on a notification goes: the order, at the part it is about. */
export function notificationHref(n: { link?: string | null; data?: Record<string, unknown> | null }): string | null {
  const link = n.link ?? null
  if (!link) return null
  // The server links review requests to the documents list; the queue is its own page.
  if (link === '/admin/documents' && n.data?.event === 'review_requested') return '/admin/order-reviews'
  const screen = typeof n.data?.screen === 'string' ? n.data.screen : ''
  if (screen === 'open_offers' && link === '/lawyer-dashboard/documents') return `${link}?tab=offers`
  return ORDER_PATH.test(link) ? link + (SCREEN_HASH[screen] ?? '') : link
}

// ── The client's dashboard alert ──────────────────────────────────────────────

export interface AlertOrder { id: string; status: string; serviceSlug: string; lawyerId: string | null }
export interface AlertNotice {
  id: string
  title: string
  is_read: boolean
  link: string | null
  data?: Record<string, unknown> | null
}
export interface OrderAlert { key: string; href: string; text: string; serviceSlug: string | null }

export function orderAlerts(orders: readonly AlertOrder[], notices: readonly AlertNotice[]): OrderAlert[] {
  const out: OrderAlert[] = []
  const seen = new Set<string>()
  const add = (a: OrderAlert) => { if (!seen.has(a.href)) { seen.add(a.href); out.push(a) } }

  for (const o of orders) {
    const href = `/orders/${o.id}`
    const base = { key: o.id, href, serviceSlug: o.serviceSlug }
    if (o.status === 'delivered') add({ ...base, text: 'Your document is ready to review' })
    else if (o.status === 'awaiting_client') add({ ...base, text: 'Your lawyer needs information from you' })
    else if (o.status === 'new' && !o.lawyerId) add({ ...base, text: 'Waiting for another verified lawyer to take it — you can still cancel' })
  }
  for (const n of notices) {
    if (n.is_read || typeof n.data?.orderId !== 'string') continue
    const href = notificationHref(n)
    if (!href) continue
    // The order line above already covers "open this order".
    add({ key: n.id, href, text: n.title, serviceSlug: orders.find(o => o.id === n.data!.orderId)?.serviceSlug ?? null })
  }
  return out
}

// ── Add-ons ───────────────────────────────────────────────────────────────────

export function addonView(a: { status: string; refundedAt: string | null }): { label: string; open: boolean } {
  if (a.status === 'quoted') return { label: 'Quoted', open: true }
  if (a.status === 'paid') return { label: a.refundedAt ? 'Refunded' : 'Paid', open: false }
  if (a.status === 'declined') return { label: 'Declined', open: false }
  if (a.status === 'cancelled') return { label: 'Withdrawn', open: false }
  return { label: a.status, open: false }
}

// ── Checkout ──────────────────────────────────────────────────────────────────

/** `null` = not chosen. The choice is required and nothing is pre-selected. */
export function canLeaveCheckout(openOfferConsent: boolean | null): boolean {
  return openOfferConsent !== null
}

// ── Filing details ────────────────────────────────────────────────────────────

export type FilingValue = string | number | boolean | null
export interface FilingRow { name: string; value: string; original?: FilingValue }

export function filingToRows(data: Record<string, FilingValue> | null | undefined): FilingRow[] {
  return Object.entries(data ?? {}).map(([name, v]) => ({ name, value: v === null ? '' : String(v), original: v }))
}

/** The server replaces the whole form, so every row goes back, untouched ones as they were. */
export function rowsToFiling(rows: readonly FilingRow[]):
  { ok: true; data: Record<string, FilingValue> } | { ok: false; message: string } {
  const data: Record<string, FilingValue> = {}
  for (const row of rows) {
    const name = row.name.trim()
    if (!name && !row.value) continue
    if (!name) return { ok: false, message: 'Every field needs a name.' }
    if (name.length > 64) return { ok: false, message: 'Field names can be up to 64 characters.' }
    if (name in data) return { ok: false, message: `"${name}" is there twice.` }
    if (row.value.length > 2000) return { ok: false, message: `"${name}" is over 2000 characters.` }
    const unchanged = row.original !== undefined && row.value === (row.original === null ? '' : String(row.original))
    data[name] = unchanged ? row.original! : row.value
  }
  if (Object.keys(data).length > 60) return { ok: false, message: 'The form holds up to 60 fields.' }
  return { ok: true, data }
}

// ── Consultation top-up ───────────────────────────────────────────────────────

/** The backend's ceiling on a consultation's hold. */
export const MAX_HELD_MINUTES = 120

/**
 * The total minutes to ask for with a top-up. A request, not a price: the server
 * holds only what the balance really covers.
 */
export function extendTarget(heldMinutes: number, topupPaise: number, feePerMinute: number | null | undefined): number | null {
  if (!feePerMinute || feePerMinute <= 0) return null
  const bought = Math.floor(topupPaise / Math.round(feePerMinute * 100))
  const total = Math.min(MAX_HELD_MINUTES, Math.max(0, Math.floor(heldMinutes)) + bought)
  return total >= 1 ? total : null
}

// ── Admin settings ────────────────────────────────────────────────────────────

export function settingChanges(current: Record<string, number>, edited: Record<string, string>):
  { ok: true; changes: Record<string, number> } | { ok: false; key: string } {
  const changes: Record<string, number> = {}
  for (const [key, raw] of Object.entries(edited)) {
    const n = Number(raw)
    if (!raw.trim() || !Number.isFinite(n)) return { ok: false, key }
    if (n !== current[key]) changes[key] = n
  }
  return { ok: true, changes }
}
