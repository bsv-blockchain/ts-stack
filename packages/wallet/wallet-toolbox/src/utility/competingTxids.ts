const TXID = /^[0-9a-f]{64}$/
const SPENT_BY = /already spent by tx ([0-9a-f]{64})/gi
const MAX_COMPETING_TXIDS = 24

/** True for a lowercase 32-byte hex transaction id. Never throws. */
export function isTxidHex(value: unknown): value is string {
  return typeof value === 'string' && TXID.test(value)
}

/**
 * Normalize a list of competing transaction ids: lowercase, 32-byte hex only,
 * no duplicates, bounded length. Values that are not txids are dropped; this
 * function never throws, because its input comes from a broadcast service.
 */
export function normalizeCompetingTxids(candidates: Iterable<unknown> | undefined): string[] {
  const txids: string[] = []
  for (const candidate of candidates ?? []) {
    if (typeof candidate !== 'string') continue
    const txid = candidate.trim().toLowerCase()
    if (!isTxidHex(txid) || txids.includes(txid)) continue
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
