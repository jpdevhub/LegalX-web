import { test } from 'node:test'
import assert from 'node:assert/strict'
import { affordableMinutes } from './affordableMinutes.ts'

test('the platform fee comes out of the coins, never out of welcome credit alone', () => {
  const at20 = { feePerMinute: 20, platformFeePaise: 700 }
  assert.equal(affordableMinutes({ ...at20, creditPaise: 10_000, walletPaise: 0 }), 5)
  assert.equal(affordableMinutes({ ...at20, creditPaise: 0, walletPaise: 2_600 }), 0)
  assert.equal(affordableMinutes({ ...at20, creditPaise: 0, walletPaise: 2_700 }), 1)
  assert.equal(affordableMinutes({ ...at20, creditPaise: 1_000, walletPaise: 3_700 }), 2)
})
