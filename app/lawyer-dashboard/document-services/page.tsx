'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { apiGetConfig, apiGetOfferings, apiPutOffering, type AppConfig, type DocumentOffering } from '@/lib/orders'
import {
  createSubmitGate, DEFAULT_MIN_OFFERING_PAISE, formatPaise, parseRupeesToPaise, takeHomePreviewPaise,
  toLoadState, validateOfferingPrice, validateTurnaround, type LoadState,
} from '@/lib/orderLogic'

/**
 * Document services — which documents this lawyer offers, at what price and
 * turnaround. The price is the lawyer's own (minimum from the server, ₹99); the
 * government fee is paid by the client separately and is never part of it.
 *
 * The "you will receive" line is a preview computed from the server's published
 * fee rate while typing. Once saved, the server's own sentence replaces it, so
 * what stays on screen is always the server's figure.
 */

interface Draft { enabled: boolean; price: string; days: string }

function toDraft(o: DocumentOffering): Draft {
  return {
    enabled: o.enabled,
    price: o.pricePaise != null ? String(o.pricePaise / 100) : '',
    days: o.turnaroundDays != null ? String(o.turnaroundDays) : '',
  }
}

export default function DocumentServicesPage() {
  const [state, setState] = useState<LoadState<DocumentOffering[]>>({ status: 'loading' })
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})

  const [attempt, setAttempt] = useState(0)
  const load = useCallback(() => { setState({ status: 'loading' }); setAttempt(a => a + 1) }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const [offerings, cfg] = await Promise.all([
        toLoadState(() => apiGetOfferings()),
        toLoadState(() => apiGetConfig()),
      ])
      if (cancelled) return
      if (cfg.status === 'ok') setConfig(cfg.data)
      if (offerings.status === 'ok') {
        setDrafts(Object.fromEntries(offerings.data.map(o => [o.slug, toDraft(o)])))
      }
      setState(offerings)
    })()
    return () => { cancelled = true }
  }, [attempt])

  const minPaise = config?.document_min_price_paise ?? DEFAULT_MIN_OFFERING_PAISE
  const feeRate = config?.platform_fee_rate ?? null

  function replaceOffering(updated: DocumentOffering) {
    setState(s => (s.status === 'ok' ? { status: 'ok', data: s.data.map(o => (o.slug === updated.slug ? updated : o)) } : s))
    setDrafts(d => ({ ...d, [updated.slug]: toDraft(updated) }))
  }

  return (
    <div className="p-6 lg:p-8 max-w-4xl">
      <div className="mb-8">
        <h1 className="text-white text-2xl font-bold">Document services</h1>
        <p className="text-slate-400 text-sm mt-1">
          Choose which documents you offer and set your own price. Clients see your price and turnaround, then order directly from you.
          The government fee is paid by the client separately — never include it in your price.
        </p>
      </div>

      {state.status === 'loading' && (
        <div className="space-y-4" aria-busy="true">{[1, 2, 3].map(i => <div key={i} className="h-40 bg-[#0E1220] border border-white/8 rounded-2xl animate-pulse" />)}</div>
      )}

      {state.status === 'error' && (
        <div role="alert" className="p-6 rounded-2xl bg-red-500/10 border border-red-500/25 text-center">
          <p className="text-red-200 font-semibold mb-1">We could not load your services.</p>
          <p className="text-red-300/80 text-sm mb-4">{state.message}</p>
          <button onClick={load} className="px-5 py-2.5 rounded-xl bg-[#C9A227] text-[#0A0D14] text-sm font-bold">Try again</button>
        </div>
      )}

      {state.status === 'ok' && (
        <>
          <p className="text-slate-500 text-xs mb-4">
            Minimum price {formatPaise(minPaise)}. Turnaround is the number of days you need, from 1 to 60. A service you switch off disappears from the client list straight away; orders already placed are unaffected.
            {' '}Orders you receive are in <Link href="/lawyer-dashboard/documents" className="text-[#C9A227] underline">Document orders</Link>.
          </p>
          <div className="space-y-4">
            {state.data.map(o => (
              <ServiceCard
                key={o.slug}
                offering={o}
                draft={drafts[o.slug] ?? toDraft(o)}
                onDraft={d => setDrafts(prev => ({ ...prev, [o.slug]: d }))}
                minPaise={minPaise}
                feeRate={feeRate}
                onSaved={replaceOffering}
              />
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function ServiceCard({
  offering, draft, onDraft, minPaise, feeRate, onSaved,
}: {
  offering: DocumentOffering
  draft: Draft
  onDraft: (d: Draft) => void
  minPaise: number
  feeRate: number | null
  onSaved: (o: DocumentOffering) => void
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const gate = useRef(createSubmitGate())

  const pricePaise = parseRupeesToPaise(draft.price)
  const days = draft.days.trim() === '' ? null : Number(draft.days)
  const priceError = draft.price.trim() === '' ? null : validateOfferingPrice(pricePaise, minPaise)
  const daysError = draft.days.trim() === '' ? null : validateTurnaround(days)

  const saved0 = toDraft(offering)
  const dirty = draft.enabled !== saved0.enabled || draft.price.trim() !== saved0.price || draft.days.trim() !== saved0.days

  // Switching a service ON needs a valid price and turnaround. Switching it OFF
  // never does, so a lawyer can always take a service down.
  const needsPrice = draft.enabled && (pricePaise === null || validateOfferingPrice(pricePaise, minPaise) !== null)
  const needsDays = draft.enabled && validateTurnaround(days) !== null

  const preview = pricePaise !== null && feeRate !== null && validateOfferingPrice(pricePaise, minPaise) === null
    ? takeHomePreviewPaise(pricePaise, feeRate)
    : null
  const feePct = feeRate !== null ? Math.round(feeRate * 100) : null

  async function save() {
    setSaved(false)
    setError(null)
    if (draft.enabled) {
      const pe = validateOfferingPrice(pricePaise, minPaise)
      const de = validateTurnaround(days)
      if (pe || de) { setError(pe ?? de); return }
    }
    if (!gate.current.tryEnter()) return
    setSaving(true)
    try {
      const body: { enabled: boolean; pricePaise?: number; turnaroundDays?: number } = { enabled: draft.enabled }
      // Send whatever valid values are in the boxes so a switched-off service
      // keeps its price for next time.
      if (pricePaise !== null && validateOfferingPrice(pricePaise, minPaise) === null) body.pricePaise = pricePaise
      if (days !== null && validateTurnaround(days) === null) body.turnaroundDays = days
      onSaved(await apiPutOffering(offering.slug, body))
      setSaved(true)
    } catch (err) {
      setError((err as Error)?.message || 'Could not save. Please try again.')
    } finally {
      gate.current.leave()
      setSaving(false)
    }
  }

  return (
    <div className="bg-[#0E1220] border border-white/8 rounded-2xl p-5 sm:p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-white font-semibold">{offering.title}</h2>
          {offering.govtDutyNote && <p className="text-slate-500 text-xs mt-1">Government fee (client pays separately): {offering.govtDutyNote}</p>}
        </div>
        <button
          type="button" role="switch" aria-checked={draft.enabled}
          aria-label={`Offer ${offering.title}`}
          onClick={() => { setSaved(false); onDraft({ ...draft, enabled: !draft.enabled }) }}
          disabled={saving}
          className={`relative w-11 h-6 rounded-full shrink-0 mt-0.5 transition-colors duration-300 ${draft.enabled ? 'bg-[#C9A227]' : 'bg-slate-700'} focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A227] disabled:opacity-60`}
        >
          <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform duration-300 ${draft.enabled ? 'translate-x-5' : ''}`} />
        </button>
      </div>

      <p className={`text-xs mt-2 ${draft.enabled ? 'text-emerald-400' : 'text-slate-500'}`}>
        {draft.enabled ? (dirty ? 'Will be offered once you save' : 'Offered to clients') : (dirty ? 'Will be switched off once you save' : 'Not offered')}
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
        <div>
          <label htmlFor={`price-${offering.slug}`} className="block text-xs font-semibold text-slate-400 uppercase tracking-wide mb-1.5">Your price (₹)</label>
          <div className="relative">
            <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm">₹</span>
            <input
              id={`price-${offering.slug}`} inputMode="decimal" value={draft.price} disabled={saving}
              onChange={e => { setSaved(false); onDraft({ ...draft, price: e.target.value }) }}
              placeholder={String(minPaise / 100)}
              className={`w-full h-10 pl-8 pr-3.5 rounded-lg bg-white/5 border text-white text-sm placeholder:text-slate-600 focus:outline-none focus:border-[#C9A227]/60 ${priceError || (needsPrice && draft.enabled && draft.price.trim() === '') ? 'border-red-500/50' : 'border-white/10'}`}
            />
          </div>
          {priceError && <p className="text-red-400 text-xs mt-1">{priceError}</p>}
        </div>
        <div>
          <label htmlFor={`days-${offering.slug}`} className="block text-xs font-semibold text-slate-400 uppercase tracking-wide mb-1.5">Turnaround (days)</label>
          <input
            id={`days-${offering.slug}`} inputMode="numeric" value={draft.days} disabled={saving}
            onChange={e => { setSaved(false); onDraft({ ...draft, days: e.target.value }) }}
            placeholder="e.g. 3"
            className={`w-full h-10 px-3.5 rounded-lg bg-white/5 border text-white text-sm placeholder:text-slate-600 focus:outline-none focus:border-[#C9A227]/60 ${daysError ? 'border-red-500/50' : 'border-white/10'}`}
          />
          {daysError && <p className="text-red-400 text-xs mt-1">{daysError}</p>}
        </div>
      </div>

      {/* Take-home: live preview while typing, the server's sentence once saved. */}
      <div className="mt-4 text-sm">
        {preview !== null && feePct !== null ? (
          <p className="text-slate-300">
            You will receive <strong className="text-white">{formatPaise(preview)}</strong> after the {feePct}% platform fee, before TDS.
            <span className="text-slate-500"> TDS is deducted at payout.</span>
          </p>
        ) : pricePaise !== null && feeRate === null ? (
          <p className="text-slate-500 text-xs">We could not load the current fee, so no estimate is shown. Save to see exactly what you will receive.</p>
        ) : null}
        {!dirty && offering.takeHome && <p className="text-slate-400 text-xs mt-1">{offering.takeHome}</p>}
      </div>

      {error && <p role="alert" className="mt-3 text-sm text-red-300 bg-red-500/10 border border-red-500/25 rounded-lg px-3 py-2">{error}</p>}

      <div className="mt-4 flex items-center gap-3">
        <button
          onClick={() => void save()}
          disabled={saving || !dirty || (draft.enabled && (needsPrice || needsDays))}
          className="px-5 py-2 rounded-xl bg-[#C9A227] hover:bg-[#D4B840] text-[#0A0D14] text-sm font-bold transition-all disabled:opacity-40"
        >{saving ? 'Saving…' : 'Save'}</button>
        {draft.enabled && (needsPrice || needsDays) && <span className="text-xs text-slate-500">Enter a valid price and turnaround to offer this service.</span>}
        {saved && !dirty && <span className="text-xs text-emerald-400">Saved</span>}
      </div>
    </div>
  )
}
