/**
 * What the admin support screens show and offer, with no React and no fetch.
 * The backend decides every reply again; this only avoids a form it refuses.
 */

/** Tabs of the ticket list. Each id is a `status` GET /api/admin/tickets filters by. */
export const TICKET_TABS = [
  { id: 'open',        label: 'Open' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'resolved',    label: 'Resolved' },
  { id: 'closed',      label: 'Closed' },
  { id: 'all',         label: 'All' },
] as const

export type TicketFilter = (typeof TICKET_TABS)[number]['id']

/** Same limit as the backend's reply schema. */
export const MAX_REPLY = 4000

/** Only a closed ticket refuses a reply; the server answers 409 TICKET_CLOSED. */
export function ticketAcceptsReplies(status: string): boolean {
  return status !== 'closed'
}

/** Why this reply cannot be sent, or null when it can. */
export function replyProblem(text: string): string | null {
  const length = text.trim().length
  if (length === 0) return 'Write a reply first.'
  if (length > MAX_REPLY) return `Keep the reply under ${MAX_REPLY} characters.`
  return null
}
