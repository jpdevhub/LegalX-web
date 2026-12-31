import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeTranscript, withOlder } from './chatPages.ts'

const row = (n: number) => ({ id: `m${n}`, created_at: `2026-12-31T10:00:0${n}Z` })
const ids = (rows: { id: string }[]) => rows.map(r => r.id).join()

test('older messages go in front, each one once', () => {
  assert.equal(ids(withOlder([row(3), row(4)], [row(1), row(2), row(3)])), 'm1,m2,m3,m4')
})
test('the newest page adds to what is loaded instead of replacing it', () => {
  const r = mergeTranscript([row(1), row(2), row(3)], [row(3), row(4)])
  assert.equal(ids(r.messages), 'm1,m2,m3,m4')
  assert.equal(r.restarted, false)
})
test('a page that touches nothing loaded starts again, so no gap is hidden', () => {
  const r = mergeTranscript([row(1), row(2)], [row(5), row(6)])
  assert.equal(ids(r.messages), 'm5,m6')
  assert.equal(r.restarted, true)
})
test('nothing new keeps the same list, so the screen does not redraw', () => {
  const have = [row(1), row(2)]
  assert.equal(mergeTranscript(have, [row(2)]).messages, have)
})
