import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { deleteDB } from 'idb'
import { knex } from 'knex'
import { Beef, CachedKeyDeriver, MerklePath, PrivateKey, Transaction, type InternalizeActionArgs } from '@bsv/sdk'
import { StorageIdb } from '../StorageIdb'
import { StorageProvider } from '../StorageProvider'
import { StorageKnex } from '../StorageKnex'
import { exportBRC38, importBRC38 } from '../portable'
import type { WalletServices } from '../../sdk/WalletServices.interfaces'
import { ScriptTemplateBRC29 } from '../../utility/ScriptTemplateBRC29'
import { toBinaryBaseBlockHeader } from '../../services/Services'

const height = 800000
function createFixture(two = false) {
  const sender = PrivateKey.fromRandom()
  const recipient = PrivateKey.fromRandom()
  const identityKey = recipient.toPublicKey().toString()
  const storageIdentity = PrivateKey.fromRandom().toPublicKey().toString()
  const paymentRemittance = {
    derivationPrefix: 'dGVzdA==',
    derivationSuffix: 'ZGVwb3NpdA==',
    senderIdentityKey: sender.toPublicKey().toString()
  }
  const template = new ScriptTemplateBRC29({ ...paymentRemittance, keyDeriver: new CachedKeyDeriver(sender) })
  const tx = new Transaction()
  tx.addOutput({ satoshis: 500, lockingScript: template.lock(sender.toHex(), identityKey) })
  tx.addOutput({ satoshis: 200, lockingScript: template.lock(sender.toHex(), identityKey) })
  const txid = tx.id('hex')
  const path = new MerklePath(height, [[{ offset: 0, hash: txid, txid: true }]])
  const root = path.computeRoot(txid)
  const header = toBinaryBaseBlockHeader({
    version: 1,
    previousHash: '00'.repeat(32),
    merkleRoot: root,
    time: 1,
    bits: 0,
    nonce: 0
  })
  const beef = new Beef()
  beef.mergeBump(path)
  beef.mergeTransaction(tx)
  const args: InternalizeActionArgs = {
    tx: beef.toBinaryAtomic(txid),
    description: 'Historical deposit',
    outputs: [{ outputIndex: 0, protocol: 'wallet payment', paymentRemittance }]
  }
  if (two) args.outputs.push({ ...args.outputs[0], outputIndex: 1 })
  const services = {
    getChainTracker: async () => ({ isValidRootForHeight: async (r: string, h: number) => r === root && h === height }),
    getHeaderForHeight: async (h: number) => {
      expect(h).toBe(height)
      return header
    }
  } as unknown as WalletServices
  return { args, txid, services, identityKey, storageIdentity }
}

describe.each(['SQLite', 'IndexedDB'])('%s repeated wallet receipt after exact BRC-38 restore', kind => {
  test.each([
    'ordinary',
    'earlier sibling',
    'later sibling',
    'two payments',
    'wrong amount',
    'wrong script',
    'wrong metadata',
    'new label',
    'description',
    'wrong user',
    'inactive',
    'different active store',
    'mixed spelling',
    'hidden third action',
    'mixed output spelling',
    'missing output txid',
    'stale header',
    'changed proof',
    'spent',
    'not change',
    'wrong basket',
    'changed status',
    'new output',
    'omitted output',
    'foreign basket',
    'conflicting output',
    'split owners',
    'lost parent',
    'stale read',
    'missing proof',
    'outgoing',
    'mismatched total'
  ])('reconciles only exact wallet receipt evidence for %s', async scenario => {
    const two = ['two payments', 'omitted output', 'split owners'].includes(scenario)
    const { args, txid, services, identityKey, storageIdentity } = createFixture(two)
    const accepted = ['ordinary', 'earlier sibling', 'later sibling', 'two payments'].includes(scenario)
    const instances: (StorageIdb | StorageKnex)[] = []
    const open = async (source: boolean) => {
      const storage =
        source || kind === 'IndexedDB'
          ? new StorageIdb({ ...StorageProvider.createStorageBaseOptions('test'), dbName: randomUUID() })
          : new StorageKnex({
              ...StorageKnex.defaultOptions(),
              chain: 'test',
              knex: knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
            })
      instances.push(storage)
      await storage.migrate('Historical receipt', storageIdentity)
      await storage.makeAvailable()
      storage.setServices(services)
      return storage
    }
    try {
      const source = await open(true)
      const { user } = await source.findOrInsertUser(identityKey)
      const auth = { identityKey, userId: user.userId }
      await source.internalizeAction(auth, JSON.parse(JSON.stringify(args)))
      const [real] = await source.findTransactions({ partial: { txid, userId: user.userId } })
      const [output] = await source.findOutputs({ partial: { txid, userId: user.userId } })
      expect(real.status).toBe('completed')
      expect(output).toMatchObject({ transactionId: real.transactionId, vout: 0, satoshis: 500, spendable: true })
      if (scenario !== 'ordinary') {
        const alias = { ...real, reference: 'bGVnYWN5', description: 'Historical note' }
        if (scenario === 'earlier sibling') {
          await source.updateTransaction(real.transactionId, {
            reference: alias.reference,
            description: alias.description
          })
          const parent = await source.insertTransaction({ ...real, transactionId: 0 })
          await source.updateOutput(output.outputId, { transactionId: parent })
        } else await source.insertTransaction({ ...alias, transactionId: 0 })
      }
      const original = await exportBRC38(source, identityKey)
      const destination = await open(false)
      await importBRC38(destination, original, { mode: 'restore' })
      const before = await exportBRC38(destination, identityKey)
      expect(before.tables).toEqual(original.tables)
      expect(before.tables.transactions).toHaveLength(scenario === 'ordinary' ? 1 : 2)
      const realParent = before.tables.transactions.find(row => row.reference === real.reference)
      expect(before.tables.outputs[0].transactionId).toBe(realParent?.transactionId)
      const sibling = before.tables.transactions.find(row => row.reference !== real.reference)
      const sid = Number(sibling?.transactionId)
      const oid = output.outputId
      const payment = args.outputs[0]
      switch (scenario) {
        case 'wrong amount':
          await destination.updateOutput(oid, { satoshis: 501 })
          break
        case 'wrong script':
          await destination.updateOutput(oid, { lockingScript: [81] })
          break
        case 'wrong metadata':
          payment.paymentRemittance!.derivationSuffix = 'dGVzdA=='
          break
        case 'new label':
          args.labels = ['unexpected']
          break
        case 'description':
          args.description = 'Different request'
          break
        case 'wrong user':
          auth.identityKey = PrivateKey.fromRandom().toPublicKey().toString()
          break
        case 'inactive':
          Object.assign(auth, { isActive: false })
          break
        case 'different active store':
          await destination.updateUser(user.userId, { activeStorage: PrivateKey.fromRandom().toPublicKey().toString() })
          break
        case 'mixed spelling':
          await destination.updateTransaction(sid, { txid: txid.toUpperCase() })
          break
        case 'hidden third action':
          await destination.insertTransaction({
            ...real,
            transactionId: 0,
            reference: 'dGhpcmQ=',
            txid: txid.toUpperCase()
          })
          break
        case 'mixed output spelling':
          await destination.updateOutput(oid, { txid: txid.toUpperCase() })
          break
        case 'missing output txid':
          await destination.updateOutput(oid, { txid: undefined })
          break
        case 'stale header':
          services.getHeaderForHeight = async () => undefined as never
          break
        case 'changed proof':
          await destination.updateProvenTx(real.provenTxId!, { blockHash: 'ff'.repeat(32) })
          break
        case 'spent':
          await destination.updateOutput(oid, { spendable: false, spentBy: sid })
          break
        case 'not change':
          await destination.updateOutput(oid, { change: false })
          break
        case 'wrong basket':
          await destination.updateOutput(oid, { basketId: undefined })
          break
        case 'changed status':
          await destination.updateTransaction(sid, { status: 'unproven' })
          break
        case 'outgoing':
          await destination.updateTransaction(sid, { isOutgoing: true })
          break
        case 'mismatched total':
          await destination.updateTransaction(sid, { satoshis: 1 })
          break
        case 'new output':
          args.outputs.push({ ...payment, outputIndex: 1 })
          break
        case 'omitted output':
          args.outputs.pop()
          break
        case 'foreign basket':
          args.outputs = [{ outputIndex: 0, protocol: 'basket insertion', insertionRemittance: { basket: 'other' } }]
          break
        case 'conflicting output':
          await destination.insertOutput({ ...output, transactionId: sid, outputId: 0, txid: undefined })
          break
        case 'split owners':
          await destination.updateOutput(Number(before.tables.outputs[1].outputId), { transactionId: sid })
          break
        case 'lost parent':
          await destination.updateOutput(oid, { transactionId: sid })
          break
        case 'missing proof':
          await destination.updateTransaction(sid, { provenTxId: undefined })
          break
        case 'stale read': {
          const header = services.getHeaderForHeight.bind(services)
          services.getHeaderForHeight = async h => {
            await destination.updateOutput(oid, { satoshis: 501 })
            return await header(h)
          }
          break
        }
      }
      const expected = await exportBRC38(destination, identityKey)
      for (let i = 0; i < 2; i++) {
        const operation = destination.internalizeAction(auth, JSON.parse(JSON.stringify(args)))
        if (!accepted) {
          const mismatch = 'Cannot uniquely match the original payment.'
          const expectedFailure: Record<string, string | RegExp> = {
            'wrong user': /Cannot uniquely match the original payment|authorization error/,
            'different active store': /Cannot uniquely match the original payment|actual active storage provider/,
            'changed proof': /server-verified proof/,
            'stale header': /server-verified proof/
          }
          await expect(operation).rejects.toThrow(expectedFailure[scenario] ?? mismatch)
          const actual = await exportBRC38(destination, identityKey)
          if (scenario === 'stale read') {
            expect(actual.tables.outputs[0].satoshis).toBe(501)
            expect(actual.tables.transactions).toEqual(expected.tables.transactions)
          } else expect(actual.tables).toEqual(expected.tables)
          continue
        }
        expect(await operation).toMatchObject({ accepted: true, isMerge: true, satoshis: 0, txid })
        const after = await exportBRC38(destination, identityKey)
        expect(after.tables.outputs).toHaveLength(two ? 2 : 1)
        expect(after.tables.outputs[0]).toMatchObject({
          transactionId: realParent?.transactionId,
          satoshis: 500,
          vout: 0,
          spendable: true
        })
        expect(after.tables.transactions).toHaveLength(before.tables.transactions.length)
        if (scenario !== 'ordinary') expect(after.tables).toEqual(before.tables)
      }
    } finally {
      for (const store of instances) {
        await store.destroy()
        if (store instanceof StorageIdb) await deleteDB(store.dbName)
      }
    }
  })
})
