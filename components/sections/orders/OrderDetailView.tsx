'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useSessionCheck } from '@/hooks/useSessionCheck'
import { SessionUnavailable } from '@/components/ui/SessionUnavailable'
import {
  apiApproveOrder, apiCancelOrder, apiChooseRefund, apiGetDeliverables, apiGetOrder, apiRateOrder, apiRequestRevision,
  type Deliverable, type OrderDetail, type OrderTimelineEntry,
} from '@/lib/orders'
import {
  acceptCountdown, buildTimeline, canApprove, canCancel, canRate, canRequestRevision,
  createSubmitGate, DEFAULT_REFUND_METHOD, formatPaise, refundChoices, refundState, revisionsLeft,
  toLoadState, validateRating, validateRevisionNote, type LoadState, type RefundMethod,
} from '@/lib/orderLogic'
import { refundSplitLine } from '@/lib/walletText'
import { revisionsLeftText } from '@/lib/orderRoomLogic'
import { StatusBadge, formatDay, formatWhen, serviceTitle } from './OrderBits'
import { OfferRequests } from './OfferRequests'
import { DeliveredFiles } from '@/components/order-room/DeliveredFiles'
import { RoomSections } from '@/components/order-room/RoomSections'
import { useRoom } from '@/components/order-room/useRoom'

interface Loaded { order: OrderDetail; timeline: OrderTimelineEntry[] }

const REFUND_LABEL: Record<RefundMethod, string> = {
  coins: 'Wallet (instant)',
  razorpay: 'Bank (5–7 days)',
}

export function OrderDetailView({ orderId }: { orderId: string }) {
  const router = useRouter()
  const justPlaced = useSearchParams().get('placed') === '1'

  const [state, setState] = useState<LoadState<Loaded>>({ status: 'loading' })
  const [files, setFiles] = useState<LoadState<Deliverable[]> | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const [acting, setActing] = useState<null | 'cancel' | 'refund' | 'revision' | 'approve' | 'rate'>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [confirm, setConfirm] = useState<null | 'cancel' | 'revision' | 'approve'>(null)
  const [refundMethod, setRefundMethod] = useState<RefundMethod>(DEFAULT_REFUND_METHOD)
  const [revisionNote, setRevisionNote] = useState('')
  const [stars, setStars] = useState(0)
  const [comment, setComment] = useState('')

  // One latch for every action on this page: two taps, or a tap on "approve"
  // while "cancel" is mid-flight, can never both go out.
  const gate = useRef(createSubmitGate())
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const load = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setState({ status: 'loading' })
    const detail = await toLoadState(() => apiGetOrder(orderId))
    if (!mounted.current) return
    if (detail.status === 'error' && opts.silent) {
      // A refresh after an action failed to load. Keep what the person was
      // looking at (and any success message) rather than replacing it with an
      // error page, and say that the view may be stale.
      setState(prev => prev.status === 'ok' ? prev : detail)
      setActionError(prev => prev ?? 'We could not refresh this page, so it may be out of date. Reload it to see the latest.')
      return
    }
    setState(detail)
    if (detail.status === 'ok') {
      const s = detail.data.order.status
      // Files exist once something has been delivered (and stay through a revision).
      if (s === 'delivered' || s === 'completed' || s === 'in_progress' || s === 'awaiting_client') {
        const f = await toLoadState(() => apiGetDeliverables(orderId))
        if (mounted.current) setFiles(f)
      } else {
        setFiles(null)
      }
      setStars(prev => prev || detail.data.order.rating || 0)
      // Start the comment box from what was saved, so changing only the stars
      // does not quietly wipe the comment.
      setComment(prev => prev || detail.data.order.ratingComment || '')
      if (s !== 'delivered') setRevisionNote('')
    }
  }, [orderId])

  const { session, retry } = useSessionCheck()
  // Chat, calls, add-ons and revisions. Its `actions` decide the buttons; if it
  // cannot be read, the order's own status does.
  const { room, refresh } = useRoom(orderId, state.status === 'ok')

  // The room poll notices changes first (delivered, taken, sent for review).
  const shown = state.status === 'ok' ? state.data.order : null
  const stale = room && shown && (room.orderStatus !== shown.status || room.underReview !== Boolean(shown.underReview))
    ? `${room.orderStatus}|${room.underReview}` : null
  useEffect(() => {
    if (!stale) return
    const t = setTimeout(() => { void load({ silent: true }) }, 0)
    return () => clearTimeout(t)
  }, [stale, load])

  useEffect(() => {
    if (session?.status === 'signed-out') router.replace(`/login?redirect_to=${encodeURIComponent(`/orders/${orderId}`)}`)
    if (session?.status !== 'signed-in') return
    ;(async () => { await load() })()
  }, [session, load, orderId, router])

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])

  /** Runs one action under the latch, then re-reads the order from the server. */
  async function run(kind: NonNullable<typeof acting>, fn: () => Promise<void>) {
    if (!gate.current.tryEnter()) return
    setActing(kind)
    setActionError(null)
    setNotice(null)
    try {
      await fn()
    } catch (err) {
      setActionError((err as Error)?.message || 'That did not work. Please try again.')
    } finally {
      // Always re-read: after an error the order may already have moved on
      // (for example, the lawyer accepted just as you pressed cancel).
      await load({ silent: true })
      refresh()
      gate.current.leave()
      if (mounted.current) { setActing(null); setConfirm(null) }
    }
  }

  // ── Render states ───────────────────────────────────────────────────────────
  if (session?.status === 'unavailable') return <SessionUnavailable onRetry={retry} />

  if (state.status === 'loading') {
    return <Shell><div className="space-y-3" aria-busy="true" aria-label="Loading your order">{[1, 2, 3].map(i => <div key={i} className="h-28 rounded-xl bg-surface-soft dark:bg-white/5 border border-hairline dark:border-white/10 animate-pulse" />)}</div></Shell>
  }

  if (state.status === 'error') {
    const notFound = state.httpStatus === 404 || state.httpStatus === 403
    return (
      <Shell>
        <div role="alert" className="rounded-xl border border-hairline dark:border-white/10 p-8 text-center">
          <p className="font-semibold text-ink dark:text-white mb-1">{notFound ? 'We could not find that order.' : 'We could not load this order.'}</p>
          <p className="text-body-sm text-body-text dark:text-slate-400 mb-4">
            {notFound
              ? 'It may belong to another account. If you have just paid, it can take a moment to appear — check My orders.'
              : `${state.message} Your order is safe; this is a problem showing it. Please do not order again.`}
          </p>
          <div className="flex justify-center gap-3">
            {(!notFound || justPlaced) && <button onClick={() => void load()} className="bg-primary text-white font-semibold px-6 py-2.5 rounded-md hover:bg-primary-hover text-body-sm">Try again</button>}
            <Link href="/orders" className="border border-hairline dark:border-white/20 text-ink dark:text-white font-semibold px-6 py-2.5 rounded-md text-body-sm">My orders</Link>
          </div>
        </div>
      </Shell>
    )
  }

  const { order, timeline } = state.data
  const steps = buildTimeline(timeline)
  const refund = refundState(order, timeline)
  const cd = order.status === 'new' ? acceptCountdown(order.acceptDeadline, now) : null
  // Money that came from the wallet goes back there without asking. Only a card
  // payment leaves a choice, and the server says whether it does.
  const preview = order.refundPreview ?? null
  const choices = preview && !preview.canChooseBank ? [DEFAULT_REFUND_METHOD] : refundChoices(order)
  const split = preview && refundSplitLine(preview)
  const left = revisionsLeft(order)
  const busy = acting !== null
  // Orders placed before every order could pass on kept the client's answer.
  const fallback = order.openOfferConsent
    ? 'If they do not, other verified lawyers can take it.'
    : 'If they do not, the order is cancelled and refunded.'
  // Approving closes the order, so it is offered only once the person can
  // actually see that there is a file to approve.
  const filesReady = files?.status === 'ok' && files.data.length > 0
  const mayApprove = room ? room.actions.approve === true : canApprove(order)
  const mayRevise = room ? room.actions.requestRevision === true : canRequestRevision(order)
  const offered = order.openOffer ?? null
  const refundChoice = order.refundChoice ?? null

  const refundOptions = (methods: RefundMethod[]) => methods.map(m => (
    <label key={m} className="flex items-start gap-2 text-body-sm text-body-text dark:text-slate-300 cursor-pointer">
      <input type="radio" name="refund" checked={refundMethod === m} onChange={() => setRefundMethod(m)} disabled={busy} className="mt-1" />
      <span>
        <strong className="text-ink dark:text-white">{REFUND_LABEL[m]}</strong>
        {m === 'coins' && ' — as purchased coins, which never expire. Wallet coins cannot be moved to a bank later.'}
        {m === 'razorpay' && ' — back to the card, UPI or account you paid with.'}
      </span>
    </label>
  ))

  return (
    <Shell>
      {justPlaced && order.status === 'new' && (
        <div role="status" className="mb-6 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-900/20 p-4 text-body-sm text-emerald-800 dark:text-emerald-300">
          <strong>Your order has been placed.</strong> {order.counterpartyName ?? 'Your lawyer'} has been notified.
        </div>
      )}

      {notice && <div role="status" className="mb-6 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-900/20 p-4 text-body-sm text-emerald-800 dark:text-emerald-300">{notice}</div>}
      {actionError && <div role="alert" className="mb-6 rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-4 text-body-sm text-red-700 dark:text-red-300">{actionError}</div>}

      {/* Header */}
      <div className="rounded-xl border border-hairline dark:border-white/10 bg-white dark:bg-white/5 p-6 mb-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-ink dark:text-white" style={{ fontSize: 'clamp(22px, 3vw, 30px)', fontWeight: 700, lineHeight: 1.2 }}>{serviceTitle(order.serviceSlug)}</h1>
            <p className="text-body-sm text-muted mt-1">Order {order.orderNumber} · placed {formatDay(order.createdAt)}</p>
          </div>
          <StatusBadge status={order.status} label={offered ? 'Open to other lawyers' : undefined} />
        </div>
        <dl className="grid grid-cols-2 md:grid-cols-3 gap-4 mt-5 text-body-sm">
          <div><dt className="text-label-caps text-muted">Lawyer</dt><dd className="text-ink dark:text-white font-medium">{order.counterpartyName ?? (offered ? 'Waiting for another lawyer' : '—')}</dd></div>
          <div><dt className="text-label-caps text-muted">Price paid</dt><dd className="text-ink dark:text-white font-medium">{(order.paidPaise ?? order.pricePaise) != null ? formatPaise((order.paidPaise ?? order.pricePaise)!) : '—'}</dd></div>
          <div><dt className="text-label-caps text-muted">Paid with</dt><dd className="text-ink dark:text-white font-medium">{order.payMethod === 'coins' ? 'LX coins' : order.payMethod === 'razorpay' ? 'UPI / card / netbanking' : '—'}</dd></div>
        </dl>
        {Boolean(order.offerCreditPaise) && (
          <p className="text-body-sm text-body-text dark:text-slate-300 mt-3">
            Your new lawyer’s price is {order.pricePaise != null ? formatPaise(order.pricePaise) : 'lower'}. The difference of {formatPaise(order.offerCreditPaise!)} was returned to you as LX coins.
          </p>
        )}
        {Boolean(order.offerExtraPaise) && (
          <p className="text-body-sm text-body-text dark:text-slate-300 mt-3">You also paid {formatPaise(order.offerExtraPaise!)} extra for this lawyer.</p>
        )}
      </div>

      <OfferRequests orderId={order.id} requests={order.offerRequests ?? []} />

      {/* Acceptance countdown + cancel */}
      {order.status === 'new' && (
        <section className="rounded-xl border border-hairline dark:border-white/10 p-6 mb-6" aria-labelledby="accept-h">
          <h2 id="accept-h" className="text-display-md text-ink dark:text-white mb-1">{offered ? 'Open to other verified lawyers' : 'Waiting for your lawyer to accept'}</h2>
          <p className="text-body-sm text-body-text dark:text-slate-400">
            {offered
              ? `Your first lawyer could not take this order. Another verified lawyer can take it until ${formatWhen(offered.expiresAt)}. If one charges more than you paid, we will ask you before anything changes. If nobody takes it, the order is cancelled and refunded. You can also cancel now. The new lawyer will not see earlier chat or files, so please send any files again.`
              : cd?.label
              ? (cd.expired
                ? 'The time to accept has ended. We are now finding another lawyer or arranging your refund. You can still cancel below.'
                : <>Time left for the lawyer to accept: <strong className="text-ink dark:text-white">{cd.label}</strong>. {fallback}</>)
              : 'The lawyer has a limited time to accept. Until they do, you can cancel for a refund.'}
          </p>

          {canCancel(order) && confirm !== 'cancel' && (
            <button onClick={() => setConfirm('cancel')} disabled={busy} className="mt-4 border border-red-300 text-red-700 dark:text-red-300 dark:border-red-700 font-semibold px-5 py-2.5 rounded-md text-body-sm disabled:opacity-60">
              Cancel this order
            </button>
          )}

          {confirm === 'cancel' && (
            <div className="mt-4 rounded-lg bg-surface-soft dark:bg-white/5 p-4">
              <p className="font-semibold text-ink dark:text-white mb-2">
                {preview ? `You get ${formatPaise(preview.amountPaise)} back. ` : ''}{choices.length > 1 ? 'Where should it go?' : 'It goes to your LX wallet straight away.'}
              </p>
              {!!order.receipt_summary?.platform_fee_paise && (
                <p className="text-body-sm text-body-text dark:text-slate-300 mb-3">
                  {!preview && 'You get the document price back. '}The {formatPaise(order.receipt_summary.platform_fee_paise)} platform fee is non-refundable.
                </p>
              )}
              <div className="space-y-2 mb-4">
                {choices.length > 1 && refundOptions(choices)}
                {split && <p className="text-body-sm text-body-text dark:text-slate-300">{split}</p>}
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  onClick={() => void run('cancel', async () => {
                    const r = await apiCancelOrder(order.id, choices.includes(refundMethod) ? refundMethod : DEFAULT_REFUND_METHOD)
                    setNotice(!r.refund
                      ? 'Order cancelled. Your refund status will appear below.'
                      : r.refund.ok
                        ? `Order cancelled. ${formatPaise(r.refund.amountPaise)} is being returned to ${r.refund.method === 'razorpay' ? 'your original payment method' : 'your LX coins'}.`
                        : `Order cancelled. ${r.refund.message}`)
                  })}
                  disabled={busy}
                  className="bg-red-600 text-white font-semibold px-5 py-2.5 rounded-md text-body-sm disabled:opacity-60 inline-flex items-center gap-2"
                >
                  {acting === 'cancel' && <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />}
                  {acting === 'cancel' ? 'Cancelling…' : 'Yes, cancel and refund'}
                </button>
                <button onClick={() => setConfirm(null)} disabled={busy} className="border border-hairline dark:border-white/20 text-ink dark:text-white font-semibold px-5 py-2.5 rounded-md text-body-sm">Keep my order</button>
              </div>
            </div>
          )}
        </section>
      )}

      {order.status === 'accepted' && (
        <Callout>Your lawyer has accepted the order and will start work soon.</Callout>
      )}
      {order.status === 'in_progress' && (
        <Callout>
          {order.revisionCount > 0
            ? `Your lawyer is working on revision ${order.revisionCount}.`
            : 'Your lawyer is working on your document.'}
        </Callout>
      )}
      {order.status === 'awaiting_client' && (
        <Callout>
          Your lawyer has asked for more information. <a href="#chat" className="underline font-semibold">Reply in the chat</a>.
        </Callout>
      )}

      {/* Nobody took it: a card payment can go to either place */}
      {refundChoice && (
        <section className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700 p-5 mb-6" aria-labelledby="choice-h">
          <h2 id="choice-h" className="font-semibold text-ink dark:text-white mb-1">No lawyer could take your order. Where should your refund go?</h2>
          <p className="text-body-sm text-body-text dark:text-slate-300 mb-3">
            You get {formatPaise(refundChoice.amountPaise)} back. If you do not choose by {formatWhen(refundChoice.until)}, it goes to your LX wallet.
          </p>
          <div className="space-y-2 mb-4">{refundOptions(['coins', 'razorpay'])}</div>
          <button
            onClick={() => void run('refund', async () => {
              const { refund: r } = await apiChooseRefund(order.id, refundMethod)
              setNotice(!r.ok
                ? r.message
                : `${formatPaise(r.amountPaise)} is being returned to ${r.method === 'razorpay' ? 'your original payment method' : 'your LX wallet'}.`)
            })}
            disabled={busy}
            className="bg-primary hover:bg-primary-hover text-white font-semibold px-5 py-2.5 rounded-md text-body-sm disabled:opacity-60"
          >{acting === 'refund' ? 'Sending…' : refundMethod === 'razorpay' ? 'Refund to my bank' : 'Refund to my wallet'}</button>
        </section>
      )}

      {/* Refund state */}
      {refund.state !== 'none' && !refundChoice && (
        <section className={`rounded-xl border p-5 mb-6 ${refund.state === 'delayed' ? 'border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700' : 'border-hairline dark:border-white/10'}`} aria-labelledby="refund-h">
          <h2 id="refund-h" className="font-semibold text-ink dark:text-white mb-1">
            {refund.state === 'done' ? 'Refund complete' : refund.state === 'delayed' ? 'Refund delayed — being reviewed' : 'Refund in progress'}
          </h2>
          <p className="text-body-sm text-body-text dark:text-slate-300">
            {refund.state === 'done' && (
              <>
                {refund.amountPaise != null ? `${formatPaise(refund.amountPaise)} was returned to ${refund.method === 'razorpay' ? 'your original payment method' : 'your LX coins'}` : 'Your money was returned'}
                {refund.bonusPaise ? `, plus a ${formatPaise(refund.bonusPaise)} bonus in LX coins` : ''}.
              </>
            )}
            {refund.state === 'delayed' && 'Your refund took longer than usual and is being reviewed by our team. You do not need to do anything, and your money is not lost.'}
            {refund.state === 'pending' && 'Your cancellation is recorded and the refund is being processed. This page will show when it is complete.'}
          </p>
        </section>
      )}

      {files && <DeliveredFiles orderId={order.id} files={files} title="Your document" onRetry={() => void load({ silent: true })} />}

      {/* Review: revise or approve */}
      {order.status === 'delivered' && !order.underReview && (
        <section className="rounded-xl border border-hairline dark:border-white/10 p-6 mb-6" aria-labelledby="review-h">
          <h2 id="review-h" className="text-display-md text-ink dark:text-white mb-1">Review your document</h2>
          <p className="text-body-sm text-body-text dark:text-slate-400 mb-4">
            Read it carefully. If it is right, accept it. If something needs changing, request a revision and tell your lawyer what to fix.
          </p>
          {order.autoAcceptAt && (
            <p className="text-body-sm font-semibold text-ink dark:text-white mb-4">If we do not hear from you by {formatWhen(order.autoAcceptAt)}, the document counts as accepted.</p>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-lg bg-surface-soft dark:bg-white/5 p-4">
              <p className="font-semibold text-ink dark:text-white mb-1">Request a revision</p>
              <p className="text-[12px] text-muted mb-3">
                {revisionsLeftText(left, order.maxRevisions)}
              </p>
              {mayRevise ? (
                <>
                  <textarea
                    value={revisionNote}
                    onChange={e => setRevisionNote(e.target.value)}
                    maxLength={2000}
                    rows={4}
                    disabled={busy}
                    aria-label="What should be changed"
                    placeholder="What should your lawyer change? Be specific. (required)"
                    className="w-full px-3 py-2 text-body-sm text-ink dark:text-white border border-hairline dark:border-white/15 rounded-md bg-white dark:bg-white/5 focus:outline-none focus:border-primary"
                  />
                  {confirm !== 'revision' ? (
                    <button
                      onClick={() => {
                        const bad = validateRevisionNote(revisionNote)
                        if (bad) { setActionError(bad); return }
                        setActionError(null); setConfirm('revision')
                      }}
                      disabled={busy}
                      className="mt-3 border border-primary text-primary font-semibold px-4 py-2 rounded-md text-body-sm disabled:opacity-60"
                    >Request a revision</button>
                  ) : (
                    <div className="mt-3 text-body-sm">
                      <p className="mb-2 text-body-text dark:text-slate-300">{left > 0 ? `This uses one of your ${left} free revisions. Send it?` : 'Your lawyer will do it free, send you a price, or refuse. You pay nothing unless you accept a price. Send it?'}</p>
                      <div className="flex gap-2">
                        <button
                          onClick={() => void run('revision', async () => {
                            const r = await apiRequestRevision(order.id, revisionNote)
                            setRevisionNote('')
                            setNotice(r.awaitingLawyerChoice
                              ? 'Sent to your lawyer, who will do it free, send you a price, or refuse.'
                              : 'Revision requested. Your lawyer has been notified with your note.')
                          })}
                          disabled={busy}
                          className="bg-primary text-white font-semibold px-4 py-2 rounded-md disabled:opacity-60"
                        >{acting === 'revision' ? 'Sending…' : 'Yes, send it'}</button>
                        <button onClick={() => setConfirm(null)} disabled={busy} className="border border-hairline dark:border-white/20 px-4 py-2 rounded-md text-ink dark:text-white">Not yet</button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-body-sm text-body-text dark:text-slate-400">{room?.furtherRevision ? 'Your last request is still being settled. See “Revision requests” below.' : 'A revision cannot be asked for right now. You can still accept the document, or report a problem below.'}</p>
              )}
            </div>

            <div className="rounded-lg bg-surface-soft dark:bg-white/5 p-4">
              <p className="font-semibold text-ink dark:text-white mb-1">Accept</p>
              <p className="text-[12px] text-muted mb-3">Tell your lawyer you are satisfied. This closes the order for good and releases their payment. You cannot request revisions afterwards.</p>
              {mayApprove && !filesReady && (
                <p className="text-body-sm text-body-text dark:text-slate-400">
                  {files?.status === 'error'
                    ? 'You can accept once your document has loaded above. Use “Try again” there.'
                    : files?.status === 'ok'
                      ? 'No file is attached to this delivery yet, so there is nothing to accept. Please contact support.'
                      : 'Your document is loading — you can accept once you can see it above.'}
                </p>
              )}
              {mayApprove && filesReady && confirm !== 'approve' && (
                <button onClick={() => setConfirm('approve')} disabled={busy} className="bg-emerald-600 text-white font-semibold px-4 py-2 rounded-md text-body-sm disabled:opacity-60">Accept the document</button>
              )}
              {confirm === 'approve' && filesReady && (
                <div className="text-body-sm">
                  <p className="mb-2 text-body-text dark:text-slate-300">Accept and close this order? This cannot be undone.</p>
                  <div className="flex gap-2">
                    <button
                      onClick={() => void run('approve', async () => { await apiApproveOrder(order.id); setNotice('Thank you — the order is complete.') })}
                      disabled={busy}
                      className="bg-emerald-600 text-white font-semibold px-4 py-2 rounded-md disabled:opacity-60"
                    >{acting === 'approve' ? 'Accepting…' : 'Yes, accept'}</button>
                    <button onClick={() => setConfirm(null)} disabled={busy} className="border border-hairline dark:border-white/20 px-4 py-2 rounded-md text-ink dark:text-white">Not yet</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {room && <RoomSections orderId={order.id} room={room} onChanged={refresh} />}

      {/* Rating */}
      {canRate(order) && (
        <section className="rounded-xl border border-hairline dark:border-white/10 p-6 mb-6" aria-labelledby="rate-h">
          <h2 id="rate-h" className="text-display-md text-ink dark:text-white mb-1">{order.rating ? 'Your rating' : 'Rate this document'}</h2>
          {order.rating && <p className="text-body-sm text-body-text dark:text-slate-400 mb-2">You rated this {order.rating} out of 5{order.ratingComment ? ` — “${order.ratingComment}”` : ''}. You can change it below.</p>}
          <div className="flex gap-1 mb-3" role="radiogroup" aria-label="Rating from 1 to 5">
            {[1, 2, 3, 4, 5].map(n => (
              <button
                key={n} type="button" role="radio" aria-checked={stars === n} aria-label={`${n} star${n === 1 ? '' : 's'}`}
                onClick={() => setStars(n)} disabled={busy}
                className={`text-[28px] leading-none ${n <= stars ? 'text-primary' : 'text-slate-300 dark:text-slate-600'}`}
              >★</button>
            ))}
          </div>
          <textarea
            value={comment} onChange={e => setComment(e.target.value)} maxLength={2000} rows={3} disabled={busy}
            aria-label="Comment (optional)" placeholder="Comment (optional)"
            className="w-full px-3 py-2 text-body-sm text-ink dark:text-white border border-hairline dark:border-white/15 rounded-md bg-white dark:bg-white/5 focus:outline-none focus:border-primary"
          />
          <button
            onClick={() => {
              const bad = validateRating(stars, comment)
              if (bad) { setActionError(bad); return }
              void run('rate', async () => { await apiRateOrder(order.id, stars, comment); setNotice('Thanks for your rating.') })
            }}
            disabled={busy || stars === 0}
            className="mt-3 bg-primary text-white font-semibold px-5 py-2.5 rounded-md text-body-sm disabled:opacity-60"
          >{acting === 'rate' ? 'Saving…' : order.rating ? 'Update rating' : 'Submit rating'}</button>
        </section>
      )}

      {order.customerNotes && (
        <section className="rounded-xl border border-hairline dark:border-white/10 p-6 mb-6" aria-labelledby="notes-h">
          <h2 id="notes-h" className="text-display-md text-ink dark:text-white mb-2">What you asked for</h2>
          <p className="text-body-sm text-body-text dark:text-slate-300 whitespace-pre-wrap">{order.customerNotes}</p>
        </section>
      )}

      {/* Timeline */}
      <section className="rounded-xl border border-hairline dark:border-white/10 p-6" aria-labelledby="timeline-h">
        <h2 id="timeline-h" className="text-display-md text-ink dark:text-white mb-4">Order timeline</h2>
        {steps.length === 0 ? (
          <p className="text-body-sm text-muted">No updates yet.</p>
        ) : (
          <ol className="space-y-4">
            {steps.map(s => (
              <li key={s.key} className="flex gap-3">
                <span aria-hidden="true" className={`mt-1.5 w-2.5 h-2.5 rounded-full flex-shrink-0 ${s.delayed ? 'bg-amber-500' : 'bg-primary'}`} />
                <div>
                  <p className={`text-body-sm font-semibold ${s.delayed ? 'text-amber-700 dark:text-amber-400' : 'text-ink dark:text-white'}`}>{s.title}</p>
                  {s.note && <p className="text-body-sm text-body-text dark:text-slate-400 whitespace-pre-wrap">{s.note}</p>}
                  <p className="text-[11px] text-muted">{formatWhen(s.at)}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-white dark:bg-[#0d0d0d] min-h-screen">
      <div className="max-w-[900px] mx-auto px-5 md:px-8 py-10">
        <Link href="/orders" className="text-body-sm text-muted hover:text-primary transition-colors">← My document orders</Link>
        <div className="mt-4">{children}</div>
      </div>
    </div>
  )
}

function Callout({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl border border-hairline dark:border-white/10 bg-surface-soft dark:bg-white/5 p-5 mb-6 text-body-sm text-body-text dark:text-slate-300">{children}</div>
}
