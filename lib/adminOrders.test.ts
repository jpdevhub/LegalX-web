import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canAdminCancel, canAdminReassign, canReleaseEarning, docStatusLabel, parsePartialRefund, DOC_STATUS_TABS } from './adminOrders.ts'

test('open orders can be cancelled and reassigned, closed ones cannot', () => {
  for (const s of ['new', 'accepted', 'in_progress', 'awaiting_client', 'delivered']) {
    assert.equal(canAdminCancel(s), true, s)
    assert.equal(canAdminReassign(s), true, s)
  }
  for (const s of ['completed', 'cancelled', 'refunded']) {
    assert.equal(canAdminCancel(s), false, s)
    assert.equal(canAdminReassign(s), false, s)
  }
})

test('an earning can be released until the money has gone back', () => {
  assert.equal(canReleaseEarning('completed'), true)
  assert.equal(canReleaseEarning('refunded'), false)
  assert.equal(canReleaseEarning('cancelled'), false)
})

test('every doc_status has a tab, and an unknown one is still readable', () => {
  assert.deepEqual(DOC_STATUS_TABS.map(t => t.id),
    ['new', 'accepted', 'in_progress', 'awaiting_client', 'delivered', 'completed', 'cancelled', 'refunded'])
  assert.equal(docStatusLabel('in_progress'), 'In Progress')
  assert.equal(docStatusLabel('some_new_state'), 'some new state')
})

test('a partial refund is held to what is left', () => {
  const order = { pricePaise: 100_000, refundedPaise: 40_000 }
  assert.deepEqual(parsePartialRefund('600', order), { amountPaise: 60_000 })
  assert.ok('error' in parsePartialRefund('600.01', order))
  for (const bad of ['', '0', '-5', 'abc']) assert.ok('error' in parsePartialRefund(bad, order), bad)
  assert.deepEqual(parsePartialRefund('600', { pricePaise: null, refundedPaise: null }), { amountPaise: 60_000 })
})
