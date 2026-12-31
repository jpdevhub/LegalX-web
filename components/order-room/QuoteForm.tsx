'use client'

import { useId, useRef, useState } from 'react'
import { formatPaise } from '@/lib/orderLogic'
import { checkQuote, reusableSendId, type Quote, type QuoteDraft, type SendAttempt } from '@/lib/orderRoomLogic'
import { newRequestId } from '@/lib/orders'
import { body, errorText, field, primary } from './ui'

const EMPTY: QuoteDraft = { title: '', amount: '', days: '', note: '' }

/** The price a lawyer sends: for extra work, or for a revision past the free ones. */
export function QuoteForm({ kind, maxPaise, busy, onSend }: {
  kind: 'addon' | 'revision'
  maxPaise: number
  busy: boolean
  /** Resolves true once the server has it. */
  onSend: (quote: Quote & { clientRequestId: string }) => Promise<boolean>
}) {
  const id = useId()
  const [draft, setDraft] = useState(EMPTY)
  const [error, setError] = useState<string | null>(null)
  // The same quote sent again after a lost answer keeps its id, so it is stored once.
  const attempt = useRef<SendAttempt | null>(null)
  const set = (key: keyof QuoteDraft) => (e: { target: { value: string } }) => setDraft(d => ({ ...d, [key]: e.target.value }))

  async function send() {
    const checked = checkQuote(kind, draft, maxPaise)
    if (!checked.ok) { setError(checked.message); return }
    setError(null)
    attempt.current = reusableSendId(attempt.current, JSON.stringify(checked.quote), newRequestId)
    if (await onSend({ ...checked.quote, clientRequestId: attempt.current.id })) {
      attempt.current = null
      setDraft(EMPTY)
    }
  }

  return (
    <div className="space-y-2 mt-2">
      {kind === 'addon' && (
        <label htmlFor={`${id}-title`} className={`${body} block`}>Name of the work
          <input id={`${id}-title`} value={draft.title} onChange={set('title')} maxLength={80} disabled={busy} className={field} />
        </label>
      )}
      <div className="grid grid-cols-2 gap-2">
        <label htmlFor={`${id}-amount`} className={`${body} block`}>Price in ₹ (up to {formatPaise(maxPaise)})
          <input id={`${id}-amount`} value={draft.amount} onChange={set('amount')} inputMode="decimal" disabled={busy} className={field} />
        </label>
        <label htmlFor={`${id}-days`} className={`${body} block`}>Days needed
          <input id={`${id}-days`} value={draft.days} onChange={set('days')} inputMode="numeric" disabled={busy} className={field} />
        </label>
      </div>
      <label htmlFor={`${id}-note`} className={`${body} block`}>{kind === 'addon' ? 'What it covers' : 'Note for the client (optional)'}
        <textarea id={`${id}-note`} value={draft.note} onChange={set('note')} maxLength={1000} rows={3} disabled={busy} className={field} />
      </label>
      {error && <p role="alert" className={errorText}>{error}</p>}
      <button onClick={() => void send()} disabled={busy} className={primary}>Send to the client</button>
    </div>
  )
}
