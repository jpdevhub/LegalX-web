'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { OpenOffers } from '@/components/lawyer-portal/OpenOffers'
import { apiListOrders, type OrderSummary } from '@/lib/orders'
import { acceptCountdown, formatPaise, queueTabFor, toLoadState, workLabel, type LoadState, type QueueTab } from '@/lib/orderLogic'
import { StatusBadge, formatDay, serviceTitle } from '@/components/sections/orders/OrderBits'

/**
 * The lawyer's document-order queue.
 *
 * Reads GET /api/orders, which for a lawyer returns only orders assigned to
 * them — one lawyer can never see another's. This replaces the old applications
 * list, which showed every application to every lawyer and had a placeholder
 * upload button that did nothing.
 */

const TABS: { key: QueueTab; label: string; empty: string }[] = [
  { key: 'new',       label: 'New requests', empty: 'No new orders waiting for you.' },
  { key: 'active',    label: 'In progress',  empty: 'No orders in progress.' },
  { key: 'delivered', label: 'Delivered',    empty: 'Nothing is waiting for a client to review.' },
  { key: 'closed',    label: 'Closed',       empty: 'No completed or cancelled orders yet.' },
]

export default function DocumentOrdersPage() {
  // useSearchParams needs a boundary for the static build.
  return <Suspense fallback={null}><Queue /></Suspense>
}

function Queue() {
  const router = useRouter()
  const section = useSearchParams().get('tab')
  const offers = section === 'offers'
  // The home alert's list: only orders with a revision waiting for the lawyer.
  const revisions = section === 'revisions'
  const [state, setState] = useState<LoadState<OrderSummary[]>>({ status: 'loading' })
  const [tab, setTab] = useState<QueueTab>('new')
  const [now, setNow] = useState(() => Date.now())

  // `attempt` re-runs the read: "Try again" (after showing the skeleton) and
  // coming back to the tab (silently, so the list does not flash).
  const [attempt, setAttempt] = useState(0)
  const load = useCallback(() => { setState({ status: 'loading' }); setAttempt(a => a + 1) }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const next = await toLoadState(() => apiListOrders())
      if (!cancelled) setState(next)
    })()
    return () => { cancelled = true }
  }, [attempt])

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])

  // Coming back to the tab is when new orders are most likely to have arrived.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') setAttempt(a => a + 1) }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  const counts = useMemo(() => {
    const c: Record<QueueTab, number> = { new: 0, active: 0, delivered: 0, closed: 0 }
    if (state.status === 'ok') for (const o of state.data) c[queueTabFor(o.status)]++
    return c
  }, [state])

  const shown = state.status === 'ok' ? state.data.filter(o => (revisions ? o.revisionPending : queueTabFor(o.status) === tab)) : []

  return (
    <div className="p-6 lg:p-8 max-w-4xl">
      <div className="mb-8 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-white text-2xl font-bold">Document orders</h1>
          <p className="text-slate-400 text-sm mt-1">Orders clients have placed with you. Accept within the time limit, deliver the document, and the client reviews it.</p>
        </div>
        <Link href="/lawyer-dashboard/document-services" className="px-4 py-2 rounded-xl border border-white/15 text-slate-200 text-sm font-semibold hover:bg-white/5">Document services</Link>
      </div>

      <div className="flex gap-1 p-1 bg-white/5 rounded-xl border border-white/8 mb-6 w-full sm:w-fit overflow-x-auto" role="tablist">
        {TABS.map(t => (
          <button
            key={t.key} role="tab" aria-selected={!section && tab === t.key} onClick={() => { setTab(t.key); if (section) router.replace('/lawyer-dashboard/documents') }}
            className={`px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap flex-none transition-all ${!section && tab === t.key ? 'bg-[#C9A227] text-[#0A0D14] font-bold' : 'text-slate-400 hover:text-white'}`}
          >
            {t.label}{state.status === 'ok' && counts[t.key] > 0 ? ` (${counts[t.key]})` : ''}
          </button>
        ))}
        <button
          role="tab" aria-selected={offers} onClick={() => router.replace('/lawyer-dashboard/documents?tab=offers')}
          className={`px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap flex-none transition-all ${offers ? 'bg-[#C9A227] text-[#0A0D14] font-bold' : 'text-slate-400 hover:text-white'}`}
        >Available work</button>
      </div>

      {revisions && <p className="text-slate-300 text-sm mb-4">Orders with a revision waiting for you.</p>}
      {offers ? <OpenOffers /> : <>
      {state.status === 'loading' && (
        <div className="space-y-3" aria-busy="true">{[1, 2, 3].map(i => <div key={i} className="h-20 bg-[#0E1220] border border-white/8 rounded-xl animate-pulse" />)}</div>
      )}

      {state.status === 'error' && (
        <div role="alert" className="p-6 rounded-2xl bg-red-500/10 border border-red-500/25 text-center">
          <p className="text-red-200 font-semibold mb-1">We could not load your orders.</p>
          <p className="text-red-300/80 text-sm mb-1">{state.message}</p>
          <p className="text-red-300/80 text-sm mb-4">This is not an empty queue — it is a problem loading it. Orders waiting for you still have their time limit running, so please try again.</p>
          <button onClick={load} className="px-5 py-2.5 rounded-xl bg-[#C9A227] text-[#0A0D14] text-sm font-bold">Try again</button>
        </div>
      )}

      {state.status === 'ok' && shown.length === 0 && (
        <div className="text-center py-16 bg-[#0E1220] border border-white/8 rounded-2xl">
          <p className="text-slate-500 text-sm">{revisions ? 'No revisions are waiting for you.' : TABS.find(t => t.key === tab)?.empty}</p>
          {state.data.length === 0 && (
            <p className="text-slate-600 text-xs mt-2 max-w-sm mx-auto">
              Clients can only order from you once you switch a service on under <Link href="/lawyer-dashboard/document-services" className="text-[#C9A227] underline">Document services</Link>.
            </p>
          )}
        </div>
      )}

      {state.status === 'ok' && shown.length > 0 && (
        <ul className="space-y-3">
          {shown.map(o => {
            const cd = o.status === 'new' ? acceptCountdown(o.acceptDeadline, now) : null
            return (
              <li key={o.id}>
                <Link href={`/lawyer-dashboard/documents/${o.id}`} className="block bg-[#0E1220] border border-white/8 rounded-xl p-4 hover:border-white/20 transition-colors">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-white font-medium text-sm">{serviceTitle(o.serviceSlug)}</p>
                      <p className="text-slate-500 text-xs mt-1">Order {o.orderNumber} · {formatDay(o.createdAt)}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[#C9A227] font-semibold text-sm">{o.pricePaise != null ? formatPaise(o.pricePaise) : '—'}</p>
                      <StatusBadge dark status={o.status} label={o.status === 'new' ? 'Needs your response' : workLabel(o.workStatus) ?? undefined} />
                    </div>
                  </div>
                  {o.revisionPending && <p className="text-xs mt-2 text-orange-300">The client asked for a change. Open it to see their note.</p>}
                  {cd && cd.label && (
                    <p className={`text-xs mt-2 ${cd.expired ? 'text-red-300' : 'text-amber-300'}`}>
                      {cd.expired ? 'Time to accept has ended.' : `Accept within: ${cd.label}`}
                    </p>
                  )}
                </Link>
              </li>
            )
          })}
        </ul>
      )}
      </>}
    </div>
  )
}
