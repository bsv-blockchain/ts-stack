import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { deleteDB } from 'idb'
import { knex } from 'knex'
import { Beef, MerklePath, Script, Transaction } from '@bsv/sdk'
import { validateListActionsArgs, validateListOutputsArgs } from '@bsv/sdk/wallet/validationHelpers'
import { toBinaryBaseBlockHeader } from '../../services/Services'
import { asString } from '../../utility/utilityHelpers.noBuffer'
import { doubleSha256BE } from '../../utility/utilityHelpers'
import { StorageIdb } from '../StorageIdb'
import { StorageKnex } from '../StorageKnex'
import { StorageProvider } from '../StorageProvider'
import { WalletStorageManager } from '../WalletStorageManager'
import type { TableTransaction } from '../schema/tables/TableTransaction'
import type { TableOutput } from '../schema/tables/TableOutput'
import { includeOutputTransaction, sameOutputTxid } from '../schema/entities/retainsTransactionProof'

const before = new Date('2026-01-01')
const after = new Date('2026-02-01')
const identityKey = '02' + '11'.repeat(32)

test('only a complete hexadecimal identifier may differ in case', () => {
  for (const id of ['opaque', 'x'.repeat(64), 'ab'.repeat(31), 'ab'.repeat(33)]) {
    expect(sameOutputTxid(id, id)).toBe(true)
    expect(sameOutputTxid(id, id.toUpperCase())).toBe(false)
  }
})

function output(userId: number, transactionId: number, txid: string, updated_at: Date): TableOutput {
  return {
    userId,
    transactionId,
    txid,
    outputId: 0,
    vout: 0,
    satoshis: 1,
    created_at: before,
    updated_at,
    outputDescription: updated_at === after ? 'New description' : 'Old description',
    type: 'custom',
    change: false,
    spendable: true,
    providedBy: 'you',
    purpose: 'test',
    lockingScript: [81]
  }
}

function fixture(kind: string) {
  if (kind === 'IndexedDB')
    return new StorageIdb({ ...StorageProvider.createStorageBaseOptions('test'), dbName: randomUUID() })
  return new StorageKnex({
    ...StorageKnex.defaultOptions(),
    chain: 'test',
    knex: knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
  })
}

function block(lockTime: number) {
  const tx = new Transaction()
  tx.lockTime = lockTime
  tx.addOutput({ satoshis: 1, lockingScript: Script.fromHex('51') })
  const txid = tx.id('hex')
  const header = toBinaryBaseBlockHeader({
    version: 1,
    previousHash: '00'.repeat(32),
    merkleRoot: txid,
    time: 1,
    bits: 0,
    nonce: 0
  })
  return {
    provenTxId: 0,
    created_at: before,
    updated_at: before,
    txid,
    height: 1,
    index: 0,
    blockHash: asString(doubleSha256BE(header)),
    merkleRoot: txid,
    rawTx: tx.toBinary(),
    merklePath: new MerklePath(1, [[{ offset: 0, hash: txid, txid: true }]]).toBinary()
  }
}

describe.each(['SQLite', 'IndexedDB'])('%s completion during synchronization', kind => {
  test.each(
    (
      [
        { status: 'unproven', mismatch: false, mixed: false },
        { status: 'failed', mismatch: false, mixed: false },
        { status: 'unproven', mismatch: true, mixed: false },
        { status: 'failed', mismatch: false, mixed: true },
        { status: 'unproven', mismatch: false, mixed: true },
        { status: 'failed', mismatch: true, mixed: true }
      ] as const
    ).flatMap(row => (row.mixed ? [false, true] : [false]).map(independent => ({ ...row, independent })))
  )(
    '$status mismatch=$mismatch mixed=$mixed independent=$independent',
    async ({ status, mismatch, mixed, independent }) => {
      const storage = fixture(kind)
      try {
        await storage.migrate('sync proof fixture', '11'.repeat(32))
        const settings = await storage.makeAvailable()
        const { user } = await storage.findOrInsertUser(identityKey)
        const auth = { identityKey, userId: user.userId }
        const proof = block(1)
        const linked = mismatch ? block(2) : { ...proof }
        if (mixed) linked.txid = linked.txid.slice(0, 32).toUpperCase() + linked.txid.slice(32)
        const provenTxId = await storage.insertProvenTx(linked)
        const local: TableTransaction = {
          transactionId: 0,
          userId: user.userId,
          created_at: before,
          updated_at: before,
          txid: status === 'failed' ? proof.txid.toUpperCase() : proof.txid,
          rawTx: proof.rawTx,
          reference: 'bG9jYWw=',
          description: 'Original',
          satoshis: -1,
          status: 'completed',
          isOutgoing: true,
          provenTxId
        }
        const transactionId = await storage.insertTransaction({ ...local, status: 'unproven', provenTxId: undefined })
        const fromStorageIdentityKey = '22'.repeat(32)
        const checkpoint = await storage.getSyncCheckpoint(auth, fromStorageIdentityKey, 'replica')
        const existing = status === 'failed'
        const incomingTxid = mixed === existing ? proof.txid : proof.txid.toUpperCase()
        if (existing) await storage.insertOutput(output(user.userId, transactionId, local.txid!, before))
        const page = {
          fromStorageIdentityKey,
          toStorageIdentityKey: settings.storageIdentityKey,
          userIdentityKey: identityKey,
          transactions: [
            {
              ...local,
              transactionId: 8,
              userId: 9,
              updated_at: after,
              reference: mixed && !independent ? local.reference : 'Y29weQ==',
              txid: incomingTxid,
              description: 'Updated',
              status,
              provenTxId: undefined
            }
          ],
          outputs: [{ ...output(9, 8, incomingTxid, after), outputId: 10 }]
        }
        const args = {
          fromStorageIdentityKey,
          toStorageIdentityKey: settings.storageIdentityKey,
          identityKey,
          syncStateId: checkpoint.syncStateId,
          offsets: checkpoint.offsets,
          maxItems: 100,
          maxRoughSize: 1_000_000
        }
        // The monitor completes this action after page preparation and before
        // the writer takes ownership. Retain the state seen by the writer.
        const apply = await storage.prepareSyncChunk(args, page)
        await storage.updateTransaction(transactionId, { status: 'completed', provenTxId, updated_at: before })
        const read = () => storage.findTransactions({ partial: { transactionId } })
        if (mismatch) {
          await expect(apply()).rejects.toThrow('stored proof')
          expect(await read()).toMatchObject([{ description: 'Original', updated_at: before }])
          expect(await storage.getSyncCheckpoint(auth, fromStorageIdentityKey, 'replica')).toEqual(checkpoint)
          return
        }
        await apply()
        expect(await read()).toMatchObject([
          { status: 'completed', provenTxId, reference: local.reference, description: 'Updated' }
        ])
        const result = await storage.listActions(auth, validateListActionsArgs({ labels: [] }))
        expect(result.actions).toMatchObject([{ status: 'completed', txid: local.txid, satoshis: -1 }])
        const saved = await storage.findOutputs({ partial: { userId: user.userId } })
        expect(saved).toMatchObject([
          { transactionId, vout: 0, txid: existing ? local.txid : incomingTxid, outputDescription: 'New description' }
        ])
        const basket = await storage.findOrInsertOutputBasket(user.userId, 'example')
        await storage.updateOutput(saved[0].outputId, { basketId: basket.basketId })
        const listed = await storage.listOutputs(
          auth,
          validateListOutputsArgs({ basket: 'example', include: 'entire transactions' })
        )
        expect(listed.outputs).toHaveLength(1)
        expect(Beef.fromBinary(listed.BEEF!).findTxid(proof.txid)?.tx?.id('hex')).toBe(proof.txid)
        if (mixed) {
          const foreign = { ...saved[0], userId: saved[0].userId + 1 }
          await expect(includeOutputTransaction(storage, foreign, new Beef())).rejects.toMatchObject({
            code: 'WERR_INVALID_PARAMETER'
          })
          const other = await storage.insertProvenTx(block(2))
          await storage.updateTransaction(transactionId, { provenTxId: other })
          await expect(includeOutputTransaction(storage, saved[0], new Beef())).rejects.toMatchObject({
            code: 'WERR_INVALID_PARAMETER'
          })
        }
      } finally {
        await storage.destroy()
        if (storage instanceof StorageIdb) await deleteDB(storage.dbName)
      }
    }
  )
})

test.each(
  [
    { mismatch: false, existing: true },
    { mismatch: false, existing: false },
    { mismatch: true, existing: false }
  ].flatMap(row => [false, true].map(independent => ({ ...row, independent })))
)(
  'packed IndexedDB checks a completed action during sync, mismatch=$mismatch existing=$existing independent=$independent',
  async ({ mismatch, existing, independent }) => {
    const db = () =>
      new StorageIdb({ ...StorageProvider.createStorageBaseOptions('test'), packed: {}, dbName: randomUUID() })
    const source = db()
    const destination = db()
    try {
      await source.migrate('Source', 'source')
      await destination.migrate('Destination', 'destination')
      await source.makeAvailable()
      await destination.makeAvailable()
      const original = await source.findOrInsertUser(identityKey)
      const copy = await destination.findOrInsertUser(identityKey)
      const proof = block(1)
      const linked = mismatch ? block(2) : { ...proof }
      linked.txid = linked.txid.slice(0, 32).toUpperCase() + linked.txid.slice(32)
      const provenTxId = await destination.insertProvenTx(linked)
      const shared = {
        transactionId: 0,
        reference: 'bG9jYWw=',
        txid: proof.txid.toUpperCase(),
        rawTx: proof.rawTx,
        satoshis: -1,
        isOutgoing: true,
        created_at: before
      }
      const from = await source.insertTransaction({
        ...shared,
        reference: independent ? 'Y29weQ==' : shared.reference,
        txid: proof.txid,
        status: 'unproven',
        userId: original.user.userId,
        description: 'Updated',
        updated_at: after
      })
      const to = await destination.insertTransaction({
        ...shared,
        status: 'completed',
        provenTxId,
        userId: copy.user.userId,
        description: 'Original',
        updated_at: before
      })
      await source.insertOutput(output(original.user.userId, from, proof.txid, after))
      if (existing) await destination.insertOutput(output(copy.user.userId, to, shared.txid, before))
      const manager = new WalletStorageManager(identityKey, source)
      const sync = manager.syncToWriterResumable({ identityKey }, destination, { maxItems: 1 })
      if (mismatch) {
        await expect(sync).rejects.toThrow('Prepared action')
        expect(await destination.findTransactions({ partial: { txid: shared.txid } })).toMatchObject([
          { status: 'completed', provenTxId, description: 'Original' }
        ])
        return
      }
      const result = await sync
      expect(result.status).toBe('completed')
      expect(result.snapshotCheckpoint?.done).toBe(true)
      expect(await destination.findTransactions({ partial: { txid: shared.txid } })).toMatchObject([
        { status: 'completed', provenTxId, description: 'Updated' }
      ])
      const children = await destination.findOutputs({ partial: { userId: copy.user.userId } })
      expect(children).toMatchObject([
        { transactionId: to, vout: 0, txid: existing ? shared.txid : proof.txid, outputDescription: 'New description' }
      ])
      const beef = new Beef()
      await includeOutputTransaction(destination, children[0], beef)
      expect(beef.findTxid(proof.txid)?.tx?.id('hex')).toBe(proof.txid)
    } finally {
      await Promise.all(
        [source, destination].map(async storage => {
          await storage.destroy()
          await deleteDB(storage.dbName)
        })
      )
    }
  }
)
