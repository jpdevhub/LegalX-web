/**
 * Where to go after signing in, from the `redirect_to` query parameter.
 *
 * Anyone can put anything in that parameter, so a link to our own login page
 * could hand a freshly signed-in user to a look-alike site. Only a path on this
 * site is accepted; everything else becomes the home page.
 *
 * A leading-slash check alone is not enough: browsers read `//evil.com` and
 * `/\evil.com` as another host, and strip tabs and newlines before parsing. So
 * the value is resolved the way a browser would, and must stay on our origin.
 */
const PLACEHOLDER_ORIGIN = 'https://site.invalid'

export function safeRedirectPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith('/')) return '/'
  let url: URL
  try {
    url = new URL(raw, PLACEHOLDER_ORIGIN)
  } catch {
    return '/'
  }
  // The pathname check catches `/.//evil.com`, which stays on this origin until
  // its dot segment is dropped and the router is handed `//evil.com`.
  if (url.origin !== PLACEHOLDER_ORIGIN || url.pathname.startsWith('//')) return '/'
  return url.pathname + url.search + url.hash
}
