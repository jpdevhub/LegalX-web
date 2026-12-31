'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useSessionCheck } from '@/hooks/useSessionCheck'
import { SessionUnavailable } from '@/components/ui/SessionUnavailable'
import { isConfirming, payRequest } from '@/components/order-room/payRequest'
import { body, card, errorText, message, primary, secondary, small } from '@/components/order-room/ui'
import { ApiError, CheckoutCancelled } from '@/lib/api'
import { apiGetOfferRequest, type OfferRequest, type OrderSummary } from '@/lib/orders'
import { createSubmitGate, formatPaise, toLoadState, type LoadState, type PayMethod } from '@/lib/orderLogic'
import { LawyerFacts } from './OfferRequests'
import { formatWhen } from './OrderBits'

interface Loaded { order: OrderSummary; serviceTitle: string; request: OfferRequest }

/**
 * One lawyer's request for the difference between their price and what was paid.
 * The link in an email outlives the offer, so the page always opens: once another
 * lawyer has the order it says so and the pay buttons stay off.
 */
export function OfferRequestView({ orderId, requestId }: { orderId: string; requestId: string }) {
  const router = useRouter()
  const { session, retry } = useSessionCheck()
  const [state, setState] = useState<LoadState<Loaded>>({ status: 'loading' })
  const [busy, setBusy] = useState(false)
  const [captured, setCaptured] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [short, setShort] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const gate = useRef(createSubmitGate())

  const load = useCallback(async () => {
    const next = await toLoadState(() => apiGetOfferRequest(orderId, requestId))
    // A failed refresh keeps what is on screen; the server decides again on paying.
    setState(prev => (next.status === 'error' && prev.status === 'ok' ? prev : next))
  }, [orderId, requestId])

  const signedIn = session?.status === 'signed-in'
  useEffect(() => {
    if (session?.status === 'signed-out') router.replace(`/login?redirect_to=${encodeURIComponent(`/orders/${orderId}/offers/${requestId}`)}`)
    if (!signedIn) return
    const read = () => { if (document.visibilityState === 'visible') void load() }
    read()
    // Another lawyer may take the order at any moment.
    const t = setInterval(read, 15_000)
    document.addEventListener('visibilitychange', read)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', read) }
  }, [session, signedIn, load, orderId, requestId, router])

  async function pay(request: OfferRequest, payMethod: PayMethod) {
    if (!gate.current.tryEnter()) return
    setBusy(true)
    setError(null)
    setShort(false)
    setNotice(null)
    try {
      const outcome = await payRequest({
        orderId, requestId, amountPaise: request.extraPaise, payMethod,
        description: 'Extra payment on your document order', onCaptured: () => setCaptured(true),
      })
      if (outcome === 'paid') { router.replace(`/orders/${orderId}`); return }
      if (outcome === 'returned') { setCaptured(false); setNotice(`This offer had already closed, so ${formatPaise(request.extraPaise)} is now in your LX wallet.`) }
    } catch (err) {
      if (!(err instanceof CheckoutCancelled)) {
        setShort(err instanceof ApiError && err.code === 'INSUFFICIENT_FUNDS')
        setError(message(err))
      }
    }
    await load() // it may have closed meanwhile
    gate.current.leave()
    setBusy(false)
  }

  if (session?.status === 'unavailable') return <SessionUnavailable onRetry={retry} />

  if (state.status === 'loading') return <Shell orderId={orderId}><div className="h-64 rounded-xl bg-surface-soft dark:bg-white/5 animate-pulse" aria-busy="true" /></Shell>
  if (state.status === 'error') {
    const missing = state.httpStatus === 404 || state.httpStatus === 403
    return (
      <Shell orderId={orderId}>
        <div role="alert" className={card}>
          <p className="font-semibold text-ink dark:text-white mb-1">{missing ? 'We could not find that offer.' : 'We could not load this offer.'}</p>
          <p className={`${body} mb-3`}>{missing ? 'It may belong to another account.' : state.message}</p>
          {!missing && <button onClick={() => void load()} className={primary}>Try again</button>}
        </div>
      </Shell>
    )
  }

  const { order, serviceTitle, request } = state.data
  const { lawyer } = request
  const open = request.state === 'open'
  const confirming = open && (captured || isConfirming(requestId))
  const off = busy || !open || confirming

  return (
    <Shell orderId={orderId}>
      <section className={card}>
        <h1 className="text-ink dark:text-white mb-1" style={{ fontSize: 'clamp(20px, 3vw, 28px)', fontWeight: 700, lineHeight: 1.25 }}>
          {request.state === 'paid' ? 'This lawyer has your order' : !open ? 'This offer has closed' : `Pay ${formatPaise(request.extraPaise)} extra for this lawyer`}
        </h1>
        <p className={small}>{serviceTitle} · order {order.orderNumber} · asked {formatWhen(request.createdAt)}</p>

        <div className="flex items-center gap-4 my-5">
          {lawyer.photoUrl
            // Hosted by the backend's storage, not a host next/image is set up for.
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={lawyer.photoUrl} alt="" className="w-14 h-14 rounded-full object-cover" />
            : <span aria-hidden="true" className="w-14 h-14 rounded-full bg-primary/10 text-primary font-bold flex items-center justify-center">{lawyer.initials}</span>}
          <div className="min-w-0">
            <p className="font-semibold text-ink dark:text-white">{lawyer.name || 'A verified lawyer'}</p>
            <LawyerFacts lawyer={lawyer} />
          </div>
        </div>

        {open && (
          <dl className={`${body} space-y-2 border-t border-hairline dark:border-white/10 pt-4 mb-4`}>
            <div className="flex justify-between"><dt>This lawyer&apos;s price</dt><dd>{formatPaise(lawyer.pricePaise)}</dd></div>
            {order.pricePaise != null && <div className="flex justify-between"><dt>You have already paid</dt><dd>{formatPaise(order.pricePaise)}</dd></div>}
            <div className="flex justify-between font-bold text-ink dark:text-white"><dt>To pay now</dt><dd>{formatPaise(request.extraPaise)}</dd></div>
          </dl>
        )}

        {notice && <p role="status" className="text-body-sm text-emerald-700 dark:text-emerald-300 mb-3">{notice}</p>}
        {/* Once it has closed its own message says so; a payment we could not match still needs its reference. */}
        {error && (open || captured) && <p role="alert" className={`${errorText} mb-3`}>{error}</p>}
        {short && open && <p className={`${body} mb-3`}><Link href="/wallet" target="_blank" className="underline font-semibold">Top up your wallet</Link> and try again, or pay by UPI or card.</p>}

        {request.state === 'paid' ? (
          <Link href={`/orders/${orderId}`} className={`${primary} inline-block`}>Open your order</Link>
        ) : (
          <>
            {request.message && <p role="status" className="font-semibold text-ink dark:text-white mb-3">{request.message}</p>}
            {request.returnedPaise ? <p className={`${body} mb-3`}>{formatPaise(request.returnedPaise)} was returned to your LX wallet.</p> : null}
            {confirming && <p role="status" className="text-body-sm text-amber-700 dark:text-amber-400 mb-3">Your card payment is being confirmed. Please do not pay again.</p>}
            <div className="flex flex-wrap gap-2">
              <button onClick={() => void pay(request, 'coins')} disabled={off} className={`${primary} disabled:cursor-not-allowed`}>Pay {formatPaise(request.extraPaise)} with LX coins</button>
              <button onClick={() => void pay(request, 'razorpay')} disabled={off} className={`${secondary} disabled:cursor-not-allowed`}>Pay {formatPaise(request.extraPaise)} by UPI or card</button>
            </div>
            {open && <p className={`${small} mt-3`}>Paying gives this lawyer your order straight away, and it can no longer be cancelled. There is no second platform fee. If another lawyer gets it first, a payment already on its way goes to your LX wallet in full.</p>}
          </>
        )}
      </section>
    </Shell>
  )
}

function Shell({ orderId, children }: { orderId: string; children: React.ReactNode }) {
  return (
    <div className="bg-white dark:bg-[#0d0d0d] min-h-screen">
      <div className="max-w-[640px] mx-auto px-5 md:px-8 py-10">
        <Link href={`/orders/${orderId}`} className="text-body-sm text-muted hover:text-primary transition-colors">← Your order</Link>
        <div className="mt-4">{children}</div>
      </div>
    </div>
  )
}
