'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { apiListOrders } from '@/lib/orders'
import { revisionAlert } from '@/lib/orderRoomLogic'

/** How many clients are waiting for a change. Silent if it cannot load: the queue shows the same. */
export function RevisionAlert() {
  const [alert, setAlert] = useState<ReturnType<typeof revisionAlert>>(null)

  useEffect(() => {
    let cancelled = false
    const read = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const next = revisionAlert(await apiListOrders())
        if (!cancelled) setAlert(next)
      } catch { /* the page still works */ }
    }
    void read()
    document.addEventListener('visibilitychange', read)
    return () => { cancelled = true; document.removeEventListener('visibilitychange', read) }
  }, [])

  if (!alert) return null
  return (
    <Link href={alert.href} className="flex items-center justify-between gap-4 mb-6 p-4 rounded-2xl bg-orange-500/10 border border-orange-500/30 hover:border-orange-400/60 transition-colors">
      <span>
        <span className="block text-orange-200 font-semibold text-sm">{alert.count === 1 ? '1 revision is waiting for you' : `${alert.count} revisions are waiting for you`}</span>
        <span className="block text-orange-200/70 text-xs mt-0.5">See what the client wants changed.</span>
      </span>
      <span aria-hidden="true" className="text-orange-200">→</span>
    </Link>
  )
}
