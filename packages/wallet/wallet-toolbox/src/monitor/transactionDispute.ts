import { ReqHistoryNote, TransactionDispute, TransactionDisputeSource } from '../sdk/types'
import { normalizeCompetingTxids } from '../utility/competingTxids'
import {
  ARC_SSE_TERMINAL_NOTE,
  FAILED_PARENT_CASCADE_NOTE,
  FAILED_PARENT_QUARANTINE_NOTE,
  RECONCILE_TERMINAL_NOTE
} from '../utility/terminalReqNotes'
import {
  ancestorFailedDispute,
  BROADCAST_EVIDENCE_NOTES,
  CONFIRM_DOUBLE_SPEND_NOTE,
  disputeFromRecord,
  evidenceOf,
  joinEvidence,
  noteText as text,
  rejectionDispute,
  RejectionEvidence,
  TRANSACTION_DISPUTE_NOTE
} from '../utility/transactionDisputeRecord'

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

/**
 * True when a monitor verdict note records an input conflict. The note says
 * so itself; a note from before that field existed follows the request status.
 */
function isInputConflict(note: ReqHistoryNote, status: string): boolean {
  if (typeof note.inputConflict === 'boolean') return note.inputConflict
  return status === 'doubleSpend'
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
 * The dispute of a request that holds no dispute record: a request that a
 * version without records wrote, such as an older storage server. The
 * function rebuilds the dispute from the other notes of the request.
 */
function inferredDispute(txid: string, status: string, notes: ReqHistoryNote[]): TransactionDispute | undefined {
  const note = latestNote(notes, candidate => TERMINAL_NOTE_SOURCES.has(candidate.what))
  if (note == null) return broadcastDispute(txid, status, notes)
  const source = TERMINAL_NOTE_SOURCES.get(note.what) ?? 'storage'
  const parents = failedParents(note, notes)
  // A parent that the wallet itself declared invalid is not a dispute, and so
  // neither is a transaction that failed only because of it.
  if (parents != null) {
    return note.ancestorDisputed === false
      ? undefined
      : ancestorFailedDispute(txid, source, parents[0], optionalWhen(note))
  }
  return rejectionDispute(txid, source, isInputConflict(note, status), evidenceOf(note), optionalWhen(note))
}

/**
 * Describe why the network terminally rejected a broadcast request, from the
 * durable state of the request. Returns undefined when the request status is
 * not `doubleSpend` or `invalid`, and when the request is `invalid` by a
 * verdict of the wallet itself and not of the network.
 *
 * The code that decides a terminal verdict writes one dispute record into the
 * request history, in the same write. This function returns that record. It
 * rebuilds a dispute from the other notes only for a request with no record:
 * one that a version without records wrote.
 *
 * A record from before the request last recovered no longer applies. The
 * record and the status note of a recovery are both dated strictly later than
 * every earlier note of the request, so their order does not depend on a clock.
 *
 * The monitor builds the `onTransactionDisputed` payload with this function
 * from the request it wrote, and `Wallet.listTransactionDisputes` uses it on
 * the stored request. The two results are equal for the same rejection.
 *
 * The reason is that of the rejection, not the request status. A request that
 * the double spend review returned to `invalid` keeps the reason of the
 * rejection that the review did not disprove.
 */
export function transactionDisputeFromReq(req: {
  txid: string
  status: string
  history?: unknown
}): TransactionDispute | undefined {
  if (!REJECTED.has(req.status)) return undefined
  const notes = currentNotes(parseNotes(req.history))
  const record = latestNote(notes, candidate => candidate.what === TRANSACTION_DISPUTE_NOTE)
  if (record != null) return disputeFromRecord(req.txid, record)
  return inferredDispute(req.txid, req.status, notes)
}

/**
 * The number of blocks at which the wallet takes a mined transaction as
 * immutable: the default of `MonitorOptions.disputeFinalDepth`. The block that
 * holds the transaction counts as depth 1.
 */
export const DEFAULT_DISPUTE_FINAL_DEPTH = 100

/**
 * True when the current rejection of a request holds a final verdict: the
 * wallet recorded that a transaction which spends one of the same inputs is
 * mined deep enough. Reads the dispute record only.
 *
 * The request status is not examined, so the answer also holds while the
 * request is under review (`unfail`). A final verdict from before the request
 * last recovered no longer applies, and a request with no record is not final.
 */
export function hasFinalDispute(req: { txid: string; history?: unknown }): boolean {
  const notes = currentNotes(parseNotes(req.history))
  const record = latestNote(notes, candidate => candidate.what === TRANSACTION_DISPUTE_NOTE)
  return record != null && disputeFromRecord(req.txid, record)?.final === true
}

/**
 * True for a dispute that a final verdict can end: an open dispute over an
 * input. A transaction that failed because of an ancestor, and one that the
 * network rejected for another reason, has no competing transaction.
 */
export function isOpenInputDispute(dispute: TransactionDispute | undefined): dispute is TransactionDispute {
  if (dispute == null || dispute.final === true) return false
  return dispute.reason === 'doubleSpend' || dispute.reason === 'missingInputs'
}
