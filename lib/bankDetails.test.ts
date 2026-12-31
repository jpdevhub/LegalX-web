import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkBankForm, EMPTY_BANK_FORM } from './bankDetails.ts'

// Made-up values, not a real account.
const good = {
  beneficiary: ' Test Advocate ', accountNumber: '0000 1111 2222', confirmAccountNumber: '000011112222',
  ifsc: 'test0000001', bankName: ' Test Bank ',
}

test('a good form becomes exactly the body the backend reads', () => {
  assert.deepEqual(checkBankForm(good), {
    input: { beneficiary: 'Test Advocate', accountNumber: '000011112222', ifsc: 'TEST0000001', bankName: 'Test Bank' },
  })
})

test('an empty form names every field that is missing', () => {
  const result = checkBankForm(EMPTY_BANK_FORM)
  assert.ok('errors' in result)
  assert.deepEqual(Object.keys(result.errors).sort(), ['accountNumber', 'bankName', 'beneficiary', 'ifsc'])
})

test('the two account numbers must match', () => {
  const result = checkBankForm({ ...good, confirmAccountNumber: '000011112223' })
  assert.ok('errors' in result)
  assert.deepEqual(Object.keys(result.errors), ['confirmAccountNumber'])
})

test('account numbers and IFSCs the backend refuses are refused here', () => {
  for (const n of ['12345678', '1'.repeat(19), '12345678a', '••••2222']) {
    const r = checkBankForm({ ...good, accountNumber: n, confirmAccountNumber: n })
    assert.ok('errors' in r && r.errors.accountNumber, n)
  }
  for (const ifsc of ['TEST1000001', 'TES00000001', 'TEST000001', 'TEST00000011']) {
    const r = checkBankForm({ ...good, ifsc })
    assert.ok('errors' in r && r.errors.ifsc, ifsc)
  }
})
