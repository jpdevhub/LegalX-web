'use client'

import { useState } from 'react'
import { apiRevealChat, type RevealedMessage } from '@/lib/adminReviews'
import { formatDateTime } from '@/components/admin/AdminUI'

/**
 * The order chat with hidden contact details shown. Asks why first: the reason
 * goes into the audit log with every read.
 */
export function ChatReveal({ orderId }: { orderId: string }) {
  const [reason, setReason] = useState('')
  const [messages, setMessages] = useState<RevealedMessage[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function reveal() {
    setBusy(true)
    setError(null)
    try { setMessages((await apiRevealChat(orderId, reason)).messages) }
    catch (err) { setError((err as Error)?.message || 'Could not open the chat.') }
    setBusy(false)
  }

  if (messages === null) {
    return (
      <div className="space-y-2">
        <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wide">Read the order chat</label>
        <input value={reason} onChange={e => setReason(e.target.value)} maxLength={500} placeholder="Why you need to read it (recorded in the audit log)" aria-label="Reason for reading the chat"
          className="w-full h-10 px-3 rounded-lg bg-white/8 border border-white/15 text-white text-sm focus:outline-none focus:border-[#C9A227]/60" />
        <button onClick={() => void reveal()} disabled={busy || reason.trim().length < 5} className="px-4 py-2 rounded-lg border border-white/15 bg-white/5 text-slate-200 text-sm font-semibold disabled:opacity-50">
          {busy ? 'Opening…' : 'Reveal chat'}
        </button>
        {error && <p role="alert" className="text-xs text-rose-400">{error}</p>}
      </div>
    )
  }

  return (
    <div>
      <div className="flex justify-between mb-2">
        <p className="text-xs font-semibold text-slate-300 uppercase tracking-wide">Order chat (read only)</p>
        <button onClick={() => { setMessages(null); setReason('') }} className="text-xs text-slate-400 underline">Close</button>
      </div>
      <ul className="max-h-[320px] overflow-y-auto space-y-2 rounded-lg bg-black/30 p-3">
        {messages.length === 0 && <li className="text-xs text-slate-500">No messages.</li>}
        {messages.map(m => (
          <li key={m.id} className="text-sm text-slate-200">
            <span className="text-[11px] text-slate-500">{m.senderRole} · {formatDateTime(m.createdAt)}</span>
            {(m.original ?? m.body) && <p className="whitespace-pre-wrap break-words">{m.original ?? m.body}</p>}
            {m.original && <p className="text-[11px] text-amber-400">Shown to the other side as: {m.body}</p>}
            {m.attachment && (m.attachment.url
              ? <a href={m.attachment.url} target="_blank" rel="noopener noreferrer" className="underline text-[#C9A227]">{m.attachment.name}</a>
              : <span>{m.attachment.name}</span>)}
          </li>
        ))}
      </ul>
    </div>
  )
}
