import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { deleteDB } from 'idb'
import { knex } from 'knex'
import { Beef, CachedKeyDeriver, MerklePath, PrivateKey, Transaction, type InternalizeActionArgs } from '@bsv/sdk'
import { internalizeActionCore } from '../methods/internalizeActionCore'
import { transactionSpelling } from '../schema/entities/transactionSpelling'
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
    'missing parent txid exact',
    'missing parent txid upper',
    'unproven missing parent txid exact',
    'unproven missing parent txid upper',
    'spent missing parent txid',
    'foreign missing parent txid',
    'different output missing parent txid',
    'concurrent parent lost txid',
    'concurrent parent miss outpoint',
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
    'all upper case',
    'atomic upper case',
    'inconsistent lookup',
    'undercounted history',
    'adapter replay',
    'adapter hidden history',
    'mixed case history',
    'mixed proof spelling',
    'unlinked proof',
    'absent proof',
    'unlinked third',
    'concurrent spelling',
    'unlinked sibling',
    'sibling owns output without txid',
    'single upper case',
    'single mixed output',
    'single missing output txid',
    'other user',
    'additional payment',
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
    const single = [
      'ordinary',
      'missing parent txid exact',
      'missing parent txid upper',
      'unproven missing parent txid exact',
      'unproven missing parent txid upper',
      'spent missing parent txid',
      'foreign missing parent txid',
      'different output missing parent txid',
      'concurrent parent lost txid',
      'concurrent parent miss outpoint',
      'single upper case',
      'single mixed output',
      'single missing output txid',
      'other user',
      'additional payment'
    ].includes(scenario)
    const accepted = [
      'foreign missing parent txid',
      'different output missing parent txid',
      'adapter replay',
      'ordinary',
      'earlier sibling',
      'later sibling',
      'two payments',
      'other user',
      'additional payment'
    ].includes(scenario)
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
      if (!single) {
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
      if (scenario.includes('missing parent txid')) {
        await source.updateTransaction(real.transactionId, {
          txid: undefined,
          ...(scenario.startsWith('unproven') ? { status: 'unproven', provenTxId: undefined } : {})
        })
        await source.updateOutput(output.outputId, {
          txid: scenario.endsWith('upper') ? txid.toUpperCase() : txid,
          ...(scenario.startsWith('spent') ? { spendable: false, spentBy: real.transactionId } : {})
        })
      }
      if (scenario === 'different output missing parent txid') args.outputs = [{ ...args.outputs[0], outputIndex: 1 }]
      if (scenario === 'foreign missing parent txid') {
        const foreign = await source.findOrInsertUser(PrivateKey.fromRandom().toPublicKey().toString())
        const foreignBasket = await source.findOrInsertOutputBasket(foreign.user.userId, 'default')
        await source.updateTransaction(real.transactionId, { userId: foreign.user.userId })
        await source.updateOutput(output.outputId, {
          userId: foreign.user.userId,
          basketId: foreignBasket.basketId
        })
      }
      const original = await exportBRC38(source, identityKey)
      const destination = await open(false)
      await importBRC38(destination, original, { mode: 'restore' })
      const before = await exportBRC38(destination, identityKey)
      expect(before.tables).toEqual(original.tables)
      expect(before.tables.transactions).toHaveLength(scenario === 'foreign missing parent txid' ? 0 : single ? 1 : 2)
      const realParent = before.tables.transactions.find(row => row.reference === real.reference)
      if (scenario !== 'foreign missing parent txid')
        expect(before.tables.outputs[0].transactionId).toBe(realParent?.transactionId)
      const sibling = before.tables.transactions.find(row => row.reference !== real.reference)
      const sid = Number(sibling?.transactionId)
      if (scenario === 'foreign missing parent txid') {
        const foreign = await destination.findOrInsertUser(PrivateKey.fromRandom().toPublicKey().toString())
        const foreignBasket = await destination.findOrInsertOutputBasket(foreign.user.userId, 'default')
        const foreignParent = await destination.insertTransaction({
          ...real,
          transactionId: 0,
          userId: foreign.user.userId,
          txid: undefined,
          provenTxId: undefined,
          status: 'unproven'
        })
        await destination.insertOutput({
          ...output,
          outputId: 0,
          transactionId: foreignParent,
          userId: foreign.user.userId,
          basketId: foreignBasket.basketId,
          txid: txid.toUpperCase()
        })
      }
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
        case 'adapter replay':
        case 'adapter hidden history':
        case 'undercounted history':
        case 'inconsistent lookup':
          Object.defineProperty(destination, transactionSpelling, { value: undefined })
          Object.defineProperty(destination, 'findTransactionSpellings', { value: undefined })
          if (scenario === 'inconsistent lookup') {
            const count = destination.countTransactions.bind(destination)
            destination.countTransactions = async args => (await count(args)) + (args.trx && args.noRawTx ? 1 : 0)
          } else if (scenario !== 'adapter replay') {
            if (scenario === 'undercounted history') {
              const count = destination.countTransactions.bind(destination)
              destination.countTransactions = async args => (args.trx && args.noRawTx ? 0 : count(args))
            }
            for (const row of before.tables.transactions) {
              await destination.updateTransaction(Number(row.transactionId), { txid: txid.toUpperCase() })
            }
            await destination.updateOutput(oid, { txid: txid.toUpperCase() })
          }
          break
        case 'atomic upper case':
        case 'all upper case':
        case 'single upper case':
        case 'mixed case history':
        case 'mixed proof spelling':
        case 'unlinked proof':
        case 'absent proof': {
          const spelling =
            scenario === 'mixed case history' ? txid.replace(/[a-f]/, c => c.toUpperCase()) : txid.toUpperCase()
          for (const action of before.tables.transactions) {
            await destination.updateTransaction(Number(action.transactionId), {
              txid: spelling,
              ...(scenario === 'unlinked proof' || scenario === 'absent proof'
                ? { provenTxId: undefined, status: 'unproven' as const }
                : {})
            })
          }
          await destination.updateOutput(oid, { txid: spelling })
          if (scenario === 'absent proof') {
            if (destination instanceof StorageIdb) await destination.db!.delete('proven_txs', real.provenTxId!)
            else await destination.knex('proven_txs').where({ provenTxId: real.provenTxId }).del()
            expect(await destination.findProvenTxById(real.provenTxId!)).toBeUndefined()
          }
          if (scenario === 'mixed proof spelling')
            await destination.updateProvenTx(real.provenTxId!, { txid: spelling })
          break
        }
        case 'unlinked third':
          await destination.insertTransaction({
            ...real,
            transactionId: 0,
            reference: 'dGhpcmQ=',
            txid: txid.toUpperCase(),
            provenTxId: undefined
          })
          break
        case 'concurrent spelling': {
          const header = services.getHeaderForHeight.bind(services)
          services.getHeaderForHeight = async h => {
            await destination.updateTransaction(sid, { txid: txid.toUpperCase(), provenTxId: undefined })
            return await header(h)
          }
          break
        }
        case 'unlinked sibling':
          await destination.updateTransaction(sid, { txid: txid.toUpperCase(), provenTxId: undefined })
          break
        case 'sibling owns output without txid':
          await destination.updateTransaction(sid, {
            txid: txid.replace(/[a-f]/, c => c.toUpperCase()),
            provenTxId: undefined
          })
          await destination.updateOutput(oid, { transactionId: sid, txid: undefined })
          break
        case 'single mixed output':
          await destination.updateOutput(oid, { txid: txid.toUpperCase() })
          break
        case 'single missing output txid':
          await destination.updateOutput(oid, { txid: undefined })
          break
        case 'other user': {
          const other = await destination.findOrInsertUser(PrivateKey.fromRandom().toPublicKey().toString())
          await destination.insertTransaction({
            ...real,
            transactionId: 0,
            userId: other.user.userId,
            reference: 'b3RoZXJ1c2Vy',
            txid: txid.toUpperCase()
          })
          break
        }
        case 'additional payment':
          args.outputs = [{ ...payment, outputIndex: 1 }]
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
      if (scenario === 'concurrent parent lost txid' || scenario === 'concurrent parent miss outpoint') {
        const transaction = destination.transaction.bind(destination)
        let mutate = true
        if (scenario === 'concurrent parent miss outpoint') {
          // Setup sees no matching parent. Another writer publishes a physical
          // outpoint before this receipt takes its ownership lock.
          await destination.updateTransaction(real.transactionId, { txid: undefined })
          await destination.updateOutput(oid, { txid: 'ee'.repeat(32) })
        }
        destination.transaction = async (run, trx) => {
          if (!trx && mutate) {
            mutate = false
            if (scenario === 'concurrent parent lost txid')
              await destination.updateTransaction(real.transactionId, { txid: undefined })
            else await destination.updateOutput(oid, { txid })
          }
          return await transaction(run, trx)
        }
      }
      const expected = await exportBRC38(destination, identityKey)
      for (let i = 0; i < 2; i++) {
        const request = JSON.parse(JSON.stringify(args))
        const operation =
          scenario === 'atomic upper case'
            ? internalizeActionCore(destination, auth, request, null, {
                protocol: 'wallet-funding-recovery-v1',
                reject: async () => {
                  throw new Error('Unexpected journal rejection')
                },
                commit: async (run, writer) => writer!.transaction(trx => run(trx))
              })
            : destination.internalizeAction(auth, request)
        if (scenario === 'different output missing parent txid' && i === 1) {
          await expect(operation).rejects.toThrow('Cannot uniquely match the original payment.')
          const after = await exportBRC38(destination, identityKey)
          expect(after.tables.transactions).toHaveLength(before.tables.transactions.length + 1)
          expect(after.tables.outputs).toHaveLength(before.tables.outputs.length + 1)
          expect(after.tables.outputs.reduce((sum, row) => sum + (row.spendable ? Number(row.satoshis) : 0), 0)).toBe(
            700
          )
          continue
        }
        if (!accepted) {
          const mismatch = 'Cannot uniquely match the original payment.'
          const expectedFailure: Record<string, string | RegExp> = {
            'wrong user': /Cannot uniquely match the original payment|authorization error/,
            'different active store': /Cannot uniquely match the original payment|actual active storage provider/,
            'changed proof': /server-verified proof/,
            'stale header': /server-verified proof/,
            'inconsistent lookup': /Cannot verify the stored transaction identity/,
            'undercounted history': /Cannot verify the stored transaction identity/
          }
          await expect(operation).rejects.toThrow(expectedFailure[scenario] ?? mismatch)
          const actual = await exportBRC38(destination, identityKey)
          if (scenario === 'concurrent parent lost txid' || scenario === 'concurrent parent miss outpoint') {
            expect(actual.tables.transactions).toHaveLength(expected.tables.transactions.length)
            expect(actual.tables.outputs).toHaveLength(expected.tables.outputs.length)
            expect(actual.tables.outputs[0].satoshis).toBe(500)
            expect(actual.tables.outputs[0].spendable).toBe(true)
          } else if (scenario === 'concurrent spelling') {
            expect(actual.tables.outputs).toEqual(expected.tables.outputs)
            expect(actual.tables.transactions).toHaveLength(2)
            expect(actual.tables.transactions.find(row => row.transactionId === sid)?.txid).toBe(txid.toUpperCase())
          } else if (scenario === 'stale read') {
            expect(actual.tables.outputs[0].satoshis).toBe(501)
            expect(actual.tables.transactions).toEqual(expected.tables.transactions)
          } else expect(actual.tables).toEqual(expected.tables)
          continue
        }
        if (scenario === 'foreign missing parent txid' || scenario === 'different output missing parent txid') {
          const amount = scenario === 'foreign missing parent txid' ? 500 : 200
          const result = await operation
          expect(result).toMatchObject({ accepted: true, isMerge: i !== 0, satoshis: i === 0 ? amount : 0, txid })
          const after = await exportBRC38(destination, identityKey)
          expect(after.tables.transactions).toHaveLength(before.tables.transactions.length + 1)
          expect(after.tables.outputs).toHaveLength(before.tables.outputs.length + 1)
          expect(
            after.tables.outputs.filter(row => row.txid === txid && row.vout === (amount === 500 ? 0 : 1))
          ).toHaveLength(1)
          continue
        }
        expect(await operation).toMatchObject({
          accepted: true,
          isMerge: true,
          satoshis: scenario === 'additional payment' && i === 0 ? 200 : 0,
          txid
        })
        const after = await exportBRC38(destination, identityKey)
        expect(after.tables.outputs).toHaveLength(two || scenario === 'additional payment' ? 2 : 1)
        expect(after.tables.outputs[0]).toMatchObject({
          transactionId: realParent?.transactionId,
          satoshis: 500,
          vout: 0,
          spendable: true
        })
        expect(after.tables.transactions).toHaveLength(before.tables.transactions.length)
        if (scenario === 'additional payment') {
          expect(after.tables.outputs[1]).toMatchObject({
            transactionId: realParent?.transactionId,
            satoshis: 200,
            vout: 1,
            spendable: true
          })
        }
        if (!single) expect(after.tables).toEqual(before.tables)
      }
    } finally {
      for (const store of instances) {
        await store.destroy()
        if (store instanceof StorageIdb) await deleteDB(store.dbName)
      }
    }
  })
})
