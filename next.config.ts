import type { NextConfig } from 'next'
import { requireBackendUrl } from './lib/backendUrl'

// BACKEND_URL: server-side only (no NEXT_PUBLIC_ prefix), used by the rewrites.
// NEXT_PUBLIC_BACKEND_URL: also readable in the browser bundle, used for the CSP.
// Set both on Vercel → Environment Variables, to the same value.
//
// With neither set the build stops here rather than falling back to a guessed
// host. A failed build leaves the previous deployment serving.
const isDev = process.env.NODE_ENV === 'development'
const backendUrl = requireBackendUrl(process.env.BACKEND_URL, process.env.NEXT_PUBLIC_BACKEND_URL)

// Build CSP dynamically so the backend host is always in connect-src
const backendHost = new URL(
  requireBackendUrl(process.env.NEXT_PUBLIC_BACKEND_URL, process.env.BACKEND_URL)
).origin

// vercel.live is deliberately absent. Allowing it let the Vercel Toolbar inject
// itself into production pages — that is where the Vercel mark in the corner
// came from, and its marketing copy ("Go from idea to live site in minutes")
// was being picked up as page text by Google's crawler.
/**
 * Razorpay needs more than its script host.
 *
 * Checkout is an iframe that talks to several razorpay.com subdomains, and the
 * methods people actually use in India finish by *submitting a form* to one of
 * them: netbanking hands off to the bank, and a card that triggers 3-D Secure
 * posts to the issuer's ACS page. `form-action 'self'` blocked every one of
 * those, so card and netbanking died silently at the last step while UPI —
 * which completes inside the iframe — looked fine.
 *
 * rzp.io is theirs too: QR, UPI intent and some hosted pages are served from
 * it, so leaving it out breaks scan-to-pay specifically.
 *
 * Bank ACS hosts cannot be enumerated — there are hundreds and they change —
 * so the redirect leg allows https: rather than pretending to a list that
 * would be wrong the first week. Everything else stays pinned.
 */
const RAZORPAY = 'https://*.razorpay.com https://*.rzp.io'

/**
 * Agora's SDK is bundled from npm, so it needs no script host, only connections.
 *
 * It uses two domains: sd-rtn.com is the fallback when agora.io is unreachable.
 * The `:*` matters, because its gateways listen on ports other than 443 and a
 * host written without a port only matches the default one.
 */
const AGORA = 'https://*.agora.io:* wss://*.agora.io:* https://*.sd-rtn.com:* wss://*.sd-rtn.com:*'

/**
 * 'unsafe-inline' has to stay for scripts. Next writes each page's data into
 * inline <script> tags, and without them no page becomes interactive. The
 * alternative is a nonce per request, which would stop every page from being
 * prerendered.
 *
 * 'unsafe-eval' is only for `next dev`, where React uses it to rebuild server
 * stack traces.
 */
const cspHeader = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''} ${RAZORPAY}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: https: blob:",
  `connect-src 'self' ${backendHost} ${RAZORPAY} https://*.supabase.co https://*.resend.com wss://*.supabase.co ${AGORA}`,
  `frame-src 'self' ${RAZORPAY}`,
  // Agora runs its timers in a worker it builds from a blob.
  "worker-src 'self' blob:",
  "media-src 'self' blob:",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  // Razorpay's own hosts, plus the issuing bank a 3-D Secure card is sent to.
  `form-action 'self' ${RAZORPAY} https:`,
  "object-src 'none'",
  "upgrade-insecure-requests",
].join('; ')

const securityHeaders = [
  { key: 'Content-Security-Policy', value: cspHeader },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-XSS-Protection', value: '1; mode=block' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Camera and mic allowed for video consultations
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=()' },
]

// /shorts was the original path; keep shared links working after the rename.
const shortsRedirects = [
  { source: '/shorts', destination: '/knowledge-center', permanent: true },
  { source: '/shorts/:slug', destination: '/knowledge-center/:slug', permanent: true },
]

const nextConfig: NextConfig = {
  turbopack: {},
  experimental: {
    // proxy.ts runs on every /api request, so Next buffers each request body and
    // cuts it off at 10 MB by default — which broke document deliveries: a
    // 15 MB PDF (the allowed maximum) failed with "Request body exceeded 10MB".
    // 16 MB leaves room for the multipart envelope around a 15 MB file. The
    // backend still enforces the real limit (deliverable_max_mb).
    proxyClientMaxBodySize: '16mb',
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }]
  },
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${backendUrl}/api/:path*`,
      },
    ]
  },
  async redirects() {
    return [
      { source: '/legal-documents', destination: '/documents', permanent: true },
      { source: '/legal-documents/:path*', destination: '/documents/:path*', permanent: true },
      { source: '/business-law', destination: '/documents', permanent: true },
      { source: '/request', destination: '/documents', permanent: false },
      { source: '/consultation', destination: '/talk-to-lawyer', permanent: true },
      { source: '/contact', destination: '/about', permanent: false },
      ...shortsRedirects,
    ]
  },
}

export default nextConfig
