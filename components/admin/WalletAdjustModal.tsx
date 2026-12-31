'use client'

import { useEffect, useState } from 'react'
import { apiAdjustClientWallet } from '@/lib/api'
import { Modal, formatCurrency, fullName } from '@/components/admin/AdminUI'

/** Adds to or takes from a client's wallet. The server checks the figures again. */
export function WalletAdjustModal({
  client,
  onClose,
  onDone,
}: {
  client: { id: string; first_name: string | null; last_name: string | null; wallet_balance: number } | null
  onClose: () => void
  onDone: (message: string, tone: 'success' | 'error') => void | Promise<void>
}) {
  const [amount, setAmount] = useState('')
  const [type, setType] = useState<'credit' | 'debit'>('credit')
  const [bucket, setBucket] = useState<'bonus' | 'purchased'>('bonus')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (client) { setAmount(''); setType('credit'); setBucket('bonus'); setReason(''); setError(null); setBusy(false) }
  }, [client])

  const parsed = Number(amount)
  const valid = amount !== '' && Number.isFinite(parsed) && parsed > 0 && reason.trim().length >= 3
  const projected = client ? client.wallet_balance + (type === 'credit' ? parsed : -parsed) : 0

  const submit = async () => {
    if (!client || !valid) {
      setError('Enter an amount above zero and a reason of at least 3 characters.')
      return
    }
    if (type === 'debit' && projected < 0) {
      setError(`Insufficient balance — this client only has ${formatCurrency(client.wallet_balance)}.`)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await apiAdjustClientWallet(client.id, parsed, type, reason.trim(), type === 'credit' ? bucket : 'purchased')
      await onDone(
        `Wallet ${type === 'credit' ? 'credited' : 'debited'} — new balance ${formatCurrency(res.balance)}.`,
        'success'
      )
    } catch (err) {
      setBusy(false)
      setError((err as Error)?.message || 'Could not adjust the wallet.')
    }
  }

  return (
    <Modal
      open={!!client}
      title={`Adjust wallet — ${fullName(client?.first_name, client?.last_name, 'client')}`}
      onClose={busy ? () => {} : onClose}
    >
      {client && (
        <p className="text-sm text-slate-400 mb-4">
          Current balance <span className="text-white font-semibold">{formatCurrency(client.wallet_balance)}</span>
        </p>
      )}

      <div className="grid grid-cols-2 gap-2 mb-4">
        {(['credit', 'debit'] as const).map(t => (
          <button
            key={t}
            onClick={() => setType(t)}
            className={`h-11 rounded-lg border text-sm font-semibold capitalize transition-colors ${
              type === t
                ? t === 'credit'
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-400'
                : 'bg-white/5 border-white/15 text-slate-400 hover:text-white'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {type === 'credit' ? (
        <fieldset className="mb-4 space-y-2">
          <legend className="text-xs font-semibold text-slate-300 mb-1.5 uppercase tracking-wide">Credit as</legend>
          {([
            ['bonus', 'Bonus', 'Expires 30 days from today.'],
            ['purchased', 'Purchased coins', 'Never expires. Use it to put back money the client paid.'],
          ] as const).map(([value, title, detail]) => (
            <label key={value} className="flex gap-2 text-sm text-slate-200 cursor-pointer">
              <input type="radio" name="wallet-bucket" checked={bucket === value} onChange={() => setBucket(value)} className="mt-1" />
              <span>{title}<span className="block text-xs text-slate-400">{detail}</span></span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="mb-4 text-xs text-slate-400">Taken from purchased coins only. Welcome and bonus credit is left as it is.</p>
      )}

      <label className="block text-xs font-semibold text-slate-300 mb-1.5 uppercase tracking-wide">
        Amount (₹)
      </label>
      <input
        type="number"
        min="0"
        step="0.01"
        value={amount}
        onChange={e => setAmount(e.target.value)}
        placeholder="0.00"
        className="w-full h-11 px-3.5 rounded-lg bg-white/8 border border-white/15 text-white text-sm placeholder:text-slate-500 focus:outline-none focus:border-[#C9A227]/60 mb-1.5"
      />
      {client && amount !== '' && Number.isFinite(parsed) && parsed > 0 && (
        <p className={`text-xs mb-4 ${projected < 0 ? 'text-rose-400' : 'text-slate-500'}`}>
          New balance would be {formatCurrency(projected)}
        </p>
      )}

      <label className="block text-xs font-semibold text-slate-300 mb-1.5 mt-3 uppercase tracking-wide">
        Reason (required)
      </label>
      <textarea
        value={reason}
        onChange={e => setReason(e.target.value)}
        rows={3}
        maxLength={500}
        placeholder="e.g. Refund for failed consultation on 12 Aug."
        className="w-full px-3.5 py-2.5 rounded-lg bg-white/8 border border-white/15 text-white text-sm placeholder:text-slate-500 focus:outline-none focus:border-[#C9A227]/60 resize-none"
      />

      {error && <p className="mt-2 text-xs text-rose-400">{error}</p>}

      <div className="mt-5 flex gap-3">
        <button
          onClick={onClose}
          disabled={busy}
          className="flex-1 h-11 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 font-semibold text-sm transition-colors disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          onClick={submit}
          disabled={busy || !valid}
          className="flex-1 h-11 rounded-lg bg-[#C9A227] hover:bg-[#D4AF37] text-[#0A0D14] font-bold text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {busy ? 'Applying…' : 'Apply adjustment'}
        </button>
      </div>
    </Modal>
  )
}
