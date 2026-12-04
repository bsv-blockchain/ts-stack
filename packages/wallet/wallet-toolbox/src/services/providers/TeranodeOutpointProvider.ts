import { stripTrailingSlash } from '../networkConfig'
import { throwIfAborted } from '../requestDeadline'
import { MerklePath } from '@bsv/sdk'
import { toArray, toHex, ReaderUint8Array } from '@bsv/sdk/primitives/utils'
import type { GetMerklePathResult, GetRawTxResult, WalletServices } from '../../sdk/WalletServices.interfaces'
import { asString } from '../../utility/utilityHelpers.noBuffer'
import { doubleSha256BE } from '../../utility/utilityHelpers'
import {
  normalizeKnownOutpoints,
  type KnownOutpoint,
  type OutpointObservationBatch,
  type OutpointObservation,
  type OutpointProvider
} from '../outpointStatus'
import { deserializeBlockHeader } from '../chaintracker/chaintracks/util/blockHeaderUtilities'
import { copyMerklePath, normalizeTxid } from '../validateMerklePathResult'
import { MAX_RAW_TRANSACTION_BYTES } from '../validateRawTxResult'

/** Discard EF prevout annotations before calculating the ordinary transaction ID.
 * Copy wire spans without allocating a synthetic source transaction for each input. */
function stripExtendedFields(bytes: Uint8Array): Uint8Array {
  const reader = new ReaderUint8Array(bytes)
  const output = new Uint8Array(bytes.length)
  output.set(reader.readView(4))
  if (toHex(reader.readView(6)) !== '0000000000ef') throw new Error('Teranode transaction ID mismatch')
  const countStart = reader.pos
  const count = reader.readVarIntNumStrict(false)
  output.set(bytes.subarray(countStart, reader.pos), 4)
  let written = 4 + reader.pos - countStart
  for (let i = 0; i < count; i++) {
    const start = reader.pos
    reader.readView(36)
    reader.readView(reader.readVarIntNumStrict(false))
    reader.readView(4)
    output.set(bytes.subarray(start, reader.pos), written)
    written += reader.pos - start
    reader.readView(8)
    reader.readView(reader.readVarIntNumStrict(false))
  }
  const rest = reader.readView()
  output.set(rest, written)
  return output.subarray(0, written + rest.length)
}

function record(value: unknown): Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError('Invalid Teranode status record')
  return value as Record<string, unknown>
}

function uint32(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 0xffffffff
}

function anchoredObservation(row: Record<string, unknown>): OutpointObservation {
  if (row.status === 'unknown') return { status: row.reason === 'conflicting' ? 'conflicting' : 'unknown' }
  if ((row.immature !== undefined && row.immature !== false) || row.reason !== undefined) return { status: 'unknown' }
  if (row.status === 'spent' && row.spender != null) {
    const spender = record(row.spender)
    if (spender.mined === false) return { status: 'pending' }
    if (spender.mined === true && uint32(spender.vin) && uint32(spender.blockHeight))
      return {
        status: 'spent',
        spender: normalizeTxid(spender.txid),
        vin: spender.vin,
        blockHeight: spender.blockHeight
      }
  }
  if (row.status !== 'unspent' || row.funding == null || row.spender != null) return { status: 'unknown' }
  return fundingObservation(row, record(row.funding))
}

function fundingObservation(row: Record<string, unknown>, funding: Record<string, unknown>): OutpointObservation {
  if (funding.mined === false && funding.unconfirmed === true) return { status: 'pending' }
  if (
    funding.mined !== true ||
    funding.unconfirmed !== false ||
    !uint32(funding.blockHeight) ||
    !Number.isSafeInteger(row.satoshis) ||
    (row.satoshis as number) < 0
  )
    return { status: 'unknown' }
  return {
    status: 'unspent',
    blockHeight: funding.blockHeight,
    blockHash: normalizeTxid(funding.blockHash),
    satoshis: row.satoshis as number,
    lockingScriptSha256: normalizeTxid(row.lockingScriptSha256)
  }
}

function decodeAnchoredBatch(
  bytes: Uint8Array,
  points: readonly KnownOutpoint[],
  observedAt: number
): OutpointObservationBatch {
  const batch = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
  const tip = record(batch.bestBlock)
  if (
    batch.bestBlockChanged !== false ||
    !uint32(tip.height) ||
    !Array.isArray(batch.results) ||
    batch.results.length !== points.length
  )
    throw new Error('Incomplete or changing Teranode chain view')
  const results = batch.results.map((item: unknown, i) => {
    const row = record(item)
    const point = points[i]
    if (row.txid !== point.txid || row.vout !== point.vout) throw new Error('Teranode outpoint mismatch')
    try {
      return { ...point, ...anchoredObservation(row) }
    } catch {
      return { ...point, status: 'unknown' as const }
    }
  })
  return { observedAt, tip: { height: tip.height, hash: normalizeTxid(tip.hash) }, results }
}

async function readResponseBody(
  body: ReadableStream<Uint8Array>,
  controller: AbortController,
  limit: number
): Promise<Uint8Array> {
  const reader = body.getReader()
  const cancelRead = () => {
    void reader.cancel().catch(() => undefined)
  }
  controller.signal.addEventListener('abort', cancelRead, { once: true })
  if (controller.signal.aborted) cancelRead()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    // Basic browser streams need only getReader(), without ReadableStream asyncIterator.
    const chunksFromReader = {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<Uint8Array>> => {
          const { done, value } = await reader.read()
          if (controller.signal.aborted) throw new Error('Teranode read cancelled')
          return done ? { done: true, value: undefined } : { done: false, value }
        }
      })
    }
    for await (const value of chunksFromReader) {
      total += value.length
      if (total > limit) throw new Error('Teranode response too large')
      chunks.push(value)
    }
  } finally {
    controller.abort()
    controller.signal.removeEventListener('abort', cancelRead)
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

/** Teranode Asset Server's deployed binary APIs. Set the base URL to the
 * operator's API root, including /api/v1. Supply an authenticated fetch when required. */
export class TeranodeOutpointProvider implements OutpointProvider {
  private readonly root: string

  constructor(
    readonly name: string,
    baseUrl: string,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
    private readonly mode: 'bulk' | 'anchored' = 'bulk',
    private readonly requireObservationTime = false
  ) {
    if (mode !== 'bulk' && mode !== 'anchored') throw new TypeError('Invalid Teranode outpoint mode')
    const url = new URL(baseUrl)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    )
      throw new TypeError('Teranode API root must be an HTTPS URL, or HTTP on loopback')
    this.root = stripTrailingSlash(url.href)
  }

  async lookup(requested: readonly KnownOutpoint[], signal: AbortSignal): Promise<OutpointObservationBatch> {
    const points = normalizeKnownOutpoints(requested)
    if (!points.length) return { observedAt: Date.now(), results: [] }
    const body = new Uint8Array(points.length * 36)
    const request = new DataView(body.buffer)
    for (const [index, point] of points.entries()) {
      body.set(toArray(point.txid, 'hex').reverse(), index * 36)
      request.setUint32(index * 36 + 32, point.vout, true)
    }
    if (this.mode === 'anchored') {
      const { bytes, headers } = await this.read('utxos/status', 1024 * (points.length + 1), signal, body)
      return decodeAnchoredBatch(bytes, points, this.observationTime(headers))
    }
    const { bytes: raw, headers } = await this.read('utxos', points.length * 48, signal, body)
    if (raw.byteLength !== points.length * 48) throw new Error('Incomplete Teranode outpoint response')
    const response = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
    const results: OutpointObservationBatch['results'] = points.map((point, index) => {
      const offset = index * 48
      const status = response.getUint32(offset, true)
      if (response.getUint32(offset + 4, true) !== 0) return { ...point, status: 'unknown' }
      if (status === 1) {
        const spender = toHex(raw.slice(offset + 16, offset + 48).reverse())
        if (!/^0{64}$/.test(spender))
          return { ...point, status: 'spent', spender, vin: response.getUint32(offset + 12, true) }
      }
      if (status === 6) return { ...point, status: 'conflicting' }
      // A zero or a missing row is unanchored. It cannot establish unspentness.
      return { ...point, status: 'unknown' }
    })
    return { observedAt: this.observationTime(headers), results }
  }

  async getRawTx(requested: string, signal?: AbortSignal): Promise<GetRawTxResult> {
    const txid = normalizeTxid(requested)
    const { bytes } = await this.read('tx/' + txid, MAX_RAW_TRANSACTION_BYTES, signal)
    if (asString(doubleSha256BE(bytes)) === txid) return { txid, rawTx: Array.from(bytes), name: this.name }
    const raw = stripExtendedFields(bytes)
    if (asString(doubleSha256BE(raw)) !== txid) throw new Error('Teranode transaction ID mismatch')
    return { txid, rawTx: Array.from(raw), name: this.name }
  }

  async getMerklePath(requested: string, services: WalletServices, signal?: AbortSignal): Promise<GetMerklePathResult> {
    const txid = normalizeTxid(requested)
    const { bytes } = await this.read('merkle_proof/' + txid, 1024 * 1024, signal)
    throwIfAborted(signal)
    const { merklePath } = copyMerklePath(txid, MerklePath.fromBinary(bytes))
    const bytesAtHeight = await services.getHeaderForHeight(merklePath.blockHeight, signal)
    if (bytesAtHeight.length !== 80) throw new Error('Active header unavailable')
    const header = deserializeBlockHeader(bytesAtHeight, merklePath.blockHeight)
    if (merklePath.computeRoot(txid) !== header.merkleRoot) throw new Error('Teranode proof is on another fork')
    return { merklePath, header, name: this.name }
  }

  private observationTime(headers: Headers): number {
    // AuthFetch returns this original, BRC-104-signed value even for a paid replay.
    const value = headers.get('x-bsv-outpoint-observed-at')
    if (value === null && !this.requireObservationTime) return Date.now()
    if (value === null || !/^[1-9]\d{0,15}$/.test(value))
      throw new Error('Missing or invalid outpoint observation time')
    const observedAt = Number(value)
    const age = Date.now() - observedAt
    if (!Number.isSafeInteger(observedAt) || age < 0 || age >= 10_000) throw new Error('Stale outpoint observation')
    return observedAt
  }

  private async read(
    path: string,
    limit: number,
    signal?: AbortSignal,
    body?: Uint8Array<ArrayBuffer>
  ): Promise<{ bytes: Uint8Array; headers: Headers }> {
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (signal?.aborted) throw new Error('Teranode request cancelled')
    signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(abort, 5000)
    try {
      const response = await this.fetchImpl(this.root + '/' + path, {
        method: body ? 'POST' : 'GET',
        body,
        redirect: 'error',
        cache: 'no-store',
        signal: controller.signal,
        headers: body ? { 'content-type': 'application/octet-stream' } : undefined
      })
      if (!response.ok || !response.body) throw new Error(`Teranode request failed (HTTP ${response.status})`)
      if (body != null && Number(response.headers.get('age')) > 0) throw new Error('Cached Teranode outpoint response')
      if (Number(response.headers.get('content-length')) > limit) throw new Error('Teranode response too large')
      const bytes = await readResponseBody(response.body, controller, limit)
      return { bytes, headers: response.headers }
    } finally {
      clearTimeout(timer)
      controller.abort()
      signal?.removeEventListener('abort', abort)
    }
  }
}
