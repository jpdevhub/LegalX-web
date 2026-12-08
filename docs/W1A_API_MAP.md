# Phase W1a — backend API map

Backend read from `legalX-backend`. The endpoints W1a needs now all exist: the
reads and the order guards were added in backend phase **B2**, which is merged to
backend `main` (b934a78). Code is the source of truth.

## Status

Every endpoint W1a needs exists on backend `main`. Items marked **(B2)** came with
that phase. Migration `20261208000001` (a `client_request_id` column on
`service_orders`) must be applied wherever the backend runs before the website's
coins-order flow is used.

| Needed by W1a | Status |
| --- | --- |
| Lawyers offering a service | Live |
| Create + pay (coins / Razorpay) + price-change & idempotency guards | **(B2)** |
| Client: list my orders | **(B2)** `GET /api/orders` |
| Client: order detail + full status timeline (incl. "Refund delayed") | **(B2)** `GET /api/orders/:id` |
| Cancel, approve, rate, deliverable download | Live |
| Revision request with a note | **(B2)** |
| Lawyer: offerings read / write | Live |
| Lawyer: my order queue + detail | **(B2)** same two GETs (lawyer sees assigned) |
| Lawyer: accept, start, deliver | Live |

`GET /api/account/orders` reads `applications`, `consultations` and wallet
top-ups — the OLD flow, not `service_orders`. `GET /api/applications/lawyer` is
the old flow and shows every application to every lawyer; do not use it for the
document-order queue.

## Conventions

- Browser calls go to same-origin `/api/*` (rewrite to the backend), cookie auth.
- Mutations need `x-csrf-token` (`/api/orders` and `/api/lawyers` are both
  CSRF-checked). `apiFetch` in `lib/api.ts` handles the token. GETs need no CSRF.
- Errors are `{ error }`, with `code` only where listed below.
- Zod failure: `400 { error: 'Validation failed', details: { field: string[] } }`.
- Common: `401 { error: 'Not authenticated' }`, `403 { error: 'Invalid CSRF token' }`,
  `429` rate limit.

## Public reads

### `GET /api/config`
`{ config: { accept_window_hours: 48, max_revisions: 2, document_min_price_paise: 9900,
platform_fee_rate: 0.2, deliverable_max_mb: 15, refund_coin_bonus_paise: 1000,
order_call_free_minutes: 15, mask_flag_threshold: 3 } }` (values seen live).

### `GET /api/services` and `GET /api/services/:slug`
List `{ services: [...] }`, detail `{ service }`. Each has `govtDuty` and the
additive `fromPricePaise`, `fromPriceRupees`, `lawyerCount`, `available`
(`null` = lookup failed, which is not the same as `false`).
`priceLine` / `priceNumeric` are the old static price. **Do not show them for
the lawyer-priced flow.** `404 { error: 'Service not found' }`.

### `GET /api/services/:slug/lawyers?sort=price|turnaround|rating`
```
{ slug, sort, available: true, govtDuty,
  lawyers: [{ slug /* the lawyer's account id */, name, initials, photoUrl,
    experience, rating, reviewCount, languages, pricePaise, priceRupees,
    turnaroundDays }] }
```
None: `{ slug, lawyers: [], available: false }` (no `govtDuty` here).
Errors: `404`, `500`. Card `rating` is `lawyer_profiles.avg_rating`; the
order-rating route does not update it, so document ratings do not show here.

## Client order lifecycle

`order` (from create / cancel / rate etc.) is:
`{ id, orderNumber, serviceSlug, lawyerId, status, pricePaise, priceRupees,
payMethod, acceptDeadline, createdAt }`.

`status`: `new → accepted → in_progress ⇄ awaiting_client → delivered →
completed`, plus `cancelled`, `refunded`.

### `POST /api/orders` (client) — **(B2 adds the two guard fields)**
```
{ serviceSlug, lawyerId: uuid, payMethod: 'coins'|'razorpay',
  customerNotes?: ≤2000,
  expectedPricePaise?: int,   // the price the client was shown (B2)
  clientRequestId?: uuid }    // idempotency key (B2)
```
No price is sent as the charge; the server reads the lawyer's current offering.

- **Always send `expectedPricePaise`** = the `pricePaise` the lawyer card showed.
  If the lawyer changed the price since, the server refuses:
  `409 { error, code: 'PRICE_CHANGED', pricePaise, priceRupees }`. Re-read the
  price (re-fetch the lawyer card), show the new figure, and let the client
  decide again.
- **Always send a fresh `clientRequestId`** (`crypto.randomUUID()`), generated
  **once per order attempt** and reused across retries of that same attempt, so a
  slow/retried request cannot create or charge a second order. Generate a new one
  only when the user deliberately starts a new order.

Responses:
- coins: `201 { paid: true, order }`; an idempotent repeat (same `clientRequestId`)
  or a within-60 s duplicate: `200 { paid: true, order, deduped: true }`.
- razorpay: `201 { paid: false, razorpay: { orderId, amount /* paise */, currency, keyId, testMode } }`.
  No order row exists until the payment settles.

Errors: `403 'Only clients can place orders'`, `404 'Unknown service'`,
`409 'This lawyer is not offering that service'`,
`409 'This lawyer is not available right now'`,
`409 PRICE_CHANGED`, `402 { code: 'INSUFFICIENT_FUNDS' }`, `500`.

Coins use the purchased balance only. `GET /api/wallet` returns
`{ walletPaise, freeCreditPaise, spendablePaise }`; for documents only
`walletPaise` counts. Make the "the free grant cannot pay for documents" message
explicit at checkout.

### `POST /api/orders/razorpay/verify`
`{ razorpayOrderId, razorpayPaymentId, razorpaySignature }` → `{ ok: true, order }`.
Idempotent. The `payment.captured` webhook settles the same order if the browser
never calls this. Errors: `400` (various), `404`, `500`.

### `GET /api/orders` — **(B2)** the caller's own orders
Client: orders they placed. Lawyer: orders assigned to them. Newest first,
up to 100. `{ orders: [order, …] }` (the `order` shape above). A coins order
whose charge never landed is hidden. `403` for a non-client/non-lawyer account.

### `GET /api/orders/:id` — **(B2)** order detail + timeline
Participants only (client owner, assigned lawyer, admin). Read-only.
```
{ order: { ...order,
    customerNotes, revisionCount, maxRevisions, rating, ratingComment,
    deliveredAt, completedAt, cancelledAt, counterpartyName /* display name only */,
    refund: { method, amountPaise, bonusPaise, refundedAt } },
  timeline: [{ status, note, createdAt }] /* ascending; includes "Refund delayed — being reviewed" */ }
```
A client's own unpaid coins order returns `404` (same hiding as the list); a
retry of the order with the same `clientRequestId` charges it and it appears.
Errors: `403 'Not your order'`, `404`, `500`.

### `POST /api/orders/:id/cancel`
`{ refundMethod?: 'coins'|'razorpay' }` (default coins; a coins-paid order always
refunds to coins). `{ order, refund: { ok, method, amountPaise, bonusPaise } }`
or `{ order, refund: { ok: false, pending: true, message } }`. Only before the
lawyer accepts. `403`, `404`, `409`.

### `POST /api/orders/:id/request-revision` — **(B2 adds the note)**
`{ note?: ≤2000 }` → `{ order }`. The note reaches the lawyer (timeline +
notification). `409` when not delivered or no revisions left (`maxRevisions`).

### `POST /api/orders/:id/approve`
`{ order }`. `409` unless delivered.

### `POST /api/orders/:id/rate`
`{ rating: 1–5, comment?: ≤2000 }` → `{ ok: true, rating, comment }`.
`409` unless delivered or completed. Repeatable (overwrites).

### `GET /api/orders/:id/deliverables` (client, assigned lawyer, admin)
`{ deliverables: [{ id, fileName, mimeType, sizeBytes, url /* signed, 1 h */, createdAt }] }`,
newest first. `403`, `404`.

### `POST /api/orders/:id/report-problem`
`{ reason: 5–2000 }` → `{ ok: true, held }`. `409` if cancelled/refunded.

## Lawyer

### `GET /api/lawyers/me/document-offerings`
`{ offerings: [{ slug, title, govtDutyNote, enabled, pricePaise, priceRupees,
turnaroundDays, takeHome /* sentence, or null */, updatedAt }] }` — all 8 services.
`403 'Not a lawyer account'`.

### `PUT /api/lawyers/me/document-offerings/:slug`
`{ enabled: boolean, pricePaise?: int ≥ 9900, turnaroundDays?: 1–60 }` → `{ offering }`.
Errors: `400` validation, `400 { code: 'PRICE_REQUIRED' }`,
`400 { code: 'TURNAROUND_REQUIRED' }`, `404 'Unknown service'`.
`takeHome` exists only for a **saved** price. A live preview while typing must use
`platform_fee_rate` from `/api/config`, then be replaced by the server's sentence
after saving.

### Lawyer status updates (assigned lawyer only) → `{ order }`
- `POST /api/orders/:id/accept` (`new → accepted`)
- `POST /api/orders/:id/start` (`accepted → in_progress`)
- `POST /api/orders/:id/deliver` — multipart field `file`, PDF/JPG/PNG ≤ 15 MB,
  from `in_progress` or `awaiting_client`. `400` bad/missing/oversize file.

`POST /api/orders/:id/request-input` (`in_progress → awaiting_client`) exists but
has no client reply route until chat (W1b) — do not surface it in W1a.
Errors: `403`, `404`, `409`. There is no decline route.

## Notes for the W1a build

- `request-revision` carries a note, but there is no chat in W1a; the note is
  the only channel to tell the lawyer what to change.
- `customerNotes` at checkout is the only information a lawyer receives in W1a
  (no filing-details form, no chat).
- Order notifications link to `/orders`; the lawyer-side queue is
  `/lawyer-dashboard/documents`.
- `proxy.ts` matches `/api/*`; `next.config.ts` sets
  `experimental.proxyClientMaxBodySize: '16mb'` so a 15 MB deliverable upload
  passes the Next proxy.

## Checks

`npx tsc --noEmit`, `npm test` (`lib/orderLogic.test.ts`) and `npm run build` pass.
Files added or changed in W1a add no lint problems.
