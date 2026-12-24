import 'fake-indexeddb/auto'
import { PrivateKey } from '@bsv/sdk'
import { randomUUID } from 'node:crypto'
import { deleteDB, openDB } from 'idb'
import { upgradeActionBatchStoresV2, upgradeAllStoresV1, upgradeOutputBaskets } from '../idbHelpers'
import type { StorageIdbSchema } from '../schema/StorageIdbSchema'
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

// Request the original version explicitly, just as the old client would.
async function inspectDatabase(name: string, version: number) {
  const db = await openDB(name, version)
  try {
    const names = Array.from(db.objectStoreNames)
    const tx = db.transaction(names, 'readonly')
    const stores = await Promise.all(
      names.map(async name => {
        const store = tx.objectStore(name)
        const indexes = Array.from(store.indexNames, name => {
          const { keyPath, unique, multiEntry } = store.index(name)
          return { name, keyPath, unique, multiEntry }
        })
        return { name, keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes, rows: await store.getAll() }
      })
    )
    await tx.done
    return { version: db.version, stores }
  } finally {
    db.close()
  }
}

const stamp = new Date('2026-01-01')
const settings = {
  created_at: stamp,
  updated_at: stamp,
  storageIdentityKey: '42'.repeat(32),
  storageName: 'original',
  chain: 'test',
  dbtype: 'IndexedDB',
  maxOutputScript: 1024
}
const basket = {
  created_at: stamp,
  updated_at: stamp,
  basketId: 1,
  userId: 1,
  isDeleted: false,
  name: 'default',
  numberOfDesiredUTXOs: 144,
  minimumDesiredUTXOValue: 32
}

type V7Defect = 'unrelated store' | 'truncated wallet' | 'invalid settings' | 'wrong key path' | 'wrong index'

async function seedVersion7(name: string, defect?: V7Defect) {
  const db = await openDB<StorageIdbSchema>(name, 7, {
    upgrade(db, _old, _next, tx) {
      db.createObjectStore('settings', { keyPath: 'storageIdentityKey' })
      if (defect === 'unrelated store' || defect === 'truncated wallet') {
        upgradeOutputBaskets(db)
        return
      }
      if (defect === 'wrong key path' || defect === 'wrong index') {
        const keyPath = defect === 'wrong key path' ? 'id' : 'userId'
        const users = db.createObjectStore('users', { keyPath, autoIncrement: true })
        users.createIndex('identityKey', defect === 'wrong index' ? 'other' : 'identityKey', { unique: true })
      }
      upgradeAllStoresV1(db)
      upgradeActionBatchStoresV2(db)
      tx.objectStore('proven_txs').createIndex('height', 'height')
      const transactions = tx.objectStore('transactions')
      transactions.createIndex('txid_userId', ['txid', 'userId'])
      transactions.createIndex('noSendExpiryState', 'noSendExpiryState')
      transactions.createIndex('noSendExpiryReclaimTxid', 'noSendExpiryReclaimTxid')
    }
  })
  try {
    const partial = { chain: settings.chain, storageIdentityKey: settings.storageIdentityKey }
    await db.put('settings', defect === 'unrelated store' || defect === 'invalid settings' ? partial : settings)
    await db.put('output_baskets', basket)
  } finally {
    db.close()
  }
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

  test('refuses a wrong-chain upgrade without changing v6, then upgrades on the original chain', async () => {
    const name = 'legacy-' + randomUUID()
    const wrong = new StorageIdb({ ...options(name), chain: 'main' })
    const matching = new StorageIdb(options(name))
    const proof = {
      created_at: stamp,
      updated_at: stamp,
      provenTxId: 1,
      txid: 'ab'.repeat(32),
      height: 800000,
      index: 0,
      blockHash: 'cd'.repeat(32),
      merkleRoot: 'ef'.repeat(32),
      rawTx: [1, 2, 3],
      merklePath: [4, 5, 6]
    }
    const old = await openDB<StorageIdbSchema>(name, 6, {
      upgrade(db) {
        upgradeAllStoresV1(db)
        upgradeActionBatchStoresV2(db)
        db.createObjectStore('settings', { keyPath: 'storageIdentityKey' })
      }
    })
    try {
      await old.put('settings', settings)
      await old.put('proven_txs', proof)
      expect(old.transaction('proven_txs').store.indexNames.contains('height')).toBe(false)
      old.close()
      const before = await inspectDatabase(name, 6)
      await expect(wrong.migrate('wrong', '43'.repeat(32))).rejects.toMatchObject({ name: 'WERR_NETWORK_CHAIN' })
      expect(await inspectDatabase(name, 6)).toEqual(before)

      await expect(matching.migrate('new label', '44'.repeat(32))).resolves.toBe('7')
      expect(await matching.makeAvailable()).toEqual(settings)
      expect(await matching.db!.getAllFromIndex('proven_txs', 'height', proof.height)).toEqual([proof])
    } finally {
      old.close()
      await wrong.destroy()
      await matching.destroy()
      await deleteDB(name)
    }
  })

  test.each([false, true])('leaves an unrelated v1 database intact (has outputs=%s)', async hasOutputs => {
    const name = 'preferences-' + randomUUID()
    const wallet = new StorageIdb(options(name))
    const other = await openDB(name, 1, {
      upgrade(db) {
        const preferences = db.createObjectStore('preferences', { keyPath: 'id' })
        preferences.createIndex('theme', 'theme')
        if (hasOutputs) {
          const outputs = db.createObjectStore('outputs', { keyPath: 'outputId', autoIncrement: true })
          outputs.createIndex('transactionId_vout_userId', 'label', { unique: true })
        }
      }
    })
    try {
      await other.put('preferences', { id: 1, theme: 'dark' })
      other.close()
      const before = await inspectDatabase(name, 1)
      await expect(wallet.migrate('wallet', '42'.repeat(32))).rejects.toMatchObject({ name: 'WERR_INVALID_OPERATION' })
      expect(await inspectDatabase(name, 1)).toEqual(before)
    } finally {
      other.close()
      await wallet.destroy()
      await deleteDB(name)
    }
  })

  test.each<V7Defect>(['unrelated store', 'truncated wallet', 'invalid settings', 'wrong key path', 'wrong index'])(
    'rejects a v7 database with %s before writing basket defaults',
    async defect => {
      const name = 'incompatible-v7-' + randomUUID()
      const wallet = new StorageIdb(options(name))
      await seedVersion7(name, defect)
      try {
        const before = await inspectDatabase(name, 7)
        await expect(wallet.migrate('new label', '43'.repeat(32))).rejects.toMatchObject({
          name: 'WERR_INVALID_OPERATION'
        })
        await expect(wallet.makeAvailable()).rejects.toMatchObject({ name: 'WERR_INVALID_OPERATION' })
        expect(await inspectDatabase(name, 7)).toEqual(before)
      } finally {
        await wallet.destroy()
        await deleteDB(name)
      }
    }
  )

  test('a complete v7 wallet reopens and migrates its legacy basket default', async () => {
    const name = 'wallet-v7-' + randomUUID()
    const wallet = new StorageIdb(options(name))
    await seedVersion7(name)
    try {
      await expect(wallet.migrate('new label', '43'.repeat(32))).resolves.toBe('7')
      expect(await wallet.makeAvailable()).toEqual(settings)
      expect(await wallet.findUsers({ partial: {} })).toEqual([])
      expect(await wallet.db!.get('output_baskets', 1)).toMatchObject({ minimumDesiredUTXOValue: 5000 })
    } finally {
      await wallet.destroy()
      await deleteDB(name)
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
