'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ApiError, apiDeleteOwnAccount, apiLogout, isEndpointMissing } from '@/lib/api'
import { useSessionCheck } from '@/hooks/useSessionCheck'
import { SessionUnavailable } from '@/components/ui/SessionUnavailable'
import { Modal } from '@/components/admin/AdminUI'

/**
 * Closing your own account. Reached from a client's account page and from a
 * lawyer's settings; admins are removed from the admin panel instead.
 *
 * The backend decides whether it is allowed (an open order blocks it), so its
 * answer is shown as it is.
 */
export default function DeleteAccountPage() {
  const router = useRouter()
  const { session, retry } = useSessionCheck()

  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [comingSoon, setComingSoon] = useState(false)

  useEffect(() => {
    if (session?.status === 'signed-out') router.replace('/login?redirect_to=/account/delete')
    else if (session?.status === 'signed-in' && session.user.role === 'admin') router.replace('/admin')
  }, [session, router])

  if (session?.status === 'unavailable') return <SessionUnavailable onRetry={retry} />

  if (session?.status !== 'signed-in' || session.user.role === 'admin') {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="w-9 h-9 rounded-full border-2 border-primary/30 border-t-primary animate-spin" />
      </div>
    )
  }

  const back = session.user.role === 'lawyer' ? '/lawyer-dashboard/settings' : '/account'

  const remove = async () => {
    setBusy(true)
    setError(null)
    try {
      await apiDeleteOwnAccount()
      // Clears the cookies. The account is gone either way, so a refusal here
      // changes nothing.
      await apiLogout().catch(() => {})
      router.replace('/')
    } catch (err) {
      setBusy(false)
      if (isEndpointMissing(err)) {
        setComingSoon(true)
        setConfirming(false)
        return
      }
      setError(err instanceof ApiError
        ? err.message
        : 'We did not get an answer, so we cannot say whether your account was deleted. Reload this page to check.')
    }
  }

  return (
    <div className="max-w-[640px] mx-auto px-5 md:px-8 py-10 md:py-14">
      <Link href={back} className="text-body-sm text-muted dark:text-slate-400 hover:underline">← Back</Link>
      <h1 className="mt-4 text-ink dark:text-white font-bold" style={{ fontSize: 'clamp(24px, 4vw, 34px)' }}>
        Delete account
      </h1>
      <p className="mt-3 text-body-sm text-body-text dark:text-slate-300">
        This closes the account for <span className="font-semibold text-ink dark:text-white">{session.user.email}</span>.
      </p>
      <ul className="mt-4 space-y-2 list-disc pl-5 text-body-sm text-body-text dark:text-slate-300">
        <li>It is permanent. You will not be able to sign in again or get the account back.</li>
        <li>Your personal data is anonymised.</li>
        <li>Open orders have to be completed first.</li>
      </ul>

      {comingSoon ? (
        <p role="status" className="mt-8 p-4 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 text-body-sm text-ink dark:text-amber-200">
          Feature coming soon. Your account has not been changed.
        </p>
      ) : (
        <button
          type="button"
          onClick={() => { setError(null); setConfirming(true) }}
          className="mt-8 h-11 px-6 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-body-sm font-semibold transition-colors"
        >
          Delete my account
        </button>
      )}

      <Modal open={confirming} title="Delete your account?" onClose={busy ? () => {} : () => setConfirming(false)}>
        <p className="text-sm text-slate-300 leading-relaxed">
          Yeh permanent hai, aapka data anonymize ho jayega, open orders complete karne honge pehle.
        </p>
        {error && <p role="alert" className="mt-3 text-xs text-rose-400">{error}</p>}
        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={busy}
            className="flex-1 h-11 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 font-semibold text-sm transition-colors disabled:opacity-50"
          >
            Keep account
          </button>
          <button
            type="button"
            onClick={remove}
            disabled={busy}
            className="flex-1 h-11 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-bold text-sm transition-colors disabled:opacity-60"
          >
            {busy ? 'Deleting…' : 'Delete permanently'}
          </button>
        </div>
      </Modal>
    </div>
  )
}
