import { TransactionDispute } from '../sdk/types'
import { transactionDisputeFromReq } from './transactionDispute'

/**
 * Internal helpers of the monitor tasks for the final verdict of a dispute.
 * No package entry point exports this module.
 */

/**
 * True when the current rejection of a request holds a final verdict: the
 * wallet recorded that a transaction which spends one of the same inputs is
 * mined deep enough.
 *
 * The request status is not examined, so the answer also holds while the
 * request is under review (`unfail`). A final verdict from before the request
 * last recovered no longer applies, and a request with no record is not
 * final: only a dispute record holds the fields of a final verdict.
 */
export function hasFinalDispute(req: { txid: string; history?: unknown }): boolean {
  // The reader returns nothing for a status that is not a rejection. Read the history as that of a rejected request.
  return transactionDisputeFromReq({ txid: req.txid, status: 'invalid', history: req.history })?.final === true
}

/** Input disputes remain eligible for proof recovery even after a final verdict. */
export function isInputDispute(dispute: TransactionDispute | undefined): dispute is TransactionDispute {
  return dispute?.reason === 'doubleSpend' || dispute?.reason === 'missingInputs'
}

/**
 * True for a dispute that a final verdict can end: an open dispute over an
 * input. A transaction that failed because of an ancestor, and one that the
 * network rejected for another reason, has no competing transaction.
 */
export function isOpenInputDispute(dispute: TransactionDispute | undefined): dispute is TransactionDispute {
  return isInputDispute(dispute) && dispute.final !== true
}
