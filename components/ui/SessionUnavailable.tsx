/**
 * Shown when the backend could not say who is signed in. The wording matches the
 * 503 page proxy.ts answers with, which covers the same outage on a full load.
 */
export function SessionUnavailable({ onRetry, fullScreen = false }: { onRetry: () => void; fullScreen?: boolean }) {
  return (
    <div role="alert" className={`${fullScreen ? 'min-h-screen' : 'min-h-[60vh]'} bg-[#0F1115] flex items-center justify-center px-6 py-16`}>
      <div className="w-full max-w-md text-center">
        <h1 className="text-2xl font-bold text-white">Temporarily unavailable</h1>
        <p className="mt-3 text-sm text-slate-400 leading-relaxed">
          We could not load this page just now. You have not been signed out. Please try again in a moment.
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-8 h-11 px-6 rounded-md bg-[#D4AF37] hover:bg-[#E5C050] text-[#0F1115] text-sm font-bold transition-colors"
        >
          Try again
        </button>
      </div>
    </div>
  )
}
