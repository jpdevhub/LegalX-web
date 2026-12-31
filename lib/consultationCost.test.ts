import { test } from 'node:test'
import assert from 'node:assert/strict'
import { estimateCostPaise, serverCost } from './consultationCost.ts'

test('whole minutes: a new one is billed once ten seconds of it have passed', () => {
  for (const [seconds, minutes] of [[0, 1], [1, 1], [60, 1], [70, 1], [71, 2], [130, 2], [131, 3]] as const) {
    assert.equal(estimateCostPaise(seconds, 20), minutes * 2000, `${seconds} seconds`)
  }
})

test('the result is whole paise', () => {
  assert.equal(estimateCostPaise(100, 25.5), 5100)
})

test('the server\'s figure is final only once the consultation is over', () => {
  const m = { startedAt: 'x', base_charge_paise: 4000, total_charged_paise: 4700, charged_paise: 4700 }
  assert.deepEqual(serverCost({ ...m, status: 'active' }, 'client'), { paise: 4700, final: false })
  assert.deepEqual(serverCost({ ...m, status: 'completed' }, 'client'), { paise: 4700, final: true })
})

test('the advocate sees the time, without the platform fee', () => {
  const m = { startedAt: 'x', status: 'completed', base_charge_paise: 4000, total_charged_paise: 4700 }
  assert.deepEqual(serverCost(m, 'lawyer'), { paise: 4000, final: true })
})

test('before it starts, or from a backend that sends nothing, there is no server figure', () => {
  assert.equal(serverCost({ startedAt: null, status: 'pending', total_charged_paise: 0 }, 'client'), null)
  assert.equal(serverCost({ startedAt: 'x', status: 'in_progress' }, 'client'), null)
})
