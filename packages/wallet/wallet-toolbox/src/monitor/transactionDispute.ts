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
  let note: ReqHistoryNote | undefined
  for (let i = notes.length - 1; i >= 0 && note == null; i--) {
    if (TERMINAL_NOTE_SOURCES[notes[i].what] != null) note = notes[i]
  }
  if (note == null) return { txid: req.txid, reason: req.status, source: 'storage', competingTxs: [] }

  const when = text(note.when)
  // The reconcile task fails a request whose local parent is terminal with its
  // own verdict note; the parent txids are in the quarantine note that follows.
  const localParentVerdict =
    note.what === 'proactiveTerminalReconciliation' && note.providerStatus === LOCAL_PARENT_FAILED
  if (note.what === 'failedParentCascade' || localParentVerdict) {
    let parentNote: ReqHistoryNote | undefined = note
    if (localParentVerdict) {
      parentNote = undefined
      for (let i = notes.length - 1; i >= 0 && parentNote == null; i--) {
        if (notes[i].what === 'proactiveFailedParentQuarantine') parentNote = notes[i]
      }
    }
    const parents = normalizeCompetingTxids(text(parentNote?.parentTxids)?.split(','))
    return {
      txid: req.txid,
      reason: 'ancestorFailed',
      source: TERMINAL_NOTE_SOURCES[note.what],
      competingTxs: [],
      ...(parents.length > 0 ? { ancestorTxid: parents[0] } : {}),
      ...(when == null ? {} : { when })
    }
  }

  const detail = text(note.extraInfo) ?? text(note.description)
  return {
    txid: req.txid,
    reason: req.status,
    source: TERMINAL_NOTE_SOURCES[note.what],
    ...(typeof note.statusCode === 'number' ? { statusCode: note.statusCode } : {}),
    competingTxs: competingTxidsFromRejection(text(note.competingTxs)?.split(','), detail),
    ...(detail == null ? {} : { detail }),
    ...(when == null ? {} : { when })
  }
}
