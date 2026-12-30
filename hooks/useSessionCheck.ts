'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiCheckSession, type SessionCheck } from '@/lib/api'

/**
 * The session check every signed-in page starts with.
 *
 * `session` is null while the answer is on its way. On 'signed-out' the page
 * redirects to login; on 'unavailable' it shows <SessionUnavailable />, because
 * a backend that is down has not signed anyone out.
 */
export function useSessionCheck(): { session: SessionCheck | null; retry: () => void } {
  const [session, setSession] = useState<SessionCheck | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    apiCheckSession().then(s => { if (!cancelled) setSession(s) })
    return () => { cancelled = true }
  }, [attempt])

  const retry = useCallback(() => { setSession(null); setAttempt(a => a + 1) }, [])

  return { session, retry }
}
