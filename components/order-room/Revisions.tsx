'use client'

import { useState } from 'react'
import { apiReplyRevision, apiRequestReview, apiReviseChoice, type Revision, type Room } from '@/lib/orderRoom'
import { furtherText } from '@/lib/orderRoomLogic'
import { formatWhen } from '@/components/sections/orders/OrderBits'
import { QuoteForm } from './QuoteForm'
import { body, card, errorText, field, heading, message, primary, secondary, small } from './ui'

const OUTCOME: Record<string, string> = {
  redelivered: 'A corrected document was delivered',
  superseded: 'Replaced by a newer request',
  approved: 'Approved',
  free_revision: 'A free revision was ordered',
  refund: 'Refunded',
  closed: 'Closed',
  refused: 'The lawyer did not take up this revision',
}

/** What the client asked to change, what the lawyer answered, and the admin review. */
export function Revisions({ orderId, room, onChanged }: { orderId: string; room: Room; onChanged: () => void }) {
  const [reply, setReply] = useState('')
  const [correct, setCorrect] = useState<boolean | null>(null)
  const [reviewNote, setReviewNote] = useState('')
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** A choice that cannot be taken back, waiting for a second press. */
  const [choosing, setChoosing] = useState<'free' | 'refuse' | null>(null)

  async function run(fn: () => Promise<void>): Promise<boolean> {
    if (busy) return false
    let ok = false
    setBusy(true)
    setError(null)
    try { await fn(); ok = true } catch (err) { setError(message(err)) }
    onChanged()
    setBusy(false)
    return ok
  }

  const canReply = room.actions.replyToRevision === true
  const canReview = room.actions.requestReview === true
  const further = room.furtherRevision ?? null
  // An agreed further revision is owed as a new file, so "the document is correct" is no answer to it.
  const agreed = room.revisions.some(r => r.status !== 'resolved' && !!r.agreedAs)
  const canSend = !!reply.trim() && (agreed || correct !== null)
  if (!room.revisions.length && !room.underReview) return <div id="revision" />

  return (
    <section id="revision" className={card} aria-label="Revision requests">
      <h2 className={heading}>Revision requests</h2>
      {room.underReview && (
        <p role="status" className="text-body-sm text-amber-700 dark:text-amber-400 mb-3">
          Our team is reviewing this order and will decide. Chat and calls still work; other actions are paused.
        </p>
      )}
      {further && (
        <div className="rounded-lg border border-amber-300 dark:border-amber-700 p-3 mb-3">
          <p className="font-semibold text-ink dark:text-white">Revision past the free ones</p>
          <p className={body}>{furtherText(room.role, further.quote).text}</p>
          {further.quote?.status === 'quoted' && room.role === 'client' && <a href="#addons" className={`${body} underline font-semibold`}>See the price</a>}
          {(room.actions.reviseFree || room.actions.refuseRevision) && (
            <div className="flex flex-wrap gap-2 mt-2">
              {choosing === null ? <>
                {room.actions.reviseFree && <button onClick={() => setChoosing('free')} disabled={busy} className={primary}>Do it free</button>}
                {room.actions.refuseRevision && <button onClick={() => setChoosing('refuse')} disabled={busy} className={secondary}>Refuse</button>}
              </> : <>
                <p className={`${body} w-full`}>{choosing === 'free' ? 'You will deliver this revision at no charge.' : 'The client is told you will not do this revision. They can still approve the document or report a problem.'}</p>
                <button onClick={() => void run(async () => { await apiReviseChoice(orderId, { choice: choosing }); setChoosing(null) })} disabled={busy} className={primary}>{choosing === 'free' ? 'Yes, do it free' : 'Yes, refuse'}</button>
                <button onClick={() => setChoosing(null)} disabled={busy} className={secondary}>Go back</button>
              </>}
            </div>
          )}
          {room.actions.quoteRevision && choosing === null && (
            <div className="mt-3">
              <p className="font-semibold text-ink dark:text-white">Or send a price</p>
              <QuoteForm kind="revision" maxPaise={further.maxPaise} busy={busy} onSend={q => run(() => apiReviseChoice(orderId, { choice: 'quote', ...q }))} />
            </div>
          )}
        </div>
      )}

      <ul className="space-y-3">
        {room.revisions.map((r: Revision) => (
          <li key={r.id} className="rounded-lg bg-surface-soft dark:bg-white/5 p-3">
            <p className={small}>{r.orderedByAdmin ? 'Ordered by our team' : 'Requested'} · {formatWhen(r.createdAt)}{r.agreedAs ? ` · ${r.agreedAs === 'free' ? 'Being done free' : 'Paid for'}` : ''}</p>
            <p className={`${body} whitespace-pre-wrap`}>{r.note || 'No note.'}</p>
            {r.reply && (
              <p className={`${body} whitespace-pre-wrap mt-2`}>
                <strong className="text-ink dark:text-white">Lawyer’s reply{r.documentCorrect ? ' (says the document is correct)' : ''}:</strong> {r.reply}
              </p>
            )}
            {r.status === 'in_review' && <p className={small}>Sent for review {formatWhen(r.reviewRequestedAt)}{r.reviewNote ? ` — “${r.reviewNote}”` : ''}</p>}
            {r.status === 'resolved' && r.outcome && <p className={small}>{OUTCOME[r.outcome] ?? r.outcome}{r.decisionNote ? ` — ${r.decisionNote}` : ''}</p>}
          </li>
        ))}
      </ul>

      {error && <p role="alert" className={`${errorText} mt-3`}>{error}</p>}

      {canReply && (
        <div className="mt-4 space-y-2">
          <p className="font-semibold text-ink dark:text-white">Reply to the client</p>
          <textarea value={reply} onChange={e => setReply(e.target.value)} maxLength={2000} rows={3} aria-label="Your reply" className={field} />
          {!agreed && <><label className={`${body} flex gap-2`}><input type="radio" name="correct" checked={correct === true} onChange={() => setCorrect(true)} /> The delivered document is correct (send it back to the client to review)</label>
          <label className={`${body} flex gap-2`}><input type="radio" name="correct" checked={correct === false} onChange={() => setCorrect(false)} /> Just a reply — I am still working on it</label></>}
          <button
            onClick={() => void run(async () => { await apiReplyRevision(orderId, reply, !agreed && correct === true); setReply(''); setCorrect(null) })}
            disabled={busy || !canSend}
            className={primary}
          >Send reply</button>
        </div>
      )}

      {canReview && (
        <div className="mt-4">
          {!asking ? (
            <button onClick={() => setAsking(true)} className={secondary}>Ask LegalX to review this</button>
          ) : (
            <div className="space-y-2">
              <p className={body}>Our team will look at your request and the lawyer’s reply, then decide. Other actions pause until then.</p>
              <textarea value={reviewNote} onChange={e => setReviewNote(e.target.value)} maxLength={2000} rows={3} aria-label="Why you want a review (optional)" placeholder="Why you want a review (optional)" className={field} />
              <div className="flex gap-2">
                <button onClick={() => void run(async () => { await apiRequestReview(orderId, reviewNote); setAsking(false) })} disabled={busy} className={primary}>Send for review</button>
                <button onClick={() => setAsking(false)} disabled={busy} className={secondary}>Not yet</button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
