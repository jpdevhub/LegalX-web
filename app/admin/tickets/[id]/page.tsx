'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { ApiError, apiCloseAdminTicket, apiGetAdminTicket, apiReplyAdminTicket, type AdminTicketDetail } from '@/lib/api'
import { isUuid, toLoadState, type LoadState } from '@/lib/orderLogic'
import { MAX_REPLY, replyProblem, ticketAcceptsReplies } from '@/lib/adminTickets'
import { StatusBadge, ErrorState, SkeletonRows, Toast, formatDateTime } from '@/components/admin/AdminUI'

function Message({ from, at, body, support }: { from: string; at: string; body: string; support: boolean }) {
  return (
    <li className={`flex ${support ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[85%] min-w-0 rounded-xl border p-3.5 ${
        support ? 'bg-[#C9A227]/10 border-[#C9A227]/25' : 'bg-white/[0.03] border-white/8'
      }`}>
        <p className="text-xs text-slate-400 mb-1.5">
          <span className={`font-semibold ${support ? 'text-[#D4AF37]' : 'text-slate-200'}`}>{from}</span>
          <span className="mx-2 text-slate-600">·</span>
          {formatDateTime(at)}
        </p>
        <p className="text-sm text-slate-200 whitespace-pre-wrap break-words">{body}</p>
      </div>
    </li>
  )
}

export default function AdminTicketPage() {
  const { id } = useParams<{ id: string }>()

  const [state, setState] = useState<LoadState<AdminTicketDetail>>({ status: 'loading' })
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(false)
  const [replyError, setReplyError] = useState<string | null>(null)
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null)

  const load = useCallback(async () => {
    setState(isUuid(id)
      ? await toLoadState(() => apiGetAdminTicket(id))
      : { status: 'error', message: 'Ticket not found', httpStatus: 404 })
  }, [id])

  useEffect(() => { (async () => { await load() })() }, [load])

  /** Re-reads the thread, keeping what is on screen if that read fails. */
  const refresh = async () => {
    const next = await toLoadState(() => apiGetAdminTicket(id))
    if (next.status === 'ok') setState(next)
  }

  const send = async () => {
    const problem = replyProblem(reply)
    if (problem) { setReplyError(problem); return }

    setBusy(true)
    setReplyError(null)
    try {
      const message = await apiReplyAdminTicket(id, reply.trim())
      setReply('')
      // Shown from the answer itself, so a failed refresh cannot hide a sent reply.
      setState(s => s.status === 'ok'
        ? { status: 'ok', data: { ...s.data, messages: [...s.data.messages, message] } }
        : s)
      setToast({ msg: 'Reply sent.', tone: 'success' })
      // The first reply also moves an open ticket to in progress.
      await refresh()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TICKET_CLOSED') {
        setState(s => s.status === 'ok' ? { status: 'ok', data: { ...s.data, status: 'closed' } } : s)
        setToast({ msg: 'This ticket is closed, so the reply was not sent.', tone: 'error' })
        await refresh()
      } else if (err instanceof ApiError && err.status < 500) {
        setReplyError(err.message)
      } else {
        // No clear answer: the reply may have been saved. Sending it again
        // would show the client the same message twice.
        await refresh()
        setReplyError('Could not confirm the reply was sent. Check the conversation above before sending again.')
      }
    } finally {
      setBusy(false)
    }
  }

  const close = async () => {
    setBusy(true)
    try {
      await apiCloseAdminTicket(id)
      setState(s => s.status === 'ok' ? { status: 'ok', data: { ...s.data, status: 'closed' } } : s)
      setToast({ msg: 'Ticket closed.', tone: 'success' })
    } catch (err) {
      setToast({ msg: (err as Error)?.message || 'Could not close this ticket.', tone: 'error' })
    }
    await refresh()
    setClosing(false)
    setBusy(false)
  }

  const back = (
    <Link href="/admin/tickets" className="inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-white transition-colors">
      <ArrowLeft size={15} /> All tickets
    </Link>
  )

  if (state.status === 'loading') return <div className="space-y-6">{back}<SkeletonRows rows={5} /></div>
  if (state.status === 'error') {
    return (
      <div className="space-y-6">
        {back}
        <ErrorState message={state.message} onRetry={() => { setState({ status: 'loading' }); void load() }} />
      </div>
    )
  }

  const ticket = state.data
  const clientName = ticket.client?.name ?? 'Unknown client'

  return (
    <div className="space-y-6 max-w-3xl">
      {back}

      <div>
        <h1 className="text-2xl md:text-3xl font-bold text-white mb-2 break-words">{ticket.subject}</h1>
        <div className="flex items-center gap-x-3 gap-y-2 flex-wrap text-xs text-slate-400">
          <StatusBadge status={ticket.status} />
          <span className="capitalize">{ticket.category}</span>
          <span>Opened {formatDateTime(ticket.created_at)}</span>
        </div>
        <p className="mt-3 text-sm text-slate-400 break-words">
          {ticket.client
            ? <Link href={`/admin/clients/${ticket.client.id}`} className="text-slate-200 hover:text-[#C9A227] transition-colors">{clientName}</Link>
            : clientName}
          {ticket.client?.email && <span className="ml-2 text-slate-500">{ticket.client.email}</span>}
        </p>
      </div>

      <ul className="space-y-3" aria-label="Conversation">
        <Message from={clientName} at={ticket.created_at} body={ticket.description} support={false} />
        {ticket.messages.map(m => (
          <Message
            key={m.id}
            from={m.sender === 'support' ? 'Support' : clientName}
            at={m.created_at}
            body={m.body}
            support={m.sender === 'support'}
          />
        ))}
      </ul>

      {ticketAcceptsReplies(ticket.status) ? (
        <div>
          <label htmlFor="ticket-reply" className="block text-xs font-semibold text-slate-300 mb-1.5 uppercase tracking-wide">
            Reply
          </label>
          <textarea
            id="ticket-reply"
            value={reply}
            onChange={e => setReply(e.target.value)}
            disabled={busy}
            rows={5}
            maxLength={MAX_REPLY}
            placeholder="The client sees this as a message from Support."
            className="w-full px-3.5 py-2.5 rounded-lg bg-white/8 border border-white/15 text-white text-sm placeholder:text-slate-500 focus:outline-none focus:border-[#C9A227]/60 resize-y disabled:opacity-60"
          />
          <div className="mt-1.5 flex justify-between gap-3 text-xs">
            <span role="alert" className="text-rose-400">{replyError}</span>
            <span className="text-slate-500 tabular-nums">{reply.length}/{MAX_REPLY}</span>
          </div>
          <button
            onClick={send}
            disabled={busy}
            className="mt-3 h-11 px-6 rounded-lg bg-[#C9A227] hover:bg-[#D4AF37] text-[#0A0D14] font-bold text-sm transition-colors disabled:opacity-60"
          >
            {busy && !closing ? 'Sending…' : 'Send reply'}
          </button>
          {!closing ? (
            <button
              onClick={() => setClosing(true)}
              disabled={busy}
              className="mt-3 ml-3 h-11 px-5 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 font-semibold text-sm transition-colors disabled:opacity-60"
            >
              Close ticket
            </button>
          ) : (
            <div className="mt-4 p-4 rounded-xl bg-white/[0.03] border border-white/8">
              <p className="text-sm text-slate-300">
                Close this ticket? Neither side can add to it afterwards.{reply.trim() && ' Your unsent reply will not be sent.'}
              </p>
              <div className="mt-3 flex gap-3">
                <button onClick={() => void close()} disabled={busy} className="h-10 px-4 rounded-lg bg-[#C9A227] hover:bg-[#D4AF37] text-[#0A0D14] font-bold text-sm disabled:opacity-60">{busy ? 'Closing…' : 'Yes, close it'}</button>
                <button onClick={() => setClosing(false)} disabled={busy} className="h-10 px-4 rounded-lg border border-white/15 text-slate-200 font-semibold text-sm">Keep it open</button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/8 text-sm text-slate-400">
          <p>This ticket is closed, so it takes no more replies.</p>
          {reply.trim() && (
            <p className="mt-3 whitespace-pre-wrap break-words">
              <span className="font-semibold text-slate-300">Your unsent reply: </span>{reply}
            </p>
          )}
        </div>
      )}

      <Toast message={toast?.msg ?? null} tone={toast?.tone} onDone={() => setToast(null)} />
    </div>
  )
}
