import { NextResponse, type NextRequest } from 'next/server'
import { isGone } from '@/lib/gonePaths'
import { checkSession, visitorIp, type SessionRole as Role } from '@/lib/sessionCheck'

const BACKEND_URL = process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000'

/**
 * Route protection map. Each entry guards a path prefix and lists the roles
 * allowed through. Order matters: the first matching prefix wins, so more
 * specific paths must come before their parents.
 *
 * This is a UX guard, not the security boundary — every /api route enforces its
 * own auth server-side. Its job is to stop someone filling in a booking form
 * they can never submit.
 */
const GUARDED: { prefix: string; roles: Role[] }[] = [
  { prefix: '/admin',            roles: ['admin'] },
  { prefix: '/lawyer-dashboard', roles: ['lawyer'] },
  { prefix: '/onboarding/lawyer',roles: ['lawyer'] },
  // Both parties need to reach the call room.
  { prefix: '/consultation',     roles: ['client', 'lawyer'] },
  // Booking flows — clients only. A lawyer cannot buy their own services.
  // Linked from the lawyer's settings too, so it comes before its parent.
  { prefix: '/account/delete',   roles: ['client', 'lawyer'] },
  { prefix: '/account',          roles: ['client'] },
  { prefix: '/request',          roles: ['client'] },
  // Lawyer-priced document orders: buying and reading your orders is a client
  // flow. A lawyer's own queue lives under /lawyer-dashboard.
  { prefix: '/checkout',         roles: ['client'] },
  { prefix: '/orders',           roles: ['client'] },
  { prefix: '/book',             roles: ['client'] },
]

/** Where to send someone who is signed in but holds the wrong role. */
const HOME_FOR_ROLE: Record<Role, string> = {
  admin: '/admin',
  lawyer: '/lawyer-dashboard',
  client: '/',
}

function matchGuard(pathname: string) {
  return GUARDED.find(g => pathname === g.prefix || pathname.startsWith(g.prefix + '/'))
}

/**
 * Withdrawn pages answer 410 Gone.
 *
 * A 404 says "not here right now" and is re-checked for months; a 410 says
 * "gone" and is dropped far faster. Unpublishing the card alone would only ever
 * produce a 404, which is why this sits in front of the route rather than being
 * left to the card page's notFound().
 */
function goneResponse(): NextResponse {
  return new NextResponse(
    '<!doctype html><meta charset="utf-8"><title>Page removed</title>' +
    '<p>This page has been permanently removed. ' +
    '<a href="/knowledge-center">Browse the Knowledge Center</a>.</p>',
    {
      status: 410,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        // Crawlers and the CDN should not keep serving a cached 200 for it.
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex',
      },
    }
  )
}

/**
 * Booking a lawyer lives at /talk-to-lawyer/<slug>/book — the directory and
 * profile pages above it must stay public so prospects can browse before
 * signing up.
 */
function isLawyerBookingPath(pathname: string): boolean {
  return /^\/talk-to-lawyer\/[^/]+\/book(\/|$)/.test(pathname)
}

/**
 * Replays Set-Cookie headers from a refresh onto the outgoing response, so the
 * browser stores the rotated tokens rather than retrying with the expired ones.
 */
function withRefreshedCookies(response: NextResponse, cookies: string[]): NextResponse {
  for (const cookie of cookies) response.headers.append('set-cookie', cookie)
  return response
}

function redirectToLogin(request: NextRequest, pathname: string) {
  const loginUrl = request.nextUrl.clone()
  loginUrl.pathname = '/login'
  loginUrl.search = ''
  // Preserve the full path *and* query so the user lands back exactly where
  // they were — a booking URL without its query is a different page.
  loginUrl.searchParams.set('redirect_to', pathname + request.nextUrl.search)
  return NextResponse.redirect(loginUrl)
}

/**
 * The backend gave no verdict, so neither the page nor the login form is right:
 * the role was never checked, and the session may be perfectly good. Answers 503
 * at the same URL, so trying again needs no more than a reload.
 */
function unavailableResponse(): NextResponse {
  return new NextResponse(
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Temporarily unavailable | LegalXOnline</title></head>' +
    '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0F1115;color:#fff;font-family:system-ui,sans-serif">' +
    '<main style="max-width:26rem;padding:1.5rem;text-align:center">' +
    '<h1 style="font-size:1.5rem">Temporarily unavailable</h1>' +
    '<p style="line-height:1.6">We could not load this page just now. You have not been signed out. Please try again in a moment.</p>' +
    // An empty href is this same URL, query included.
    '<p><a href="" style="display:inline-block;padding:.75rem 1.5rem;border-radius:.5rem;background:#D4AF37;color:#0F1115;font-weight:600;text-decoration:none">Try again</a></p>' +
    '<p><a href="/" style="color:#D4AF37">Go to the home page</a></p>' +
    '</main></body></html>',
    {
      status: 503,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'retry-after': '30',
        'x-robots-tag': 'noindex',
      },
    }
  )
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Before anything else: withdrawn pages answer 410 whether or not the card
  // still exists in the database.
  if (isGone(pathname)) return goneResponse()

  const guard = matchGuard(pathname)
  const needsClient = isLawyerBookingPath(pathname)
  if (!guard && !needsClient) return NextResponse.next()

  const allowedRoles: Role[] = guard ? guard.roles : ['client']

  const session = await checkSession(BACKEND_URL, {
    accessToken: request.cookies.get('lx_access_token')?.value,
    refreshToken: request.cookies.get('lx_refresh_token')?.value,
    visitorIp: visitorIp(request.headers),
  })

  if (session.status === 'signed-out') {
    // Genuinely signed out → back to login, and clear the stale cookies
    const response = redirectToLogin(request, pathname)
    response.cookies.delete('lx_access_token')
    response.cookies.delete('lx_refresh_token')
    return response
  }

  if (session.status === 'unavailable') {
    // Dev: let through so the UI is testable without a running backend
    const response = process.env.NODE_ENV === 'development' ? NextResponse.next() : unavailableResponse()
    return withRefreshedCookies(response, session.cookies)
  }

  if (!allowedRoles.includes(session.role)) {
    // Signed in, wrong role. Send them to their own home rather than to
    // login, which would look like the session had broken.
    const homeUrl = request.nextUrl.clone()
    homeUrl.pathname = HOME_FOR_ROLE[session.role] ?? '/'
    homeUrl.search = ''
    return withRefreshedCookies(NextResponse.redirect(homeUrl), session.cookies)
  }

  return withRefreshedCookies(NextResponse.next(), session.cookies)
}

// Link prefetches are deliberately not excluded. A prefetched page can be shown
// on click without another request, so skipping them would skip the role check.
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
