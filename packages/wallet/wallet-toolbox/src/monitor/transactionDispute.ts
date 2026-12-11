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

const TERMINAL_STATUSES = new Set(['invalid', 'doubleSpend'])
const UNFAIL_REJECTED_NOTE = 'unfailProofRejected'
const SPENT_INPUT_TEXT = /already spent|utxo[_ ]spent|double[- ]?spend/i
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
 * True for a note that ends the rejection that earlier terminal notes describe:
 *
 * - the request left a terminal status;
 * - the request left the double spend review for a status that is not terminal;
 * - the double spend review found no proof and returned the request to `invalid`.
 *
 * A request that goes from the review directly to a terminal status with a new
 * terminal note is a new rejection, so that transition is not such a note.
 */
function endsEarlierRejection(note: ReqHistoryNote): boolean {
  if (note.what === UNFAIL_REJECTED_NOTE) return true
  if (note.what !== 'status') return false
  if (TERMINAL_STATUSES.has(String(note.status_was))) return true
  return note.status_was === 'unfail' && !TERMINAL_STATUSES.has(String(note.status_now))
}

/**
 * The time at which the last earlier rejection of the request ended, or ''
 * when none did. A terminal note from before that time describes a rejection
 * that no longer applies.
 */
function lastLeftTerminalAt(notes: ReqHistoryNote[]): string {
  let latest = ''
  for (const note of notes) {
    const when = endsEarlierRejection(note) ? (text(note.when) ?? '') : ''
    if (when > latest) latest = when
  }
  return latest
}

/** The terminal note that describes the current rejection, if one exists. */
function currentTerminalNote(notes: ReqHistoryNote[]): ReqHistoryNote | undefined {
  const leftAt = lastLeftTerminalAt(notes)
  const isCurrent = (note: ReqHistoryNote): boolean => leftAt === '' || (text(note.when) ?? '') > leftAt
  return latestNote(notes, note => TERMINAL_NOTE_SOURCES.has(note.what) && isCurrent(note))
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

/**
 * True when the recorded evidence shows that another transaction spent an
 * input. A request has status `doubleSpend` for each input conflict, and that
 * includes inputs that the network cannot find.
 */
function provesSpentInput(note: ReqHistoryNote, competingTxs: string[], detail: string | undefined): boolean {
  if (competingTxs.length > 0 || note.statusCode === ARC_INPUT_CONFLICT) return true
  if (note.arcStatus === 'DOUBLE_SPEND_ATTEMPTED' || note.providerStatus === 'DOUBLE_SPEND_ATTEMPTED') return true
  return detail != null && SPENT_INPUT_TEXT.test(detail)
}

function rejectionDispute(txid: string, status: 'doubleSpend' | 'invalid', note: ReqHistoryNote): TransactionDispute {
  const detail = text(note.extraInfo) ?? text(note.description)
  const competingTxs = competingTxidsFromRejection(text(note.competingTxs)?.split(','), detail)
  let reason: TransactionDisputeReason = status
  if (status === 'doubleSpend' && !provesSpentInput(note, competingTxs, detail)) reason = 'missingInputs'
  return {
    txid,
    reason,
    source: TERMINAL_NOTE_SOURCES.get(note.what) ?? 'storage',
    ...(typeof note.statusCode === 'number' ? { statusCode: note.statusCode } : {}),
    competingTxs,
    ...(detail == null ? {} : { detail }),
    ...optionalWhen(note)
  }
}

/**
 * Describe why a broadcast request is terminally rejected, from its durable
 * state. Returns undefined unless the request status is `doubleSpend` or
 * `invalid`.
 *
 * The monitor builds the `onTransactionDisputed` payload with this function
 * from the request it wrote, and `Wallet.listTransactionDisputes` uses it on
 * the stored request. The two results are equal for the same rejection.
 *
 * A request with no monitor note for its current rejection, for example one
 * that the broadcast call itself rejected, gets its status as the reason and
 * no further detail.
 */
export function transactionDisputeFromReq(req: {
  txid: string
  status: string
  history?: unknown
}): TransactionDispute | undefined {
  if (req.status !== 'doubleSpend' && req.status !== 'invalid') return undefined
  const notes = parseNotes(req.history)
  const note = currentTerminalNote(notes)
  if (note == null) return { txid: req.txid, reason: req.status, source: 'storage', competingTxs: [] }
  const parents = failedParents(note, notes)
  if (parents != null) return ancestorDispute(req.txid, note, parents)
  return rejectionDispute(req.txid, req.status, note)
}
