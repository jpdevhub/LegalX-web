/**
 * LegalX service worker.
 *
 * Its whole purpose is to exist when nothing else does. With the tab closed
 * there is no page, no window and no JavaScript context, so the worker is the
 * only thing the browser can spin up to receive a push — which is why the spec
 * makes one mandatory rather than optional.
 *
 * Deliberately has no fetch handler. A worker that intercepts navigation can
 * serve a stale build after a deploy, and nothing here needs offline support;
 * the cost of getting caching wrong is far higher than the benefit.
 */

self.addEventListener('install', () => {
  // Take over immediately rather than waiting for every old tab to close.
  self.skipWaiting()
})

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})

// Same mapping as notificationHref in lib/orderRoomLogic.ts; a worker cannot import it.
const SCREEN_HASH = { order_chat: '#chat', order_call: '#chat', order_addons: '#addons', order_revision: '#revision' }

function orderTarget(url, screen) {
  if (screen === 'open_offers' && url === '/lawyer-dashboard/documents') return url + '?tab=offers'
  if (/^\/(orders|lawyer-dashboard\/documents)\/[^/?#]+$/.test(url)) return url + (SCREEN_HASH[screen] || '')
  return url
}

self.addEventListener('push', event => {
  let payload = {}
  try {
    payload = event.data ? event.data.json() : {}
  } catch {
    payload = { title: 'LegalX', body: event.data ? event.data.text() : '' }
  }

  const isCall = payload.kind === 'call'

  const options = {
    body: payload.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    // Groups replacements: a repeat ring for one call replaces its predecessor
    // rather than stacking a column of identical alerts.
    tag: payload.tag || 'legalx',
    renotify: isCall,
    // A call is worth interrupting for and should stay until it is dealt with;
    // anything else should not sit on screen demanding attention.
    requireInteraction: isCall,
    vibrate: isCall ? [400, 200, 400, 200, 400] : undefined,
    data: { url: orderTarget(payload.url || '/', payload.data && payload.data.screen) },
    actions: isCall ? [{ action: 'answer', title: 'Answer' }] : undefined,
  }

  // waitUntil keeps the worker alive long enough to show it. Without it the
  // browser is free to shut the worker down mid-call and nothing appears.
  event.waitUntil(
    self.registration.showNotification(payload.title || 'LegalX', options)
  )
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const target = (event.notification.data && event.notification.data.url) || '/'

  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })

    // A tab already on that page is only brought forward (and scrolled by hash):
    // reloading it would drop a call in progress.
    const want = new URL(target, self.location.origin)
    const there = all.find(c => new URL(c.url).pathname === want.pathname && 'focus' in c)
    if (there) {
      await there.focus()
      const at = new URL(there.url)
      // A query we did not ask for (?placed=1) must not turn a hash jump into a reload.
      if (!want.search) want.search = at.search
      if ((want.search || want.hash) && at.search + at.hash !== want.search + want.hash && 'navigate' in there) {
        try { await there.navigate(want.href) } catch { /* closed */ }
      }
      return
    }

    // Reuse a tab that is already open rather than piling up windows — but never
    // one in a consultation room or on an order, where navigating away would end
    // a call.
    const inCall = /^\/(consultation|orders|lawyer-dashboard\/documents)\/./
    for (const client of all) {
      if ('focus' in client && !inCall.test(new URL(client.url).pathname)) {
        await client.focus()
        if ('navigate' in client) {
          try { await client.navigate(target) } catch { /* cross-origin or closed */ }
        }
        return
      }
    }

    if (self.clients.openWindow) await self.clients.openWindow(target)
  })())
})
