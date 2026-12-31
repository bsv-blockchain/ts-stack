import { outputSpellingsKnex } from '../schema/outputSpellingsKnex'
import { brc38ImportTargetIndexName } from '../portable/Brc38ImportTargetIndexes'
import { knex, type Knex } from 'knex'
import { createSyncMap } from '../schema/entities/EntityBase'
import { installBrc38ImportTargetIndexes } from '../portable/Brc38ImportTargetIndexes'
import { previewDestinationFixture } from '../portable/Brc38ImportPreviewFixture'
import { selectNativeSyncActionTarget, type NativeSnapshotSyncAction } from './NativeSnapshotSyncActionsCurrentNode'

describe('native transaction identity selection within the pinned SQLite view', () => {
  let target: Awaited<ReturnType<typeof previewDestinationFixture>>
  let reader: Knex
  const userId = 7
  const stamp = new Date(0)
  const same = 'a'.repeat(64)
  const other = 'b'.repeat(64)
  const transaction = {
    userId,
    transactionId: 901,
    created_at: stamp,
    updated_at: stamp,
    txid: same,
    description: 'one action',
    reference: 'chosen',
    status: 'completed' as const,
    isOutgoing: false,
    satoshis: 10
  }
  const incoming = (reference: string, txid = same): NativeSnapshotSyncAction => ({
    table: 'transactions',
    row: { ...transaction, userId: 29, reference, txid }
  })
  const output = (vout: number, txid?: string): NativeSnapshotSyncAction => ({
    table: 'outputs',
    row: {
      transactionId: 901,
      vout,
      txid,
      outputId: 101,
      userId: 29,
      satoshis: 10,
      spendable: true,
      change: false,
      type: 'P2PKH',
      purpose: 'payment',
      outputDescription: 'incoming',
      providedBy: 'storage',
      created_at: stamp,
      updated_at: stamp
    }
  })
  const select = async (action: NativeSnapshotSyncAction, map = createSyncMap()) =>
    await reader.transaction(async trx => await selectNativeSyncActionTarget(trx, userId, action, map))

  beforeEach(async () => {
    target = await previewDestinationFixture(installBrc38ImportTargetIndexes)
    for (const id of [userId, 8]) {
      await target.storage.insertUser({
        userId: id,
        identityKey: 'user-' + id,
        activeStorage: '',
        created_at: stamp,
        updated_at: stamp
      })
    }
    await target.storage.insertTransaction({ ...transaction, transactionId: 21, reference: 'first' })
    await target.storage.insertTransaction({ ...transaction, transactionId: 22, reference: 'second' })
    await target.storage.insertTransaction({ ...transaction, transactionId: 23 })
    await target.storage.insertTransaction({ ...transaction, transactionId: 24, txid: other, reference: 'other' })
    await target.storage.insertTransaction({ ...transaction, transactionId: 25, userId: 8, reference: 'foreign' })
    reader = knex({ ...target.k.client.config, pool: { min: 0, max: 1 } })
    await reader.raw('PRAGMA query_only = ON')
  })

  afterEach(async () => {
    await reader?.destroy()
    await target?.close()
  })

  test('requires an exact same-owner reference beyond the first two matches and existing map agreement', async () => {
    const map = createSyncMap()
    expect(await select(incoming('chosen'))).toEqual({
      table: 'transactions',
      index: 'transactionReference',
      key: { userId, reference: 'chosen' },
      found: true,
      localId: 23
    })
    map.transaction.idMap[901] = 23
    expect((await select(incoming('chosen'), map))?.localId).toBe(23)
    for (const reference of ['', 'foreign', 'other', 'missing', 'Chosen']) {
      await expect(select(incoming(reference), map)).rejects.toThrow('natural identity')
    }
    map.transaction.idMap[901] = 22
    await expect(select(incoming('chosen'), map)).rejects.toThrow('natural identity')
    expect((await select(incoming('new-local-name', other)))?.localId).toBe(24)
    expect((await select(incoming('first', '')))?.localId).toBe(21)
    expect(await target.k('transactions')).toHaveLength(5)
  })

  test('resolves a differently spelled transaction and reference through the admitted index', async () => {
    const mixed = 'bB'.repeat(32)
    const reads: Array<{ sql: string; bindings: readonly Knex.RawBinding[] }> = []
    reader.on('query', query => {
      if (query.sql.includes('lower(txid)')) reads.push(query)
    })
    const before = await target.k('transactions').orderBy('transactionId')
    expect(await select(incoming('independent', mixed))).toMatchObject({
      found: true,
      localId: 24,
      key: { userId, txid: other }
    })
    expect(reads).toHaveLength(1)
    const [probe] = reads
    const plans: Array<{ detail: string }> = await reader.raw('EXPLAIN QUERY PLAN ' + probe.sql, [...probe.bindings])
    expect(
      plans.some(row => /SEARCH transactions USING COVERING INDEX brc38_import_target_transactions/.test(row.detail))
    ).toBe(true)
    expect(plans.some(row => /SCAN transactions/.test(row.detail))).toBe(false)
    const map = createSyncMap()
    map.transaction.idMap[901] = 21
    await expect(select(incoming('independent', mixed), map)).rejects.toThrow('natural identity')
    await expect(select(incoming('first', mixed))).rejects.toThrow('natural identity')
    await expect(select(incoming('unknown', same.toUpperCase()))).rejects.toThrow('natural identity')
    expect(await target.k('transactions').orderBy('transactionId')).toEqual(before)
    await target.storage.insertTransaction({
      ...transaction,
      transactionId: 26,
      reference: 'also',
      txid: other.toUpperCase()
    })
    await expect(select(incoming('independent', mixed))).rejects.toThrow('natural identity')
  })

  test('preserves a known or implicit outpoint with a different parent and allows a distinct vout', async () => {
    const map = createSyncMap()
    map.transaction.idMap[901] = 23
    for (const [vout, txid] of [
      [0, same],
      [1, undefined]
    ] as const) {
      await target.storage.insertOutput({
        userId,
        transactionId: 21,
        outputId: 30 + vout,
        created_at: stamp,
        updated_at: stamp,
        type: 'P2PKH',
        purpose: 'payment',
        outputDescription: 'other',
        spendable: true,
        change: false,
        vout,
        txid,
        satoshis: 10,
        providedBy: 'storage'
      })
      await expect(select(output(vout, same), map)).rejects.toThrow('natural identity')
      await expect(select(output(vout, same.toUpperCase()), map)).rejects.toThrow('natural identity')
      await expect(select(output(vout), map)).rejects.toThrow('natural identity')
    }
    expect((await select(output(2, same), map))?.found).toBe(false)
    expect((await select(output(2, same.toUpperCase()), map))?.found).toBe(false)
    await expect(select(output(2, other), map)).rejects.toThrow('natural identity')
    map.output.idMap[101] = 30
    await expect(select(output(2, same), map)).rejects.toThrow('natural identity')
    expect(await target.k('outputs')).toHaveLength(2)
  })

  test('a third sibling spelling with an omitted child txid still owns the outpoint', async () => {
    const mixed = 'aA'.repeat(32)
    await target.storage.insertTransaction({
      ...transaction,
      transactionId: 77,
      txid: mixed,
      reference: 'mixed sibling'
    })
    await target.storage.insertOutput({
      ...output(4).row,
      userId,
      transactionId: 77,
      outputId: 70,
      satoshis: 10,
      providedBy: 'storage'
    })
    const map = createSyncMap()
    map.transaction.idMap[901] = 23
    await expect(select(output(4, same), map)).rejects.toThrow('natural identity')
    await expect(select(output(4), map)).rejects.toThrow('natural identity')
    expect(await target.k('outputs')).toHaveLength(1)
    expect((await select(output(5, same), map))?.found).toBe(false)
  })

  test('alternate output keys use the covering index and respect owner and vout', async () => {
    const original = output(14, same.toUpperCase()).row
    await target.storage.insertOutput({ ...original, userId: 8, transactionId: 25, outputId: 80 })
    await target.storage.insertOutput({ ...original, userId, transactionId: 24, outputId: 81, vout: 15 })
    const queries: Array<{ sql: string; bindings: readonly Knex.RawBinding[] }> = []
    reader.on('query', query => {
      if (query.sql.startsWith('select') && query.sql.includes('lower(txid)') && query.sql.includes('from `outputs`'))
        queries.push(query)
    })
    const read = async (txid = same, vout = 14) =>
      await reader.transaction(
        async trx =>
          await outputSpellingsKnex(trx, userId, txid, vout, brc38ImportTargetIndexName('reclaimOutput', trx))
      )
    expect(await read()).toEqual([])
    await target.storage.insertOutput({ ...original, userId, transactionId: 23, outputId: 82 })
    expect(await read()).toEqual([same.toUpperCase()])
    expect(await read('opaque')).toEqual([])
    expect(await read('0'.repeat(64))).toEqual([])
    for (const probe of queries) {
      expect(probe.sql).toMatch(/^select distinct txid COLLATE BINARY AS txid/)
      const plans: Array<{ detail: string }> = await reader.raw('EXPLAIN QUERY PLAN ' + probe.sql, [...probe.bindings])
      expect(
        plans.some(row => /SEARCH outputs USING COVERING INDEX brc38_import_target_reclaimOutput/.test(row.detail))
      ).toBe(true)
      expect(plans.some(row => /SCAN outputs/.test(row.detail))).toBe(false)
    }
  })

  test.each([false, true])(
    'a reclaim output cannot create another spelling of an owned outpoint, reverse=%s',
    async reverse => {
      const reclaim = same.toUpperCase()
      await target.storage.updateTransaction(24, { noSendExpiryReclaimTxid: reclaim, noSendExpiryState: 'reclaimed' })
      const firstParent = reverse ? 23 : 24
      const secondParent = reverse ? 24 : 23
      const firstKey = reverse ? same : reclaim
      const secondKey = reverse ? reclaim : same
      const first = output(8, firstKey).row
      await target.storage.insertOutput({ ...first, userId, transactionId: firstParent, outputId: 70 })
      const map = createSyncMap()
      map.transaction.idMap[901] = secondParent
      await expect(select(output(8, secondKey), map)).rejects.toThrow('natural identity')
      expect((await select(output(9, secondKey), map))?.found).toBe(false)
      const own = createSyncMap()
      own.transaction.idMap[901] = firstParent
      expect((await select(output(8, firstKey), own))?.localId).toBe(70)
      expect(await target.k('outputs')).toHaveLength(1)
    }
  )

  test('never treats an incomplete search of legacy parents as proof of a new credit', async () => {
    const map = createSyncMap()
    map.transaction.idMap[901] = 23
    const sibling = (n: number) => ({
      ...transaction,
      created_at: stamp.toISOString(),
      updated_at: stamp.toISOString(),
      transactionId: 2000 + n,
      reference: 'alias-' + n
    })
    await target.k('transactions').insert(Array.from({ length: 254 }, (_, i) => sibling(i)))
    expect((await select(output(3, same), map))?.found).toBe(false)
    await target.k('transactions').insert(sibling(254))
    await expect(select(output(3, same), map)).rejects.toThrow('natural identity')
    expect(await target.k('outputs')).toHaveLength(0)
  })
})
