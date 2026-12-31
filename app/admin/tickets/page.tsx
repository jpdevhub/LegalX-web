'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { apiGetAdminTickets, isEndpointMissing, type AdminTicket } from '@/lib/api'
import { TICKET_TABS, type TicketFilter } from '@/lib/adminTickets'
import {
  StatusBadge, EmptyState, ErrorState, SkeletonRows, Pagination, formatDateTime,
} from '@/components/admin/AdminUI'

const PAGE_SIZE = 20

export default function AdminTicketsPage() {
  const [tickets, setTickets] = useState<AdminTicket[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [filter, setFilter] = useState<TicketFilter>('open')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Only the newest request may write, so a slow answer for the previous tab
  // cannot land under the tab now selected.
  const latest = useRef(0)

  const load = useCallback(async () => {
    const request = ++latest.current
    setLoading(true)
    setError(null)
    try {
      const res = await apiGetAdminTickets({ status: filter, page, pageSize: PAGE_SIZE })
      if (request !== latest.current) return
      setTickets(res.items)
      setTotal(res.total)
    } catch (err) {
      if (request !== latest.current) return
      setError(isEndpointMissing(err)
        ? 'Support tickets are not available on the server yet.'
        : (err as Error)?.message || 'Could not load support tickets.')
    } finally {
      if (request === latest.current) setLoading(false)
    }
  }, [filter, page])

  useEffect(() => { (async () => { await load() })() }, [load])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold text-white mb-1.5">Support</h1>
        <p className="text-sm text-slate-400">Tickets clients have opened. Newest first.</p>
      </div>

      <div className="flex gap-1 p-1 rounded-xl bg-white/[0.03] border border-white/8 w-full sm:w-fit overflow-x-auto">
        {TICKET_TABS.map(t => (
          <button
            key={t.id}
            onClick={() => { setFilter(t.id); setPage(1) }}
            aria-pressed={filter === t.id}
            className={`px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors ${
              filter === t.id ? 'bg-[#C9A227] text-[#0A0D14]' : 'text-slate-400 hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error ? (
        <ErrorState message={error} onRetry={load} />
      ) : loading ? (
        <SkeletonRows rows={6} />
      ) : tickets.length === 0 ? (
        <EmptyState
          title={filter === 'open' ? 'No open tickets' : 'No tickets match this filter'}
          hint="Tickets clients open from their account will appear here."
        />
      ) : (
        <div className="space-y-3">
          {tickets.map(t => (
            <Link
              key={t.id}
              href={`/admin/tickets/${t.id}`}
              className="block rounded-xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/8 p-4 transition-colors"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-white line-clamp-2 break-words">{t.subject}</p>
                  <p className="text-xs text-slate-400 mt-1.5 break-words">
                    <span className="text-slate-200">{t.client?.name ?? 'Unknown client'}</span>
                    <span className="mx-2 text-slate-700">·</span>
                    <span className="capitalize">{t.category}</span>
                    <span className="mx-2 text-slate-700">·</span>
                    {formatDateTime(t.created_at)}
                  </p>
                </div>
                <StatusBadge status={t.status} />
              </div>
            </Link>
          ))}
        </div>
      )}

      {!loading && !error && (
        <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
      )}
    </div>
  )
}
