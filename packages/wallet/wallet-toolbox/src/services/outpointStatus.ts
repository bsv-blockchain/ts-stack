import { runInSeries } from '../utility/runInSeries'
import { settlingProviders, throwIfAborted, withDeadline } from './requestDeadline'
import { Transaction } from '@bsv/sdk'
import type { GetMerklePathResult, GetRawTxResult, WalletServices } from '../sdk/WalletServices.interfaces'
import { asString } from '../utility/utilityHelpers.noBuffer'
import { doubleSha256BE, sha256Hash } from '../utility/utilityHelpers'
import { getCanonicalMerklePath, validateCanonicalMerklePathResult } from './getCanonicalMerklePath'
import { normalizeTxid } from './validateMerklePathResult'
import { validateRawTxResult } from './validateRawTxResult'

export interface KnownOutpoint {
  txid: string
  vout: number
}

export interface OutpointChainTip {
  height: number
  hash: string
}

export type OutpointObservation =
  | { status: 'spent'; spender: string; vin: number; blockHeight?: number }
  | { status: 'unspent'; blockHeight?: number; blockHash?: string; satoshis?: number; lockingScriptSha256?: string }
  | { status: 'pending' | 'conflicting' | 'unknown' }

export interface OutpointObservationBatch {
  /** Clock time of the observation, in Unix milliseconds. */
  observedAt: number
  /** Chain view bound to the read by the provider. An unbound unspent assertion is inconclusive. */
  tip?: OutpointChainTip
  /** One entry per requested outpoint, in request order. */
  results: Array<KnownOutpoint & OutpointObservation>
}

export interface OutpointProvider {
  name: string
  lookup: (outpoints: readonly KnownOutpoint[], signal: AbortSignal) => Promise<OutpointObservationBatch>
  getRawTx?: (txid: string, signal?: AbortSignal) => Promise<GetRawTxResult>
  getMerklePath?: (txid: string, services: WalletServices, signal?: AbortSignal) => Promise<GetMerklePathResult>
}

type OutpointContext = KnownOutpoint & {
  source: string
  observedAt: number
  tip?: OutpointChainTip
}

export type OutpointStatus = OutpointContext &
  (
    | { status: 'spent'; spender: string; vin: number; blockHeight: number }
    | { status: 'unspent'; blockHeight: number }
    | { status: 'unknown'; observation?: 'pending' | 'conflicting' }
  )

export const MAX_OUTPOINT_BATCH = 64
const deadlineMsecs = 10_000

function freshAt(observedAt: number, now: number): boolean {
  return Number.isSafeInteger(observedAt) && observedAt <= now && now - observedAt < deadlineMsecs
}

/** Keep provider queries bounded while consuming the caller's inputs in order. */
export function* outpointBatches<T>(values: readonly T[]): Generator<T[]> {
  for (let offset = 0; offset < values.length; offset += MAX_OUTPOINT_BATCH)
    yield values.slice(offset, offset + MAX_OUTPOINT_BATCH)
}

export function normalizeKnownOutpoints(points: readonly KnownOutpoint[]): KnownOutpoint[] {
  if (!Array.isArray(points) || points.length > MAX_OUTPOINT_BATCH)
    throw new RangeError(`Expected at most ${MAX_OUTPOINT_BATCH} known outpoints`)
  return Array.from(points, point => {
    if (!Number.isSafeInteger(point?.vout) || point.vout < 0 || point.vout > 0xffffffff)
      throw new RangeError('Output index must be an unsigned 32-bit integer')
    return { txid: normalizeTxid(point.txid), vout: point.vout }
  })
}

async function acceptedTip(services: WalletServices, signal: AbortSignal): Promise<OutpointChainTip> {
  throwIfAborted(signal)
  const height = await services.getHeight(signal)
  throwIfAborted(signal)
  if (!Number.isSafeInteger(height) || height < 0) throw new Error('Invalid active chain height')
  const header = await services.getHeaderForHeight(height, signal)
  if (header.length !== 80) throw new Error('Invalid active chain header')
  return { height, hash: asString(doubleSha256BE(header)) }
}

function sameTip(left: OutpointChainTip | undefined, right: OutpointChainTip): boolean {
  return left?.hash === right.hash && left.height === right.height
}

async function confirmedTransaction(
  services: WalletServices,
  provider: OutpointProvider,
  txid: string,
  tip: OutpointChainTip,
  signal: AbortSignal
) {
  throwIfAborted(signal)
  const raw = provider.getRawTx
    ? await provider.getRawTx(txid, signal)
    : await services.getRawTx(txid, undefined, signal)
  throwIfAborted(signal)
  const result = validateRawTxResult(raw, txid)
  if (!result.rawTx || asString(doubleSha256BE(result.rawTx)) !== txid) return undefined
  const transaction = Transaction.fromBinary(result.rawTx)
  if (transaction.id('hex') !== txid) return undefined
  const tracker = await services.getChainTracker()
  throwIfAborted(signal)
  const proof = provider.getMerklePath
    ? await provider.getMerklePath(txid, services, signal)
    : await getCanonicalMerklePath(services, tracker, txid, signal)
  if (provider.getMerklePath) await validateCanonicalMerklePathResult(txid, proof, tracker, signal)
  if (!proof.merklePath || proof.merklePath.blockHeight > tip.height) return undefined
  return { transaction, height: proof.merklePath.blockHeight }
}

async function verifyObservation(
  base: OutpointContext,
  row: OutpointObservation,
  anchored: boolean,
  services: WalletServices,
  signal: AbortSignal,
  confirm: (txid: string) => ReturnType<typeof confirmedTransaction>
): Promise<OutpointStatus> {
  const unknown = { ...base, status: 'unknown' as const }
  if (row.status === 'pending' || row.status === 'conflicting') return { ...unknown, observation: row.status }
  if (row.status !== 'spent' && row.status !== 'unspent') return unknown
  if (row.status === 'unspent' && !anchored) return unknown
  const txid = row.status === 'spent' ? normalizeTxid(row.spender) : base.txid
  const evidence = await confirm(txid)
  throwIfAborted(signal)
  if (!evidence || (row.blockHeight !== undefined && row.blockHeight !== evidence.height)) return unknown
  if (row.status === 'spent') {
    const input = evidence.transaction.inputs[row.vin]
    if (!Number.isSafeInteger(row.vin) || input?.sourceTXID !== base.txid || input.sourceOutputIndex !== base.vout)
      return unknown
    return { ...base, status: 'spent', spender: txid, vin: row.vin, blockHeight: evidence.height }
  }
  return await verifyUnspent(base, row, evidence, services, signal)
}

async function verifyUnspent(
  base: OutpointContext,
  row: Extract<OutpointObservation, { status: 'unspent' }>,
  evidence: { transaction: Transaction; height: number },
  services: WalletServices,
  signal: AbortSignal
): Promise<OutpointStatus> {
  const unknown = { ...base, status: 'unknown' as const }
  const output = evidence.transaction.outputs[base.vout]
  if (!output || (row.satoshis !== undefined && row.satoshis !== output.satoshis)) return unknown
  if (
    row.lockingScriptSha256 !== undefined &&
    asString(sha256Hash(output.lockingScript.toBinary())) !== row.lockingScriptSha256
  )
    return unknown
  if (row.blockHash !== undefined) {
    const header = await services.getHeaderForHeight(evidence.height, signal)
    if (header.length !== 80 || asString(doubleSha256BE(header)) !== row.blockHash) return unknown
  }
  return { ...base, status: 'unspent', blockHeight: evidence.height }
}

async function readSource(
  services: WalletServices,
  provider: OutpointProvider,
  points: KnownOutpoint[],
  tip: OutpointChainTip,
  signal: AbortSignal
): Promise<OutpointStatus[]> {
  const batch = await provider.lookup(
    points.map(point => ({ ...point })),
    signal
  )
  const now = Date.now()
  if (
    !freshAt(batch.observedAt, now) ||
    (batch.tip != null && !sameTip(batch.tip, tip)) ||
    batch.results.length !== points.length
  )
    throw new Error('Outpoint observations are stale, incomplete or from another chain tip')

  // Adjacent outputs commonly share a parent; retain at most one decoded transaction per batch.
  let cached: { txid: string; read: ReturnType<typeof confirmedTransaction> } | undefined
  const confirm = (txid: string) => {
    if (cached?.txid !== txid) cached = { txid, read: confirmedTransaction(services, provider, txid, tip, signal) }
    return cached.read
  }
  const results: OutpointStatus[] = []
  await runInSeries(points.entries(), async ([index, point]) => {
    throwIfAborted(signal)
    const row = batch.results[index]
    const base = { ...point, tip, source: provider.name, observedAt: batch.observedAt }
    if (row?.txid !== point.txid || row.vout !== point.vout) throw new Error('Outpoint response order mismatch')
    try {
      results.push(await verifyObservation(base, row, batch.tip != null, services, signal, confirm))
    } catch {
      // An unavailable body or a proof for another fork cannot settle this outpoint.
      results.push({ ...base, status: 'unknown' })
    }
  })
  return results
}

/** Resolve only the named outputs. A proved spend survives pruning of the funding transaction.
 * An unspent result also requires an explicit current-tip assertion from a configured operator.
 * Unknowns can be retried against the configured recovery source. */
export async function queryOutpointStatuses(
  services: WalletServices,
  providers: readonly OutpointProvider[],
  requested: readonly KnownOutpoint[],
  cancel?: AbortSignal
): Promise<OutpointStatus[]> {
  const normalized = normalizeKnownOutpoints(requested)
  const key = (point: KnownOutpoint) => point.txid + ':' + point.vout
  const points = [...new Map(normalized.map(point => [key(point), point])).values()]
  if (providers.length > 4) throw new RangeError('At most four outpoint providers may be configured')
  const unknown = (source: string): OutpointStatus[] =>
    points.map(point => ({ ...point, status: 'unknown', source, observedAt: Date.now() }))
  const inRequestOrder = (rows: OutpointStatus[]): OutpointStatus[] => {
    const byPoint = new Map(rows.map(row => [key(row), row]))
    return normalized.map(point => ({ ...byPoint.get(key(point))! }))
  }
  if (points.length === 0 || providers.length === 0) return inRequestOrder(unknown('unconfigured'))
  const names = providers.map(provider => provider.name)
  if (
    names.some(name => typeof name !== 'string' || name.length === 0 || name.length > 128 || /\p{Cc}/u.test(name)) ||
    new Set(names).size !== names.length
  )
    throw new TypeError('Outpoint sources require distinct operator names')

  const source = names.join(', ')
  const query = async (signal: AbortSignal): Promise<OutpointStatus[]> => {
    const tip = await acceptedTip(services, signal)
    const results = unknown(source)
    // Each operator sees only unresolved outpoints. Pending/conflicting observations remain visible
    // and are never converted to unspent by falling through to a less complete source.
    await runInSeries(providers, async provider => {
      if (signal.aborted) return
      const unresolved = points
        .map((_, index) => index)
        .filter(index => {
          const result = results[index]
          return result.status === 'unknown' && !result.observation
        })
      if (!unresolved.length) return
      try {
        const batch = unresolved.map(index => points[index])
        const rows = await withDeadline(
          Math.floor(deadlineMsecs / providers.length),
          sourceSignal => readSource(services, provider, batch, tip, sourceSignal),
          signal,
          () => settlingProviders.has(provider)
        )
        rows.forEach((row, index) => {
          results[unresolved[index]] = row
        })
      } catch {
        // Per-source failure leaves the unresolved inputs for the next configured operator.
      }
    })
    if (signal.aborted || !sameTip(await acceptedTip(services, signal), tip)) return unknown(source)
    const completedAt = Date.now()
    return results.map((row, i) =>
      freshAt(row.observedAt, completedAt)
        ? row
        : { ...points[i], status: 'unknown', source: row.source, observedAt: row.observedAt }
    )
  }
  try {
    return inRequestOrder(
      await withDeadline(deadlineMsecs, query, cancel, () =>
        providers.some(provider => settlingProviders.has(provider))
      )
    )
  } catch {
    return inRequestOrder(unknown(source))
  }
}
