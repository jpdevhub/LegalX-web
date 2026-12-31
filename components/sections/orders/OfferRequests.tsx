import Link from 'next/link'
import { formatPaise } from '@/lib/orderLogic'
import type { OfferRequest, ServiceLawyer } from '@/lib/orders'
import { body, card, heading, primary, small } from '@/components/order-room/ui'

/** Plain facts about a lawyer, for the client to decide on. No ranking (Bar Council rules). */
export function LawyerFacts({ lawyer }: { lawyer: ServiceLawyer }) {
  const facts = [
    lawyer.experience > 0 && `${lawyer.experience} year${lawyer.experience === 1 ? '' : 's'} of practice`,
    lawyer.reviewCount > 0 ? `${lawyer.rating}★ from ${lawyer.reviewCount} review${lawyer.reviewCount === 1 ? '' : 's'}` : 'No reviews yet',
    lawyer.languages.length > 0 && lawyer.languages.join(', '),
    lawyer.turnaroundDays && `ready in about ${lawyer.turnaroundDays} day${lawyer.turnaroundDays === 1 ? '' : 's'}`,
  ].filter(Boolean)
  return <p className={small}>{facts.join(' · ')}</p>
}

/** Lawyers whose price is above what was paid. Paying one of them gives them the order. */
export function OfferRequests({ orderId, requests }: { orderId: string; requests: OfferRequest[] }) {
  if (requests.length === 0) return null
  return (
    <section id="offers" className={card} aria-label="Lawyers asking for an extra payment">
      <h2 className={heading}>{requests.length === 1 ? 'A lawyer can take your order' : `${requests.length} lawyers can take your order`}</h2>
      <p className={`${body} mb-3`}>Their price is above what you paid. Pay the difference to one of them and the order is theirs. You do not have to: another lawyer may still take it at no extra cost.</p>
      <ul className="space-y-3">
        {requests.map(r => (
          <li key={r.id} className="rounded-lg bg-surface-soft dark:bg-white/5 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold text-ink dark:text-white">{r.lawyer.name || 'A verified lawyer'}</p>
              <p className={body}>{formatPaise(r.lawyer.pricePaise)} lawyer wants to take your order. Pay {formatPaise(r.extraPaise)} extra to assign it to them.</p>
              <LawyerFacts lawyer={r.lawyer} />
            </div>
            <Link href={`/orders/${orderId}/offers/${r.id}`} className={primary}>See and pay {formatPaise(r.extraPaise)}</Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
