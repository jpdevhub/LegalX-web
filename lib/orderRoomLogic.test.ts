// Run with: npm test   (Node's built-in runner; no extra dependencies)
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  mergeMessages, shouldRing, renewDelayMs, secondsUntil, pollDelayMs, notificationHref,
  orderAlerts, filingToRows, rowsToFiling, extendTarget, reusableSendId, addonView, canLeaveCheckout,
  settingChanges,
  type RoomMessage,
} from './orderRoomLogic.ts'

const msg = (seq: number, id = `m${seq}`, body = 'x'): RoomMessage => ({
  id, seq, mine: false, senderRole: 'lawyer', body, maskCategories: [], attachment: null, createdAt: '2026-12-29T10:00:00Z',
})

describe('mergeMessages', () => {
  test('keeps oldest to newest and never duplicates', () => {
    const out = mergeMessages([msg(3), msg(9)], [msg(9), msg(12), msg(1)])
    assert.deepEqual(out.map(m => m.seq), [1, 3, 9, 12])
  })
  test('a fresher copy replaces the old one (file links expire)', () => {
    assert.equal(mergeMessages([msg(1, 'a', 'old')], [msg(1, 'a', 'new')])[0].body, 'new')
  })
  test('nothing new returns the same array, so React does not re-render', () => {
    const prev = [msg(1)]
    assert.equal(mergeMessages(prev, []), prev)
  })
})

describe('calls', () => {
  test('rings only for a ringing call somebody else started', () => {
    assert.equal(shouldRing({ status: 'ringing', startedByMe: false }), true)
    assert.equal(shouldRing({ status: 'ringing', startedByMe: true }), false)
    assert.equal(shouldRing({ status: 'active', startedByMe: false }), false)
    assert.equal(shouldRing(null), false)
  })
  test('renews about 60 seconds before the token runs out', () => {
    assert.equal(renewDelayMs(180), 120_000)
    assert.equal(renewDelayMs(70), 35_000)
    assert.equal(renewDelayMs(10), 5_000)
    assert.equal(renewDelayMs(Number.NaN), 30_000)
  })
  test('counts down to expiresAt and never goes below zero', () => {
    const now = Date.parse('2026-12-29T10:00:00Z')
    assert.equal(secondsUntil('2026-12-29T10:01:30Z', now), 90)
    assert.equal(secondsUntil('2026-12-29T09:00:00Z', now), 0)
    assert.equal(secondsUntil(null, now), null)
  })
  test('polls back off 10, 20, 40 after failures', () => {
    assert.equal(pollDelayMs(5_000, 0), 5_000)
    assert.equal(pollDelayMs(5_000, 1), 10_000)
    assert.equal(pollDelayMs(5_000, 2), 20_000)
    assert.equal(pollDelayMs(5_000, 9), 40_000)
    assert.equal(pollDelayMs(30_000, 1), 30_000)
  })
})

describe('notificationHref', () => {
  const at = (link: string | null, data: Record<string, unknown> | null) => notificationHref({ link, data })
  test('opens the exact part of the order', () => {
    assert.equal(at('/orders/abc', { screen: 'order_chat', orderId: 'abc' }), '/orders/abc#chat')
    assert.equal(at('/orders/abc', { screen: 'order_call' }), '/orders/abc#chat')
    assert.equal(at('/lawyer-dashboard/documents/abc', { screen: 'order_addons' }), '/lawyer-dashboard/documents/abc#addons')
    assert.equal(at('/orders/abc', { screen: 'order_revision' }), '/orders/abc#revision')
  })
  test('open offers open the offers list', () => {
    assert.equal(at('/lawyer-dashboard/documents', { screen: 'open_offers' }), '/lawyer-dashboard/documents?tab=offers')
  })
  test('unknown screens fall back to the order, and other links are left alone', () => {
    assert.equal(at('/orders/abc', { screen: 'something_new' }), '/orders/abc')
    assert.equal(at('/wallet', null), '/wallet')
    assert.equal(at(null, null), null)
  })
  test('an admin review request opens the review queue', () => {
    assert.equal(at('/admin/documents', { event: 'review_requested', orderId: 'abc' }), '/admin/order-reviews')
  })
})

describe('orderAlerts', () => {
  const order = (id: string, status: string, extra: object = {}) => ({ id, status, serviceSlug: 's', lawyerId: 'l', ...extra })
  const note = (orderId: string, screen: string, is_read = false) => ({
    id: `n-${orderId}-${screen}`, title: 'T', is_read, link: `/orders/${orderId}`, data: { orderId, screen },
  })
  test('lists what needs the client, one line per order and place', () => {
    const out = orderAlerts(
      [order('a', 'delivered'), order('b', 'awaiting_client'), order('c', 'new', { lawyerId: null }), order('d', 'completed')],
      [note('a', 'order_chat'), note('a', 'order_chat'), note('d', 'order_addons'), note('d', 'order_chat', true)],
    )
    assert.deepEqual(out.map(a => a.href), ['/orders/a', '/orders/b', '/orders/c', '/orders/a#chat', '/orders/d#addons'])
  })
  test('nothing to do is an empty list', () => {
    assert.deepEqual(orderAlerts([order('d', 'completed')], []), [])
  })
})

describe('filing details', () => {
  test('keeps numbers and booleans as they were unless edited', () => {
    const rows = filingToRows({ witnesses: 2, registered: true, pan: 'X', blank: null })
    assert.deepEqual(rowsToFiling(rows), { ok: true, data: { witnesses: 2, registered: true, pan: 'X', blank: null } })
    rows[0].value = '3'
    assert.equal((rowsToFiling(rows) as { data: Record<string, unknown> }).data.witnesses, '3')
  })
  test('refuses what the server would refuse', () => {
    assert.equal(rowsToFiling([{ name: ' ', value: 'a' }]).ok, false)
    assert.equal(rowsToFiling([{ name: 'a', value: '1' }, { name: 'a ', value: '2' }]).ok, false)
    assert.equal(rowsToFiling([{ name: 'x'.repeat(65), value: '' }]).ok, false)
    assert.equal(rowsToFiling([{ name: 'a', value: 'x'.repeat(2001) }]).ok, false)
    assert.equal(rowsToFiling(Array.from({ length: 61 }, (_, i) => ({ name: `f${i}`, value: '' }))).ok, false)
  })
  test('an empty new row is ignored', () => {
    assert.deepEqual(rowsToFiling([{ name: '', value: '' }]), { ok: true, data: {} })
  })
})

describe('extendTarget', () => {
  test('asks for the minutes held plus what the top-up buys, capped at 120', () => {
    assert.equal(extendTarget(10, 20_000, 10), 30)
    assert.equal(extendTarget(100, 100_000, 10), 120)
    assert.equal(extendTarget(0, 10_000, 30), 3)
    assert.equal(extendTarget(10, 20_000, 0), null)
    assert.equal(extendTarget(10, 20_000, null), null)
  })
})

describe('reusableSendId', () => {
  test('a retry of the same message keeps its id, a different one gets a new id', () => {
    let n = 0
    const next = () => `id${++n}`
    const first = reusableSendId(null, 'hello|', next)
    assert.equal(reusableSendId(first, 'hello|', next).id, first.id)
    assert.notEqual(reusableSendId(first, 'bye|', next).id, first.id)
  })
})

describe('addonView', () => {
  test('a paid add-on given back reads as refunded', () => {
    assert.equal(addonView({ status: 'paid', refundedAt: '2026-12-29' }).label, 'Refunded')
    assert.equal(addonView({ status: 'paid', refundedAt: null }).label, 'Paid')
    assert.equal(addonView({ status: 'quoted', refundedAt: null }).open, true)
    assert.equal(addonView({ status: 'cancelled', refundedAt: null }).label, 'Withdrawn')
  })
})

describe('checkout choice', () => {
  test('nothing may be paid until the client has chosen', () => {
    assert.equal(canLeaveCheckout(null), false)
    assert.equal(canLeaveCheckout(true), true)
    assert.equal(canLeaveCheckout(false), true)
  })
})

describe('settingChanges', () => {
  test('sends only the edited keys', () => {
    assert.deepEqual(settingChanges({ a: 1, b: 2 }, { a: '1', b: '3' }), { ok: true, changes: { b: 3 } })
    assert.deepEqual(settingChanges({ a: 1 }, { a: '' }), { ok: false, key: 'a' })
    assert.deepEqual(settingChanges({ a: 1 }, { a: 'ten' }), { ok: false, key: 'a' })
  })
})
