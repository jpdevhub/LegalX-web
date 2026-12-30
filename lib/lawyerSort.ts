import type { ApiLawyer } from './api'

/** Ways to order the public directory. */
export type DirectorySort = 'online' | 'rating' | 'experience' | 'price'

/**
 * Who can take a call now, not who is rated highest: Bar Council rules allow a
 * listing, not a ranking. Rating stays available for a visitor who picks it.
 */
export const DEFAULT_LAWYER_SORT: DirectorySort = 'online'

type Sortable = Pick<ApiLawyer, 'slug' | 'online' | 'rating' | 'experience'> & { fees: { chat: number } }

export function sortDirectory<T extends Sortable>(lawyers: readonly T[], by: DirectorySort): T[] {
  return [...lawyers].sort((a, b) => {
    if (by === 'rating') return b.rating - a.rating
    if (by === 'experience') return b.experience - a.experience
    if (by === 'price') return a.fees.chat - b.fees.chat
    // Ties break on the account id, which says nothing about the lawyer. They
    // cannot be left as they arrive, because the API sends highest rating first.
    // Signup order would do as well, but the API does not send a signup date.
    return Number(b.online) - Number(a.online) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)
  })
}
