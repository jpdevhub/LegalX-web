import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bucketLine, customTopUp, refundSplitLine } from './walletText.ts'

const none = { paise: 0, expiresAt: null }

test('the wallet line names each bucket with money in it, and its expiry', () => {
  assert.equal(bucketLine({
    purchasedPaise: 25_000,
    welcome: { paise: 10_000, expiresAt: '2027-03-31T00:00:00Z' },
    bonus: { paise: 5_000, expiresAt: '2027-01-30T00:00:00Z' },
  }), 'Purchased ₹250 · Welcome ₹100 (expires 31 Mar) · Bonus ₹50 (expires 30 Jan)')
  assert.equal(bucketLine({ purchasedPaise: 25_000, welcome: none, bonus: none }), 'Purchased ₹250')
  assert.equal(bucketLine({ purchasedPaise: 0, welcome: none, bonus: none }), '')
})

test('bonuses that expire on different days say "from"; the day is the Indian one', () => {
  assert.equal(bucketLine({
    purchasedPaise: 0, welcome: none,
    bonus: { paise: 5_000, expiresAt: '2027-01-29T20:00:00Z', lastExpiresAt: '2027-02-10T00:00:00Z' },
  }), 'Bonus ₹50 (expires from 30 Jan)')
})

test('a refund is explained only when credit is part of it', () => {
  const base = { amountPaise: 50_000, canChooseBank: false, purchasedPaise: 50_000, bonusPaise: 0, welcomePaise: 0 }
  assert.equal(refundSplitLine(base), null)
  assert.equal(refundSplitLine({ ...base, purchasedPaise: 40_000, welcomePaise: 10_000 }),
    'It goes back where it came from: ₹400 purchased, ₹100 welcome credit. Credit keeps its original expiry date.')
})

test('a hand-typed top-up is ₹100 to ₹1,00,000 in whole rupees', () => {
  assert.deepEqual(customTopUp(' 100 '), { rupees: 100 })
  assert.deepEqual(customTopUp('100000'), { rupees: 100_000 })
  for (const bad of ['99', '100001', '150.5', '', '-200', 'abc']) assert.ok('error' in customTopUp(bad), bad)
})
