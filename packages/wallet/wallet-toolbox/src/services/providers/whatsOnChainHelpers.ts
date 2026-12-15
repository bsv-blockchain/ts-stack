import { Random } from '@bsv/sdk'
import { parseWalletOutpoint } from '@bsv/sdk/wallet/validationHelpers'
import { WERR_BAD_REQUEST, WERR_INTERNAL } from '../../sdk/WERR_errors'
import { WalletError } from '../../sdk/WalletError'
import {
  GetScriptHashHistoryResult,
  GetUtxoStatusResult,
  PostTxResultForTxid
} from '../../sdk/WalletServices.interfaces'
import { ReqHistoryNote } from '../../sdk/types'

/** WoC anonymous API limit effective November 18, 2026. */
export const WOC_ANONYMOUS_REQUEST_INTERVAL_MS = 1000

// ---------------------------------------------------------------------------
// postRawTx helpers
// ---------------------------------------------------------------------------

/** Handle a double-spend / missing-inputs error response from WoC */
function handleDoubleSpendError(r: PostTxResultForTxid, nne: () => Record<string, unknown>, what: string): void {
  r.doubleSpend = true
  r.competingTxs = undefined
  r.notes!.push({ ...nne(), what })
}

/** Handle any other non-OK, non-recognised error response from WoC */
function handleGenericPostError(
  r: PostTxResultForTxid,
  nne: () => Record<string, unknown>,
  response: { data?: unknown; statusText?: unknown; status?: unknown }
): void {
  const n: ReqHistoryNote = { ...nne(), what: 'postRawTxError' }
  if (typeof response.data === 'string') {
    n.data = response.data.slice(0, 128)
    r.data = response.data
  } else {
    r.data = ''
  }
  if (typeof response.statusText === 'string') {
    n.statusText = response.statusText.slice(0, 128)
    r.data += `,${response.statusText}`
  }
  if (typeof response.status === 'string') {
    n.status = response.status.slice(0, 128)
    r.data += `,${response.status}`
  }
  if (typeof response.status === 'number') {
    n.status = response.status
    r.data += `,${response.status}`
  }
  if (isWhatsOnChainServiceError(response.data, Number(response.status))) r.serviceError = true
  r.notes!.push(n)
}

/**
 * WhatsOnChain relays its node's answer as a body starting "unexpected response code NNN". A
 * relayed 500 is the node's RPC refusal of the transaction and stays a verdict whatever the HTTP
 * status. Otherwise a missing or refused key (401/403), a timeout (408), rate limiting (429) or a
 * server failure (5xx), from WhatsOnChain or relayed from its node, says nothing about the
 * transaction.
 */
function isWhatsOnChainServiceError(data: unknown, status: number): boolean {
  const relayed = typeof data === 'string' ? /^unexpected response code (\d{3})\b/.exec(data) : null
  if (relayed != null) {
    const relayedStatus = Number(relayed[1])
    return relayedStatus !== 500 && isServiceErrorStatus(relayedStatus)
  }
  return isServiceErrorStatus(status)
}

function isServiceErrorStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 408 || status === 429 || (status >= 500 && status < 600)
}

/**
 * Classify an error-status WoC response and mutate `r` accordingly.
 */
export function handlePostRawTxErrorResponse(
  r: PostTxResultForTxid,
  nne: () => Record<string, unknown>,
  response: { data?: unknown; statusText?: unknown; status?: unknown; ok?: boolean }
): void {
  r.status = 'error'
  const data = response.data as string | undefined
  if (data === 'unexpected response code 500: 258: txn-mempool-conflict') {
    handleDoubleSpendError(r, nne, 'postRawTxErrorMempoolConflict')
  } else if (data === 'unexpected response code 500: Missing inputs') {
    handleDoubleSpendError(r, nne, 'postRawTxErrorMissingInputs')
  } else {
    handleGenericPostError(r, nne, response)
  }
}

// ---------------------------------------------------------------------------
// getUtxoStatus helpers
// ---------------------------------------------------------------------------

/** Populate UTXO details from a WoC result array */
export function populateUtxoDetails(
  r: GetUtxoStatusResult,
  result: Array<{ tx_hash: string; value: number; height: number; tx_pos: number }>,
  outpoint?: string
): void {
  for (const s of result) {
    r.details.push({
      txid: s.tx_hash,
      satoshis: s.value,
      height: s.height,
      index: s.tx_pos
    })
  }
  if (outpoint) {
    const { txid, vout } = parseWalletOutpoint(outpoint)
    r.isUtxo = r.details.some(d => d.txid === txid && d.index === vout)
  } else {
    r.isUtxo = r.details.length > 0
  }
}

/**
 * Decide whether the ECONNRESET error is retryable and, if not, set `r.error`.
 * Returns true when the caller should retry, false when it should return.
 */
export function handleUtxoConnReset(
  r: GetUtxoStatusResult,
  error_: unknown,
  _url: string,
  retry: number,
  maxRetry: number
): boolean {
  const e = WalletError.fromUnknown(error_)
  if (e.code === 'ECONNRESET' && retry < maxRetry) return true
  r.status = 'error'
  r.details = []
  r.isUtxo = undefined
  r.error = new WERR_INTERNAL('UTXO status service unavailable.')
  return false
}

// ---------------------------------------------------------------------------
// getScriptHashHistory helpers (shared between confirmed + unconfirmed)
// ---------------------------------------------------------------------------

export interface ScriptHashHistoryResponse {
  ok: boolean
  status: number
  statusText: string
  data?: {
    result: Array<{ tx_hash: string; height?: number }>
    error?: string
  }
}

/**
 * Inspect a WoC script-hash history response and update `r` in-place.
 *
 * Returns:
 *  - `'continue'`  — rate-limited, caller should retry
 *  - `'return'`    — done, caller should return `r`
 *  - `'ok'`        — response was successful, continue parsing
 */
export function handleScriptHashHistoryResponse(
  r: GetScriptHashHistoryResult,
  response: ScriptHashHistoryResponse,
  methodName: string,
  retry: number
): 'continue' | 'return' | 'ok' {
  if (isWocRateLimited(response) && retry < 2) {
    return 'continue'
  }

  if (!response.ok && response.status === 404) {
    r.status = 'success'
    return 'return'
  }

  if (!response.data || !response.ok || response.status !== 200) {
    r.error = new WERR_BAD_REQUEST(`WoC ${methodName} request failed.`)
    return 'return'
  }

  if (response.data.error) {
    r.error = new WERR_BAD_REQUEST(`WoC ${methodName} returned an error.`)
    return 'return'
  }

  return 'ok'
}

/**
 * Decide whether a caught error is retryable for script-hash history calls.
 * If not retryable, sets `r.error` and returns false.
 */
export function handleScriptHashHistoryCatch(
  r: GetScriptHashHistoryResult,
  error_: unknown,
  _url: string,
  methodName: string,
  retry: number,
  maxRetry: number
): boolean {
  const e = WalletError.fromUnknown(error_)
  if (e.code === 'ECONNRESET' && retry < maxRetry) return true
  r.error = new WERR_INTERNAL(`WoC ${methodName} service unavailable.`)
  return false
}

// ---------------------------------------------------------------------------
// getMerklePath helpers
// ---------------------------------------------------------------------------

export type MerklePathNoteWhat =
  | 'getMerklePathRetry'
  | 'getMerklePathNotFound'
  | 'getMerklePathBadStatus'
  | 'getMerklePathNoData'
  | 'getMerklePathSuccess'
  | 'getMerklePathNoHeader'
  | 'getMerklePathError'
  | 'getMerklePathInternal'

export interface MerklePathNote {
  what: MerklePathNoteWhat
  name: string
  status?: number
  statusText?: string
  target?: string
  code?: string
  description?: string
  [key: string]: boolean | string | number | undefined
}

export function makeMerklePathNote(
  what: MerklePathNoteWhat,
  name: string,
  extra: Partial<MerklePathNote> = {}
): MerklePathNote {
  return { what, name, ...extra }
}

/**
 * Classify a non-OK status response for getMerklePath.
 *
 * Returns `'retry'` when the request was rate-limited and the caller should retry,
 * `'notFound'` for 404, `'badStatus'` for other non-200 codes.
 */
export function classifyMerklePathResponse(
  status: number,
  statusText: string,
  retry: number
): 'retry' | 'notFound' | 'badStatus' | 'ok' {
  if (isWocRateLimited({ status, statusText }) && retry < 2) return 'retry'
  if (status === 404 && statusText === 'Not Found') return 'notFound'
  return 'badStatus'
}

// ---------------------------------------------------------------------------
// Rate limiting (HTTP 429)
// ---------------------------------------------------------------------------

/** Rate-limited attempts retried before a WhatsOnChain lookup reports an error. */
export const WOC_RATE_LIMIT_RETRIES = 2
/** First backoff after a 429 without a usable `Retry-After`; doubles per retry. */
export const WOC_RATE_LIMIT_BACKOFF_MSECS = 1_000
/** Upper bound for any single 429 wait, including a server-supplied `Retry-After`. */
export const WOC_RATE_LIMIT_MAX_BACKOFF_MSECS = 5_000

const MAX_RETRY_AFTER_LENGTH = 64

/**
 * True for an HTTP 429 response. The status code is authoritative; the status
 * text is a fallback for clients that do not report the code. HTTP/2 responses
 * carry no reason phrase, so the status text alone misses them.
 */
export function isWocRateLimited(response: { status?: unknown; statusText?: unknown }): boolean {
  return response.status === 429 || response.statusText === 'Too Many Requests'
}

function headerValue(headers: unknown, name: string): unknown {
  if (headers == null || typeof headers !== 'object') return undefined
  const get = (headers as { get?: unknown }).get
  if (typeof get === 'function') return get.call(headers, name)
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(headers))) {
    if (key.toLowerCase() === name && 'value' in descriptor) return descriptor.value
  }
  return undefined
}

/**
 * Read a `Retry-After` header (delay-seconds or HTTP-date) from a response, in
 * milliseconds. The SDK's default HTTP clients do not surface response headers,
 * so this returns `undefined` for them and the caller falls back to backoff; an
 * injected client that exposes `headers` (a `Headers`-like object with `get`, or
 * a plain record) is honoured.
 */
export function wocRetryAfterMsecs(response: unknown, nowMsecs: number = Date.now()): number | undefined {
  if (response == null || typeof response !== 'object') return undefined
  const raw = headerValue(Object.getOwnPropertyDescriptor(response, 'headers')?.value, 'retry-after')
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > MAX_RETRY_AFTER_LENGTH) return undefined
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000
  // An HTTP-date always names its weekday or month; this rejects bare numbers Date.parse would read as years.
  if (!/[a-z]/i.test(trimmed)) return undefined
  const dateMsecs = Date.parse(trimmed)
  if (!Number.isFinite(dateMsecs)) return undefined
  return Math.max(0, dateMsecs - nowMsecs)
}

function secureUnitRandom(): number {
  try {
    return Random(1)[0] / 255
  } catch {
    return 0.5
  }
}

/**
 * Milliseconds to wait before retrying a rate-limited request. A server
 * `Retry-After` wins, capped at {@link WOC_RATE_LIMIT_MAX_BACKOFF_MSECS};
 * otherwise exponential backoff from {@link WOC_RATE_LIMIT_BACKOFF_MSECS} with
 * ±25% jitter so concurrent clients do not retry in lockstep.
 */
export function wocRateLimitBackoffMsecs(
  retry: number,
  retryAfterMsecs?: number,
  random: () => number = secureUnitRandom
): number {
  if (retryAfterMsecs !== undefined) return Math.min(Math.max(0, retryAfterMsecs), WOC_RATE_LIMIT_MAX_BACKOFF_MSECS)
  const exponential = Math.min(WOC_RATE_LIMIT_BACKOFF_MSECS * 2 ** retry, WOC_RATE_LIMIT_MAX_BACKOFF_MSECS)
  const jitter = 0.75 + Math.min(1, Math.max(0, random())) * 0.5
  return Math.min(Math.round(exponential * jitter), WOC_RATE_LIMIT_MAX_BACKOFF_MSECS)
}
