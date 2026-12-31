'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  apiEndConsultation,
  apiGetMessages,
  apiSendMessage,
  apiUploadChatAttachment,
  attachmentHref,
  type ChatMessage,
} from '@/lib/api'
import { estimateCostPaise, serverCost } from '@/lib/consultationCost'
import { formatPaise } from '@/lib/orderLogic'
import { mergeTranscript, withOlder } from '@/lib/chatPages'
import TopUpPanel, { rememberHold } from './TopUpPanel'

/**
 * A text consultation.
 *
 * Chat used to open the video room, which is why it showed a phone icon and
 * waited for a media track that was never coming. No Agora channel is joined
 * here at all: text needs no media, and negotiating WebRTC to carry sentences
 * would be asking a lot of a phone on a train for nothing.
 *
 * Delivery is a four-second poll against the same endpoint that renders the
 * history. Server-Sent Events would be lower latency and the stream is right
 * there — but it has failed three separate times in ways invisible from the
 * browser, and a message that silently never arrives is worse in a chat than a
 * ring that does, because the sender believes it was read.
 */

const POLL_MS = 4000

interface Props {
  consultationId: string
  viewerRole: 'client' | 'lawyer'
  counterpartName?: string
  feePerMinute?: number
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
}

function dayOf(iso: string): string {
  const d = new Date(iso)
  const today = new Date()
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(today) - start(d)) / 86_400_000)
  if (diff === 0) return `Today, ${timeOf(iso)}`
  if (diff === 1) return `Yesterday, ${timeOf(iso)}`
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + `, ${timeOf(iso)}`
}

function sizeOf(bytes?: number | null): string {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** On screen before the server has saved it. */
const isPending = (m: ChatMessage) => m.id.startsWith('pending-')

export default function ChatRoom({
  consultationId, viewerRole, counterpartName, feePerMinute,
}: Props) {
  const router = useRouter()

  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [selfId, setSelfId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [ended, setEnded] = useState(false)
  const [closedByOther, setClosedByOther] = useState(false)
  const [startedAt, setStartedAt] = useState<string | null>(null)
  const [lowBalance, setLowBalance] = useState(false)
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null)
  const [exhausted, setExhausted] = useState(false)
  const [heldMinutes, setHeldMinutes] = useState<number | null>(null)
  const [endedAt, setEndedAt] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  // The server's own figure: running, then final once it has settled the charge.
  const [billed, setBilled] = useState<ReturnType<typeof serverCost>>(null)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const atBottomRef = useRef(true)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const [hasOlder, setHasOlder] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  // The saved messages on screen. Kept beside the state because a poll and an
  // older page can land together, and each must build on what the other left.
  const savedRef = useRef<ChatMessage[]>([])
  // Goes up when the transcript starts again, so an older page asked for before
  // that is dropped instead of leaving a gap.
  const generationRef = useRef(0)
  // Distance from the end to hold while older messages go in above.
  const holdRef = useRef<number | null>(null)

  const showSaved = useCallback((next: ChatMessage[], sentId?: string) => {
    if (next === savedRef.current && !sentId) return
    savedRef.current = next
    setMessages(prev => [...next, ...prev.filter(m => isPending(m) && m.id !== sentId)])
  }, [])

  // ── History and polling ────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false

    const pull = async (initial = false) => {
      try {
        const res = await apiGetMessages(consultationId)
        if (cancelled) return
        setSelfId(res.selfId)
        setStartedAt(res.startedAt)
        setEndedAt(res.endedAt)
        setLowBalance(res.lowBalance)
        setSecondsLeft(res.secondsRemaining)
        const cost = serverCost(res, viewerRole)
        // A poll sent before the end can land after it.
        setBilled(prev => (prev?.final && !cost?.final ? prev : cost ?? prev))
        setExhausted(res.exhausted)
        setHeldMinutes(res.heldMinutes ?? null)
        if (res.status === 'completed' || res.status === 'cancelled') setClosedByOther(true)
        const merged = mergeTranscript(savedRef.current, res.messages)
        if (merged.restarted) {
          generationRef.current += 1
          setHasOlder(Boolean(res.hasMore))
        }
        showSaved(merged.messages)
        if (initial) setError(null)
      } catch (err: unknown) {
        if (!cancelled && initial) setError((err as Error)?.message || 'Could not open this conversation.')
      } finally {
        if (!cancelled && initial) setLoading(false)
      }
    }

    void pull(true)
    const id = setInterval(() => { if (!document.hidden) void pull() }, POLL_MS)
    return () => { cancelled = true; clearInterval(id) }
  }, [consultationId, viewerRole, showSaved])

  const live = Boolean(startedAt) && !endedAt && !ended && !closedByOther

  /**
   * Where this session's messages begin.
   *
   * The thread is kept per client and advocate, so it carries everything said
   * in earlier consultations. Without a marker a conversation from last week
   * reads as part of this one.
   */
  const resumedFrom = (() => {
    if (!messages.length) return -1
    const first = messages.findIndex(m => m.consultation_id === consultationId)
    return first > 0 ? first : -1
  })()

  useEffect(() => {
    if (!live) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [live])

  useEffect(() => {
    if (viewerRole === 'client' && feePerMinute && heldMinutes !== null) rememberHold(consultationId, feePerMinute, heldMinutes)
  }, [consultationId, viewerRole, feePerMinute, heldMinutes])

  // ── Scrolling ──────────────────────────────────────────────────────────────
  // Follow new messages only when the reader is already at the bottom. Yanking
  // someone back down while they are reading earlier messages is worse than
  // making them scroll.
  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  }

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (holdRef.current !== null) {
      el.scrollTop = el.scrollHeight - holdRef.current
      holdRef.current = null
    } else if (atBottomRef.current) el.scrollTop = el.scrollHeight
  }, [messages])

  const loadOlder = async () => {
    const oldest = savedRef.current[0]
    if (!oldest || loadingOlder) return
    const generation = generationRef.current
    setLoadingOlder(true)
    try {
      const page = await apiGetMessages(consultationId, oldest.id)
      if (generation === generationRef.current) {
        const next = withOlder(savedRef.current, page.messages)
        const el = scrollRef.current
        if (el && next !== savedRef.current) holdRef.current = el.scrollHeight - el.scrollTop
        showSaved(next)
        setHasOlder(Boolean(page.hasMore))
      }
    } catch (err: unknown) {
      setError((err as Error)?.message || 'Could not load older messages.')
    } finally {
      setLoadingOlder(false)
    }
  }

  // ── Sending ────────────────────────────────────────────────────────────────
  const send = async () => {
    const content = draft.trim()
    if (!content || sending) return

    setSending(true)
    setDraft('')
    atBottomRef.current = true

    // Shown at once under a temporary id, then replaced by the saved row.
    // Waiting on a round trip before the words appear makes a chat feel broken
    // on a slow connection, which is exactly when people re-send.
    const optimistic: ChatMessage = {
      id: `pending-${Date.now()}`,
      sender_id: selfId ?? '',
      content,
      created_at: new Date().toISOString(),
    }
    setMessages(prev => [...prev, optimistic])

    try {
      const { message } = await apiSendMessage(consultationId, { content })
      showSaved(withOlder(savedRef.current, [message]), optimistic.id)
    } catch (err: unknown) {
      setMessages(prev => prev.filter(m => m.id !== optimistic.id))
      setDraft(content) // handed back, not lost
      setError((err as Error)?.message || 'That message did not send.')
    } finally {
      setSending(false)
    }
  }

  const attach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = '' // so the same file can be picked twice
    if (!file) return

    if (file.size > 5 * 1024 * 1024) {
      setError('That file is over 5 MB. Please send a smaller one.')
      return
    }

    setUploading(true)
    setError(null)
    atBottomRef.current = true
    try {
      const up = await apiUploadChatAttachment(consultationId, file)
      const { message } = await apiSendMessage(consultationId, {
        content: draft.trim() || undefined,
        attachmentUrl: up.path,
        attachmentName: up.name,
        attachmentSize: up.size,
      })
      setDraft('')
      showSaved(withOlder(savedRef.current, [message]))
    } catch (err: unknown) {
      setError((err as Error)?.message || 'That document did not send.')
    } finally {
      setUploading(false)
    }
  }

  const endChat = async () => {
    setEnded(true)
    try {
      const settled = await apiEndConsultation(consultationId)
      // It includes the platform fee, so the advocate waits for the next poll.
      if (viewerRole === 'client' && settled.creditsChargedPaise != null) setBilled({ paise: settled.creditsChargedPaise, final: true })
    } catch { /* settled by the backstop either way */ }
  }

  const exitHref = viewerRole === 'lawyer' ? '/lawyer-dashboard/consultations' : '/talk-to-lawyer'

  // Measured from the server's started_at, which is what settlement bills, and
  // frozen at ended_at. A local counter ran before the lawyer arrived and kept
  // running after the consultation closed.
  const elapsed = startedAt
    ? Math.max(0, Math.floor(((endedAt ? new Date(endedAt).getTime() : now) - new Date(startedAt).getTime()) / 1000))
    : 0
  const mins = Math.floor(elapsed / 60)
  const fmt = `${String(mins).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`
  // What the server charged when it has said so, otherwise an estimate, which the
  // screen must not call final.
  const costPaise = billed?.paise ?? (startedAt && feePerMinute ? estimateCostPaise(elapsed, feePerMinute) : null)
  const other = counterpartName || (viewerRole === 'lawyer' ? 'Client' : 'Your lawyer')
  const needsTopUp = viewerRole === 'client' && (lowBalance || exhausted) && !endedAt && !closedByOther

  if (ended) {
    return (
      <div className="min-h-[100dvh] bg-[#060810] flex items-center justify-center px-4">
        <div className="text-center max-w-sm">
          <div className="w-14 h-14 rounded-full bg-[#C9A227]/10 flex items-center justify-center mx-auto mb-4">
            <svg className="w-7 h-7 text-[#C9A227]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <h2 className="text-2xl font-bold text-white mb-2">Consultation ended</h2>
          <p className="text-slate-400 text-sm mb-1">
            Duration <span className="text-white font-medium tabular-nums">{fmt}</span>
            {costPaise !== null && (
              <> · {billed?.final ? 'Charged' : 'Estimated cost'} <span className="text-white font-medium">{formatPaise(costPaise)}</span></>
            )}
          </p>
          <p className="text-slate-500 text-xs mb-8">
            The full conversation and any documents stay saved to this consultation.
          </p>
          <button
            onClick={() => router.push(exitHref)}
            className="w-full h-11 rounded-xl bg-[#C9A227] text-[#060810] font-semibold text-sm hover:bg-[#E5C050] transition-colors"
          >
            {viewerRole === 'lawyer' ? 'Back to consultations' : 'Back to lawyers'}
          </button>
        </div>
      </div>
    )
  }

  return (
    // 100dvh, not 100vh: on a phone the visual viewport shrinks when the
    // keyboard opens, and vh does not — which is what pushed the composer under
    // the keyboard.
    <div className="h-[100dvh] bg-[#060810] flex flex-col overflow-hidden">

      {/* Who you are talking to */}
      <header className="shrink-0 flex items-center gap-3 px-4 sm:px-5 h-14 border-b border-white/8 bg-[#0E1220]">
        <button
          onClick={() => router.push(exitHref)}
          aria-label="Leave conversation"
          className="shrink-0 -ml-1 p-1.5 text-slate-400 hover:text-white transition-colors"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
          </svg>
        </button>

        <span className="w-9 h-9 rounded-full bg-[#C9A227] grid place-items-center shrink-0">
          <span className="text-[#0A0D14] font-bold text-xs">
            {other.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]?.toUpperCase()).join('') || 'LX'}
          </span>
        </span>

        <span className="min-w-0">
          <span className="block text-sm font-semibold text-white truncate leading-tight">{other}</span>
          <span className={`flex items-center gap-1.5 text-[11px] leading-tight ${
            live ? 'text-emerald-400' : closedByOther || endedAt ? 'text-slate-500' : 'text-[#D4AF37]'
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full ${
              live ? 'bg-emerald-400' : closedByOther || endedAt ? 'bg-slate-600' : 'bg-[#D4AF37] animate-pulse'
            }`} aria-hidden />
            {live
              ? 'In consultation'
              : closedByOther || endedAt
                ? 'Consultation ended'
                : viewerRole === 'lawyer' ? 'Waiting for the client' : 'Waiting for the lawyer'}
          </span>
        </span>
      </header>

      {/* The meter: what this is costing while it runs */}
      <div className={`shrink-0 flex items-center gap-3 px-4 sm:px-5 py-2 border-b text-[12px] ${
        live ? 'bg-[#C9A227]/[0.07] border-[#C9A227]/15' : 'bg-white/[0.02] border-white/8'
      }`}>
        {!startedAt ? (
          <span className="text-slate-400">
            Billing starts when {viewerRole === 'lawyer' ? 'you join' : 'your lawyer joins'}
          </span>
        ) : needsTopUp ? (
          /* Inside the final minute. Said here, while there is still time to
             act — being cut off mid-sentence and then told is worse. */
          <span className="flex items-center gap-2 text-amber-300">
            <svg className="w-3.5 h-3.5 flex-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
            </svg>
            <span>
              {exhausted
                ? 'Your paid time is used up. Top up within 2 minutes to continue.'
                : `About ${Math.max(1, Math.ceil((secondsLeft ?? 0) / 10) * 10)}s of balance left.`}
            </span>
          </span>
        ) : (
        <>
        <span className={`flex items-center gap-1.5 font-mono tabular-nums font-semibold ${live ? 'text-[#D4AF37]' : 'text-slate-400'}`}>
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="13" r="8" /><path strokeLinecap="round" d="M12 9v4l2.5 2.5M9 2h6" />
          </svg>
          {fmt}
        </span>
        {costPaise !== null && (
          <span className="text-slate-400">
            Cost <span className="text-white font-semibold tabular-nums">{formatPaise(costPaise)}</span>
          </span>
        )}
        {(closedByOther || endedAt) && (
          <span className="ml-auto text-slate-500">{billed?.final ? 'Final' : 'Estimate'}</span>
        )}
        </>
        )}
      </div>

      {needsTopUp && feePerMinute && heldMinutes !== null && (
        <div className="shrink-0 flex justify-center px-4 py-2 border-b border-white/8">
          <TopUpPanel consultationId={consultationId} feePerMinute={feePerMinute} heldMinutes={heldMinutes} onExtended={setHeldMinutes} />
        </div>
      )}

      {/* Transcript */}
      <div ref={scrollRef} onScroll={onScroll} className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-5">
        {/*
          justify-end keeps a short conversation resting on the composer rather
          than stranded at the top of an empty screen, which is how every chat
          behaves and how this one did not.
        */}
        <div className="max-w-2xl mx-auto min-h-full flex flex-col justify-end py-4">
          {loading ? (
            <p className="text-center text-sm text-slate-500 py-10">Opening the conversation…</p>
          ) : messages.length === 0 ? (
            <div className="text-center py-10">
              <p className="text-sm font-medium text-slate-300">No messages yet</p>
              <p className="mt-1.5 text-xs text-slate-500 max-w-xs mx-auto leading-relaxed">
                {viewerRole === 'lawyer'
                  ? 'Say hello, or wait for the client to describe their matter.'
                  : 'Describe your situation, and attach any documents. Everything here is saved to this consultation.'}
              </p>
            </div>
          ) : (
            <>
            {hasOlder && (
              <button
                type="button"
                onClick={() => void loadOlder()}
                disabled={loadingOlder}
                className="self-center mb-3 px-4 py-2 rounded-full border border-white/15 text-xs font-semibold text-slate-300 hover:text-white disabled:opacity-60"
              >
                {loadingOlder ? 'Loading…' : 'Load older messages'}
              </button>
            )}
            <ul className="space-y-2">
              {messages.map((m, i) => {
                const mine = m.sender_id === selfId
                const pending = isPending(m)
                // A date marker only where the day actually changes.
                const prev = messages[i - 1]
                const newDay = !prev ||
                  new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString()

                return (
                  <li key={m.id}>
                    {newDay && (
                      <p className="text-center my-4">
                        <span className="px-3 py-1 rounded-full bg-white/[0.06] text-[11px] text-slate-400">
                          {dayOf(m.created_at)}
                        </span>
                      </p>
                    )}
                    {/* Everything above this line is from earlier
                        consultations with the same advocate. */}
                    {i === resumedFrom && (
                      <p className="flex items-center gap-3 my-5" aria-label="This consultation starts here">
                        <span className="h-px flex-1 bg-[#C9A227]/25" />
                        <span className="text-[11px] font-semibold tracking-wide text-[#C9A227]/80 uppercase whitespace-nowrap">
                          This consultation
                        </span>
                        <span className="h-px flex-1 bg-[#C9A227]/25" />
                      </p>
                    )}
                    <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                      <div
                        className={`max-w-[82%] sm:max-w-[70%] px-3.5 py-2.5 text-[14.5px] leading-relaxed ${
                          mine
                            ? `bg-[#C9A227] text-[#0A0D14] rounded-2xl rounded-br-md ${pending ? 'opacity-60' : ''}`
                            : 'bg-white/[0.06] text-slate-100 rounded-2xl rounded-bl-md border border-white/8'
                        }`}
                      >
                        {m.attachment_url && (
                          <a
                            href={attachmentHref(consultationId, m.attachment_url)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`flex items-center gap-2.5 mb-2 p-2.5 rounded-xl transition-colors ${
                              mine ? 'bg-[#0A0D14]/15 hover:bg-[#0A0D14]/25' : 'bg-white/[0.06] hover:bg-white/[0.1]'
                            }`}
                          >
                            <span className={`w-9 h-9 rounded-lg grid place-items-center shrink-0 ${mine ? 'bg-[#0A0D14]/20' : 'bg-[#C9A227]/15'}`}>
                              <svg className={`w-4.5 h-4.5 ${mine ? 'text-[#0A0D14]' : 'text-[#C9A227]'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
                                <polyline strokeLinecap="round" strokeLinejoin="round" points="14 2 14 8 20 8" />
                              </svg>
                            </span>
                            <span className="min-w-0">
                              <span className="block text-[13px] font-semibold truncate">
                                {m.attachment_name ?? 'Document'}
                              </span>
                              <span className={`block text-[11px] ${mine ? 'text-[#0A0D14]/60' : 'text-slate-500'}`}>
                                {sizeOf(m.attachment_size)} · tap to open
                              </span>
                            </span>
                          </a>
                        )}

                        {m.content && <p className="whitespace-pre-wrap break-words">{m.content}</p>}

                        <p className={`text-[10.5px] mt-1 tabular-nums ${mine ? 'text-[#0A0D14]/60' : 'text-slate-500'}`}>
                          {pending ? 'Sending…' : timeOf(m.created_at)}
                        </p>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
            </>
          )}
        </div>
      </div>

      {closedByOther && (
        <div className="shrink-0 px-4 sm:px-5 py-2.5 bg-[#C9A227]/10 border-t border-[#C9A227]/25">
          <p className="max-w-2xl mx-auto text-xs text-[#D4AF37]">
            {viewerRole === 'lawyer' ? 'The client' : 'The lawyer'} ended this consultation.
            The conversation stays saved.
          </p>
        </div>
      )}

      {error && (
        <div className="shrink-0 px-4 sm:px-5 py-2 bg-red-500/10 border-t border-red-500/20">
          <p className="max-w-2xl mx-auto text-xs text-red-300">{error}</p>
        </div>
      )}

      {/* Composer */}
      <div className="shrink-0 border-t border-white/8 bg-[#0E1220] px-3 sm:px-5 py-2.5">
        <div className="max-w-2xl mx-auto flex items-end gap-2">
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,application/pdf"
            onChange={attach}
            className="hidden"
          />
          <button
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            title="Attach a document"
            aria-label="Attach a document"
            className="shrink-0 w-10 h-10 rounded-full border border-white/12 bg-white/[0.04] hover:bg-white/[0.08] text-slate-300 grid place-items-center transition-colors disabled:opacity-50"
          >
            {uploading ? (
              <span className="w-4 h-4 border-2 border-white/20 border-t-[#C9A227] rounded-full animate-spin" />
            ) : (
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" d="M12 5v14M5 12h14" />
              </svg>
            )}
          </button>

          <textarea
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              // Enter sends, Shift+Enter breaks the line — what every chat does
              // and what people's hands already expect.
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() }
            }}
            rows={1}
            maxLength={4000}
            disabled={closedByOther}
            placeholder={closedByOther ? 'This consultation has ended' : 'Type your message…'}
            aria-label="Message"
            className="flex-1 resize-none max-h-32 px-4 py-2.5 rounded-full bg-white/[0.06] border border-white/12 text-white text-sm placeholder:text-slate-500 focus:outline-none focus:border-[#C9A227]/60 transition-colors"
          />

          <button
            onClick={send}
            disabled={!draft.trim() || sending || closedByOther}
            aria-label="Send"
            className="shrink-0 w-10 h-10 rounded-full bg-[#C9A227] hover:bg-[#E5C050] text-[#0A0D14] grid place-items-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
              <path d="M3.4 20.4l17.45-7.48a1 1 0 000-1.84L3.4 3.6a1 1 0 00-1.39 1.02l1.05 5.63L14 12l-10.94 1.75-1.05 5.63a1 1 0 001.39 1.02z" />
            </svg>
          </button>

          <button
            onClick={endChat}
            title="End consultation"
            aria-label="End consultation"
            className="shrink-0 w-10 h-10 rounded-full bg-rose-500/90 hover:bg-rose-500 text-white grid place-items-center transition-colors"
          >
            <svg className="w-4.5 h-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.4">
              <path strokeLinecap="round" d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  )
}
