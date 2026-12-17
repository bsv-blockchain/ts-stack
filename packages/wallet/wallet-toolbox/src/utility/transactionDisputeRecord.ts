import { ReqHistoryNote, TransactionDispute, TransactionDisputeReason, TransactionDisputeSource } from '../sdk/types'
import { competingTxidsFromRejection, isTxidHex, normalizeCompetingTxids } from './competingTxids'
import { terminalNoteWhen } from './terminalReqNotes'

/**
 * The `what` value of the dispute record: the one request history note that
 * states what a terminal verdict means for the application.
 *
 * The code that decides a terminal verdict writes the record in the same
 * request write, from the answer it holds at that time. The dispute reader
 * returns the record and does not rebuild the dispute from the other notes.
 * A verdict of the wallet itself is recorded with `disputed: false`.
 */
export const TRANSACTION_DISPUTE_NOTE = 'transactionDispute'

/** The note with which the broadcast path records its own check of the inputs of a rejected transaction. */
export const CONFIRM_DOUBLE_SPEND_NOTE = 'confirmDoubleSpend'
/** A broadcast service note that reports a conflict with a transaction in the mempool. */
const MEMPOOL_CONFLICT_NOTE = 'postRawTxErrorMempoolConflict'
/**
 * The notes of a broadcast that can hold evidence of a rejection: the answers
 * of ARC, Arcade, WhatsOnChain and Bitails that judge the transaction, and the
 * wallet's own check of its inputs. Transport and service failures, such as a
 * reset connection or a result count that does not match, are not in the list.
 */
export const BROADCAST_EVIDENCE_NOTES: ReadonlySet<string> = new Set([
  'postRawTxDoubleSpend',
  'postRawTxError',
  MEMPOOL_CONFLICT_NOTE,
  'postRawTxErrorMissingInputs',
  'postRawsErrorMissingInputs',
  'postBeefGetTxDataError',
  CONFIRM_DOUBLE_SPEND_NOTE
])
const SPENT_INPUT_TEXT = /already spent|utxo[_ ]spent|mempool[- ]conflict|double[- ]?spend/i
const ARC_INPUT_CONFLICT = 466
const REASONS: ReadonlySet<string> = new Set(['doubleSpend', 'missingInputs', 'invalid', 'ancestorFailed'])
const SOURCES: ReadonlySet<string> = new Set(['arcSSE', 'reconcile', 'storage'])

export function noteText(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** What one answer says of a rejection, with the field names of each note kind made equal. */
export interface RejectionEvidence {
  statusCode?: number
  detail?: string
  competingTxs: string[]
  provesSpentInput: boolean
}

/** The status code of a note. Monitor notes name it `statusCode`; broadcast notes name it `status`. */
function noteStatusCode(note: ReqHistoryNote): number | undefined {
  if (typeof note.statusCode === 'number') return note.statusCode
  // Only the ARC validator codes describe a rejection. Another HTTP status,
  // such as 503, is a transport result and says nothing of the transaction.
  const status = Number(note.status)
  return note.status != null && Number.isInteger(status) && status >= 460 && status <= 475 ? status : undefined
}

function noteProviderStatus(note: ReqHistoryNote): string | undefined {
  return noteText(note.arcStatus) ?? noteText(note.providerStatus) ?? noteText(note.txStatus)
}

/**
 * Read the evidence of one note. `provesSpentInput` is true when the evidence
 * shows that another transaction spent an input: a request is also recorded
 * as an input conflict when the network cannot find an input.
 */
export function evidenceOf(note: ReqHistoryNote): RejectionEvidence {
  const statusCode = noteStatusCode(note)
  const detail = noteText(note.extraInfo) ?? noteText(note.description) ?? noteText(note.data)
  const competingTxs = competingTxidsFromRejection(noteText(note.competingTxs)?.split(','), detail)
  const provesSpentInput =
    competingTxs.length > 0 ||
    statusCode === ARC_INPUT_CONFLICT ||
    noteProviderStatus(note) === 'DOUBLE_SPEND_ATTEMPTED' ||
    note.what === MEMPOOL_CONFLICT_NOTE ||
    // The wallet's own check found an input of the transaction spent on chain.
    (note.what === CONFIRM_DOUBLE_SPEND_NOTE && Number(note.inputsSpent) > 0) ||
    (detail != null && SPENT_INPUT_TEXT.test(detail))
  return {
    ...(statusCode == null ? {} : { statusCode }),
    ...(detail == null ? {} : { detail }),
    competingTxs,
    provesSpentInput
  }
}

/**
 * Join the evidence of the answers of one broadcast attempt. Several services
 * can answer; the answers that prove a spent input give the status code and
 * the detail. An answer with neither such proof nor a validator status code
 * can be a service failure, so its text is not taken as the detail.
 */
export function joinEvidence(all: RejectionEvidence[]): RejectionEvidence {
  const proving = all.filter(one => one.provesSpentInput)
  const from = proving.length > 0 ? proving : all.filter(one => one.statusCode != null)
  const statusCode = from.find(one => one.statusCode != null)?.statusCode
  const detail = from.find(one => one.detail != null)?.detail
  return {
    ...(statusCode == null ? {} : { statusCode }),
    ...(detail == null ? {} : { detail }),
    competingTxs: normalizeCompetingTxids(proving.flatMap(one => one.competingTxs)),
    provesSpentInput: proving.length > 0
  }
}

/**
 * The dispute of a network rejection. The verdict decides whether it is an
 * input conflict; the evidence only tells a proven double spend from missing
 * inputs. Text in the detail never turns another rejection into one.
 */
export function rejectionDispute(
  txid: string,
  source: TransactionDisputeSource,
  inputConflict: boolean,
  evidence: RejectionEvidence,
  when: { when?: string } = {}
): TransactionDispute {
  let reason: TransactionDisputeReason = 'invalid'
  if (inputConflict) reason = evidence.provesSpentInput ? 'doubleSpend' : 'missingInputs'
  return {
    txid,
    reason,
    source,
    ...(evidence.statusCode == null ? {} : { statusCode: evidence.statusCode }),
    competingTxs: evidence.competingTxs,
    ...(evidence.detail == null ? {} : { detail: evidence.detail }),
    ...when
  }
}

/** The dispute of a transaction that failed because the network rejected one of its ancestors. */
export function ancestorFailedDispute(
  txid: string,
  source: TransactionDisputeSource,
  ancestorTxid: string | undefined,
  when: { when?: string } = {}
): TransactionDispute {
  return {
    txid,
    reason: 'ancestorFailed',
    source,
    competingTxs: [],
    ...(ancestorTxid == null ? {} : { ancestorTxid }),
    ...when
  }
}

/**
 * The dispute of a broadcast call that ended with a rejected request status.
 *
 * @param answers the notes of the broadcast services for this attempt only
 * @param inputsSpent how many inputs the wallet's own check found spent
 * @param competingTxs the competing txids of this attempt
 */
export function broadcastRejectionDispute(
  txid: string,
  inputConflict: boolean,
  answers: ReqHistoryNote[],
  inputsSpent: number,
  competingTxs: string[]
): TransactionDispute {
  const evidence = answers.filter(note => BROADCAST_EVIDENCE_NOTES.has(note.what)).map(evidenceOf)
  const known = normalizeCompetingTxids(competingTxs)
  if (inputsSpent > 0 || known.length > 0) evidence.push({ competingTxs: known, provesSpentInput: true })
  return rejectionDispute(txid, 'storage', inputConflict, joinEvidence(evidence))
}

/**
 * Add the dispute record to a request that just received a terminal verdict.
 * Call it inside the request write, after the note of the verdict, on the
 * request object of that write. Pass no dispute for a verdict of the wallet
 * itself.
 *
 * The record is dated strictly later than every other note of the request,
 * so it does not depend on the clock of the code that wrote those notes.
 */
export function addDisputeRecord(
  req: { history: { notes?: ReqHistoryNote[] }; addHistoryNote: (note: ReqHistoryNote) => void },
  dispute: TransactionDispute | undefined
): void {
  const when = terminalNoteWhen(req.history.notes)
  if (dispute == null) {
    req.addHistoryNote({ when, what: TRANSACTION_DISPUTE_NOTE, disputed: false })
    return
  }
  req.addHistoryNote({
    when,
    what: TRANSACTION_DISPUTE_NOTE,
    disputed: true,
    reason: dispute.reason,
    source: dispute.source,
    ...(dispute.statusCode == null ? {} : { statusCode: dispute.statusCode }),
    ...(dispute.competingTxs.length > 0 ? { competingTxs: dispute.competingTxs.join(',') } : {}),
    ...(dispute.detail == null ? {} : { detail: dispute.detail.slice(0, 512) }),
    ...(dispute.ancestorTxid == null ? {} : { ancestorTxid: dispute.ancestorTxid }),
    ...finalFields(dispute.final, dispute.winnerTxid)
  })
}

/** The fields of a final verdict. A verdict is final only with the txid of the transaction that won. */
function finalFields(final: unknown, winnerTxid: unknown): { final?: true; winnerTxid?: string } {
  return final === true && isTxidHex(winnerTxid) ? { final: true, winnerTxid } : {}
}

/**
 * The final form of an open dispute over an input: `winnerTxid` spends one of
 * the same inputs and is mined deep enough. The wallet proved that another
 * transaction spent an input, so the reason is `doubleSpend`, also for a
 * dispute that began as `missingInputs`. `winnerTxid` is the first of
 * `competingTxs`.
 */
export function finalDispute(dispute: TransactionDispute, winnerTxid: string): TransactionDispute {
  const winner = winnerTxid.toLowerCase()
  // The time of the open record is not the time of the final verdict.
  const open = { ...dispute }
  delete open.when
  return {
    ...open,
    reason: 'doubleSpend',
    competingTxs: normalizeCompetingTxids([winner, ...dispute.competingTxs]),
    final: true,
    winnerTxid: winner
  }
}

/**
 * Read a dispute record. Returns undefined for the record of a verdict of the
 * wallet itself, and for a record whose reason or source is not known: storage
 * content is not trusted to be well formed.
 */
export function disputeFromRecord(txid: string, record: ReqHistoryNote): TransactionDispute | undefined {
  const reason = noteText(record.reason)
  const source = noteText(record.source)
  if (record.disputed !== true || reason == null || source == null) return undefined
  if (!REASONS.has(reason) || !SOURCES.has(source)) return undefined
  const detail = noteText(record.detail)
  const when = noteText(record.when)
  return {
    txid,
    reason: reason as TransactionDisputeReason,
    source: source as TransactionDisputeSource,
    ...(typeof record.statusCode === 'number' ? { statusCode: record.statusCode } : {}),
    competingTxs: normalizeCompetingTxids(noteText(record.competingTxs)?.split(',')),
    ...(detail == null ? {} : { detail }),
    ...(isTxidHex(record.ancestorTxid) ? { ancestorTxid: record.ancestorTxid } : {}),
    ...(when == null ? {} : { when }),
    ...finalFields(record.final, record.winnerTxid)
  }
}
