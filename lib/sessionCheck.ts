/**
 * Asks the backend who is signed in, on behalf of proxy.ts.
 *
 * Three answers, not two. "The backend said no" and "the backend did not answer"
 * used to be treated alike, so a cold start or an outage sent signed-in people
 * to the login page and deleted their cookies on the way.
 */
export type SessionRole = 'client' | 'lawyer' | 'admin'

export type SessionResult =
  | { status: 'signed-in'; role: SessionRole; cookies: string[] }
  | { status: 'signed-out' }
  /** No usable answer. `cookies` is set when a refresh had already rotated them. */
  | { status: 'unknown'; cookies?: string[] }

export type SessionFetch = (url: string, init: RequestInit) => Promise<Response>

/** The backend answers 401 for no valid session and 403 for a suspended account. */
const isRefusal = (res: Response) => res.status === 401 || res.status === 403

async function roleOf(res: Response): Promise<SessionRole | undefined> {
  const body = await res.json().catch(() => null)
  return body?.user?.role
}

export async function checkSession(
  backendUrl: string,
  tokens: { accessToken?: string; refreshToken?: string },
  fetcher: SessionFetch = fetch,
): Promise<SessionResult> {
  const { accessToken, refreshToken } = tokens

  // Only truly anonymous if BOTH are gone. Bailing on a missing access token
  // alone stranded users whose access cookie had expired while a perfectly
  // valid refresh token sat unused beside it.
  if (!accessToken && !refreshToken) return { status: 'signed-out' }

  try {
    if (accessToken) {
      const me = await fetcher(`${backendUrl}/api/auth/me`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        // Short, so a slow backend does not hold up the page.
        signal: AbortSignal.timeout(3000),
      })
      if (me.ok) {
        const role = await roleOf(me)
        return role ? { status: 'signed-in', role, cookies: [] } : { status: 'unknown' }
      }
      if (!isRefusal(me)) return { status: 'unknown' }
    }

    // Access tokens expire hourly. Before bouncing someone to login, spend the
    // refresh cookie — otherwise navigating after an hour idle looks like the
    // session broke, even though the refresh token is still valid for 30 days.
    if (!refreshToken) return { status: 'signed-out' }
    const refreshed = await fetcher(`${backendUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `lx_refresh_token=${refreshToken}` },
      signal: AbortSignal.timeout(5000),
    })
    if (refreshed.ok) {
      // Carry the rotated cookies back to the browser, or the next request
      // arrives with the same expired token and refreshes all over again.
      const cookies = refreshed.headers.getSetCookie?.() ?? []
      const role = await roleOf(refreshed)
      return role ? { status: 'signed-in', role, cookies } : { status: 'unknown', cookies }
    }
    return isRefusal(refreshed) ? { status: 'signed-out' } : { status: 'unknown' }
  } catch {
    // Timed out or unreachable.
    return { status: 'unknown' }
  }
}
