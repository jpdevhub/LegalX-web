import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: 'Service Delivery Policy',
  description:
    'How a document order on LegalX is accepted, fulfilled and delivered, and the timelines that apply at each step.',
}

/**
 * LegalX delivers legal documents and consultations, not physical goods, so
 * this stands in for a shipping policy — Razorpay's activation checklist asks
 * for one either way. Same rule as refund-policy: every timeline named here
 * is a real constant in lib/documentOrderFlow.ts, not a round number picked
 * for the page.
 */
export default function DeliveryPolicyPage() {
  return (
    <main className="bg-white dark:bg-surface-dark min-h-screen">
      <div className="max-w-3xl mx-auto px-5 md:px-0 py-20">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-body-sm text-muted dark:text-slate-400 hover:text-primary mb-10 transition-colors"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
          </svg>
          Back to Home
        </Link>

        <h1 className="text-ink dark:text-white font-bold text-4xl mb-2">Service Delivery Policy</h1>
        <p className="text-muted dark:text-slate-400 text-body-sm mb-12">Last updated: December 2026</p>

        <div className="space-y-10 text-ink dark:text-slate-300 leading-relaxed">
          <section>
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-3">What LegalX delivers</h2>
            <p>
              Everything on this platform is a service, not a physical product: a drafted legal document,
              or a live chat, voice or video consultation with a verified advocate. Nothing is shipped —
              delivery means the drafted file reaching your account, or the call connecting.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-3">1. Document orders</h2>
            <ol className="list-decimal list-inside space-y-2">
              <li>
                <strong>Assignment.</strong> Once payment is confirmed, your order is offered to an advocate
                who handles that document type. They have up to <strong>48 hours</strong> to accept it. If
                none does, the order is automatically cancelled and refunded — no action needed from you.
              </li>
              <li>
                <strong>Drafting.</strong> After acceptance, the advocate may request additional information
                or documents from you through the order page before they can proceed.
              </li>
              <li>
                <strong>Delivery.</strong> The finished document is uploaded to your order as a downloadable
                file. You get a notification the moment it is ready — there is no courier, and no physical
                copy is sent.
              </li>
              <li>
                <strong>Revision.</strong> If the draft needs a correction, you can request up to two rounds
                of revision directly from the order at no extra charge.
              </li>
            </ol>
            <p className="mt-3">
              Turnaround time depends on the document and is shown on each service page before you order —
              it starts from acceptance, not from payment, since the 48-hour acceptance window is separate
              from drafting time.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-3">2. Consultations</h2>
            <p>
              A consultation is delivered the moment the advocate joins the chat, call or video room —
              there is no separate delivery step afterwards. If an advocate does not join, that attempt is
              recorded as missed and is free, and you are welcome to try again or choose a different
              advocate who is online.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-3">3. If delivery is late</h2>
            <p>
              If an accepted order runs well past its stated turnaround, contact us with the order ID
              through <Link href="/contact" className="text-primary hover:underline">Contact</Link> and we
              will follow it up with the advocate directly. See the{' '}
              <Link href="/refund-policy" className="text-primary hover:underline">Refund &amp; Cancellation
              Policy</Link> for what happens if it cannot be delivered at all.
            </p>
          </section>
        </div>
      </div>
    </main>
  )
}
