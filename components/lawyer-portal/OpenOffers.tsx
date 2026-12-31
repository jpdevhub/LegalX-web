'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { apiAcceptOffer, apiGetOpenOffers, type OpenOffer } from '@/lib/orders'
import { createSubmitGate, formatPaise, toLoadState, type LoadState } from '@/lib/orderLogic'
import { formatWhen } from '@/components/sections/orders/OrderBits'

/** Orders another lawyer could not take, open to anyone offering the service. */
export function OpenOffers() {
  const router = useRouter()
  const [state, setState] = useState<LoadState<OpenOffer[]>>({ status: 'loading' })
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

  return (
    <div>
      {error && <p role="alert" className="mb-4 p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-sm text-red-300">{error}</p>}
      {state.status === 'loading' && <div className="h-20 bg-[#0E1220] border border-white/8 rounded-xl animate-pulse" aria-busy="true" />}
      {state.status === 'error' && (
        <div role="alert" className="p-5 rounded-xl bg-red-500/10 border border-red-500/25 text-sm text-red-200">
          We could not load open offers ({state.message}). <button onClick={() => setAttempt(a => a + 1)} className="underline">Try again</button>
        </div>
      )}
      {state.status === 'ok' && state.data.length === 0 && (
        <p className="text-center py-16 bg-[#0E1220] border border-white/8 rounded-2xl text-slate-500 text-sm">No open offers right now.</p>
      )}
      {state.status === 'ok' && state.data.length > 0 && (
        <ul className="space-y-3">
          {state.data.map(o => (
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
    </div>
  )
}
