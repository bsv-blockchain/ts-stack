import { KeyDeriver, PrivateKey } from '@bsv/sdk'
import type * as sdk from '../../sdk'
import { Wallet } from '../../Wallet'
import { WalletStorageManager } from '../WalletStorageManager'

function fakeProvider(chain: sdk.Chain, storageName = `fake-${chain}`) {
  const findOrInsertUser = jest.fn(async (identityKey: string) => ({
    user: { userId: 1, identityKey, activeStorage: `sik-${chain}` },
    isNew: false
  }))
  const provider = {
    isStorageProvider: () => false,
    setServices: () => {},
    makeAvailable: async () => ({ chain, storageName, storageIdentityKey: `sik-${chain}` }),
    findOrInsertUser
  } as unknown as sdk.WalletStorageProvider
  return { provider, findOrInsertUser }
}

function walletOn(chain: sdk.Chain, storage?: WalletStorageManager) {
  const keyDeriver = new KeyDeriver(PrivateKey.fromRandom())
  storage ??= new WalletStorageManager(keyDeriver.identityKey)
  return { wallet: new Wallet({ chain, keyDeriver, storage }), storage, keyDeriver }
}

describe('WalletStorageManager wallet chain check', () => {
  test("a 'test' wallet refuses remote storage reporting 'ttn' before registering a user", async () => {
    const { storage } = walletOn('test')
    const { provider, findOrInsertUser } = fakeProvider('ttn', 'staging-storage')
    await expect(storage.addWalletStorageProvider(provider)).rejects.toThrow(
      "Storage 'staging-storage' is on chain 'ttn' but this wallet is on chain 'test'"
    )
    expect(findOrInsertUser).not.toHaveBeenCalled()
    expect(storage.canMakeAvailable()).toBe(false)
  })

  test('an active provider given to the constructor is checked on makeAvailable', async () => {
    const keyDeriver = new KeyDeriver(PrivateKey.fromRandom())
    const { provider } = fakeProvider('test')
    const storage = new WalletStorageManager(keyDeriver.identityKey, provider)
    new Wallet({ chain: 'main', keyDeriver, storage })
    await expect(storage.makeAvailable()).rejects.toMatchObject({ name: 'WERR_NETWORK_CHAIN' })
  })

  test('a wallet built on an already available storage on another chain throws', async () => {
    const keyDeriver = new KeyDeriver(PrivateKey.fromRandom())
    const storage = new WalletStorageManager(keyDeriver.identityKey, fakeProvider('main').provider)
    await storage.makeAvailable()
    expect(() => new Wallet({ chain: 'test', keyDeriver, storage })).toThrow(
      "Storage 'fake-main' is on chain 'main' but this wallet is on chain 'test'"
    )
  })

  test('storage on the wallet chain is accepted', async () => {
    const { storage } = walletOn('test')
    await storage.addWalletStorageProvider(fakeProvider('test').provider)
    expect((await storage.makeAvailable()).chain).toBe('test')
  })
})
