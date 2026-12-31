import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: 'Refund & Cancellation Policy',
  description:
    'When a document order or wallet top-up on LegalX is refundable, how a refund is paid out, and how long it takes.',
}

/**
 * What is written here is what the code actually does, not a standard
 * boilerplate policy — each rule below has a matching guard in
 * lib/documentOrderFlow.ts or lib/consultation.ts, and this page is the one
 * place both are stated together for a client to read before they order.
 */
export default function RefundPolicyPage() {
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

        <h1 className="text-ink dark:text-white font-bold text-4xl mb-2">Refund &amp; Cancellation Policy</h1>
        <p className="text-muted dark:text-slate-400 text-body-sm mb-12">Last updated: December 2026</p>

        <div className="space-y-10 text-ink dark:text-slate-300 leading-relaxed">
          <section>
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-3">1. Document services</h2>
            <p>
              A document order can be cancelled for a <strong>refund of its price any time before the advocate
              assigned to it accepts the order</strong>. Cancel it yourself from My Orders, or simply wait:
              an advocate has 48 hours to accept, and if that window passes without a response the order
              is cancelled and refunded automatically — you do not need to ask.
            </p>
            <p className="mt-3">
              If a <strong>platform fee</strong> was shown at checkout, it is non-refundable, even if the
              order is cancelled. What comes back is the price of the document.
            </p>
            <p className="mt-3">
              Once an advocate has accepted and started work, the order can no longer be cancelled for a
              refund from your side, because drafting has begun. If the delivered document does not match
              what was ordered, you can request up to two rounds of revision at no extra cost from the
              order page. For a further revision the advocate may do it free, or quote a price of no more
              than the order price, which you can accept or decline. If a revision does not resolve it, raise it through{' '}
              <Link href="/contact" className="text-primary hover:underline">Contact</Link> or from the
              order itself — our team reviews the order, and a cancellation and refund at that stage is
              decided case by case rather than automatically, since work may already be complete.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-3">2. Consultations (chat, voice, video)</h2>
            <p>
              A consultation is billed only for the time you are actually connected with the advocate, by
              the minute, at the rate shown before you start. <strong>A call that is never answered is never
              charged</strong> — if an advocate does not join, the attempt is recorded as missed and nothing
              is deducted from your balance. There is nothing to refund on a connected consultation, because
              you are charged only for time that took place.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-3">3. Wallet top-ups and LX Coins</h2>
            <p>
              Every new account starts with a ₹100 welcome credit. That credit is a promotion, not a
              purchase — it was never paid for, so it is never converted to cash. It expires 3 months after
              you sign up. Any bonus credit we add to your wallet expires 30 days after it is given. Both
              are spent before anything you add yourself.
            </p>
            <p className="mt-3">
              Coins you buy by adding money to your wallet are <strong>non-refundable once the top-up is
              credited</strong>. They do not expire, and can be used for any consultation or document order
              on the platform at any time. If a top-up payment was taken but the balance was not credited,
              contact us with the payment ID shown on the failure message and we will correct it without
              asking you to raise a dispute with your bank.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-3">4. How a refund reaches you</h2>
            <p>
              <strong>If you paid from your LX wallet</strong>, the refund returns to the wallet straight
              away, to the same balance it was spent from. Welcome or bonus credit comes back with its
              original expiry date. Money in the wallet can be spent on LegalX services, and is not paid
              out to a bank account or card.
            </p>
            <p className="mt-3">
              <strong>If you paid directly by card, UPI or netbanking</strong>, you choose: the wallet,
              which is instant, or the payment method you used, through Razorpay. Razorpay and your bank
              typically take <strong>5–7 business days</strong> to settle it, which is outside our
              control. If an order is cancelled automatically and you have not chosen, the refund goes to
              your wallet.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-3">5. Questions about a specific order</h2>
            <p>
              Each order and consultation is a record on your account, so a dispute is resolved faster with
              the order ID or consultation date to hand. Reach us through{' '}
              <Link href="/contact" className="text-primary hover:underline">Contact</Link>, or see the{' '}
              <Link href="/grievance-officer" className="text-primary hover:underline">Grievance Officer</Link>{' '}
              page if an earlier request was not resolved to your satisfaction.
            </p>
          </section>
        </div>
      </div>
    </main>
  )
}
