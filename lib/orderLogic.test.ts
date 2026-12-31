// Run with: npm test   (Node's built-in runner; no extra dependencies)
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptCountdown, buildTimeline, latestRevisionRequest, canApprove, canCancel, canRate, canRequestRevision,
  ATTEMPT_TTL_MS, PENDING_TTL_MS, classifyPlaceOrderError, classifyVerifyError, clearPendingPayment,
  clearRequestId, createSubmitGate, formatPaise, getRequestId, isAttemptUncertain, lawyerActions,
  loadPendingPayment, markAttemptUncertain, requestKeyName, parseRupeesToPaise, orderCost, placeOrder, queueTabFor,
  refundChoices, refundState, savePendingPayment, sortLawyers, takeHomePreviewPaise, toLoadState,
  validateChatFile, validateDeliverables, validateOfferingPrice, validateRating, validateRevisionNote, groupVersions, workLabel,
  type CreateResponse, type KeyValueStore, type PendingRecord, type PlaceOrderInput,
} from './orderLogic.ts'

// ── Fakes ─────────────────────────────────────────────────────────────────────

class ApiErr extends Error {
  status: number; code?: string; body: Record<string, unknown>
  constructor(message: string, status: number, body: Record<string, unknown> = {}) {
    super(message); this.status = status; this.body = body
    this.code = typeof body.code === 'string' ? body.code : undefined
  }
}

function memStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v) },
    removeItem: k => { data.delete(k) },
  }
}

let n = 0
const uuid = () => `123e4567-e89b-42d3-a456-${String(++n).padStart(12, '0')}`

const baseInput = (over: Partial<PlaceOrderInput> = {}): PlaceOrderInput => ({
  serviceSlug: 'affidavit-drafting',
  lawyerId: '00000000-0000-4000-8000-0000000000aa',
  payMethod: 'coins',
  expectedPricePaise: 49_900,
  clientRequestId: uuid(),
  ...over,
})

/**
 * A server that behaves like the real one where it matters: idempotent on the
 * request key (one order and one charge per key), and refusing when the price it
 * holds differs from the one the client expects.
 */
function fakeServer(opts: { pricePaise: number; failFirstResponses?: number }) {
  const state = { price: opts.pricePaise, charges: 0, calls: 0, orders: new Map<string, { id: string }>(), keysSeen: [] as string[] }
  let toDrop = opts.failFirstResponses ?? 0
  const post = async (body: PlaceOrderInput): Promise<CreateResponse> => {
    state.calls++
    state.keysSeen.push(body.clientRequestId)
    if (body.expectedPricePaise !== state.price) {
      throw new ApiErr('This lawyer\'s price has changed.', 409, {
        code: 'PRICE_CHANGED', pricePaise: state.price, priceRupees: state.price / 100,
      })
    }
    let order = state.orders.get(body.clientRequestId)
    const existed = Boolean(order)
    if (!order) {
      order = { id: `order-${state.orders.size + 1}` }
      state.orders.set(body.clientRequestId, order)
      state.charges++ // the money moves here, once per key
    }
    // The response can be lost AFTER the server did its work.
    if (toDrop > 0) { toDrop--; throw new TypeError('Failed to fetch') }
    return { paid: true, order: { id: order.id, status: 'new', pricePaise: state.price }, ...(existed ? { deduped: true } : {}) }
  }
  return { state, post }
}

// ── Price changed ─────────────────────────────────────────────────────────────

describe('price changed', () => {
  test('a stale price is refused with the NEW price, and nothing is charged', async () => {
    const srv = fakeServer({ pricePaise: 59_900 }) // lawyer raised it from 499 to 599
    const r = await placeOrder(srv.post, baseInput({ expectedPricePaise: 49_900 }))
    assert.equal(r.ok, false)
    assert.ok(!r.ok && r.kind === 'price_changed')
    assert.equal(!r.ok && r.kind === 'price_changed' ? r.pricePaise : null, 59_900)
    assert.equal(srv.state.charges, 0)
  })

  test('only an explicit second attempt at the new price places the order', async () => {
    const srv = fakeServer({ pricePaise: 59_900 })
    const input = baseInput({ expectedPricePaise: 49_900 })
    const first = await placeOrder(srv.post, input)
    assert.ok(!first.ok && first.kind === 'price_changed')
    // The screen now shows ₹599 and waits. Same key, new confirmed price.
    const second = await placeOrder(srv.post, { ...input, expectedPricePaise: 59_900 })
    assert.ok(second.ok && second.kind === 'paid')
    assert.equal(srv.state.charges, 1)
  })

  test('a PRICE_CHANGED answer without a usable price is NOT confirmable', () => {
    const f = classifyPlaceOrderError(new ApiErr('changed', 409, { code: 'PRICE_CHANGED' }))
    assert.equal(f.kind, 'rejected')
    const bad = classifyPlaceOrderError(new ApiErr('changed', 409, { code: 'PRICE_CHANGED', pricePaise: -5 }))
    assert.equal(bad.kind, 'rejected')
  })

  test('refuses to send when the price on screen is not a real positive paise amount', async () => {
    let called = 0
    const post = async () => { called++; return { paid: true as const, order: { id: 'x', status: 'new', pricePaise: 1 } } }
    for (const bad of [0, -100, 499.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = await placeOrder(post, baseInput({ expectedPricePaise: bad }))
      assert.equal(r.ok, false)
    }
    assert.equal(called, 0)
  })

  test('refuses to send without a valid idempotency key', async () => {
    let called = 0
    const post = async () => { called++; return { paid: true as const, order: { id: 'x', status: 'new', pricePaise: 1 } } }
    const r = await placeOrder(post, baseInput({ clientRequestId: 'not-a-uuid' }))
    assert.equal(r.ok, false)
    assert.equal(called, 0)
  })
})

// ── Retry / idempotency ───────────────────────────────────────────────────────

describe('retry and idempotency', () => {
  test('a lost response is "unknown outcome", never "not placed"', async () => {
    const srv = fakeServer({ pricePaise: 49_900, failFirstResponses: 1 })
    const r = await placeOrder(srv.post, baseInput())
    assert.ok(!r.ok && r.kind === 'unknown_outcome')
  })

  test('retrying the SAME key after a lost response charges exactly once', async () => {
    const srv = fakeServer({ pricePaise: 49_900, failFirstResponses: 1 })
    const input = baseInput()
    const first = await placeOrder(srv.post, input)
    assert.ok(!first.ok && first.kind === 'unknown_outcome')
    const retry = await placeOrder(srv.post, input) // same input → same key
    assert.ok(retry.ok && retry.kind === 'paid')
    assert.equal(retry.ok && retry.kind === 'paid' ? retry.deduped : null, true)
    assert.equal(srv.state.charges, 1)
    assert.equal(srv.state.orders.size, 1)
  })

  test('many rapid retries of one attempt still make one order', async () => {
    const srv = fakeServer({ pricePaise: 49_900 })
    const input = baseInput()
    await Promise.all([placeOrder(srv.post, input), placeOrder(srv.post, input), placeOrder(srv.post, input)])
    assert.equal(srv.state.charges, 1)
  })

  test('a server error after the request may have run is also "unknown outcome"', () => {
    for (const status of [500, 502, 503, 504]) {
      assert.equal(classifyPlaceOrderError(new ApiErr('boom', status)).kind, 'unknown_outcome')
    }
  })

  test('the key is reused across retries and survives a reload (stored)', () => {
    const store = memStore()
    const a = getRequestId(store, uuid, 'affidavit-drafting', 'L1', 'coins')
    const b = getRequestId(store, uuid, 'affidavit-drafting', 'L1', 'coins')
    assert.equal(a, b)
    // "Reload": a brand-new call path reading the same storage.
    const c = getRequestId(store, () => { throw new Error('must not mint a new key') }, 'affidavit-drafting', 'L1', 'coins')
    assert.equal(a, c)
  })

  test('the key does not change when the price changes (price is not part of it)', () => {
    const store = memStore()
    const before = getRequestId(store, uuid, 'affidavit-drafting', 'L1', 'coins')
    // price moves from 499 to 599: the key is looked up the same way
    const after = getRequestId(store, uuid, 'affidavit-drafting', 'L1', 'coins')
    assert.equal(before, after)
  })

  test('different lawyer, service or payment method get different keys', () => {
    const store = memStore()
    const base = getRequestId(store, uuid, 'affidavit-drafting', 'L1', 'coins')
    assert.notEqual(base, getRequestId(store, uuid, 'affidavit-drafting', 'L2', 'coins'))
    assert.notEqual(base, getRequestId(store, uuid, 'legal-notice-drafting', 'L1', 'coins'))
    assert.notEqual(base, getRequestId(store, uuid, 'affidavit-drafting', 'L1', 'razorpay'))
  })

  test('after a confirmed order the key is cleared, so the next order is new', () => {
    const store = memStore()
    const first = getRequestId(store, uuid, 'affidavit-drafting', 'L1', 'coins')
    clearRequestId(store, 'affidavit-drafting', 'L1', 'coins')
    const next = getRequestId(store, uuid, 'affidavit-drafting', 'L1', 'coins')
    assert.notEqual(first, next)
  })

  test('if storage throws, the key is still reused within the page', () => {
    const broken: KeyValueStore = {
      getItem() { throw new Error('blocked') },
      setItem() { throw new Error('blocked') },
      removeItem() { throw new Error('blocked') },
    }
    const a = getRequestId(broken, uuid, 'affidavit-drafting', 'LBROKEN', 'coins')
    const b = getRequestId(broken, uuid, 'affidavit-drafting', 'LBROKEN', 'coins')
    assert.equal(a, b)
  })

  test('a key from another person on the same browser is never reused', () => {
    const store = memStore()
    const a = getRequestId(store, uuid, 'affidavit-drafting', 'LU', 'coins', { userId: 'user-a' })
    const b = getRequestId(store, uuid, 'affidavit-drafting', 'LU', 'coins', { userId: 'user-b' })
    assert.notEqual(a, b)
    assert.equal(a, getRequestId(store, uuid, 'affidavit-drafting', 'LU', 'coins', { userId: 'user-a' }))
  })

  test('an old unconfirmed key expires, so a deliberate new order the next day is a new order', () => {
    const store = memStore()
    const t0 = 1_000_000_000_000
    const first = getRequestId(store, uuid, 'affidavit-drafting', 'LT', 'coins', { now: t0 })
    assert.equal(getRequestId(store, uuid, 'affidavit-drafting', 'LT', 'coins', { now: t0 + ATTEMPT_TTL_MS - 1000 }), first)
    assert.notEqual(getRequestId(store, uuid, 'affidavit-drafting', 'LT', 'coins', { now: t0 + ATTEMPT_TTL_MS + 1000 }), first)
  })

  test('an attempt that got no clear answer stays marked uncertain across reloads, and clears with the key', () => {
    const store = memStore()
    getRequestId(store, uuid, 'affidavit-drafting', 'LX', 'coins')
    assert.equal(isAttemptUncertain(store, 'affidavit-drafting', 'LX', 'coins'), false)
    markAttemptUncertain(store, 'affidavit-drafting', 'LX', 'coins')
    assert.equal(isAttemptUncertain(store, 'affidavit-drafting', 'LX', 'coins'), true)
    // the key itself is unchanged by the mark
    const same = getRequestId(store, () => { throw new Error('no new key') }, 'affidavit-drafting', 'LX', 'coins')
    assert.ok(same)
    clearRequestId(store, 'affidavit-drafting', 'LX', 'coins')
    assert.equal(isAttemptUncertain(store, 'affidavit-drafting', 'LX', 'coins'), false)
  })

  test('the uncertain mark also holds when storage is blocked', () => {
    const broken: KeyValueStore = {
      getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') }, removeItem() { throw new Error('blocked') },
    }
    getRequestId(broken, uuid, 'affidavit-drafting', 'LBLK', 'coins')
    markAttemptUncertain(broken, 'affidavit-drafting', 'LBLK', 'coins')
    assert.equal(isAttemptUncertain(broken, 'affidavit-drafting', 'LBLK', 'coins'), true)
  })

  test('a corrupt stored key is replaced, not sent', () => {
    const store = memStore()
    store.setItem(requestKeyName('affidavit-drafting', 'LC', 'coins'), 'garbage')
    const k = getRequestId(store, uuid, 'affidavit-drafting', 'LC', 'coins')
    assert.notEqual(k, 'garbage')
  })
})

describe('no double submit', () => {
  test('the second click in the same tick is refused until the first finishes', () => {
    const gate = createSubmitGate()
    assert.equal(gate.tryEnter(), true)
    assert.equal(gate.tryEnter(), false)
    assert.equal(gate.busy, true)
    gate.leave()
    assert.equal(gate.tryEnter(), true)
  })
})

// ── Other failures the screen must word clearly ───────────────────────────────

describe('failure wording and routing', () => {
  test('402 / INSUFFICIENT_FUNDS', () => {
    assert.equal(classifyPlaceOrderError(new ApiErr('Not enough coins', 402, { code: 'INSUFFICIENT_FUNDS' })).kind, 'insufficient_funds')
  })
  test('401, 403, 404/409', () => {
    assert.equal(classifyPlaceOrderError(new ApiErr('x', 401)).kind, 'not_signed_in')
    assert.equal(classifyPlaceOrderError(new ApiErr('x', 403)).kind, 'wrong_account')
    assert.equal(classifyPlaceOrderError(new ApiErr('This lawyer is not available right now', 409)).kind, 'unavailable')
    assert.equal(classifyPlaceOrderError(new ApiErr('Unknown service', 404)).kind, 'unavailable')
  })
  test('a validation error is a plain rejection', () => {
    assert.equal(classifyPlaceOrderError(new ApiErr('Validation failed', 400)).kind, 'rejected')
  })
  test('Razorpay: the amount handed over must equal the price on screen', async () => {
    const mismatch = async (): Promise<CreateResponse> => ({
      paid: false, razorpay: { orderId: 'order_1', amount: 99_900, currency: 'INR', keyId: 'k' },
    })
    const r = await placeOrder(mismatch, baseInput({ payMethod: 'razorpay', expectedPricePaise: 49_900 }))
    assert.equal(r.ok, false)
    const match = async (): Promise<CreateResponse> => ({
      paid: false, razorpay: { orderId: 'order_1', amount: 49_900, currency: 'INR', keyId: 'k' },
    })
    const ok = await placeOrder(match, baseInput({ payMethod: 'razorpay', expectedPricePaise: 49_900 }))
    assert.ok(ok.ok && ok.kind === 'needs_payment')
  })
  test('Razorpay: with a platform fee, the amount must be the price and the fee, to the paisa', async () => {
    const answer = (amount: number) => async (): Promise<CreateResponse> => ({
      paid: false, razorpay: { orderId: 'order_1', amount, currency: 'INR', keyId: 'k' },
    })
    const input = baseInput({ payMethod: 'razorpay', expectedPricePaise: 10_000, platformFeePaise: 700 })
    assert.equal((await placeOrder(answer(10_700), input)).ok, true)
    for (const wrong of [10_000, 10_699, 10_701, 11_400]) assert.equal((await placeOrder(answer(wrong), input)).ok, false, String(wrong))
  })
  test('what an order costs, and the words about its fee', () => {
    assert.deepEqual(orderCost(10_000, 700), {
      totalPaise: 10_700, feeNote: 'Platform fee ₹7 is non-refundable, even if the order is cancelled',
    })
    assert.deepEqual(orderCost(10_000, 0), { totalPaise: 10_000, feeNote: null })
  })
  test('a nonsense success body is not treated as paid', async () => {
    const r = await placeOrder(async () => ({}) as unknown as CreateResponse, baseInput())
    assert.equal(r.ok, false)
  })
})

describe('a captured Razorpay payment is remembered until confirmed', () => {
  const rec = (over: Partial<PendingRecord> = {}): PendingRecord => ({
    razorpayOrderId: 'order_1', razorpayPaymentId: 'pay_1', razorpaySignature: 'sig',
    userId: 'user-a', serviceSlug: 'affidavit-drafting', lawyerId: 'L1', savedAt: Date.now(), ...over,
  })

  test('save → load → clear', () => {
    const store = memStore()
    assert.equal(loadPendingPayment(store, 'user-a'), null)
    const p = rec()
    savePendingPayment(store, p)
    assert.deepEqual(loadPendingPayment(store, 'user-a'), p)
    clearPendingPayment(store, 'user-a')
    assert.equal(loadPendingPayment(store, 'user-a'), null)
  })
  test("one person's captured payment is never offered to, or confirmed for, another", () => {
    const store = memStore()
    savePendingPayment(store, rec())
    assert.equal(loadPendingPayment(store, 'user-b'), null)
    // even if someone copies the record under the other person's key
    store.setItem('lx:order-pending-payment:user-b', JSON.stringify(rec()))
    assert.equal(loadPendingPayment(store, 'user-b'), null)
  })
  test('it survives blocked storage (kept in memory for the page)', () => {
    const broken: KeyValueStore = {
      getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') }, removeItem() { throw new Error('blocked') },
    }
    savePendingPayment(broken, rec({ userId: 'user-blk' }))
    assert.equal(loadPendingPayment(broken, 'user-blk')?.razorpayPaymentId, 'pay_1')
    clearPendingPayment(broken, 'user-blk')
    assert.equal(loadPendingPayment(broken, 'user-blk'), null)
  })
  test('a record older than a week is dropped (the server webhook has settled it by then)', () => {
    const store = memStore()
    const t0 = 1_000_000_000_000
    savePendingPayment(store, rec({ savedAt: t0 }))
    assert.ok(loadPendingPayment(store, 'user-a', t0 + PENDING_TTL_MS - 1000))
    assert.equal(loadPendingPayment(store, 'user-a', t0 + PENDING_TTL_MS + 1000), null)
  })
  test('a corrupt record is ignored', () => {
    const store = memStore()
    store.setItem('lx:order-pending-payment:user-a', '{"razorpayOrderId":5}')
    assert.equal(loadPendingPayment(store, 'user-a'), null)
    store.setItem('lx:order-pending-payment:user-a', 'not json')
    assert.equal(loadPendingPayment(store, 'user-a'), null)
  })
})

describe('confirming a captured payment: what is worth retrying', () => {
  test('network trouble, server errors and rate limits are retried; the payment is safe', () => {
    assert.equal(classifyVerifyError(new Error('Failed to fetch')), 'retry')
    for (const status of [500, 502, 503, 408, 429]) assert.equal(classifyVerifyError(new ApiErr('x', status)), 'retry')
  })
  test('signed out is its own case', () => {
    assert.equal(classifyVerifyError(new ApiErr('x', 401)), 'sign_in')
  })
  test('a refusal from the server (bad signature, not found) is not retried forever', () => {
    assert.equal(classifyVerifyError(new ApiErr('Invalid payment signature', 400)), 'definitive')
    assert.equal(classifyVerifyError(new ApiErr('Order not found', 404)), 'definitive')
  })
})

describe('what placeOrder accepts from the server', () => {
  const ok = { paid: true, order: { id: '11111111-1111-4111-8111-111111111111', status: 'new', pricePaise: 49_900 } } as unknown as CreateResponse
  const rzp = (over: Record<string, unknown> = {}) => ({
    paid: false, razorpay: { orderId: 'order_x', amount: 49_900, currency: 'INR', keyId: 'rzp_test_x', ...over },
  }) as unknown as CreateResponse

  test('"paid" with no order id is not a success and is not a harmless failure either', async () => {
    const r = await placeOrder(async () => ({ paid: true, order: {} }) as unknown as CreateResponse, baseInput())
    assert.equal(r.ok, false)
    if (!r.ok) assert.equal(r.kind, 'unknown_outcome')
    const r2 = await placeOrder(async () => ({ paid: true }) as unknown as CreateResponse, baseInput())
    if (!r2.ok) assert.equal(r2.kind, 'unknown_outcome'); else assert.fail('must not succeed')
  })
  test('a normal paid answer still succeeds', async () => {
    const r = await placeOrder(async () => ok, baseInput())
    assert.equal(r.ok, true)
  })
  test('a coins request never turns into a card payment', async () => {
    const r = await placeOrder(async () => rzp(), baseInput({ payMethod: 'coins' }))
    assert.equal(r.ok, false)
  })
  test('the card payment must be in rupees and fully described', async () => {
    for (const bad of [{ currency: 'USD' }, { keyId: '' }, { orderId: '' }, { amount: 499.5 }]) {
      const r = await placeOrder(async () => rzp(bad), baseInput({ payMethod: 'razorpay' }))
      assert.equal(r.ok, false, JSON.stringify(bad))
    }
    const good = await placeOrder(async () => rzp(), baseInput({ payMethod: 'razorpay' }))
    assert.equal(good.ok, true)
  })
  test('a CSRF refusal is not reported as "wrong account"', () => {
    const r = classifyPlaceOrderError(new ApiErr('Invalid CSRF token', 403))
    assert.notEqual(r.kind, 'wrong_account')
    assert.equal(classifyPlaceOrderError(new ApiErr('Only clients can place orders', 403)).kind, 'wrong_account')
  })
})

// ── Error states ──────────────────────────────────────────────────────────────

describe('a failed read is an error, never an empty list', () => {
  test('success with zero rows is "ok" with an empty array', async () => {
    const s = await toLoadState(async () => [] as number[])
    assert.deepEqual(s, { status: 'ok', data: [] })
  })
  test('a rejected read is "error" and carries a message', async () => {
    const s = await toLoadState(async () => { throw new ApiErr('Could not load your orders', 500) })
    assert.equal(s.status, 'error')
    assert.equal(s.status === 'error' ? s.message : '', 'Could not load your orders')
  })
  test('the HTTP status is carried so a 404 can be told from an outage', async () => {
    const s = await toLoadState(async () => { throw new ApiErr('Order not found', 404) })
    assert.equal(s.status === 'error' ? s.httpStatus : null, 404)
    const net = await toLoadState(async () => { throw new TypeError('Failed to fetch') })
    assert.equal(net.status === 'error' ? net.httpStatus : 'x', undefined)
  })
  test('a non-Error rejection still yields a message', async () => {
    const s = await toLoadState(async () => { throw 'nope' })
    assert.equal(s.status === 'error' ? s.message.length > 0 : false, true)
  })
})

// ── Order page rules ──────────────────────────────────────────────────────────

describe('order actions', () => {
  const o = (status: string, revisionCount = 0, payMethod = 'coins') => ({ status, revisionCount, maxRevisions: 2, payMethod })
  test('cancel only before acceptance', () => {
    assert.equal(canCancel(o('new')), true)
    for (const s of ['accepted', 'in_progress', 'delivered', 'completed', 'cancelled']) assert.equal(canCancel(o(s)), false)
  })
  test('revisions: only when delivered, at most the configured number', () => {
    assert.equal(canRequestRevision(o('delivered', 0)), true)
    assert.equal(canRequestRevision(o('delivered', 1)), true)
    assert.equal(canRequestRevision(o('delivered', 2)), false)
    assert.equal(canRequestRevision(o('in_progress', 0)), false)
  })
  test('approve and rate', () => {
    assert.equal(canApprove(o('delivered')), true)
    assert.equal(canApprove(o('completed')), false)
    assert.equal(canRate(o('delivered')), true)
    assert.equal(canRate(o('completed')), true)
    assert.equal(canRate(o('new')), false)
  })
  test('refund choices: coins default; original payment only for a Razorpay order', () => {
    assert.deepEqual(refundChoices({ payMethod: 'coins' }), ['coins'])
    assert.deepEqual(refundChoices({ payMethod: 'razorpay' }), ['coins', 'razorpay'])
  })
  test('rating bounds', () => {
    assert.equal(validateRating(5, ''), null)
    assert.notEqual(validateRating(0, ''), null)
    assert.notEqual(validateRating(6, ''), null)
    assert.notEqual(validateRating(3.5, ''), null)
  })
})

describe('acceptance countdown', () => {
  const now = Date.parse('2026-12-10T10:00:00Z')
  test('counts down in hours and minutes', () => {
    const c = acceptCountdown('2026-12-12T09:00:00Z', now)
    assert.equal(c.expired, false)
    assert.equal(c.label, '47h 0m left')
  })
  test('under an hour, and under a minute', () => {
    assert.equal(acceptCountdown('2026-12-10T10:30:00Z', now).label, '30m left')
    assert.equal(acceptCountdown('2026-12-10T10:00:30Z', now).label, 'Under a minute left')
  })
  test('expired', () => {
    assert.equal(acceptCountdown('2026-12-10T09:59:59Z', now).expired, true)
  })
  test('an unknown deadline never shows a made-up time', () => {
    assert.equal(acceptCountdown(null, now).label, '')
    assert.equal(acceptCountdown('garbage', now).label, '')
  })
})

describe('timeline and refund state', () => {
  const t = (status: string, note: string | null, createdAt = '2026-12-10T10:00:00Z') => ({ status, note, createdAt })
  test('the delayed-refund row is surfaced as "Refund delayed"', () => {
    const steps = buildTimeline([t('new', null), t('cancelled', 'Refund delayed — being reviewed')])
    assert.equal(steps[1].title, 'Refund delayed')
    assert.equal(steps[1].delayed, true)
    assert.match(steps[1].note ?? '', /being reviewed/i)
  })
  test('an ordinary revision note is shown as written', () => {
    const steps = buildTimeline([t('in_progress', 'Client requested revision #1: fix the address')])
    assert.equal(steps[0].note, 'Client requested revision #1: fix the address')
    assert.equal(steps[0].delayed, false)
  })
  const refund = { method: null, amountPaise: null, bonusPaise: null, refundedAt: null }
  test('cancelled with the delayed note → delayed', () => {
    assert.deepEqual(refundState({ status: 'cancelled', refund }, [t('cancelled', 'Refund delayed — being reviewed')]), { state: 'delayed' })
  })
  test('cancelled, no refund yet → pending', () => {
    assert.deepEqual(refundState({ status: 'cancelled', refund }, [t('cancelled', 'Client cancelled before acceptance')]), { state: 'pending' })
  })
  test('refunded → done with the amounts', () => {
    const r = refundState({ status: 'refunded', refund: { method: 'coins', amountPaise: 49_900, bonusPaise: 1_000, refundedAt: '2026-12-10T11:00:00Z' } }, [])
    assert.deepEqual(r, { state: 'done', method: 'coins', amountPaise: 49_900, bonusPaise: 1_000 })
  })
  test('an active order has no refund state', () => {
    assert.deepEqual(refundState({ status: 'in_progress', refund }, []), { state: 'none' })
  })
})

// ── Lawyer cards, sorting and pricing ─────────────────────────────────────────

describe('lawyer list', () => {
  const L = (name: string, pricePaise: number, rating: number, reviewCount: number, turnaroundDays: number | null) =>
    ({ slug: name, name, pricePaise, rating, reviewCount, turnaroundDays })
  const list = [L('Cara', 59_900, 4.9, 10, 3), L('Abe', 29_900, 0, 0, null), L('Bea', 29_900, 4.2, 4, 1)]
  test('price: cheapest first, ties by name', () => {
    assert.deepEqual(sortLawyers(list, 'price').map(l => l.name), ['Abe', 'Bea', 'Cara'])
  })
  test('rating: best first; unrated last, not "zero stars"', () => {
    assert.deepEqual(sortLawyers(list, 'rating').map(l => l.name), ['Cara', 'Bea', 'Abe'])
  })
  test('turnaround: quickest first; unknown last', () => {
    assert.deepEqual(sortLawyers(list, 'turnaround').map(l => l.name), ['Bea', 'Cara', 'Abe'])
  })
  test('sorting does not mutate the input', () => {
    const copy = [...list]
    sortLawyers(list, 'rating')
    assert.deepEqual(list, copy)
  })
})

describe('money formatting and lawyer pricing', () => {
  test('formatPaise', () => {
    assert.equal(formatPaise(9_900), '₹99')
    assert.equal(formatPaise(149_950), '₹1,499.50')
    assert.equal(formatPaise(Number.NaN), '—')
  })
  test('parseRupeesToPaise accepts clean amounts only', () => {
    assert.equal(parseRupeesToPaise('499'), 49_900)
    assert.equal(parseRupeesToPaise('499.5'), 49_950)
    assert.equal(parseRupeesToPaise(' 99.99 '), 9_999)
    for (const bad of ['', 'abc', '-5', '1e3', '12.345', '1,000', '0x10']) assert.equal(parseRupeesToPaise(bad), null)
  })
  test('the ₹99 floor', () => {
    assert.equal(validateOfferingPrice(9_900), null)
    assert.notEqual(validateOfferingPrice(9_899), null)
    assert.notEqual(validateOfferingPrice(null), null)
  })
  test('take-home preview matches the server rounding (80%, before TDS)', () => {
    assert.equal(takeHomePreviewPaise(50_000, 0.2), 40_000)
    assert.equal(takeHomePreviewPaise(9_999, 0.2), 7_999) // 7999.2 → 7999
    assert.equal(takeHomePreviewPaise(0, 0.2), 0)
  })
})

describe('lawyer queue', () => {
  test('tabs', () => {
    assert.equal(queueTabFor('new'), 'new')
    for (const s of ['accepted', 'in_progress', 'awaiting_client']) assert.equal(queueTabFor(s), 'active')
    assert.equal(queueTabFor('delivered'), 'delivered')
    for (const s of ['completed', 'cancelled', 'refunded']) assert.equal(queueTabFor(s), 'closed')
  })
  test('the lawyer can only take the next valid step', () => {
    assert.deepEqual(lawyerActions('new'), ['accept'])
    assert.deepEqual(lawyerActions('accepted'), ['start'])
    assert.deepEqual(lawyerActions('in_progress'), ['deliver'])
    assert.deepEqual(lawyerActions('delivered'), [])
    assert.deepEqual(lawyerActions('cancelled'), [])
  })
})

const MB = 1024 * 1024
const pdf = (size = MB, name = 'a.pdf', type = 'application/pdf') => ({ name, size, type })

describe('files sent in the chat', () => {
  test('accepts PDF, JPG, PNG up to 15 MB', () => {
    assert.equal(validateChatFile(pdf(5 * MB)), null)
    assert.equal(validateChatFile(pdf(MB, 'a.JPG', 'image/jpeg')), null)
    assert.equal(validateChatFile(pdf(15 * MB, 'a.png', 'image/png')), null)
    assert.notEqual(validateChatFile(pdf(15 * MB + 1)), null)
  })
  test('rejects other types, even with a friendly extension', () => {
    assert.notEqual(validateChatFile(pdf(MB, 'a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')), null)
    assert.notEqual(validateChatFile(pdf(MB, 'a.pdf', 'text/html')), null)
    assert.notEqual(validateChatFile(pdf(MB, 'a.exe', '')), null)
  })
  test('an empty type falls back to the extension, and an empty file is refused', () => {
    assert.equal(validateChatFile(pdf(MB, 'scan.pdf', '')), null)
    assert.notEqual(validateChatFile(pdf(0)), null)
  })
})

describe('files of a delivery', () => {
  test('one to ten', () => {
    assert.notEqual(validateDeliverables([]), null)
    assert.equal(validateDeliverables(Array(10).fill(pdf())), null)
    assert.match(validateDeliverables(Array(11).fill(pdf()))!, /up to 10/)
  })
  test('PDF only, by type and, without one, by extension', () => {
    assert.equal(validateDeliverables([pdf(MB, 'scan.pdf', '')]), null)
    for (const f of [pdf(MB, 'a.jpg', 'image/jpeg'), pdf(MB, 'a.pdf', 'image/png'), pdf(MB, 'a.png', '')]) {
      assert.match(validateDeliverables([f])!, /Only PDF/)
    }
  })
  test('20 MB each: exactly the limit passes, one byte over fails', () => {
    assert.equal(validateDeliverables([pdf(20 * MB)]), null)
    assert.match(validateDeliverables([pdf(20 * MB + 1)])!, /over 20 MB/)
    assert.notEqual(validateDeliverables([pdf(0)]), null)
    assert.match(validateDeliverables([pdf(6 * MB)], 5)!, /over 5 MB/)
  })
  test('one bad file among several is named', () => {
    assert.match(validateDeliverables([pdf(), pdf(MB, 'photo.jpg', 'image/jpeg')])!, /^photo\.jpg: /)
  })
})

describe('versions', () => {
  test('newest first, whatever order they arrive in', () => {
    const f = (id: string, version: number) => ({ id, version })
    const out = groupVersions([f('a', 1), f('c', 3), f('b', 2), f('d', 3)])
    assert.deepEqual(out.map(v => [v.version, v.files.map(x => x.id)]), [[3, ['c', 'd']], [2, ['b']], [1, ['a']]])
    assert.deepEqual(groupVersions([]), [])
  })
})

describe('asking for a revision', () => {
  test('the note is required', () => {
    for (const bad of ['', '    ', 'fix', ' fix ']) assert.notEqual(validateRevisionNote(bad), null)
    assert.equal(validateRevisionNote('fixes'), null)
    assert.equal(validateRevisionNote('x'.repeat(2000)), null)
    assert.notEqual(validateRevisionNote('x'.repeat(2001)), null)
  })
})

describe('workLabel', () => {
  test('names every status the brief lists, and leaves the rest to the caller', () => {
    assert.deepEqual(['draft', 'revision_1', 'revision_2', 'revision_3_paid', 'delivered', 'approved', 'disputed'].map(workLabel),
      ['Draft', 'Revision 1', 'Revision 2', 'Revision 3 (paid)', 'Delivered', 'Approved', 'Disputed'])
    assert.equal(workLabel('something_new'), null)
    assert.equal(workLabel(null), null)
  })
})

describe('the revision note reaches the lawyer', () => {
  const t = (status: string, note: string | null, createdAt: string) => ({ status, note, createdAt })
  test('the note is extracted from the timeline', () => {
    const r = latestRevisionRequest([
      t('delivered', 'Lawyer delivered the document', '2026-12-10T10:00:00Z'),
      t('in_progress', "Client requested revision #1: Please fix the spelling of my father's name", '2026-12-10T11:00:00Z'),
    ])
    assert.deepEqual(r, { number: 1, note: "Please fix the spelling of my father's name", at: '2026-12-10T11:00:00Z', addressed: false })
  })
  test('a request with no note still reports that a revision was asked for', () => {
    const r = latestRevisionRequest([t('in_progress', 'Client requested revision #2', '2026-12-10T11:00:00Z')])
    assert.equal(r?.note, null)
    assert.equal(r?.number, 2)
  })
  test('the latest request wins, and a later delivery marks it addressed', () => {
    const r = latestRevisionRequest([
      t('in_progress', 'Client requested revision #1: first', '2026-12-10T11:00:00Z'),
      t('delivered', 'Lawyer delivered the document', '2026-12-10T12:00:00Z'),
      t('in_progress', 'Client requested revision #2: second', '2026-12-10T13:00:00Z'),
      t('delivered', 'Lawyer delivered the document', '2026-12-10T14:00:00Z'),
    ])
    assert.equal(r?.number, 2)
    assert.equal(r?.note, 'second')
    assert.equal(r?.addressed, true)
  })
  test('no revision requested → null', () => {
    assert.equal(latestRevisionRequest([t('new', null, '2026-12-10T10:00:00Z')]), null)
  })
})
