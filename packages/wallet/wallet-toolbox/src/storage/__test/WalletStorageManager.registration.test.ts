import type * as sdk from '../../sdk'
import { WalletStorageManager } from '../WalletStorageManager'
import { snapshotHttpFixture } from '../../../test/utils/snapshotArchiveHttpFixtures'
import { StorageClient } from '../remoting/StorageClient'
import { StorageClient as StorageMobile } from '../remoting/StorageMobile'
import { PrivateKey } from '@bsv/sdk'

const identity = '02' + '11'.repeat(32)

function provider(key: string, selected = 'primary') {
  const findOrInsertUser = jest.fn(async (identityKey: string) => ({
    user: { identityKey, activeStorage: selected, userId: key === 'primary' ? 7 : 15 },
    isNew: false
  }))
  const storage = {
    isStorageProvider: () => false,
    makeAvailable: async () => ({ storageIdentityKey: key, storageName: key, chain: 'test' }),
    findOrInsertUser
  } as unknown as sdk.WalletStorageProvider
  return { storage, findOrInsertUser }
}

test('a failed backup registration leaves the original selection and its authorized writer usable', async () => {
  const primary = provider('primary'),
    sibling = provider('sibling'),
    backup = provider('backup'),
    manager = new WalletStorageManager(identity, primary.storage, [sibling.storage]),
    auth = await manager.getAuth(true),
    before = manager.getStores(),
    failure = new Error('provider unavailable')
  let started!: () => void, resume!: () => void
  const entered = new Promise<void>(resolve => {
      started = resolve
    }),
    gate = new Promise<void>(resolve => {
      resume = resolve
    })
  backup.findOrInsertUser.mockImplementationOnce(async () => {
    started()
    await gate
    throw failure
  })
  const registration = manager.addWalletStorageProvider(backup.storage)
  await entered
  const during = manager.getStores()
  const writer = manager.runAsWriter(async active => active)
  resume()
  const [failed, written] = await Promise.allSettled([registration, writer])
  expect(failed).toEqual({ status: 'rejected', reason: failure })
  expect(during).toEqual(before)
  expect(written).toEqual({ status: 'fulfilled', value: primary.storage })
  expect(manager.isActiveEnabled).toBe(true)
  expect(await manager.getAuth(true)).toBe(auth)
  expect(auth).toEqual({ identityKey: identity, userId: 7, isActive: true })
  expect(manager.getStores()).toEqual(before)
  expect(manager.getAllStores()).toEqual(['primary', 'sibling'])
  await manager.addWalletStorageProvider(backup.storage)
  expect(manager.getBackupStores()).toEqual(['sibling', 'backup'])
  expect(backup.findOrInsertUser).toHaveBeenCalledTimes(2)
})

test('failure of the first registration does not strand the next queued provider', async () => {
  const manager = new WalletStorageManager(identity),
    failure = new Error('offline'),
    rejected = provider('rejected'),
    primary = provider('primary')
  rejected.findOrInsertUser.mockRejectedValueOnce(failure)
  const results = await Promise.allSettled([
    manager.addWalletStorageProvider(rejected.storage),
    manager.addWalletStorageProvider(primary.storage)
  ])
  expect(results[0]).toEqual({ status: 'rejected', reason: failure })
  expect(results[1].status).toBe('fulfilled')
  expect(manager.getAllStores()).toEqual(['primary'])
  expect(manager.getActive()).toBe(primary.storage)
  expect(manager.isActiveEnabled).toBe(true)
})

test('registration checks the returned user before publishing the first provider', async () => {
  const manager = new WalletStorageManager(identity),
    primary = provider('primary')
  primary.findOrInsertUser.mockResolvedValueOnce({
    user: { identityKey: 'another user', userId: 8, activeStorage: 'primary' },
    isNew: false
  })
  await expect(manager.addWalletStorageProvider(primary.storage)).rejects.toMatchObject({
    code: 'WERR_INVALID_OPERATION'
  })
  expect(manager.canMakeAvailable()).toBe(false)
  expect(manager.isAvailable()).toBe(false)
  await manager.addWalletStorageProvider(primary.storage)
  expect((await manager.getAuth(true)).userId).toBe(7)
})

test('a registered conflict still blocks writes, even after another provider fails to join', async () => {
  const manager = new WalletStorageManager(identity, provider('primary').storage),
    conflict = provider('other', 'other'),
    failed = provider('failed')
  await manager.addWalletStorageProvider(conflict.storage)
  expect(manager.getConflictingStores()).toEqual(['other'])
  failed.findOrInsertUser.mockRejectedValueOnce(new Error('offline'))
  await expect(manager.addWalletStorageProvider(failed.storage)).rejects.toThrow('offline')
  expect(manager.getConflictingStores()).toEqual(['other'])
  await expect(manager.getAuth(true)).rejects.toMatchObject({ code: 'WERR_NOT_ACTIVE' })
})

test.each([StorageClient, StorageMobile])(
  'authenticated %p refuses registration then retries on the same session',
  async Client => {
    const key = PrivateKey.fromRandom(),
      primary = await snapshotHttpFixture(true, false, 'test', 'first', key)
    let backup: Awaited<ReturnType<typeof snapshotHttpFixture>> | undefined
    try {
      backup = await snapshotHttpFixture(true, false, 'test', 'second', key)
      const manager = new WalletStorageManager(primary.identityKey, primary.storage)
      const auth = await manager.getAuth(true)
      const user = await backup.storage.findUserByIdentityKey(primary.identityKey)
      await backup.storage.updateUser(user!.userId, { activeStorage: 'first' })
      const { url } = await backup.serve()
      const client = new Client(backup.wallet, url, { serverIdentityKey: backup.serverIdentityKey })
      await client.makeAvailable()
      const fail = jest.spyOn(backup.storage, 'findOrInsertUser').mockRejectedValue(new Error('temporarily offline'))
      try {
        await expect(manager.addWalletStorageProvider(client)).rejects.toThrow()
        expect(fail).toHaveBeenCalled()
        expect(await manager.getAuth(true)).toBe(auth)
        expect(manager.getAllStores()).toEqual(['first'])
        expect(await manager.runAsWriter(async store => store)).toBe(primary.storage)
      } finally {
        fail.mockRestore()
      }
      await manager.addWalletStorageProvider(client)
      expect(manager.getBackupStores()).toEqual(['second'])
      expect(manager.getActive()).toBe(primary.storage)
      expect(manager.isActiveEnabled).toBe(true)
      expect((await backup.storage.findUserByIdentityKey(primary.identityKey))!.userId).toBe(user!.userId)
    } finally {
      await Promise.all([primary.close(), backup?.close()])
    }
  }
)
