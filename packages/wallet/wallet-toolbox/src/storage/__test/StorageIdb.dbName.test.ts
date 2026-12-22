import 'fake-indexeddb/auto'
import { PrivateKey } from '@bsv/sdk'
import { randomUUID } from 'node:crypto'
import { StorageIdb, StorageIdbOptions } from '../StorageIdb'
import { SetupClient } from '../../SetupClient'

function options(dbName?: string): StorageIdbOptions {
  return {
    chain: 'test',
    commissionSatoshis: 0,
    commissionPubKeyHex: undefined,
    feeModel: { model: 'sat/kb', value: 1 },
    ...(dbName != null ? { dbName } : {})
  }
}

async function open(dbName?: string): Promise<StorageIdb> {
  const storage = new StorageIdb(options(dbName))
  await storage.migrate('dbName test', PrivateKey.fromRandom().toHex())
  await storage.makeAvailable()
  return storage
}

describe('StorageIdb database name', () => {
  test('defaults to the shared per-chain database', () => {
    expect(new StorageIdb(options()).dbName).toBe('wallet-toolbox-testnet')
  })

  test('refuses a blank name instead of opening an unnamed database', () => {
    expect(() => new StorageIdb(options(''))).toThrow('dbName')
    expect(() => new StorageIdb(options('  '))).toThrow('dbName')
    expect(() => new StorageIdb(options('named '))).toThrow('dbName')
    expect(() => new StorageIdb(options(' named'))).toThrow('dbName')
  })

  test.each(['wallet-packed-v1', 'wallet-restore-v1-' + 'a'.repeat(32)])(
    'reserves the storage layout suffix in %s',
    name => {
      expect(() => new StorageIdb(options(name))).toThrow('dbName')
    }
  )

  test.each([false, true])('rejects a different chain before migrating defaults (packed=%s)', async packed => {
    const name = 'chain-' + randomUUID()
    const opts = { ...options(name), ...(packed ? { packed: {} } : {}) }
    const original = new StorageIdb(opts)
    await original.migrate('original', PrivateKey.fromRandom().toHex())
    await original.destroy()
    const wrong = new StorageIdb({ ...opts, chain: 'main' })
    const reopened = new StorageIdb(opts)
    try {
      await expect(wrong.migrate('wrong', PrivateKey.fromRandom().toHex())).rejects.toMatchObject({
        name: 'WERR_NETWORK_CHAIN'
      })
      await expect(wrong.makeAvailable()).rejects.toMatchObject({ name: 'WERR_NETWORK_CHAIN' })
      expect(await reopened.makeAvailable()).toMatchObject({ chain: 'test', storageName: 'original' })
    } finally {
      await wrong.destroy()
      await reopened.destroy()
    }
  })

  test('keeps custom packed storage apart from the regular database', () => {
    expect(new StorageIdb({ ...options('named'), packed: {} }).dbName).toBe('named-packed-v1')
    expect(new StorageIdb(options('named')).dbName).toBe('named')
    expect(new StorageIdb({ ...options(), packed: {} }).dbName).toBe('wallet-toolbox-testnet-packed-v1')
  })

  test('does not alter the fixed isolated restore namespace', () => {
    const isolatedRestore = { profileId: 'a'.repeat(32) }
    expect(new StorageIdb({ ...options(), packed: {}, isolatedRestore }).dbName).toBe(
      `wallet-toolbox-testnet-restore-v1-${isolatedRestore.profileId}`
    )
    expect(() => new StorageIdb({ ...options('named'), packed: {}, isolatedRestore })).toThrow('dbName')
  })

  test('named stores keep their users apart', async () => {
    const identityKey = PrivateKey.fromRandom().toPublicKey().toString()
    const a = await open(`dbName-a-${randomUUID()}`)
    const b = await open(`dbName-b-${randomUUID()}`)
    try {
      await a.findOrInsertUser(identityKey)
      expect(await a.findUsers({ partial: { identityKey } })).toHaveLength(1)
      expect(await b.findUsers({ partial: { identityKey } })).toHaveLength(0)
    } finally {
      await a.destroy()
      await b.destroy()
    }
  })

  test('reopens the exact existing database without renaming or copying its contents', async () => {
    const identityKey = PrivateKey.fromRandom().toPublicKey().toString()
    const name = `dbName-existing-${randomUUID()}`
    const original = new StorageIdb(options())
    original.dbName = name
    await original.migrate('existing', PrivateKey.fromRandom().toHex())
    await original.makeAvailable()
    await original.findOrInsertUser(identityKey)
    await original.destroy()
    const reopened = await open(name)
    try {
      expect(await reopened.findUsers({ partial: { identityKey } })).toHaveLength(1)
    } finally {
      await reopened.destroy()
    }
  })

  test('createStorageIdb opens the requested database and keeps databaseName as the storage name', async () => {
    const dbName = `dbName-setup-${randomUUID()}`
    const storage = await SetupClient.createStorageIdb({
      chain: 'test',
      rootKeyHex: PrivateKey.fromRandom().toHex(),
      databaseName: 'setup storage',
      dbName
    })
    try {
      expect(storage.dbName).toBe(dbName)
      expect((await storage.makeAvailable()).storageName).toBe('setup storage')
    } finally {
      await storage.destroy()
    }
  })
})
