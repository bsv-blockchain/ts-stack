import { outputSpellingsKnex } from '../schema/outputSpellingsKnex'
import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { deleteDB } from 'idb'
import { knex } from 'knex'
import { StorageIdb } from '../StorageIdb'
import { StorageKnex } from '../StorageKnex'
import { StorageProvider } from '../StorageProvider'
import { createSyncMap } from '../schema/entities/EntityBase'
import { otherOutputSpellings, outputSpelling } from '../schema/entities/outputSpelling'
import { EntityOutput } from '../schema/entities/EntityOutput'
import type { TableOutput } from '../schema/tables/TableOutput'

const identity = '02' + '11'.repeat(32)
const stamp = new Date(0)
const txid = 'ab12'.repeat(16)
function fixture(kind: string) {
  return kind === 'SQLite'
    ? new StorageKnex({
        ...StorageKnex.defaultOptions(),
        chain: 'test',
        knex: knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
      })
    : new StorageIdb({ ...StorageProvider.createStorageBaseOptions('test'), dbName: randomUUID() })
}
test.each(['SQLite', 'IndexedDB'])(
  '%s rejects output-only case aliases across reclaimed parents in either order',
  async kind => {
    const storage = fixture(kind)
    try {
      await storage.migrate('reclaimed outpoint', '11'.repeat(32))
      await storage.makeAvailable()
      const userId = (await storage.findOrInsertUser(identity)).user.userId
      const transaction = {
        userId,
        transactionId: 0,
        created_at: stamp,
        updated_at: stamp,
        status: 'completed' as const,
        isOutgoing: false,
        satoshis: 5,
        description: 'Original'
      }
      const first = await storage.insertTransaction({ ...transaction, reference: 'first', txid })
      const second = await storage.insertTransaction({
        ...transaction,
        reference: 'reclaim',
        txid: 'cd'.repeat(32),
        noSendExpiryReclaimTxid: txid.toUpperCase(),
        noSendExpiryState: 'reclaimed'
      })
      const output: TableOutput = {
        userId: 99,
        transactionId: 100,
        outputId: 200,
        created_at: stamp,
        updated_at: stamp,
        txid,
        vout: 0,
        satoshis: 5,
        spendable: true,
        change: false,
        providedBy: 'you',
        type: 'custom',
        purpose: 'test',
        outputDescription: 'Original',
        lockingScript: [81]
      }
      const resolve = (transactionId: number, id: string, vout: number) => {
        const map = createSyncMap()
        map.transaction.idMap[100] = transactionId
        return { map, operation: EntityOutput.mergeFind(storage, userId, { ...output, txid: id, vout }, map) }
      }
      for (const [a, aid, b, bid, vout] of [
        [second, txid.toUpperCase(), first, txid, 0],
        [first, txid, second, txid.toUpperCase(), 1]
      ] as const) {
        const one = resolve(a, aid, vout)
        const found = await one.operation
        expect(found.found).toBe(false)
        await found.eo.mergeNew(storage, userId, one.map)
        const before = await storage.findOutputs({ partial: { userId } })
        await expect(resolve(b, bid, vout).operation).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
        expect(await storage.findOutputs({ partial: { userId } })).toEqual(before)
      }
    } finally {
      await storage.destroy()
      if (storage instanceof StorageIdb) await deleteDB(storage.dbName)
    }
  }
)

test.each(['SQLite', 'IndexedDB'])(
  '%s output spelling reads are owner/vout scoped and inside the active writer',
  async kind => {
    const storage = fixture(kind)
    try {
      await storage.migrate('output index fixture', '11'.repeat(32))
      await storage.makeAvailable()
      const userId = (await storage.findOrInsertUser(identity)).user.userId
      const other = (await storage.findOrInsertUser('02' + '22'.repeat(32))).user.userId
      const parent = (owner: number, reference: string) =>
        storage.insertTransaction({
          userId: owner,
          reference,
          txid: 'ef'.repeat(32),
          transactionId: 0,
          created_at: stamp,
          updated_at: stamp,
          status: 'completed',
          isOutgoing: false,
          satoshis: 5,
          description: 'Original'
        })
      const first = await parent(userId, 'local'),
        foreign = await parent(other, 'foreign')
      const row = (transactionId: number, userId: number, id: string, vout: number): TableOutput => ({
        userId,
        transactionId,
        outputId: 0,
        txid: id,
        vout,
        created_at: stamp,
        updated_at: stamp,
        satoshis: 5,
        spendable: true,
        change: false,
        providedBy: 'you',
        type: 'custom',
        purpose: 'test',
        outputDescription: 'Original',
        lockingScript: [81]
      })
      await storage.insertOutput(row(foreign, other, txid.toUpperCase(), 0))
      await storage.insertOutput(row(first, userId, txid.toUpperCase(), 1))
      expect(await otherOutputSpellings(storage, userId, txid, 0)).toEqual([])
      await storage.transaction(async trx => {
        const id = await storage.insertOutput(row(first, userId, txid.toUpperCase(), 0), trx)
        expect(await otherOutputSpellings(storage, userId, txid, 0, trx)).toEqual([txid.toUpperCase()])
        await storage.updateOutput(id, { spendable: false }, trx)
        expect(await otherOutputSpellings(storage, userId, txid, 0, trx)).toEqual([txid.toUpperCase()])
      })
      expect(await otherOutputSpellings(storage, userId, 'opaque', 0)).toEqual([])
      expect(await otherOutputSpellings(storage, userId, '0'.repeat(64), 0)).toEqual([])
      await expect(otherOutputSpellings(storage, userId, txid, -1)).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    } finally {
      await storage.destroy()
      if (storage instanceof StorageIdb) await deleteDB(storage.dbName)
    }
  }
)

test('legacy output adapters must prove complete owner-scoped pages', async () => {
  const storage = fixture('SQLite')
  try {
    Object.defineProperty(storage, outputSpelling, { value: undefined })
    const rows = Array.from({ length: 129 }, (_, i) => ({
      outputId: i + 1,
      userId: 7,
      vout: 0,
      txid: i === 128 ? txid.toUpperCase() : txid
    }))
    const countOutputs = jest.fn(async () => rows.length)
    const findOutputs = jest.fn(async ({ paged: { offset, limit } }: { paged: { offset: number; limit: number } }) =>
      rows.slice(offset, offset + limit)
    )
    Object.assign(storage, { countOutputs, findOutputs })
    const read = () => otherOutputSpellings(storage, 7, txid, 0)
    expect(await read()).toEqual([txid.toUpperCase()])
    expect(findOutputs).toHaveBeenLastCalledWith({
      partial: { userId: 7, vout: 0 },
      noScript: true,
      trx: undefined,
      paged: { offset: 129, limit: 1 }
    })
    countOutputs.mockResolvedValueOnce(0)
    await expect(read()).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    countOutputs.mockResolvedValueOnce(130)
    await expect(read()).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    countOutputs.mockResolvedValueOnce(129).mockResolvedValueOnce(130)
    await expect(read()).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    for (const invalid of [{ userId: 8 }, { vout: 1 }, { outputId: 0 }, { outputId: 1 }]) {
      const wrong = rows.slice(0, 128)
      wrong[2] = { ...wrong[2], ...invalid }
      findOutputs.mockResolvedValueOnce(wrong)
      await expect(read()).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    }
    const findOutputSpellings = jest.fn(async () => [txid.toUpperCase()])
    Object.assign(storage, { findOutputSpellings })
    expect(await read()).toEqual([txid.toUpperCase()])
    for (const invalid of [[txid], ['cd'.repeat(32)], [txid.toUpperCase(), txid.toUpperCase(), txid.toUpperCase()]]) {
      findOutputSpellings.mockResolvedValueOnce(invalid)
      await expect(read()).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    }
  } finally {
    await storage.destroy()
  }
})

test('folding SQLite output ranges return each physical spelling once', async () => {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
  try {
    await db.raw('CREATE TABLE outputs(userId INTEGER,txid TEXT COLLATE NOCASE,vout INTEGER)')
    await db.raw('CREATE INDEX idx_outputs_user_txid_vout ON outputs(userId,txid,vout)')
    await db('outputs').insert([
      { userId: 1, txid: txid.toUpperCase(), vout: 0 },
      { userId: 1, txid: txid.toUpperCase(), vout: 0 },
      { userId: 1, txid: 'aB12'.repeat(16), vout: 1 }
    ])
    expect(await outputSpellingsKnex(db, 1, txid, 0, 'idx_outputs_user_txid_vout')).toEqual([txid.toUpperCase()])
    await db('outputs').insert({ userId: 1, txid: 'aB12'.repeat(16), vout: 0 })
    expect((await outputSpellingsKnex(db, 1, txid, 0, 'idx_outputs_user_txid_vout')).sort()).toEqual(
      [txid.toUpperCase(), 'aB12'.repeat(16)].sort()
    )
  } finally {
    await db.destroy()
  }
})
