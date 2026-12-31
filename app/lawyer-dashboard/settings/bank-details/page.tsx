'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ApiError, apiGetLawyerBankDetails, apiSaveLawyerBankDetails, type LawyerBankDetails } from '@/lib/api'
import { toLoadState, type LoadState } from '@/lib/orderLogic'
import { checkBankForm, EMPTY_BANK_FORM, type BankForm, type BankFormErrors } from '@/lib/bankDetails'

const inputCls = 'w-full h-10 px-3.5 rounded-lg bg-white/5 border text-white text-sm placeholder:text-slate-600 focus:outline-none focus:border-[#C9A227]/60 transition-all disabled:opacity-60'

const FIELDS: {
  key: keyof BankForm
  label: string
  placeholder?: string
  hint?: string
  numeric?: boolean
  upper?: boolean
  maxLength: number
}[] = [
  { key: 'beneficiary', label: 'Account holder name', hint: 'Exactly as the bank has it', maxLength: 120 },
  { key: 'bankName', label: 'Bank name', maxLength: 120 },
  // Longer than 18 digits, because people type and paste them with spaces.
  { key: 'accountNumber', label: 'Account number', numeric: true, maxLength: 30 },
  { key: 'confirmAccountNumber', label: 'Confirm account number', hint: 'Type it again', numeric: true, maxLength: 30 },
  { key: 'ifsc', label: 'IFSC', placeholder: 'ABCD0123456', upper: true, maxLength: 15 },
]

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
}

export default function BankDetailsPage() {
  const [state, setState] = useState<LoadState<LawyerBankDetails | null>>({ status: 'loading' })
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState<BankForm>(EMPTY_BANK_FORM)
  const [errors, setErrors] = useState<BankFormErrors>({})
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const load = useCallback(async () => {
    setState(await toLoadState(apiGetLawyerBankDetails))
  }, [])

  useEffect(() => { (async () => { await load() })() }, [load])

  const details = state.status === 'ok' ? state.data : null

  const closeForm = () => {
    // The typed account number does not outlive the form.
    setForm(EMPTY_BANK_FORM)
    setErrors({})
    setSaveError(null)
    setEditing(false)
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (saving) return
    const checked = checkBankForm(form)
    if ('errors' in checked) {
      setErrors(checked.errors)
      setSaveError(null)
      return
    }

    setErrors({})
    setSaveError(null)
    setSaving(true)
    try {
      const details = await apiSaveLawyerBankDetails(checked.input)
      setState({ status: 'ok', data: details })
      closeForm()
      setSaved(true)
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) {
        setSaveError(err.message)
        return
      }
      // No clear answer: the change may have been saved, so ask the server.
      const now = await toLoadState(apiGetLawyerBankDetails)
      if (now.status === 'ok' && now.data && now.data.addedAt !== details?.addedAt
        && now.data.accountNumberMasked?.endsWith(checked.input.accountNumber.slice(-4))) {
        setState(now)
        closeForm()
        setSaved(true)
      } else {
        setSaveError(now.status === 'ok'
          ? 'Your bank details were not saved. Please try again.'
          : 'Could not confirm the change. Check your connection and try again.')
      }
    } finally {
      setSaving(false)
    }
  }

  const showForm = state.status === 'ok' && (editing || !details)

  return (
    <div className="p-6 lg:p-8 max-w-3xl">
      <Link href="/lawyer-dashboard/settings" className="inline-block mb-4 text-sm text-slate-400 hover:text-white transition-colors">
        ← Settings
      </Link>
      <h1 className="text-white text-2xl font-bold">Bank Details</h1>
      <p className="text-slate-400 text-sm mt-1 mb-8">The account your payouts are sent to</p>

      {saved && (
        <div role="status" className="mb-6 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-sm text-emerald-300">
          Bank details saved.
        </div>
      )}

      {state.status === 'loading' && (
        <div className="h-48 bg-[#0E1220] border border-white/8 rounded-2xl animate-pulse" />
      )}

      {state.status === 'error' && (
        <div className="bg-[#0E1220] border border-white/8 rounded-2xl p-6">
          <p className="text-sm text-red-300">Could not load your bank details. {state.message}</p>
          <button
            onClick={() => { setState({ status: 'loading' }); void load() }}
            className="mt-4 px-4 py-2 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 text-sm font-semibold transition-colors"
          >
            Try again
          </button>
        </div>
      )}

      <div className="space-y-5">
        {details && (
          <section className="bg-[#0E1220] border border-white/8 rounded-2xl p-5 sm:p-6">
            <div className="flex items-center justify-between gap-4 mb-5 pb-4 border-b border-white/8">
              <h2 className="text-white font-semibold text-base">Account on file</h2>
              {!editing && (
                <button
                  onClick={() => { setSaved(false); setEditing(true) }}
                  className="px-4 py-2 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 text-sm font-semibold transition-colors"
                >
                  Change account
                </button>
              )}
            </div>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[
                ['Account holder name', details.beneficiary],
                ['Bank name', details.bankName],
                ['Account number', details.accountNumberMasked],
                ['IFSC', details.ifsc],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-1">{label}</dt>
                  <dd className="text-sm text-white break-words">{value || 'Not available'}</dd>
                </div>
              ))}
            </dl>
            {details.addedAt && <p className="mt-5 text-xs text-slate-500">Last updated {fmtDate(details.addedAt)}</p>}
          </section>
        )}

        {showForm && (
          <form onSubmit={handleSubmit} noValidate autoComplete="off" className="bg-[#0E1220] border border-white/8 rounded-2xl p-5 sm:p-6">
            <h2 className="text-white font-semibold text-base">{details ? 'New account' : 'Add your bank account'}</h2>
            <p className="text-slate-400 text-sm mt-1 mb-5 pb-4 border-b border-white/8">
              {details
                ? 'This replaces the account on file, so every field is needed.'
                : 'Payouts are held until an account is added.'}
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {FIELDS.map(f => {
                const error = errors[f.key]
                const note = error ?? f.hint
                return (
                  <div key={f.key}>
                    <label htmlFor={`bank-${f.key}`} className="block text-xs font-semibold text-slate-400 uppercase tracking-wide mb-1.5">
                      {f.label}<span className="text-red-400 ml-0.5">*</span>
                    </label>
                    <input
                      id={`bank-${f.key}`}
                      className={`${inputCls} ${error ? 'border-red-500/50' : 'border-white/10'}`}
                      value={form[f.key]}
                      onChange={e => {
                        const value = f.upper ? e.target.value.toUpperCase() : e.target.value
                        setForm(prev => ({ ...prev, [f.key]: value }))
                      }}
                      disabled={saving}
                      inputMode={f.numeric ? 'numeric' : undefined}
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={f.maxLength}
                      placeholder={f.placeholder}
                      aria-invalid={!!error}
                      aria-describedby={note ? `bank-${f.key}-note` : undefined}
                    />
                    {note && (
                      <p id={`bank-${f.key}-note`} className={`text-xs mt-1 ${error ? 'text-red-400' : 'text-slate-500'}`}>{note}</p>
                    )}
                  </div>
                )
              })}
            </div>

            {saveError && (
              <div role="alert" className="mt-5 p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-sm text-red-300">
                {saveError}
              </div>
            )}

            <div className="mt-6 flex gap-3">
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-[#C9A227] hover:bg-[#D4B840] text-[#0A0D14] text-sm font-bold transition-all disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save bank details'}
              </button>
              {details && (
                <button
                  type="button"
                  onClick={closeForm}
                  disabled={saving}
                  className="px-5 py-2.5 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 text-sm font-semibold transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
