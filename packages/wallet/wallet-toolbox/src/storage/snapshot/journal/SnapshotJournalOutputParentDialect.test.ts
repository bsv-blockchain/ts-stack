import { knex, type Knex } from 'knex'
import { createSyncMap } from '../../schema/entities/EntityBase'
import type { StorageKnex } from '../../StorageKnex'
import { installBrc38ImportTargetIndexes } from '../../portable/Brc38ImportTargetIndexes'
import { previewDestinationFixture } from '../../portable/Brc38ImportPreviewFixture'
import { SnapshotJournalPreparedEntityMerge } from './SnapshotJournalEntityMerge'

// Exercise the output-without-txid branch of the actual prepared merger.
// The surrounding capture machinery is irrelevant to the dialect selection.
function prepared(storage: StorageKnex, remaining = 16384) {
  const budget = { remaining }
  const probe: unknown = Object.assign(Object.create(SnapshotJournalPreparedEntityMerge.prototype), {
    storage,
    table: 'outputs',
    row: { transactionId: 100 },
    budget
  })
  const map = createSyncMap()
  map.transaction.idMap[100] = 60
  const read = Reflect.get(SnapshotJournalPreparedEntityMerge.prototype, 'expectedTransactionTxid') as (
    this: unknown,
    trx: Knex,
    map: ReturnType<typeof createSyncMap>,
    userId: number
  ) => Promise<unknown>
  return { budget, read: (trx: Knex, userId = 7) => read.call(probe, trx, map, userId) }
}

const txid = 'a'.repeat(64)

test.each(['mysql', 'mysql2'])(
  'missing output id reads its parent on the %s writer using bounded dialect SQL',
  async client => {
    const k = knex({ client: 'mysql2' })
    k.client.config.client = client
    Object.defineProperty(k, 'isTransaction', { value: true })
    const queries: Array<{ sql: string; bindings: unknown[] }> = []
    const connection = {
      query(
        query: { sql: string },
        bindings: unknown[],
        callback: (error: Error | null, rows?: unknown[], fields?: unknown[]) => void
      ) {
        queries.push({ sql: query.sql, bindings })
        callback(
          null,
          query.sql.includes('KEY_COLUMN_USAGE')
            ? [{ name: 'transactionId', position: 1 }]
            : [{ transactionId: 60, userId: 7, txid, noSendExpiryReclaimTxid: '' }],
          []
        )
      }
    }
    jest.spyOn(k.client, 'acquireConnection').mockResolvedValue(connection)
    jest.spyOn(k.client, 'releaseConnection').mockResolvedValue(undefined)
    try {
      const probe = prepared({} as StorageKnex)
      expect(await probe.read(k)).toBe(txid)
      expect(probe.budget.remaining).toBe(12288)
      expect(queries).toHaveLength(2)
      const sql = queries[1]
      expect(sql.sql).toContain('OCTET_LENGTH')
      expect(sql.sql).not.toMatch(/typeof|AS BLOB|pragma_/i)
      expect(sql.sql).toContain('for update nowait')
      expect(sql.sql).toContain('where `userId` = ? and `transactionId` = ? limit ?')
      expect(sql.bindings).toEqual([7, 60, 2])
      await expect(prepared({} as StorageKnex, 8191).read(k)).rejects.toThrow('capacity')
      expect(queries).toHaveLength(3)
    } finally {
      await k.destroy()
    }
  }
)

test('the same missing output id reader uses its retained SQLite writer, owner and budget', async () => {
  const target = await previewDestinationFixture(installBrc38ImportTargetIndexes)
  const stamp = new Date(0)
  try {
    await target.storage.insertUser({
      userId: 7,
      identityKey: 'dialect-test',
      activeStorage: '',
      created_at: stamp,
      updated_at: stamp
    })
    await target.storage.insertTransaction({
      transactionId: 60,
      userId: 7,
      reference: 'original',
      txid,
      status: 'unproven',
      isOutgoing: false,
      satoshis: 7,
      description: 'Original',
      created_at: stamp,
      updated_at: stamp
    })
    await target.k.transaction(async trx => {
      const probe = prepared(target.storage)
      expect(await probe.read(trx)).toBe(txid)
      expect(probe.budget.remaining).toBe(12288)
      await expect(prepared(target.storage).read(trx, 8)).rejects.toThrow()
      await expect(prepared(target.storage, 8191).read(trx)).rejects.toThrow('capacity')
      await target.storage.updateTransaction(60, { txid: undefined }, trx)
      expect(await prepared(target.storage).read(trx)).toBeUndefined()
      await target.storage.updateTransaction(60, { txid: 'b'.repeat(65) }, trx)
      await expect(prepared(target.storage).read(trx)).rejects.toThrow()
    })
    await expect(prepared(target.storage).read(target.k)).rejects.toThrow()
  } finally {
    await target.close()
  }
})
