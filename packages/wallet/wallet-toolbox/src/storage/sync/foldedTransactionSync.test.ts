import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { deleteDB } from 'idb'
import { knex } from 'knex'
import { StorageIdb } from '../StorageIdb'
import { StorageKnex } from '../StorageKnex'
import { StorageProvider } from '../StorageProvider'
import { createSyncMap } from '../schema/entities/EntityBase'
import { EntityTransaction } from '../schema/entities/EntityTransaction'
import type { TableTransaction } from '../schema/tables/TableTransaction'

const lower = 'ab'.repeat(32)
const stamp = new Date(0)

async function fixture(kind: string) {
  const storage =
    kind === 'IndexedDB'
      ? new StorageIdb({ ...StorageProvider.createStorageBaseOptions('test'), dbName: randomUUID() })
      : new StorageKnex({
          ...StorageKnex.defaultOptions(),
          chain: 'test',
          knex: knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
        })
  await storage.migrate('folded identity fixture', '11'.repeat(32))
  if (storage instanceof StorageKnex && kind === 'NOCASE') {
    // Reapply the synthetic fixture's triggers after changing its column
    // collation. SQLite validates other-table triggers during table rebuild.
    const triggers: Array<{ name: string; sql: string }> = await storage
      .knex('sqlite_master')
      .where({ type: 'trigger' })
      .select('name', 'sql')
    for (const trigger of triggers) await storage.knex.raw('DROP TRIGGER ??', [trigger.name])
    await storage.knex.schema.alterTable('transactions', table => {
      table.specificType('txid', 'varchar(64) COLLATE NOCASE').alter()
    })
    for (const trigger of triggers) await storage.knex.raw(trigger.sql)
  }
  await storage.makeAvailable()
  const { user } = await storage.findOrInsertUser('02' + '11'.repeat(32))
  return { storage, userId: user.userId }
}

function row(userId: number, txid: string, reference: string): TableTransaction {
  return {
    userId,
    transactionId: 0,
    txid,
    reference,
    created_at: stamp,
    updated_at: stamp,
    status: 'unproven',
    isOutgoing: false,
    satoshis: 500,
    description: 'Original'
  }
}

async function close(storage: StorageKnex | StorageIdb) {
  await storage.destroy()
  if (storage instanceof StorageIdb) await deleteDB(storage.dbName)
}

describe.each(['BINARY', 'NOCASE', 'IndexedDB'])('%s singleton transaction spelling', kind => {
  test('a conflicting reference cannot redirect the newer action to a folded ID hit', async () => {
    const { storage, userId } = await fixture(kind)
    try {
      const selected = await storage.insertTransaction(row(userId, lower.toUpperCase(), 'b3JpZ2luYWw='))
      await storage.insertTransaction(row(userId, 'cd'.repeat(32), 'cmVjdg=='))
      const incoming = {
        ...row(90, lower, 'cmVjdg=='),
        transactionId: 7,
        description: 'Changed',
        updated_at: new Date(1000)
      }
      const before = await storage.findTransactions({ partial: { userId } })
      await expect(
        storage.transaction(async trx => {
          const match = await EntityTransaction.mergeFind(storage, userId, incoming, createSyncMap(), trx)
          expect(match.eo.id).toBe(selected)
          await match.eo.mergeExisting(storage, undefined, incoming, createSyncMap(), trx)
        })
      ).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
      expect(await storage.findTransactions({ partial: { userId } })).toEqual(before)
    } finally {
      await close(storage)
    }
  })

  test('a folded singleton respects the saved mapping and preserves the original spelling', async () => {
    const { storage, userId } = await fixture(kind)
    try {
      const selected = await storage.insertTransaction(row(userId, lower.toUpperCase(), 'b3JpZ2luYWw='))
      const incoming = { ...row(90, lower, 'bmV3'), transactionId: 7 }
      const map = createSyncMap()
      map.transaction.idMap[7] = selected + 100
      await expect(EntityTransaction.mergeFind(storage, userId, incoming, map)).rejects.toMatchObject({
        code: 'WERR_BAD_REQUEST'
      })
      map.transaction.idMap[7] = selected
      const result = await EntityTransaction.mergeFind(storage, userId, incoming, map)
      expect(result).toMatchObject({ found: true, eo: { id: selected, txid: lower.toUpperCase() } })
    } finally {
      await close(storage)
    }
  })

  test('exact ID matches retain precedence over a different reference and mapping', async () => {
    const { storage, userId } = await fixture(kind)
    try {
      const selected = await storage.insertTransaction(row(userId, lower, 'b3JpZ2luYWw='))
      const other = await storage.insertTransaction(row(userId, 'cd'.repeat(32), 'cmVjdg=='))
      const incoming = { ...row(90, lower, 'cmVjdg=='), transactionId: 7 }
      const map = createSyncMap()
      map.transaction.idMap[7] = other
      expect((await EntityTransaction.mergeFind(storage, userId, incoming, map)).eo.id).toBe(selected)
    } finally {
      await close(storage)
    }
  })
})
