import { HttpClient, HttpClientRequestOptions, HttpClientResponse } from '@bsv/sdk'
import { Services } from '../Services'
import * as publicRate from '../providers/whatsOnChainPublicRate'
import { WalletServicesOptions } from '../../sdk/WalletServices.interfaces'

const txid = '44'.repeat(32)
const scriptHash = 'aa'.repeat(32)

function recordingClient(): {
  httpClient: HttpClient
  urls: string[]
  requests: HttpClientRequestOptions[]
  log: string[]
} {
  const urls: string[] = []
  const requests: HttpClientRequestOptions[] = []
  const log: string[] = []
  const httpClient: HttpClient = {
    async request<T>(url: string, options: HttpClientRequestOptions): Promise<HttpClientResponse<T>> {
      log.push('request')
      urls.push(url)
      requests.push(options)
      return { ok: false, status: 404, statusText: 'Not Found', data: undefined } as unknown as HttpClientResponse<T>
    }
  }
  return { httpClient, urls, requests, log }
}

function servicesWith(options: Partial<WalletServicesOptions>): Services {
  return new Services({ ...Services.createDefaultOptions('main'), ...options })
}

describe('Services whatsOnChainConfig', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('forwards the URL and HTTP client to the WhatsOnChain provider', async () => {
    const { httpClient, urls } = recordingClient()
    const services = servicesWith({ whatsOnChainConfig: { url: 'https://woc.example/v1/bsv/main', httpClient } })

    await expect(services.getRawTx(txid)).resolves.toMatchObject({ txid })
    await services.whatsonchain.getStatusForTxids([txid])

    expect(urls).toEqual([
      `https://woc.example/v1/bsv/main/tx/${txid}/hex`,
      'https://woc.example/v1/bsv/main/txs/status'
    ])
  })

  test('forwards the request timeout to the WhatsOnChain provider', () => {
    const services = servicesWith({ whatsOnChainConfig: { requestTimeoutMsecs: 1234 } })
    expect((services.whatsonchain as unknown as { requestTimeoutMsecs: number }).requestTimeoutMsecs).toBe(1234)
    expect(() => servicesWith({ whatsOnChainConfig: { requestTimeoutMsecs: 0 } })).toThrow(
      'WhatsOnChain request timeout must be an integer'
    )
  })

  test('takes the API key only from whatsOnChainApiKey', async () => {
    const keyed = recordingClient()
    await servicesWith({
      whatsOnChainApiKey: 'configured-key',
      whatsOnChainConfig: { httpClient: keyed.httpClient, apiKey: 'other-key' } as never
    }).whatsonchain.getRawTx(txid)
    expect(keyed.requests[0].headers).toMatchObject({ Authorization: 'configured-key' })

    const keyless = recordingClient()
    await servicesWith({
      whatsOnChainConfig: { httpClient: keyless.httpClient, apiKey: 'other-key' } as never
    }).whatsonchain.getRawTx(txid)
    expect(keyless.requests[0].headers).not.toHaveProperty('Authorization')
  })

  test('a host gate with gateEveryRequest paces every WhatsOnChain request, keyed included', async () => {
    const shared = jest.spyOn(publicRate, 'waitForWhatsOnChainPublicRate').mockResolvedValue(undefined)
    const { httpClient, log } = recordingClient()
    const requestGate = jest.fn(async () => {
      log.push('gate')
    })
    const services = servicesWith({
      whatsOnChainApiKey: 'configured-key',
      whatsOnChainConfig: { httpClient, requestGate, gateEveryRequest: true }
    })

    await services.getRawTx(txid)
    await services.whatsonchain.getUtxoStatus(scriptHash, 'hashBE', `${txid}.0`)
    await services.whatsonchain.postRawTx('0100000000000000000000')
    await services.whatsonchain.getChainInfo().catch(() => undefined)

    expect(log).toEqual(['gate', 'request', 'gate', 'request', 'gate', 'request', 'gate', 'request'])
    expect(shared).not.toHaveBeenCalled()
  })

  test('a keyless host gate without gateEveryRequest replaces the shared scheduler at the same calls', async () => {
    const shared = jest.spyOn(publicRate, 'waitForWhatsOnChainPublicRate').mockResolvedValue(undefined)
    const { httpClient, urls } = recordingClient()
    const requestGate = jest.fn(async () => {})
    const services = servicesWith({ whatsOnChainConfig: { httpClient, requestGate } })

    await services.whatsonchain.getUtxoStatus(scriptHash, 'hashBE', `${txid}.0`)
    await services.whatsonchain.getRawTx(txid)

    expect(urls).toHaveLength(2)
    expect(requestGate).toHaveBeenCalledTimes(1)
    expect(shared).not.toHaveBeenCalled()
  })

  test('a host config without a gate keeps the shared keyless scheduler at the same calls', async () => {
    const shared = jest.spyOn(publicRate, 'waitForWhatsOnChainPublicRate').mockResolvedValue(undefined)
    const { httpClient, urls } = recordingClient()
    const services = servicesWith({ whatsOnChainConfig: { url: 'https://woc.example/v1/bsv/main', httpClient } })

    await services.whatsonchain.getUtxoStatus(scriptHash, 'hashBE', `${txid}.0`)
    await services.whatsonchain.getRawTx(txid)

    expect(urls).toHaveLength(2)
    expect(shared).toHaveBeenCalledTimes(1)
  })

  test('gateEveryRequest without a host gate paces every keyless request with the shared scheduler', async () => {
    const shared = jest.spyOn(publicRate, 'waitForWhatsOnChainPublicRate').mockResolvedValue(undefined)
    const { httpClient, urls } = recordingClient()
    const services = servicesWith({ whatsOnChainConfig: { httpClient, gateEveryRequest: true } })

    await services.whatsonchain.getUtxoStatus(scriptHash, 'hashBE', `${txid}.0`)
    await services.whatsonchain.getRawTx(txid)
    await services.whatsonchain.getMerklePath(txid, services)

    expect(urls).toHaveLength(3)
    expect(shared).toHaveBeenCalledTimes(3)
  })

  test('without whatsOnChainConfig the public endpoint and default pacing are unchanged', async () => {
    const shared = jest.spyOn(publicRate, 'waitForWhatsOnChainPublicRate').mockResolvedValue(undefined)
    for (const whatsOnChainApiKey of [undefined, 'configured-key']) {
      shared.mockClear()
      const services = servicesWith({ whatsOnChainApiKey })
      const { httpClient, urls } = recordingClient()
      Object.defineProperty(services.whatsonchain, 'httpClient', { value: httpClient })

      await services.whatsonchain.getUtxoStatus(scriptHash, 'hashBE', `${txid}.0`)
      await services.whatsonchain.getRawTx(txid)

      expect(urls).toEqual([
        `https://api.whatsonchain.com/v1/bsv/main/script/${scriptHash}/unspent/all`,
        `https://api.whatsonchain.com/v1/bsv/main/tx/${txid}/hex`
      ])
      expect(shared).toHaveBeenCalledTimes(whatsOnChainApiKey === undefined ? 1 : 0)
    }
  })

  test.each([
    ['a string', 'https://woc.example'],
    ['an array', []],
    ['a number', 1]
  ])('rejects whatsOnChainConfig that is %s', (_name, whatsOnChainConfig) => {
    expect(() => servicesWith({ whatsOnChainConfig } as never)).toThrow('whatsOnChainConfig')
  })
})
