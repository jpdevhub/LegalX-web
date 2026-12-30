import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_LAWYER_SORT, sortDirectory } from './lawyerSort.ts'

const L = (slug: string, online: boolean, rating: number, experience = 1, chat = 25) =>
  ({ slug, online, rating, experience, fees: { chat, voice: 30, video: 40 } })
// In the order the API sends them: highest rating first.
const list = [L('d', false, 5, 2, 90), L('c', true, 4.5, 9, 40), L('a', false, 4, 5, 25), L('b', true, 0, 1, 60)]
const slugs = (k: Parameters<typeof sortDirectory>[1], l = list) => sortDirectory(l, k).map(x => x.slug).join('')

test('the default is online first', () => assert.equal(DEFAULT_LAWYER_SORT, 'online'))

test('online first does not let rating decide the order within a group', () => {
  assert.equal(slugs('online'), 'bcad')
  assert.equal(slugs('online', [...list].reverse()), 'bcad', 'same order however the API sorted them')
})

test('the other sorts still work', () => {
  assert.equal(slugs('rating'), 'dcab')
  assert.equal(slugs('experience'), 'cadb')
  assert.equal(slugs('price'), 'acbd')
})

test('the input is not reordered in place', () => {
  const before = list.map(l => l.slug).join('')
  sortDirectory(list, 'online')
  assert.equal(list.map(l => l.slug).join(''), before)
})
