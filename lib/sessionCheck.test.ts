import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkSession, type SessionFetch } from './sessionCheck.ts'

const URL_ = 'https://api.test'
const json = (status: number, body: unknown, headers?: HeadersInit) => new Response(JSON.stringify(body), { status, headers })
const timeout = () => Promise.reject(new DOMException('timed out', 'TimeoutError'))

/** Fakes the two auth endpoints and records which were called. */
function backend(me: () => Response | Promise<Response>, refresh: () => Response | Promise<Response> = () => json(401, {})) {
  const calls: string[] = []
  const f: SessionFetch = async (url) => {
    const isMe = url.endsWith('/api/auth/me')
    calls.push(isMe ? 'me' : 'refresh')
    return isMe ? me() : refresh()
  }
  return { f, calls }
}
const both = { accessToken: 'a', refreshToken: 'r' }

test('a valid session gives its role', async () => {
  const { f, calls } = backend(() => json(200, { user: { role: 'client' } }))
  assert.deepEqual(await checkSession(URL_, both, f), { status: 'signed-in', role: 'client', cookies: [] })
  assert.deepEqual(calls, ['me'])
})

test('no cookies at all is signed out, without asking the backend', async () => {
  const { f, calls } = backend(() => json(200, {}))
  assert.deepEqual(await checkSession(URL_, {}, f), { status: 'signed-out' })
  assert.deepEqual(calls, [])
})

test('a timeout is unknown, not signed out', async () => {
  const { f, calls } = backend(timeout)
  assert.deepEqual(await checkSession(URL_, both, f), { status: 'unknown' })
  assert.deepEqual(calls, ['me'], 'a slow backend is not asked to rotate the refresh token')
})

test('a backend that is down or limiting is unknown, not signed out', async () => {
  for (const status of [429, 500, 502, 503, 504]) {
    const { f, calls } = backend(() => new Response('<html>Service Suspended</html>', { status }))
    assert.deepEqual(await checkSession(URL_, both, f), { status: 'unknown' }, String(status))
    assert.deepEqual(calls, ['me'])
  }
})

test('a 401 with no refresh token is signed out', async () => {
  const { f } = backend(() => json(401, {}))
  assert.deepEqual(await checkSession(URL_, { accessToken: 'a' }, f), { status: 'signed-out' })
})

test('a 401 that refreshes carries the rotated cookies', async () => {
  const { f } = backend(
    () => json(401, {}),
    () => json(200, { user: { role: 'lawyer' } }, [['set-cookie', 'lx_access_token=n'], ['set-cookie', 'lx_refresh_token=m']]),
  )
  assert.deepEqual(await checkSession(URL_, both, f), {
    status: 'signed-in', role: 'lawyer', cookies: ['lx_access_token=n', 'lx_refresh_token=m'],
  })
})

test('only a refresh token goes straight to refresh', async () => {
  const { f, calls } = backend(() => json(200, {}), () => json(200, { user: { role: 'client' } }))
  assert.equal((await checkSession(URL_, { refreshToken: 'r' }, f)).status, 'signed-in')
  assert.deepEqual(calls, ['refresh'])
})

test('a refused refresh is signed out', async () => {
  for (const status of [401, 403]) {
    const { f } = backend(() => json(401, {}), () => json(status, {}))
    assert.deepEqual(await checkSession(URL_, both, f), { status: 'signed-out' })
  }
})

test('a suspended account (403) is signed out', async () => {
  const { f } = backend(() => json(403, {}), () => json(403, {}))
  assert.deepEqual(await checkSession(URL_, both, f), { status: 'signed-out' })
})

test('a refresh that times out or errors is unknown', async () => {
  for (const refresh of [timeout, () => json(503, {})]) {
    const { f } = backend(() => json(401, {}), refresh)
    assert.deepEqual(await checkSession(URL_, both, f), { status: 'unknown' })
  }
})

test('cookies rotated by a refresh survive an unreadable body', async () => {
  // The old refresh token is already spent, so losing these would sign the user out.
  const { f } = backend(() => json(401, {}), () => new Response('oops', { status: 200, headers: [['set-cookie', 'lx_refresh_token=m']] }))
  assert.deepEqual(await checkSession(URL_, both, f), { status: 'unknown', cookies: ['lx_refresh_token=m'] })
})
