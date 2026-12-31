'use client'

import { useState } from 'react'
import { apiGetFiling, apiPutFiling } from '@/lib/orderRoom'
import { filingToRows, rowsToFiling, type FilingRow } from '@/lib/orderRoomLogic'
import { formatWhen } from '@/components/sections/orders/OrderBits'
import { body, card, errorText, field, heading, message, primary, secondary, small } from './ui'

/**
 * Details needed to file the document. Never shown to the client. Loaded only
 * when opened, since every read is audited.
 */
export function FilingDetails({ orderId }: { orderId: string }) {
  const [rows, setRows] = useState<FilingRow[] | null>(null)
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  async function open() {
    setBusy(true)
    setError(null)
    try {
      const res = await apiGetFiling(orderId)
      setRows([...filingToRows(res.filingDetails), { name: '', value: '' }])
      setUpdatedAt(res.updatedAt)
    } catch (err) { setError(message(err)) }
    setBusy(false)
  }

  async function save() {
    const out = rowsToFiling(rows ?? [])
    if (!out.ok) { setError(out.message); return }
    setBusy(true)
    setError(null)
    try { await apiPutFiling(orderId, out.data); setSaved(true) } catch (err) { setError(message(err)) }
    setBusy(false)
  }

  const set = (i: number, patch: Partial<FilingRow>) => { setSaved(false); setRows(r => r!.map((row, n) => (n === i ? { ...row, ...patch } : row))) }

  return (
    <section className={card} aria-label="Filing details">
      <h2 className={heading}>Filing details</h2>
      <p className={`${body} mb-3`}>Only you and LegalX admins can see these. The client cannot. Every read and change is recorded.</p>
      {error && <p role="alert" className={`${errorText} mb-3`}>{error}</p>}
      {rows === null ? (
        <button onClick={() => void open()} disabled={busy} className={secondary}>{busy ? 'Opening…' : 'Open filing details'}</button>
      ) : (
        <div className="space-y-2">
          {updatedAt && <p className={small}>Last saved {formatWhen(updatedAt)}</p>}
          {rows.map((row, i) => (
            <div key={i} className="flex gap-2">
              <input value={row.name} onChange={e => set(i, { name: e.target.value })} maxLength={64} placeholder="Field, e.g. PAN" aria-label={`Field ${i + 1} name`} className={field} />
              <input value={row.value} onChange={e => set(i, { value: e.target.value })} maxLength={2000} placeholder="Value" aria-label={`Field ${i + 1} value`} className={field} />
              <button onClick={() => { setSaved(false); setRows(r => r!.filter((_, n) => n !== i)) }} aria-label={`Remove field ${i + 1}`} className={secondary}>×</button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2 items-center">
            <button onClick={() => setRows(r => [...r!, { name: '', value: '' }])} className={secondary}>Add field</button>
            <button onClick={() => void save()} disabled={busy} className={primary}>{busy ? 'Saving…' : 'Save'}</button>
            {saved && <span role="status" className="text-body-sm text-emerald-700 dark:text-emerald-300">Saved.</span>}
          </div>
        </div>
      )}
    </section>
  )
}
