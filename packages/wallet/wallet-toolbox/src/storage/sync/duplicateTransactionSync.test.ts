import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { deleteDB } from 'idb'
import { knex } from 'knex'
import { StorageIdb } from '../StorageIdb'
import { StorageKnex } from '../StorageKnex'
import { StorageProvider } from '../StorageProvider'
import { createSyncMap } from '../schema/entities/EntityBase'
import { EntityOutput } from '../schema/entities/EntityOutput'
import { EntityTransaction } from '../schema/entities/EntityTransaction'
import type { TableOutput } from '../schema/tables/TableOutput'
import type { TableTransaction } from '../schema/tables/TableTransaction'

const identityKey = '02' + '11'.repeat(32)
const txid = 'ab'.repeat(32)
const created_at = new Date('2026-01-01')

function fixture(kind: string) {
  if (kind === 'IndexedDB')
    return new StorageIdb({ ...StorageProvider.createStorageBaseOptions('test'), dbName: randomUUID() })
  return new StorageKnex({
    ...StorageKnex.defaultOptions(),
    chain: 'test',
    knex: knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
  })
}

function transaction(userId: number, reference: string): TableTransaction {
  return {
    transactionId: 0,
    userId,
    reference,
    txid,
    created_at,
    updated_at: created_at,
    status: 'completed',
    satoshis: 1,
    isOutgoing: false,
    description: 'Original'
  }
}

describe.each(['SQLite', 'IndexedDB'])('%s legacy transaction sync', kind => {
  const storage = fixture(kind)
  let userId: number
  beforeAll(async () => {
    await storage.migrate('Transaction sync', '11'.repeat(32))
    await storage.makeAvailable()
    userId = (await storage.findOrInsertUser(identityKey)).user.userId
  })
  afterAll(async () => {
    await storage.destroy()
    if (storage instanceof StorageIdb) await deleteDB(storage.dbName)
  })
  test('one txid match still wins across different references, and a pre-broadcast row matches by reference', async () => {
    const first = await storage.insertTransaction({ ...transaction(userId, 'Zmlyc3Q='), txid: 'dd'.repeat(32) })
    const incoming = { ...transaction(90, 'b3RoZXI='), txid: 'dd'.repeat(32), transactionId: 91 }
    expect((await EntityTransaction.mergeFind(storage, userId, incoming, createSyncMap())).eo.id).toBe(first)
    const unsigned = await storage.insertTransaction({ ...transaction(userId, incoming.reference), txid: undefined })
    expect(
      (await EntityTransaction.mergeFind(storage, userId, { ...incoming, txid: 'cd'.repeat(32) }, createSyncMap())).eo
        .id
    ).toBe(unsigned)
  })
  test('different spelling cannot override a mapped id, another reference owner, or several local actions', async () => {
    const key = 'c1'.repeat(32)
    const local = { ...transaction(userId, 'bG9jYWwy'), txid: key.toUpperCase() }
    const first = await storage.insertTransaction({ ...local })
    const conflict = await storage.insertTransaction({ ...transaction(userId, 'b3duZXIy'), txid: 'ca'.repeat(32) })
    const incoming = { ...transaction(90, 'bmV3Mg=='), txid: key, transactionId: 52 }
    const resolve = (reference: string, mapped?: number) => {
      const map = createSyncMap()
      if (mapped) map.transaction.idMap[incoming.transactionId] = mapped
      return EntityTransaction.mergeFind(storage, userId, { ...incoming, reference }, map)
    }
    expect((await resolve(incoming.reference, first)).eo.id).toBe(first)
    await expect(resolve(incoming.reference, conflict)).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    await expect(resolve('b3duZXIy')).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    await storage.insertTransaction({ ...local, reference: 'c2Vjb25kMg==' })
    await expect(resolve(incoming.reference)).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    await storage.insertTransaction({ ...local, txid: 'C1c1'.repeat(16), reference: 'dGhpcmQy' })
    await expect(resolve(incoming.reference)).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
  })

  test('a missing output ID cannot hide an outpoint under another transaction spelling', async () => {
    const storage = fixture(kind)
    try {
      await storage.migrate('spelling outpoint fixture', '11'.repeat(32))
      await storage.makeAvailable()
      const userId = (await storage.findOrInsertUser(identityKey)).user.userId
      const key = 'cd12'.repeat(16)
      const mixed = 'cD12'.repeat(16)
      const selected = await storage.insertTransaction({ ...transaction(userId, 'c2VsZWN0ZWQ='), txid: key })
      const sibling = await storage.insertTransaction({ ...transaction(userId, 'c3BlbGxpbmc='), txid: mixed })
      const row: TableOutput = {
        created_at,
        updated_at: created_at,
        userId,
        transactionId: sibling,
        outputId: 0,
        vout: 0,
        satoshis: 500,
        change: false,
        spendable: true,
        outputDescription: 'Original',
        type: 'custom',
        providedBy: 'you',
        purpose: 'test',
        lockingScript: [81]
      }
      await storage.insertOutput({ ...row })
      const map = createSyncMap()
      map.transaction.idMap[100] = selected
      const incoming = { ...row, outputId: 101, userId: 90, transactionId: 100, txid: key }
      const before = await storage.findOutputs({ partial: { userId } })
      await expect(EntityOutput.mergeFind(storage, userId, incoming, map)).rejects.toMatchObject({
        code: 'WERR_BAD_REQUEST'
      })
      expect(await storage.findOutputs({ partial: { userId } })).toEqual(before)
      await expect(EntityOutput.mergeFind(storage, userId, { ...incoming, vout: 1 }, map)).resolves.toMatchObject({
        found: false
      })
      await storage.insertTransaction({ ...transaction(userId, 'bW9yZTE='), txid: key.toUpperCase() })
      await expect(EntityOutput.mergeFind(storage, userId, { ...incoming, vout: 1 }, map)).rejects.toMatchObject({
        code: 'WERR_BAD_REQUEST'
      })
      await storage.insertTransaction({ ...transaction(userId, 'bW9yZTI='), txid: 'Cd12'.repeat(16) })
      await expect(EntityOutput.mergeFind(storage, userId, { ...incoming, vout: 1 }, map)).rejects.toMatchObject({
        code: 'WERR_BAD_REQUEST'
      })
    } finally {
      await storage.destroy()
      if (storage instanceof StorageIdb) await deleteDB(storage.dbName)
    }
  })

  test('the mapped parent cannot reuse a stored output for a different reclaim outpoint', async () => {
    const target = 'ef'.repeat(32)
    const reclaim = 'cd'.repeat(32)
    const parent = await storage.insertTransaction({
      ...transaction(userId, 'cmVjbGFpbQ=='),
      txid: target,
      status: 'nosend',
      noSendExpiryReclaimTxid: reclaim,
      noSendExpiryState: 'target-won'
    })
    const row: TableOutput = {
      created_at,
      updated_at: created_at,
      userId,
      transactionId: parent,
      outputId: 0,
      txid: target,
      vout: 0,
      satoshis: 1,
      change: false,
      spendable: false,
      outputDescription: 'Original',
      type: 'custom',
      providedBy: 'you',
      purpose: 'test',
      lockingScript: [81]
    }
    await storage.insertOutput({ ...row })
    const map = createSyncMap()
    map.transaction.idMap[10] = parent
    const incoming = { ...row, userId: 90, transactionId: 10, outputId: 99, txid: reclaim }
    // Retaining a proof across case variants does not authorize a different
    // payment under this parent or a change to the original output.
    await expect(
      EntityOutput.mergeFind(storage, userId, { ...incoming, txid: 'aB'.repeat(32), spendable: true }, map)
    ).rejects.toMatchObject({ code: 'WERR_BAD_REQUEST' })
    expect(await storage.findOutputs({ partial: { userId } })).toMatchObject([
      { transactionId: parent, txid: target, spendable: false }
    ])
    await expect(EntityOutput.mergeFind(storage, userId, incoming, map)).rejects.toMatchObject({
      code: 'WERR_BAD_REQUEST'
    })
    await expect(EntityOutput.mergeFind(storage, userId, { ...incoming, vout: 1 }, map)).resolves.toMatchObject({
      found: false
    })
  })
  test('a repeated txid selects only its exact reference, rolls back ambiguity and resumes at the same checkpoint', async () => {
    await storage.insertTransaction(transaction(userId, 'c3RhcnQ='))
    await storage.insertTransaction(transaction(userId, 'bWlkZGxl'))
    const reference = 'bGFzdA=='
    const selected = await storage.insertTransaction(transaction(userId, reference))
    const fromStorageIdentityKey = '22'.repeat(32)
    const checkpoint = () => storage.getSyncCheckpoint({ identityKey, userId }, fromStorageIdentityKey, 'replica')
    const initial = await checkpoint()
    const args = {
      fromStorageIdentityKey,
      toStorageIdentityKey: storage.getSettings().storageIdentityKey,
      identityKey,
      syncStateId: initial.syncStateId,
      offsets: initial.offsets,
      maxItems: 100,
      maxRoughSize: 1000000
    }
    const incoming = {
      ...transaction(90, reference),
      transactionId: 91,
      description: 'Updated',
      updated_at: new Date('2026-02-01')
    }
    const write = (transactions: TableTransaction[], outputs?: TableOutput[]) =>
      storage.processSyncChunk(args, {
        fromStorageIdentityKey,
        toStorageIdentityKey: args.toStorageIdentityKey,
        userIdentityKey: identityKey,
        transactions,
        outputs
      })
    const read = async () =>
      (await storage.findTransactions({ partial: { userId, txid } })).sort((a, b) => a.transactionId - b.transactionId)
    const before = await read()
    for (const bad of ['', 'b3RoZXI=', 'bGFzda==']) {
      await expect(write([incoming, { ...incoming, transactionId: 92, reference: bad }])).rejects.toMatchObject({
        code: 'WERR_BAD_REQUEST'
      })
      expect(await checkpoint()).toEqual(initial)
      expect(await read()).toEqual(before)
    }
    const map = createSyncMap()
    map.transaction.idMap[incoming.transactionId] = before[0].transactionId
    await expect(EntityTransaction.mergeFind(storage, userId, incoming, map)).rejects.toMatchObject({
      code: 'WERR_BAD_REQUEST'
    })
    const output: TableOutput = {
      created_at,
      updated_at: created_at,
      transactionId: incoming.transactionId,
      userId: incoming.userId,
      outputId: 8,
      txid,
      vout: 0,
      satoshis: 1,
      change: false,
      spendable: true,
      outputDescription: 'Original output',
      type: 'custom',
      providedBy: 'you',
      purpose: 'test',
      lockingScript: [81]
    }
    await storage.insertOutput({ ...output, userId, transactionId: before[0].transactionId, outputId: 0 })
    await storage.insertOutput({
      ...output,
      userId,
      transactionId: before[1].transactionId,
      outputId: 0,
      txid: undefined,
      vout: 2
    })
    const readOutputs = () => storage.findOutputs({ partial: { userId } })
    const saved = await readOutputs()
    for (const vout of [0, 2]) {
      for (const id of [txid, txid.toUpperCase(), undefined]) {
        await expect(write([incoming], [{ ...output, txid: id, vout }])).rejects.toMatchObject({
          code: 'WERR_BAD_REQUEST'
        })
        expect(await readOutputs()).toEqual(saved)
        expect(await read()).toEqual(before)
        expect(await checkpoint()).toEqual(initial)
      }
    }
    await expect(write([incoming], [{ ...output, vout: 1 }])).resolves.toMatchObject({ inserts: 1, updates: 1 })
    expect(await readOutputs()).toContainEqual(expect.objectContaining({ transactionId: selected, vout: 1 }))
    expect(await read()).toEqual(
      before.map(row =>
        row.transactionId === selected
          ? { ...row, description: incoming.description, updated_at: incoming.updated_at }
          : row
      )
    )
    expect(await checkpoint()).not.toEqual(initial)
  })
})
