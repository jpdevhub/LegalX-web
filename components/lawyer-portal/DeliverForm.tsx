'use client'

import { useRef, useState } from 'react'
import { fileSize } from '@/components/order-room/DeliveredFiles'
import { message } from '@/components/order-room/ui'
import { apiDeliverFiles, apiUploadDeliverable } from '@/lib/orders'
import { createSubmitGate, MAX_DELIVERABLE_FILES, validateDeliverables } from '@/lib/orderLogic'

/** Uploads one to ten PDFs, then delivers them together as the next version. */
export function DeliverForm({ orderId, maxMb, onDelivered }: { orderId: string; maxMb: number; onDelivered: (version: number) => void }) {
  const [files, setFiles] = useState<File[]>([])
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const gate = useRef(createSubmitGate())
  // Uploaded already, so a retry after a failure sends only what is missing.
  const uploaded = useRef(new Map<File, string>())

  function pick(e: React.ChangeEvent<HTMLInputElement>) {
    // Added to what is there, so files can be chosen from more than one folder.
    const next = [...files, ...Array.from(e.target.files ?? [])]
    e.target.value = ''
    const bad = validateDeliverables(next, maxMb)
    setError(bad)
    if (!bad) setFiles(next)
  }

  async function deliver() {
    if (!gate.current.tryEnter()) return
    setError(null)
    try {
      const ids: string[] = []
      for (const [i, f] of files.entries()) {
        setProgress(`Uploading ${i + 1} of ${files.length}… please keep this page open`)
        const id = uploaded.current.get(f) ?? await apiUploadDeliverable(orderId, f)
        uploaded.current.set(f, id)
        ids.push(id)
      }
      setProgress('Delivering…')
      const { version } = await apiDeliverFiles(orderId, ids)
      uploaded.current.clear()
      setFiles([])
      onDelivered(version)
    } catch (err) { setError(message(err)) }
    setProgress(null)
    gate.current.leave()
  }

  const busy = progress !== null
  return (
    <div className="bg-[#0E1220] border border-white/8 rounded-2xl p-5 sm:p-6 mb-5">
      <h2 className="text-white font-semibold text-sm mb-1">Deliver the document</h2>
      <p className="text-slate-400 text-sm mb-3">
        PDF only, up to {MAX_DELIVERABLE_FILES} files of {maxMb} MB each. They go together as one version, and the client is told. They can accept it, ask for a revision, or report a problem.
      </p>
      <input ref={input} type="file" multiple accept=".pdf,application/pdf" onChange={pick} disabled={busy} aria-label="Choose the files to deliver" className="hidden" />
      {files.length > 0 && (
        <ul className="space-y-2 mb-3">
          {files.map((f, i) => (
            <li key={`${i}-${f.name}`} className="flex items-center justify-between gap-3 bg-white/5 rounded-lg px-4 py-2 text-sm">
              <span className="min-w-0 text-white truncate">{f.name} <span className="text-slate-500 text-xs">{fileSize(f.size)}</span></span>
              <button onClick={() => { setError(null); setFiles(files.filter(x => x !== f)) }} disabled={busy} aria-label={`Remove ${f.name}`} className="text-slate-400 hover:text-white text-xs underline disabled:opacity-50">Remove</button>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="text-red-300 text-sm mb-3">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        {files.length < MAX_DELIVERABLE_FILES && (
          <button onClick={() => input.current?.click()} disabled={busy} className="px-4 py-2.5 rounded-xl border border-white/15 text-slate-200 text-sm font-semibold disabled:opacity-50">{files.length ? 'Add another PDF' : 'Choose PDFs'}</button>
        )}
        {files.length > 0 && (
          <button onClick={() => void deliver()} disabled={busy} className="px-5 py-2.5 rounded-xl bg-[#C9A227] hover:bg-[#D4B840] text-[#0A0D14] text-sm font-bold disabled:opacity-50">
            {busy ? 'Working…' : `Deliver ${files.length === 1 ? 'this file' : `these ${files.length} files`}`}
          </button>
        )}
      </div>
      {progress && <p role="status" className="text-slate-400 text-xs mt-2">{progress}</p>}
    </div>
  )
}
