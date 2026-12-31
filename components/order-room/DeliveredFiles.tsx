'use client'

import { useEffect, useState } from 'react'
import { apiGetDeliverables, type Deliverable } from '@/lib/orders'
import { groupVersions, type LoadState } from '@/lib/orderLogic'
import { formatWhen } from '@/components/sections/orders/OrderBits'
import { body, card, errorText, heading, message, secondary, small } from './ui'

export function fileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

interface Preview { id: string; url: string; isImage: boolean }

/** Every version of the document: the newest open, the older ones folded away. */
export function DeliveredFiles({ orderId, files, title, onRetry }: {
  orderId: string; files: LoadState<Deliverable[]>; title: string; onRetry: () => void
}) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url) }, [preview])

  /** The links last ten minutes, so one is fetched at the moment of opening. */
  async function freshUrl(id: string): Promise<string> {
    const url = (await apiGetDeliverables(orderId)).find(f => f.id === id)?.url
    if (!url) throw new Error('This file could not be opened. Please try again.')
    return url
  }

  async function open(f: Deliverable) {
    // Opened before waiting, or the browser blocks it as a pop-up.
    const tab = window.open('', '_blank')
    setError(null)
    try {
      const url = await freshUrl(f.id)
      if (tab) { tab.opener = null; tab.location.href = url }
      else setError('Your browser blocked the new tab. Allow pop-ups for this site, or use Preview.')
    } catch (err) { tab?.close(); setError(message(err)) }
  }

  async function show(f: Deliverable) {
    if (preview?.id === f.id) { setPreview(null); return }
    setBusy(f.id)
    setError(null)
    try {
      const res = await fetch(await freshUrl(f.id))
      if (!res.ok) throw new Error('This file could not be opened. Please try again.')
      // Typed by us, not by the response: it is shown inside our own page.
      const blob = new Blob([await res.arrayBuffer()], { type: f.mimeType })
      setPreview({ id: f.id, url: URL.createObjectURL(blob), isImage: f.mimeType.startsWith('image/') })
    } catch (err) { setError(message(err)) }
    setBusy(null)
  }

  const row = (f: Deliverable) => (
    <li key={f.id} className="rounded-lg bg-surface-soft dark:bg-white/5 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="block text-body-sm font-medium text-ink dark:text-white break-words">{f.fileName}</span>
          <span className={`block ${small}`}>{fileSize(f.sizeBytes)} · delivered {formatWhen(f.createdAt)}</span>
        </span>
        <span className="flex gap-2">
          <button onClick={() => void show(f)} disabled={busy !== null} aria-expanded={preview?.id === f.id} className={secondary}>
            {busy === f.id ? 'Loading…' : preview?.id === f.id ? 'Close preview' : 'Preview'}
          </button>
          <button onClick={() => void open(f)} className={secondary}>Open</button>
        </span>
      </div>
      {preview?.id === f.id && (preview.isImage
        // A blob in memory: next/image has nothing to optimise.
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={preview.url} alt={f.fileName} className="mt-3 max-w-full rounded-md" />
        : <iframe src={preview.url} title={`Preview of ${f.fileName}`} className="mt-3 w-full h-[70vh] rounded-md border border-hairline dark:border-white/10 bg-white" />)}
    </li>
  )

  const [latest, ...older] = files.status === 'ok' ? groupVersions(files.data) : []

  return (
    <section id="files" className={card} aria-label={title}>
      <h2 className={heading}>{title}{latest && <span className={`${small} ml-2 font-normal`}>Version {latest.version}</span>}</h2>
      {files.status === 'loading' && <p className={body}>Loading…</p>}
      {files.status === 'error' && (
        <p role="alert" className={errorText}>We could not load the files ({files.message}). <button onClick={onRetry} className="underline font-semibold">Try again</button></p>
      )}
      {files.status === 'ok' && !latest && <p className={body}>No file has been delivered yet.</p>}
      {error && <p role="alert" className={`${errorText} mb-3`}>{error}</p>}
      {latest && <ul className="space-y-2">{latest.files.map(row)}</ul>}
      {older.length > 0 && (
        <details className="mt-4">
          <summary className={`${body} cursor-pointer font-semibold`}>Older versions ({older.length})</summary>
          {older.map(v => (
            <div key={v.version} className="mt-3">
              <p className={`${small} mb-1`}>Version {v.version}</p>
              <ul className="space-y-2">{v.files.map(row)}</ul>
            </div>
          ))}
        </details>
      )}
    </section>
  )
}
