'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { motion, AnimatePresence } from 'framer-motion'
import { apiGetMe, apiFetch, sseUrl, isSessionDead } from '@/lib/api'

/**
 * Rings the lawyer wherever they are on the site.
 *
 * This used to live inside the lawyer dashboard's layout, which meant the only
 * place a lawyer could be reached was the dashboard itself. A lawyer reading
 * the Knowledge Center, looking at their own public profile, or sitting on the
 * home page was marked available and simply never heard the phone — the call
 * rang into a component that was not mounted, and lapsed after twenty seconds.
 *
 * Mounted once in the root layout, so it covers every page. The connection is
 * opened only for lawyers; nobody else has anything to answer.
 *
 * What arrives here is a signal, not media: the server writes a row, Supabase
 * Realtime picks it up and relays it down this SSE stream. Audio and video are
 * Agora's job and start on the consultation page.
 */

interface IncomingCall {
  consultationId: string
  type: 'chat' | 'voice' | 'video'
  clientName?: string
  expiresAt?: string
  /** 'credits' means the client is on the free grant and this is pro bono. */
  funding?: 'credits' | 'paid'
  paidForLawyer?: boolean
  feePerMinute?: number | null
  unpaidMinutes?: number
}

const TYPE_LABEL: Record<string, string> = {
  chat: 'Text Chat',
  voice: 'Voice Call',
  video: 'Video Call',
}

const CALL_TIMEOUT = 20

/**
 * A ring tone, synthesised rather than shipped.
 *
 * Two alternating tones on a gain envelope, which is roughly what a phone
 * sounds like, in a few lines and with no audio file to serve, cache or have
 * blocked. It also sidesteps the usual autoplay trap: an <audio> element with a
 * src is subject to media autoplay policy, while an AudioContext resumed inside
 * a page the user has already interacted with generally is not.
 *
 * Returns a stop function. Silent and harmless if the browser refuses.
 */
function startRinging(): () => void {
  let ctx: AudioContext | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let stopped = false

  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return () => {}
    ctx = new Ctor()
    void ctx.resume()
  } catch {
    return () => {}
  }

  const beep = (frequency: number, at: number, duration: number) => {
    if (!ctx || stopped) return
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = frequency
    // Ramped rather than switched: a square edge on a gain node is an audible
    // click, and two of those a second is worse than no ring at all.
    gain.gain.setValueAtTime(0, ctx.currentTime + at)
    gain.gain.linearRampToValueAtTime(0.18, ctx.currentTime + at + 0.02)
    gain.gain.setValueAtTime(0.18, ctx.currentTime + at + duration - 0.03)
    gain.gain.linearRampToValueAtTime(0, ctx.currentTime + at + duration)
    osc.connect(gain).connect(ctx.destination)
    osc.start(ctx.currentTime + at)
    osc.stop(ctx.currentTime + at + duration)
  }

  const pattern = () => {
    beep(880, 0, 0.4)
    beep(660, 0.5, 0.4)
    // Handsets buzz as well as ring. Ignored where unsupported.
    try { navigator.vibrate?.([400, 200, 400]) } catch { /* not supported */ }
  }

  pattern()
  timer = setInterval(pattern, 1800)

  return () => {
    stopped = true
    if (timer) clearInterval(timer)
    try { navigator.vibrate?.(0) } catch { /* not supported */ }
    try { void ctx?.close() } catch { /* already closed */ }
  }
}


export function IncomingCallListener() {
  const router = useRouter()
  const [isLawyer, setIsLawyer] = useState(false)
  const [call, setCall] = useState<IncomingCall | null>(null)
  const esRef = useRef<EventSource | null>(null)
  /**
   * Calls this browser has already answered or declined.
   *
   * The poll and the cancel request race: declining clears the banner, then a
   * tick four seconds later reads a ring row that is still unexpired because
   * the PATCH has not landed, and the call rings again. Remembering what was
   * dismissed makes that impossible regardless of ordering.
   */
  const dismissed = useRef<Set<string>>(new Set())
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // Who is watching. A client has nothing to answer, so no stream is opened.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const me = await apiGetMe()
        if (!cancelled && me?.role === 'lawyer') setIsLawyer(true)
      } catch { /* signed out — nothing to listen for */ }
    })()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!isLawyer) return

    let retry: ReturnType<typeof setTimeout> | null = null
    let attempts = 0
    let closed = false

    /**
     * Refresh the session before every connect.
     *
     * The stream authenticates from the access-token cookie, which expires
     * after an hour. Ordinary calls survive that because apiFetch catches the
     * 401, spends the refresh cookie and replays — but EventSource has no such
     * retry: it reconnects with the same expired cookie and 401s again, for as
     * long as the tab stays open. apiGetMe() runs that refresh, so the stream
     * reconnects with a credential that actually works instead of looping.
     */
    const connect = async () => {
      if (closed) return

      // A dead session is not a connection problem. This loop was the engine
      // behind the 401 storm — every attempt refreshed, failed, and rescheduled
      // itself forever.
      if (isSessionDead()) { closed = true; return }

      try { await apiGetMe() } catch { /* still worth attempting the stream */ }
      if (closed || isSessionDead()) { closed = true; return }

      const es = new EventSource(sseUrl('/api/notifications/stream'), { withCredentials: true })
      esRef.current = es

      es.addEventListener('open', () => { attempts = 0 })

      // Attached inside connect() so a reconnect keeps them. A listener bound
      // once outside would be lost with the first dropped connection, and the
      // stream would stay open answering nothing.
      es.addEventListener('incoming_call', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data) as IncomingCall
          if (mounted.current && !dismissed.current.has(data.consultationId)) setCall(data)
        } catch { /* ignore malformed */ }
      })

      es.onerror = () => {
        es.close()
        if (closed) return

        // EventSource reports no status code, so a dropped connection and an
        // auth failure look identical here. The latch tells them apart.
        if (isSessionDead()) { closed = true; return }

        attempts += 1
        retry = setTimeout(() => { void connect() }, Math.min(2000 * 2 ** (attempts - 1), 60_000))
      }
    }

    void connect()
    return () => {
      closed = true
      esRef.current?.close()
      if (retry) clearTimeout(retry)
    }
  }, [isLawyer])

  /**
   * Polling fallback.
   *
   * SSE is the fast path, but it has failed twice in ways the browser cannot
   * see — a rewrite that buffered the stream, and blocked requests. Both leave
   * a connection that looks healthy and delivers nothing, so a lawyer marked
   * Available misses every call with no error anywhere.
   *
   * Four seconds is well inside the twenty-second ring window, so a call is
   * still answerable even when the stream never arrives. Whichever source gets
   * there first wins; setCall is keyed on the consultation so the second one
   * changes nothing.
   */
  useEffect(() => {
    if (!isLawyer) return
    let stopped = false

    let id: ReturnType<typeof setInterval> | null = null

    const poll = async () => {
      if (stopped || document.hidden) return

      // Fifteen guaranteed 401s a minute was the other half of the storm.
      if (isSessionDead()) {
        stopped = true
        if (id) clearInterval(id)
        return
      }

      try {
        const res = await apiFetch<{ call: IncomingCall | null }>('/api/consultations/incoming')
        if (stopped || !res.call) return
        if (dismissed.current.has(res.call.consultationId)) return
        setCall(prev => (prev?.consultationId === res.call!.consultationId ? prev : res.call))
      } catch { /* offline or a blip — the next tick tries again */ }
    }

    poll()
    id = setInterval(poll, 4000)
    return () => { stopped = true; if (id) clearInterval(id) }
  }, [isLawyer])

  const decline = useCallback(async () => {
    const current = call
    setCall(null)
    if (!current) return
    dismissed.current.add(current.consultationId)
    try {
      // /cancel, not /decline: the latter is not a route, so every decline used
      // to 404 in silence and leave the consultation pending with its hold in
      // place until it timed out on its own.
      await apiFetch(`/api/consultations/${current.consultationId}/cancel`, { method: 'PATCH' })
    } catch { /* the client's own timeout still releases it */ }
  }, [call])

  const accept = useCallback(() => {
    const current = call
    setCall(null)
    if (!current) return
    dismissed.current.add(current.consultationId)
    router.push(`/consultation/${current.consultationId}`)
  }, [call, router])

  if (!isLawyer) return null

  return (
    <AnimatePresence>
      {call && <Ringer call={call} onAccept={accept} onDecline={decline} />}
    </AnimatePresence>
  )
}

function Ringer({
  call, onAccept, onDecline,
}: { call: IncomingCall; onAccept: () => void; onDecline: () => void }) {
  const [remaining, setRemaining] = useState(CALL_TIMEOUT)

  // Rings for exactly as long as the banner is on screen. Tying the sound to
  // the lifetime of the thing it belongs to means it cannot outlive an answered
  // call or keep going after a decline.
  useEffect(() => startRinging(), [])

  // onDecline changes identity every render through its `call` dependency, so
  // the timer reads it from a ref instead. Listing it as a dependency would
  // restart the countdown on every tick and the call would never lapse.
  const declineRef = useRef(onDecline)
  useEffect(() => { declineRef.current = onDecline }, [onDecline])

  useEffect(() => {
    const t = setInterval(() => {
      setRemaining(prev => {
        if (prev <= 1) { clearInterval(t); declineRef.current(); return 0 }
        return prev - 1
      })
    }, 1000)
    return () => clearInterval(t)
  }, [])

  const pct = (remaining / CALL_TIMEOUT) * 100

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      // Over everything, including the site header and any open menu. A call
      // has twenty seconds to be answered; it cannot sit behind other chrome.
      className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
      role="alertdialog"
      aria-live="assertive"
      aria-label={`Incoming ${TYPE_LABEL[call.type]}`}
    >
      <motion.div
        initial={{ opacity: 0, y: 16, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 16, scale: 0.97 }}
        className="w-full max-w-[400px] bg-[#0E1220] border border-[#C9A227]/40 rounded-2xl shadow-2xl overflow-hidden"
      >
        <div className="h-1 bg-white/5">
          <motion.div
            className="h-full bg-[#C9A227]"
            initial={{ width: '100%' }}
            animate={{ width: `${pct}%` }}
            transition={{ duration: 1, ease: 'linear' }}
          />
        </div>

        <div className="p-6">
          <div className="flex items-start gap-4">
            <span className="w-12 h-12 rounded-xl bg-[#C9A227]/15 border border-[#C9A227]/30 flex items-center justify-center shrink-0">
              <CallIcon type={call.type} />
            </span>
            <div className="flex-1 min-w-0">
              <p className="text-white font-semibold">Incoming {TYPE_LABEL[call.type]}</p>
              {/* Said before they answer, not discovered in a payout later. */}
              {call.funding && (
                <p className="mt-0.5">
                  <span
                    className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                      call.paidForLawyer
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                    }`}
                  >
                    {call.paidForLawyer
                      ? `Paid · ₹${call.feePerMinute ?? 0}/min${call.unpaidMinutes ? ` after ${call.unpaidMinutes} min` : ''}`
                      : 'Free consultation · not billed to you'}
                  </span>
                </p>
              )}
              <p className="text-slate-400 text-xs mt-0.5">
                {call.clientName ?? 'A client'} · declines in {remaining}s
              </p>
            </div>
          </div>

          <div className="flex gap-3 mt-5">
            <button
              onClick={onDecline}
              className="flex-1 h-11 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 text-sm font-medium transition-colors"
            >
              Decline
            </button>
            <button
              onClick={onAccept}
              autoFocus
              className="flex-1 h-11 rounded-lg bg-[#C9A227] hover:bg-[#D4B840] text-[#0A0D14] text-sm font-bold transition-colors"
            >
              Accept
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  )
}

function CallIcon({ type }: { type: IncomingCall['type'] }) {
  const cls = 'w-5 h-5 text-[#C9A227]'
  if (type === 'video') {
    return (
      <svg className={cls} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" suppressHydrationWarning>
        <polygon points="23 7 16 12 23 17 23 7" /><rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
      </svg>
    )
  }
  if (type === 'voice') {
    return (
      <svg className={cls} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" suppressHydrationWarning>
        <path strokeLinecap="round" strokeLinejoin="round" d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07 19.5 19.5 0 01-6-6A19.79 19.79 0 012.12 4.18 2 2 0 014.11 2h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L8.09 9.91a16 16 0 006 6l1.27-1.27a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z" />
      </svg>
    )
  }
  return (
    <svg className={cls} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" suppressHydrationWarning>
      <path strokeLinecap="round" strokeLinejoin="round" d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" />
    </svg>
  )
}
