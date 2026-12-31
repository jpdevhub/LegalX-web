'use client'

import { use, useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { DeliverForm } from '@/components/lawyer-portal/DeliverForm'
import { DeliveredFiles } from '@/components/order-room/DeliveredFiles'
import { FilingDetails } from '@/components/order-room/FilingDetails'
import { RoomSections } from '@/components/order-room/RoomSections'
import { useRoom } from '@/components/order-room/useRoom'
import {
  apiAcceptOrder, apiDeclineOrder, apiGetConfig, apiGetDeliverables, apiGetOrder, apiStartOrder,
  type Deliverable, type OrderDetail, type OrderTimelineEntry,
} from '@/lib/orders'
import {
  acceptCountdown, buildTimeline, createSubmitGate, DEFAULT_DELIVERABLE_MAX_MB, formatPaise, isUuid,
  lawyerActions, latestRevisionRequest, toLoadState, workLabel, type LoadState,
} from '@/lib/orderLogic'
import { StatusBadge, formatWhen, serviceTitle } from '@/components/sections/orders/OrderBits'

interface Loaded { order: OrderDetail; timeline: OrderTimelineEntry[] }

const EARNING_STATE: Record<NonNullable<OrderDetail['earning']>['state'], string> = {
  after_acceptance: 'Added to your payout once the client accepts the document.',
  on_hold: 'On hold while our team reviews this order.',
  payable: 'In your next payout.',
  paid: 'Already in a payout.',
}

export default function LawyerOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)

  const [state, setState] = useState<LoadState<Loaded>>({ status: 'loading' })
  const [files, setFiles] = useState<LoadState<Deliverable[]> | null>(null)
  const [maxMb, setMaxMb] = useState(DEFAULT_DELIVERABLE_MAX_MB)
  const [now, setNow] = useState(() => Date.now())

  const router = useRouter()
  const [acting, setActing] = useState<null | 'accept' | 'decline' | 'start'>(null)
  // null = the decline form is closed.
  const [declineReason, setDeclineReason] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const gate = useRef(createSubmitGate())
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  // One read of the order and (when files can exist) its deliverables. Pure: it
  // returns what it found and sets nothing, so the effect and the handlers can
  // both use it.
  const fetchSnapshot = useCallback(async (): Promise<{ detail: LoadState<Loaded>; files: LoadState<Deliverable[]> | null }> => {
    const detail = await toLoadState(() => apiGetOrder(id))
    let files: LoadState<Deliverable[]> | null = null
    if (detail.status === 'ok') {
      const st = detail.data.order.status
      if (st === 'delivered' || st === 'completed' || st === 'in_progress' || st === 'awaiting_client') {
        files = await toLoadState(() => apiGetDeliverables(id))
      }
    }
    return { detail, files }
  }, [id])

  // For handlers: "Try again" (shows the skeleton) and the re-read after every action.
  const load = useCallback(async (silent = false) => {
    if (!silent) setState({ status: 'loading' })
    const snap = await fetchSnapshot()
    if (mounted.current) { setState(snap.detail); setFiles(snap.files) }
  }, [fetchSnapshot])

  useEffect(() => {
    if (!isUuid(id)) return
    let cancelled = false
    ;(async () => {
      const snap = await fetchSnapshot()
      if (!cancelled) { setState(snap.detail); setFiles(snap.files) }
    })()
    return () => { cancelled = true }
  }, [id, fetchSnapshot])

  const { room, refresh } = useRoom(id, state.status === 'ok')

  // The room poll notices changes first (revision asked, cancelled, reviewed).
  const shown = state.status === 'ok' ? state.data.order : null
  const stale = room && shown && (room.orderStatus !== shown.status || room.underReview !== Boolean(shown.underReview))
    ? `${room.orderStatus}|${room.underReview}` : null
  useEffect(() => {
    if (!stale) return
    const t = setTimeout(() => { void load(true) }, 0)
    return () => clearTimeout(t)
  }, [stale, load])

  useEffect(() => {
    let cancelled = false
    apiGetConfig().then(c => { if (!cancelled && c.deliverable_max_mb > 0) setMaxMb(c.deliverable_max_mb) }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])

  async function run(kind: NonNullable<typeof acting>, fn: () => Promise<void>) {
    if (!gate.current.tryEnter()) return
    setActing(kind)
    setError(null)
    setNotice(null)
    try {
      await fn()
    } catch (err) {
      setError((err as Error)?.message || 'That did not work. Please try again.')
    } finally {
      // Always re-read: the order may have moved on (the client cancelled, or a
      // second tap landed first), and the screen must show the truth.
      await load(true)
      refresh()
      gate.current.leave()
      if (mounted.current) setActing(null)
    }
  }

  /** Declining gives the order up, so this page would refuse us: leave it. */
  async function decline(reason: string) {
    if (!gate.current.tryEnter()) return
    setActing('decline')
    setError(null)
    try {
      await apiDeclineOrder(id, reason)
      router.push('/lawyer-dashboard/documents')
    } catch (err) {
      setError((err as Error)?.message || 'That did not work. Please try again.')
      await load(true)
    }
    gate.current.leave()
    if (mounted.current) setActing(null)
  }

  if (!isUuid(id)) {
    return <Frame><p className="text-slate-400 text-sm">That order link is not valid.</p></Frame>
  }

  if (state.status === 'loading') {
    return <Frame><div className="space-y-3" aria-busy="true">{[1, 2].map(i => <div key={i} className="h-28 bg-[#0E1220] border border-white/8 rounded-xl animate-pulse" />)}</div></Frame>
  }

  if (state.status === 'error') {
    const notFound = state.httpStatus === 404 || state.httpStatus === 403
    return (
      <Frame>
        <div role="alert" className="p-6 rounded-2xl bg-red-500/10 border border-red-500/25 text-center">
          <p className="text-red-200 font-semibold mb-1">{notFound ? 'This order is not in your queue.' : 'We could not load this order.'}</p>
          <p className="text-red-300/80 text-sm mb-4">{notFound ? 'It may have been assigned to a different lawyer.' : state.message}</p>
          {!notFound && <button onClick={() => void load()} className="px-5 py-2.5 rounded-xl bg-[#C9A227] text-[#0A0D14] text-sm font-bold">Try again</button>}
        </div>
      </Frame>
    )
  }

  const { order, timeline } = state.data
  const steps = buildTimeline(timeline)
  const revision = latestRevisionRequest(timeline)
  const actions = lawyerActions(order.status)
  const cd = order.status === 'new' ? acceptCountdown(order.acceptDeadline, now) : null
  const busy = acting !== null
  const mayDeliver = room ? room.actions.deliver === true : actions.includes('deliver')

  return (
    <Frame>
      {notice && <div role="status" className="mb-5 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-sm text-emerald-200">{notice}</div>}
      {error && <div role="alert" className="mb-5 p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-sm text-red-300">{error}</div>}

      <div className="bg-[#0E1220] border border-white/8 rounded-2xl p-5 sm:p-6 mb-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-white text-xl font-bold">{serviceTitle(order.serviceSlug)}</h1>
            <p className="text-slate-500 text-xs mt-1">Order {order.orderNumber} · placed {formatWhen(order.createdAt)}</p>
          </div>
          <StatusBadge dark status={order.status} label={workLabel(order.workStatus) ?? undefined} />
        </div>
        <dl className="grid grid-cols-2 gap-4 mt-4 text-sm">
          <div><dt className="text-xs text-slate-500 uppercase tracking-wide">Client</dt><dd className="text-white">{order.counterpartyName ?? '—'}</dd></div>
          <div><dt className="text-xs text-slate-500 uppercase tracking-wide">Order price</dt><dd className="text-[#C9A227] font-semibold">{order.pricePaise != null ? formatPaise(order.pricePaise) : '—'}</dd></div>
        </dl>
        {order.earning && (
          <div className="mt-4 pt-4 border-t border-white/8 text-sm">
            <p className="text-xs text-slate-500 uppercase tracking-wide mb-2">You earn, before TDS</p>
            <ul className="space-y-1">
              {order.earning.lines.map((l, i) => (
                <li key={i} className="flex justify-between gap-3 text-slate-300"><span>{l.title}</span><span>{l.netPaise < 0 ? '−' : ''}{formatPaise(Math.abs(l.netPaise))}</span></li>
              ))}
              <li className="flex justify-between gap-3 text-white font-semibold"><span>Total</span><span>{formatPaise(order.earning.netPaise)}</span></li>
            </ul>
            <p className="text-slate-500 text-xs mt-2">{EARNING_STATE[order.earning.state]}</p>
          </div>
        )}
      </div>

      {/* The client's revision request — their note is the only channel they have. */}
      {!room && revision && !revision.addressed && (order.status === 'in_progress' || order.status === 'awaiting_client') && (
        <div className="mb-5 p-5 rounded-2xl bg-orange-500/10 border border-orange-500/30" role="note">
          <p className="text-orange-200 font-semibold text-sm mb-1">The client asked for a revision (#{revision.number} of {order.maxRevisions})</p>
          {revision.note
            ? <p className="text-orange-100 text-sm whitespace-pre-wrap">{revision.note}</p>
            : <p className="text-orange-200/70 text-sm">They did not leave a note. Re-check the details they gave when ordering.</p>}
          <p className="text-orange-200/60 text-xs mt-2">{formatWhen(revision.at)}</p>
        </div>
      )}

      <div className="bg-[#0E1220] border border-white/8 rounded-2xl p-5 sm:p-6 mb-5">
        <h2 className="text-white font-semibold text-sm mb-2">What the client asked for</h2>
        {order.customerNotes
          ? <p className="text-slate-300 text-sm whitespace-pre-wrap">{order.customerNotes}</p>
          : <p className="text-slate-500 text-sm">The client did not add any notes.</p>}
        <p className="text-slate-600 text-xs mt-3">You can ask the client anything else in the chat below.</p>
      </div>

      {/* Accept */}
      {order.status === 'new' && (
        <div className="bg-[#0E1220] border border-white/8 rounded-2xl p-5 sm:p-6 mb-5">
          <h2 className="text-white font-semibold text-sm mb-1">Accept this order?</h2>
          <p className="text-slate-400 text-sm mb-4">
            {cd?.label
              ? (cd.expired ? 'The time to accept has ended. The order is passing to other lawyers.' : `Accept within ${cd.label.replace(' left', '')}. If you do not, it opens to other verified lawyers.`)
              : 'If you do not accept in time, it opens to other verified lawyers.'}
          </p>
          {actions.includes('accept') && (
            <button
              onClick={() => void run('accept', async () => { await apiAcceptOrder(order.id); setNotice('Order accepted. Start work when you are ready.') })}
              disabled={busy}
              className="px-5 py-2.5 rounded-xl bg-[#C9A227] hover:bg-[#D4B840] text-[#0A0D14] text-sm font-bold disabled:opacity-50"
            >{acting === 'accept' ? 'Accepting…' : 'Accept order'}</button>
          )}
          {declineReason === null ? (
            <button onClick={() => setDeclineReason('')} disabled={busy} className="ml-3 px-4 py-2.5 rounded-xl border border-red-500/40 text-red-300 text-sm font-semibold disabled:opacity-50">Decline</button>
          ) : (
            <div className="mt-4">
              <label htmlFor="decline" className="block text-slate-300 text-sm mb-1">Why can you not take it? The client is shown this.</label>
              <textarea id="decline" value={declineReason} onChange={e => setDeclineReason(e.target.value)} maxLength={500} rows={3} disabled={busy}
                className="w-full px-3 py-2 rounded-lg bg-white/5 border border-white/15 text-white text-sm focus:outline-none focus:border-[#C9A227]/60" />
              <div className="flex gap-2 mt-2">
                <button onClick={() => void decline(declineReason)} disabled={busy || declineReason.trim().length < 3} className="px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-bold disabled:opacity-50">{acting === 'decline' ? 'Declining…' : 'Decline this order'}</button>
                <button onClick={() => setDeclineReason(null)} disabled={busy} className="px-4 py-2 rounded-xl border border-white/15 text-slate-200 text-sm">Keep it</button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Start */}
      {order.status === 'accepted' && actions.includes('start') && (
        <div className="bg-[#0E1220] border border-white/8 rounded-2xl p-5 sm:p-6 mb-5">
          <h2 className="text-white font-semibold text-sm mb-1">Ready to begin?</h2>
          <p className="text-slate-400 text-sm mb-4">Marking the order as started lets the client see that work is under way.</p>
          <button
            onClick={() => void run('start', async () => { await apiStartOrder(order.id); setNotice('Marked as in progress.') })}
            disabled={busy}
            className="px-5 py-2.5 rounded-xl bg-[#C9A227] hover:bg-[#D4B840] text-[#0A0D14] text-sm font-bold disabled:opacity-50"
          >{acting === 'start' ? 'Starting…' : 'Start work'}</button>
        </div>
      )}

      {mayDeliver && (
        <DeliverForm orderId={order.id} maxMb={maxMb} onDelivered={version => { setNotice(`Version ${version} delivered. The client has been told.`); void load(true); refresh() }} />
      )}

      {order.status === 'delivered' && (
        <div className="mb-5 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-sm text-emerald-200">Delivered. Waiting for the client to review it.{order.autoAcceptAt ? ` If they do not answer by ${formatWhen(order.autoAcceptAt)}, it counts as accepted.` : ''} If they ask for a revision you will see their note here.</div>
      )}

      {files && <div className="dark"><DeliveredFiles orderId={order.id} files={files} title="Delivered files" onRetry={() => void load(true)} /></div>}

      {/* The shared room is styled for both themes; this portal is always dark. */}
      {room && (
        <div className="dark">
          <RoomSections orderId={order.id} room={room} onChanged={refresh} />
          {room.actions.editFilingDetails && <FilingDetails orderId={order.id} />}
        </div>
      )}

      <div className="bg-[#0E1220] border border-white/8 rounded-2xl p-5 sm:p-6">
        <h2 className="text-white font-semibold text-sm mb-4">Timeline</h2>
        <ol className="space-y-4">
          {steps.map(s => (
            <li key={s.key} className="flex gap-3">
              <span aria-hidden="true" className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${s.delayed ? 'bg-amber-400' : 'bg-[#C9A227]'}`} />
              <div>
                <p className="text-white text-sm font-medium">{s.title}</p>
                {s.note && <p className="text-slate-400 text-sm whitespace-pre-wrap">{s.note}</p>}
                <p className="text-slate-600 text-xs">{formatWhen(s.at)}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </Frame>
  )
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="p-6 lg:p-8 max-w-3xl">
      <Link href="/lawyer-dashboard/documents" className="text-slate-500 hover:text-slate-300 text-sm">← Document orders</Link>
      <div className="mt-4">{children}</div>
    </div>
  )
}
