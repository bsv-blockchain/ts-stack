import { knex, type Knex } from 'knex'
import { createSyncMap } from '../../schema/entities/EntityBase'
import { brc38ImportTargetIndexName } from '../../portable/Brc38ImportTargetIndexes'
import { verifySnapshotJournalDestinationIdentity } from './SnapshotJournalDestinationIdentities'
import { snapshotJournalRevision } from './SnapshotJournalRevision'

describe('journal association with repeated transaction IDs', () => {
  let db: Knex
  const txid = 'a'.repeat(64)
  const raw = 'alias-3'
  const primary = 7
  const foreign = 8
  const revision = snapshotJournalRevision('1')

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
    // Deliberately fold ASCII in both lookups. SQL collation alone cannot
    // prove a byte-exact match, even under an actual indexed query.
    await db.raw(
      'CREATE TABLE transactions(transactionId INTEGER PRIMARY KEY, userId INTEGER NOT NULL, txid TEXT COLLATE NOCASE, reference TEXT COLLATE NOCASE NOT NULL, rawTx BLOB)'
    )
    await db.raw('CREATE INDEX ?? ON transactions(userId,txid)', [brc38ImportTargetIndexName('transactions', db)])
    await db.raw('CREATE INDEX ?? ON transactions(userId,reference)', [
      brc38ImportTargetIndexName('transactionReference', db)
    ])
    await db('transactions').insert([
      { userId: primary, transactionId: 1, txid, reference: 'alias-1' },
      { userId: primary, transactionId: 2, txid, reference: 'alias-2' },
      { userId: primary, transactionId: 3, txid, reference: raw },
      { userId: foreign, transactionId: 4, txid, reference: 'foreign' },
      { userId: primary, transactionId: 5, txid: 'b'.repeat(64), reference: 'other' },
      { userId: primary, transactionId: 6, txid: null, reference: 'draft' }
    ])
  })
  afterEach(async () => {
    await db.destroy()
  })

  async function resolve(
    localId: number,
    reference: string,
    id: string,
    mapped?: number,
    bootstrap = false
  ): Promise<boolean> {
    const map = createSyncMap()
    if (mapped !== undefined) map.transaction.idMap[101] = mapped
    const common = { generation: revision, naturalIdentity: 'c'.repeat(64) }
    return await db.transaction(
      async trx =>
        await verifySnapshotJournalDestinationIdentity(
          trx,
          primary,
          {
            ...common,
            tableId: 0,
            incomingId: 101,
            required: !bootstrap,
            naturalKey: { tableId: 0, txid: id, reference }
          },
          { ...common, localId },
          map,
          bootstrap
        )
    )
  }

  test('looks beyond the first two matches and confirms the mapped row with two bounded probes', async () => {
    const reads: Array<{ sql: string; bindings: readonly Knex.RawBinding[] }> = []
    db.on('query', query => {
      if (query.sql.startsWith('select') && query.sql.includes('INDEXED BY')) reads.push(query)
    })
    expect(await resolve(3, raw, txid, 3)).toBe(true)
    expect(reads).toHaveLength(2)
    for (const read of reads) {
      expect(read.sql).not.toMatch(/select \*|rawTx|offset/i)
      expect(read.bindings.at(-1)).toBe(2)
      const plan: Array<{ detail: string }> = await db.raw('EXPLAIN QUERY PLAN ' + read.sql, [...read.bindings])
      expect(
        plan.some(row => /SEARCH transactions USING (?:COVERING )?INDEX brc38_import_target_/.test(row.detail))
      ).toBe(true)
    }
    expect(await resolve(3, raw, txid)).toBe(true)
    expect(await resolve(3, raw, txid, 3, true)).toBe(true)
    await expect(resolve(3, raw, txid, 2)).rejects.toThrow('no longer identifies')
  })

  test('rejects a different user, row, spelling or transaction and refuses bootstrap repair on ambiguity', async () => {
    const before = await db('transactions').orderBy('transactionId')
    for (const [localId, reference, id] of [
      [1, raw, txid],
      [4, 'foreign', txid],
      [5, 'other', txid],
      [6, 'draft', txid],
      [3, '', txid],
      [3, raw.toUpperCase(), txid],
      [3, raw, txid.toUpperCase()],
      [99, 'absent', txid]
    ] as const) {
      await expect(resolve(localId, reference, id)).rejects.toThrow('no longer identifies')
      await expect(resolve(localId, reference, id, undefined, true)).rejects.toThrow('no longer identifies')
    }
    expect(await db('transactions').orderBy('transactionId')).toEqual(before)
    await db('transactions').insert({ userId: primary, transactionId: 7, txid, reference: raw })
    await expect(resolve(3, raw, txid)).rejects.toThrow('no longer identifies')
  })

  test('revalidates the stored spelling against the same active owner and association', async () => {
    await db.raw('DROP TABLE transactions')
    await db.raw(
      'CREATE TABLE transactions(transactionId INTEGER PRIMARY KEY, userId INTEGER NOT NULL, txid TEXT, reference TEXT NOT NULL)'
    )
    await db.raw('CREATE INDEX ?? ON transactions(userId,txid)', [brc38ImportTargetIndexName('transactions', db)])
    await db.raw('CREATE INDEX ?? ON transactions(userId,reference)', [
      brc38ImportTargetIndexName('transactionReference', db)
    ])
    await db('transactions').insert([
      { userId: primary, transactionId: 5, txid: txid.toUpperCase(), reference: 'original' },
      { userId: foreign, transactionId: 6, txid: 'aA'.repeat(32), reference: 'independent' },
      { userId: primary, transactionId: 7, txid: 'b'.repeat(64), reference: 'different' }
    ])
    expect(await resolve(5, 'independent', txid, 5)).toBe(true)
    await expect(resolve(5, 'different', txid)).rejects.toThrow('no longer identifies')
    await expect(resolve(6, 'independent', txid)).rejects.toThrow('no longer identifies')
    await db('transactions').insert({
      userId: primary,
      transactionId: 8,
      txid: 'aA'.repeat(32),
      reference: 'ambiguous'
    })
    await expect(resolve(5, 'independent', txid)).rejects.toThrow('no longer identifies')
  })

  test('a single folded match still needs the right reference and physical owner', async () => {
    const incoming = 'Bb'.repeat(32)
    expect(await resolve(5, 'independent', incoming, 5)).toBe(true)
    await expect(resolve(5, 'draft', incoming, 5)).rejects.toThrow('no longer identifies')
    await expect(resolve(5, 'independent', incoming, 6)).rejects.toThrow('no longer identifies')
  })

  test('preserves single-txid aliases, pre-broadcast fallback and genuinely absent bootstrap', async () => {
    expect(await resolve(5, 'independent', 'b'.repeat(64))).toBe(true)
    expect(await resolve(6, 'draft', 'd'.repeat(64))).toBe(true)
    expect(await resolve(99, 'absent', 'e'.repeat(64), undefined, true)).toBe(false)
  })
})
