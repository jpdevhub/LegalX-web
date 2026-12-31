/** Putting pages of a consultation's messages together. */
interface Row { id: string; created_at: string }

/** Messages from either list, each once, in the server's order. */
export function withOlder<T extends Row>(have: T[], more: readonly T[]): T[] {
  const seen = new Set(have.map(m => m.id))
  const added = more.filter(m => !seen.has(m.id))
  if (added.length === 0) return have
  const key = (m: T) => `${m.created_at} ${m.id}`
  return [...have, ...added].sort((a, b) => (key(a) < key(b) ? -1 : 1))
}

/**
 * The transcript on screen with a newly read page added. Older pages already
 * loaded stay, except when the new page touches none of them. Then a stretch
 * between was missed, and only the page is known to be whole.
 */
export function mergeTranscript<T extends Row>(have: T[], page: readonly T[]): { messages: T[]; restarted: boolean } {
  const seen = new Set(have.map(m => m.id))
  if (have.length === 0 || (page.length > 0 && !page.some(m => seen.has(m.id)))) {
    return { messages: [...page], restarted: true }
  }
  return { messages: withOlder(have, page), restarted: false }
}
