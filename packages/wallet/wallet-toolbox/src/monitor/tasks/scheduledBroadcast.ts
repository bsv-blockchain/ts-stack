import { isTxidHex } from '../../utility/competingTxids'
import { arraysEqual, doubleSha256BE } from '../../utility/utilityHelpers'
import { asString } from '../../utility/utilityHelpers.noBuffer'
import type { Beef } from '@bsv/sdk'
import type { EntityProvenTxReq } from '../../storage/schema/entities/EntityProvenTxReq'

/** Host decision for a complete scheduled group, after proof repair and before any provider call. */
export interface ScheduledBroadcast {
  readonly requests: ReadonlyArray<{
    readonly txid: string
    readonly createdAtMs: number
    readonly updatedAtMs: number
    readonly attempts: number
    readonly previouslyBroadcast: boolean
    readonly rebroadcastAttempts: number
    readonly status: string
    readonly batch?: string
  }>
  /** IDs of all transactions whose bytes would be sent, including proved parents and selected requests. */
  readonly rawTxids: readonly string[]
  /** Other raw transactions in the envelope without a matching proof. */
  readonly unprovenAncestors: readonly string[]
}

function validRequest(req: EntityProvenTxReq, now: number): boolean {
  return (
    Number.isSafeInteger(req.id) &&
    req.id > 0 &&
    isTxidHex(req.txid) &&
    req.rawTx?.length > 0 &&
    asString(doubleSha256BE(req.rawTx)) === req.txid &&
    req.inputBEEF != null &&
    !!req.notify.transactionIds?.length &&
    req.provenTxId == null &&
    req.created_at instanceof Date &&
    req.updated_at instanceof Date &&
    (req.status === 'unsent' || req.status === 'sending') &&
    typeof req.wasBroadcast === 'boolean' &&
    Number.isSafeInteger(req.attempts) &&
    req.attempts >= 0 &&
    Number.isSafeInteger(req.rebroadcastAttempts) &&
    req.rebroadcastAttempts >= 0 &&
    Number.isSafeInteger(+req.created_at) &&
    Number.isSafeInteger(+req.updated_at) &&
    +req.created_at > 0 &&
    +req.created_at <= +req.updated_at &&
    +req.updated_at <= now
  )
}

/** Never infer sender intent from age or a parent identity. */
export function validScheduledRequests(reqs: EntityProvenTxReq[]): boolean {
  const now = Date.now()
  return (
    reqs.length > 0 &&
    new Set(reqs.map(req => req.txid)).size === reqs.length &&
    reqs.every(req => validRequest(req, now))
  )
}

export function allowScheduledGroup(
  reqs: EntityProvenTxReq[],
  beef: Beef,
  txids: string[],
  allow?: (group: ScheduledBroadcast) => boolean,
  requireProvenAncestors = false
): boolean {
  const selected = new Set(txids)
  if (requireProvenAncestors && (!reqs.length || txids.length !== selected.size)) return false
  if (selected.size !== reqs.length || !reqs.every(req => selected.has(req.txid))) return false
  if (!requireProvenAncestors && allow == null) return true
  const raw = beef.txs.filter(tx => !tx.isTxidOnly)
  const rawTxids = raw.map(tx => tx.txid)
  const unprovenAncestors = raw
    .filter(tx => {
      if (selected.has(tx.txid)) return false
      const proof = tx.bumpIndex == null ? undefined : beef.bumps[tx.bumpIndex]
      return !proof?.path[0]?.some(leaf => leaf.hash === tx.txid)
    })
    .map(tx => tx.txid)
  if (requireProvenAncestors) {
    if (unprovenAncestors.length || new Set(rawTxids).size !== raw.length || !rawTxids.every(isTxidHex)) return false
    for (const req of reqs) {
      const bytes = beef.findTxid(req.txid)?.rawTx
      if (!bytes || !arraysEqual(bytes, req.rawTx)) return false
    }
  }
  if (allow == null) return true
  const requests = reqs.map(req => ({
    txid: req.txid,
    createdAtMs: req.created_at.getTime(),
    updatedAtMs: req.updated_at.getTime(),
    attempts: req.attempts,
    previouslyBroadcast: req.wasBroadcast,
    rebroadcastAttempts: req.rebroadcastAttempts,
    status: req.status,
    batch: req.batch
  }))
  try {
    return allow({ requests, rawTxids, unprovenAncestors }) === true
  } catch {
    return false
  }
}
