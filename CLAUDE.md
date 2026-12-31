# CLAUDE.md — legalx-web-live  (THE live website)

The **live** LegalXOnline website (github.com/jpdevhub/LegalX-web, branch
`main`). ONE Next.js (App Router) codebase serving every web surface. This is
**the** web repo — the old `LegalX-Web` (LegalXOnline org) is an outdated copy;
**ignore it**.

What already exists here: the public marketing/SEO site, the client area, Agora
**web** calls, the full **admin** panel, and the **lawyer PWA**
(`app/lawyer-dashboard`, `app/onboarding/lawyer`).

---

## Platform decision (2026-12-04): web repos & the new lawyer app

- **Live website = `legalx-web-live`** (this repo). Public site + client area +
  Agora web calls + admin + the **existing lawyer PWA**. The old `LegalX-Web`
  is outdated — ignore it.
- **The NEW thing we are building = a native lawyer Android app** in
  `Legalx-lawyer-app` (github.com/LegalXOnline/Legalx-lawyer-app): Expo, **same
  stack as `android-ios`**, reusing its **Agora call-service module** and
  `services/` pattern. **Lawyer role only**, **Bearer** auth, **dark theme**
  (black `#0F1115` / charcoal `#1F232B` / gold `#D4AF37`). The web lawyer PWA
  here keeps working; the native app is an additional surface.
- **ONE backend** (`legalX-backend`) serves everything.

## Repo → commit rules (never mix repos; each change in its own repo)

- Backend changes → `legalX-backend`
- Client app changes → `android-ios`
- Website / admin / lawyer PWA changes → **`legalx-web-live`**
- New native lawyer Android app → `Legalx-lawyer-app`

---

## Non-negotiable rules (shared platform rules)

- **Clients never touch Supabase tables directly** — `supabase-js` is for auth
  only; all data goes through the backend API (`lib/api.ts`).
- **Money is decided on the server.** UIs display server numbers; never compute
  totals (prices, bonuses, per-minute charges, earnings, payouts).
- **Wallet:** one total, with a line for its buckets (`lib/walletText.ts`): purchased (never
  expires), welcome (₹100, 3 months from signup), bonus (30 days). Spent welcome, bonus,
  purchased. One-way: coins are never paid out to a bank or card. Packs come from the server.
- **Refund = what was paid less the ₹7 fee**, no bonus. Paid from the wallet: back to the
  same buckets, without asking. Paid by card: ask wallet (instant) or bank (5–7 days).
- **Extra work:** the lawyer has two single-use boxes (75%, then 50% of the order price).
  The client accepts and pays, or declines with a reason of 10+ characters. No counter-offer.
  Two revisions are free; past them the lawyer does it free, quotes up to the order price,
  or refuses. Limits and `actions` come from `GET /api/orders/:id/room`.
- **Web auth** = HttpOnly cookie `lx_access_token` + CSRF header `x-csrf-token`
  (token from `csrf_token` cookie / `GET /api/auth/csrf`). Role from
  `accounts.role`. The admin panel and lawyer PWA use this same cookie auth.
- No mock data in UI — honest empty states. Comments say WHY. No secrets in code.
  Reuse existing components/hooks/lib; no parallel versions.
- **SEO & copy:** Bar Council of India rules — lawyer profiles are informational
  listings only. No "best lawyer" ranking, no outcome guarantees anywhere. The
  public site must rank: SSR/SSG, metadata, `sitemap.xml`, `robots.txt`, JSON-LD
  (LegalService, Attorney, FAQPage, Article), fast LCP.
- **Indian context:** INR, Indian phone formats, DPDP Act 2023.

## Ask Prince before

Adding a paid service, changing a price/money rule, deleting data, changing
auth, or anything irreversible. One feature at a time:
plan → implement → typecheck → test → commit (`npm run build` is the gate).
Feature branch; never push `main` without his OK.

---

## Stack & commands

Next.js **16.4.6** (App Router), React 19.2, TypeScript 5, Tailwind CSS 4,
installable PWA via `public/manifest.json`.

```bash
npm install
npm run dev        # next dev  (http://localhost:3000)
npm run build      # next build — typecheck/gate
npm start
npm run lint       # eslint
```

## Structure

```
app/
  (site)/             public marketing + SEO site
  login/  signup/     auth
  consultation/       client ⇄ lawyer Agora web calls (chat / voice / video)
  admin/              full admin console (desktop-first, dark)
  lawyer-dashboard/   lawyer PWA area — dark:
    page.tsx layout.tsx consultations/ documents/ notifications/ payouts/ settings/
  onboarding/         onboarding/lawyer — advocate onboarding, onboarding/layout.tsx
components/           shared React components
hooks/                client hooks
lib/
  api.ts              backend API client (cookie + CSRF)
  documents.ts        the 8 services (mirror of backend catalogue)
  lawyers.ts          lawyer directory helpers (no fallback data — G9 resolved)
  orders.ts           document-order API calls (lawyer-priced flow)
  orderLogic.ts       pure money/order rules, tested: `npm test`
  orderRoom.ts        order-room API calls; orderRoomLogic.ts its pure rules, tested
  walletText.ts       wallet and refund wording, tested
  knowledge.ts  gonePaths.ts  utils.ts
public/manifest.json  single installable PWA (standalone, theme #0A0D14)
proxy.ts              dev proxy to the backend API
scripts/              build/util scripts
```

## Known gaps

- **CSRF on lawyer mutations (G8):** the backend now mounts `/api/lawyers` and
  `/api/orders` behind CSRF. Every mutation from this app goes through
  `apiFetch` (adds `x-csrf-token`); the multipart uploads use
  `apiCsrfHeaders()`. Keep it that way — never call `fetch` directly for a
  POST/PUT/PATCH/DELETE.
- **Seed lawyers (G9):** resolved — `lib/lawyers.ts` no longer contains invented
  advocates. Lawyers come from the API only; keep it that way.
- PWA manifest is a single site-wide scope (`start_url /`); if the lawyer area
  needs its own installable scope/theme, that is still to be decided.
