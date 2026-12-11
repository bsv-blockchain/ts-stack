import { ReqHistoryNote, TransactionDispute, TransactionDisputeReason, TransactionDisputeSource } from '../sdk/types'
import { competingTxidsFromRejection, normalizeCompetingTxids } from '../utility/competingTxids'
import {
  ARC_SSE_TERMINAL_NOTE,
  FAILED_PARENT_CASCADE_NOTE,
  FAILED_PARENT_QUARANTINE_NOTE,
  RECONCILE_TERMINAL_NOTE
} from '../utility/terminalReqNotes'

export { competingTxidsFromRejection, normalizeCompetingTxids } from '../utility/competingTxids'

/** `providerStatus` of the verdict the reconcile task derives from a failed local parent. */
export const LOCAL_PARENT_FAILED = 'LOCAL_PARENT_FAILED'

const TERMINAL_NOTE_SOURCES: ReadonlyMap<string, TransactionDisputeSource> = new Map([
  [ARC_SSE_TERMINAL_NOTE, 'arcSSE'],
  [RECONCILE_TERMINAL_NOTE, 'reconcile'],
  [FAILED_PARENT_CASCADE_NOTE, 'storage']
])

/** Statuses of a rejected request, and of one whose rejection is under review. */
const REJECTED = new Set(['invalid', 'doubleSpend'])
const REJECTED_OR_IN_REVIEW = new Set([...REJECTED, 'unfail'])
/** The note with which the broadcast path records the verdict of the broadcast services. */
const BROADCAST_VERDICT_NOTE = 'aggregateResults'
/** The note with which the broadcast path records its own check of the inputs of a rejected transaction. */
const CONFIRM_DOUBLE_SPEND_NOTE = 'confirmDoubleSpend'
/** A broadcast service note that reports a conflict with a transaction in the mempool. */
const MEMPOOL_CONFLICT_NOTE = 'postRawTxErrorMempoolConflict'
/**
 * The notes of a broadcast that can hold evidence of a rejection: the answers
 * of ARC, Arcade, WhatsOnChain and Bitails that judge the transaction, and the
 * wallet's own check of its inputs. Transport and service failures, such as a
 * reset connection or a result count that does not match, are not in the list.
 */
const BROADCAST_EVIDENCE_NOTES = new Set([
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

function parseNotes(history: unknown): ReqHistoryNote[] {
  let parsed: unknown = history
  if (typeof history === 'string') {
    try {
      parsed = JSON.parse(history)
    } catch {
      return []
    }
  }
  const notes = (parsed as { notes?: unknown } | null | undefined)?.notes
  if (!Array.isArray(notes)) return []
  return notes.filter(
    (note): note is ReqHistoryNote => note != null && typeof note === 'object' && typeof note.what === 'string'
  )
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function latestNote(notes: ReqHistoryNote[], matches: (note: ReqHistoryNote) => boolean): ReqHistoryNote | undefined {
  for (let i = notes.length - 1; i >= 0; i--) {
    if (matches(notes[i])) return notes[i]
  }
  return undefined
}

/**
 * True for the status note of a request that recovered: it left a rejected
 * status, or the review of its rejection, for a status that is neither.
 *
 * A request that enters the review, and one that the review returns to
 * `invalid`, did not recover: its rejection still stands.
 */
function recovered(note: ReqHistoryNote): boolean {
  if (note.what !== 'status') return false
  return REJECTED_OR_IN_REVIEW.has(String(note.status_was)) && !REJECTED_OR_IN_REVIEW.has(String(note.status_now))
}

/**
 * The notes of the current rejection: those written after the request last
 * recovered. A note from before that time describes a rejection that no
 * longer applies. Monitor tasks date a terminal note strictly later than every
 * earlier note of the request, so the comparison is strict.
 */
function currentNotes(notes: ReqHistoryNote[]): ReqHistoryNote[] {
  let recoveredAt = ''
  for (const note of notes) {
    const when = recovered(note) ? (text(note.when) ?? '') : ''
    if (when > recoveredAt) recoveredAt = when
  }
  if (recoveredAt === '') return notes
  return notes.filter(note => (text(note.when) ?? '') > recoveredAt)
}

function optionalWhen(note: ReqHistoryNote): { when?: string } {
  const when = text(note.when)
  return when == null ? {} : { when }
}

/**
 * The failed parents of a request, or undefined when the terminal note does
 * not report a failed ancestor.
 *
 * The storage cascade and the reconcile verdict name the direct parents in the
 * terminal note. An older reconcile verdict named them only in the quarantine
 * note that follows it.
 */
function failedParents(note: ReqHistoryNote, notes: ReqHistoryNote[]): string[] | undefined {
  const cascade = note.what === FAILED_PARENT_CASCADE_NOTE
  const localVerdict = note.what === RECONCILE_TERMINAL_NOTE && note.providerStatus === LOCAL_PARENT_FAILED
  if (!cascade && !localVerdict) return undefined
  const named =
    text(note.parentTxids) ??
    text(latestNote(notes, candidate => candidate.what === FAILED_PARENT_QUARANTINE_NOTE)?.parentTxids)
  return normalizeCompetingTxids(named?.split(','))
}

function ancestorDispute(txid: string, note: ReqHistoryNote, parents: string[]): TransactionDispute {
  return {
    txid,
    reason: 'ancestorFailed',
    source: TERMINAL_NOTE_SOURCES.get(note.what) ?? 'storage',
    competingTxs: [],
    ...(parents.length > 0 ? { ancestorTxid: parents[0] } : {}),
    ...optionalWhen(note)
  }
}

/** What one note says of a rejection, with the field names of each note kind made equal. */
interface RejectionEvidence {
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
  return text(note.arcStatus) ?? text(note.providerStatus) ?? text(note.txStatus)
}

/**
 * Read the evidence of one note. `provesSpentInput` is true when the evidence
 * shows that another transaction spent an input: a request is also recorded
 * as an input conflict when the network cannot find an input.
 */
function evidenceOf(note: ReqHistoryNote): RejectionEvidence {
  const statusCode = noteStatusCode(note)
  const detail = text(note.extraInfo) ?? text(note.description) ?? text(note.data)
  const competingTxs = competingTxidsFromRejection(text(note.competingTxs)?.split(','), detail)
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
 * Join the evidence of the notes of one broadcast attempt. Several services
 * can answer; the answers that prove a spent input give the status code and
 * the detail. An answer with neither such proof nor a validator status code
 * can be a service failure, so its text is not taken as the detail.
 */
function joinEvidence(all: RejectionEvidence[]): RejectionEvidence {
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
 * True when a monitor verdict note records an input conflict. The note says
 * so itself; a note from before that field existed follows the request status.
 */
function isInputConflict(note: ReqHistoryNote, status: string): boolean {
  if (typeof note.inputConflict === 'boolean') return note.inputConflict
  return status === 'doubleSpend'
}

/**
 * The dispute of a network rejection. The recorded verdict decides whether it
 * is an input conflict; the evidence only tells a proven double spend from
 * missing inputs. Text in the detail never turns another rejection into one.
 */
function rejectionDispute(
  txid: string,
  source: TransactionDisputeSource,
  inputConflict: boolean,
  evidence: RejectionEvidence,
  when: { when?: string }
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

function isBroadcastVerdict(note: ReqHistoryNote): boolean {
  return note.what === BROADCAST_VERDICT_NOTE
}

/**
 * The evidence notes of the broadcast attempt that ended with the verdict at
 * `verdictIndex`: those after the verdict of the attempt before it. An earlier
 * attempt can hold an answer that the wallet did not confirm.
 *
 * One of the two broadcast paths dates its verdict note before the wallet
 * checks the inputs, so the note of that check can follow the verdict.
 */
function attemptEvidence(notes: ReqHistoryNote[], verdictIndex: number): RejectionEvidence {
  let first = verdictIndex
  while (first > 0 && !isBroadcastVerdict(notes[first - 1])) first--
  let end = verdictIndex + 1
  while (end < notes.length && !isBroadcastVerdict(notes[end])) end++
  const before = notes.slice(first, verdictIndex).filter(note => BROADCAST_EVIDENCE_NOTES.has(note.what))
  const after = notes.slice(verdictIndex + 1, end).filter(note => note.what === CONFIRM_DOUBLE_SPEND_NOTE)
  return joinEvidence([...before, ...after].map(evidenceOf))
}

/**
 * The dispute of a request that no monitor task rejected: the verdict of the
 * broadcast call, if the history holds one.
 *
 * A request can also be `invalid` by a verdict of the wallet itself, such as a
 * proof that never arrived or request data that fails validation. The network
 * did not reject such a request, so it is not a dispute.
 */
function broadcastDispute(txid: string, status: string, notes: ReqHistoryNote[]): TransactionDispute | undefined {
  let index = notes.length - 1
  while (index >= 0 && !(isBroadcastVerdict(notes[index]) && REJECTED.has(String(notes[index].newReqStatus)))) index--
  if (index < 0) {
    // A doubleSpend status is always a verdict of the network.
    if (status !== 'doubleSpend') return undefined
    return rejectionDispute(txid, 'storage', true, joinEvidence([]), {})
  }
  const verdict = notes[index]
  const inputConflict = verdict.newReqStatus === 'doubleSpend'
  return rejectionDispute(txid, 'storage', inputConflict, attemptEvidence(notes, index), optionalWhen(verdict))
}

/**
 * Describe why the network terminally rejected a broadcast request, from the
 * durable state of the request. Returns undefined when the request status is
 * not `doubleSpend` or `invalid`, and when the request is `invalid` by a
 * verdict of the wallet itself and not of the network.
 *
 * The monitor builds the `onTransactionDisputed` payload with this function
 * from the request it wrote, and `Wallet.listTransactionDisputes` uses it on
 * the stored request. The two results are equal for the same rejection.
 *
 * The reason comes from the recorded evidence, not from the request status.
 * A request that the double spend review returned to `invalid` keeps the
 * reason of the rejection that the review did not disprove.
 */
export function transactionDisputeFromReq(req: {
  txid: string
  status: string
  history?: unknown
}): TransactionDispute | undefined {
  if (req.status !== 'doubleSpend' && req.status !== 'invalid') return undefined
  const notes = currentNotes(parseNotes(req.history))
  const note = latestNote(notes, candidate => TERMINAL_NOTE_SOURCES.has(candidate.what))
  if (note == null) return broadcastDispute(req.txid, req.status, notes)
  const parents = failedParents(note, notes)
  // A parent that the wallet itself declared invalid is not a dispute, and so
  // neither is a transaction that failed only because of it.
  if (parents != null) return note.ancestorDisputed === false ? undefined : ancestorDispute(req.txid, note, parents)
  const source = TERMINAL_NOTE_SOURCES.get(note.what) ?? 'storage'
  return rejectionDispute(req.txid, source, isInputConflict(note, req.status), evidenceOf(note), optionalWhen(note))
}
