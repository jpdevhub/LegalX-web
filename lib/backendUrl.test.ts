import { test } from 'node:test'
import assert from 'node:assert/strict'
import { requireBackendUrl } from './backendUrl.ts'

test('returns the first value that is set, without a trailing slash', () => {
  assert.equal(requireBackendUrl('https://a.test', 'https://b.test'), 'https://a.test')
  assert.equal(requireBackendUrl(undefined, 'https://b.test/'), 'https://b.test')
  assert.equal(requireBackendUrl('', 'http://localhost:4000'), 'http://localhost:4000')
})

test('throws, naming the variables, when nothing is set', () => {
  assert.throws(() => requireBackendUrl(undefined, ''), /BACKEND_URL/)
})

test('throws on a value that is not an http(s) URL', () => {
  assert.throws(() => requireBackendUrl('legalx-backend.onrender.com'), /https?:/)
})
