import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: 'Grievance Officer',
  description:
    'The grievance officer designated under the Information Technology Rules, 2021, and how to reach them about content or conduct on LegalX.',
}

/**
 * Required by Rule 3(2) of the IT (Intermediary Guidelines and Digital Media
 * Ethics Code) Rules, 2021: every intermediary must publish a named grievance
 * officer, their contact details, and how a complaint is handled.
 *
 * GRIEVANCE_OFFICER_NAME is deliberately a placeholder, not a guess. The Rules
 * require an actual appointed person — inventing one here would publish a
 * false legal declaration rather than fill in a copy gap. Set it once that
 * person is designated internally.
 */
const GRIEVANCE_OFFICER_NAME = '[Add the appointed officer’s full name]'
const GRIEVANCE_OFFICER_DESIGNATION = '[Add their designation, e.g. Grievance Officer]'
const GRIEVANCE_EMAIL = 'grievance@legalxonline.com'
const RESPONSE_ACK_HOURS = 24
const RESPONSE_RESOLVE_DAYS = 15

export default function GrievanceOfficerPage() {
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

        <h1 className="text-ink dark:text-white font-bold text-4xl mb-2">Grievance Officer</h1>
        <p className="text-muted dark:text-slate-400 text-body-sm mb-12">Last updated: December 2026</p>

        <div className="space-y-10 text-ink dark:text-slate-300 leading-relaxed">
          <section>
            <p>
              In accordance with the Information Technology Act, 2000 and the Information Technology
              (Intermediary Guidelines and Digital Media Ethics Code) Rules, 2021, the name and contact
              details of the Grievance Officer for LegalX Technologies Pvt. Ltd. are published below.
            </p>
          </section>

          <section className="rounded-xl border border-hairline dark:border-hairline-dark p-6 bg-surface-soft dark:bg-white/5">
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-4">Contact details</h2>
            <dl className="space-y-3">
              <div>
                <dt className="text-label-caps text-muted dark:text-slate-500 uppercase tracking-wide">Name</dt>
                <dd className="font-medium">{GRIEVANCE_OFFICER_NAME}</dd>
              </div>
              <div>
                <dt className="text-label-caps text-muted dark:text-slate-500 uppercase tracking-wide">Designation</dt>
                <dd className="font-medium">{GRIEVANCE_OFFICER_DESIGNATION}</dd>
              </div>
              <div>
                <dt className="text-label-caps text-muted dark:text-slate-500 uppercase tracking-wide">Email</dt>
                <dd>
                  <a href={`mailto:${GRIEVANCE_EMAIL}`} className="text-primary hover:underline font-medium">
                    {GRIEVANCE_EMAIL}
                  </a>
                </dd>
              </div>
              <div>
                <dt className="text-label-caps text-muted dark:text-slate-500 uppercase tracking-wide">Registered office</dt>
                <dd>LegalXOnline Private Limited, Nandlalpur, Kahalgaon, Bhagalpur, Bihar – 813222, India</dd>
              </div>
            </dl>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-3">What this office handles</h2>
            <p>
              Write to the Grievance Officer about content on the platform, the conduct of a lawyer or
              client, a complaint about the platform that has not been resolved through{' '}
              <Link href="/contact" className="text-primary hover:underline">Contact</Link>, or a request
              concerning your personal data under our{' '}
              <Link href="/privacy" className="text-primary hover:underline">Privacy Policy</Link>.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink dark:text-white mb-3">Response timelines</h2>
            <p>
              A complaint sent to the address above is acknowledged within{' '}
              <strong>{RESPONSE_ACK_HOURS} hours</strong> and resolved within{' '}
              <strong>{RESPONSE_RESOLVE_DAYS} days</strong> of receipt, as required under the Rules. A
              complaint about content that falls under the categories the Rules treat as more urgent —
              such as content that is unlawful on its face — is actioned within 72 hours of being reported.
            </p>
          </section>
        </div>
      </div>
    </main>
  )
}
