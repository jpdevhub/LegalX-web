/**
 * The first backend URL that is set, or an error.
 *
 * There is no default on purpose. A guessed localhost or an old host makes a
 * misconfigured deployment look healthy while every sign-in check fails, whereas
 * a build that stops leaves the previous deployment serving.
 */
export function requireBackendUrl(...candidates: (string | undefined)[]): string {
  const url = candidates.find(Boolean)
  if (!url) {
    throw new Error(
      'Backend URL is not configured. Set BACKEND_URL and NEXT_PUBLIC_BACKEND_URL ' +
      '(Vercel → Environment Variables, or .env.local for development, e.g. http://localhost:4000).'
    )
  }
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(`Backend URL must start with http:// or https://, got "${url}".`)
  }
  return url.replace(/\/+$/, '')
}
