import { getDocument } from '@/lib/documents'
import { statusLabel } from '@/lib/orderLogic'

/** The service's display name from the local catalogue, or the slug as a last resort. */
export function serviceTitle(slug: string): string {
  return getDocument(slug)?.title ?? slug.replace(/-/g, ' ')
}

const LIGHT_TONE: Record<string, string> = {
  new: 'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300',
  accepted: 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300',
  in_progress: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
  awaiting_client: 'bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300',
  delivered: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  completed: 'bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-300',
  cancelled: 'bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300',
  refunded: 'bg-purple-50 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300',
}

const DARK_TONE: Record<string, string> = {
  new: 'bg-blue-500/15 text-blue-300',
  accepted: 'bg-sky-500/15 text-sky-300',
  in_progress: 'bg-amber-500/15 text-amber-300',
  awaiting_client: 'bg-orange-500/15 text-orange-300',
  delivered: 'bg-emerald-500/15 text-emerald-300',
  completed: 'bg-slate-500/15 text-slate-400',
  cancelled: 'bg-red-500/15 text-red-300',
  refunded: 'bg-purple-500/15 text-purple-300',
}

export function StatusBadge({ status, dark = false, label }: { status: string; dark?: boolean; label?: string }) {
  const tone = (dark ? DARK_TONE : LIGHT_TONE)[status] ?? (dark ? 'bg-slate-500/15 text-slate-400' : 'bg-slate-100 text-slate-700')
  return (
    <span className={`inline-block text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${tone}`}>
      {label ?? statusLabel(status)}
    </span>
  )
}

export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export function formatDay(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}
