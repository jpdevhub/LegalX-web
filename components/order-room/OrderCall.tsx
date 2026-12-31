'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { IAgoraRTCClient, IMicrophoneAudioTrack } from 'agora-rtc-sdk-ng'
import { ApiError } from '@/lib/api'
import { apiCallToken, apiEndCall, apiGetCall, type CallToken, type Room } from '@/lib/orderRoom'
import { clock, renewDelayMs, secondsUntil, shouldRing, type CallState } from '@/lib/orderRoomLogic'
import { body, errorText, message, primary, secondary, small } from './ui'

/** Server answers that mean this call is over and the channel must be left. */
const OVER = ['CALL_ENDED', 'FREE_MINUTES_USED', 'ROOM_CLOSED', 'CALL_NOT_FOUND', 'NO_LAWYER_YET']

interface Live {
  callId: string
  client: IAgoraRTCClient
  mic: IMicrophoneAudioTrack
  timer?: ReturnType<typeof setTimeout>
}

/**
 * The order's voice call: audio only, the free minutes shared by all its calls.
 * The token is renewed about every two minutes — that is also how the server
 * knows we are still here — and `end` is sent however we leave.
 */
export function OrderCall({ orderId, room, onChanged }: { orderId: string; room: Room; onChanged: () => void }) {
  const [state, setState] = useState<'idle' | 'joining' | 'live'>('idle')
  const [call, setCall] = useState<CallState | null>(room.call.call)
  const [remaining, setRemaining] = useState(room.call.remainingSeconds)
  const [muted, setMuted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const live = useRef<Live | null>(null)
  const starting = useRef(false)
  const gone = useRef(false)
  // Held in a ref: a new callback identity from the page must never re-run the
  // teardown effect below, which would hang up a live call.
  const changed = useRef(onChanged)
  useEffect(() => { changed.current = onChanged }, [onChanged])

  // While idle the room poll is the source of truth.
  const [seenRoom, setSeenRoom] = useState(room)
  if (seenRoom !== room) {
    setSeenRoom(room)
    if (state === 'idle') { setCall(room.call.call); setRemaining(room.call.remainingSeconds) }
  }

  const leave = useCallback(async (note?: string) => {
    const l = live.current
    if (!l) return
    live.current = null
    clearTimeout(l.timer)
    l.mic.close()
    await l.client.leave().catch(() => {})
    await apiEndCall(orderId, l.callId).catch(() => {}) // the server also ends it when renewals stop
    if (gone.current) return
    setState('idle')
    setCall(null)
    setMuted(false)
    if (note) setError(note)
    changed.current()
  }, [orderId])

  const renew = useCallback(async function renewToken() {
    const l = live.current
    if (!l) return
    clearTimeout(l.timer)
    try {
      const t = await apiCallToken(orderId, l.callId)
      if (live.current !== l) return
      await l.client.renewToken(t.token)
      setRemaining(t.remainingSeconds)
      setCall(c => c && { ...c, status: t.status, startedAt: t.startedAt, expiresAt: t.expiresAt })
      l.timer = setTimeout(renewToken, renewDelayMs(t.tokenExpiresInSeconds))
    } catch (err) {
      if (live.current !== l) return
      if (err instanceof ApiError && err.code && OVER.includes(err.code)) { void leave(err.message); return }
      l.timer = setTimeout(renewToken, 8_000)
    }
  }, [orderId, leave])

  async function join() {
    if (starting.current || live.current) return
    starting.current = true
    setState('joining')
    setError(null)
    let mic: IMicrophoneAudioTrack | null = null
    let token: CallToken | null = null
    let joined: IAgoraRTCClient | null = null
    try {
      const AgoraRTC = (await import('agora-rtc-sdk-ng')).default
      // Microphone first, so a refused permission never rings the other side.
      mic = await AgoraRTC.createMicrophoneAudioTrack()
      // Answering names the call: if the caller gave up, this must not ring them back.
      token = await apiCallToken(orderId, shouldRing(call) ? call!.id : undefined)
      const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' })
      client.on('user-published', async (user, type) => {
        if (type !== 'audio') return
        await client.subscribe(user, type)
        user.audioTrack?.play()
      })
      client.on('token-privilege-will-expire', () => void renew())
      client.on('token-privilege-did-expire', () => void leave('The call ended.'))
      await client.join(token.agoraAppId, token.channel, token.token, token.uid)
      joined = client
      await client.publish(mic)
      live.current = { callId: token.callId, client, mic }
      if (gone.current) { void leave(); return }
      live.current.timer = setTimeout(renew, renewDelayMs(token.tokenExpiresInSeconds))
      setCall({ id: token.callId, status: token.status, startedByMe: !shouldRing(call), startedAt: token.startedAt, expiresAt: token.expiresAt })
      setRemaining(token.remainingSeconds)
      setState('live')
    } catch (err) {
      mic?.close()
      await joined?.leave().catch(() => {})
      if (token) await apiEndCall(orderId, token.callId).catch(() => {})
      setState('idle')
      setError(/permission|NOT_ALLOWED|NotAllowed/i.test(message(err))
        ? 'Allow the microphone for this site to make a call.'
        : message(err))
      changed.current()
    } finally {
      starting.current = false
    }
  }

  // 3 s while ringing, 15 s once active.
  const watching = state === 'live' || call?.status === 'ringing'
  useEffect(() => {
    if (!watching) return
    let cancelled = false
    const timer = setInterval(async () => {
      try {
        const res = await apiGetCall(orderId)
        if (cancelled) return
        const l = live.current
        if (l && res.call?.id !== l.callId) { void leave('The call ended.'); return }
        setCall(res.call)
        setRemaining(res.remainingSeconds)
      } catch { /* the next tick tries again */ }
    }, call?.status === 'active' ? 15_000 : 3_000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [watching, call?.status, orderId, leave])

  const left = secondsUntil(call?.expiresAt, now)
  useEffect(() => {
    if (state !== 'live') return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [state])
  useEffect(() => {
    if (state === 'live' && left === 0) void leave('The free call minutes are used up.')
  }, [state, left, leave])

  useEffect(() => {
    gone.current = false
    const onHide = () => { const l = live.current; if (l) void apiEndCall(orderId, l.callId).catch(() => {}) }
    window.addEventListener('pagehide', onHide)
    return () => { gone.current = true; window.removeEventListener('pagehide', onHide); void leave() }
  }, [orderId, leave])

  if (!room.call.available && state === 'idle') {
    return error ? <p className={errorText}>{error}</p> : null
  }
  const incoming = state === 'idle' && shouldRing(call)
  const other = room.role === 'lawyer' ? 'Your client' : 'Your lawyer'

  return (
    <div className="mb-3 rounded-lg border border-hairline dark:border-white/10 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={body}>
          {state === 'live'
            ? call?.status === 'active' ? `On a call${left !== null ? ` · ${clock(left)} left` : ''}` : 'Ringing…'
            : state === 'joining' ? 'Connecting…'
            : incoming ? <strong>{other} is calling</strong>
            : remaining > 0 ? `Voice call · ${clock(remaining)} free` : 'The free call minutes are used up.'}
        </p>
        <div className="flex gap-2">
          {incoming && <>
            <button onClick={() => void join()} className={primary}>Answer</button>
            <button onClick={() => { void apiEndCall(orderId, call!.id).catch(() => {}); setCall(null) }} className={secondary}>Decline</button>
          </>}
          {state === 'idle' && !incoming && remaining > 0 && <button onClick={() => void join()} className={secondary}>Call</button>}
          {state === 'live' && <>
            <button onClick={() => { void live.current?.mic.setEnabled(muted); setMuted(!muted) }} className={secondary}>{muted ? 'Unmute' : 'Mute'}</button>
            <button onClick={() => void leave()} className="bg-red-600 text-white font-semibold px-4 py-2 rounded-md text-body-sm">Hang up</button>
          </>}
        </div>
      </div>
      {error && <p role="alert" className={`${errorText} mt-2`}>{error}</p>}
      {state === 'idle' && remaining > 0 && <p className={`${small} mt-1`}>Audio only. The minutes are shared by all calls on this order.</p>}
    </div>
  )
}
