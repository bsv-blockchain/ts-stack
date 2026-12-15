import { Services } from '../Services'
import { Arcade } from '../providers/Arcade'
import { arcadeDefaultUrl, createDefaultWalletServicesOptions } from '../createDefaultWalletServicesOptions'

/**
 * Verifies the Arcade-first / ARC-fallback wiring in Services and the option defaults.
 * No network is performed: Services construction only instantiates providers.
 */

const ARCADE_URL = 'https://arcade-v2-ttn-us-1.bsvblockchain.tech'
const LOSER_TXID = '11'.repeat(32)
const TARGET_TXID = '22'.repeat(32)

describe('Services Arcade wiring', () => {
  test('arcadeDefaultUrl maps all public Arcade deployments', () => {
    expect(arcadeDefaultUrl('main')).toBe('https://arcade-v2-us-1.bsvblockchain.tech')
    expect(arcadeDefaultUrl('ttn')).toBe('https://arcade-v2-ttn-us-1.bsvblockchain.tech')
    expect(arcadeDefaultUrl('test')).toBe('https://arcade-v2-testnet-us-1.bsvblockchain.tech')
  })

  test('arcadeDefaultUrl for tstn is driven by TSTN_ARCADE_URL', () => {
    const prev = process.env.TSTN_ARCADE_URL
    try {
      delete process.env.TSTN_ARCADE_URL
      // No private endpoint hardcoded: undefined until supplied at runtime.
      expect(arcadeDefaultUrl('tstn')).toBeUndefined()
      process.env.TSTN_ARCADE_URL = 'https://tstn.example.internal'
      expect(arcadeDefaultUrl('tstn')).toBe('https://tstn.example.internal')
    } finally {
      if (prev === undefined) delete process.env.TSTN_ARCADE_URL
      else process.env.TSTN_ARCADE_URL = prev
    }
  })

  test.each(['main', 'test'] as const)('%s enables only the BSVA broadcaster by default', chain => {
    const services = new Services(chain)
    expect(services.arcade).toBeInstanceOf(Arcade)
    expect(services.postBeefServices.services.map(item => item.name)).toEqual(['ArcadeBeef'])
    expect(services.getMerklePathServices.services.map(item => item.name)).toEqual(['Arcade'])
    expect(services.getRawTxServices.services).toHaveLength(0)
    expect(services.getUtxoStatusServices.services).toHaveLength(0)
    expect(services.getScriptHashHistoryServices.services).toHaveLength(0)
  })

  test('an explicit ARC credential stays with its original operator', () => {
    const options = createDefaultWalletServicesOptions('main', undefined, undefined, 'legacy-token')
    const services = new Services(options)
    expect(services.arcTaal.apiKey).toBe('legacy-token')
    expect(services.arcade?.apiKey).toBeUndefined()
    expect(services.postBeefServices.services.map(p => p.name)).toEqual(['ArcadeBeef', 'TaalArcBeef'])
  })

  test('a healthy BSV/USD market quote is cached and malformed currency is rejected', async () => {
    const services = new Services('main')
    const quote = jest.fn()
    services.options.fiatExchangeRatesFetch = quote
    quote.mockResolvedValueOnce(Response.json({ data: { currency: 'BSV', rates: { USD: '2.50' } } }))
    await expect(services.getBsvExchangeRate()).resolves.toBe(2.5)
    await expect(services.getBsvExchangeRate()).resolves.toBe(2.5)
    expect(quote).toHaveBeenCalledTimes(1)
    expect(quote.mock.calls[0][0].toString()).toBe('https://api.coinbase.com/v2/exchange-rates?currency=BSV')
    services.options.bsvExchangeRate.timestamp = new Date(0)
    quote.mockResolvedValueOnce(Response.json({ data: { currency: 'BTC', rates: { USD: '2.50' } } }))
    await expect(services.getBsvExchangeRate()).rejects.toThrow('currency')
    quote.mockResolvedValueOnce(Response.json({ data: { currency: 'BSV', rates: { USD: '0x55' } } }))
    await expect(services.getBsvExchangeRate()).rejects.toThrow('Malformed')
  })

  test('TTN enables its public Arcade provider by default', () => {
    const options = createDefaultWalletServicesOptions('ttn')
    expect(options.arcadeUrl).toBe(ARCADE_URL)
    const services = new Services(options)
    expect(services.arcade).toBeInstanceOf(Arcade)
    expect(services.postBeefServices.services[0].name).toBe('ArcadeBeef')
    expect(services.postBeefServices.services.some(s => s.name === 'TaalArcBeef')).toBe(false)
  })

  test('a legacy TAAL credential on TTN cannot register an adapter without an endpoint', () => {
    const options = createDefaultWalletServicesOptions('ttn', undefined, undefined, 'legacy-token')
    const services = new Services(options)
    expect(services.postBeefServices.services.map(item => item.name)).toEqual(['ArcadeBeef'])
    expect(services.arcade?.apiKey).toBeUndefined()
  })

  test('TTN Arcade can be explicitly disabled', () => {
    const options = createDefaultWalletServicesOptions(
      'ttn',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ''
    )
    expect(options.arcadeUrl).toBeUndefined()
  })

  test('arcadeUrl provided → Arcade registered FIRST in postBeefServices', () => {
    const options = createDefaultWalletServicesOptions(
      'test',
      undefined, // arcCallbackUrl
      'cb-token', // arcCallbackToken
      undefined, // taalArcApiKey
      undefined, // gorillaPoolArcApiKey
      undefined, // bitailsApiKey
      undefined, // deploymentId
      undefined, // chaintracks
      ARCADE_URL, // arcadeUrl
      undefined, // arcadeApiKey
      'cb-token' // arcadeCallbackToken (matches SSE token)
    )
    expect(options.arcadeUrl).toBe(ARCADE_URL)
    expect(options.arcadeConfig?.callbackToken).toBe('cb-token')

    options.legacyExplorers = { whatsOnChain: true }
    const services = new Services(options)
    expect(services.arcade).toBeInstanceOf(Arcade)
    // Arcade must be the FIRST broadcaster tried under 'UntilSuccess'.
    expect(services.postBeefServices.services[0].name).toBe('ArcadeBeef')
    // ARC (Taal) remains present as fallback.
    expect(services.postBeefServices.services.some(s => s.name === 'TaalArcBeef')).toBe(true)
    // Arcade is also a getMerklePath provider (proof acquisition), ahead of WhatsOnChain.
    expect(services.getMerklePathServices.services[0].name).toBe('Arcade')
    expect(services.getMerklePathServices.services.some(s => s.name === 'WhatsOnChain')).toBe(true)
    // Even an explicitly enabled legacy explorer is only a fallback.
    expect(services.getStatusForTxidsServices.services.map(s => s.name)).toEqual(['Arcade', 'WhatsOnChain'])
  })

  test('isUtxo rejects an inconclusive provider result instead of treating it as spent', async () => {
    const services = new Services(createDefaultWalletServicesOptions('test'))
    jest.spyOn(services, 'getUtxoStatus').mockResolvedValue({
      name: '<noservices>',
      status: 'error',
      details: []
    })

    await expect(services.isUtxo({ lockingScript: [0], txid: '11'.repeat(32), vout: 0 } as any)).rejects.toThrow(
      'UTXO provider <noservices> did not return a conclusive result'
    )
  })

  test('isUtxo returns a conclusive provider verdict', async () => {
    const services = new Services(createDefaultWalletServicesOptions('test'))
    jest.spyOn(services, 'getUtxoStatus').mockResolvedValue({
      name: 'test-provider',
      status: 'success',
      details: [],
      isUtxo: true
    })

    await expect(services.isUtxo({ lockingScript: [0], txid: '22'.repeat(32), vout: 1 } as any)).resolves.toBe(true)
  })

  test('explicit empty-string arcadeUrl keeps Arcade disabled', () => {
    const options = createDefaultWalletServicesOptions(
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      '' // arcadeUrl explicitly empty
    )
    expect(options.arcadeUrl).toBeUndefined()
  })

  test('continues past explorer unknown so Arcade can surface a durable rejection', async () => {
    const services = new Services(createDefaultWalletServicesOptions('test'))
    const explorer = jest.fn(async (txids: string[]) => ({
      name: 'explorer',
      status: 'success' as const,
      results: txids.map(txid => ({ txid, status: 'unknown' as const, depth: undefined }))
    }))
    const arcade = jest.fn(async (txids: string[]) => ({
      name: 'arcade',
      status: 'success' as const,
      results: txids.map(txid => ({
        txid,
        status: 'unknown' as const,
        depth: undefined,
        terminal: true,
        inputConflict: true,
        providerStatus: 'SEEN_IN_ORPHAN_MEMPOOL'
      }))
    }))
    services.getStatusForTxidsServices.services = [
      { name: 'explorer', service: explorer },
      { name: 'arcade', service: arcade }
    ]
    services.getStatusForTxidsServices.reset()

    const result = await services.getStatusForTxids([LOSER_TXID])

    expect(explorer).toHaveBeenCalledWith([LOSER_TXID])
    expect(arcade).toHaveBeenCalledWith([LOSER_TXID])
    expect(result.results[0]).toMatchObject({ terminal: true, inputConflict: true })
  })

  test('a mined observation overrides stale terminal lifecycle evidence', async () => {
    const services = new Services(createDefaultWalletServicesOptions('test'))
    services.getStatusForTxidsServices.services = [
      {
        name: 'arcade',
        service: async (txids: string[]) => ({
          name: 'arcade',
          status: 'success' as const,
          results: txids.map(txid => ({
            txid,
            status: 'unknown' as const,
            depth: undefined,
            terminal: true,
            inputConflict: true
          }))
        })
      },
      {
        name: 'explorer',
        service: async (txids: string[]) => ({
          name: 'explorer',
          status: 'success' as const,
          results: txids.map(txid => ({ txid, status: 'mined' as const, depth: 1 }))
        })
      }
    ]
    services.getStatusForTxidsServices.reset()

    await expect(services.getStatusForTxids([TARGET_TXID])).resolves.toMatchObject({
      status: 'success',
      results: [{ txid: TARGET_TXID, status: 'mined', depth: 1 }]
    })
  })
})

test('tracked results stay with Broadcaster across requests even with a legacy key', async () => {
  const options = createDefaultWalletServicesOptions('test')
  options.legacyExplorers = { whatsOnChain: true }
  const services = new Services(options)
  const [primary, fallback] = services.getStatusForTxidsServices.services
  primary.service = jest.fn(async txids => ({
    name: 'Arcade',
    status: 'success' as const,
    results: txids.map(txid => ({ txid, status: 'known' as const, depth: 0 }))
  }))
  fallback.service = jest.fn()
  for (const txid of [LOSER_TXID, TARGET_TXID]) {
    expect((await services.getStatusForTxids([txid])).results[0].status).toBe('known')
  }
  expect(primary.service).toHaveBeenCalledTimes(2)
  expect(fallback.service).not.toHaveBeenCalled()
})
