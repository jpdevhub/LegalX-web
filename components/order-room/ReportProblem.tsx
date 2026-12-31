'use client'

import { useState } from 'react'
import { apiReportProblem } from '@/lib/orderRoom'
import { body, card, errorText, field, heading, message, primary, secondary } from './ui'

/** Either side can ask LegalX to step in. It opens a dispute an admin decides. */
export function ReportProblem({ orderId, onChanged }: { orderId: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function send() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await apiReportProblem(orderId, reason)
      setSent(true)
      setOpen(false)
      setReason('')
      onChanged()
    } catch (err) { setError(message(err)) }
    setBusy(false)
  }

  return (
    <section className={card} aria-label="Report a problem">
      <h2 className={heading}>Something wrong?</h2>
      {sent && <p role="status" className="text-body-sm text-emerald-700 dark:text-emerald-300 mb-3">Sent. Our team will look at this order and reply.</p>}
      {!open ? (
        <button onClick={() => { setSent(false); setOpen(true) }} className={secondary}>Report a problem to LegalX</button>
      ) : (
        <div className="space-y-2">
          <p className={body}>Tell our team what happened. They can see this order and its history.</p>
          <textarea value={reason} onChange={e => setReason(e.target.value)} maxLength={2000} rows={4} disabled={busy} aria-label="What went wrong" className={field} />
          {error && <p role="alert" className={errorText}>{error}</p>}
          <div className="flex gap-2">
            <button onClick={() => void send()} disabled={busy || reason.trim().length < 5} className={primary}>{busy ? 'Sending…' : 'Send report'}</button>
            <button onClick={() => setOpen(false)} disabled={busy} className={secondary}>Not now</button>
          </div>
        </div>
      )}
    </section>
  )
}
