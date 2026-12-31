import { transactionSpellingsKnex } from '../schema/transactionSpellingsKnex'
import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { deleteDB } from 'idb'
import { knex } from 'knex'
import { StorageIdb } from '../StorageIdb'
import { StorageKnex } from '../StorageKnex'
import { StorageProvider } from '../StorageProvider'
import { transactionSpelling, otherTransactionSpellings } from '../schema/entities/transactionSpelling'
import { nextSpelling } from '../schema/transactionSpellingsIdb'

const txid = 'a123bcde'.repeat(8)
const mixed = 'A123bCdE'.repeat(8)
const now = new Date(0)

function fixture(kind: string) {
  return kind === 'SQLite'
    ? new StorageKnex({
        ...StorageKnex.defaultOptions(),
        chain: 'test',
        knex: knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
      })
    : new StorageIdb({ ...StorageProvider.createStorageBaseOptions('test'), dbName: randomUUID() })
}

test('each seek skips only impossible spellings', () => {
  const possibilities = ['A1BC', 'A1Bc', 'A1bC', 'A1bc', 'a1BC', 'a1Bc', 'a1bC', 'a1bc']
  for (const prefix of ['', 'A', 'a1', 'A1B', 'a1b', ...possibilities]) {
    for (const suffix of ['', '0', '1', '@', 'A', 'B', 'C', 'Z', 'a', 'b', 'c', 'd', 'z', 'zzzz', '\uffff']) {
      const key = prefix + suffix
      expect(nextSpelling('A1BC', 'a1bc', key)).toBe(possibilities.find(id => id > key))
    }
  }
})

test.each(['SQLite', 'IndexedDB'])('%s spelling probes honor the active writer, profile and key bounds', async kind => {
  const storage = fixture(kind)
  try {
    await storage.migrate('spelling fixture', 'ab'.repeat(32))
    await storage.makeAvailable()
    const { user } = await storage.findOrInsertUser('02' + '33'.repeat(32))
    const foreign = await storage.findOrInsertUser('02' + '44'.repeat(32))
    const lookup = (id = txid) => otherTransactionSpellings(storage, user.userId, id)
    let reference = 0
    const row = (txid: string, userId = user.userId) => ({
      userId,
      txid,
      transactionId: 0,
      reference: Buffer.from(String(++reference)).toString('base64'),
      created_at: now,
      updated_at: now,
      status: 'completed' as const,
      isOutgoing: false,
      satoshis: 500,
      description: 'Original'
    })
    await storage.insertTransaction(row(mixed, foreign.user.userId))
    await storage.insertTransaction(row(txid))
    await storage.insertTransaction(row('OPAQUE'))
    await storage.transaction(async trx => {
      for (let i = 0; i < 150; i++) {
        const id = 'A123BCe' + i.toString(16).padStart(57, '0')
        await storage.insertTransaction(row(id), trx)
        await storage.insertTransaction(row(id, foreign.user.userId), trx)
      }
      expect(await otherTransactionSpellings(storage, user.userId, txid, trx)).toEqual([])
      await storage.insertTransaction(row(mixed), trx)
      await storage.insertTransaction(row(mixed), trx)
      expect(await otherTransactionSpellings(storage, user.userId, txid, trx)).toEqual([mixed])
    })
    expect(await lookup()).toEqual([mixed])
    expect(await lookup('opaque')).toEqual([])
    expect(await lookup('0'.repeat(64))).toEqual([])
    await storage.insertTransaction(row(txid.toUpperCase()))
    expect((await lookup()).sort()).toEqual([mixed, txid.toUpperCase()].sort())
  } finally {
    await storage.destroy()
    if (storage instanceof StorageIdb) await deleteDB(storage.dbName)
  }
})

test('a separately bundled local adapter must identify only alternatives for this transaction', async () => {
  const storage = fixture('SQLite')
  try {
    Object.defineProperty(storage, transactionSpelling, { value: undefined })
    const check = () => otherTransactionSpellings(storage, 17, txid)
    const rows = Array.from({ length: 129 }, (_, i) => ({
      transactionId: i + 1,
      userId: 17,
      txid: i === 128 ? mixed : txid
    }))
    const countTransactions = jest.fn(async () => rows.length)
    const findTransactions = jest.fn(
      async ({ paged: { offset, limit } }: { paged: { offset: number; limit: number } }) =>
        rows.slice(offset, offset + limit)
    )
    Object.assign(storage, { countTransactions, findTransactions })
    expect(await check()).toEqual([mixed])
    expect(findTransactions).toHaveBeenCalledWith({
      partial: { userId: 17 },
      noRawTx: true,
      trx: undefined,
      paged: { offset: 128, limit: 1 }
    })
    countTransactions.mockResolvedValueOnce(0)
    await expect(check()).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    countTransactions.mockResolvedValueOnce(130)
    await expect(check()).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    countTransactions.mockResolvedValueOnce(129).mockResolvedValueOnce(132)
    await expect(check()).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    for (const invalid of [{ userId: 18 }, { transactionId: 0 }, { transactionId: 1 }]) {
      const copy = rows.slice(0, 128)
      copy[2] = { ...copy[2], ...invalid }
      findTransactions.mockResolvedValueOnce(copy)
      await expect(check()).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    }
    const findTransactionSpellings = jest.fn(async () => [mixed])
    Object.assign(storage, { findTransactionSpellings })
    expect(await check()).toEqual([mixed])
    expect(findTransactionSpellings).toHaveBeenCalledWith(17, txid, undefined)
    for (const invalid of [[txid], ['cd'.repeat(32)], [mixed, mixed, mixed]]) {
      findTransactionSpellings.mockResolvedValueOnce(invalid)
      await expect(check()).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    }
  } finally {
    await storage.destroy()
  }
})

test('folding SQLite transaction ranges return each physical spelling once', async () => {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
  try {
    await db.raw('CREATE TABLE transactions(userId INTEGER,txid TEXT COLLATE NOCASE)')
    await db.raw('CREATE INDEX idx_transactions_user_txid ON transactions(userId,txid)')
    await db('transactions').insert([
      { userId: 1, txid: txid.toUpperCase() },
      { userId: 1, txid: txid.toUpperCase() },
      { userId: 2, txid: mixed }
    ])
    expect(await transactionSpellingsKnex(db, 1, txid, 'idx_transactions_user_txid')).toEqual([txid.toUpperCase()])
    await db('transactions').insert({ userId: 1, txid: mixed })
    expect((await transactionSpellingsKnex(db, 1, txid, 'idx_transactions_user_txid')).sort()).toEqual(
      [txid.toUpperCase(), mixed].sort()
    )
  } finally {
    await db.destroy()
  }
})
