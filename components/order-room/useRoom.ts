'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { apiGetRoom, type Room } from '@/lib/orderRoom'
import { pollDelayMs } from '@/lib/orderRoomLogic'

const ROOM_POLL_MS = 25_000

/**
 * The room, re-read every 25 s while the page is in the foreground and at once
 * on coming back to it. `room` stays null if it cannot be read, and the page
 * around it keeps working from the order itself.
 */
export function useRoom(orderId: string, enabled: boolean) {
  const [room, setRoom] = useState<Room | null>(null)
  const [tick, setTick] = useState(0)
  const failures = useRef(0)
  const refresh = useCallback(() => setTick(t => t + 1), [])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    async function read() {
      clearTimeout(timer)
      if (document.visibilityState !== 'visible') return // visibilitychange restarts it
      try {
        const next = await apiGetRoom(orderId)
        if (cancelled) return
        failures.current = 0
        setRoom(next)
      } catch {
        failures.current += 1
      }
      clearTimeout(timer)
      if (!cancelled) timer = setTimeout(read, pollDelayMs(ROOM_POLL_MS, failures.current))
    }

    void read()
    document.addEventListener('visibilitychange', read)
    return () => { cancelled = true; clearTimeout(timer); document.removeEventListener('visibilitychange', read) }
  }, [orderId, enabled, tick])

  return { room, refresh }
}
