import { outputSpelling } from '../../schema/entities/outputSpelling'
import { transactionSpelling } from '../../schema/entities/transactionSpelling'
import { linkedProofTxid } from '../../schema/entities/retainsTransactionProof'
import type { Knex } from 'knex'
import { createSyncMap } from '../../schema/entities/EntityBase'
import { EntityOutput } from '../../schema/entities/EntityOutput'
import { EntityTransaction } from '../../schema/entities/EntityTransaction'
import type { TableOutput, TableTransaction } from '../../schema/tables'
import { installBrc38ImportTargetIndexes } from '../../portable/Brc38ImportTargetIndexes'
import { previewDestinationFixture } from '../../portable/Brc38ImportPreviewFixture'
import {
  readJournalLinkedProofTxid,
  readJournalTransactionSpellings,
  readJournalOutputSpellings,
  type JournalFind,
  readSnapshotJournalNativeEntityRows,
  verifySnapshotJournalEntityIndexes
} from './SnapshotJournalNativeRows'

describe('bounded journal reads for the ordinary transaction and output merger', () => {
  const userId = 7,
    txid = 'a'.repeat(64),
    stamp = new Date(0)
  let target: Awaited<ReturnType<typeof previewDestinationFixture>>
  const incoming: TableTransaction = {
    userId: 12,
    transactionId: 100,
    reference: 'ref-60',
    status: 'unproven',
    txid,
    isOutgoing: false,
    satoshis: 7,
    created_at: stamp,
    updated_at: new Date(1000),
    description: 'new metadata'
  }
  const output: TableOutput = {
    userId: 12,
    transactionId: 100,
    outputId: 120,
    txid,
    spendable: true,
    change: false,
    vout: 0,
    satoshis: 7,
    created_at: stamp,
    updated_at: stamp,
    type: 'P2PKH',
    purpose: 'payment',
    providedBy: 'you',
    outputDescription: 'received'
  }
  beforeEach(async () => {
    target = await previewDestinationFixture(installBrc38ImportTargetIndexes)
    await target.storage.insertUser({
      userId,
      identityKey: 'journal-test',
      activeStorage: '',
      created_at: stamp,
      updated_at: stamp
    })
    await target.storage.insertProvenTx({
      provenTxId: 1,
      txid: txid.slice(0, 32).toUpperCase() + txid.slice(32),
      height: 1,
      index: 0,
      rawTx: [1],
      merklePath: [1],
      blockHash: 'b'.repeat(64),
      merkleRoot: txid,
      created_at: stamp,
      updated_at: stamp
    })
    for (let id = 1; id <= 60; id++)
      await target.storage.insertTransaction({
        ...incoming,
        updated_at: stamp,
        userId,
        transactionId: id,
        reference: 'ref-' + id,
        provenTxId: 1,
        status: 'completed',
        description: 'retained'
      })
  })
  afterEach(async () => await target.close())
  function reader(trx: Knex.Transaction, reference: string, mapped?: number) {
    const budget = { remaining: 1 << 21 }
    return new Proxy(target.storage, {
      get: (storage, name) => {
        if (name === outputSpelling)
          return async (owner: number, id: string, vout: number, token: unknown) =>
            await readJournalOutputSpellings(trx, owner, id, vout, token, budget)
        if (name === transactionSpelling)
          return async (owner: number, id: string, token: unknown) =>
            await readJournalTransactionSpellings(trx, owner, id, token, budget)
        if (name === linkedProofTxid)
          return async (id: number, token: unknown) => await readJournalLinkedProofTxid(trx, id, token, budget)
        if (name === 'findTransactions' || name === 'findOutputs')
          return async (args: JournalFind) =>
            await readSnapshotJournalNativeEntityRows(
              trx,
              storage,
              name,
              args,
              budget,
              name === 'findTransactions' && !args.noRawTx && !args.partial.noSendExpiryReclaimTxid
                ? { reference, mapped }
                : undefined
            )
        if (name === 'updateTransaction') return storage.updateTransaction.bind(storage)
        throw new Error('Unexpected journal operation')
      }
    })
  }
  test('resolves a changed spelling and reference only under the same writer and bounded allocation', async () => {
    const stored = 'bC'.repeat(32)
    await target.storage.insertTransaction({
      ...incoming,
      userId,
      transactionId: 61,
      reference: 'owned',
      txid: stored,
      rawTx: [1]
    })
    const candidate = { ...incoming, txid: stored.toLowerCase(), reference: 'copy' }
    await target.k.transaction(async trx => {
      await verifySnapshotJournalEntityIndexes(trx)
      const adapter = reader(trx, candidate.reference)
      const found = await EntityTransaction.mergeFind(adapter, userId, candidate, createSyncMap(), trx)
      expect(found.eo.id).toBe(61)
      await expect(
        readJournalTransactionSpellings(trx, userId, stored, undefined, { remaining: 4096 })
      ).rejects.toThrow()
      await expect(readJournalTransactionSpellings(trx, userId, stored, trx, { remaining: 128 })).rejects.toThrow(
        'capacity'
      )
    })
  })

  test('same user and reference select only the original action and its linked proof', async () => {
    await target.k.transaction(async trx => {
      await verifySnapshotJournalEntityIndexes(trx)
      const map = createSyncMap()
      map.transaction.idMap[100] = 60
      const adapter = reader(trx, incoming.reference, 60)
      const { eo, found } = await EntityTransaction.mergeFind(adapter, userId, incoming, map, trx)
      expect(found).toBe(true)
      expect(eo.id).toBe(60)
      await expect(eo.mergeExisting(adapter, undefined, incoming, map, trx)).resolves.toBe(true)
      await expect(
        EntityTransaction.mergeFind(reader(trx, 'missing'), userId, { ...incoming, reference: 'missing' }, map, trx)
      ).rejects.toThrow()
      await expect(
        EntityTransaction.mergeFind(reader(trx, incoming.reference, 1), userId, incoming, map, trx)
      ).rejects.toThrow()
      expect(await readJournalLinkedProofTxid(trx, 2, trx, { remaining: 4096 })).toBeUndefined()
      await expect(readJournalLinkedProofTxid(trx, 1, undefined, { remaining: 4096 })).rejects.toThrow()
      await expect(readJournalLinkedProofTxid(trx, 1, trx, { remaining: 1 })).rejects.toThrow()
    })
    const rows = await target.storage.findTransactions({ partial: { userId, txid } })
    expect(rows).toHaveLength(60)
    expect(rows.filter(row => row.description === incoming.description)).toMatchObject([
      { transactionId: 60, provenTxId: 1, status: 'completed' }
    ])
  })
  test('sees a differently spelled sibling whose child omitted its txid', async () => {
    const mixed = 'Aa'.repeat(32)
    await target.storage.updateTransaction(59, { txid: mixed })
    await target.storage.insertOutput({ ...output, userId, outputId: 1, transactionId: 59, txid: undefined })
    await target.k.transaction(async trx => {
      const map = createSyncMap()
      map.transaction.idMap[100] = 60
      const adapter = reader(trx, incoming.reference)
      await expect(EntityOutput.mergeFind(adapter, userId, output, map, trx)).rejects.toThrow()
      await expect(EntityOutput.mergeFind(adapter, userId, { ...output, txid: undefined }, map, trx)).rejects.toThrow()
      expect((await EntityOutput.mergeFind(adapter, userId, { ...output, vout: 1 }, map, trx)).found).toBe(false)
    })
  })
  test.each([false, true])(
    'a differently spelled reclaimed outpoint cannot be added twice, reverse=%s',
    async reverse => {
      const upper = txid.toUpperCase()
      await target.storage.updateTransaction(59, {
        txid: 'b'.repeat(64),
        noSendExpiryReclaimTxid: upper,
        noSendExpiryState: 'reclaimed'
      })
      const firstParent = reverse ? 60 : 59
      const secondParent = reverse ? 59 : 60
      const firstKey = reverse ? txid : upper
      const secondKey = reverse ? upper : txid
      await target.storage.insertOutput({ ...output, userId, outputId: 1, transactionId: firstParent, txid: firstKey })
      await target.k.transaction(async trx => {
        const map = createSyncMap()
        map.transaction.idMap[100] = secondParent
        const adapter = reader(trx, incoming.reference)
        await expect(
          EntityOutput.mergeFind(adapter, userId, { ...output, txid: secondKey }, map, trx)
        ).rejects.toThrow()
        expect(
          (await EntityOutput.mergeFind(adapter, userId, { ...output, txid: secondKey, vout: 1 }, map, trx)).found
        ).toBe(false)
        await expect(
          readJournalOutputSpellings(trx, userId, secondKey, 0, undefined, { remaining: 4096 })
        ).rejects.toThrow()
        await expect(readJournalOutputSpellings(trx, userId, secondKey, 0, trx, { remaining: 1 })).rejects.toThrow(
          'capacity'
        )
      })
      expect(await target.k('outputs')).toHaveLength(1)
    }
  )
  test('sees implicit sibling outpoints on later pages with no raw payload lookup', async () => {
    await target.storage.insertOutput({ ...output, userId, outputId: 1, transactionId: 59, txid: undefined })
    await target.k.transaction(async trx => {
      const map = createSyncMap()
      map.transaction.idMap[100] = 60
      const adapter = reader(trx, incoming.reference)
      await expect(EntityOutput.mergeFind(adapter, userId, output, map, trx)).rejects.toThrow()
      await expect(EntityOutput.mergeFind(adapter, userId, { ...output, txid: undefined }, map, trx)).rejects.toThrow()
      expect((await EntityOutput.mergeFind(adapter, userId, { ...output, vout: 1 }, map, trx)).found).toBe(false)
      const page = await adapter.findTransactions({
        partial: { userId, txid },
        trx,
        noRawTx: true,
        paged: { limit: 32, offset: 32 }
      })
      expect(page).toHaveLength(28)
      expect(page.map(row => row.transactionId)).toEqual(Array.from({ length: 28 }, (_, i) => i + 33))
      expect(Object.keys(page[0]).sort()).toEqual(['noSendExpiryReclaimTxid', 'transactionId', 'txid', 'userId'])
      await expect(
        adapter.findTransactions({ partial: { userId, txid }, trx, noRawTx: true, paged: { limit: 33, offset: 0 } })
      ).rejects.toThrow()
      await expect(
        readSnapshotJournalNativeEntityRows(
          trx,
          target.storage,
          'findTransactions',
          { partial: { userId, transactionId: 60 }, trx, noRawTx: true },
          { remaining: 64 }
        )
      ).rejects.toThrow('capacity')
    })
    expect(await target.k('outputs')).toHaveLength(1)
  })
})
