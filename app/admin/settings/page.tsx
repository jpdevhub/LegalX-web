'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiGetSettings, apiPutSettings } from '@/lib/adminReviews'
import { toLoadState, type LoadState } from '@/lib/orderLogic'
import { settingChanges } from '@/lib/orderRoomLogic'
import { ErrorState, SkeletonRows } from '@/components/admin/AdminUI'

const HELP: Record<string, string> = {
  order_call_free_minutes: 'Free call minutes per order (new orders only)',
  addon_min_paise: 'Smallest add-on, in paise (100 = ₹1)',
  max_revisions: 'Revisions a client may ask for',
  accept_window_hours: 'Hours a lawyer has to accept',
  open_offer_hours: 'Hours an order stays open to other lawyers',
  auto_accept_days: 'Days of client silence before a delivered document counts as accepted',
  refund_choice_hours: 'Hours a client has to choose wallet or bank when no lawyer takes the order',
  platform_fee_rate: 'Platform fee as a fraction, 0.2 = 20% (new orders only)',
  chat_max_per_minute: 'Messages (and uploads) per person per minute',
  document_min_price_paise: 'Smallest document price, in paise',
  deliverable_max_mb: 'Largest delivered file, in MB',
  mask_flag_threshold: 'Contact-sharing attempts before admins are alerted',
}

type Loaded = { settings: Record<string, number>; defaults: Record<string, number> }

export default function AdminSettingsPage() {
  const [state, setState] = useState<LoadState<Loaded>>({ status: 'loading' })
  const [edited, setEdited] = useState<Record<string, string>>({})
  const [pending, setPending] = useState<Record<string, number> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => { setState({ status: 'loading' }); setAttempt(a => a + 1) }, [])

  useEffect(() => {
    let cancelled = false
    toLoadState(() => apiGetSettings()).then(next => {
      if (cancelled) return
      setState(next)
      if (next.status === 'ok') setEdited(Object.fromEntries(Object.entries(next.data.settings).map(([k, v]) => [k, String(v)])))
    })
    return () => { cancelled = true }
  }, [attempt])

  if (state.status === 'loading') return <SkeletonRows rows={8} />
  if (state.status === 'error') return <ErrorState message={state.message} onRetry={reload} />
  const { settings, defaults } = state.data

  function review() {
    setError(null)
    setSaved(false)
    const out = settingChanges(settings, edited)
    if (!out.ok) { setError(`${out.key} needs a number.`); return }
    if (!Object.keys(out.changes).length) { setError('Nothing has changed.'); return }
    setPending(out.changes)
  }

  async function save() {
    if (!pending) return
    setBusy(true)
    try {
      await apiPutSettings(pending)
      setPending(null)
      setSaved(true)
      reload()
    } catch (err) {
      setPending(null)
      setError((err as Error)?.message || 'Could not save.')
    }
    setBusy(false)
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold text-white mb-1.5">Settings</h1>
        <p className="text-sm text-slate-400">Business numbers. Changes apply at once and are recorded in the audit log.</p>
      </div>
      <div className="space-y-3">
        {Object.keys(settings).map(key => (
          <label key={key} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white/[0.03] border border-white/8 p-4">
            <span>
              <span className="block text-sm text-white">{HELP[key] ?? key}</span>
              <span className="block text-xs text-slate-500">{key} · default {defaults[key]}</span>
            </span>
            <input type="number" step="any" value={edited[key] ?? ''} disabled={busy || pending !== null}
              onChange={e => { setSaved(false); setEdited(v => ({ ...v, [key]: e.target.value })) }}
              className="w-32 h-10 px-3 rounded-lg bg-white/8 border border-white/15 text-white text-sm" />
          </label>
        ))}
      </div>
      {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
      {saved && <p role="status" className="text-sm text-emerald-400">Saved.</p>}
      {pending ? (
        <div className="rounded-xl border border-[#C9A227]/30 p-4 space-y-3">
          <ul className="text-sm text-slate-200">{Object.entries(pending).map(([k, v]) => <li key={k}>{k}: {settings[k]} → <strong>{v}</strong></li>)}</ul>
          <div className="flex gap-2">
            <button onClick={() => void save()} disabled={busy} className="px-4 py-2 rounded-lg bg-[#C9A227] text-[#0A0D14] font-bold text-sm disabled:opacity-50">{busy ? 'Saving…' : 'Confirm changes'}</button>
            <button onClick={() => setPending(null)} disabled={busy} className="px-4 py-2 rounded-lg border border-white/15 text-slate-200 text-sm">Back</button>
          </div>
        </div>
      ) : (
        <button onClick={review} className="px-5 h-11 rounded-lg bg-[#C9A227] text-[#0A0D14] font-bold text-sm">Review changes</button>
      )}
    </div>
  )
}
