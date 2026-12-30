import type { ReactNode } from 'react'
import { LXLogoMark } from '@/components/ui/LXLogo'

/** Shared button looks for the actions passed to StatusScreen. */
export const statusPrimary =
  'inline-flex items-center justify-center h-11 px-6 rounded-md bg-[#C9A227] hover:bg-[#D4B840] text-[#0A0D14] text-sm font-bold transition-colors'
export const statusSecondary =
  'inline-flex items-center justify-center h-11 px-6 rounded-md border border-white/15 hover:border-[#C9A227] text-slate-200 hover:text-[#C9A227] text-sm font-semibold transition-colors'

/**
 * The full-page message behind the 404 and error pages.
 *
 * Self-contained: these render when a layout may have failed, so nothing here
 * reads the session, fetches, or relies on the header being present.
 */
export function StatusScreen({ code, title, children, actions }: {
  code?: string
  title: string
  children: ReactNode
  actions: ReactNode
}) {
  return (
    <main className="min-h-screen bg-[#080B12] text-white flex items-center justify-center px-6 py-16">
      <div className="w-full max-w-md text-center">
        <LXLogoMark height={44} className="text-[#C9A227] mx-auto mb-8" />
        {code && <p className="text-sm font-semibold text-[#C9A227] tabular-nums mb-2">{code}</p>}
        <h1 className="text-2xl sm:text-3xl font-bold leading-tight text-balance">{title}</h1>
        <div className="mt-3 text-sm text-slate-400 leading-relaxed">{children}</div>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">{actions}</div>
      </div>
    </main>
  )
}
