'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle } from 'lucide-react'
import { apiGetAdminDocuments, type AdminServiceOrder } from '@/lib/api'
import { DOC_STATUS_TABS, docStatusLabel } from '@/lib/adminOrders'
import { StatusBadge } from '@/components/sections/orders/OrderBits'
import {
  EmptyState, ErrorState, SkeletonRows, Pagination,
  formatCurrency, formatDateTime, formatAge, hoursSince,
} from '@/components/admin/AdminUI'

const PAGE_SIZE = 20

// Delivery target for a document order. Green while there's comfortable room,
// amber inside the last 6 hours, red once past.
const SLA_HOURS = 48

/** Null once there is nothing left to deliver against the clock. */
function slaState(createdAt: string, status: string) {
  if (status === 'cancelled' || status === 'refunded') return null
  if (status === 'delivered' || status === 'completed') {
    return { label: 'Delivered', cls: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-400' }
  }
  const elapsed = hoursSince(createdAt)
  const remaining = SLA_HOURS - elapsed
  if (remaining <= 0) {
    return { breached: true, label: `Breached by ${Math.floor(-remaining)}h`, cls: 'bg-rose-500/10 border-rose-500/25 text-rose-400' }
  }
  if (remaining < 6) {
    return { label: `${Math.floor(remaining)}h left`, cls: 'bg-amber-500/10 border-amber-500/25 text-amber-400' }
  }
  return { label: `${Math.floor(remaining)}h left`, cls: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-400' }
}

export default function AdminDocumentsPage() {
  const [orders, setOrders] = useState<AdminServiceOrder[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [filter, setFilter] = useState<string>('new')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Only the newest request may fill the list, or a slow tab overwrites the next one.
  const latest = useRef(0)

  const load = async () => {
    const request = ++latest.current
    setLoading(true)
    setError(null)
    try {
      const res = await apiGetAdminDocuments({ doc_status: filter, page, pageSize: PAGE_SIZE })
      if (request !== latest.current) return
      setOrders(res.items)
      setTotal(res.total)
    } catch (err) {
      if (request !== latest.current) return
      setError((err as Error)?.message || 'Could not load document orders.')
    } finally {
      if (request === latest.current) setLoading(false)
    }
  }

  useEffect(() => { load() }, [filter, page]) // eslint-disable-line react-hooks/exhaustive-deps

  // A backend without P2 ignores doc_status and sends rows that do not carry it.
  // Its list is then not the stage the tab names, which has to be said.
  const unfiltered = orders.some(o => o.doc_status === undefined)

  const breached = orders.filter(o => slaState(o.created_at, o.doc_status ?? o.status)?.breached).length

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold text-white mb-1.5">Documents</h1>
        <p className="text-sm text-slate-400">
          Drafting and verification orders, with a {SLA_HOURS}-hour delivery target.
        </p>
      </div>

      {breached > 0 && (
        <div className="flex items-center gap-3 p-4 rounded-xl bg-rose-500/10 border border-rose-500/25">
          <AlertTriangle size={18} className="text-rose-400 shrink-0" />
          <p className="text-sm text-rose-300">
            <span className="font-semibold">{breached}</span> order{breached === 1 ? '' : 's'} on this page
            {breached === 1 ? ' has' : ' have'} passed the {SLA_HOURS}-hour SLA.
          </p>
        </div>
      )}

      <div className="flex gap-1 p-1 rounded-xl bg-white/[0.03] border border-white/8 w-full overflow-x-auto">
        {DOC_STATUS_TABS.map(f => (
          <button
            key={f.id}
            onClick={() => { setFilter(f.id); setPage(1) }}
            className={`px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors ${
              filter === f.id ? 'bg-[#C9A227] text-[#0A0D14]' : 'text-slate-400 hover:text-white'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {unfiltered && !loading && !error && (
        <p role="status" className="p-3.5 rounded-xl bg-amber-500/8 border border-amber-500/25 text-xs text-amber-200/90 leading-relaxed">
          The server does not sort orders by stage yet, so this list is the same on every tab.
          Open an order to see its real stage.
        </p>
      )}

      {error ? (
        <ErrorState message={error} onRetry={load} />
      ) : loading ? (
        <SkeletonRows rows={6} />
      ) : orders.length === 0 ? (
        <EmptyState title="No orders here" hint="Document orders will appear as clients submit them." />
      ) : (
        <div className="space-y-3">
          {orders.map(o => {
            const sla = slaState(o.created_at, o.doc_status ?? o.status)
            return (
              <Link
                key={o.id}
                href={`/admin/documents/${o.id}`}
                className="block rounded-xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/8 p-4 transition-colors"
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0">
                    <p className="text-base font-semibold text-white">
                      {o.service_title}
                      {o.order_number && (
                        <span className="ml-2 text-xs font-mono text-slate-500">#{o.order_number}</span>
                      )}
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                      Client <span className="text-slate-200">{o.client_name}</span>
                      <span className="mx-2 text-slate-700">·</span>
                      Lawyer <span className="text-slate-200">{o.lawyer_name ?? 'Unassigned'}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {o.doc_status && <StatusBadge status={o.doc_status} dark label={docStatusLabel(o.doc_status)} />}
                    {sla && (
                      <span className={`px-2.5 py-1 rounded-full border text-[11px] font-bold ${sla.cls}`}>
                        {sla.label}
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-slate-400">
                  <span>Created <span className="text-slate-200">{formatDateTime(o.created_at)}</span></span>
                  <span>Age <span className="text-slate-200">{formatAge(o.created_at)}</span></span>
                  <span>Value <span className="text-slate-200">{formatCurrency(o.price)}</span></span>
                  {o.completed_at && (
                    <span>Delivered <span className="text-emerald-400">{formatDateTime(o.completed_at)}</span></span>
                  )}
                </div>

                {o.customer_notes && (
                  <p className="mt-3 text-xs text-slate-400 p-2.5 rounded-lg bg-white/[0.03] border border-white/8">
                    <span className="font-semibold text-slate-300">Client notes: </span>
                    {o.customer_notes}
                  </p>
                )}
              </Link>
            )
          })}
        </div>
      )}

      {!loading && !error && (
        <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
      )}
    </div>
  )
}
