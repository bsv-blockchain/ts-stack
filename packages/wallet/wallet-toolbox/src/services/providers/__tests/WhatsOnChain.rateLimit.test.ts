import { HttpClient, HttpClientRequestOptions, HttpClientResponse } from '@bsv/sdk'
import { WhatsOnChain } from '../WhatsOnChain'
import {
  isWocRateLimited,
  WOC_RATE_LIMIT_BACKOFF_MSECS,
  WOC_RATE_LIMIT_MAX_BACKOFF_MSECS,
  wocRateLimitBackoffMsecs,
  wocRetryAfterMsecs
} from '../whatsOnChainHelpers'

const scriptHash = 'aa'.repeat(32)
const txid = '44'.repeat(32)
const outpoint = `${txid}.0`
const unspentBody = { script: scriptHash, result: [{ tx_hash: txid, value: 42, height: 10, tx_pos: 0 }], error: '' }
// An empty UTXO set for the script: a 200 with this body would prove the outpoint spent.
const emptyBody = { script: scriptHash, result: [], error: '' }

function rateLimited<T>(headers?: unknown): HttpClientResponse<T> {
  const response = { ok: false as const, status: 429, statusText: '', data: emptyBody as T }
  return (headers === undefined ? response : { ...response, headers }) as HttpClientResponse<T>
}

function scripted(responses: Array<HttpClientResponse<unknown>>): {
  httpClient: HttpClient
  requests: Array<{ at: number; options: HttpClientRequestOptions }>
} {
  const requests: Array<{ at: number; options: HttpClientRequestOptions }> = []
  const httpClient: HttpClient = {
    async request<T>(_url: string, options: HttpClientRequestOptions): Promise<HttpClientResponse<T>> {
      requests.push({ at: Date.now(), options })
      const next = responses[Math.min(requests.length - 1, responses.length - 1)]
      return next as HttpClientResponse<T>
    }
  }
  return { httpClient, requests }
}

const ok = <T>(data: unknown): HttpClientResponse<T> => ({ ok: true, status: 200, statusText: 'OK', data: data as T })

describe('WhatsOnChain rate-limit helpers', () => {
  test('detects 429 by status code, with the reason phrase as a fallback', () => {
    expect(isWocRateLimited({ status: 429, statusText: '' })).toBe(true)
    expect(isWocRateLimited({ status: 0, statusText: 'Too Many Requests' })).toBe(true)
    expect(isWocRateLimited({ status: 503, statusText: 'Service Unavailable' })).toBe(false)
    expect(isWocRateLimited({ status: 200, statusText: 'OK' })).toBe(false)
  })

  test('reads Retry-After as delay-seconds or HTTP-date from Headers or a plain record', () => {
    const now = Date.parse('2026-01-01T00:00:00Z')
    expect(wocRetryAfterMsecs({ headers: new Headers({ 'Retry-After': '3' }) }, now)).toBe(3000)
    expect(wocRetryAfterMsecs({ headers: { 'RETRY-AFTER': ' 2 ' } }, now)).toBe(2000)
    expect(wocRetryAfterMsecs({ headers: { 'retry-after': ['1'] } }, now)).toBe(1000)
    expect(wocRetryAfterMsecs({ headers: { 'retry-after': 'Thu, 01 Jan 2026 00:00:04 GMT' } }, now)).toBe(4000)
    expect(wocRetryAfterMsecs({ headers: { 'retry-after': 'Wed, 31 Dec 2025 00:00:00 GMT' } }, now)).toBe(0)
    expect(wocRetryAfterMsecs({ headers: { 'retry-after': 'soon' } }, now)).toBeUndefined()
    expect(wocRetryAfterMsecs({ headers: { 'retry-after': '-1' } }, now)).toBeUndefined()
    expect(wocRetryAfterMsecs({ headers: { 'retry-after': '1'.repeat(65) } }, now)).toBeUndefined()
    expect(wocRetryAfterMsecs({ status: 429 }, now)).toBeUndefined()
    expect(wocRetryAfterMsecs(undefined, now)).toBeUndefined()
  })

  test('caps Retry-After and otherwise backs off exponentially with bounded jitter', () => {
    expect(wocRateLimitBackoffMsecs(0, 3000)).toBe(3000)
    expect(wocRateLimitBackoffMsecs(0, 120_000)).toBe(WOC_RATE_LIMIT_MAX_BACKOFF_MSECS)
    expect(wocRateLimitBackoffMsecs(0, undefined, () => 0)).toBe(WOC_RATE_LIMIT_BACKOFF_MSECS * 0.75)
    expect(wocRateLimitBackoffMsecs(0, undefined, () => 1)).toBe(WOC_RATE_LIMIT_BACKOFF_MSECS * 1.25)
    expect(wocRateLimitBackoffMsecs(1, undefined, () => 0.5)).toBe(WOC_RATE_LIMIT_BACKOFF_MSECS * 2)
    expect(wocRateLimitBackoffMsecs(10, undefined, () => 1)).toBe(WOC_RATE_LIMIT_MAX_BACKOFF_MSECS)
    for (let retry = 0; retry < 4; retry++) {
      const msecs = wocRateLimitBackoffMsecs(retry)
      expect(msecs).toBeGreaterThan(0)
      expect(msecs).toBeLessThanOrEqual(WOC_RATE_LIMIT_MAX_BACKOFF_MSECS)
    }
  })
})

describe('WhatsOnChain.getUtxoStatus under rate limiting', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  test('recovers from a 429 without a reason phrase and returns the conclusive answer', async () => {
    jest.useFakeTimers()
    const { httpClient, requests } = scripted([rateLimited(), ok(unspentBody)])
    const requestGate = jest.fn(async () => {})
    const woc = new WhatsOnChain('main', { httpClient, requestGate }, {} as never)

    const pending = woc.getUtxoStatus(scriptHash, 'hashBE', outpoint)
    await jest.advanceTimersByTimeAsync(WOC_RATE_LIMIT_MAX_BACKOFF_MSECS)

    await expect(pending).resolves.toMatchObject({ status: 'success', isUtxo: true })
    expect(requests).toHaveLength(2)
    expect(requestGate).toHaveBeenCalledTimes(2)
  })

  test('waits for the server Retry-After before retrying', async () => {
    jest.useFakeTimers()
    const { httpClient, requests } = scripted([rateLimited({ 'retry-after': '3' }), ok(unspentBody)])
    const woc = new WhatsOnChain('main', { httpClient, requestGate: async () => {} }, {} as never)

    const pending = woc.getUtxoStatus(scriptHash, 'hashBE', outpoint)
    await jest.advanceTimersByTimeAsync(2999)
    expect(requests).toHaveLength(1)
    await jest.advanceTimersByTimeAsync(1)
    expect(requests).toHaveLength(2)
    expect(requests[1].at - requests[0].at).toBe(3000)

    await expect(pending).resolves.toMatchObject({ status: 'success', isUtxo: true })
  })

  test('paces keyless lookups through the request gate and leaves keyed lookups unpaced', async () => {
    const keyless = scripted([ok(unspentBody)])
    const keylessGate = jest.fn(async () => {})
    await new WhatsOnChain(
      'main',
      { httpClient: keyless.httpClient, requestGate: keylessGate },
      {} as never
    ).getUtxoStatus(scriptHash, 'hashBE', outpoint)
    expect(keylessGate).toHaveBeenCalledTimes(1)

    const keyed = scripted([ok(unspentBody)])
    const keyedGate = jest.fn(async () => {})
    const result = await new WhatsOnChain(
      'main',
      { apiKey: 'configured-key', httpClient: keyed.httpClient, requestGate: keyedGate },
      {} as never
    ).getUtxoStatus(scriptHash, 'hashBE', outpoint)
    expect(result).toMatchObject({ status: 'success', isUtxo: true })
    expect(keyedGate).not.toHaveBeenCalled()
    expect(keyed.requests[0].options.headers).toMatchObject({ Authorization: 'configured-key' })
  })

  test('does not start a request when cancellation occurs inside an injected gate', async () => {
    const { httpClient, requests } = scripted([ok(unspentBody)])
    let releaseGate!: () => void
    const gate = new Promise<void>(resolve => {
      releaseGate = resolve
    })
    const controller = new AbortController()
    const woc = new WhatsOnChain('main', { httpClient, requestGate: async () => await gate }, {} as never)

    const pending = woc.getUtxoStatus(scriptHash, 'hashBE', outpoint, controller.signal)
    controller.abort()
    releaseGate()

    await expect(pending).resolves.toMatchObject({ status: 'error', isUtxo: undefined })
    expect(requests).toHaveLength(0)
  })

  test('a persistent 429 ends as an error, never as spent, even with an empty-result body', async () => {
    jest.useFakeTimers()
    const { httpClient, requests } = scripted([rateLimited()])
    const woc = new WhatsOnChain('main', { httpClient, requestGate: async () => {} }, {} as never)

    const pending = woc.getUtxoStatus(scriptHash, 'hashBE', outpoint)
    await jest.advanceTimersByTimeAsync(2 * WOC_RATE_LIMIT_MAX_BACKOFF_MSECS)

    const result = await pending
    expect(result).toMatchObject({ status: 'error', details: [], isUtxo: undefined })
    expect(result.error?.message).toContain('rate limited')
    expect(requests).toHaveLength(3)
  })
})
