import { HttpClient, HttpClientRequestOptions, HttpClientResponse } from '@bsv/sdk'
import { WalletServices } from '../../../sdk/WalletServices.interfaces'
import { WalletToolboxWhatsOnChainConfig, WhatsOnChain, WhatsOnChainNoServices } from '../WhatsOnChain'

const txid = '44'.repeat(32)
const scriptHash = 'aa'.repeat(32)
const blockHash = '00'.repeat(32)
const RAW_TX = '0100000000000000000000'

const notFound = <T>(): HttpClientResponse<T> =>
  ({ ok: false, status: 404, statusText: 'Not Found', data: undefined }) as unknown as HttpClientResponse<T>

/** Records each gate turn and each request start in one ordered log. */
function recorder(responses: Array<HttpClientResponse<unknown>> = []): {
  httpClient: HttpClient
  requestGate: jest.Mock
  log: string[]
  urls: string[]
  requests: HttpClientRequestOptions[]
} {
  const log: string[] = []
  const urls: string[] = []
  const requests: HttpClientRequestOptions[] = []
  const httpClient: HttpClient = {
    async request<T>(url: string, options: HttpClientRequestOptions): Promise<HttpClientResponse<T>> {
      log.push('request')
      urls.push(url)
      requests.push(options)
      const next = responses[requests.length - 1]
      return (next ?? notFound()) as HttpClientResponse<T>
    }
  }
  const requestGate = jest.fn(async (_signal?: AbortSignal) => {
    log.push('gate')
  })
  return { httpClient, requestGate, log, urls, requests }
}

/** Every request site of the provider, each answered with 404 so none retries. */
const requestSites: Array<[string, (woc: WhatsOnChain) => Promise<unknown>]> = [
  ['getStatusForTxids', async woc => await woc.getStatusForTxids([txid])],
  ['getTxPropagation', async woc => await woc.getTxPropagation(txid).catch(() => undefined)],
  ['getRawTx', async woc => await woc.getRawTx(txid)],
  ['postRawTx', async woc => await woc.postRawTx(RAW_TX)],
  ['updateBsvExchangeRate', async woc => await woc.updateBsvExchangeRate().catch(() => undefined)],
  ['getUtxoStatus', async woc => await woc.getUtxoStatus(scriptHash, 'hashBE', `${txid}.0`)],
  ['getScriptHashHistory', async woc => await woc.getScriptHashHistory(scriptHash)],
  ['getBlockHeaderByHash', async woc => await woc.getBlockHeaderByHash(blockHash)],
  ['getChainInfo', async woc => await woc.getChainInfo().catch(() => undefined)],
  ['getMerklePath', async woc => await woc.getMerklePath(txid, {} as WalletServices)],
  ['isValidRootForHeight', async woc => await woc.isValidRootForHeight(blockHash, 1)],
  ['currentHeight', async woc => await woc.currentHeight().catch(() => undefined)]
]

describe('WhatsOnChain API base URL', () => {
  test('sends every request to a configured base URL, without its trailing slash', async () => {
    for (const chain of ['main', 'test', 'ttn'] as const) {
      const { httpClient, urls } = recorder()
      const woc = new WhatsOnChain(chain, { httpClient, url: 'https://woc.example/v1/bsv/net/' }, {} as never)

      for (const [, call] of requestSites) await call(woc)

      expect(urls.length).toBeGreaterThanOrEqual(requestSites.length)
      for (const url of urls) {
        expect([chain, url.startsWith('https://woc.example/v1/bsv/net/')]).toEqual([chain, true])
        expect([chain, url.startsWith('https://woc.example/v1/bsv/net//')]).toEqual([chain, false])
      }
    }
  })

  test('keeps the public endpoint for each chain when no URL is configured', async () => {
    for (const [chain, base] of [
      ['main', 'https://api.whatsonchain.com/v1/bsv/main/'],
      ['test', 'https://api.whatsonchain.com/v1/bsv/test/'],
      ['ttn', 'https://api.woc-ttn.bsvblockchain.tech/v1/bsv/test/']
    ] as const) {
      const { httpClient, urls } = recorder()
      await new WhatsOnChain(chain, { httpClient }, {} as never).getRawTx(txid)
      expect(urls).toEqual([`${base}tx/${txid}/hex`])
    }
  })

  test('accepts plain HTTP only on localhost', async () => {
    for (const host of ['localhost:8080', '127.0.0.1:8080', '[::1]:8080', 'woc.localhost']) {
      const { httpClient, urls } = recorder()
      const url = `http://${host}/v1/bsv/main`
      await new WhatsOnChain('main', { httpClient, url }, {} as never).getRawTx(txid)
      expect(urls).toEqual([`${url}/tx/${txid}/hex`])
    }
  })

  test.each([
    ['plain HTTP off localhost', 'http://woc.example/v1/bsv/main'],
    ['credentials', 'https://user:secret@woc.example/v1/bsv/main'],
    ['a query', 'https://woc.example/v1/bsv/main?key=1'],
    ['a fragment', 'https://woc.example/v1/bsv/main#main'],
    ['a relative URL', '/v1/bsv/main'],
    ['surrounding whitespace', ' https://woc.example/v1/bsv/main'],
    ['a control character', 'https://woc.example/v1/bsv\u0001/main'],
    ['a non-URL scheme', 'javascript:alert(1)'],
    ['an empty string', ''],
    ['more than 2,048 characters', `https://woc.example/${'a'.repeat(2_029)}`],
    ['a non-string', 42]
  ])('rejects a URL with %s', (_name, url) => {
    expect(() => new WhatsOnChainNoServices('main', { url } as unknown as WalletToolboxWhatsOnChainConfig)).toThrow(
      /WhatsOnChain URL/
    )
  })

  test('refuses a URL for a chain with no WhatsOnChain service', () => {
    for (const chain of ['tstn', 'regtest'] as const) {
      expect(() => new WhatsOnChainNoServices(chain, { url: 'https://woc.example/v1/bsv/main' })).toThrow(
        `WhatsOnChain has no service for network '${chain}'.`
      )
      expect(new WhatsOnChainNoServices(chain, {}).isAvailable).toBe(false)
    }
  })
})

describe('WhatsOnChain request gate scope', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  test('without gateEveryRequest only the header-by-hash, chain-info and keyless UTXO reads wait on the gate', async () => {
    const pacedByDefault = new Set(['getBlockHeaderByHash', 'getChainInfo'])
    for (const apiKey of ['', 'configured-key']) {
      for (const [name, call] of requestSites) {
        const { httpClient, requestGate, requests } = recorder()
        await call(new WhatsOnChain('main', { apiKey, httpClient, requestGate }, {} as never))
        const paced = pacedByDefault.has(name) || (name === 'getUtxoStatus' && apiKey === '')
        expect([name, apiKey, requestGate.mock.calls.length]).toEqual([name, apiKey, paced ? requests.length : 0])
      }
    }
  })

  test('with gateEveryRequest every request start waits on the gate once, with or without a key', async () => {
    for (const apiKey of ['', 'configured-key']) {
      for (const [name, call] of requestSites) {
        const { httpClient, requestGate, log } = recorder()
        const woc = new WhatsOnChain('main', { apiKey, httpClient, requestGate, gateEveryRequest: true }, {} as never)
        await call(woc)
        expect(log.length).toBeGreaterThan(0)
        const expected = Array.from({ length: log.length }, (_, index) => (index % 2 === 0 ? 'gate' : 'request'))
        expect([name, apiKey, log]).toEqual([name, apiKey, expected])
      }
    }
  })

  test('with gateEveryRequest no request starts until the gate resolves', async () => {
    for (const [name, call] of [requestSites[2], requestSites[5], requestSites[7]]) {
      const { httpClient, log } = recorder()
      let releaseGate!: () => void
      const gate = new Promise<void>(resolve => {
        releaseGate = resolve
      })
      const requestGate = jest.fn(async () => await gate)
      const woc = new WhatsOnChain(
        'main',
        { apiKey: 'configured-key', httpClient, requestGate, gateEveryRequest: true },
        {} as never
      )

      const pending = call(woc)
      await new Promise(resolve => setImmediate(resolve))
      expect([name, requestGate.mock.calls.length, log]).toEqual([name, 1, []])
      releaseGate()
      await pending
      expect([name, log]).toEqual([name, ['request']])
    }
  })

  test('a subclass that overrides request sees every request start, gated or not', async () => {
    class Instrumented extends WhatsOnChain {
      readonly seen: string[] = []
      protected override request<T, Data = unknown>(
        url: string,
        options: HttpClientRequestOptions<Data>
      ): Promise<HttpClientResponse<T>> {
        this.seen.push(url)
        return super.request<T, Data>(url, options)
      }
    }
    for (const config of [{}, { gateEveryRequest: true }] as WalletToolboxWhatsOnChainConfig[]) {
      for (const apiKey of ['', 'configured-key']) {
        for (const [name, call] of requestSites) {
          const { httpClient, requestGate, log, urls } = recorder()
          const woc = new Instrumented('main', { ...config, apiKey, httpClient, requestGate }, {} as never)
          await call(woc)
          expect([name, apiKey, woc.seen]).toEqual([name, apiKey, urls])
          if (config.gateEveryRequest === true) {
            const expected = Array.from({ length: log.length }, (_, index) => (index % 2 === 0 ? 'gate' : 'request'))
            expect([name, apiKey, log]).toEqual([name, apiKey, expected])
          }
        }
      }
    }
  })

  test('with gateEveryRequest a subclass that rebuilds or repeats its request takes one gate turn per start', async () => {
    class Rebuild extends WhatsOnChain {
      protected override request<T, Data = unknown>(
        url: string,
        options: HttpClientRequestOptions<Data>
      ): Promise<HttpClientResponse<T>> {
        return super.request<T, Data>(url, { ...options, headers: { ...options.headers, 'X-Trace': '1' } })
      }
    }
    class Repeat extends WhatsOnChain {
      protected override async request<T, Data = unknown>(
        url: string,
        options: HttpClientRequestOptions<Data>
      ): Promise<HttpClientResponse<T>> {
        const first = await super.request<T, Data>(url, options)
        return first.status === 503 ? await super.request<T, Data>(url, options) : first
      }
    }
    // Repeat sees one 503 and starts the request again; every site then sees a 404.
    const unavailable = { ok: false, status: 503, statusText: '', data: undefined } as HttpClientResponse<unknown>
    for (const Subclass of [Rebuild, Repeat]) {
      for (const apiKey of ['', 'configured-key']) {
        for (const [name, call] of requestSites) {
          const { httpClient, requestGate, log } = recorder(Subclass === Repeat ? [unavailable] : [])
          await call(new Subclass('main', { apiKey, httpClient, requestGate, gateEveryRequest: true }, {} as never))
          const expected = Array.from({ length: log.length }, (_, index) => (index % 2 === 0 ? 'gate' : 'request'))
          expect([Subclass.name, name, apiKey, log]).toEqual([Subclass.name, name, apiKey, expected])
        }
      }
    }
  })

  test('a UTXO lookup passes its signal to the request only with gateEveryRequest and a gate', async () => {
    for (const [gateEveryRequest, withGate, passed] of [
      [false, true, false],
      [true, true, true],
      [true, false, false]
    ]) {
      const { httpClient, requestGate, requests } = recorder()
      const controller = new AbortController()
      const config = { httpClient, gateEveryRequest, ...(withGate ? { requestGate } : {}) }
      const woc = new WhatsOnChain('main', config, {} as never)

      await woc.getUtxoStatus(scriptHash, 'hashBE', `${txid}.0`, controller.signal)
      controller.abort()

      expect([gateEveryRequest, withGate, requests[0].signal?.aborted]).toEqual([gateEveryRequest, withGate, passed])
    }
  })

  test('with gateEveryRequest a retried request waits on the gate again', async () => {
    jest.useFakeTimers()
    const tooMany = { ok: false, status: 429, statusText: '', data: '' } as HttpClientResponse<unknown>
    const ok = { ok: true, status: 200, statusText: 'OK', data: '00' } as HttpClientResponse<unknown>
    const { httpClient, requestGate, log } = recorder([tooMany, ok])
    const woc = new WhatsOnChain(
      'main',
      { apiKey: 'configured-key', httpClient, requestGate, gateEveryRequest: true },
      {} as never
    )

    const pending = woc.getRawTx(txid)
    await jest.advanceTimersByTimeAsync(2000)

    await expect(pending).resolves.toBe('00')
    expect(log).toEqual(['gate', 'request', 'gate', 'request'])
  })

  test('with gateEveryRequest the anonymous retry after a rejected key waits on the gate once', async () => {
    const unauthorized = { ok: false, status: 401, statusText: 'Unauthorized', data: {} } as HttpClientResponse<unknown>
    const { httpClient, requestGate, log, requests } = recorder([unauthorized])
    const woc = new WhatsOnChainNoServices('main', {
      apiKey: 'rejected-key',
      httpClient,
      requestGate,
      gateEveryRequest: true
    })

    await woc.getBlockHeaderByHash(blockHash)

    expect(log).toEqual(['gate', 'request', 'gate', 'request'])
    expect(requests[0].headers).toMatchObject({ Authorization: 'rejected-key' })
    expect(requests[1].headers).not.toHaveProperty('Authorization')
  })

  test('with gateEveryRequest a keyed UTXO lookup cancelled inside the gate starts no request', async () => {
    const { httpClient, requests } = recorder()
    let releaseGate!: () => void
    const gate = new Promise<void>(resolve => {
      releaseGate = resolve
    })
    const controller = new AbortController()
    const woc = new WhatsOnChain(
      'main',
      { apiKey: 'configured-key', httpClient, requestGate: async () => await gate, gateEveryRequest: true },
      {} as never
    )

    const pending = woc.getUtxoStatus(scriptHash, 'hashBE', `${txid}.0`, controller.signal)
    controller.abort()
    releaseGate()

    await expect(pending).resolves.toMatchObject({ status: 'error', isUtxo: undefined })
    expect(requests).toHaveLength(0)
  })

  test('with gateEveryRequest a request whose signal aborts inside the gate is not started', async () => {
    class Probe extends WhatsOnChainNoServices {
      async start(signal: AbortSignal): Promise<HttpClientResponse<unknown>> {
        return await this.request(`${this.URL}/chain/info`, { method: 'GET', signal })
      }
    }
    const { httpClient, requests } = recorder()
    const controller = new AbortController()
    const requestGate = jest.fn(async (signal?: AbortSignal) => {
      expect(signal).toBe(controller.signal)
      controller.abort(new Error('caller gave up'))
    })
    const probe = new Probe('main', { httpClient, requestGate, gateEveryRequest: true })

    await expect(probe.start(controller.signal)).rejects.toThrow('caller gave up')
    expect(requestGate).toHaveBeenCalledTimes(1)
    expect(requests).toHaveLength(0)
  })

  test('with gateEveryRequest a raw-transaction read refused for a chain with no service takes no gate turn', async () => {
    const { httpClient, requestGate, requests } = recorder()
    const woc = new WhatsOnChainNoServices('regtest', { httpClient, requestGate, gateEveryRequest: true })

    await expect(woc.getRawTx(txid)).rejects.toThrow("WhatsOnChain has no service for network 'regtest'.")
    expect(requestGate).not.toHaveBeenCalled()
    expect(requests).toHaveLength(0)
  })

  test('rejects a non-boolean gateEveryRequest', () => {
    expect(
      () =>
        new WhatsOnChainNoServices('main', { gateEveryRequest: 'yes' } as unknown as WalletToolboxWhatsOnChainConfig)
    ).toThrow('WhatsOnChain gateEveryRequest must be a boolean or absent.')
  })
})
