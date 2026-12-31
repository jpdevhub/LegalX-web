import type { NextConfig } from 'next'

// BACKEND_URL: server-side only (no NEXT_PUBLIC_ prefix)
// Next.js rewrites() run server-side and read this at request-time, not build-time.
// Set this in Vercel → Environment Variables as: BACKEND_URL = https://legalx-backend-gl4b.onrender.com
//
// NEXT_PUBLIC_BACKEND_URL: client-side CSP header generation (build-time)
// Set this in Vercel too, same value.
// Production Render URL — used if env vars are not set on Vercel.
// ALWAYS set BACKEND_URL on Vercel → https://legalx-backend-gl4b.onrender.com
const RENDER_BACKEND = 'https://legalx-backend-gl4b.onrender.com'
const isDev = process.env.NODE_ENV === 'development'

const backendUrl = process.env.BACKEND_URL
  || process.env.NEXT_PUBLIC_BACKEND_URL
  || (isDev ? 'http://localhost:4000' : RENDER_BACKEND)

// Build CSP dynamically so the Render backend host is always in connect-src
const cspBackendUrl = process.env.NEXT_PUBLIC_BACKEND_URL
  || process.env.BACKEND_URL
  || (isDev ? 'http://localhost:4000' : RENDER_BACKEND)
const backendHost = cspBackendUrl.startsWith('http')
  ? new URL(cspBackendUrl).origin
  : cspBackendUrl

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

const cspHeader = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-eval' 'unsafe-inline' ${RAZORPAY} https://js.stripe.com https://cdn.jsdelivr.net https://cdn.agora.io`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: https: blob:",
  `connect-src 'self' ${backendHost} ${RAZORPAY} https://*.supabase.co https://*.resend.com wss://*.supabase.co https://*.agora.io wss://*.agora.io`,
  // blob: is the preview of a delivered PDF (components/order-room/DeliveredFiles.tsx).
  `frame-src 'self' blob: ${RAZORPAY} https://js.stripe.com`,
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
    // cuts it off at 10 MB by default. 21 MB leaves room for the multipart envelope
    // around a 20 MB PDF, the largest that can be delivered. The backend still
    // enforces the real limit (deliverable_max_mb).
    proxyClientMaxBodySize: '21mb',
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
