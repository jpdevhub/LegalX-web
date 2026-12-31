'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiGetAddonDeclines, type AddonDeclineRow } from '@/lib/api'
import { toLoadState, type LoadState } from '@/lib/orderLogic'
import { EmptyState, ErrorState, SkeletonRows, formatDateTime } from '@/components/admin/AdminUI'

/**
 * How often clients turn down each advocate's requests for extra work. The flag
 * is the server's and only a prompt to look: it changes nothing for the advocate.
 */
export default function AdminAddonDeclinesPage() {
  const [state, setState] = useState<LoadState<{ windowDays: number; lawyers: AddonDeclineRow[] }>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => { setState({ status: 'loading' }); setAttempt(a => a + 1) }, [])

  useEffect(() => {
    let cancelled = false
    toLoadState(() => apiGetAddonDeclines()).then(next => { if (!cancelled) setState(next) })
    return () => { cancelled = true }
  }, [attempt])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold text-white mb-1.5">Add-on declines</h1>
        <p className="text-sm text-slate-400">
          Paid requests for extra work that clients turned down{state.status === 'ok' ? `, over the last ${state.data.windowDays} days` : ''}.
          Flagged when more than 40% or more than 5 were declined.
        </p>
      </div>

      {state.status === 'loading' ? <SkeletonRows rows={5} />
        : state.status === 'error' ? <ErrorState message={state.message} onRetry={reload} />
        : state.data.lawyers.length === 0 ? <EmptyState title="No requests in this period" hint="Advocates appear here once they send a paid request." />
        : (
          <div className="rounded-xl border border-white/8 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-white/[0.03] text-xs text-slate-400">
                <tr>
                  <th scope="col" className="text-left font-semibold px-4 py-3">Advocate</th>
                  <th scope="col" className="text-right font-semibold px-4 py-3">Sent</th>
                  <th scope="col" className="text-right font-semibold px-4 py-3">Declined</th>
                  <th scope="col" className="text-right font-semibold px-4 py-3">Rate</th>
                  <th scope="col" className="text-left font-semibold px-4 py-3 whitespace-nowrap">Last declined</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {state.data.lawyers.map(l => (
                  <tr key={l.lawyerId} className="text-slate-300">
                    <td className="px-4 py-3">
                      <span className="text-white font-medium">{l.name || 'Unnamed'}</span>
                      {l.flagged && <span className="ml-2 inline-block px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[11px] font-semibold">Flagged</span>}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{l.sent}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{l.declined}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{Math.round(l.rate * 100)}%</td>
                    <td className="px-4 py-3 whitespace-nowrap">{l.lastDeclinedAt ? formatDateTime(l.lastDeclinedAt) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </div>
  )
}
