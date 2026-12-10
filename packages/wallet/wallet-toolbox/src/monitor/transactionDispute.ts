import { ReqHistoryNote, TransactionDispute, TransactionDisputeSource } from '../sdk/types'

const TXID = /^[0-9a-f]{64}$/
const SPENT_BY = /already spent by tx ([0-9a-f]{64})/gi
const MAX_COMPETING_TXIDS = 24
/** `providerStatus` of the verdict the reconcile task derives from a failed local parent. */
export const LOCAL_PARENT_FAILED = 'LOCAL_PARENT_FAILED'

const TERMINAL_NOTE_SOURCES: Record<string, TransactionDisputeSource> = {
  arcSSETerminalRejection: 'arcSSE',
  proactiveTerminalReconciliation: 'reconcile',
  failedParentCascade: 'storage'
}

/**
 * Normalize a list of competing transaction ids: lowercase, 32-byte hex only,
 * no duplicates, bounded length.
 */
export function normalizeCompetingTxids(candidates: Iterable<unknown> | undefined): string[] {
  const txids: string[] = []
  for (const candidate of candidates ?? []) {
    if (typeof candidate !== 'string') continue
    const txid = candidate.trim().toLowerCase()
    if (!TXID.test(txid) || txids.includes(txid)) continue
    txids.push(txid)
    if (txids.length === MAX_COMPETING_TXIDS) break
  }
  return txids
}

/**
 * The competing transaction ids of a rejection. Uses the list the broadcast
 * service supplied. Falls back to the "already spent by tx <txid>" text of the
 * rejection detail when the service supplied no list.
 */
export function competingTxidsFromRejection(competingTxs: Iterable<unknown> | undefined, detail?: string): string[] {
  const listed = normalizeCompetingTxids(competingTxs)
  if (listed.length > 0 || detail == null) return listed
  return normalizeCompetingTxids(Array.from(detail.matchAll(SPENT_BY), match => match[1]))
}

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

function optionalWhen(note: ReqHistoryNote): { when?: string } {
  const when = text(note.when)
  return when == null ? {} : { when }
}

/**
 * The note that names the failed parents of a request, or undefined when the
 * terminal note does not report a failed ancestor.
 *
 * The storage cascade names the parents in its own note. The reconcile task
 * fails a request whose local parent is terminal with a verdict note; the
 * parent txids are in the quarantine note that follows.
 */
function failedAncestorNote(note: ReqHistoryNote, notes: ReqHistoryNote[]): { parents?: ReqHistoryNote } | undefined {
  if (note.what === 'failedParentCascade') return { parents: note }
  if (note.what !== 'proactiveTerminalReconciliation' || note.providerStatus !== LOCAL_PARENT_FAILED) return undefined
  return { parents: latestNote(notes, candidate => candidate.what === 'proactiveFailedParentQuarantine') }
}

function ancestorDispute(
  txid: string,
  note: ReqHistoryNote,
  parentNote: ReqHistoryNote | undefined
): TransactionDispute {
  const parents = normalizeCompetingTxids(text(parentNote?.parentTxids)?.split(','))
  return {
    txid,
    reason: 'ancestorFailed',
    source: TERMINAL_NOTE_SOURCES[note.what],
    competingTxs: [],
    ...(parents.length > 0 ? { ancestorTxid: parents[0] } : {}),
    ...optionalWhen(note)
  }
}

function rejectionDispute(txid: string, reason: 'doubleSpend' | 'invalid', note: ReqHistoryNote): TransactionDispute {
  const detail = text(note.extraInfo) ?? text(note.description)
  return {
    txid,
    reason,
    source: TERMINAL_NOTE_SOURCES[note.what],
    ...(typeof note.statusCode === 'number' ? { statusCode: note.statusCode } : {}),
    competingTxs: competingTxidsFromRejection(text(note.competingTxs)?.split(','), detail),
    ...(detail == null ? {} : { detail }),
    ...optionalWhen(note)
  }
}

/**
 * Describe why a broadcast request is terminally rejected, from its durable
 * state. Returns undefined unless the request status is `doubleSpend` or
 * `invalid`.
 *
 * The result lets an application warn its user after a restart, when the
 * `onTransactionDisputed` monitor callback is no longer available.
 */
export function transactionDisputeFromReq(req: {
  txid: string
  status: string
  history?: unknown
}): TransactionDispute | undefined {
  if (req.status !== 'doubleSpend' && req.status !== 'invalid') return undefined
  const notes = parseNotes(req.history)
  const note = latestNote(notes, candidate => TERMINAL_NOTE_SOURCES[candidate.what] != null)
  if (note == null) return { txid: req.txid, reason: req.status, source: 'storage', competingTxs: [] }
  const ancestor = failedAncestorNote(note, notes)
  if (ancestor != null) return ancestorDispute(req.txid, note, ancestor.parents)
  return rejectionDispute(req.txid, req.status, note)
}
