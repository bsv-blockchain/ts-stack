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

export function allowScheduledGroup(
  reqs: EntityProvenTxReq[],
  beef: Beef,
  txids: string[],
  allow?: (group: ScheduledBroadcast) => boolean
): boolean {
  const selected = new Set(txids)
  if (selected.size !== reqs.length || !reqs.every(req => selected.has(req.txid))) return false
  if (allow == null) return true
  const raw = beef.txs.filter(tx => !tx.isTxidOnly)
  const rawTxids = raw.map(tx => tx.txid)
  const unprovenAncestors = raw
    .filter(tx => {
      if (selected.has(tx.txid)) return false
      const proof = tx.bumpIndex == null ? undefined : beef.bumps[tx.bumpIndex]
      return !proof?.path[0]?.some(leaf => leaf.hash === tx.txid)
    })
    .map(tx => tx.txid)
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
