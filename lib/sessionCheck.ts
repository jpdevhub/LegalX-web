/**
 * Asks the backend who is signed in, on behalf of proxy.ts.
 *
 * Three answers, not two: "the backend said no" and "the backend gave no
 * verdict" are different facts, and only the first may end a session. Treating
 * them alike signed people out whenever the backend was slow, down or limiting.
 */
export type SessionRole = 'client' | 'lawyer' | 'admin'

export type SessionResult =
  | { status: 'signed-in'; role: SessionRole; cookies: string[] }
  | { status: 'signed-out' }
  /** No verdict, so the role is not known. The session must be left alone. */
  | { status: 'unavailable'; cookies: string[] }

export type SessionFetch = (url: string, init: RequestInit) => Promise<Response>

/** 401 is no valid session, 403 a suspended account. Nothing else is a refusal. */
const isRefusal = (res: Response) => res.status === 401 || res.status === 403

/**
 * The visitor's address, from the X-Forwarded-For header of their request.
 *
 * Vercel writes that header itself and discards what the client sent, and its
 * /api rewrites pass the same value on, so a visitor's page navigations and API
 * calls count as one address at the backend.
 */
export function visitorIp(headers: Headers): string | undefined {
  return headers.get('x-forwarded-for')?.split(',')[0].trim() || undefined
}

/** `cookies` are Set-Cookie headers to replay to the browser, whatever the outcome. */
async function readUser(res: Response, cookies: string[]): Promise<SessionResult> {
  const body = await res.json().catch(() => null)
  const role = body?.user?.role as SessionRole | undefined
  return role ? { status: 'signed-in', role, cookies } : { status: 'unavailable', cookies }
}

export async function checkSession(
  backendUrl: string,
  session: { accessToken?: string; refreshToken?: string; visitorIp?: string },
  fetcher: SessionFetch = fetch,
): Promise<SessionResult> {
  const { accessToken, refreshToken } = session

  // Only truly anonymous if BOTH are gone. Bailing on a missing access token
  // alone stranded users whose access cookie had expired while a perfectly
  // valid refresh token sat unused beside it.
  if (!accessToken && !refreshToken) return { status: 'signed-out' }

  // These calls leave from the website's server. Without the visitor's address
  // the backend counts every visitor against that server's rate limit.
  const forwarded: Record<string, string> = session.visitorIp ? { 'X-Forwarded-For': session.visitorIp } : {}

  try {
    if (accessToken) {
      const me = await fetcher(`${backendUrl}/api/auth/me`, {
        method: 'GET',
        headers: { ...forwarded, Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        // Short timeout so a slow backend doesn't hang the page
        signal: AbortSignal.timeout(3000),
      })
      if (me.ok) return await readUser(me, [])
      // Refreshing now would spend the refresh token on a backend in trouble.
      if (!isRefusal(me)) return { status: 'unavailable', cookies: [] }
    }

    // Access tokens expire hourly. Before bouncing someone to login, spend the
    // refresh cookie — otherwise navigating after an hour idle looks like the
    // session broke, even though the refresh token is still valid for 30 days.
    if (!refreshToken) return { status: 'signed-out' }
    const refreshed = await fetcher(`${backendUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { ...forwarded, Cookie: `lx_refresh_token=${refreshToken}` },
      signal: AbortSignal.timeout(5000),
    })
    if (isRefusal(refreshed)) return { status: 'signed-out' }

    // Read on failures too: the backend can rotate the tokens and then answer
    // 503, and by then the old refresh token is already spent.
    const cookies = refreshed.headers.getSetCookie()
    return refreshed.ok ? await readUser(refreshed, cookies) : { status: 'unavailable', cookies }
  } catch {
    // Timed out or unreachable
    return { status: 'unavailable', cookies: [] }
  }
}
