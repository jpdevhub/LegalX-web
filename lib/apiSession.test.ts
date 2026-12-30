import { test, describe, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { apiCheckSession, apiGetMe, ApiError, isEndpointMissing, markSessionAlive } from './api.ts'

const realFetch = globalThis.fetch
type Answer = number | 'network error'
let calls: string[] = []

/** `me` answers /api/auth/me in turn, `refresh` answers /api/auth/refresh. */
function backend(me: Answer[], refresh: Answer = 401) {
  calls = []
  globalThis.fetch = (async (url: string) => {
    const path = new URL(url).pathname
    calls.push(path)
    const answer = path === '/api/auth/me' ? me.shift()! : refresh
    if (answer === 'network error') throw new TypeError('fetch failed')
    return new Response(JSON.stringify(answer === 200 ? { user: { id: 'u1', role: 'admin' } } : {}), { status: answer })
  }) as typeof fetch
}

beforeEach(() => markSessionAlive())
afterEach(() => { globalThis.fetch = realFetch })

describe('apiCheckSession', () => {
  test('a good session gives the user, and is reused', async () => {
    backend([200])
    const first = await apiCheckSession()
    assert.equal(first.status, 'signed-in')
    assert.deepEqual(await apiCheckSession(), first)
    assert.deepEqual(calls, ['/api/auth/me'])
  })

  for (const failure of [429, 500, 502, 503, 'network error'] as Answer[]) {
    test(`${failure} from /me is not a sign-out`, async () => {
      backend([failure])
      assert.deepEqual(await apiCheckSession(), { status: 'unavailable' })
    })

    test(`an expired token whose refresh meets ${failure} is not a sign-out`, async () => {
      backend([401], failure)
      assert.deepEqual(await apiCheckSession(), { status: 'unavailable' })
    })
  }

  test('a refused refresh is a sign-out', async () => {
    backend([401], 401)
    assert.deepEqual(await apiCheckSession(), { status: 'signed-out' })
  })

  test('a suspended account is a sign-out', async () => {
    backend([403])
    assert.deepEqual(await apiCheckSession(), { status: 'signed-out' })
  })

  test('an expired token is refreshed', async () => {
    backend([401, 200], 200)
    assert.equal((await apiCheckSession()).status, 'signed-in')
  })

  test('an outage is not remembered, so trying again can succeed', async () => {
    backend([503, 200])
    assert.equal((await apiCheckSession()).status, 'unavailable')
    assert.equal((await apiCheckSession()).status, 'signed-in')
  })

  test('apiGetMe still answers null when there is no user to show', async () => {
    backend([503])
    assert.equal(await apiGetMe(), null)
  })
})

test('only a 404 without a server message means the route is missing', () => {
  assert.equal(isEndpointMissing(new ApiError('Not found.', 404, {})), true)
  assert.equal(isEndpointMissing(new ApiError('No such account', 404, { error: 'No such account' })), false)
  assert.equal(isEndpointMissing(new ApiError('x', 503, {})), false)
  assert.equal(isEndpointMissing(new TypeError('fetch failed')), false)
})
