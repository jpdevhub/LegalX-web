'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { apiAcceptOffer, apiAskForDifference, apiGetOpenOffers, apiWithdrawAsk, type AboveBudgetOffer, type OpenOffer } from '@/lib/orders'
import { createSubmitGate, formatPaise, toLoadState, type LoadState } from '@/lib/orderLogic'
import { formatWhen } from '@/components/sections/orders/OrderBits'

/**
 * Orders another lawyer could not take, open to anyone offering the service. One
 * within what the client paid is taken at once; above it, the client is asked for
 * the difference first.
 */
export function OpenOffers() {
  const router = useRouter()
  const [state, setState] = useState<LoadState<{ offers: OpenOffer[]; aboveBudget: AboveBudgetOffer[] }>>({ status: 'loading' })
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const gate = useRef(createSubmitGate())

  useEffect(() => {
    let cancelled = false
    const read = async () => {
      if (document.visibilityState !== 'visible') return
      const next = await toLoadState(() => apiGetOpenOffers())
      if (!cancelled) setState(next)
    }
    void read()
    document.addEventListener('visibilitychange', read)
    return () => { cancelled = true; document.removeEventListener('visibilitychange', read) }
  }, [attempt])

  async function take(id: string) {
    if (!gate.current.tryEnter()) return
    setBusy(true)
    setError(null)
    try {
      await apiAcceptOffer(id)
      router.push(`/lawyer-dashboard/documents/${id}`)
    } catch (err) {
      setError((err as Error)?.message || 'That did not work. Please try again.')
      setConfirming(null)
      setAttempt(a => a + 1) // taken or ended: show the list as it is now
    }
    gate.current.leave()
    setBusy(false)
  }

  async function answer(fn: () => Promise<void>) {
    if (!gate.current.tryEnter()) return
    setBusy(true)
    setError(null)
    try { await fn() } catch (err) { setError((err as Error)?.message || 'That did not work. Please try again.') }
    setConfirming(null)
    setAttempt(a => a + 1)
    gate.current.leave()
    setBusy(false)
  }

  const offers = state.status === 'ok' ? state.data.offers : []
  const above = state.status === 'ok' ? state.data.aboveBudget : []

  return (
    <div>
      {error && <p role="alert" className="mb-4 p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-sm text-red-300">{error}</p>}
      {state.status === 'loading' && <div className="h-20 bg-[#0E1220] border border-white/8 rounded-xl animate-pulse" aria-busy="true" />}
      {state.status === 'error' && (
        <div role="alert" className="p-5 rounded-xl bg-red-500/10 border border-red-500/25 text-sm text-red-200">
          We could not load available work ({state.message}). <button onClick={() => setAttempt(a => a + 1)} className="underline">Try again</button>
        </div>
      )}
      {state.status === 'ok' && offers.length + above.length === 0 && (
        <p className="text-center py-16 bg-[#0E1220] border border-white/8 rounded-2xl text-slate-500 text-sm">No work is open to you right now. You see orders only for the services you have switched on.</p>
      )}
      {offers.length > 0 && (
        <ul className="space-y-3">
          {offers.map(o => (
            <li key={o.id} className="bg-[#0E1220] border border-white/8 rounded-xl p-4">
              <p className="text-white font-medium text-sm">{o.serviceTitle}</p>
              <p className="text-slate-400 text-xs mt-1">The client paid {formatPaise(o.amountPaise)} · open until {formatWhen(o.expiresAt)}</p>
              {confirming === o.id ? (
                <div className="mt-3">
                  <p className="text-slate-300 text-sm mb-2">You take this order at your own listed price, not {formatPaise(o.amountPaise)}. Accepting it is a commitment to deliver.</p>
                  <div className="flex gap-2">
                    <button onClick={() => void take(o.id)} disabled={busy} className="px-4 py-2 rounded-xl bg-[#C9A227] text-[#0A0D14] text-sm font-bold disabled:opacity-50">{busy ? 'Accepting…' : 'Yes, accept'}</button>
                    <button onClick={() => setConfirming(null)} disabled={busy} className="px-4 py-2 rounded-xl border border-white/15 text-slate-200 text-sm">Not now</button>
                  </div>
                </div>
              ) : (
                <button onClick={() => setConfirming(o.id)} className="mt-3 px-4 py-2 rounded-xl border border-[#C9A227]/50 text-[#C9A227] text-sm font-semibold">Take it at my listed price</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {above.length > 0 && (
        <>
          <h2 className="text-white font-semibold text-sm mt-8 mb-1">Priced above what the client paid</h2>
          <p className="text-slate-400 text-sm mb-3">Ask the client for the difference up to your listed price. If they pay it, the order is yours. Another lawyer can still take it before that.</p>
          <ul className="space-y-3">
            {above.map(o => (
              <li key={o.id} className="bg-[#0E1220] border border-white/8 rounded-xl p-4">
                <p className="text-white font-medium text-sm">{o.serviceTitle}</p>
                <p className="text-slate-400 text-xs mt-1">The client paid {formatPaise(o.amountPaise)} · your price {formatPaise(o.yourPricePaise)} · open until {formatWhen(o.expiresAt)}</p>
                {o.requestId ? (
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <p className="text-amber-300 text-sm">You asked for {formatPaise(o.extraPaise)} extra. Waiting for the client.</p>
                    <button onClick={() => void answer(() => apiWithdrawAsk(o.id))} disabled={busy} className="px-3 py-1.5 rounded-xl border border-white/15 text-slate-200 text-sm disabled:opacity-50">Withdraw</button>
                  </div>
                ) : confirming === o.id ? (
                  <div className="mt-3">
                    <p className="text-slate-300 text-sm mb-2">If the client pays the {formatPaise(o.extraPaise)}, the order is yours at once and you commit to deliver it.</p>
                    <div className="flex gap-2">
                      <button onClick={() => void answer(() => apiAskForDifference(o.id))} disabled={busy} className="px-4 py-2 rounded-xl bg-[#C9A227] text-[#0A0D14] text-sm font-bold disabled:opacity-50">{busy ? 'Asking…' : 'Yes, ask the client'}</button>
                      <button onClick={() => setConfirming(null)} disabled={busy} className="px-4 py-2 rounded-xl border border-white/15 text-slate-200 text-sm">Not now</button>
                    </div>
                  </div>
                ) : (
                  <button onClick={() => setConfirming(o.id)} className="mt-3 px-4 py-2 rounded-xl border border-[#C9A227]/50 text-[#C9A227] text-sm font-semibold">Ask for {formatPaise(o.extraPaise)} extra</button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
