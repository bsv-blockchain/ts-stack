import { Services } from '../Services'
import { ChaintracksServiceClient } from '../chaintracker/chaintracks/ChaintracksServiceClient'
import { GoChaintracksServiceClient } from '../chaintracker/chaintracks/GoChaintracksServiceClient'
import {
  arcadeDefaultUrl,
  arcDefaultUrl,
  createDefaultWalletServicesOptions
} from '../createDefaultWalletServicesOptions'

describe('ChainTracks network defaults', () => {
  let stnChaintracks: string | undefined
  let stnArcade: string | undefined

  beforeEach(() => {
    stnChaintracks = process.env.STN_CHAINTRACKS_URL
    stnArcade = process.env.STN_ARCADE_URL
    process.env.STN_CHAINTRACKS_URL = 'https://stn.example/chaintracks/v2'
    process.env.STN_ARCADE_URL = 'https://stn.example'
  })

  afterEach(() => {
    if (stnChaintracks == null) delete process.env.STN_CHAINTRACKS_URL
    else process.env.STN_CHAINTRACKS_URL = stnChaintracks
    if (stnArcade == null) delete process.env.STN_ARCADE_URL
    else process.env.STN_ARCADE_URL = stnArcade
  })

  test.each(['main', 'test', 'ttn'] as const)('%s defaults to the credential-free v2 client', chain => {
    expect(createDefaultWalletServicesOptions(chain).chaintracks).toBeInstanceOf(GoChaintracksServiceClient)
  })

  test('stn uses an explicit v2 endpoint without adding explorer fallbacks', () => {
    const options = createDefaultWalletServicesOptions('stn')
    expect(options.chaintracks).toBeInstanceOf(GoChaintracksServiceClient)
    const services = new Services(options)
    const names = [
      ...services.getMerklePathServices.services,
      ...services.getRawTxServices.services,
      ...services.getUtxoStatusServices.services,
      ...services.getStatusForTxidsServices.services,
      ...services.getScriptHashHistoryServices.services
    ].map(service => service.name)
    expect(names).not.toContain('WhatsOnChain')
    expect(names).not.toContain('Bitails')
  })

  test('stn falls back to an operator Arcade v1 path without aliasing another network', () => {
    delete process.env.STN_CHAINTRACKS_URL
    process.env.STN_ARCADE_URL = 'https://stn.example///'

    expect(arcadeDefaultUrl('stn')).toBe('https://stn.example///')
    expect(arcDefaultUrl('stn')).toBe('https://stn.example///')
    expect(createDefaultWalletServicesOptions('stn').chaintracks).toBeInstanceOf(ChaintracksServiceClient)
  })

  test('default service factories reject mock-chain construction', () => {
    expect(() => createDefaultWalletServicesOptions('mock')).toThrow("does not support 'mock' chain")
    expect(() => new Services('mock')).toThrow("Use MockServices for 'mock' chain")
  })
})

describe('browser-runtime ChainTracks defaults (CORS-reachable service contract)', () => {
  const g = globalThis as { window?: unknown }

  afterEach(() => {
    delete g.window
  })

  test.each(['main', 'test'] as const)(
    '%s under a browser runtime uses the public BSVA v2 service',
    chain => {
      g.window = { document: {} }
      const client = createDefaultWalletServicesOptions(chain).chaintracks
      expect(client).toBeInstanceOf(GoChaintracksServiceClient)
    }
  )

  test('a window WITHOUT a document (a Node global shim) is not a browser runtime', () => {
    g.window = {}
    expect(createDefaultWalletServicesOptions('main').chaintracks).toBeInstanceOf(GoChaintracksServiceClient)
  })
})

describe('Services.getHeight — WhatsOnChain belt behind the chaintracks single point of failure', () => {
  test('an explicitly configured fallback can serve the height', async () => {
    const services = new Services('main')
    services.options.legacyExplorers = { whatsOnChain: true }
    services.options.chaintracks = {
      currentHeight: async () => {
        throw new Error('Load failed') // the CORS-blocked browser fetch shape
      }
    } as unknown as typeof services.options.chaintracks
    ;(services as unknown as { whatsonchain: { getChainInfo: () => Promise<{ blocks: number }> } }).whatsonchain = {
      getChainInfo: async () => ({ blocks: 900_123 })
    }
    await expect(services.getHeight()).resolves.toBe(900_123)
  })

  test('unconfigured explorers are never contacted when chaintracks fails', async () => {
    const services = new Services('main')
    const original = new Error('chaintracks unreachable')
    services.options.chaintracks = {
      currentHeight: async () => {
        throw original
      }
    } as unknown as typeof services.options.chaintracks
    const lookup = jest.spyOn(services.whatsonchain, 'getChainInfo')
    await expect(services.getHeight()).rejects.toBe(original)
    expect(lookup).not.toHaveBeenCalled()
  })
})
