'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import type { LegalDocument } from '@/lib/documents'
import { govtDutyNote } from '@/lib/documents'
import { apiGetConfig, apiGetServiceLawyers, type ServiceLawyer, type ServiceLawyersResponse } from '@/lib/orders'
import { formatPaise, sortLawyers, toLoadState, type LawyerSort, type LoadState } from '@/lib/orderLogic'

/**
 * Who can do this document, and for how much.
 *
 * There is no fixed price on this page: each lawyer sets their own, so the price
 * is shown on each lawyer's card and nowhere else. The list comes from the
 * backend and only the backend — an empty answer is shown as "nobody is offering
 * this right now", and a failed request is shown as a failure, never as that.
 */
export function LawyerPicker({ doc }: { doc: LegalDocument }) {
  const [state, setState] = useState<LoadState<ServiceLawyersResponse>>({ status: 'loading' })
  const [windowHours, setWindowHours] = useState<number | null>(null)
  const [sort, setSort] = useState<LawyerSort>('price')

  // `attempt` re-runs the read. The first read starts from the initial
  // 'loading' state; "Try again" shows the skeleton and then bumps `attempt`.
  const [attempt, setAttempt] = useState(0)
  const load = useCallback(() => { setState({ status: 'loading' }); setAttempt(a => a + 1) }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const next = await toLoadState(() => apiGetServiceLawyers(doc.slug))
      if (!cancelled) setState(next)
    })()
    return () => { cancelled = true }
  }, [doc.slug, attempt])

  // The acceptance window is a server setting. If it cannot be read, the page
  // says "the acceptance window" rather than guessing a number.
  useEffect(() => {
    let cancelled = false
    apiGetConfig().then(c => { if (!cancelled) setWindowHours(c.accept_window_hours) }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  const lawyers = useMemo<ServiceLawyer[]>(
    () => (state.status === 'ok' ? sortLawyers(state.data.lawyers, sort) : []),
    [state, sort],
  )

  const govt = (state.status === 'ok' ? state.data.govtDuty : null) ?? govtDutyNote(doc.slug)
  const windowText = windowHours ? `${windowHours} hours` : 'the acceptance window'

  return (
    <section id="lawyers" className="py-14 bg-surface-soft dark:bg-[#111] border-b border-hairline dark:border-white/10 scroll-mt-20" aria-labelledby="lawyers-heading">
      <div className="max-w-[1400px] mx-auto px-5 md:px-16">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
          <div>
            <span className="text-label-caps text-primary uppercase tracking-widest block mb-2">Choose your lawyer</span>
            <h2 id="lawyers-heading" className="text-ink dark:text-white" style={{ fontSize: 'clamp(22px, 3vw, 32px)', fontWeight: 700, lineHeight: 1.2 }}>
              Lawyers offering {doc.title}
            </h2>
          </div>

          {state.status === 'ok' && lawyers.length > 1 && (
            <label className="flex items-center gap-2 text-body-sm text-body-text dark:text-slate-400">
              Sort by
              <select
                value={sort}
                onChange={e => setSort(e.target.value as LawyerSort)}
                className="px-3 py-2 text-body-sm text-ink dark:text-white border border-hairline dark:border-white/15 rounded-md bg-white dark:bg-white/5 focus:outline-none focus:border-primary"
              >
                <option value="price">Price — low to high</option>
                <option value="rating">Rating — high to low</option>
                <option value="turnaround">Turnaround — fastest</option>
              </select>
            </label>
          )}
        </div>

        <ul className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-8 text-body-sm text-body-text dark:text-slate-400">
          <li className="bg-white dark:bg-white/5 border border-hairline dark:border-white/10 rounded-md p-4">
            <strong className="text-ink dark:text-white block mb-0.5">Each lawyer sets their price</strong>
            You see it before you order. LegalX never charges a different amount.
          </li>
          <li className="bg-white dark:bg-white/5 border border-hairline dark:border-white/10 rounded-md p-4">
            <strong className="text-ink dark:text-white block mb-0.5">{windowText === 'the acceptance window' ? 'Time to accept' : `${windowText} to accept`}</strong>
            The lawyer has {windowText} to accept. Until then you can cancel and choose your refund: LX coins (default) or your original payment.
          </li>
          <li className="bg-white dark:bg-white/5 border border-hairline dark:border-white/10 rounded-md p-4">
            <strong className="text-ink dark:text-white block mb-0.5">Government fee is separate</strong>
            {govt ? <>{govt} — paid directly to the authority, not to LegalX or the lawyer.</> : 'Any government fee is paid directly to the authority, not to LegalX or the lawyer.'}
          </li>
        </ul>

        {state.status === 'loading' && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4" aria-busy="true" aria-label="Loading lawyers">
            {[1, 2, 3].map(i => <div key={i} className="h-44 rounded-xl bg-white dark:bg-white/5 border border-hairline dark:border-white/10 animate-pulse" />)}
          </div>
        )}

        {state.status === 'error' && (
          <div role="alert" className="bg-white dark:bg-white/5 border border-hairline dark:border-white/10 rounded-xl p-8 text-center">
            <p className="text-ink dark:text-white font-semibold mb-1">We could not load the lawyers just now.</p>
            <p className="text-body-sm text-body-text dark:text-slate-400 mb-4">This is a problem on our side, not a sign that nobody is available. Please try again.</p>
            <button onClick={load} className="inline-flex items-center gap-2 bg-primary text-white font-semibold px-6 py-2.5 rounded-md hover:bg-primary-hover transition-colors text-body-sm">
              Try again
            </button>
          </div>
        )}

        {state.status === 'ok' && lawyers.length === 0 && (
          <div className="bg-white dark:bg-white/5 border border-hairline dark:border-white/10 rounded-xl p-8 text-center">
            <p className="text-ink dark:text-white font-semibold mb-1">No lawyer is offering this service right now.</p>
            <p className="text-body-sm text-body-text dark:text-slate-400 mb-4">You can still talk to a verified lawyer about what you need, and ask them to help directly.</p>
            <Link href="/talk-to-lawyer" className="inline-flex items-center gap-2 bg-primary text-white font-semibold px-6 py-2.5 rounded-md hover:bg-primary-hover transition-colors text-body-sm">
              Talk to a lawyer
            </Link>
          </div>
        )}

        {state.status === 'ok' && lawyers.length > 0 && (
          <ul className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {lawyers.map(l => <LawyerCard key={l.slug} lawyer={l} docSlug={doc.slug} />)}
          </ul>
        )}
      </div>
    </section>
  )
}

function LawyerCard({ lawyer, docSlug }: { lawyer: ServiceLawyer; docSlug: string }) {
  const [photoBroken, setPhotoBroken] = useState(false)
  return (
    <li className="bg-white dark:bg-white/5 border border-hairline dark:border-white/10 rounded-xl p-5 flex flex-col">
      <div className="flex items-start gap-3 mb-4">
        <div className="w-12 h-12 rounded-full overflow-hidden bg-primary/10 flex items-center justify-center flex-shrink-0">
          {lawyer.photoUrl && !photoBroken
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={lawyer.photoUrl} alt="" className="w-full h-full object-cover" onError={() => setPhotoBroken(true)} />
            : <span className="text-primary font-bold text-body-sm">{lawyer.initials || 'LX'}</span>}
        </div>
        <div className="min-w-0">
          <p className="text-ink dark:text-white font-semibold leading-snug truncate">{lawyer.name || 'Advocate'}</p>
          <p className="text-[12px] text-muted">
            {lawyer.experience > 0 ? `${lawyer.experience} yrs experience` : 'Verified advocate'}
            {lawyer.languages.length > 0 && ` · ${lawyer.languages.slice(0, 3).join(', ')}`}
          </p>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 text-body-sm mb-5">
        <div>
          <dt className="text-label-caps text-muted">Rating</dt>
          <dd className="text-ink dark:text-white font-medium">
            {lawyer.reviewCount > 0 ? `${lawyer.rating.toFixed(1)} ★ (${lawyer.reviewCount})` : 'No reviews yet'}
          </dd>
        </div>
        <div>
          <dt className="text-label-caps text-muted">Turnaround</dt>
          <dd className="text-ink dark:text-white font-medium">
            {lawyer.turnaroundDays ? `${lawyer.turnaroundDays} day${lawyer.turnaroundDays === 1 ? '' : 's'}` : 'Not stated'}
          </dd>
        </div>
      </dl>

      <div className="mt-auto flex items-end justify-between gap-3 pt-4 border-t border-hairline dark:border-white/10">
        <div>
          <p className="text-label-caps text-muted">Lawyer&apos;s price</p>
          <p className="text-primary font-bold text-[22px] leading-tight">{formatPaise(lawyer.pricePaise)}</p>
        </div>
        <Link
          href={`/checkout/${docSlug}?lawyer=${encodeURIComponent(lawyer.slug)}`}
          className="inline-flex items-center gap-2 bg-primary text-white font-semibold px-5 py-2.5 rounded-md hover:bg-primary-hover transition-colors text-body-sm"
        >
          Order
        </Link>
      </div>
    </li>
  )
}
