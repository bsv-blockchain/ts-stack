import { runInSeries } from '../utility/runInSeries'
import { settlingProviders, throwIfAborted, withDeadline } from './requestDeadline'
import {
  restrictedOutpoint,
  serialEvidenceProviders,
  outpointOperatorNames,
  retainedProof,
  retainedTransaction,
  retainEvidence,
  type RetainedOutpointEvidence
} from './outpointEvidence'
import { type ChainTracker, Transaction } from '@bsv/sdk'
import type { GetMerklePathResult, GetRawTxResult, WalletServices } from '../sdk/WalletServices.interfaces'
import { asString } from '../utility/utilityHelpers.noBuffer'
import { doubleSha256BE, sha256Hash } from '../utility/utilityHelpers'
import { getCanonicalMerklePath, validateCanonicalMerklePathResult } from './getCanonicalMerklePath'
import { normalizeTxid } from './validateMerklePathResult'
import { validateRawTxResult } from './validateRawTxResult'

export type { RetainedOutpointEvidence } from './outpointEvidence'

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

interface EvidenceRequest {
  services: WalletServices
  headers: WalletServices
  provider: OutpointProvider
  tip: OutpointChainTip
  signal: AbortSignal
  retained?: RetainedOutpointEvidence
}

function verifiedBody(txid: string, raw: GetRawTxResult) {
  const { rawTx } = validateRawTxResult(raw, txid)
  if (!rawTx || asString(doubleSha256BE(rawTx)) !== txid) return undefined
  const transaction = Transaction.fromBinary(rawTx)
  return transaction.id('hex') === txid ? { transaction, rawTx } : undefined
}

async function localEvidence(request: EvidenceRequest, txid: string) {
  const { services, retained } = request
  const cached = retainedTransaction(services, txid)
  const proof = retainedProof(services, txid)
  if (cached && proof) return { raw: cached, proof }
  try {
    const stored = await retained?.(txid)
    if (stored)
      return {
        raw: cached ?? { txid, rawTx: stored.rawTx },
        proof: proof ?? { merklePath: stored.merklePath }
      }
  } catch {
    // The local source may have been pruned.
  }
  return { raw: cached, proof }
}

function usableBody(txid: string, raw?: GetRawTxResult) {
  try {
    return raw && verifiedBody(txid, raw)
  } catch {
    // Malformed local data must not prevent recovery from an independent source.
    return undefined
  }
}

async function canonicalProof(request: EvidenceRequest, txid: string, local?: GetMerklePathResult) {
  const { services, headers, provider, signal } = request
  const tracker = await headers.getChainTracker()
  throwIfAborted(signal)
  if (local) {
    try {
      await validateCanonicalMerklePathResult(txid, local, tracker, signal)
      return local
    } catch {
      // A reorg invalidates the path but the transaction bytes remain useful.
      throwIfAborted(signal)
    }
  }
  if (!provider.getMerklePath) return await getCanonicalMerklePath(services, tracker, txid, signal)
  const proof = await provider.getMerklePath(txid, headers, signal)
  await validateCanonicalMerklePathResult(txid, proof, tracker, signal)
  return proof
}

async function confirmedTransaction(request: EvidenceRequest, txid: string) {
  const { services, provider, tip, signal } = request
  throwIfAborted(signal)
  const local = await localEvidence(request, txid)
  throwIfAborted(signal)
  const body =
    usableBody(txid, local.raw) ??
    verifiedBody(
      txid,
      provider.getRawTx ? await provider.getRawTx(txid, signal) : await services.getRawTx(txid, undefined, signal)
    )
  if (!body) return undefined
  throwIfAborted(signal)
  const proof = await canonicalProof(request, txid, local.proof)
  throwIfAborted(signal)
  if (!proof.merklePath || proof.merklePath.blockHeight > tip.height) return undefined
  retainEvidence(services, txid, body.rawTx, proof, proof.name ?? provider.name)
  return { transaction: body.transaction, height: proof.merklePath.blockHeight }
}

async function verifyObservation(
  base: OutpointContext,
  row: OutpointObservation,
  anchored: boolean,
  services: WalletServices,
  signal: AbortSignal,
  evidence: Awaited<ReturnType<typeof confirmedTransaction>>
): Promise<OutpointStatus> {
  const unknown = { ...base, status: 'unknown' as const }
  if (row.status === 'pending' || row.status === 'conflicting') return { ...unknown, observation: row.status }
  if (row.status !== 'spent' && row.status !== 'unspent') return unknown
  if (row.status === 'unspent' && !anchored) return unknown
  const txid = row.status === 'spent' ? normalizeTxid(row.spender) : base.txid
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

// Headers are shared only inside a single source attempt. The outer query always
// reads the active tip independently before and after verifying the observations.
function batchHeaders(services: WalletServices, evidenceSignal: AbortSignal): WalletServices {
  const reads = new Map<number, Promise<number[]>>()
  const getHeaderForHeight = async (height: number, signal = evidenceSignal) => {
    throwIfAborted(signal)
    let read = reads.get(height)
    if (!read) {
      read = services.getHeaderForHeight(height, signal)
      reads.set(height, read)
    }
    return [...(await read)]
  }
  const roots = new Map<string, Promise<boolean>>()
  let active: Promise<ChainTracker> | undefined
  const getChainTracker = async (): Promise<ChainTracker> => {
    active ??= services.getChainTracker()
    const tracker = await active
    return {
      currentHeight: async signal => await tracker.currentHeight(signal),
      isValidRootForHeight: async (root, height, signal = evidenceSignal) => {
        throwIfAborted(signal)
        const key = height + ':' + root
        let read = roots.get(key)
        if (!read) {
          read = tracker.isValidRootForHeight(root, height, signal)
          roots.set(key, read)
        }
        return await read
      }
    }
  }
  return Object.create(services, {
    getHeaderForHeight: { value: getHeaderForHeight },
    getChainTracker: { value: getChainTracker }
  }) as WalletServices
}

function groupObservations(batch: OutpointObservationBatch, points: KnownOutpoint[]) {
  const groups = new Map<string, number[]>()
  for (const [index, point] of points.entries()) {
    const row = batch.results[index]
    if (row?.txid !== point.txid || row.vout !== point.vout) throw new Error('Outpoint response order mismatch')
    let txid = ''
    if (row.status === 'spent') {
      try {
        txid = normalizeTxid(row.spender)
      } catch {
        // An invalid spender ID leaves this output unresolved.
      }
    } else if (row.status === 'unspent' && batch.tip) txid = point.txid
    const indexes = groups.get(txid) ?? []
    indexes.push(index)
    groups.set(txid, indexes)
  }
  return groups
}

type RecordOutpoint = (row: OutpointStatus, index: number, restricted?: boolean) => void

async function readSource(
  request: Omit<EvidenceRequest, 'headers'>,
  points: KnownOutpoint[],
  record: RecordOutpoint
): Promise<void> {
  const { provider, tip, signal } = request
  const response = await provider.lookup(
    points.map(point => ({ ...point })),
    signal
  )
  throwIfAborted(signal)
  if (
    !freshAt(response.observedAt, Date.now()) ||
    (response.tip != null && !sameTip(response.tip, tip)) ||
    response.results.length !== points.length
  )
    throw new Error('Outpoint observations are stale, incomplete or from another chain tip')

  const batch = { ...response, results: response.results.map(row => ({ ...row })) }
  // The settlement allowance applies only while waiting for a status response.
  // A hung evidence read must not keep successful rows waiting until they expire.
  const remaining = batch.observedAt + deadlineMsecs - Date.now()
  const budget = remaining - Math.min(500, Math.floor(remaining / 4))
  await withDeadline(
    budget,
    child =>
      verifyBatch({ ...request, headers: batchHeaders(request.services, child), signal: child }, batch, points, record),
    signal
  )
}

async function verifyBatch(
  request: EvidenceRequest,
  batch: OutpointObservationBatch,
  points: KnownOutpoint[],
  record: RecordOutpoint
): Promise<void> {
  const { provider, tip, signal, headers } = request
  const groups = groupObservations(batch, points)
  const base = (i: number) => ({ ...points[i], tip, source: provider.name, observedAt: batch.observedAt })
  // Record restrictions before an unrelated evidence read can time out.
  for (const i of groups.get('') ?? []) {
    const { status } = batch.results[i]
    const observation = status === 'pending' || status === 'conflicting' ? status : undefined
    record({ ...base(i), status: 'unknown', observation }, i, restrictedOutpoint in batch.results[i])
  }
  groups.delete('')
  // A worker owns one decoded transaction at a time, including non-adjacent
  // siblings. Avoid retaining up to 64 large decoded transactions in a Map.
  // Each worker pulls its next group from the same iterator when ready.
  const jobs = groups.entries()
  const run = () =>
    runInSeries(jobs, async ([txid, indexes]) => {
      throwIfAborted(signal)
      const evidence = await confirmedTransaction(request, txid).catch(() => undefined)
      await runInSeries(indexes, async i => {
        throwIfAborted(signal)
        let result: OutpointStatus
        try {
          result = await verifyObservation(base(i), batch.results[i], batch.tip != null, headers, signal, evidence)
        } catch {
          result = { ...base(i), status: 'unknown' }
        }
        throwIfAborted(signal)
        record(result, i)
      })
    })
  const workers = serialEvidenceProviders.has(provider) ? 1 : 4
  await Promise.all(Array.from({ length: Math.min(workers, groups.size) }, run))
}

/** Resolve only the named outputs. A proved spend survives pruning of the funding transaction.
 * An unspent result also requires an explicit current-tip assertion from a configured operator.
 * Missing data can fall back to another provider. An observed restriction stays unknown for this query. */
export async function queryOutpointStatuses(
  services: WalletServices,
  providers: readonly OutpointProvider[],
  requested: readonly KnownOutpoint[],
  cancel?: AbortSignal,
  retained?: RetainedOutpointEvidence
): Promise<OutpointStatus[]> {
  const normalized = normalizeKnownOutpoints(requested)
  const key = (point: KnownOutpoint) => point.txid + ':' + point.vout
  const points = [...new Map(normalized.map(point => [key(point), point])).values()]
  const names = outpointOperatorNames(providers)
  const unknown = (source: string): OutpointStatus[] =>
    points.map(point => ({ ...point, status: 'unknown', source, observedAt: Date.now() }))
  const inRequestOrder = (rows: OutpointStatus[]): OutpointStatus[] => {
    const byPoint = new Map(rows.map(row => [key(row), row]))
    return normalized.map(point => ({ ...byPoint.get(key(point))! }))
  }
  if (points.length === 0 || providers.length === 0) return inRequestOrder(unknown('unconfigured'))
  const source = names.join(', ')
  const query = async (signal: AbortSignal): Promise<OutpointStatus[]> => {
    const started = Date.now()
    const tip = await acceptedTip(services, signal)
    const elapsed = Math.max(0, Date.now() - started)
    const slice = Math.floor(deadlineMsecs / providers.length)
    const finalReadBy = started + deadlineMsecs - Math.max(500, elapsed)
    const results = unknown(source)
    // A provider can fill gaps in another operator's history. It cannot
    // override a restriction or a pending or conflicting observation.
    const remaining = new Set(points.keys())
    await runInSeries(providers, async provider => {
      if (signal.aborted || remaining.size === 0) return
      const unresolved = [...remaining]
      try {
        const batch = unresolved.map(index => points[index])
        // Keep each primary's full slice. An earlier paid failover can race a
        // shorter caller deadline. Reserve the final tip read on the last source.
        const final = provider === providers.at(-1)
        const settling = providers.some(source => settlingProviders.has(source))
        const budget = final && !settling ? Math.min(slice, finalReadBy - Date.now()) : slice
        if (budget <= 0) return
        await withDeadline(
          budget,
          sourceSignal =>
            readSource({ services, provider, tip, signal: sourceSignal, retained }, batch, (row, index, restricted) => {
              throwIfAborted(sourceSignal)
              const position = unresolved[index]
              results[position] = row
              if (restricted || row.status !== 'unknown' || row.observation) remaining.delete(position)
            }),
          signal,
          () => settlingProviders.has(provider)
        )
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
