import { ApiLawyer, apiGetLawyers, apiGetLawyer } from './api'

// Re-export the ApiLawyer type as Lawyer for backwards compatibility
export type { ApiLawyer as Lawyer }

// Re-export for use in ApiLawyer reviews/education types
export type { LawyerReview, LawyerEducation } from './api'

export const SPECIALIZATIONS = [
  'All',
  'Criminal & Civil Law',
  'Family & Divorce Law',
  'Corporate & Startup Law',
  'Cheque Bounce & Money Recovery',
  'Property & Real Estate Law',
]

/*
 * There is deliberately NO fallback data here.
 *
 * This file used to ship five invented advocates and serve them whenever the
 * backend was unreachable in development. A visitor who sees a lawyer who does
 * not exist will open their profile and try to book them, so lawyers come from
 * the backend and only the backend. An empty result is reported honestly as
 * empty, and a failure as a failure — never as a made-up list.
 */

/**
 * Fetch all lawyers from the API. Returns an empty list if the backend is
 * unavailable; callers that must tell "nobody is listed" apart from "could not
 * load" should call `apiGetLawyers` directly, which throws.
 */
export async function getLawyers(): Promise<ApiLawyer[]> {
  try {
    return (await apiGetLawyers()) ?? []
  } catch (err) {
    console.warn('[getLawyers] Backend unavailable.', err)
    return []
  }
}

/**
 * Fetch a single lawyer by slug, or undefined if there is no such lawyer (or the
 * backend cannot be reached).
 */
export async function getLawyer(slug: string): Promise<ApiLawyer | undefined> {
  try {
    return (await apiGetLawyer(slug)) ?? undefined
  } catch {
    return undefined
  }
}
