'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  apiGetClientFiles, apiGetRoomMessages, apiMarkRoomRead, apiSendRoomMessage, apiUploadRoomFile,
  type ClientFile, type Room,
} from '@/lib/orderRoom'
import { newRequestId } from '@/lib/orders'
import { mergeMessages, pollDelayMs, reusableSendId, type RoomMessage, type SendAttempt } from '@/lib/orderRoomLogic'
import { validateDeliverable } from '@/lib/orderLogic'
import { formatWhen } from '@/components/sections/orders/OrderBits'
import { body, errorText, field, message, primary, secondary, small } from './ui'

const CHAT_POLL_MS = 5_000

export function OrderChat({ orderId, room, onChanged }: { orderId: string; room: Room; onChanged: () => void }) {
  const [messages, setMessages] = useState<RoomMessage[]>([])
  const [hasOlder, setHasOlder] = useState(false)
  const [otherRead, setOtherRead] = useState(room.chat.otherLastReadSeq)
  const [draft, setDraft] = useState('')
  const [file, setFile] = useState<{ id: string; name: string } | null>(null)
  const [busy, setBusy] = useState<null | 'send' | 'upload' | 'older'>(null)
  const [error, setError] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [inView, setInView] = useState(false)
  const [visible, setVisible] = useState(true)
  const [files, setFiles] = useState<ClientFile[] | null>(null)

  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const newest = useRef(0)
  const readUpTo = useRef(room.chat.lastReadSeq)
  const attempt = useRef<SendAttempt | null>(null)
  const open = !room.awaitingLawyer
  const writable = open && !room.readOnly

  const add = useCallback((incoming: RoomMessage[]) => {
    setMessages(prev => mergeMessages(prev, incoming))
    for (const m of incoming) newest.current = Math.max(newest.current, m.seq)
  }, [])

  // Visible = on screen and in the foreground: only then is it polled and marked read.
  useEffect(() => {
    const el = box.current
    if (!el) return
    const seen = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.2 })
    seen.observe(el)
    const onVisibility = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', onVisibility)
    return () => { seen.disconnect(); document.removeEventListener('visibilitychange', onVisibility) }
  }, [])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0

    async function pull() {
      let more = false
      try {
        const first = newest.current === 0
        const page = await apiGetRoomMessages(orderId, first ? {} : { after: newest.current })
        if (cancelled) return
        failures = 0
        add(page.messages)
        setOtherRead(page.otherLastReadSeq)
        if (first) setHasOlder(page.hasMore)
        else more = page.hasMore
        setError(null)
      } catch (err) {
        if (cancelled) return
        failures += 1
        if (newest.current === 0) setError(message(err))
      }
      // Off screen it is read once and left; the room poll carries the unread count.
      if (inView && visible) timer = setTimeout(pull, more ? 200 : pollDelayMs(CHAT_POLL_MS, failures))
    }

    void pull()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [orderId, open, inView, visible, add])

  useEffect(() => {
    const seq = messages[messages.length - 1]?.seq ?? 0
    if (!inView || !visible || seq <= readUpTo.current) return
    const before = readUpTo.current
    readUpTo.current = seq
    apiMarkRoomRead(orderId, seq).then(onChanged).catch(() => { readUpTo.current = before })
  }, [orderId, messages, inView, visible, onChanged])

  useLayoutEffect(() => {
    const el = list.current
    if (el && atBottom.current) el.scrollTop = el.scrollHeight
  }, [messages])

  async function older() {
    if (!messages.length) return
    setBusy('older')
    atBottom.current = false
    try {
      const page = await apiGetRoomMessages(orderId, { before: messages[0].seq })
      add(page.messages)
      setHasOlder(page.hasMore)
    } catch (err) { setError(message(err)) }
    setBusy(null)
  }

  async function send() {
    const content = draft.trim()
    if (busy || (!content && !file)) return
    setBusy('send')
    setError(null)
    setWarning(null)
    atBottom.current = true
    attempt.current = reusableSendId(attempt.current, `${content}|${file?.id ?? ''}`, newRequestId)
    try {
      const res = await apiSendRoomMessage(orderId, {
        ...(content ? { content } : {}), ...(file ? { fileId: file.id } : {}), clientMessageId: attempt.current.id,
      })
      attempt.current = null
      // Not `add`: moving `newest` past messages not fetched yet would skip them.
      setMessages(prev => mergeMessages(prev, [res.message]))
      setDraft('')
      setFile(null)
      setWarning(res.warning)
    } catch (err) {
      setError(message(err)) // the text and file stay, so it can be sent again
    }
    setBusy(null)
  }

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const chosen = e.target.files?.[0]
    e.target.value = ''
    if (!chosen) return
    const bad = validateDeliverable(chosen)
    if (bad) { setError(bad.replace('can be delivered', 'can be sent')); return }
    setBusy('upload')
    setError(null)
    try {
      const up = await apiUploadRoomFile(orderId, chosen)
      setFile({ id: up.fileId, name: chosen.name })
    } catch (err) { setError(message(err)) }
    setBusy(null)
  }

  // File links are short-lived, so one is fetched at the moment of opening.
  async function openFile(m: RoomMessage) {
    const tab = window.open('', '_blank')
    try {
      const page = await apiGetRoomMessages(orderId, { after: m.seq - 1 })
      const url = page.messages.find(x => x.id === m.id)?.attachment?.url ?? m.attachment?.url
      if (tab && url) { tab.opener = null; tab.location.href = url }
      else tab?.close()
    } catch (err) {
      tab?.close()
      setError(message(err))
    }
  }

  async function showFiles() {
    try { setFiles(await apiGetClientFiles(orderId)) } catch (err) { setError(message(err)) }
  }

  if (!open) return <p className={body}>Chat opens when a lawyer takes this order.</p>

  return (
    <div ref={box}>
      <div
        ref={list}
        onScroll={() => { const el = list.current; if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60 }}
        className="max-h-[420px] min-h-[120px] overflow-y-auto rounded-lg bg-surface-soft dark:bg-black/30 p-3 space-y-2"
        aria-live="polite"
      >
        {hasOlder && <button onClick={() => void older()} disabled={busy !== null} className="block mx-auto text-[12px] underline text-muted">Show earlier messages</button>}
        {messages.length === 0 && <p className={`${small} text-center py-6`}>No messages yet.</p>}
        {messages.map(m => (
          <div key={m.id} className={`flex ${m.mine ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-body-sm ${m.mine ? 'bg-primary text-white' : 'bg-white dark:bg-white/10 text-ink dark:text-white border border-hairline dark:border-white/10'}`}>
              {m.attachment && <button onClick={() => void openFile(m)} className="block underline font-semibold text-left break-all">📎 {m.attachment.name}</button>}
              {m.body && <p className="whitespace-pre-wrap break-words">{m.body}</p>}
              <p className="text-[10px] opacity-70 mt-1">{formatWhen(m.createdAt)}{m.mine && otherRead >= m.seq ? ' · Read' : ''}</p>
            </div>
          </div>
        ))}
      </div>

      {warning && <p role="status" className="text-body-sm text-amber-700 dark:text-amber-400 mt-2">{warning}</p>}
      {error && <p role="alert" className={`${errorText} mt-2`}>{error}</p>}

      {writable ? (
        <div className="mt-3">
          {file && <p className={`${small} mb-2`}>Attached: {file.name} <button onClick={() => setFile(null)} className="underline ml-1">Remove</button></p>}
          <div className="flex gap-2 items-end">
            <label className={`${secondary} cursor-pointer whitespace-nowrap`}>
              {busy === 'upload' ? 'Uploading…' : 'File'}
              <input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={pick} disabled={busy !== null} className="sr-only" aria-label="Attach a PDF, JPG or PNG" />
            </label>
            <textarea
              value={draft} onChange={e => setDraft(e.target.value)} rows={1} maxLength={4000} aria-label="Message" placeholder="Type a message"
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() } }}
              className={field}
            />
            <button onClick={() => void send()} disabled={busy !== null || (!draft.trim() && !file)} className={primary}>{busy === 'send' ? 'Sending…' : 'Send'}</button>
          </div>
          <p className={`${small} mt-1`}>Phone numbers, emails and UPI or social IDs are hidden from the other side.</p>
        </div>
      ) : <p className={`${small} mt-2`}>This chat is closed. The history stays here.</p>}

      {room.role === 'lawyer' && (
        <div className="mt-3">
          {files === null
            ? <button onClick={() => void showFiles()} className="text-body-sm underline text-muted">Show all files from the client</button>
            : files.length === 0
              ? <p className={small}>The client has not sent any files.</p>
              : <ul className="space-y-1">{files.map(f => <li key={f.messageId} className={body}>{f.url ? <a href={f.url} target="_blank" rel="noopener noreferrer" className="underline">{f.name}</a> : f.name} <span className={small}>{formatWhen(f.createdAt)}</span></li>)}</ul>}
        </div>
      )}
    </div>
  )
}
