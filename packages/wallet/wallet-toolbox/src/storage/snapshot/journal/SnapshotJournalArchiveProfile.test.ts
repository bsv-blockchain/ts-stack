import { knex, type Knex } from 'knex'
import { archiveProfileMetadata, archiveProfileQuery } from './SnapshotJournalArchiveProfile'
import type { SnapshotJournalInterval } from './SnapshotJournalPage'
import { snapshotJournalRevision as revision } from './SnapshotJournalRevision'
import { SnapshotResourceLimitError } from '../SnapshotResourceLimitError'

const cold: SnapshotJournalInterval = {
  stream: 'physical',
  tableId: 8,
  userId: 42,
  floor: revision('1'),
  low: revision('0'),
  high: revision('9223372036854775807'),
  limit: 8,
  bootstrap: true
}
const base = 9007199254740992n
let db: Knex

beforeEach(async () => {
  db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
  await db.raw(
    'CREATE TABLE snapshot_global_keys_v2(tableId INTEGER,userId INTEGER,rowId INTEGER,refs INTEGER,present INTEGER,PRIMARY KEY(tableId,userId,rowId))'
  )
  await db.raw(
    'CREATE TABLE snapshot_journal_physical(tableId INTEGER,id1 INTEGER,id2 INTEGER,exactText TEXT COLLATE BINARY,revision INTEGER,generation INTEGER,present INTEGER,PRIMARY KEY(tableId,id1,id2,exactText))'
  )
  await db.raw(
    'CREATE INDEX snapshot_journal_physical_page ON snapshot_journal_physical(tableId,revision,id1,id2,exactText)'
  )
  await db.raw(
    'WITH RECURSIVE keys(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM keys WHERE n<257) INSERT INTO snapshot_global_keys_v2 SELECT 1,42,n,2,1 FROM keys'
  )
  await db.raw(
    "INSERT INTO snapshot_journal_physical SELECT 8,rowId,0,'',9007199254740992+(257-rowId)/2,1,1 FROM snapshot_global_keys_v2"
  )
})
afterEach(async () => await db.destroy())

test('initial and late membership seeks use both primary keys without a sort', async () => {
  await db.transaction(async trx => {
    for (const after of [undefined, 256]) {
      const sql = archiveProfileQuery(trx, 42, 8, after).toSQL()
      const plan: Array<{ detail: string }> = await trx.raw('EXPLAIN QUERY PLAN ' + sql.sql, sql.bindings)
      const steps = plan.map(row => row.detail).join('\n')
      expect(steps).toContain('SEARCH g USING INDEX sqlite_autoindex_snapshot_global_keys_v2_1 (tableId=? AND userId=?')
      expect(steps).toContain(
        'SEARCH j USING INDEX sqlite_autoindex_snapshot_journal_physical_1 (tableId=? AND id1=? AND id2=? AND exactText=?)'
      )
      expect(steps).toContain(
        'SEARCH s USING COVERING INDEX sqlite_autoindex_snapshot_journal_physical_1 (tableId=? AND id1=?)'
      )
      if (after) expect(steps).toContain('rowId>?')
      expect(steps).not.toMatch(/TEMP B-TREE|SCAN /)
    }
  })
})

test('drains tied 64-bit revisions across batch boundaries in journal order, without sharing returned data', async () => {
  const check = jest.fn(async () => {})
  const read = archiveProfileMetadata(check)
  await db.transaction(async trx => {
    const ids: number[] = []
    const interval = { ...cold }
    for (;;) {
      const page = await read(trx, interval)
      ids.push(...page.rows.map(row => row.id1))
      if (page.complete) break
      interval.after = page.after
    }
    const expected = Array.from({ length: 257 }, (_, i) => i + 1)
    expected.sort((a, b) => Math.floor((257 - a) / 2) - Math.floor((257 - b) / 2) || a - b)
    expect(ids).toEqual(expected)
    const first = await read(trx, cold)
    first.rows[0].id1 = 999
    expect((await read(trx, cold)).rows[0].id1).toBe(256)
    expect(check).toHaveBeenCalledTimes(1)
    expect((await read(trx, { ...cold, userId: 43 })).rows).toEqual([])
  })
  await db('snapshot_global_keys_v2').delete()
  await db.transaction(async trx => expect((await read(trx, cold)).rows).toEqual([]))
})

test('wide retained windows include relevant withdrawals, bootstrap omits them, and absent proofs are valid', async () => {
  await db('snapshot_global_keys_v2').insert({ tableId: 1, userId: 42, rowId: 999, refs: 1, present: 0 })
  await db('snapshot_global_keys_v2').where({ rowId: 1 }).update({ present: 0 })
  await db('snapshot_journal_physical').where({ id1: 1 }).update({ present: 0 })
  await db.raw('UPDATE snapshot_journal_physical SET revision=9007199254740991 WHERE id1=257')
  await db('snapshot_global_keys_v2').where('rowId', '>', 2).where('rowId', '<', 257).delete()
  await db.transaction(async trx => {
    const read = archiveProfileMetadata(async () => {})
    expect((await read(trx, cold)).rows.map(row => row.id1)).toEqual([257, 2])
    const page = await read(trx, { ...cold, bootstrap: undefined, low: revision(String(base - 1n)) })
    expect(page.rows.map(row => [row.id1, row.present])).toEqual([
      [2, true],
      [1, false]
    ])
  })
})

test.each([
  'UPDATE snapshot_global_keys_v2 SET refs=-1 WHERE rowId=256',
  'UPDATE snapshot_global_keys_v2 SET present=0 WHERE rowId=256',
  'UPDATE snapshot_journal_physical SET generation=revision+1 WHERE id1=256',
  'UPDATE snapshot_journal_physical SET revision=0 WHERE id1=256',
  'DELETE FROM snapshot_journal_physical WHERE id1=256',
  "INSERT INTO snapshot_journal_physical VALUES (8,256,1,'',7,1,1)",
  "INSERT INTO snapshot_journal_physical VALUES (8,256,0,'x',7,1,1)"
])('rejects inconsistent membership or physical metadata at the seek boundary: %s', async sql => {
  await db.raw(sql)
  await expect(db.transaction(trx => archiveProfileMetadata(async () => {})(trx, cold))).rejects.toThrow()
})

test('expiry between batches stops before any partial page is returned', async () => {
  const expired = new SnapshotResourceLimitError('expired')
  const read = archiveProfileMetadata(async () => {
    throw expired
  })
  await expect(db.transaction(trx => read(trx, cold))).rejects.toBe(expired)
})
