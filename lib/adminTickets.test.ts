import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_REPLY, replyProblem, ticketAcceptsReplies, TICKET_TABS } from './adminTickets.ts'

test('the tabs are the statuses the backend filters by', () => {
  assert.deepEqual(TICKET_TABS.map(t => t.id), ['open', 'in_progress', 'resolved', 'closed', 'all'])
})

test('only a closed ticket refuses a reply', () => {
  for (const s of ['open', 'in_progress', 'resolved']) assert.equal(ticketAcceptsReplies(s), true, s)
  assert.equal(ticketAcceptsReplies('closed'), false)
})

test('a reply needs words, and is measured after trimming as the backend does', () => {
  assert.ok(replyProblem(''))
  assert.ok(replyProblem('  \n '))
  assert.equal(replyProblem(` ${'a'.repeat(MAX_REPLY)} `), null)
  assert.ok(replyProblem('a'.repeat(MAX_REPLY + 1)))
})
