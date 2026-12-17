import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { Beef, MerklePath, Script, Transaction } from '@bsv/sdk'
import { deleteDB } from 'idb'
import { recoverInputProofs } from '../recoverInputProofs'
import { StorageIdb } from '../../StorageIdb'
import { StorageProvider } from '../../StorageProvider'
import { EntityProvenTxReq } from '../../schema/entities/EntityProvenTxReq'
import { toBinaryBaseBlockHeader } from '../../../services/Services'
import { blockHash } from '../../../services/chaintracker/chaintracks/util/blockHeaderUtilities'
import type { WalletServices } from '../../../sdk/WalletServices.interfaces'

async function fixture(storage: StorageProvider) {
  const { user } = await storage.findOrInsertUser('02' + '11'.repeat(32))
  const parent = new Transaction()
  parent.addOutput({ satoshis: 100, lockingScript: Script.fromHex('51') })
  const parentId = parent.id('hex')
  const path = new MerklePath(800000, [[{ offset: 0, hash: parentId, txid: true }]])
  const merkleRoot = path.computeRoot(parentId)
  const header = toBinaryBaseBlockHeader({
    version: 1,
    previousHash: '00'.repeat(32),
    merkleRoot,
    time: 1,
    bits: 0,
    nonce: 0
  })
  const dates = { created_at: new Date(), updated_at: new Date() }
  await storage.insertProvenTx({
    ...dates,
    provenTxId: 0,
    index: 0,
    txid: parentId,
    rawTx: parent.toBinary(),
    height: path.blockHeight,
    blockHash: blockHash(header),
    merkleRoot,
    merklePath: path.toBinary()
  })
  const tx = new Transaction()
  tx.addInput({ sourceTransaction: parent, sourceOutputIndex: 0, unlockingScript: new Script() })
  tx.addOutput({ satoshis: 99, lockingScript: Script.fromHex('51') })
  const txid = tx.id('hex')
  const request = EntityProvenTxReq.fromTxid(txid, tx.toBinary(), new Beef().toBinary())
  request.status = 'sending'
  const transactionId = await storage.insertTransaction({
    ...dates,
    userId: user.userId,
    transactionId: 0,
    isOutgoing: true,
    status: 'sending',
    txid,
    reference: 'YXByb3ZlZA==',
    satoshis: -100,
    description: 'outgoing request'
  })
  request.addNotifyTransactionId(transactionId)
  await storage.insertProvenTxReq(request.toApi())
  const postBeef = jest.fn()
  const isValidRootForHeight = jest.fn(async () => true)
  const getHeaderForHeight = jest.fn(async () => header)
  storage.setServices({
    chain: 'test',
    postBeef,
    getHeaderForHeight,
    getChainTracker: async () => ({ isValidRootForHeight })
  } as unknown as WalletServices)
  return { user, request, txid, parentId, isValidRootForHeight, getHeaderForHeight, postBeef, transactionId }
}

describe('outbound recovery read', () => {
  const empty = new Beef().toBinary()
  const storage = new StorageIdb({
    ...StorageProvider.createStorageBaseOptions('test'),
    recoverMissingInputProofs: true
  })
  beforeAll(async () => {
    storage.dbName = 'proof-recovery-' + randomUUID()
    await storage.migrate('recovery', 'ab'.repeat(32))
    await storage.makeAvailable()
  })
  afterAll(async () => {
    await storage.destroy()
    await deleteDB(storage.dbName)
  })

  test('reconstructs only authenticated, proven parent inputs without modifying a request', async () => {
    const f = await fixture(storage)
    const args = { partial: { txid: f.txid }, paged: { limit: 2 } }
    const read = async () => (await storage.findProvenTxReqsAuth(f.user, args))[0]
    const original = await storage.findProvenTxReqs(args)
    const restored = await read()
    expect(Beef.fromBinary(restored.inputBEEF!).txs.map(row => row.txid)).toEqual([f.parentId])
    expect(restored.rawTx).toEqual(f.request.rawTx)
    expect(await storage.findProvenTxReqs(args)).toEqual(original)

    f.isValidRootForHeight.mockResolvedValueOnce(false)
    expect((await read()).inputBEEF).toEqual(empty)
    f.getHeaderForHeight.mockResolvedValueOnce(Array(80).fill(0))
    expect((await read()).inputBEEF).toEqual(empty)
    f.getHeaderForHeight.mockRejectedValueOnce(new Error('unavailable'))
    expect((await read()).inputBEEF).toEqual(empty)
    f.getHeaderForHeight.mockClear()
    expect(await storage.findProvenTxReqsAuth({ ...f.user, userId: f.user.userId + 1 }, args)).toEqual([])
    expect((await storage.findProvenTxReqsAuth(f.user, { partial: {} }))[0].inputBEEF).toEqual(empty)
    await storage.updateTransaction(f.transactionId, { isOutgoing: false })
    expect((await read()).inputBEEF).toEqual(empty)
    expect(f.getHeaderForHeight).not.toHaveBeenCalled()
    expect(f.postBeef).not.toHaveBeenCalled()
  })
})

test('a slow lookup returns unchanged at the deadline and cannot exhaust additional provider capacity', async () => {
  const tx = new Transaction()
  tx.addInput({ sourceTXID: 'ab'.repeat(32), sourceOutputIndex: 0, unlockingScript: Script.fromHex('51') })
  tx.addOutput({ satoshis: 5, lockingScript: Script.fromHex('51') })
  const txid = tx.id('hex')
  const request = EntityProvenTxReq.fromTxid(txid, tx.toBinary(), [])
  request.status = 'sending'
  const original = [request.toApi()]
  let release!: (value: []) => void
  const slow = new Promise<[]>(resolve => {
    release = resolve
  })
  const findTransactions = jest.fn(() => slow)
  const storage = { recoverMissingInputProofs: true, findTransactions } as unknown as StorageProvider
  const read = () => recoverInputProofs(storage, 1, { partial: { txid } }, original)
  jest.useFakeTimers()
  try {
    const attempts = [read(), read(), read(), read()]
    await expect(read()).resolves.toBe(original)
    await jest.advanceTimersByTimeAsync(2500)
    for (const attempt of attempts) expect(await attempt).toBe(original)
    await expect(read()).resolves.toBe(original)
    expect(findTransactions).toHaveBeenCalledTimes(4)
    release([])
    await jest.advanceTimersByTimeAsync(0)
    await expect(read()).resolves.toBe(original)
    expect(findTransactions).toHaveBeenCalledTimes(5)
  } finally {
    release([])
    jest.useRealTimers()
  }
})
