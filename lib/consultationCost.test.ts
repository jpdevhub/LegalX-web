import { test } from 'node:test'
import assert from 'node:assert/strict'
import { estimateCostPaise } from './consultationCost.ts'

test('90 seconds at ₹20/min is ₹30, not two whole minutes', () => {
  assert.equal(estimateCostPaise(90, 20), 3000)
})

test('anything under a minute costs one minute', () => {
  for (const s of [0, 1, 59, 60]) assert.equal(estimateCostPaise(s, 20), 2000)
})

test('the result is whole paise', () => {
  assert.equal(estimateCostPaise(100, 20), 3333)
  assert.equal(estimateCostPaise(61, 25), 2542)
})
