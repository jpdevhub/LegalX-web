/**
 * The loading state for signed-in sections.
 *
 * Not placed at app/loading.tsx on purpose. That starts streaming every public
 * page before it knows whether its content exists, so a missing article answers
 * 200 instead of 404 and search engines keep it.
 */
export function PageLoading() {
  return (
    <div role="status" className="min-h-screen bg-[#080B12] flex items-center justify-center">
      <span className="w-8 h-8 rounded-full border-2 border-white/15 border-t-[#C9A227] animate-spin" aria-hidden />
      <span className="sr-only">Loading</span>
    </div>
  )
}
