import { PrivateKey } from '@bsv/sdk'
import { Chain } from '../../sdk/types'
import { WERR_INVALID_PARAMETER } from '../../sdk/WERR_errors'
import { remoteStorageUrl } from '../remoteStorageUrl'
import { SetupClient } from '../../SetupClient'
import { Setup, SetupEnv } from '../../Setup'
import { WalletStorageManager } from '../../storage/WalletStorageManager'

const goTestnet = 'https://go-wallet-testnet-us-1.bsvblockchain.tech'

describe('remoteStorageUrl', () => {
  test.each<[Chain, string]>([
    ['main', 'https://go-wallet-us-1.bsvblockchain.tech'],
    ['test', goTestnet],
    ['ttn', 'https://go-wallet-ttn-us-1.bsvblockchain.tech'],
    ['tstn', 'https://go-wallet-tstn-us-1.bsvblockchain.tech']
  ])('%s defaults to %s', (chain, url) => {
    expect(remoteStorageUrl(chain, 'storageUrl')).toBe(url)
  })

  test.each<Chain>(['stn', 'regtest', 'mock'])('%s without a URL throws', chain => {
    expect(() => remoteStorageUrl(chain, 'endpointUrl')).toThrow(WERR_INVALID_PARAMETER)
    expect(() => remoteStorageUrl(chain, 'endpointUrl')).toThrow(/endpointUrl.*no default remote storage/)
  })

  test.each<Chain>(['main', 'test', 'stn', 'ttn', 'tstn', 'regtest', 'mock'])('explicit URL wins for %s', chain => {
    expect(remoteStorageUrl(chain, 'storageUrl', 'https://example.test')).toBe('https://example.test')
  })
})

describe('Setup sites resolve the remote storage URL', () => {
  const rootKey = PrivateKey.fromRandom()
  const rootKeyHex = rootKey.toHex()
  const identityKey = rootKey.toPublicKey().toString()
  const envFor = (chain: Chain): SetupEnv => ({
    chain,
    identityKey,
    identityKey2: identityKey,
    filePath: undefined,
    taalApiKey: '',
    devKeys: { [identityKey]: rootKeyHex },
    mySQLConnection: ''
  })
  const sites: Array<[string, (chain: Chain, url?: string) => Promise<unknown>]> = [
    [
      'SetupClient.createWalletClientNoEnv',
      (chain, storageUrl) => SetupClient.createWalletClientNoEnv({ chain, rootKeyHex, storageUrl })
    ],
    [
      'SetupClient.createWalletClient',
      (chain, endpointUrl) => SetupClient.createWalletClient({ chain, rootKeyHex, endpointUrl })
    ],
    [
      'Setup.createWalletClientNoEnv',
      (chain, storageUrl) => Setup.createWalletClientNoEnv({ chain, rootKeyHex, storageUrl })
    ],
    ['Setup.createWalletClient', (chain, endpointUrl) => Setup.createWalletClient({ env: envFor(chain), endpointUrl })]
  ]

  let endpoints: string[]
  beforeEach(() => {
    endpoints = []
    jest.spyOn(WalletStorageManager.prototype, 'addWalletStorageProvider').mockImplementation(async provider => {
      endpoints.push((provider as unknown as { endpointUrl: string }).endpointUrl)
    })
    jest.spyOn(WalletStorageManager.prototype, 'makeAvailable').mockResolvedValue({} as never)
  })
  afterEach(() => jest.restoreAllMocks())

  test.each(sites)('%s defaults a testnet wallet to the Go testnet storage', async (_name, create) => {
    await create('test')
    expect(endpoints).toEqual([goTestnet])
  })

  test.each(sites)('%s prefers an explicit URL', async (_name, create) => {
    await create('test', 'https://example.test')
    expect(endpoints).toEqual(['https://example.test'])
  })

  test.each(sites)('%s rejects regtest without a URL', async (_name, create) => {
    await expect(create('regtest')).rejects.toThrow(WERR_INVALID_PARAMETER)
    expect(endpoints).toEqual([])
  })
})
