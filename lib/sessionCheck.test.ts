import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { checkSession, visitorIp, type SessionFetch } from './sessionCheck.ts'

const API = 'https://api.test'
const both = { accessToken: 'a', refreshToken: 'r' }
const rotated = ['lx_access_token=new; Path=/; HttpOnly', 'lx_refresh_token=new; Path=/; HttpOnly']

type Answer = () => Response | Promise<Response>
const answer = (status: number, body: unknown = {}, cookies: string[] = []): Answer =>
  () => new Response(JSON.stringify(body), { status, headers: cookies.map(c => ['set-cookie', c] as [string, string]) })
const timesOut: Answer = () => Promise.reject(new DOMException('timed out', 'TimeoutError'))
const unreachable: Answer = () => Promise.reject(new TypeError('fetch failed'))
const user = (role: string) => ({ user: { role } })

/** Stands in for the two auth endpoints and keeps the requests it was sent. */
function backend(me: Answer, refresh: Answer = answer(401)) {
  const calls: { path: string; headers: Headers }[] = []
  const fetcher: SessionFetch = async (url, init) => {
    const path = url.slice(API.length)
    calls.push({ path, headers: new Headers(init.headers) })
    return path === '/api/auth/me' ? me() : refresh()
  }
  return { fetcher, calls, paths: () => calls.map(c => c.path) }
}

describe('checkSession: signed in', () => {
  test('a valid access token gives the role without a refresh', async () => {
    const b = backend(answer(200, user('client')))
    assert.deepEqual(await checkSession(API, both, b.fetcher), { status: 'signed-in', role: 'client', cookies: [] })
    assert.deepEqual(b.paths(), ['/api/auth/me'])
  })

  test('an expired access token is refreshed and the rotated cookies are returned', async () => {
    const b = backend(answer(401), answer(200, user('lawyer'), rotated))
    assert.deepEqual(await checkSession(API, both, b.fetcher), { status: 'signed-in', role: 'lawyer', cookies: rotated })
  })

  test('a refresh token on its own goes straight to refresh', async () => {
    const b = backend(answer(500), answer(200, user('client'), rotated))
    assert.equal((await checkSession(API, { refreshToken: 'r' }, b.fetcher)).status, 'signed-in')
    assert.deepEqual(b.paths(), ['/api/auth/refresh'])
  })
})

describe('checkSession: signed out', () => {
  test('no cookies means signed out, without asking the backend', async () => {
    const b = backend(answer(200, user('client')))
    assert.deepEqual(await checkSession(API, {}, b.fetcher), { status: 'signed-out' })
    assert.deepEqual(b.paths(), [])
  })

  for (const status of [401, 403]) {
    test(`a refresh refused with ${status} means signed out`, async () => {
      const b = backend(answer(status), answer(status))
      assert.deepEqual(await checkSession(API, both, b.fetcher), { status: 'signed-out' })
    })
  }

  test('a refused access token with no refresh token means signed out', async () => {
    const b = backend(answer(401))
    assert.deepEqual(await checkSession(API, { accessToken: 'a' }, b.fetcher), { status: 'signed-out' })
  })
})

describe('checkSession: the backend gave no verdict', () => {
  const failures: [string, Answer][] = [
    ...[429, 500, 502, 503, 504].map(s => [`a ${s}`, answer(s)] as [string, Answer]),
    ['a timeout', timesOut],
    ['a network error', unreachable],
    ['a 200 that is not JSON', () => new Response('<html>', { status: 200 })],
  ]

  for (const [name, failure] of failures) {
    test(`${name} from /me is not a sign-out and spends no refresh token`, async () => {
      const b = backend(failure, answer(200, user('client'), rotated))
      assert.deepEqual(await checkSession(API, both, b.fetcher), { status: 'unavailable', cookies: [] })
      assert.deepEqual(b.paths(), ['/api/auth/me'])
    })

    test(`${name} from /refresh is not a sign-out`, async () => {
      const b = backend(answer(401), failure)
      assert.deepEqual(await checkSession(API, both, b.fetcher), { status: 'unavailable', cookies: [] })
    })
  }

  // The old refresh token is already spent by then, so losing the new one would
  // sign the visitor out on their next page.
  test('cookies rotated by a refresh that then failed are returned', async () => {
    const b = backend(answer(401), answer(503, { code: 'SERVICE_UNAVAILABLE' }, rotated))
    assert.deepEqual(await checkSession(API, both, b.fetcher), { status: 'unavailable', cookies: rotated })
  })
})

describe('the visitor address', () => {
  test('goes to the backend on both calls', async () => {
    const b = backend(answer(401), answer(200, user('client')))
    await checkSession(API, { ...both, visitorIp: '203.0.113.7' }, b.fetcher)
    assert.deepEqual(b.calls.map(c => c.headers.get('x-forwarded-for')), ['203.0.113.7', '203.0.113.7'])
  })

  test('is left out when it is not known', async () => {
    const b = backend(answer(401), answer(200, user('client')))
    await checkSession(API, both, b.fetcher)
    assert.deepEqual(b.calls.map(c => c.headers.has('x-forwarded-for')), [false, false])
  })

  test('is the first entry of x-forwarded-for', () => {
    assert.equal(visitorIp(new Headers({ 'x-forwarded-for': '203.0.113.7' })), '203.0.113.7')
    assert.equal(visitorIp(new Headers({ 'x-forwarded-for': ' 2001:db8::1 , 10.0.0.1' })), '2001:db8::1')
  })

  test('is undefined when the header is missing or empty', () => {
    assert.equal(visitorIp(new Headers()), undefined)
    assert.equal(visitorIp(new Headers({ 'x-forwarded-for': '' })), undefined)
  })
})
