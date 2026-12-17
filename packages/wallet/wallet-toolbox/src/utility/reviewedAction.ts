import { Transaction, type CreateActionResult } from '@bsv/sdk'
import { getExactActionSpend } from './exactActionSpend'

/** Satoshi totals for one bound partial transaction. Negative total is a credit. */
export interface ActionCost {
  reference: string
  requestedOutputs: number
  recoveredInputs: number
  networkFee: number
  storageFee: number
  total: number
}

/** Read the local signer's quote after binding the caller's requested inputs and outputs. */
export function readActionCost(
  result: CreateActionResult,
  requestedOutputs: number,
  recoveredInputs: number
): Readonly<ActionCost> {
  const partial = result.signableTransaction
  const total = getExactActionSpend(result)
  if (!partial?.reference || total === undefined) throw new Error('The exact action cost is unavailable.')
  const tx = Transaction.fromAtomicBEEF(partial.tx)
  const networkFee = tx.getFee()
  const storageFee = total - requestedOutputs + recoveredInputs - networkFee
  if (
    ![networkFee, storageFee, requestedOutputs, recoveredInputs, Math.abs(total)].every(
      value => Number.isSafeInteger(value) && value >= 0 && value <= 21e14
    )
  )
    throw new Error('The action costs do not reconcile.')
  return Object.freeze({
    reference: partial.reference,
    requestedOutputs,
    recoveredInputs,
    networkFee,
    storageFee,
    total
  })
}

/** Local host callbacks. A missing or non-true decision never authorizes submission. */
export interface PermissionActionReview {
  label?: string
  confirm: (cost: Readonly<ActionCost>) => Promise<boolean>
  /** Check the current wallet context and persist a recovery reference before submission. */
  beforeSubmit: (cost: Readonly<ActionCost>) => Promise<boolean>
}
