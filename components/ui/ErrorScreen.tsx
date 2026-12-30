import { StatusScreen, statusPrimary, statusSecondary } from './StatusScreen'

/** Shown by app/error.tsx and app/global-error.tsx. */
export function ErrorScreen({ digest }: { digest?: string }) {
  return (
    <StatusScreen
      title="Kuch galat ho gaya, dobara try karo"
      actions={
        <>
          <button type="button" onClick={() => window.location.reload()} className={statusPrimary}>
            Reload karo
          </button>
          {/* A full page load on purpose: the running app has just failed, so
              the way out should not depend on its router. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/" className={statusSecondary}>Home par jao</a>
        </>
      }
    >
      <p>Page load nahi ho paya. Reload karne se aksar theek ho jata hai.</p>
      {/* The only link between what a visitor saw and the server log entry. */}
      {digest && <p className="mt-3 text-xs text-slate-500">Error code: {digest}</p>}
    </StatusScreen>
  )
}
