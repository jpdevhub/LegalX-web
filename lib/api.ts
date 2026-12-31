/**
 * LegalX API Client
 * 
 * All data fetching goes through the Next.js proxy (rewrites in next.config.ts)
 * which forwards to the Express backend. This makes cookies work cross-origin.
 * No Supabase keys, anon keys, or service role keys exist in this file.
 * Authentication tokens live exclusively in HttpOnly cookies managed by the backend.
 */

import type { BankDetailsInput } from './bankDetails'
import type { WalletBuckets } from './walletText'

const BACKEND_URL = process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000'
const CSRF_COOKIE_NAME = 'csrf_token'
const CSRF_HEADER_NAME = 'x-csrf-token'

let csrfPromise: Promise<string | undefined> | null = null

function getCsrfToken(): string | undefined {
  if (typeof document === 'undefined') return undefined
  const match = document.cookie.match(new RegExp(`(^| )${CSRF_COOKIE_NAME}=([^;]+)`))
  return match ? decodeURIComponent(match[2]) : undefined
}

/**
 * Base URL for fetch — relative in the browser, absolute during SSR.
 *
 * The server branch reads BACKEND_URL first, which is the variable
 * next.config.ts already requires for its rewrites. It previously read only
 * NEXT_PUBLIC_BACKEND_URL, so a deployment that set BACKEND_URL alone — the
 * one the config file tells you to set — had every server render fetching
 * http://localhost:4000 and failing. Read at call time rather than inlined at
 * build time, so a value set in the dashboard applies without a rebuild.
 */
function getBaseUrl(): string {
  if (typeof window !== 'undefined') return '' // Client: use Next.js rewrites
  return process.env.BACKEND_URL
    || process.env.NEXT_PUBLIC_BACKEND_URL
    || BACKEND_URL
}

// Fetch CSRF token from backend via Next.js proxy (sets cookie)
async function fetchCsrfToken(): Promise<string | undefined> {
  // Use cached promise only if already in-flight — never cache a failure
  if (csrfPromise) return csrfPromise

  csrfPromise = (async () => {
    try {
      const baseUrl = getBaseUrl()
      const res = await fetch(`${baseUrl}/api/auth/csrf`, {
        credentials: 'include',
        signal: AbortSignal.timeout(5000), // 5 s hard timeout
      })
      if (res.ok) {
        const data = await res.json()
        return data.csrfToken as string
      }
    } catch {
      // Network error or timeout — fall through to cookie fallback
    }
    return getCsrfToken()
  })()

  // ⚠️ Critical: clear the promise slot after resolution so a future
  // call can retry on the next click (not reuse a stale/failed promise)
  csrfPromise.then(() => { csrfPromise = null }).catch(() => { csrfPromise = null })

  return csrfPromise
}

// Ensure CSRF token is available (fetches if needed)
async function ensureCsrfToken(): Promise<string | undefined> {
  const existing = getCsrfToken()
  if (existing) return existing
  return fetchCsrfToken()
}

type FetchOptions = RequestInit & { skipCredentials?: boolean; skipCsrf?: boolean }

/**
 * A non-2xx answer from the backend.
 *
 * Still an `Error` with the same friendly `message` every caller already reads,
 * so nothing that catches `err.message` changes. It additionally carries what a
 * money flow has to branch on: the HTTP status, the backend's machine `code`
 * (PRICE_CHANGED, INSUFFICIENT_FUNDS …) and the rest of the JSON body (the new
 * price rides along on PRICE_CHANGED).
 *
 * The distinction that matters most is what it is NOT: a network failure never
 * becomes an ApiError. "The server answered no" and "we never heard back" are
 * different facts, and only the second may have moved money.
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string | undefined
  readonly body: Record<string, unknown>
  /** What the server itself said; undefined when `message` is one of apiFetch's stock lines. */
  readonly serverMessage: string | undefined
  constructor(message: string, status: number, body: Record<string, unknown>) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
    this.serverMessage = typeof body.error === 'string' ? body.error : undefined
    this.code = typeof body.code === 'string' ? body.code : undefined
  }
}

/**
 * True when the backend has no such route yet.
 *
 * Express answers an unknown route with an HTML 404, while every 404 written by
 * a route ("No such account") carries a JSON `error`. Only the first means the
 * feature has not shipped.
 */
export function isEndpointMissing(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404 && err.serverMessage === undefined
}

/**
 * The CSRF header for a request that bypasses apiFetch (multipart uploads).
 * Fetches a token when the cookie is not there yet, exactly as apiFetch does, so
 * an upload never goes out without one.
 */
export async function apiCsrfHeaders(): Promise<Record<string, string>> {
  const token = await ensureCsrfToken()
  return token ? { [CSRF_HEADER_NAME]: token } : {}
}

// One shared refresh across concurrent 401s. A page that fires five requests
// at once must not trigger five refreshes — Supabase rotates refresh tokens,
// so the later calls would present an already-spent token and log the user out.
let refreshPromise: Promise<boolean> | null = null

/**
 * Set once the server says the refresh token is gone for good.
 *
 * Without it a dead session is retried forever: every caller found the expiry
 * on its own and every one tried to recover, which filled the console with
 * paired 401s on /me and /refresh while the page sat there empty.
 */
let sessionDead = false

/** Fires once when a session dies, so the app can send the user to sign in. */
export const SESSION_EXPIRED_EVENT = 'legalx:session-expired'

/** True when the server has told us the session cannot be recovered. */
export function isSessionDead(): boolean {
  return sessionDead
}

/** Re-arms everything after a successful sign-in. */
export function markSessionAlive(): void {
  sessionDead = false
  clearMeCache()
}

function markSessionDead(): void {
  if (sessionDead) return
  sessionDead = true
  clearMeCache()
  // One event, so callers do not each invent their own redirect.
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT))
  }
}

function refreshSession(): Promise<boolean> {
  // Already known dead: answer immediately instead of spending a round trip to
  // be told the same thing again.
  if (sessionDead) return Promise.resolve(false)
  if (refreshPromise) return refreshPromise

  refreshPromise = (async () => {
    try {
      const res = await fetch(`${getBaseUrl()}/api/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        signal: AbortSignal.timeout(8000),
      })
      if (res.ok) return true

      // Only 401/403 latch. A 500 or a cold start is a bad moment, not a dead
      // session — latching on those would sign everyone out during a blip.
      if (res.status === 401 || res.status === 403) markSessionDead()
      return false
    } catch {
      // Network error — assume transient, do not latch.
      return false
    }
  })()

  refreshPromise.finally(() => { refreshPromise = null })
  return refreshPromise
}

/**
 * Where to open a Server-Sent Events stream.
 *
 * Same-origin, through the /api rewrite, exactly like every other call — and
 * that is load-bearing. The session cookie is HttpOnly and was set on the
 * frontend's own origin, because login is proxied through this same rewrite.
 * Pointing EventSource straight at the backend host therefore sends no cookie
 * at all, and every connection comes back 401. That was tried, and the network
 * panel filled with 401 event-stream rows.
 *
 * EventSource cannot set an Authorization header, so a cross-origin stream
 * would need a short-lived token in the query string. Until there is a reason
 * to build that, the stream stays same-origin and the polling fallback in
 * IncomingCallListener covers the cases where it does not deliver.
 */
export function sseUrl(path: string): string {
  return path
}

export async function apiFetch<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { skipCredentials, skipCsrf, ...fetchOpts } = options
  const isMutation = ['POST', 'PATCH', 'PUT', 'DELETE'].includes((fetchOpts.method || 'GET').toUpperCase())

  const buildHeaders = async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(fetchOpts.headers as Record<string, string> || {}),
    }
    // Add CSRF token for mutations
    if (isMutation && !skipCsrf) {
      const csrfToken = await ensureCsrfToken()
      if (csrfToken) headers[CSRF_HEADER_NAME] = csrfToken
    }
    return headers
  }

  const baseUrl = getBaseUrl()
  const send = async () => fetch(`${baseUrl}${path}`, {
    ...fetchOpts,
    credentials: skipCredentials ? 'omit' : 'include', // sends HttpOnly cookies
    headers: await buildHeaders(),
  })

  let res = await send()

  // Access tokens last an hour. On a 401, spend the refresh cookie once and
  // replay the request — the user should never see "expired session" simply
  // for having the tab open too long.
  //
  // Excluded: the credential endpoints. Retrying /login on a 401 would turn a
  // wrong password into a refresh attempt, and retrying /refresh would recurse.
  // /api/auth/me is deliberately NOT excluded — it is the call the header and
  // the portal layouts use, so it is exactly where a silent recovery matters.
  const noRetry = ['/api/auth/login', '/api/auth/signup', '/api/auth/refresh',
                   '/api/auth/forgot-password', '/api/auth/reset-password']
  const isCredentialRoute = noRetry.some(p => path.startsWith(p))
  if (res.status === 401 && !isCredentialRoute && !skipCredentials) {
    if (await refreshSession()) {
      res = await send()
    }
  }

  if (!res.ok) {
    let body: Record<string, unknown> & { error?: string } = {}
    try { body = await res.json() } catch { /* ignore */ }
    const serverMsg = typeof body.error === 'string' ? body.error : undefined

    // Map common status codes to user-friendly messages
    const friendlyMessages: Record<number, string> = {
      400: serverMsg || 'Invalid request. Please check your input.',
      401: serverMsg || 'Invalid email or password.',
      403: serverMsg || 'Access denied.',
      404: serverMsg || 'Not found.',
      409: serverMsg || 'An account with this email already exists.',
      429: 'Too many attempts. Please wait a few minutes and try again.',
      500: 'Server error. Please try again in a moment.',
      502: 'Server is unavailable. Please try again shortly.',
      503: 'Service temporarily unavailable. Please try again.',
    }

    throw new ApiError(
      friendlyMessages[res.status] ?? serverMsg ?? `Request failed (${res.status})`,
      res.status,
      body,
    )
  }

  return res.json()
}

// Initialize CSRF token on client side
export function initCsrf(): Promise<string | undefined> {
  if (typeof window !== 'undefined') {
    return ensureCsrfToken()
  }
  return Promise.resolve(undefined)
}

// ── Auth ──────────────────────────────────────────────────────────────────────

export interface AuthUser {
  id: string
  email: string
  firstName: string
  lastName: string
  role: 'client' | 'lawyer' | 'admin'
  /** Remaining free consultation credit, in paise. Absent on older sessions. */
  freeCreditPaise?: number
  /**
   * Relative path that redirects to a freshly signed photo URL, or null.
   * Not a signed URL itself — those expire, and this is read on every load.
   */
  avatarUrl?: string | null
}

export async function apiLogin(email: string, password: string): Promise<AuthUser> {
  const data = await apiFetch<{ user: AuthUser }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  })
  // Clears the latch so the stream and the portals recover without a reload.
  markSessionAlive()
  return data.user
}

/** Step 1: Request a signup OTP. Validates all fields and sends a 6-digit code to the email. */
export async function apiSignupRequestOtp(params: {
  email: string
  password: string
  firstName: string
  lastName: string
  role: 'client' | 'lawyer'
}): Promise<{ message: string }> {
  return apiFetch('/api/auth/signup/request-otp', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}

/** Step 2: Verify the OTP and create the account. */
export async function apiSignupVerifyOtp(params: {
  email: string
  otp: string
  password: string
  firstName: string
  lastName: string
  role: 'client' | 'lawyer'
}): Promise<{ message: string }> {
  return apiFetch('/api/auth/signup/verify-otp', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}


/**
 * @deprecated Use apiSignupRequestOtp + apiSignupVerifyOtp instead.
 * Kept for backward compatibility — the backend now rejects this endpoint.
 */
export async function apiSignup(params: {
  email: string
  password: string
  firstName: string
  lastName: string
  role: 'client' | 'lawyer'
}): Promise<{ message: string }> {
  return apiFetch('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}

export async function apiLogout(): Promise<void> {
  try {
    await apiFetch('/api/auth/logout', { method: 'POST' })
  } finally {
    // Signed out either way — stops the stream and pollers chasing it.
    markSessionDead()
  }
}

/** Submit the contact / "Get in Touch" form. */
export async function apiContactSubmit(params: {
  name: string
  email: string
  subject: string
  message: string
}): Promise<{ message: string }> {
  return apiFetch('/api/contact', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}

/**
 * Request a password-recovery email. Resolves identically whether or not the
 * address is registered — the backend deliberately does not disclose that.
 * `origin` lets the backend build the reset link for whichever deployment the
 * user is actually on (localhost, preview, production); it is validated
 * server-side against the origin allowlist.
 */
export async function apiForgotPassword(email: string): Promise<{ message: string }> {
  return apiFetch('/api/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({
      email,
      origin: typeof window !== 'undefined' ? window.location.origin : undefined,
    }),
  })
}

/** Complete recovery with the one-time code emailed to the user. */
export async function apiResetPassword(
  email: string,
  otp: string,
  password: string
): Promise<{ message: string }> {
  return apiFetch('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify({ email, otp, password }),
  })
}

/**
 * Absolute URL for a relative API path such as AuthUser.avatarUrl.
 *
 * Those paths are relative on purpose — the backend redirects them to a freshly
 * signed link, so they never go stale in a long session.
 */
export function apiAssetUrl(path: string | null | undefined): string | null {
  if (!path) return null
  if (/^https?:\/\//i.test(path)) return path
  return `${getBaseUrl()}${path}`
}

/**
 * Who is signed in, shared across callers.
 *
 * Three components ask on mount — the header, the portal layout and the call
 * listener — and each round trip costs about a second and a half, serially.
 * One in-flight request is shared, and the answer is reused briefly afterwards
 * so a route change does not ask again.
 */
let mePromise: Promise<SessionCheck> | null = null
let meCache: { user: AuthUser; at: number } | null = null
const ME_TTL_MS = 30_000

/**
 * The browser's half of the answer proxy.ts gets from lib/sessionCheck.ts, with
 * the same three outcomes. Only 'signed-out' may send someone to the login page:
 * 'unavailable' means the backend gave no verdict, and the session may be fine.
 */
export type SessionCheck =
  | { status: 'signed-in'; user: AuthUser }
  | { status: 'signed-out' }
  | { status: 'unavailable' }

/** Drops the cached identity. Called whenever the session changes. */
export function clearMeCache(): void {
  mePromise = null
  meCache = null
}

/**
 * Who is signed in, or why that is not known. Never rejects.
 *
 * Pages that need an account use this through hooks/useSessionCheck.ts, not
 * apiGetMe, whose null cannot tell "signed out" from "the backend is down".
 */
export async function apiCheckSession(options: { fresh?: boolean } = {}): Promise<SessionCheck> {
  if (!options.fresh) {
    if (meCache && Date.now() - meCache.at < ME_TTL_MS) return { status: 'signed-in', user: meCache.user }
    if (mePromise) return mePromise
  }

  mePromise = (async (): Promise<SessionCheck> => {
    try {
      const { user } = await apiFetch<{ user?: AuthUser }>('/api/auth/me')
      if (!user) return { status: 'unavailable' }
      meCache = { user, at: Date.now() }
      return { status: 'signed-in', user }
    } catch (err) {
      // Not cached: a failure is usually an expired session, and the latch in
      // refreshSession already stops that being retried in a loop.
      meCache = null
      const status = err instanceof ApiError ? err.status : undefined
      // A 401 alone is not final. apiFetch tried the refresh first, and only a
      // refresh the server refused marks the session dead; one that met a 503
      // leaves a session that may still be good. 403 is a suspended account.
      if (status === 403 || (status === 401 && sessionDead)) return { status: 'signed-out' }
      return { status: 'unavailable' }
    } finally {
      mePromise = null
    }
  })()

  return mePromise
}

/** The signed-in user, or null. For decoration such as the header, not for redirects. */
export async function apiGetMe(options: { fresh?: boolean } = {}): Promise<AuthUser | null> {
  const session = await apiCheckSession(options)
  return session.status === 'signed-in' ? session.user : null
}

// ── Lawyers ───────────────────────────────────────────────────────────────────

export interface LawyerFee { chat: number; voice: number; video: number }
export interface LawyerReview { author: string; rating: number; text: string; date: string }
export interface LawyerEducation { degree: string; institution: string; year: number }

export interface ApiLawyer {
  slug: string
  name: string
  initials: string
  avatarBg: string
  /**
   * Endpoint that redirects to a freshly signed photo URL, or null. Not the
   * stored value: uploads land in a private bucket, so the raw path renders
   * nothing and the initials fallback is shown instead.
   *
   * Optional so the development mock lawyers, which carry no photo, still
   * satisfy the type without six copies of `avatarUrl: null`.
   */
  avatarUrl?: string | null
  barNumber: string
  verified: boolean
  online: boolean
  specializations: string[]
  primarySpec: string
  experience: number
  location: string
  languages: string[]
  rating: number
  reviewCount: number
  casesHandled: number
  bio: string
  education: LawyerEducation[]
  expertise: string[]
  achievements: string[]
  fees: LawyerFee
  reviews: LawyerReview[]
}

export async function apiGetLawyers(opts: { onlineOnly?: boolean } = {}): Promise<ApiLawyer[]> {
  // onlineOnly filters in the database rather than fetching every verified
  // advocate and dropping most of them here.
  const qs = opts.onlineOnly ? '?onlineOnly=true' : ''
  const data = await apiFetch<{ lawyers: ApiLawyer[] }>(`/api/lawyers${qs}`)
  return data.lawyers
}

/** How many advocates can actually be reached right now. 0 is a real answer. */
export async function apiCountOnlineLawyers(): Promise<number> {
  try { return (await apiGetLawyers({ onlineOnly: true })).length }
  catch { return 0 }
}

export async function apiGetLawyer(slug: string): Promise<ApiLawyer | null> {
  try {
    const data = await apiFetch<{ lawyer: ApiLawyer }>(`/api/lawyers/${slug}`)
    return data.lawyer
  } catch {
    return null
  }
}

// ── Admin ─────────────────────────────────────────────────────────────────────


export interface PendingLawyer {
  account_id: string
  first_name: string
  last_name: string
  email: string
  bar_council_number: string
  verification_status: string
  created_at: string
}

export async function apiGetPendingLawyers(): Promise<PendingLawyer[]> {
  const data = await apiFetch<{ lawyers: PendingLawyer[] }>('/api/admin/lawyers?status=pending_verification')
  return data.lawyers
}

export async function apiApproveLawyer(id: string): Promise<void> {
  await apiFetch(`/api/admin/lawyers/${id}/approve`, { method: 'PATCH' })
}

export async function apiRejectLawyer(id: string, reason?: string): Promise<void> {
  await apiFetch(`/api/admin/lawyers/${id}/reject`, {
    method: 'PATCH',
    body: JSON.stringify({ reason }),
  })
}

export interface AdminStats {
  verifiedLawyers: number
  pendingApprovals: number
  suspendedLawyers: number
  totalClients: number
  openDisputes: number
  pendingPayouts: number
  slaBreaches: number
  mtdRevenue: number
  mtdConsultationRevenue: number
  mtdDocumentRevenue: number
}

export async function apiGetAdminStats(): Promise<AdminStats> {
  return apiFetch('/api/admin/stats')
}

// ── Admin: lawyers ────────────────────────────────────────────────────────────

export type LawyerVerificationStatus =
  | 'unverified' | 'pending_signup' | 'pending_verification' | 'verified' | 'rejected' | 'suspended'

export interface AdminLawyer {
  account_id: string
  first_name: string | null
  last_name: string | null
  email: string | null
  phone: string | null
  bar_council_number: string | null
  bar_council_state: string | null
  verification_status: LawyerVerificationStatus
  specializations: string[] | null
  consultation_types: string[] | null
  document_services: string[] | null
  avg_rating: number | null
  total_reviews: number | null
  consultation_fee_chat: number | null
  consultation_fee_voice: number | null
  consultation_fee_video: number | null
  enrolment_cert_url: string | null
  bar_id_front_url: string | null
  bar_id_back_url: string | null
  govt_id_url: string | null
  profile_photo_url: string | null
  rejection_reason: string | null
  onboarding_complete: boolean | null
  created_at: string
}

export interface Paginated<T> {
  total: number
  page: number
  pageSize: number
  items: T[]
}

export interface AdminLawyerListParams {
  status?: LawyerVerificationStatus | 'all'
  search?: string
  page?: number
  pageSize?: number
  // Index signature so this can be handed straight to buildQuery.
  [key: string]: string | number | undefined
}

function buildQuery(params: Record<string, string | number | undefined | null>): string {
  const qs = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') qs.set(key, String(value))
  }
  const str = qs.toString()
  return str ? `?${str}` : ''
}

export async function apiGetAdminLawyers(params: AdminLawyerListParams = {}): Promise<Paginated<AdminLawyer>> {
  const data = await apiFetch<{ lawyers: AdminLawyer[]; total: number; page: number; pageSize: number }>(
    `/api/admin/lawyers${buildQuery(params)}`
  )
  return { items: data.lawyers, total: data.total, page: data.page, pageSize: data.pageSize }
}

export interface DisciplinaryFlag {
  id: string
  type: 'complaint' | 'warning' | 'suspension' | 'reinstatement'
  reason: string
  flagged_by: string
  created_at: string
}

export interface AdminLawyerDetail {
  profile: AdminLawyer & Record<string, any>
  account: { status: string; last_login_at: string | null; created_at: string } | null
  bank: {
    account_holder_name: string | null
    bank_name: string | null
    ifsc_code: string | null
    gst_number: string | null
    is_verified: boolean | null
    updated_at: string | null
  } | null
  flags: DisciplinaryFlag[]
  docs: Record<string, string | null>
}

export async function apiGetAdminLawyer(id: string): Promise<AdminLawyerDetail> {
  return apiFetch<AdminLawyerDetail>(`/api/admin/lawyers/${id}`)
}

export async function apiSuspendLawyer(id: string, reason: string): Promise<void> {
  await apiFetch(`/api/admin/lawyers/${id}/suspend`, {
    method: 'PATCH',
    body: JSON.stringify({ reason }),
  })
}

export async function apiReinstateLawyer(id: string, reason?: string): Promise<void> {
  await apiFetch(`/api/admin/lawyers/${id}/reinstate`, {
    method: 'PATCH',
    body: JSON.stringify({ reason }),
  })
}

export async function apiFlagLawyer(
  id: string,
  type: DisciplinaryFlag['type'],
  reason: string
): Promise<{ flag: DisciplinaryFlag }> {
  return apiFetch(`/api/admin/lawyers/${id}/flag`, {
    method: 'POST',
    body: JSON.stringify({ type, reason }),
  })
}

/**
 * Ask a lawyer for something missing from their application.
 *
 * Notifies them in the portal and emails the message verbatim. The portal's
 * button used to call apiFlagLawyer with type 'complaint', which told the
 * lawyer nothing and recorded a missing document as misconduct.
 */
export async function apiRequestLawyerInfo(
  id: string,
  message: string
): Promise<{ sent: boolean; email: string }> {
  return apiFetch(`/api/admin/lawyers/${id}/request-info`, {
    method: 'POST',
    body: JSON.stringify({ message }),
  })
}

export interface BulkResult {
  succeeded: string[]
  failed: { id: string; error: string }[]
}

export async function apiBulkLawyerAction(
  ids: string[],
  action: 'approve' | 'reject',
  reason?: string
): Promise<BulkResult> {
  return apiFetch('/api/admin/lawyers/bulk', {
    method: 'POST',
    body: JSON.stringify({ ids, action, reason }),
  })
}

// ── Admin: accounts (single source for deletion) ──────────────────────────────

export interface AdminAccount {
  id: string
  email: string | null
  phone: string | null
  first_name: string | null
  last_name: string | null
  role: 'client' | 'lawyer' | 'admin'
  status: string
  created_at: string
  last_login_at: string | null
  /** Lawyers only — null for everyone else. */
  verification_status: LawyerVerificationStatus | null
}

export interface AdminAccountListParams {
  role?: 'all' | 'client' | 'lawyer' | 'admin'
  search?: string
  page?: number
  pageSize?: number
  [key: string]: string | number | undefined
}

export async function apiGetAdminAccounts(
  params: AdminAccountListParams = {}
): Promise<Paginated<AdminAccount>> {
  const data = await apiFetch<{ accounts: AdminAccount[]; total: number; page: number; pageSize: number }>(
    `/api/admin/accounts${buildQuery(params)}`
  )
  return { items: data.accounts, total: data.total, page: data.page, pageSize: data.pageSize }
}

/** Account rows left behind by a delete made straight from the Supabase dashboard. */
export async function apiGetOrphanAccounts(): Promise<{ orphans: AdminAccount[]; complete: boolean }> {
  return apiFetch('/api/admin/accounts/orphans')
}

export interface AccountImpact {
  account: AdminAccount | null
  authUserExists: boolean
  authEmail: string | null
  /** False when the account-deletion migration has not been applied yet. */
  impactAvailable: boolean
  /** Row counts keyed by "table.column". */
  tables: Record<string, number>
  totalRows: number
}

export async function apiGetAccountImpact(id: string): Promise<AccountImpact> {
  return apiFetch(`/api/admin/accounts/${id}/impact`)
}

/** Suspends or reactivates an account. A client's suspension needs a reason, kept in the audit log. */
export async function apiSetAccountStatus(
  id: string, role: string | null, status: 'suspended' | 'active', reason?: string,
): Promise<void> {
  if (role !== 'lawyer' && status === 'suspended') {
    await apiFetch(`/api/admin/accounts/${id}/suspend`, { method: 'POST', body: JSON.stringify({ reason }) })
    return
  }
  await apiFetch(`/api/admin/${role === 'lawyer' ? 'lawyers' : 'accounts'}/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status, ...(reason ? { reason } : {}) }),
  })
}

export async function apiDeleteAccount(
  id: string,
  confirmEmail: string,
  reason: string
): Promise<{ deleted: boolean; email: string; rowsRemoved: number; tables: Record<string, number> }> {
  return apiFetch(`/api/admin/accounts/${id}`, {
    method: 'DELETE',
    body: JSON.stringify({ confirmEmail, reason }),
  })
}

// ── Admin: clients ────────────────────────────────────────────────────────────

export interface AdminClient {
  id: string
  email: string
  phone: string | null
  first_name: string | null
  last_name: string | null
  status: string
  created_at: string
  last_login_at: string | null
  wallet_balance: number
}

export async function apiGetAdminClients(
  params: { search?: string; page?: number; pageSize?: number } = {}
): Promise<Paginated<AdminClient>> {
  const data = await apiFetch<{ clients: AdminClient[]; total: number; page: number; pageSize: number }>(
    `/api/admin/clients${buildQuery(params)}`
  )
  return { items: data.clients, total: data.total, page: data.page, pageSize: data.pageSize }
}

export interface WalletTransaction {
  id: string
  type: 'credit' | 'debit'
  amount: number
  balance_after: number
  reference_type: string | null
  reference_id: string | null
  note: string | null
  created_at: string
}

export interface AdminClientDetail {
  account: {
    id: string
    email: string
    phone: string | null
    first_name: string | null
    last_name: string | null
    role: string
    status: string
    created_at: string
    last_login_at: string | null
  }
  wallet: { id: string; balance: number; currency: string; updated_at: string } | null
  buckets?: WalletBuckets
  transactions: WalletTransaction[]
  disputes: { id: string; reason: string; status: string; created_at: string; resolution_note: string | null }[]
  consultations: { id: string; type: string; status: string; total_amount: number | null; started_at: string | null }[]
  lifetimeSpend: number
}

export async function apiGetAdminClient(id: string): Promise<AdminClientDetail> {
  return apiFetch<AdminClientDetail>(`/api/admin/clients/${id}`)
}

export async function apiAdjustClientWallet(
  id: string,
  amount: number,
  type: 'credit' | 'debit',
  reason: string,
  /** Credit only: 'bonus' expires in 30 days, 'purchased' never does. */
  bucket: 'bonus' | 'purchased',
): Promise<{ balance: number; previousBalance: number }> {
  return apiFetch(`/api/admin/clients/${id}/wallet`, {
    method: 'PATCH',
    body: JSON.stringify({ amount, type, bucket, reason }),
  })
}

// ── Admin: audit log ──────────────────────────────────────────────────────────

export interface AuditEntry {
  id: string
  admin_id: string
  admin_name: string
  action: string
  entity_type: string
  entity_id: string | null
  before_data: Record<string, any> | null
  after_data: Record<string, any> | null
  ip_address: string | null
  created_at: string
}

export async function apiGetAuditLog(
  params: { entity_type?: string; from?: string; to?: string; page?: number; pageSize?: number } = {}
): Promise<Paginated<AuditEntry>> {
  const data = await apiFetch<{ entries: AuditEntry[]; total: number; page: number; pageSize: number }>(
    `/api/admin/audit-log${buildQuery(params)}`
  )
  return { items: data.entries, total: data.total, page: data.page, pageSize: data.pageSize }
}

// ── Admin: disputes ───────────────────────────────────────────────────────────

export type DisputeStatus = 'open' | 'investigating' | 'resolved' | 'escalated'

export interface AdminDispute {
  id: string
  consultation_id: string | null
  service_order_id: string | null
  client_id: string
  lawyer_id: string | null
  client_name: string | null
  lawyer_name: string | null
  reason: string
  status: DisputeStatus
  resolution_note: string | null
  created_at: string
  updated_at: string
}

export async function apiGetDisputes(
  params: { status?: string; page?: number; pageSize?: number } = {}
): Promise<Paginated<AdminDispute>> {
  const data = await apiFetch<{ disputes: AdminDispute[]; total: number; page: number; pageSize: number }>(
    `/api/admin/disputes${buildQuery(params)}`
  )
  return { items: data.disputes, total: data.total, page: data.page, pageSize: data.pageSize }
}

export async function apiUpdateDispute(
  id: string,
  status: DisputeStatus,
  resolutionNote?: string
): Promise<void> {
  await apiFetch(`/api/admin/disputes/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status, resolutionNote }),
  })
}

// ── Admin: support tickets ────────────────────────────────────────────────────

export type AdminTicketStatus = 'open' | 'in_progress' | 'resolved' | 'closed'

export interface AdminTicket {
  id: string
  category: string
  subject: string
  status: AdminTicketStatus
  created_at: string
  updated_at: string
  /** Null when the account behind the ticket could not be found. */
  client: { id: string; name: string; email: string | null } | null
}

export interface AdminTicketMessage {
  id: string
  sender: 'user' | 'support'
  author_id: string | null
  body: string
  created_at: string
}

export interface AdminTicketDetail extends AdminTicket {
  description: string
  messages: AdminTicketMessage[]
}

export async function apiGetAdminTickets(
  params: { status?: string; page?: number; pageSize?: number } = {}
): Promise<Paginated<AdminTicket>> {
  const data = await apiFetch<{ tickets: AdminTicket[]; total: number; page: number; pageSize: number }>(
    `/api/admin/tickets${buildQuery(params)}`
  )
  return { items: data.tickets, total: data.total, page: data.page, pageSize: data.pageSize }
}

export async function apiGetAdminTicket(id: string): Promise<AdminTicketDetail> {
  return (await apiFetch<{ ticket: AdminTicketDetail }>(`/api/admin/tickets/${id}`)).ticket
}

/** 409 TICKET_CLOSED when the ticket was closed in the meantime. */
export async function apiReplyAdminTicket(id: string, message: string): Promise<AdminTicketMessage> {
  return (await apiFetch<{ message: AdminTicketMessage }>(`/api/admin/tickets/${id}/reply`, {
    method: 'POST',
    body: JSON.stringify({ message }),
  })).message
}

export async function apiCloseAdminTicket(id: string): Promise<void> {
  await apiFetch(`/api/admin/tickets/${id}/close`, { method: 'POST', body: JSON.stringify({}) })
}

// ── Admin: declined extra work ────────────────────────────────────────────────

export interface AddonDeclineRow {
  lawyerId: string
  name: string | null
  sent: number
  declined: number
  lastDeclinedAt: string | null
  /** Declined out of sent, 0 to 1. */
  rate: number
  /** The server's rule. A badge for the admin; nothing happens to the advocate by itself. */
  flagged: boolean
}

export async function apiGetAddonDeclines(): Promise<{ windowDays: number; lawyers: AddonDeclineRow[] }> {
  return apiFetch('/api/admin/addon-declines')
}

// ── Admin: payouts ────────────────────────────────────────────────────────────

export type PayoutStatus = 'pending' | 'processing' | 'paid' | 'held' | 'cancelled'

export interface AdminPayout {
  id: string
  lawyer_id: string
  lawyer_name: string
  has_pan: boolean
  fy_cumulative_gross: number
  period_start: string
  period_end: string
  gross_amount: number
  tds_amount: number
  platform_fee: number
  net_amount: number
  status: PayoutStatus
  hold_reason: string | null
  transaction_count: number
  bank_ref: string | null
  paid_at: string | null
  created_at: string
}

export async function apiGetPayouts(
  params: { status?: string; page?: number; pageSize?: number } = {}
): Promise<Paginated<AdminPayout> & { fyStart: string }> {
  const data = await apiFetch<{
    payouts: AdminPayout[]; total: number; page: number; pageSize: number; fyStart: string
  }>(`/api/admin/payouts${buildQuery(params)}`)
  return { items: data.payouts, total: data.total, page: data.page, pageSize: data.pageSize, fyStart: data.fyStart }
}

export async function apiGeneratePayouts(
  periodStart: string,
  periodEnd: string
): Promise<{ created: number; message?: string }> {
  return apiFetch('/api/admin/payouts/generate', {
    method: 'POST',
    body: JSON.stringify({ periodStart, periodEnd }),
  })
}

export async function apiHoldPayout(id: string, reason: string): Promise<void> {
  await apiFetch(`/api/admin/payouts/${id}/hold`, {
    method: 'PATCH',
    body: JSON.stringify({ reason }),
  })
}

export async function apiSetPayoutStatus(
  id: string,
  status: 'pending' | 'processing' | 'paid' | 'cancelled',
  bankRef?: string
): Promise<void> {
  await apiFetch(`/api/admin/payouts/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status, bankRef }),
  })
}

export interface PayoutBankDetails {
  payout: { id: string; netAmount: number; status: PayoutStatus; periodStart: string; periodEnd: string }
  bank: { beneficiary: string | null; accountNumber: string; ifsc: string | null; bankName: string | null }
}

/**
 * The full account number behind a payout. The backend writes an audit entry for
 * every call, so this runs only when an admin asks to see it, never on load.
 */
export async function apiGetPayoutBank(id: string, reason: string): Promise<PayoutBankDetails> {
  return apiFetch(`/api/admin/payouts/${id}/bank${buildQuery({ reason })}`)
}

// ── Admin: documents ──────────────────────────────────────────────────────────

export interface AdminServiceOrder {
  id: string
  order_number: string | null
  account_id: string | null
  assigned_lawyer_id: string | null
  client_name: string
  lawyer_name: string | null
  service_title: string
  /** The old column. Document orders never move it; doc_status is the real stage. */
  status: string
  /** Absent until the backend's P2 release returns it. */
  doc_status?: string
  price: number | null
  customer_notes: string | null
  internal_notes: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

export async function apiGetAdminDocuments(
  params: { doc_status?: string; page?: number; pageSize?: number } = {}
): Promise<Paginated<AdminServiceOrder>> {
  const data = await apiFetch<{ orders: AdminServiceOrder[]; total: number; page: number; pageSize: number }>(
    `/api/admin/documents${buildQuery(params)}`
  )
  return { items: data.orders, total: data.total, page: data.page, pageSize: data.pageSize }
}

// ── Admin: analytics ──────────────────────────────────────────────────────────

export interface AdminAnalytics {
  months: string[]
  revenueByMonth: Record<string, number>
  consultRevenue: Record<string, number>
  docRevenue: Record<string, number>
  clientSignups: Record<string, number>
  lawyerSignups: Record<string, number>
  consultByType: Record<string, number>
  leaderboard: { lawyer_id: string; name: string; avg_rating: number; total_reviews: number }[]
  totals: { consultations: number; disputes: number; disputeRate: number; totalRevenue: number }
}

export async function apiGetAnalytics(): Promise<AdminAnalytics> {
  return apiFetch<AdminAnalytics>('/api/admin/analytics')
}

// ── Legal Shorts ──────────────────────────────────────────────────────────────

export interface LegalShort {
  id: string
  title: string
  slug: string | null
  summary: string
  takeaway: string | null
  category: string
  court: string | null
  judgment_date: string | null
  source_url: string | null
  source_name: string | null
  tags: string[] | null
  likes_count: number
  published_at: string | null
  created_at: string
  /** 'high' = directly actionable, 'moderate' = worth knowing. */
  relevance_tier?: 'high' | 'moderate' | null
  affects_whom?: string | null
  action_required?: 'yes' | 'no' | 'conditional' | null
  deadline?: string | null
  key_points?: string[] | null
  statute_reference?: string | null
  expires_on?: string | null
}

export interface ShortsPage {
  shorts: LegalShort[]
  hasMore: boolean
  nextCursor: string | null
}

export async function apiGetShorts(
  params: { category?: string; before?: string; limit?: number } = {}
): Promise<ShortsPage> {
  return apiFetch<ShortsPage>(`/api/shorts${buildQuery(params)}`)
}

export async function apiSearchShorts(q: string, limit = 20): Promise<LegalShort[]> {
  const data = await apiFetch<{ shorts: LegalShort[] }>(`/api/shorts/search${buildQuery({ q, limit })}`)
  return data.shorts
}

export async function apiGetShortCategories(): Promise<{ name: string; count: number }[]> {
  const data = await apiFetch<{ categories: { name: string; count: number }[] }>('/api/shorts/categories')
  return data.categories
}

export async function apiGetShort(slug: string): Promise<LegalShort | null> {
  try {
    const data = await apiFetch<{ short: LegalShort }>(`/api/shorts/${slug}`)
    return data.short
  } catch {
    return null
  }
}

// ── Admin: shorts review queue ────────────────────────────────────────────────

export interface AdminShort extends LegalShort {
  is_published: boolean
  review_status: 'pending' | 'approved' | 'rejected'
  rejected_reason: string | null
  /** Verbatim quote from the source. Verified server-side before the card exists. */
  evidence: string | null
  relevance_score: number | null
  confidence: 'high' | 'medium' | 'low' | null
  source_feed: string | null
}

export interface ShortsQueue extends Paginated<AdminShort> {
  counts: { pending: number; approved: number; rejected: number }
}

export async function apiGetAdminShorts(
  params: { status?: 'pending' | 'approved' | 'rejected'; search?: string; page?: number; pageSize?: number } = {}
): Promise<ShortsQueue> {
  const data = await apiFetch<{
    shorts: AdminShort[]; total: number; page: number; pageSize: number
    counts: { pending: number; approved: number; rejected: number }
  }>(`/api/admin/shorts${buildQuery(params)}`)
  return {
    items: data.shorts, total: data.total, page: data.page, pageSize: data.pageSize,
    counts: data.counts,
  }
}

/** Approve (publish) or reject a batch of suggestions in one action. */
export async function apiBulkShorts(
  ids: string[], action: 'approve' | 'reject', reason?: string
): Promise<{ changed: number; skipped: number }> {
  return apiFetch('/api/admin/shorts/bulk', {
    method: 'POST',
    body: JSON.stringify({ ids, action, reason }),
  })
}

// ── Archive ───────────────────────────────────────────────────────────────────

export async function apiGetShortsArchive(
  params: { month?: string; category?: string; page?: number; limit?: number } = {}
): Promise<{ shorts: LegalShort[]; total: number; page: number; limit: number }> {
  return apiFetch(`/api/shorts/archive${buildQuery(params)}`)
}

export async function apiGetShortsMonths(): Promise<{ month: string; count: number }[]> {
  const data = await apiFetch<{ months: { month: string; count: number }[] }>('/api/shorts/months')
  return data.months
}

export async function apiUpdateShort(
  id: string,
  input: Partial<{
    title: string; summary: string; takeaway: string; category: string
    court: string; judgmentDate: string; tags: string[]; isPublished: boolean
  }>
): Promise<void> {
  await apiFetch(`/api/admin/shorts/${id}`, { method: 'PATCH', body: JSON.stringify(input) })
}


export async function apiDeleteShort(id: string): Promise<void> {
  await apiFetch(`/api/admin/shorts/${id}`, { method: 'DELETE' })
}

export interface ShortsFeedOption {
  id: string; label: string; enabled: boolean
  sourceName: string; licenceNote: string
}

export async function apiGetShortsFeeds(): Promise<ShortsFeedOption[]> {
  const data = await apiFetch<{ feeds: ShortsFeedOption[] }>('/api/admin/shorts/feeds')
  return data.feeds
}

export interface IngestReport {
  proposed: number
  /** Candidates the grounding contract rejected, with the reason why. */
  skipped: { title: string; reason: string }[]
  failed: { url: string; error: string }[]
  suggestions: { id: string; title: string; relevance_score: number | null; confidence: string | null }[]
  /** True when a quota stopped the run before it reached the target. */
  stoppedEarly?: boolean
  stopReason?: string
  remaining?: number
  message?: string
}

export interface IngestJob {
  status: 'idle' | 'running' | 'done' | 'failed' | 'cancelled'
  startedAt: string | null
  finishedAt: string | null
  processed: number
  total: number
  report: IngestReport | null
  error: string | null
  /** Set while waiting out a provider quota, so the UI can explain the pause. */
  cooldownUntil: string | null
  alreadyRunning?: boolean
}

/**
 * Starts a run and returns straight away.
 *
 * The run itself takes minutes — longer than the gateway will hold a request
 * open — so progress is polled via apiGetIngestStatus rather than awaited.
 */
export async function apiStartIngest(limit = 8, feeds?: string[]): Promise<IngestJob> {
  return apiFetch('/api/admin/shorts/auto-ingest', {
    method: 'POST',
    body: JSON.stringify({ limit, feeds }),
  })
}

export async function apiGetIngestStatus(): Promise<IngestJob> {
  return apiFetch('/api/admin/shorts/ingest-status')
}

/** Stops the current run. Anything already created stays in the queue. */
export async function apiCancelIngest(): Promise<IngestJob> {
  return apiFetch('/api/admin/shorts/ingest-cancel', { method: 'POST' })
}

export async function apiIngestShort(input: {
  sourceUrl: string; rawText?: string; sourceName?: string
}): Promise<{ short: { id: string; title: string } }> {
  return apiFetch('/api/admin/shorts/ingest', { method: 'POST', body: JSON.stringify(input) })
}

// ── Notifications ─────────────────────────────────────────────────────────────

// ── Wallet ────────────────────────────────────────────────────────────────────

export interface WalletTransaction2 {
  id: string
  type: 'credit' | 'debit'
  amount: number
  balance_after: number
  reference_type: string | null
  note: string | null
  created_at: string
}

export interface WalletSummary {
  /** Promotional grant. Not money: never refundable or withdrawable. */
  freeCreditPaise: number
  /** Money the client actually paid in. */
  walletPaise: number
  spendablePaise: number
  buckets: WalletBuckets
  transactions: WalletTransaction2[]
  /** True while Razorpay is on test keys. */
  testMode: boolean
}

export async function apiGetWallet(): Promise<WalletSummary> {
  return apiFetch('/api/wallet')
}

export interface CoinPack {
  id: string
  priceRupees: number
  coins: number
  bonusCoins: number
  totalCoins: number
  popular: boolean
  bestValue: boolean
}

export async function apiGetCoinPacks(): Promise<CoinPack[]> {
  return (await apiFetch<{ packs: CoinPack[] }>('/api/wallet/packs')).packs
}

/** What a top-up did for the consultation it was made for. */
export type HoldExtension =
  | { ok: true; minutes: number; heldPaise: number; extended: boolean }
  | { ok: false; reason: string }

export async function apiCreateTopupOrder(
  amountPaise: number,
  /** "Top up to keep talking": the running consultation and the total minutes wanted. */
  extend?: { consultationId: string; toMinutes: number },
  /** The pack being bought. Its bonus coins come only with its id and its exact price. */
  packId?: string,
): Promise<{
  orderId: string; amount: number; currency: string; keyId: string; testMode: boolean
}> {
  return apiFetch('/api/wallet/topup/order', {
    method: 'POST',
    body: JSON.stringify({
      amountPaise,
      ...(packId ? { packId } : {}),
      ...(extend ? { extendConsultationId: extend.consultationId, extendToMinutes: extend.toMinutes } : {}),
    }),
  })
}

/** Raises a consultation's paid time from money already in the wallet. */
export async function apiExtendConsultation(
  consultationId: string, totalMinutes: number,
): Promise<{ ok: boolean; heldMinutes: number; heldPaise: number }> {
  return apiFetch(`/api/consultations/${consultationId}/extend`, {
    method: 'POST',
    body: JSON.stringify({ totalMinutes }),
  })
}

export async function apiVerifyTopup(input: {
  razorpayOrderId: string; razorpayPaymentId: string; razorpaySignature: string
}): Promise<{ ok: boolean; walletPaise: number; alreadyCredited?: boolean; extension?: HoldExtension | null }> {
  return apiFetch('/api/wallet/topup/verify', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

/** Loads Razorpay checkout once, on demand. */
export async function loadRazorpay(): Promise<void> {
  if ((window as unknown as { Razorpay?: unknown }).Razorpay) return
  await new Promise<void>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://checkout.razorpay.com/v1/checkout.js'
    s.onload = () => resolve()
    s.onerror = () => reject(new Error('Could not reach the payment provider.'))
    document.head.appendChild(s)
  })
}

/** Thrown when the person closed the modal without paying. Not a failure. */
export class CheckoutCancelled extends Error {
  constructor() { super('cancelled'); this.name = 'CheckoutCancelled' }
}

export interface RazorpayResult {
  razorpay_order_id: string
  razorpay_payment_id: string
  razorpay_signature: string
}

interface CheckoutOptions {
  keyId: string
  orderId: string
  amount: number
  currency: string
  description: string
  prefillName?: string
  /** Runs after the gateway succeeds. Verification belongs in here. */
  onPaid: (result: RazorpayResult) => Promise<void>
  /** Close the Razorpay sheet when a payment fails, instead of leaving it open for another try. */
  closeOnFailure?: boolean
}

/**
 * Opens the Razorpay modal and settles once, however it ends.
 *
 * Three outcomes, and all three used to collapse into one: a declined card
 * fired `payment.failed`, which nothing listened for, so the modal sat there
 * saying nothing and the caller's promise never settled. Dismissal was
 * handled; the actual failure was not.
 *
 * Resolves on success, rejects with CheckoutCancelled when the person closed
 * it, and rejects with the gateway's own reason when the payment failed —
 * which is the message worth showing, not a generic one.
 */
export async function openRazorpayCheckout(opts: CheckoutOptions): Promise<void> {
  await loadRazorpay()

  return new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void) => { if (!settled) { settled = true; fn() } }
    // Once Razorpay says the payment succeeded, nothing else may settle this
    // promise except our own confirmation finishing: a dismiss or a stray failure
    // event after success would otherwise report "cancelled" while the money is
    // already taken and the caller is still confirming it.
    let paid = false

    const Ctor = (window as unknown as {
      Razorpay: new (o: unknown) => { open: () => void; on: (e: string, cb: (r: unknown) => void) => void }
    }).Razorpay

    const rzp = new Ctor({
      key: opts.keyId,
      order_id: opts.orderId,
      amount: opts.amount,
      currency: opts.currency,
      name: 'LegalX',
      description: opts.description,
      image: '/logo.svg',
      prefill: opts.prefillName ? { name: opts.prefillName } : undefined,
      theme: { color: '#C9A227' },
      handler: (r: RazorpayResult) => {
        paid = true
        void opts.onPaid(r)
          .then(() => finish(resolve))
          .catch(err => finish(() => reject(err)))
      },
      modal: {
        ondismiss: () => { if (!paid) finish(() => reject(new CheckoutCancelled())) },
      },
    })

    // The event the three call sites were all missing.
    rzp.on('payment.failed', (res: unknown) => {
      if (paid) return
      const reason = (res as { error?: { description?: string; reason?: string } })?.error
      // Razorpay leaves its sheet open after a failure so the person can try
      // another method inside it. A caller that wants the screen and the sheet to
      // agree (the order checkout) asks for it to be closed, so a later success
      // cannot arrive after the caller has already moved on.
      if (opts.closeOnFailure) { try { (rzp as unknown as { close?: () => void }).close?.() } catch { /* already closed */ } }
      finish(() => reject(new Error(
        reason?.description || 'That payment did not go through. Try another method.',
      )))
    })

    rzp.open()
  })
}

// ── Consultation chat ─────────────────────────────────────────────────────────

export interface ChatMessage {
  id: string
  sender_id: string
  content: string | null
  /** Storage path, not a URL — read through the attachment endpoint. */
  attachment_url?: string | null
  attachment_name?: string | null
  attachment_size?: number | null
  created_at: string
  /** Which session this was sent in. The thread spans several. */
  consultation_id?: string | null
}

export async function apiGetMessages(
  consultationId: string,
  /** The oldest message on screen, to read the page before it. */
  before?: string,
): Promise<{
  conversationId: string
  messages: ChatMessage[]
  /** Older messages exist than the ones in this page. */
  hasMore?: boolean
  selfId: string
  status: string
  startedAt: string | null
  endedAt: string | null
  consultationId: string
  /** Seconds of talking the authorised credit still covers. */
  secondsRemaining: number
  /** Inside the final minute — time to offer a top-up. */
  lowBalance: boolean
  exhausted: boolean
  /** What was really charged. Absent until the backend's P2 release sends it. */
  charged_paise?: number | null
  /** The time, and the time with the platform fee. Absent before the backend's P3b release. */
  base_charge_paise?: number
  total_charged_paise?: number
  /** Whole minutes paid for in total, which is what an extension asks to raise. */
  heldMinutes?: number
}> {
  return apiFetch(`/api/consultations/${consultationId}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`)
}

export async function apiSendMessage(
  consultationId: string,
  input: { content?: string; attachmentUrl?: string; attachmentName?: string; attachmentSize?: number }
): Promise<{ message: ChatMessage }> {
  return apiFetch(`/api/consultations/${consultationId}/messages`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

/** Uploads a document into a consultation. Either participant may. */
/** Ends a consultation. The answer is the settlement, including what was charged. */
export async function apiEndConsultation(consultationId: string): Promise<{ creditsChargedPaise?: number | null }> {
  return apiFetch(`/api/consultations/${consultationId}/end`, { method: 'POST' })
}

export async function apiUploadChatAttachment(
  consultationId: string,
  file: File
): Promise<{ path: string; name: string; size: number }> {
  const formData = new FormData()
  formData.append('file', file)

  const res = await fetch(
    `/api/upload/chat-attachment?consultationId=${encodeURIComponent(consultationId)}`,
    {
      method: 'POST',
      credentials: 'include',
      // Same token source as apiFetch: decoded, and fetched if the cookie is absent.
      headers: await apiCsrfHeaders(),
      body: formData, // multipart — the browser sets the boundary
    }
  )

  if (!res.ok) {
    let body: { error?: string } = {}
    try { body = await res.json() } catch { /* ignore */ }
    throw new Error(body.error || 'Upload failed. Please try again.')
  }
  return res.json()
}

/** Where an attachment can actually be opened: a signed redirect. */
export function attachmentHref(consultationId: string, path: string): string {
  return `/api/consultations/${consultationId}/attachment?path=${encodeURIComponent(path)}`
}

export interface AppNotification {
  id: string
  title: string
  message: string
  type: string
  is_read: boolean
  link: string | null
  /** Order events carry { orderId, event, screen }: which part of the order to open. */
  data?: Record<string, unknown> | null
  created_at: string
}

export async function apiGetNotifications(
  params: { page?: number; pageSize?: number } = {}
): Promise<{ notifications: AppNotification[]; total: number; unread: number }> {
  return apiFetch(`/api/notifications${buildQuery(params)}`)
}

export async function apiMarkNotificationRead(id: string): Promise<void> {
  await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' })
}

export async function apiMarkAllNotificationsRead(): Promise<void> {
  await apiFetch('/api/notifications/read-all', { method: 'PATCH' })
}

// ── Consultations ─────────────────────────────────────────────────────────────

export interface AgoraSession {
  consultationId: string
  channelName: string
  agoraAppId: string
  token: string
  uid: number
  role: 'client' | 'lawyer'
  type: 'chat' | 'voice' | 'video'
  status: string
  counterpartId: string | null
  counterpartName?: string | null
  /** Rate for this consultation, so the room can show a running cost. */
  feePerMinute?: number | null
  /** Set once both sides are there and the billing clock is running. */
  startedAt?: string | null
  secondsRemaining?: number
  heldMinutes?: number
  /** How long `token` lasts; fetch the session again before then. */
  tokenTtlSeconds?: number
}

/**
 * Fetches call credentials for a consultation. The backend authorises this
 * against the two participants, so nothing sensitive needs to travel in the URL.
 */
export async function apiGetConsultationToken(consultationId: string): Promise<AgoraSession> {
  return apiFetch<AgoraSession>(`/api/consultations/${consultationId}/agora-token`)
}

export async function apiSubmitReview(
  targetId: string,
  rating: number,
  comment: string,
  targetType: 'lawyer' | 'consultation' = 'lawyer'
): Promise<void> {
  await apiFetch('/api/consultations/review', {
    method: 'POST',
    body: JSON.stringify({ targetId, rating, comment, targetType }),
  })
}

// ── Admin: articles ───────────────────────────────────────────────────────────

export interface AdminArticle {
  id: string
  title: string
  slug: string
  content: string | null
  status: 'draft' | 'published'
  published_at: string | null
  created_at: string
  updated_at: string
}

export async function apiGetArticles(
  params: { status?: string; search?: string; page?: number; pageSize?: number } = {}
): Promise<Paginated<AdminArticle>> {
  const data = await apiFetch<{ articles: AdminArticle[]; total: number; page: number; pageSize: number }>(
    `/api/admin/articles${buildQuery(params)}`
  )
  return { items: data.articles, total: data.total, page: data.page, pageSize: data.pageSize }
}

export async function apiCreateArticle(input: {
  title: string; slug: string; content: string; status: 'draft' | 'published'
}): Promise<{ article: AdminArticle }> {
  return apiFetch('/api/admin/articles', { method: 'POST', body: JSON.stringify(input) })
}

export async function apiUpdateArticle(
  id: string,
  input: Partial<{ title: string; slug: string; content: string; status: 'draft' | 'published' }>
): Promise<void> {
  await apiFetch(`/api/admin/articles/${id}`, { method: 'PATCH', body: JSON.stringify(input) })
}

// ── Lawyer Onboarding ─────────────────────────────────────────────────────────

export interface LawyerMe {
  onboarding_complete: boolean
  verification_status: 'pending_signup' | 'pending_verification' | 'verified' | 'rejected' | 'unverified'
  rejection_reason: string | null
  /** What the advocate chose. The switch shows this; the heartbeat renews it. */
  is_online: boolean
  /** Whether a client can reach them right now. Read-only — never seed the switch from it. */
  online: boolean
  profile: Record<string, any> | null
}

export interface LawyerStats {
  consultationsThisMonth: number
  totalHandled: number
  minutesThisMonth: number
  earnedThisMonth: number
  avgRating: number | null
  reviewCount: number
}

export async function apiGetLawyerStats(): Promise<LawyerStats | null> {
  try { return await apiFetch<LawyerStats>('/api/lawyers/me/stats') }
  catch { return null }
}

export async function apiGetLawyerMe(): Promise<LawyerMe | null> {
  try {
    return await apiFetch<LawyerMe>('/api/lawyers/me')
  } catch {
    return null
  }
}

export async function apiUploadLawyerDoc(
  file: File,
  docType: 'profile_photo' | 'enrolment_cert' | 'bar_id_front' | 'bar_id_back' | 'govt_id'
): Promise<{ path: string }> {
  const formData = new FormData()
  formData.append('file', file)

  const res = await fetch(`/api/upload/lawyer-doc?docType=${docType}`, {
    method: 'POST',
    credentials: 'include',
    // x-csrf-token is checked by validateCsrf before multer runs. Taken from the
    // same place apiFetch takes it (decoded; fetched if the cookie is absent), so
    // this upload can never go out without one.
    headers: await apiCsrfHeaders(),
    body: formData, // multipart — do NOT set Content-Type, browser sets boundary
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: 'Upload failed' }))
    throw new Error(body.error || 'Upload failed')
  }
  return res.json()
}

export async function apiSubmitLawyerOnboarding(data: Record<string, any>): Promise<void> {
  await apiFetch('/api/lawyers/onboarding', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}


// ── Admin: fetch signed document URLs for a lawyer ────────────────────────────
export interface LawyerDocs {
  lawyer: { name: string; email: string; govtIdType: string }
  docs: {
    enrolment_cert: string | null
    bar_id_front: string | null
    bar_id_back: string | null
    govt_id: string | null
    profile_photo: string | null
  }
}

export async function apiGetLawyerDocs(id: string): Promise<LawyerDocs> {
  return apiFetch<LawyerDocs>(`/api/admin/lawyers/${id}/docs`)
}

// ── Lawyer Portal: Consultations ──────────────────────────────────────────────

export type ConsultStatus = 'pending' | 'upcoming' | 'active' | 'completed' | 'cancelled'
export type ConsultType   = 'chat' | 'voice' | 'video'

export interface PortalConsultation {
  id: string
  type: ConsultType
  status: ConsultStatus
  scheduledAt: string | null
  clientName: string
  clientId: string
  caseNote: string | null
  postCallNote: string | null
  durationMin: number | null
  fee: number
  agoraChannel: string | null
}

/**
 * Reports that media actually connected, which is what starts the billing
 * clock for a voice or video consultation. Opening the room is not enough —
 * a caller stuck on "Connecting…" must not be billed for the attempt.
 */
export async function apiReportMediaConnected(consultationId: string): Promise<string | null> {
  try {
    const res = await apiFetch<{ startedAt: string | null }>(
      `/api/consultations/${consultationId}/media-connected`,
      { method: 'POST' },
    )
    return res.startedAt
  } catch {
    // The call is live either way; the server also settles this when the other
    // side reports, so one failed report is not worth interrupting anyone.
    return null
  }
}

export async function apiGetPortalConsultations(status?: ConsultStatus): Promise<PortalConsultation[]> {
  const qs = status ? `?status=${status}` : ''
  try { return await apiFetch<PortalConsultation[]>(`/api/consultations/lawyer${qs}`) }
  catch { return [] }
}

export async function apiMarkConsultationComplete(id: string, note: string): Promise<void> {
  await apiFetch(`/api/consultations/${id}/complete`, {
    method: 'PATCH',
    body: JSON.stringify({ postCallNote: note }),
  })
}

export async function apiGetAgoraToken(consultationId: string): Promise<{ token: string; uid: number; appId: string; channel: string }> {
  return apiFetch(`/api/consultations/${consultationId}/token`)
}

// ── Lawyer Portal: Documents ──────────────────────────────────────────────────

export type DocServiceType = 'drafting' | 'verification'
export type DocStatus      = 'new' | 'in_progress' | 'delivered' | 'revision_requested' | 'completed'

export interface PortalDocument {
  id: string
  serviceType: DocServiceType
  documentType: string
  status: DocStatus
  clientName: string
  revisionCount: number
  pageCount: number | null
  verificationTier: 'review_only' | 'review_and_consult' | null
  fee: number
  createdAt: string
  deliverableUrl: string | null
}

export async function apiGetPortalDocuments(
  serviceType: DocServiceType,
  status?: DocStatus
): Promise<PortalDocument[]> {
  const qs = new URLSearchParams({ serviceType, ...(status ? { status } : {}) }).toString()
  try { return await apiFetch<PortalDocument[]>(`/api/applications/lawyer?${qs}`) }
  catch { return [] }
}

export async function apiMarkDocumentComplete(id: string): Promise<void> {
  await apiFetch(`/api/applications/${id}/complete`, { method: 'PATCH' })
}

// ── Lawyer Portal: Payouts ────────────────────────────────────────────────────

export interface PayoutCycle {
  id: string
  periodStart: string
  periodEnd: string
  consultationEarnings: number
  draftingEarnings: number
  verificationEarnings: number
  platformFee: number
  grossAmount: number
  tdsAmount: number
  netAmount: number
  status: 'pending' | 'processing' | 'paid'
  transactionCount: number
}

export interface PayoutSummary {
  currentCyclePending: number
  totalEarned: number
  hasPan: boolean
  tdsRate: number
  cycles: PayoutCycle[]
}

export async function apiGetPayoutSummary(): Promise<PayoutSummary> {
  try { return await apiFetch<PayoutSummary>('/api/lawyers/payouts') }
  catch { return { currentCyclePending: 0, totalEarned: 0, hasPan: false, tdsRate: 20, cycles: [] } }
}

// ── Lawyer Portal: Settings ───────────────────────────────────────────────────

export interface LawyerSettings {
  firstName: string
  lastName: string
  bio: string | null
  firmName: string | null
  profilePhotoUrl: string | null
  languages: string[]
  courtsPracticed: string[]
  linkedinUrl: string | null
  websiteUrl: string | null
  // Services
  draftingEnabled: boolean
  verificationEnabled: boolean
  consultationEnabled: boolean
  consultationTypes: ('chat' | 'voice' | 'video')[]
  /**
   * One rate per channel, because that is what the client is shown and charged.
   * A single per-minute figure could never express the ₹20 / ₹30 / ₹40 split the
   * booking widget has always displayed.
   */
  feeChat: number
  feeVoice: number
  feeVideo: number
  // Payout
  bankAccountName: string | null
  bankIfsc: string | null
  bankName: string | null
  upiId: string | null
  gstNumber: string | null
  panNumber: string | null
}

export async function apiGetLawyerSettings(): Promise<LawyerSettings | null> {
  try { return await apiFetch<LawyerSettings>('/api/lawyers/settings') }
  catch { return null }
}

export async function apiUpdateLawyerSettings(data: Partial<LawyerSettings>): Promise<void> {
  await apiFetch('/api/lawyers/settings', {
    method: 'PATCH',
    body: JSON.stringify(data),
  })
}

// ── Lawyer Portal: Bank details ───────────────────────────────────────────────

/** The payout account as the server shows it. The full number is never sent back. */
export interface LawyerBankDetails {
  id: string
  beneficiary: string | null
  accountNumberMasked: string | null
  ifsc: string | null
  bankName: string | null
  addedAt: string | null
}

/** Null when no account is on file. Throws on failure, so a failed read never looks like "none". */
export async function apiGetLawyerBankDetails(): Promise<LawyerBankDetails | null> {
  return (await apiFetch<{ bankDetails: LawyerBankDetails | null }>('/api/lawyers/me/bank-details')).bankDetails
}

/** Replaces the whole account. 409 while a payout is being sent. */
export async function apiSaveLawyerBankDetails(input: BankDetailsInput): Promise<LawyerBankDetails> {
  return (await apiFetch<{ bankDetails: LawyerBankDetails }>('/api/lawyers/me/bank-details', {
    method: 'PUT',
    body: JSON.stringify(input),
  })).bankDetails
}

// ── Knowledge Centre: Know Your Rights ────────────────────────────────────────
// Rights explainers imported from judgments and NCRB source documents. The
// backend filters is_published on every one of these routes; nothing here can
// request an unreviewed card.

export interface KnowledgeCard {
  id: string
  slug: string
  title: string
  question: string | null
  direct_answer: string | null
  explanation?: string | null
  card_text?: string | null
  category: string
  case_reference: string | null
  suggested_questions?: string[]
  source: string | null
  source_url: string | null
  source_tid?: string | null
  cta_type: string | null
  reviewed_by?: string | null
  last_reviewed_at: string | null
  published_at: string | null
  created_at?: string | null
}

export interface KnowledgeRelated {
  slug: string
  title: string
  direct_answer: string | null
  category: string
}

export async function apiGetKnowledge(params: {
  category?: string
  page?: number
  limit?: number
} = {}): Promise<{ cards: KnowledgeCard[]; total: number; page: number; limit: number; hasMore: boolean }> {
  return apiFetch(`/api/knowledge${buildQuery(params)}`)
}

export async function apiGetKnowledgeCard(
  slug: string
): Promise<{ card: KnowledgeCard; related: KnowledgeRelated[] } | null> {
  try {
    return await apiFetch<{ card: KnowledgeCard; related: KnowledgeRelated[] }>(
      `/api/knowledge/${encodeURIComponent(slug)}`
    )
  } catch {
    return null
  }
}

export async function apiGetKnowledgeCategories(): Promise<{ name: string; count: number }[]> {
  const data = await apiFetch<{ categories: { name: string; count: number }[] }>('/api/knowledge/categories')
  return data.categories
}

export async function apiSearchKnowledge(q: string, limit = 20): Promise<KnowledgeCard[]> {
  const data = await apiFetch<{ cards: KnowledgeCard[] }>(`/api/knowledge/search${buildQuery({ q, limit })}`)
  return data.cards
}

/** Sitemap input: every published slug with its review date. */
export async function apiGetKnowledgeSlugs(): Promise<
  { slug: string; last_reviewed_at: string | null; published_at: string | null }[]
> {
  const data = await apiFetch<{
    cards: { slug: string; last_reviewed_at: string | null; published_at: string | null }[]
  }>('/api/knowledge/slugs')
  return data.cards
}

// ── Admin: Know Your Rights review queue ─────────────────────────────────────

export interface AdminKnowledgeCard extends KnowledgeCard {
  is_published: boolean
  rejected_reason: string | null
  explanation: string | null
  card_text: string | null
}

export async function apiGetAdminKnowledge(params: {
  status?: 'pending' | 'published' | 'rejected' | 'all'
  category?: string
  search?: string
  page?: number
  pageSize?: number
} = {}): Promise<{ cards: AdminKnowledgeCard[]; total: number; page: number; pageSize: number }> {
  return apiFetch(`/api/admin/knowledge${buildQuery(params)}`)
}

export async function apiGetAdminKnowledgeCounts(): Promise<{
  pending: number; published: number; rejected: number; total: number
  pendingByCategory: { name: string; count: number }[]
}> {
  return apiFetch('/api/admin/knowledge/counts')
}

export async function apiBulkKnowledge(
  ids: string[],
  action: 'approve' | 'reject',
  reason?: string
): Promise<{ changed: number; skipped: number }> {
  return apiFetch('/api/admin/knowledge/bulk', {
    method: 'POST',
    body: JSON.stringify({ ids, action, reason }),
  })
}

// ── Client account area ───────────────────────────────────────────────────────

export type OrderType = 'Documentation' | 'Verification' | 'Lawyer Consultation' | 'LX Coins'
export type OrderStatus = 'Completed' | 'Pending' | 'Cancelled' | 'Refunded'

export interface AccountOrder {
  id: string
  orderType: OrderType
  serviceTitle: string
  date: string
  amount: number
  status: OrderStatus
  lawyerName?: string
  paymentMethod?: string
}

export interface SavedLawyer {
  slug: string
  name: string
  avatarUrl: string | null
  primarySpec: string
  experience: number
  rating: number
  reviewCount: number
  location: string
  languages: string[]
  verified: boolean
  fees: { chat: number; voice: number; video: number }
  savedAt: string | null
}

export interface SavedArticle {
  kind: 'knowledge' | 'short'
  slug: string
  title: string
  category: string | null
  teaser: string
  publishedAt: string | null
  savedAt: string
}

export type TicketStatus = 'Open' | 'In Progress' | 'Resolved' | 'Closed'

export interface SupportTicket {
  id: string
  category: string
  subject: string
  description: string
  date: string
  status: TicketStatus
  messages: { sender: 'User' | 'Support'; text: string; time: string }[]
}

export const SUPPORT_CATEGORIES = [
  'Payments', 'Documents', 'Verification', 'Consultation', 'Account', 'Other',
] as const

export async function apiGetOrders(): Promise<AccountOrder[]> {
  try { return (await apiFetch<{ orders: AccountOrder[] }>('/api/account/orders')).orders }
  catch { return [] }
}

export async function apiGetSavedLawyers(): Promise<SavedLawyer[]> {
  try { return (await apiFetch<{ lawyers: SavedLawyer[] }>('/api/account/saved-lawyers')).lawyers }
  catch { return [] }
}

export async function apiSaveLawyer(lawyerId: string): Promise<void> {
  await apiFetch('/api/account/saved-lawyers', { method: 'POST', body: JSON.stringify({ lawyerId }) })
}

export async function apiUnsaveLawyer(lawyerId: string): Promise<void> {
  await apiFetch(`/api/account/saved-lawyers/${lawyerId}`, { method: 'DELETE' })
}

export async function apiGetSavedArticles(): Promise<SavedArticle[]> {
  try { return (await apiFetch<{ articles: SavedArticle[] }>('/api/account/saved-articles')).articles }
  catch { return [] }
}

export async function apiUnsaveArticle(kind: string, slug: string): Promise<void> {
  await apiFetch(`/api/account/saved-articles/${kind}/${encodeURIComponent(slug)}`, { method: 'DELETE' })
}

export async function apiGetTickets(): Promise<SupportTicket[]> {
  try { return (await apiFetch<{ tickets: SupportTicket[] }>('/api/account/support')).tickets }
  catch { return [] }
}

export async function apiOpenTicket(input: {
  category: string; subject: string; description: string
}): Promise<{ ticketId: string }> {
  return apiFetch('/api/account/support', { method: 'POST', body: JSON.stringify(input) })
}

export async function apiReplyToTicket(ticketId: string, body: string): Promise<void> {
  await apiFetch(`/api/account/support/${ticketId}/messages`, {
    method: 'POST', body: JSON.stringify({ body }),
  })
}

// ── Client: delete my own account ─────────────────────────────────────────────

/** Check failures with isEndpointMissing: the route ships in P3b. */
export async function apiDeleteOwnAccount(): Promise<void> {
  await apiFetch('/api/account', { method: 'DELETE' })
}
