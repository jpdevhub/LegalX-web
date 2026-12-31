/**
 * The lawyer's payout account form, with no React and no fetch.
 * Same rules as the backend's validateBankDetails, which checks them again.
 */

export interface BankForm {
  beneficiary: string
  accountNumber: string
  confirmAccountNumber: string
  ifsc: string
  bankName: string
}

/** Body of PUT /api/lawyers/me/bank-details. */
export interface BankDetailsInput {
  beneficiary: string
  accountNumber: string
  ifsc: string
  bankName: string
}

export const EMPTY_BANK_FORM: BankForm = {
  beneficiary: '', accountNumber: '', confirmAccountNumber: '', ifsc: '', bankName: '',
}

/** People copy account numbers and IFSCs in groups; the spaces are not part of them. */
const compact = (s: string) => s.replace(/\s/g, '')

export type BankFormErrors = Partial<Record<keyof BankForm, string>>

export function checkBankForm(form: BankForm): { input: BankDetailsInput } | { errors: BankFormErrors } {
  const input: BankDetailsInput = {
    beneficiary: form.beneficiary.trim(),
    accountNumber: compact(form.accountNumber),
    ifsc: compact(form.ifsc).toUpperCase(),
    bankName: form.bankName.trim(),
  }

  const errors: BankFormErrors = {}
  if (input.beneficiary.length < 2) errors.beneficiary = 'Enter the account holder name.'
  if (!/^\d{9,18}$/.test(input.accountNumber)) errors.accountNumber = 'Account number must be 9 to 18 digits.'
  // Asked for twice because the saved number is only ever shown masked, so a
  // mistyped digit could not be spotted afterwards.
  else if (compact(form.confirmAccountNumber) !== input.accountNumber) {
    errors.confirmAccountNumber = 'The two account numbers do not match.'
  }
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(input.ifsc)) errors.ifsc = 'IFSC must be 11 characters, like HDFC0001234.'
  if (input.bankName.length < 2) errors.bankName = 'Enter the bank name.'

  return Object.keys(errors).length ? { errors } : { input }
}
