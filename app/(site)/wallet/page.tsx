'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  apiGetWallet, apiGetCoinPacks, apiCreateTopupOrder, apiVerifyTopup, openRazorpayCheckout, CheckoutCancelled,
  type CoinPack, type WalletSummary,
} from '@/lib/api'
import { bucketLine, customTopUp } from '@/lib/walletText'
import { useSessionCheck } from '@/hooks/useSessionCheck'
import { SessionUnavailable } from '@/components/ui/SessionUnavailable'

/**
 * The client's wallet: one total to spend, with a line saying what it is made of
 * and when the credits in it expire. The server decides what is spent first.
 * Packs and their bonus coins are the server's too.
 */

function rupees(paise: number): string {
  return `₹${(paise / 100).toFixed(2).replace(/\.00$/, '')}`
}

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  })
}

export default function WalletPage() {
  const router = useRouter()

  const [wallet, setWallet] = useState<WalletSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [packs, setPacks] = useState<CoinPack[]>([])
  const [packId, setPackId] = useState<string | null>(null)
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try { setWallet(await apiGetWallet()) }
    catch (err: unknown) { setError((err as Error)?.message || 'Could not load your wallet.') }
  }, [])

  const { session, retry } = useSessionCheck()

  useEffect(() => {
    if (session?.status === 'signed-out') router.replace('/login?redirect_to=/wallet')
    if (session?.status !== 'signed-in') return
    let cancelled = false
    ;(async () => {
      try {
        // Without the packs a hand-typed amount still works.
        const [w, p] = await Promise.all([apiGetWallet(), apiGetCoinPacks().catch(() => [])])
        if (cancelled) return
        setWallet(w)
        setPacks(p)
        setPackId((p.find(x => x.popular) ?? p[0])?.id ?? null)
      } catch (err: unknown) {
        if (!cancelled) setError((err as Error)?.message || 'Could not load your wallet.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [session, router])

  const pack = custom ? null : packs.find(p => p.id === packId) ?? null
  const typed = custom ? customTopUp(custom) : null
  const chosenPaise = pack ? pack.priceRupees * 100 : typed && 'rupees' in typed ? typed.rupees * 100 : null

  const topUp = async () => {
    if (chosenPaise === null || busy) return
    setBusy(true)
    setError(null)
    setDone(null)

    try {
      const order = await apiCreateTopupOrder(chosenPaise, undefined, pack?.id)

      await openRazorpayCheckout({
        keyId: order.keyId,
        orderId: order.orderId,
        amount: order.amount,
        currency: order.currency,
        description: 'Wallet top-up',
        onPaid: async r => {
          // The balance moves here, after the server checks the signature —
          // never on the browser saying the payment worked.
          await apiVerifyTopup({
            razorpayOrderId: r.razorpay_order_id,
            razorpayPaymentId: r.razorpay_payment_id,
            razorpaySignature: r.razorpay_signature,
          })
          setDone(`Added ${rupees(pack ? pack.totalCoins * 100 : chosenPaise)} to your wallet.`)
          await refresh()
        },
      })
    } catch (err: unknown) {
      // Closing the modal is a decision, not a fault — say nothing. A declined
      // card now arrives here with the gateway's own reason.
      if (!(err instanceof CheckoutCancelled)) {
        setError((err as Error)?.message || 'That top-up did not go through.')
      }
    } finally {
      setBusy(false)
    }
  }

  if (session?.status === 'unavailable') return <SessionUnavailable onRetry={retry} />

  if (loading) {
    return (
      <div className="min-h-screen bg-[#080B12] px-5 md:px-16 py-12">
        <div className="flex items-center gap-3 text-sm text-slate-400">
          <span className="w-4 h-4 border-2 border-white/15 border-t-[#C9A227] rounded-full animate-spin" />
          Loading your wallet…
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-[#080B12] px-5 md:px-16 py-12">
      <div className="max-w-2xl">
        <h1 className="text-2xl md:text-3xl font-bold text-white">Wallet</h1>
        <p className="text-sm text-slate-400 mt-1.5">
          Add money once and consult as often as you like. Charged by the minute, only for
          time actually used.
        </p>

        {wallet?.testMode && (
          <div className="mt-5 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/25">
            <p className="text-xs text-amber-200/90 leading-relaxed">
              <span className="font-semibold text-amber-300">Test mode.</span> Payments run
              against Razorpay&rsquo;s test keys, so no real money moves. Use card
              <span className="font-mono"> 4111 1111 1111 1111</span>, any future expiry and
              any CVV.
            </p>
          </div>
        )}

        <div className="mt-6 p-5 rounded-xl bg-[#0E1220] border border-white/8">
          <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Available to spend</p>
          <p className="text-3xl font-bold text-white mt-1 tabular-nums">{wallet ? rupees(wallet.spendablePaise) : '—'}</p>
          {wallet?.buckets && bucketLine(wallet.buckets) && (
            <p className="text-xs text-slate-400 mt-2">{bucketLine(wallet.buckets)}</p>
          )}
          <p className="text-[11px] text-slate-500 mt-2">
            Welcome and bonus credit is spent first. Coins are for LegalX services and are not paid out to a bank or card.
          </p>
        </div>

        {/* Top up */}
        <div className="mt-8 p-5 rounded-xl bg-[#0E1220] border border-white/8">
          <h2 className="text-sm font-semibold text-white mb-3">Add money</h2>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2" role="group" aria-label="Coin packs">
            {packs.map(p => {
              const on = pack?.id === p.id
              return (
                <button
                  key={p.id}
                  onClick={() => { setPackId(p.id); setCustom('') }}
                  aria-pressed={on}
                  className={`p-3 rounded-lg border text-left transition-colors ${
                    on ? 'bg-[#C9A227] border-[#C9A227] text-[#0A0D14]' : 'bg-white/[0.04] border-white/12 text-slate-200 hover:border-white/25'
                  }`}
                >
                  <span className="block text-base font-bold tabular-nums">₹{p.priceRupees.toLocaleString('en-IN')}</span>
                  <span className={`block text-xs ${on ? '' : 'text-slate-400'}`}>
                    {p.totalCoins.toLocaleString('en-IN')} coins{p.bonusCoins > 0 ? ` (+${p.bonusCoins.toLocaleString('en-IN')})` : ''}
                  </span>
                  {(p.popular || p.bestValue) && (
                    <span className={`block mt-1 text-[11px] font-semibold ${on ? '' : 'text-[#D4AF37]'}`}>{p.popular ? 'Popular' : 'Best Value'}</span>
                  )}
                </button>
              )
            })}
          </div>

          <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wide mt-4 mb-1.5" htmlFor="custom-amount">
            Another amount, without bonus coins
          </label>
          <div className="relative">
            <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm">₹</span>
            <input
              id="custom-amount"
              inputMode="numeric"
              value={custom}
              onChange={e => setCustom(e.target.value)}
              placeholder="100 to 1,00,000"
              className="w-full h-11 pl-8 pr-3.5 rounded-lg bg-white/[0.06] border border-white/12 text-white text-sm placeholder:text-slate-600 focus:outline-none focus:border-[#C9A227]/60"
            />
          </div>
          {typed && 'error' in typed && <p className="text-xs text-amber-400 mt-1.5">{typed.error}</p>}

          {error && <p className="text-xs text-red-400 mt-3">{error}</p>}
          {done && <p className="text-xs text-emerald-400 mt-3">{done}</p>}

          <button
            onClick={topUp}
            disabled={chosenPaise === null || busy}
            className="w-full h-12 mt-4 rounded-xl bg-[#C9A227] hover:bg-[#E5C050] text-[#0A0D14] font-bold text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {busy ? 'Opening checkout…' : chosenPaise === null ? 'Choose an amount' : `Pay ${rupees(chosenPaise)}`}
          </button>

          <p className="text-[11px] text-slate-600 mt-2.5 text-center">
            Card details go straight to Razorpay. They never reach LegalX.
          </p>
        </div>

        {/* History */}
        <h2 className="text-sm font-semibold text-white mt-8 mb-3">Recent activity</h2>
        {!wallet?.transactions.length ? (
          <p className="text-sm text-slate-500 py-6">
            Nothing yet. Top-ups and consultation charges will appear here.
          </p>
        ) : (
          <ul className="space-y-2">
            {wallet.transactions.map(t => (
              <li
                key={t.id}
                className="flex items-center gap-3 p-3.5 rounded-xl bg-white/[0.02] border border-white/8"
              >
                <span
                  className={`w-8 h-8 rounded-lg grid place-items-center shrink-0 ${
                    t.type === 'credit' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-white/[0.06] text-slate-400'
                  }`}
                >
                  {t.type === 'credit' ? '+' : '−'}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-white truncate">
                    {t.note || (t.reference_type === 'consultation' ? 'Consultation' : 'Top-up')}
                  </span>
                  <span className="block text-[11px] text-slate-500">{when(t.created_at)}</span>
                </span>
                <span className="text-right shrink-0">
                  <span className={`block text-sm font-semibold tabular-nums ${t.type === 'credit' ? 'text-emerald-400' : 'text-slate-200'}`}>
                    {t.type === 'credit' ? '+' : '−'}₹{Number(t.amount).toFixed(2).replace(/\.00$/, '')}
                  </span>
                  <span className="block text-[11px] text-slate-600 tabular-nums">
                    ₹{Number(t.balance_after).toFixed(2).replace(/\.00$/, '')} left
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}

        <Link
          href="/talk-to-lawyer"
          className="inline-block mt-8 text-sm text-[#C9A227] hover:text-white transition-colors"
        >
          ← Find a lawyer
        </Link>
      </div>
    </div>
  )
}
