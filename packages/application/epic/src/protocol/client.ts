import { AuthFetch, createPublicHTTPSFetch, type WalletInterface } from '@bsv/sdk'
import {
  MAX_BODY,
  check,
  checkSize,
  EpicSizeError,
  compare,
  decodeCanonical,
  encodeCanonical,
  isMap,
  type EpicMap,
  type EpicValue
} from '../core/index.js'
import { bytes, endpointUrl, pubkey } from '../profiles/terms.js'
import { hex, digest } from './invoices.js'
export const MEDIA = 'application/octet-stream'
export async function readBody(response: Pick<Response, 'headers' | 'body'>): Promise<Uint8Array> {
  const length = response.headers.get('content-length')
  if (length !== null) {
    check(/^\d+$/.test(length), 'invalid content length')
    checkSize(Number(length) <= MAX_BODY)
  }
  const reader = response.body?.getReader()
  check(reader, 'missing body')
  // Accept native fetch readers even on platforms without a WritableStream implementation.
  const chunks: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<Uint8Array>> {
          const { done, value } = await reader.read()
          return done ? { done: true, value: undefined } : { done: false, value }
        }
      }
    }
  }
  let used = 0,
    result = new Uint8Array(0),
    complete = false
  try {
    for await (const chunk of chunks) {
      const end = used + chunk.length
      if (end > MAX_BODY) throw new EpicSizeError('EPIC body too large')
      if (end > result.length) {
        const larger = new Uint8Array(Math.min(MAX_BODY, Math.max(256, end, result.length * 2)))
        larger.set(result.subarray(0, used))
        result = larger
      }
      result.set(chunk, used)
      used = end
    }
    complete = true
    return result.subarray(0, used)
  } finally {
    if (!complete) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
/** Millisecond deadlines for distinct BRC-104 operations. Each defaults to 30,000. */
export interface EpicEndpointTimeouts {
  /** Deadline for the HTTP fetch and its response-body read. */
  requestTimeoutMs?: number
  /** Deadline for the authenticated response, including wallet signing and verification. */
  responseTimeoutMs?: number
}

function endpointTimeout(duration = 30_000): number {
  check(
    Number.isSafeInteger(duration) && duration >= 1 && duration <= 2_147_483_647,
    'EPIC endpoint timeout must be an integer from 1 to 2147483647 milliseconds'
  )
  return duration
}

export class EpicEndpointClient {
  readonly #auth: AuthFetch
  readonly #url: string
  readonly #peer: string
  /** publicFetch must enforce public-only connection addresses on every connection including DNS changes. */
  constructor(
    wallet: WalletInterface,
    route: { url: string; key: Uint8Array },
    publicFetch: typeof fetch = createPublicHTTPSFetch(new URL(endpointUrl(route.url)).origin),
    originator?: string,
    timeouts: EpicEndpointTimeouts = {}
  ) {
    this.#url = endpointUrl(route.url)
    this.#peer = hex(pubkey(route.key))
    const url = this.#url
    const transport: typeof fetch = async (input, init) => {
      const response = await publicFetch(input, { ...init, redirect: 'error' })
      // BRC-104 verifies the body and returns signed headers only. Check the wire media type at its HTTP boundary.
      let requestedUrl: string
      if (typeof input === 'string') requestedUrl = input
      else if (input instanceof URL) requestedUrl = input.href
      else requestedUrl = input.url
      if (requestedUrl === url && response.status === 200)
        check(
          response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === MEDIA,
          'invalid EPIC response media type'
        )
      return response
    }
    this.#auth = new AuthFetch(
      wallet,
      undefined,
      undefined,
      originator,
      {
        maxResponseBytes: MAX_BODY,
        requestTimeoutMs: endpointTimeout(timeouts.requestTimeoutMs),
        responseTimeoutMs: endpointTimeout(timeouts.responseTimeoutMs)
      },
      transport
    )
  }
  async exchangeBytes(request: EpicMap): Promise<Uint8Array> {
    const response = await this.#auth.fetch(this.#url, {
      method: 'POST',
      headers: { 'content-type': MEDIA },
      body: encodeCanonical(request),
      expectedIdentityKey: this.#peer,
      allowPayments: false,
      requireMutualAuth: true
    })
    check(
      response.status === 200 && response.headers.get('x-bsv-auth-identity-key') === this.#peer,
      'EPIC transport unavailable'
    )
    return readBody(response)
  }
  async exchange(request: EpicMap): Promise<EpicMap> {
    const frame = decodeCanonical(await this.exchangeBytes(request))
    check(isMap(frame), 'invalid EPIC response')
    if (
      'attempt' in request &&
      ['prepare', 'authorize', 'submit', 'fill', 'status'].includes(String(request.op))
    ) {
      check(
        compare(bytes(frame.code, 20), bytes(request.code, 20)) === 0 &&
          compare(bytes(frame.attempt, 32), bytes(request.attempt, 32)) === 0 &&
          frame.profile === request.profile,
        'attempt response mismatch'
      )
    }
    return frame
  }
}
export function paymentPlan(tx: Uint8Array, sources: Uint8Array, receipt: EpicMap) {
  return digest(encodeCanonical([tx, sources, receipt]))
}
export function inboxId(
  chain: Uint8Array,
  code: Uint8Array,
  attempt: Uint8Array,
  profile: string,
  txid: Uint8Array,
  vout: number,
  deliveryHash: Uint8Array
) {
  return digest(
    encodeCanonical([
      'EPIC inbox v1',
      bytes(chain, 32),
      bytes(code, 20),
      bytes(attempt, 32),
      profile,
      bytes(txid, 32),
      vout,
      bytes(deliveryHash, 32)
    ])
  )
}
export function responseRevision(previous: EpicMap | undefined, next: EpicMap) {
  if (next.state === 'error') return previous
  check(
    typeof next.rev === 'number' && Number.isSafeInteger(next.rev) && next.rev > 0,
    'invalid revision'
  )
  if (previous) {
    check(typeof previous.rev === 'number', 'invalid preceding revision')
    if (next.rev < previous.rev) return previous
    if (next.rev === previous.rev)
      check(compare(encodeCanonical(next), encodeCanonical(previous)) === 0, 'inconsistent replay')
  }
  return next
}
export function checkWireSizes(messages: readonly EpicValue[]) {
  for (const item of messages) encodeCanonical(item)
}
