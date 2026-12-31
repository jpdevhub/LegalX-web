'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { ApiError } from '@/lib/api'
import {
  apiAdminCancelOrder, apiAdminReassignOrder, apiAdminRefundOrder, apiAdminReleaseEarning,
  apiGetOrder, apiGetServiceLawyers,
  type AdminRefund, type OrderDetail, type OrderTimelineEntry, type ServiceLawyer,
} from '@/lib/orders'
import { formatPaise, isUuid, refundChoices, toLoadState, type LoadState, type RefundMethod } from '@/lib/orderLogic'
import { canAdminCancel, canAdminReassign, canReleaseEarning, docStatusLabel, parsePartialRefund } from '@/lib/adminOrders'
import { StatusBadge, serviceTitle } from '@/components/sections/orders/OrderBits'
import { Modal, ErrorState, SkeletonRows, Toast, formatDateTime } from '@/components/admin/AdminUI'

interface Loaded { order: OrderDetail; timeline: OrderTimelineEntry[] }
type Action = 'cancel' | 'refund' | 'reassign' | 'release'

const METHOD_LABEL: Record<string, string> = { coins: 'Wallet (instant)', razorpay: 'Bank (5–7 days)' }

const field = 'w-full h-11 px-3 rounded-lg bg-[#1A1D24] border border-white/15 text-white text-sm focus:outline-none focus:border-[#C9A227]/60'
const label = 'block text-xs font-semibold text-slate-300 mb-1.5 uppercase tracking-wide'

function refundLine(r: Extract<AdminRefund, { ok: true }>): string {
  return `${formatPaise(r.amountPaise)} refunded to ${r.method === 'coins' ? 'the client’s wallet' : 'the client’s bank'}.`
}

export default function AdminOrderPage() {
  const { id } = useParams<{ id: string }>()

  const [state, setState] = useState<LoadState<Loaded>>({ status: 'loading' })
  const [action, setAction] = useState<Action | null>(null)
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null)

  const load = useCallback(async () => {
    setState(isUuid(id)
      ? await toLoadState(() => apiGetOrder(id))
      : { status: 'error', message: 'Order not found', httpStatus: 404 })
  }, [id])

  useEffect(() => { (async () => { await load() })() }, [load])

  const finish = async (msg: string, tone: 'success' | 'error' = 'success') => {
    setAction(null)
    setToast({ msg, tone })
    await load()
  }

  const back = (
    <Link href="/admin/documents" className="inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-white transition-colors">
      <ArrowLeft size={15} /> All documents
    </Link>
  )

  if (state.status === 'loading') return <div className="space-y-6">{back}<SkeletonRows rows={5} /></div>
  if (state.status === 'error') {
    return (
      <div className="space-y-6">
        {back}
        <ErrorState message={state.message} onRetry={() => { setState({ status: 'loading' }); void load() }} />
      </div>
    )
  }

  const { order, timeline } = state.data
  const actions: { id: Action; label: string; enabled: boolean; why: string; danger?: boolean }[] = [
    { id: 'reassign', label: 'Reassign', enabled: canAdminReassign(order.status), why: 'This order is closed' },
    { id: 'release', label: 'Release earning', enabled: canReleaseEarning(order.status), why: 'This order was refunded or cancelled' },
    { id: 'refund', label: 'Refund', enabled: true, why: '' },
    { id: 'cancel', label: 'Cancel order', enabled: canAdminCancel(order.status), why: 'This order is already closed', danger: true },
  ]
  const facts: [string, string][] = [
    ['Lawyer', order.lawyerId ? order.counterpartyName ?? 'Unknown' : 'Unassigned'],
    ['Price', order.pricePaise !== null ? formatPaise(order.pricePaise) : '—'],
    ['Paid with', order.payMethod === 'coins' ? 'LX coins' : 'Razorpay'],
    ['Refunded', order.refund.amountPaise
      ? `${formatPaise(order.refund.amountPaise)} · ${METHOD_LABEL[order.refund.method ?? ''] ?? 'method not recorded'}`
      : 'Nothing yet'],
    ['Revisions', `${order.revisionCount} of ${order.maxRevisions}`],
    ['Created', formatDateTime(order.createdAt)],
    ['Delivered', formatDateTime(order.deliveredAt)],
    ['Completed', formatDateTime(order.completedAt)],
  ]

  return (
    <div className="space-y-6">
      {back}

      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold text-white mb-2">{serviceTitle(order.serviceSlug)}</h1>
          <div className="flex items-center gap-3">
            <StatusBadge status={order.status} dark label={docStatusLabel(order.status)} />
            <span className="text-xs font-mono text-slate-500">#{order.orderNumber}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {actions.map(a => (
            // The tooltip sits on the wrapper because a disabled button shows none.
            <span key={a.id} title={a.enabled ? undefined : a.why}>
              <button
                onClick={() => setAction(a.id)}
                disabled={!a.enabled}
                className={`h-10 px-4 rounded-lg border text-sm font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                  a.danger
                    ? 'border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300'
                    : 'border-white/15 bg-white/5 hover:bg-white/10 text-slate-200'
                }`}
              >
                {a.label}
              </button>
            </span>
          ))}
        </div>
      </div>

      <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px rounded-xl overflow-hidden bg-white/8 border border-white/8">
        {facts.map(([k, v]) => (
          <div key={k} className="bg-[#0F1218] px-4 py-3.5">
            <dt className="text-xs text-slate-500">{k}</dt>
            <dd className="mt-1 text-sm font-semibold text-white break-words">{v}</dd>
          </div>
        ))}
      </dl>

      {order.customerNotes && (
        <section>
          <h2 className="text-sm font-semibold text-white mb-2">Client notes</h2>
          <p className="p-4 rounded-xl bg-white/[0.03] border border-white/8 text-sm text-slate-300 whitespace-pre-wrap">{order.customerNotes}</p>
        </section>
      )}

      <section>
        <h2 className="text-sm font-semibold text-white mb-2">History</h2>
        {timeline.length === 0 ? (
          <p className="text-sm text-slate-500">Nothing recorded yet.</p>
        ) : (
          <ol className="rounded-xl bg-white/[0.03] border border-white/8 divide-y divide-white/5">
            {timeline.map((t, i) => (
              <li key={i} className="px-4 py-3 flex items-baseline justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-200">{docStatusLabel(t.status)}</p>
                  {t.note && <p className="mt-0.5 text-xs text-slate-400 break-words">{t.note}</p>}
                </div>
                <time className="text-xs text-slate-500 whitespace-nowrap">{formatDateTime(t.createdAt)}</time>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Mounted per action, so each one opens with an empty form. */}
      {action === 'cancel' && <CancelModal order={order} onClose={() => setAction(null)} onRefresh={load} onDone={finish} />}
      {action === 'release' && (
        <ActionModal
          title="Release the earning"
          confirmLabel="Release earning"
          onClose={() => setAction(null)}
          onRefresh={load}
          run={async () => {
            await apiAdminReleaseEarning(order.id)
            await finish('No hold is left on this earning.')
          }}
        >
          <p className="text-sm text-slate-400 leading-relaxed">
            This clears any hold placed when a problem was reported, so the lawyer&apos;s earning can go into a payout.
          </p>
        </ActionModal>
      )}
      {action === 'refund' && <RefundModal order={order} onClose={() => setAction(null)} onRefresh={load} onDone={finish} />}
      {action === 'reassign' && <ReassignModal order={order} onClose={() => setAction(null)} onRefresh={load} onDone={finish} />}

      <Toast message={toast?.msg ?? null} tone={toast?.tone} onDone={() => setToast(null)} />
    </div>
  )
}

// ── Actions ───────────────────────────────────────────────────────────────────

/**
 * The confirm dialog all four actions share.
 *
 * When no clear answer comes back the action may have gone through, and pressing
 * again could refund twice. So the order is read again and the admin is told to
 * look at it before repeating anything.
 */
function ActionModal({ title, confirmLabel, destructive = false, disabled = false, onClose, onRefresh, run, children }: {
  title: string
  confirmLabel: string
  destructive?: boolean
  disabled?: boolean
  onClose: () => void
  onRefresh: () => Promise<void>
  run: () => Promise<void>
  children: React.ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unclear, setUnclear] = useState(false)

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      await run()
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) {
        setError(err.message)
      } else {
        setUnclear(true)
        setError('We did not get a clear answer, so this may already have gone through. Close this and check the order’s status and refunded amount before trying again.')
        await onRefresh()
      }
      setBusy(false)
    }
  }

  return (
    <Modal open title={title} onClose={busy ? () => {} : onClose}>
      {children}
      {error && <p role="alert" className="mt-4 text-xs text-rose-400 leading-relaxed">{error}</p>}
      <div className="mt-5 flex gap-3">
        <button
          onClick={onClose}
          disabled={busy}
          className="flex-1 h-11 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 font-semibold text-sm transition-colors disabled:opacity-50"
        >
          Close
        </button>
        {!unclear && (
          <button
            onClick={submit}
            disabled={busy || disabled}
            className={`flex-1 h-11 rounded-lg font-bold text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
              destructive ? 'bg-rose-500 hover:bg-rose-400 text-white' : 'bg-[#C9A227] hover:bg-[#D4AF37] text-[#0A0D14]'
            }`}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        )}
      </div>
    </Modal>
  )
}

interface FormProps {
  order: OrderDetail
  onClose: () => void
  onRefresh: () => Promise<void>
  onDone: (msg: string, tone?: 'success' | 'error') => Promise<void>
}

/** Where the money may go. An earlier refund has already chosen; wallet money only ever goes back to the wallet. */
function refundMethods(order: OrderDetail): RefundMethod[] {
  const pinned = order.refund.method as RefundMethod | null
  return pinned ? [pinned] : refundChoices({ payMethod: order.payMethod as 'coins' | 'razorpay' })
}

function MethodSelect({ choices, value, onChange }: { choices: RefundMethod[]; value: RefundMethod; onChange: (m: RefundMethod) => void }) {
  return (
    <div>
      <label htmlFor="refund-method" className={label}>Refund to</label>
      <select id="refund-method" value={value} onChange={e => onChange(e.target.value as RefundMethod)} disabled={choices.length === 1} className={`${field} disabled:opacity-60`}>
        {choices.map(c => <option key={c} value={c}>{METHOD_LABEL[c]}</option>)}
      </select>
    </div>
  )
}

function CancelModal({ order, onClose, onRefresh, onDone }: FormProps) {
  const choices = refundMethods(order)
  const [method, setMethod] = useState<RefundMethod>(choices[0])
  return (
    <ActionModal
      title="Cancel this order"
      confirmLabel="Cancel and refund"
      destructive
      onClose={onClose}
      onRefresh={onRefresh}
      run={async () => {
        const { refund } = await apiAdminCancelOrder(order.id, method)
        // The cancellation stands even when the money could not be returned.
        await (refund.ok
          ? onDone(`Order cancelled. ${refundLine(refund)}`)
          : onDone(`Order cancelled, but the refund failed: ${refund.error}. Use Refund to try again.`, 'error'))
      }}
    >
      <p className="text-sm text-slate-400 leading-relaxed mb-4">
        The order closes for the client and the lawyer, and the client gets back what they paid less the platform fee. This cannot be undone.
      </p>
      <MethodSelect choices={choices} value={method} onChange={setMethod} />
    </ActionModal>
  )
}

function RefundModal({ order, onClose, onRefresh, onDone }: FormProps) {
  const choices = refundMethods(order)
  const [method, setMethod] = useState<RefundMethod>(choices[0])
  const [partial, setPartial] = useState(false)
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')

  const parsed = partial
    ? parsePartialRefund(amount, { pricePaise: order.pricePaise, refundedPaise: order.refund.amountPaise })
    : null
  const amountError = parsed && 'error' in parsed ? parsed.error : null

  return (
    <ActionModal
      title="Refund this order"
      confirmLabel={parsed && 'amountPaise' in parsed ? `Refund ${formatPaise(parsed.amountPaise)}` : 'Refund'}
      destructive
      disabled={!!amountError || reason.trim().length < 5}
      onClose={onClose}
      onRefresh={onRefresh}
      run={async () => {
        const { refund } = await apiAdminRefundOrder(order.id, {
          method,
          reason: reason.trim(),
          ...(parsed && 'amountPaise' in parsed ? { amountPaise: parsed.amountPaise } : {}),
        })
        await onDone(refund.ok ? refundLine(refund) : 'Refund recorded.')
      }}
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-400">
          Price {order.pricePaise !== null ? formatPaise(order.pricePaise) : '—'}, refunded so far {formatPaise(order.refund.amountPaise ?? 0)}.
        </p>
        <div>
          <label htmlFor="refund-kind" className={label}>Amount</label>
          <select id="refund-kind" value={partial ? 'partial' : 'full'} onChange={e => setPartial(e.target.value === 'partial')} className={field}>
            <option value="full">Everything not yet refunded</option>
            <option value="partial">Part of it</option>
          </select>
        </div>
        {partial && (
          <div>
            <label htmlFor="refund-amount" className={label}>Rupees to refund</label>
            <input id="refund-amount" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="250" className={field} />
            {amount && amountError && <p className="mt-1.5 text-xs text-rose-400">{amountError}</p>}
          </div>
        )}
        <MethodSelect choices={choices} value={method} onChange={setMethod} />
        <div>
          <label htmlFor="refund-reason" className={label}>Reason (required)</label>
          <textarea
            id="refund-reason"
            value={reason}
            onChange={e => setReason(e.target.value)}
            rows={3}
            maxLength={500}
            placeholder="e.g. Document delivered with the wrong party names."
            className="w-full px-3.5 py-2.5 rounded-lg bg-[#1A1D24] border border-white/15 text-white text-sm placeholder:text-slate-500 focus:outline-none focus:border-[#C9A227]/60 resize-none"
          />
        </div>
      </div>
    </ActionModal>
  )
}

function ReassignModal({ order, onClose, onRefresh, onDone }: FormProps) {
  const [lawyers, setLawyers] = useState<LoadState<ServiceLawyer[]>>({ status: 'loading' })
  const [lawyerId, setLawyerId] = useState('')

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const next = await toLoadState(async () => {
        const res = await apiGetServiceLawyers(order.serviceSlug)
        return res.lawyers.filter(l => l.slug !== order.lawyerId)
      })
      if (!cancelled) setLawyers(next)
    })()
    return () => { cancelled = true }
  }, [order.serviceSlug, order.lawyerId])

  return (
    <ActionModal
      title="Reassign to another lawyer"
      confirmLabel="Reassign"
      disabled={!lawyerId}
      onClose={onClose}
      onRefresh={onRefresh}
      run={async () => {
        await apiAdminReassignOrder(order.id, lawyerId)
        const name = lawyers.status === 'ok' ? lawyers.data.find(l => l.slug === lawyerId)?.name : null
        await onDone(`Order assigned to ${name || 'the new lawyer'}.`)
      }}
    >
      <p className="text-sm text-slate-400 mb-4">
        The new lawyer is notified. The price on the order stays the same.
      </p>
      {lawyers.status === 'loading' && <p className="text-sm text-slate-500">Loading lawyers…</p>}
      {lawyers.status === 'error' && <p role="alert" className="text-sm text-rose-400">{lawyers.message}</p>}
      {lawyers.status === 'ok' && lawyers.data.length === 0 && (
        <p className="text-sm text-slate-300">No other lawyer offers this service right now.</p>
      )}
      {lawyers.status === 'ok' && lawyers.data.length > 0 && (
        <>
          <label htmlFor="reassign-lawyer" className={label}>Lawyer</label>
          <select id="reassign-lawyer" value={lawyerId} onChange={e => setLawyerId(e.target.value)} className={field}>
            <option value="">Choose a lawyer</option>
            {lawyers.data.map(l => (
              <option key={l.slug} value={l.slug}>{l.name || 'Unnamed'} · usual price {formatPaise(l.pricePaise)}</option>
            ))}
          </select>
        </>
      )}
    </ActionModal>
  )
}
