import { HttpClient, HttpClientResponse } from '@bsv/sdk'
import { Services } from '../Services'
import * as publicRate from '../providers/whatsOnChainPublicRate'
import { WhatsOnChainServices } from '../chaintracker/chaintracks/Ingest/WhatsOnChainServices'

const scriptHash = 'aa'.repeat(32)
const txid = '44'.repeat(32)

function stubWhatsOnChain(services: Services): jest.Mock {
  const request = jest.fn(
    async <T>(): Promise<HttpClientResponse<T>> =>
      ({
        ok: true,
        status: 200,
        statusText: 'OK',
        data: { script: scriptHash, result: [{ tx_hash: txid, value: 1, height: 10, tx_pos: 0 }], error: '' }
      }) as HttpClientResponse<T>
  )
  const httpClient: HttpClient = { request }
  Object.defineProperty(services.whatsonchain, 'httpClient', { value: httpClient })
  return request
}

describe('Services WhatsOnChain public-rate pacing', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  test('keyless UTXO lookups wait on the shared public-rate scheduler', async () => {
    const gate = jest.spyOn(publicRate, 'waitForWhatsOnChainPublicRate').mockResolvedValue(undefined)
    // WhatsOnChain is an explicit legacy selection; the keyless adapter is the paced case.
    const services = new Services({ ...Services.createDefaultOptions('main'), legacyExplorers: { whatsOnChain: true } })
    const request = stubWhatsOnChain(services)

    await expect(services.getUtxoStatus(scriptHash, 'hashBE', `${txid}.0`)).resolves.toMatchObject({
      status: 'success',
      isUtxo: true
    })
    expect(request).toHaveBeenCalledTimes(1)
    expect(gate).toHaveBeenCalledTimes(1)
    // The same instance's other keyless calls now share the scheduler too.
    await services.whatsonchain.getChainInfo().catch(() => undefined)
    expect(gate).toHaveBeenCalledTimes(2)
  })

  test('UTXO lookups with an API key are not paced', async () => {
    const gate = jest.spyOn(publicRate, 'waitForWhatsOnChainPublicRate').mockResolvedValue(undefined)
    const services = new Services({ ...Services.createDefaultOptions('main'), whatsOnChainApiKey: 'configured-key' })
    const request = stubWhatsOnChain(services)

    await expect(services.getUtxoStatus(scriptHash, 'hashBE', `${txid}.0`)).resolves.toMatchObject({
      status: 'success',
      isUtxo: true
    })
    expect(request).toHaveBeenCalledTimes(1)
    // Other WhatsOnChain calls of a keyed instance are not paced either.
    await services.whatsonchain.getChainInfo().catch(() => undefined)
    expect(request).toHaveBeenCalledTimes(2)
    expect(gate).not.toHaveBeenCalled()
  })

  test('keyed ChainTracks requests keep their own spacing and skip the shared scheduler', async () => {
    const shared = jest.spyOn(publicRate, 'waitForWhatsOnChainPublicRate')
    const options = WhatsOnChainServices.createWhatsOnChainServicesOptions('main')
    options.apiKey = 'configured-key'
    options.minRequestIntervalMsecs = 0
    const chainTracks = new WhatsOnChainServices(options)
    const gate = (chainTracks.woc as unknown as { requestGate: () => Promise<void> }).requestGate

    await gate()
    await gate()
    expect(shared).not.toHaveBeenCalled()
  })

  test('the shared scheduler spaces request starts by the public interval', async () => {
    jest.useFakeTimers()
    const starts: number[] = []
    const all = Promise.all(
      [0, 1, 2].map(async () => {
        await publicRate.waitForWhatsOnChainPublicRate()
        starts.push(Date.now())
      })
    )
    await jest.advanceTimersByTimeAsync(3 * publicRate.WOC_PUBLIC_MIN_REQUEST_INTERVAL_MSECS)
    await all

    expect(starts).toHaveLength(3)
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(publicRate.WOC_PUBLIC_MIN_REQUEST_INTERVAL_MSECS)
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(publicRate.WOC_PUBLIC_MIN_REQUEST_INTERVAL_MSECS)
  })

  test('a cancelled waiter passes its turn on without a request start', async () => {
    jest.useFakeTimers()
    const interval = publicRate.WOC_PUBLIC_MIN_REQUEST_INTERVAL_MSECS
    // Move past any start time that earlier tests left in the shared scheduler.
    await jest.advanceTimersByTimeAsync(5_000)
    let firstStart = 0
    const first = publicRate.waitForWhatsOnChainPublicRate().then(() => {
      firstStart = Date.now()
    })
    await jest.advanceTimersByTimeAsync(0)
    await first

    const cancel = new AbortController()
    const cancelled = publicRate.waitForWhatsOnChainPublicRate(cancel.signal).then(
      () => 'started',
      (error: unknown) => error
    )
    let nextStart = 0
    const next = publicRate.waitForWhatsOnChainPublicRate().then(() => {
      nextStart = Date.now()
    })
    const reason = new Error('review deadline')
    cancel.abort(reason)
    await jest.advanceTimersByTimeAsync(3 * interval)
    await next

    await expect(cancelled).resolves.toBe(reason)
    // The next caller starts one interval after the first start, not two.
    expect(nextStart - firstStart).toBeGreaterThanOrEqual(interval)
    expect(nextStart - firstStart).toBeLessThan(2 * interval)
    await expect(publicRate.waitForWhatsOnChainPublicRate(cancel.signal)).rejects.toBe(reason)
  })

  test('a ChainTracks interval of 0 does not shorten the shared floor', async () => {
    jest.useFakeTimers()
    const interval = publicRate.WOC_PUBLIC_MIN_REQUEST_INTERVAL_MSECS
    await jest.advanceTimersByTimeAsync(5_000)
    const options = WhatsOnChainServices.createWhatsOnChainServicesOptions('main')
    options.minRequestIntervalMsecs = 0
    const chainTracks = new WhatsOnChainServices(options)
    const gate = (chainTracks.woc as unknown as { requestGate: () => Promise<void> }).requestGate

    const starts: number[] = []
    const all = Promise.all([
      gate().then(() => starts.push(Date.now())),
      publicRate.waitForWhatsOnChainPublicRate().then(() => starts.push(Date.now())),
      gate().then(() => starts.push(Date.now()))
    ])
    await jest.advanceTimersByTimeAsync(4 * interval)
    await all

    starts.sort((a, b) => a - b)
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(interval)
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(interval)
  })
})
