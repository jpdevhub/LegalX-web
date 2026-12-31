'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { apiGetNotifications } from '@/lib/api'
import { apiListOrders } from '@/lib/orders'
import { orderAlerts, type OrderAlert } from '@/lib/orderRoomLogic'
import { serviceTitle } from './OrderBits'

/**
 * What in the client's document orders is waiting for them. It adds to the pages
 * it sits on and is not their source of truth, so it stays silent if it cannot
 * load.
 */
export function OrderAlerts() {
  const [alerts, setAlerts] = useState<OrderAlert[]>([])

  useEffect(() => {
    let cancelled = false
    const read = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const [orders, notices] = await Promise.all([apiListOrders(), apiGetNotifications({ pageSize: 50 })])
        if (!cancelled) setAlerts(orderAlerts(orders, notices.notifications))
      } catch { /* the page still works */ }
    }
    void read()
    document.addEventListener('visibilitychange', read)
    return () => { cancelled = true; document.removeEventListener('visibilitychange', read) }
  }, [])

  if (!alerts.length) return null
  return (
    <section aria-label="Order alerts" className="mb-6 rounded-xl border border-primary/30 bg-primary/5 p-4">
      <p className="font-semibold text-ink dark:text-white mb-2">Needs your attention</p>
      <ul className="space-y-1">
        {alerts.slice(0, 6).map(a => (
          <li key={a.key}>
            <Link href={a.href} className="text-body-sm text-ink dark:text-white underline">
              {a.serviceSlug ? `${serviceTitle(a.serviceSlug)}: ` : ''}{a.text}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
