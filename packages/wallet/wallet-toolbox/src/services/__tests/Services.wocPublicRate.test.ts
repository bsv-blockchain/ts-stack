import { HttpClient, HttpClientResponse } from '@bsv/sdk'
import { Services } from '../Services'
import * as publicRate from '../providers/whatsOnChainPublicRate'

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
    const services = new Services('main')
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
})
