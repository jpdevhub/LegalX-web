import { test } from 'node:test'
import assert from 'node:assert/strict'
import { safeRedirectPath } from './safeRedirect.ts'

test('keeps in-site paths, with their query and hash', () => {
  for (const p of ['/', '/account', '/checkout/rent-agreement?lawyer=abc&x=1', '/orders/1#chat', '/lawyer-dashboard/payouts']) {
    assert.equal(safeRedirectPath(p), p)
  }
})

test('missing or empty falls back to home', () => {
  for (const p of [null, undefined, '']) assert.equal(safeRedirectPath(p), '/')
})

test('anything that can leave the site falls back to home', () => {
  const hostile = [
    'https://evil.com',
    'HTTPS://evil.com',
    'http:evil.com',
    '//evil.com',
    '///evil.com',
    '/\\evil.com',
    '\\\\evil.com',
    '/\t/evil.com', // browsers strip tabs and newlines before parsing a URL
    '/\n/evil.com',
    '/\r\\evil.com',
    '\t//evil.com',
    ' //evil.com',
    '/.//evil.com', // dot segments collapse to //evil.com
    '/x/..//evil.com',
    'javascript:alert(1)',
    'data:text/html,x',
    'evil.com',
    'account',
    '?next=/x',
  ]
  for (const p of hostile) assert.equal(safeRedirectPath(p), '/', JSON.stringify(p))
})

test('a URL inside the query is only data, so the path survives', () => {
  assert.equal(safeRedirectPath('/request?ref=https://evil.com'), '/request?ref=https://evil.com')
})
