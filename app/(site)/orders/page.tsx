'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useSessionCheck } from '@/hooks/useSessionCheck'
import { SessionUnavailable } from '@/components/ui/SessionUnavailable'
import { apiListOrders, safeLocalStore, type OrderSummary } from '@/lib/orders'
import { acceptCountdown, formatPaise, loadPendingPayment, toLoadState, type LoadState, type PendingRecord } from '@/lib/orderLogic'
import { StatusBadge, formatDay, serviceTitle } from '@/components/sections/orders/OrderBits'
import { OrderAlerts } from '@/components/sections/orders/OrderAlerts'

/**
 * The client's document orders.
 *
 * Three outcomes are kept strictly apart: still loading, failed to load, and
 * loaded-but-empty. A failed request must never read as "you have no orders" —
 * these orders hold someone's money, and an empty list that is really an outage
 * would send them to place the same order again.
 */
export default function OrdersPage() {
  const router = useRouter()
  const [state, setState] = useState<LoadState<OrderSummary[]>>({ status: 'loading' })
  const [now, setNow] = useState(() => Date.now())
  // A payment that was taken but never confirmed on the checkout page.
  const [pendingPay, setPendingPay] = useState<PendingRecord | null>(null)

  // Starts from the initial 'loading' state; "Try again" flips back to loading
  // and bumps `attempt`, which re-runs this read.
  const [attempt, setAttempt] = useState(0)
  const load = useCallback(() => { setState({ status: 'loading' }); setAttempt(a => a + 1) }, [])

  const { session, retry } = useSessionCheck()

  useEffect(() => {
    if (session?.status === 'signed-out') router.replace('/login?redirect_to=/orders')
    if (session?.status !== 'signed-in') return
    const me = session.user
    let cancelled = false
    ;(async () => {
      setPendingPay(loadPendingPayment(safeLocalStore(), me.id))
      const next = await toLoadState(() => apiListOrders())
      if (!cancelled) setState(next)
    })()
    return () => { cancelled = true }
  }, [session, router, attempt])

  // Keeps the "time left" labels honest without refetching.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])

  if (session?.status === 'unavailable') return <SessionUnavailable onRetry={retry} />

  return (
    <div className="bg-white dark:bg-[#0d0d0d] min-h-screen">
      <div className="max-w-[900px] mx-auto px-5 md:px-8 py-10">
        <div className="flex flex-wrap items-end justify-between gap-3 mb-6">
          <div>
            <h1 className="text-ink dark:text-white" style={{ fontSize: 'clamp(24px, 3vw, 34px)', fontWeight: 700, lineHeight: 1.2 }}>My document orders</h1>
            <p className="text-body-sm text-body-text dark:text-slate-400 mt-1">Documents you ordered from a lawyer. Older applications are under <Link href="/account" className="underline">My account</Link>.</p>
          </div>
          <Link href="/documents" className="inline-flex items-center gap-2 bg-primary text-white font-semibold px-5 py-2.5 rounded-md hover:bg-primary-hover transition-colors text-body-sm">Order a document</Link>
        </div>

        <OrderAlerts />

        {pendingPay && (
          <div role="alert" className="mb-6 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700 p-5">
            <p className="font-semibold text-ink dark:text-white mb-1">A payment you made is still being confirmed.</p>
            <p className="text-body-sm text-body-text dark:text-slate-300 mb-3">
              Please do not pay again. Open the checkout page to finish confirming it (reference {pendingPay.razorpayPaymentId}).
            </p>
            {pendingPay.serviceSlug && pendingPay.lawyerId && (
              <Link href={`/checkout/${pendingPay.serviceSlug}?lawyer=${pendingPay.lawyerId}`} className="inline-block bg-primary text-white font-semibold px-5 py-2.5 rounded-md text-body-sm">Finish confirming</Link>
            )}
          </div>
        )}

        {state.status === 'loading' && (
          <div className="space-y-3" aria-busy="true" aria-label="Loading your orders">
            {[1, 2, 3].map(i => <div key={i} className="h-24 rounded-xl bg-surface-soft dark:bg-white/5 border border-hairline dark:border-white/10 animate-pulse" />)}
          </div>
        )}

        {state.status === 'error' && (
          <div role="alert" className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-8 text-center">
            <p className="font-semibold text-ink dark:text-white mb-1">We could not load your orders.</p>
            <p className="text-body-sm text-body-text dark:text-slate-300 mb-1">{state.message}</p>
            <p className="text-body-sm text-body-text dark:text-slate-300 mb-4">Your orders are safe — this is a problem showing them. Please do not place the order again; try loading this page once more.</p>
            <button onClick={load} className="bg-primary text-white font-semibold px-6 py-2.5 rounded-md hover:bg-primary-hover text-body-sm">Try again</button>
          </div>
        )}

        {state.status === 'ok' && state.data.length === 0 && (
          <div className="rounded-xl border border-hairline dark:border-white/10 p-10 text-center">
            <p className="font-semibold text-ink dark:text-white mb-1">You have not ordered a document yet.</p>
            <p className="text-body-sm text-body-text dark:text-slate-400 mb-4">Choose a service, pick a lawyer, and your order will appear here.</p>
            <Link href="/documents" className="inline-block bg-primary text-white font-semibold px-6 py-2.5 rounded-md hover:bg-primary-hover text-body-sm">Browse services</Link>
          </div>
        )}

        {state.status === 'ok' && state.data.length > 0 && (
          <ul className="space-y-3">
            {state.data.map(o => {
              const cd = o.status === 'new' ? acceptCountdown(o.acceptDeadline, now) : null
              return (
                <li key={o.id}>
                  <Link href={`/orders/${o.id}`} className="block rounded-xl border border-hairline dark:border-white/10 bg-white dark:bg-white/5 p-5 hover:border-primary/40 transition-colors">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-ink dark:text-white">{serviceTitle(o.serviceSlug)}</p>
                        <p className="text-[12px] text-muted mt-0.5">Order {o.orderNumber} · placed {formatDay(o.createdAt)}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-ink dark:text-white">{o.pricePaise != null ? formatPaise(o.pricePaise) : '—'}</p>
                        <StatusBadge status={o.status} label={o.openOffer ? 'Open to other lawyers' : undefined} />
                      </div>
                    </div>
                    {!o.openOffer && cd && cd.label && (
                      <p className="text-[12px] text-body-text dark:text-slate-400 mt-3">
                        Waiting for the lawyer to accept — {cd.label}
                      </p>
                    )}
                    {o.status === 'delivered' && (
                      <p className="text-[12px] font-semibold text-emerald-700 dark:text-emerald-400 mt-3">Your document is ready — open to review it.</p>
                    )}
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
