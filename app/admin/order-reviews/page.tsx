'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiDecideReview, apiGetOrderReviews, type OrderReview, type ReviewDecision } from '@/lib/adminReviews'
import { ApiError } from '@/lib/api'
import { formatPaise, toLoadState, type LoadState, type RefundMethod } from '@/lib/orderLogic'
import { serviceTitle } from '@/components/sections/orders/OrderBits'
import { ChatReveal } from '@/components/admin/ChatReveal'
import { EmptyState, ErrorState, Modal, SkeletonRows, formatDateTime } from '@/components/admin/AdminUI'

const DECISIONS: { id: ReviewDecision; label: string; detail: string }[] = [
  { id: 'approve', label: 'Approve the document', detail: 'The order completes.' },
  { id: 'free_revision', label: 'Order a free revision', detail: 'Back to the lawyer. It does not count against the client’s revisions.' },
  { id: 'refund', label: 'Refund the client', detail: 'Full refund of the order price and every paid add-on.' },
]

export default function AdminOrderReviewsPage() {
  const [state, setState] = useState<LoadState<OrderReview[]>>({ status: 'loading' })
  const [active, setActive] = useState<OrderReview | null>(null)
  const [decision, setDecision] = useState<ReviewDecision | null>(null)
  const [note, setNote] = useState('')
  const [method, setMethod] = useState<RefundMethod>('coins')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => { setState({ status: 'loading' }); setAttempt(a => a + 1) }, [])

  useEffect(() => {
    let cancelled = false
    toLoadState(() => apiGetOrderReviews()).then(next => { if (!cancelled) setState(next) })
    return () => { cancelled = true }
  }, [attempt])

  const open = (r: OrderReview) => {
    setActive(r); setDecision(null); setNote(''); setMethod('coins'); setConfirming(false); setError(null)
  }

  async function decide() {
    if (!active || !decision || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await apiDecideReview(active.id, {
        decision,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(decision === 'refund' ? { refundMethod: method } : {}),
      })
      const refund = res.refund
      setOutcome(!refund
        ? `Order ${active.orderNumber}: decision recorded.`
        : refund.ok
          ? `Order ${active.orderNumber}: ${formatPaise(refund.amountPaise + (refund.addonsPaise ?? 0))} refunded to ${refund.method === 'razorpay' ? 'the original payment method' : 'LX coins'}.`
          : `Order ${active.orderNumber}: closed, but the refund did not go through yet (${refund.error}). It is retried automatically.`)
      setActive(null)
      reload()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'REFUND_METHOD_FIXED' && (err.body.refundMethod === 'coins' || err.body.refundMethod === 'razorpay')) {
        setMethod(err.body.refundMethod)
      }
      setError((err as Error)?.message || 'Could not record the decision.')
      setConfirming(false)
    }
    setBusy(false)
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold text-white mb-1.5">Order reviews</h1>
        <p className="text-sm text-slate-400">Revisions the client has asked LegalX to decide, oldest first.</p>
      </div>
      {outcome && <p role="status" className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-sm text-emerald-200">{outcome}</p>}

      {state.status === 'loading' ? <SkeletonRows rows={4} />
        : state.status === 'error' ? <ErrorState message={state.message} onRetry={reload} />
        : state.data.length === 0 ? <EmptyState title="Nothing to review" hint="Orders appear here when a client asks for a review." />
        : (
          <div className="space-y-3">
            {state.data.map(r => (
              <button key={r.id} onClick={() => open(r)} className="w-full text-left rounded-xl bg-white/[0.03] border border-white/8 hover:border-white/20 p-4">
                <p className="text-sm text-white">{serviceTitle(r.serviceSlug)} · {r.orderNumber}</p>
                <p className="text-xs text-slate-400 mt-1">Asked {formatDateTime(r.requestedAt)} · {r.pricePaise != null ? formatPaise(r.pricePaise) : '—'}</p>
                <p className="text-xs text-slate-500 mt-1 line-clamp-2">{r.reviewNote || r.revisionNote || 'No note'}</p>
              </button>
            ))}
          </div>
        )}

      <Modal open={!!active} title={active ? `Review ${active.orderNumber}` : 'Review'} onClose={busy ? () => {} : () => setActive(null)}>
        {active && (
          <div className="space-y-4">
            <Fact label="Client asked to change" value={active.revisionNote} />
            <Fact label="Lawyer replied" value={active.lawyerReply && `${active.lawyerReply}${active.documentCorrect ? ' (says the document is correct)' : ''}`} />
            <Fact label="Client’s reason for review" value={active.reviewNote} />
            <div>
              <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide mb-1">Documents delivered</p>
              {active.deliverables.length === 0 ? <p className="text-sm text-slate-500">None.</p> : active.deliverables.map((d, i) => (
                <p key={i} className="text-sm">
                  {d.url ? <a href={d.url} target="_blank" rel="noopener noreferrer" className="underline text-[#C9A227]">{d.fileName}</a> : <span className="text-slate-300">{d.fileName}</span>}
                  <span className="text-xs text-slate-500 ml-2">{formatDateTime(d.createdAt)}</span>
                </p>
              ))}
            </div>

            <ChatReveal key={active.orderId} orderId={active.orderId} />

            <fieldset className="space-y-2">
              <legend className="text-xs font-semibold text-slate-300 uppercase tracking-wide mb-2">Decision</legend>
              {DECISIONS.map(d => (
                <label key={d.id} className="flex gap-2 text-sm text-slate-200 cursor-pointer">
                  <input type="radio" name="decision" checked={decision === d.id} onChange={() => { setDecision(d.id); setConfirming(false) }} className="mt-1" />
                  <span><strong>{d.label}</strong><span className="block text-xs text-slate-400">{d.detail}</span></span>
                </label>
              ))}
            </fieldset>

            {decision === 'refund' && (
              <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/25 text-sm text-slate-200 space-y-2">
                <p>Order price {active.pricePaise != null ? formatPaise(active.pricePaise) : '—'}
                  {active.refundedPaise > 0 && ` (${formatPaise(active.refundedPaise)} already refunded)`}
                  {active.paidAddonsPaise > 0 && <>, plus <strong>{formatPaise(active.paidAddonsPaise)} in paid add-ons</strong></>}.</p>
                <select value={method} onChange={e => { setMethod(e.target.value as RefundMethod); setConfirming(false) }} aria-label="Refund to" className="w-full h-10 px-3 rounded-lg bg-[#111318] border border-white/15 text-white text-sm">
                  <option value="coins">Refund to LX coins</option>
                  {active.payMethod === 'razorpay' && <option value="razorpay">Refund to the original payment method</option>}
                </select>
              </div>
            )}

            <textarea value={note} onChange={e => setNote(e.target.value)} maxLength={2000} rows={3}
              placeholder={decision === 'free_revision' ? 'What must be corrected (required)' : 'Note (optional)'} aria-label="Decision note"
              className="w-full px-3.5 py-2.5 rounded-lg bg-white/8 border border-white/15 text-white text-sm resize-none" />
            {error && <p role="alert" className="text-xs text-rose-400">{error}</p>}

            <button
              onClick={() => (confirming ? void decide() : setConfirming(true))}
              disabled={busy || !decision || (decision === 'free_revision' && !note.trim())}
              className="w-full h-11 rounded-lg bg-[#C9A227] text-[#0A0D14] font-bold text-sm disabled:opacity-50"
            >
              {busy ? 'Recording…' : confirming ? 'Confirm — this cannot be undone' : 'Decide'}
            </button>
          </div>
        )}
      </Modal>
    </div>
  )
}

function Fact({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide mb-1">{label}</p>
      <p className="text-sm text-slate-200 whitespace-pre-wrap">{value || '—'}</p>
    </div>
  )
}
