import { Beef, LockingScript, MerklePath, Script, Transaction } from '@bsv/sdk'
import { _tu, setLogging, TestSetup1, TestWallet } from '../utils/TestUtilsWalletStorage'
import { Monitor } from '../../src/monitor/Monitor'
import { TaskCheckForProofs } from '../../src/monitor/tasks/TaskCheckForProofs'
import { TaskFinalizeDisputes } from '../../src/monitor/tasks/TaskFinalizeDisputes'
import { TaskReviewDoubleSpends } from '../../src/monitor/tasks/TaskReviewDoubleSpends'
import { TaskUnFail } from '../../src/monitor/tasks/TaskUnFail'
import { hasFinalDispute } from '../../src/monitor/disputeFinality'
import { transactionDisputeFromReq } from '../../src/monitor/transactionDispute'
import { TRANSACTION_DISPUTE_NOTE } from '../../src/utility/transactionDisputeRecord'
import { blockHash } from '../../src/services/chaintracker/chaintracks/util/blockHeaderUtilities'
import { TransactionDispute } from '../../src/sdk/types'
import { StorageReqWrite } from '../../src/storage/StorageReqWrite'
import type { TableProvenTxReq, TableUser } from '../../src/storage/schema/tables'

setLogging(false)

/**
 * The final verdict of a dispute, on real SQLite storage.
 *
 * S is a mined transaction. Its output S:0 is an input of T, a transaction of
 * the wallet that the network rejected. W is another transaction that spends
 * S:0. The wallet declares the rejection of T final when W is mined at least
 * 100 blocks deep.
 */

// A Knex storage commits each request on its own (fenced). Other storages,
// such as IndexedDB, write in one storage transaction.
const WRITE_MODES = [
  ['fenced writes', true],
  ['one storage transaction', false]
] as const

type Ctx = TestWallet<TestSetup1>

function script(tag: number): LockingScript {
  return new LockingScript([...Script.fromASM('OP_1').chunks, { op: tag }])
}

function makeTx(inputs: Array<{ txid: string; vout: number }>, outputs: Array<[number, number]>): Transaction {
  const tx = new Transaction()
  for (const input of inputs) {
    tx.addInput({
      sourceTXID: input.txid,
      sourceOutputIndex: input.vout,
      unlockingScript: new Script(),
      sequence: 0xffffffff
    })
  }
  for (const [satoshis, tag] of outputs) tx.addOutput({ satoshis, lockingScript: script(tag) })
  return tx
}

function proofHeader(merkleRoot: string, height: number) {
  const base = { version: 1, previousHash: '00'.repeat(32), merkleRoot, time: 1, bits: 0, nonce: 0 }
  return { ...base, height, hash: blockHash(base) }
}

/** What the services and the chain tracker of a test know. A test can change it between two task runs. */
interface Chain {
  tip: number
  /** Mined transactions and the height of their block. */
  mined: Map<string, number>
  /** Transactions whose bytes a service returns. */
  txs: Map<string, Transaction>
  /** Script history by locking script hex. */
  history: Map<string, Array<{ txid: string; height?: number }>>
  /** Txids of the wallet that the status service reports as mined. */
  ownMined: Set<string>
  /** False when the chain tracker rejects every proof root. */
  validRoots: boolean
}

function newChain(tip: number, txs: Transaction[]): Chain {
  return {
    tip,
    mined: new Map(),
    txs: new Map(txs.map(tx => [tx.id('hex'), tx])),
    history: new Map(),
    ownMined: new Set(),
    validRoots: true
  }
}

function useChain(ctx: Ctx, chain: Chain): { getMerklePath: jest.SpyInstance; getScriptHashHistory: jest.SpyInstance } {
  const services = ctx.monitor.services
  jest.spyOn(ctx.monitor.chaintracks, 'currentHeight').mockImplementation(async () => chain.tip)
  jest.spyOn(ctx.monitor.chaintracks, 'isValidRootForHeight').mockImplementation(async () => chain.validRoots)
  jest.spyOn(services, 'getStatusForTxids').mockImplementation(async txids => ({
    name: 'test',
    status: 'success',
    results: txids.map(txid =>
      chain.ownMined.has(txid)
        ? { txid, status: 'mined' as const, depth: 1 }
        : { txid, status: 'unknown' as const, depth: undefined }
    )
  }))
  jest.spyOn(services, 'getRawTx').mockImplementation(async txid => {
    const tx = chain.txs.get(txid)
    return tx == null ? { txid } : { txid, name: 'test', rawTx: tx.toBinary() }
  })
  const hashes = (): Map<string, Array<{ txid: string; height?: number }>> =>
    new Map([...chain.history].map(([hex, entries]) => [services.hashOutputScript(hex), entries]))
  const getScriptHashHistory = jest.spyOn(services, 'getScriptHashHistory').mockImplementation(async hash => ({
    name: 'test',
    status: 'success',
    history: hashes().get(hash) ?? []
  }))
  const getMerklePath = jest.spyOn(services, 'getMerklePath').mockImplementation(async txid => {
    const height = chain.mined.get(txid)
    if (height == null) return { name: 'none' }
    return {
      name: 'test',
      merklePath: new MerklePath(height, [[{ offset: 0, hash: txid, txid: true }]]),
      header: proofHeader(txid, height)
    }
  })
  return { getMerklePath, getScriptHashHistory }
}

interface Seeded {
  user: TableUser
  S: Transaction
  T: Transaction
  W: Transaction
  txid: string
  winner: string
  reqId: number
}

interface SeedOptions {
  source?: TransactionDispute['source']
  status?: 'doubleSpend' | 'invalid'
  reason?: TransactionDispute['reason']
  competingTxs?: string[]
  /** Give the request a valid input BEEF that holds S. */
  inputBEEF?: boolean
  /** Distinguishes the transactions of two disputes in one wallet. */
  tag?: number
  /** Give T a first input from another source, R. W still spends only S:0. */
  twoInputs?: boolean
}

/** The other source of a dispute seeded with `twoInputs`. */
function otherSource(tag = 0x51): Transaction {
  return makeTx([{ txid: 'ac'.repeat(32), vout: tag }], [[2000, 0x55]])
}

async function seedDispute(ctx: Ctx, user: TableUser, options: SeedOptions = {}): Promise<Seeded> {
  const tag = options.tag ?? 0x51
  const status = options.status ?? 'doubleSpend'
  const S = makeTx([{ txid: 'ab'.repeat(32), vout: tag }], [[1000, tag]])
  const first = options.twoInputs === true ? [{ txid: otherSource(tag).id('hex'), vout: 0 }] : []
  const T = makeTx([...first, { txid: S.id('hex'), vout: 0 }], [[900, tag]])
  const W = makeTx([{ txid: S.id('hex'), vout: 0 }], [[800, tag]])
  const txid = T.id('hex')
  const { tx } = await _tu.insertTestTransaction(ctx.activeStorage, user, false, {
    txid,
    status: 'failed',
    rawTx: T.toBinary()
  })
  const req = await _tu.insertTestProvenTxReq(ctx.activeStorage, txid)
  const competingTxs = options.competingTxs ?? [W.id('hex')]
  const history = {
    notes: [
      { when: '2026-12-01T10:00:00.000Z', what: 'status', status_was: 'unmined', status_now: status },
      {
        when: '2026-12-01T10:00:00.001Z',
        what: TRANSACTION_DISPUTE_NOTE,
        disputed: true,
        reason: options.reason ?? 'doubleSpend',
        source: options.source ?? 'arcSSE',
        statusCode: 466,
        ...(competingTxs.length > 0 ? { competingTxs: competingTxs.join(',') } : {})
      }
    ]
  }
  const beef = new Beef()
  beef.mergeRawTx(S.toBinary())
  await ctx.activeStorage.updateProvenTxReq(req.provenTxReqId, {
    status,
    rawTx: T.toBinary(),
    history: JSON.stringify(history),
    notify: JSON.stringify({ transactionIds: [tx.transactionId] }),
    ...(options.inputBEEF === true ? { inputBEEF: beef.toBinary() } : {})
  })
  return { user, S, T, W, txid, winner: W.id('hex'), reqId: req.provenTxReqId }
}

async function readReq(ctx: Ctx, seeded: Seeded): Promise<TableProvenTxReq> {
  return (await ctx.activeStorage.findProvenTxReqs({ partial: { provenTxReqId: seeded.reqId } }))[0]
}

function records(req: TableProvenTxReq): Array<Record<string, unknown>> {
  const notes: Array<Record<string, unknown>> = JSON.parse(req.history).notes
  return notes.filter(note => note.what === TRANSACTION_DISPUTE_NOTE)
}

/** The disputes that the monitor reported for `txid`. */
function toldFor(told: jest.SpyInstance, txid: string): TransactionDispute[] {
  return told.mock.calls.map(call => call[0] as TransactionDispute).filter(dispute => dispute.txid === txid)
}

describe('the final verdict of a transaction dispute', () => {
  jest.setTimeout(60_000)

  let ctx: Ctx
  let user: TableUser
  let told: jest.SpyInstance
  let database = 0

  async function setup(fenced: boolean): Promise<void> {
    ctx = await _tu.createSQLiteTestSetup1Wallet({ databaseName: `finalDisputeVerdict${database++}` })
    if (!fenced) jest.spyOn(ctx.activeStorage, 'supportsPrimaryWriteFences').mockResolvedValue(false)
    user = await _tu.insertTestUser(ctx.activeStorage)
    told = jest.spyOn(ctx.monitor, 'callOnTransactionDisputed').mockImplementation(() => {})
  }

  afterEach(async () => {
    jest.restoreAllMocks()
    await ctx.storage.destroy()
  })

  test.each(WRITE_MODES)(
    'a stored competitor that reaches depth 100 ends the dispute; depth 99 does not (%s)',
    async (_name, fenced) => {
      await setup(fenced)
      const seeded = await seedDispute(ctx, user)
      const chain = newChain(1098, [seeded.S, seeded.T, seeded.W])
      chain.mined.set(seeded.winner, 1000)
      useChain(ctx, chain)
      const task = new TaskFinalizeDisputes(ctx.monitor)

      // The block of W is depth 1, so the tip at 1098 puts W 99 blocks deep.
      await task.runTask()
      expect(toldFor(told, seeded.txid)).toEqual([])
      expect(hasFinalDispute(await readReq(ctx, seeded))).toBe(false)

      chain.tip = 1099
      const fencedWrite = jest.spyOn(StorageReqWrite.prototype, 'request')
      const log = JSON.parse(await task.runTask())
      expect(log.finals).toEqual([seeded.txid])
      // Each mode takes its own write path.
      expect(fencedWrite).toHaveBeenCalledTimes(fenced ? 1 : 0)

      const req = await readReq(ctx, seeded)
      // The verdict records that the transaction lost. It does not change the status.
      expect(req.status).toBe('doubleSpend')
      const final = {
        txid: seeded.txid,
        reason: 'doubleSpend',
        source: 'arcSSE',
        statusCode: 466,
        competingTxs: [seeded.winner],
        final: true,
        winnerTxid: seeded.winner,
        when: expect.any(String)
      }
      expect(toldFor(told, seeded.txid)).toEqual([final])
      expect(transactionDisputeFromReq(req)).toEqual(toldFor(told, seeded.txid)[0])
      expect(records(req)).toHaveLength(2)
      expect(records(req)[1]).toMatchObject({ disputed: true, final: true, winnerTxid: seeded.winner })
      // The record of the final verdict is dated after the record of the rejection.
      expect(String(records(req)[1].when) > String(records(req)[0].when)).toBe(true)

      // Later runs do not report the verdict again, and do not write another record.
      await task.runTask()
      await task.runTask()
      expect(toldFor(told, seeded.txid)).toHaveLength(1)
      expect(records(await readReq(ctx, seeded))).toHaveLength(2)
    }
  )

  test.each(WRITE_MODES)(
    'a winner that the stored list does not name is found by the inputs (%s)',
    async (_name, fenced) => {
      await setup(fenced)
      // The network named X, which is not mined. W, a third transaction, won.
      const X = makeTx([{ txid: 'cd'.repeat(32), vout: 0 }], [[1, 0x52]])
      const seeded = await seedDispute(ctx, user, { competingTxs: [X.id('hex')] })
      // U pays to the same script as S:0 and does not spend S:0.
      const U = makeTx([{ txid: 'ef'.repeat(32), vout: 0 }], [[5, 0x51]])
      const chain = newChain(2000, [seeded.S, seeded.T, seeded.W, X, U])
      chain.mined.set(seeded.winner, 1500).set(U.id('hex'), 1400).set(seeded.S.id('hex'), 1300)
      chain.history.set(seeded.S.outputs[0].lockingScript.toHex(), [
        { txid: seeded.S.id('hex'), height: 1300 },
        { txid: U.id('hex'), height: 1400 },
        { txid: seeded.winner, height: 1500 },
        { txid: seeded.txid }
      ])
      useChain(ctx, chain)

      await new TaskFinalizeDisputes(ctx.monitor).runTask()

      expect(toldFor(told, seeded.txid)).toEqual([
        expect.objectContaining({
          reason: 'doubleSpend',
          final: true,
          winnerTxid: seeded.winner,
          competingTxs: [seeded.winner, X.id('hex')]
        })
      ])
      expect(transactionDisputeFromReq(await readReq(ctx, seeded))).toEqual(toldFor(told, seeded.txid)[0])
    }
  )

  test('examines each stored competitor, also one late in a long list', async () => {
    await setup(true)
    const unmined = Array.from({ length: 20 }, (_, index) => (index + 1).toString(16).padStart(64, '0'))
    const seeded = await seedDispute(ctx, user)
    await ctx.activeStorage.updateProvenTxReq(seeded.reqId, {
      history: (await readReq(ctx, seeded)).history.replace(seeded.winner, [...unmined, seeded.winner].join(','))
    })
    const chain = newChain(2000, [seeded.S, seeded.T, seeded.W])
    chain.mined.set(seeded.winner, 1500)
    useChain(ctx, chain)

    await new TaskFinalizeDisputes(ctx.monitor).runTask()

    expect(toldFor(told, seeded.txid)).toEqual([expect.objectContaining({ final: true, winnerTxid: seeded.winner })])
  })

  test('an input with a long script history does not hide the winner at another input', async () => {
    await setup(true)
    const seeded = await seedDispute(ctx, user, { competingTxs: [], twoInputs: true })
    const R = otherSource()
    // Twelve mined transactions pay to the script of R:0. None spends an input of T.
    const others = Array.from({ length: 12 }, (_, index) =>
      makeTx([{ txid: 'ef'.repeat(32), vout: index }], [[5, 0x55]])
    )
    const chain = newChain(2000, [seeded.S, R, seeded.T, seeded.W, ...others])
    chain.mined.set(seeded.winner, 1500)
    chain.history.set(
      R.outputs[0].lockingScript.toHex(),
      others.map((tx, index) => ({ txid: tx.id('hex'), height: 1000 + index }))
    )
    chain.history.set(seeded.S.outputs[0].lockingScript.toHex(), [{ txid: seeded.winner, height: 1500 }])
    useChain(ctx, chain)

    await new TaskFinalizeDisputes(ctx.monitor).runTask()

    expect(toldFor(told, seeded.txid)).toEqual([expect.objectContaining({ final: true, winnerTxid: seeded.winner })])
  })

  test.each(WRITE_MODES)(
    'an invalid request with missing inputs and no stored competitor gets the verdict (%s)',
    async (_name, fenced) => {
      await setup(fenced)
      const seeded = await seedDispute(ctx, user, {
        status: 'invalid',
        reason: 'missingInputs',
        competingTxs: [],
        inputBEEF: true
      })
      const chain = newChain(2000, [seeded.T, seeded.W])
      chain.mined.set(seeded.winner, 1500)
      chain.history.set(seeded.S.outputs[0].lockingScript.toHex(), [{ txid: seeded.winner, height: 1500 }])
      useChain(ctx, chain)

      await new TaskFinalizeDisputes(ctx.monitor).runTask()

      const req = await readReq(ctx, seeded)
      expect(req.status).toBe('invalid')
      // The wallet proved that another transaction spent the input.
      expect(toldFor(told, seeded.txid)).toEqual([
        {
          txid: seeded.txid,
          reason: 'doubleSpend',
          source: 'arcSSE',
          statusCode: 466,
          competingTxs: [seeded.winner],
          final: true,
          winnerTxid: seeded.winner,
          when: expect.any(String)
        }
      ])
      expect(transactionDisputeFromReq(req)).toEqual(toldFor(told, seeded.txid)[0])
    }
  )

  test.each(WRITE_MODES)('a competitor that is mined under the depth gives no verdict (%s)', async (_name, fenced) => {
    await setup(fenced)
    const seeded = await seedDispute(ctx, user, { competingTxs: [] })
    const chain = newChain(2000, [seeded.S, seeded.T, seeded.W])
    chain.mined.set(seeded.winner, 1950)
    chain.history.set(seeded.S.outputs[0].lockingScript.toHex(), [{ txid: seeded.winner, height: 1950 }])
    const { getMerklePath } = useChain(ctx, chain)
    const task = new TaskFinalizeDisputes(ctx.monitor)

    await task.runTask()
    expect(toldFor(told, seeded.txid)).toEqual([])
    expect(records(await readReq(ctx, seeded))).toHaveLength(1)
    // The script history shows the block of W, so the task asks for no proof yet.
    expect(getMerklePath).not.toHaveBeenCalled()

    // A monitor with a lower depth takes the same competitor as immutable.
    const shallow = new Monitor({ ...ctx.monitor.options, disputeFinalDepth: 51 })
    const toldShallow = jest.spyOn(shallow, 'callOnTransactionDisputed').mockImplementation(() => {})
    await new TaskFinalizeDisputes(shallow).runTask()
    expect(toldFor(toldShallow, seeded.txid)).toEqual([
      expect.objectContaining({ final: true, winnerTxid: seeded.winner })
    ])
  })

  test('the depth is 100 blocks unless the Monitor option changes it', async () => {
    await setup(true)
    expect(ctx.monitor.disputeFinalDepth).toBe(100)
    expect(new Monitor({ ...ctx.monitor.options, disputeFinalDepth: 6 }).disputeFinalDepth).toBe(6)
    for (const disputeFinalDepth of [0, -1, 1.5, Number.NaN, '100' as unknown as number]) {
      expect(() => new Monitor({ ...ctx.monitor.options, disputeFinalDepth })).toThrow('disputeFinalDepth')
    }
  })

  test.each(WRITE_MODES)('a dispute with no proven spender of an input stays open (%s)', async (_name, fenced) => {
    await setup(fenced)
    // The network named D. D is mined deep, and it does not spend an input of T.
    const D = makeTx([{ txid: 'cd'.repeat(32), vout: 0 }], [[1, 0x52]])
    // Y has the bytes of W but another txid is asked for it: bytes that do not hash to the txid.
    const forgedTxid = '77'.repeat(32)
    const seeded = await seedDispute(ctx, user, { competingTxs: [D.id('hex'), forgedTxid] })
    const chain = newChain(5000, [seeded.S, seeded.T, D])
    chain.txs.set(forgedTxid, seeded.W)
    chain.mined.set(D.id('hex'), 1000).set(forgedTxid, 1000)
    chain.history.set(seeded.S.outputs[0].lockingScript.toHex(), [{ txid: seeded.S.id('hex'), height: 900 }])
    useChain(ctx, chain)
    const task = new TaskFinalizeDisputes(ctx.monitor)

    await task.runTask()
    expect(toldFor(told, seeded.txid)).toEqual([])

    // W spends the input and a service claims a deep block, but the chain
    // tracker of the wallet does not authenticate the proof.
    chain.txs.set(seeded.winner, seeded.W)
    chain.mined.set(seeded.winner, 1000)
    chain.history.set(seeded.S.outputs[0].lockingScript.toHex(), [{ txid: seeded.winner, height: 1000 }])
    chain.validRoots = false
    await task.runTask()
    expect(toldFor(told, seeded.txid)).toEqual([])
    expect(records(await readReq(ctx, seeded))).toHaveLength(1)
    expect(transactionDisputeFromReq(await readReq(ctx, seeded))).not.toHaveProperty('final')
  })

  test.each(WRITE_MODES)(
    'a mined transaction of the wallet gets no final verdict, and its proof restores it (%s)',
    async (_name, fenced) => {
      await setup(fenced)
      const seeded = await seedDispute(ctx, user)
      const chain = newChain(2000, [seeded.S, seeded.T, seeded.W])
      // A service reports both transactions as mined. The wallet's own is the one with a valid proof.
      chain.mined.set(seeded.winner, 1500).set(seeded.txid, 1500)
      chain.ownMined.add(seeded.txid)
      useChain(ctx, chain)

      await new TaskFinalizeDisputes(ctx.monitor).runTask()
      expect(toldFor(told, seeded.txid)).toEqual([])
      expect(hasFinalDispute(await readReq(ctx, seeded))).toBe(false)

      await new TaskReviewDoubleSpends(ctx.monitor, 0, 100, 0, 0).runTask()
      expect((await readReq(ctx, seeded)).status).toBe('unfail')
      await new TaskUnFail(ctx.monitor).runTask()

      const req = await readReq(ctx, seeded)
      expect(req.status).toBe('unmined')
      expect(transactionDisputeFromReq(req)).toBeUndefined()
      expect(toldFor(told, seeded.txid)).toEqual([])
    }
  )

  test.each(WRITE_MODES)(
    'polling alone restores a final request when a valid proof becomes available after a failed review (%s)',
    async (_name, fenced) => {
      await setup(fenced)
      const seeded = await seedDispute(ctx, user, { source: 'reconcile' })
      const post = jest.spyOn(ctx.monitor.services, 'postBeef').mockResolvedValue([])
      const chain = newChain(1598, [seeded.S, seeded.T, seeded.W])
      chain.mined.set(seeded.winner, 1500)
      useChain(ctx, chain)
      await new TaskFinalizeDisputes(ctx.monitor).runTask()
      expect(toldFor(told, seeded.txid)).toHaveLength(0)
      chain.tip++
      await new TaskFinalizeDisputes(ctx.monitor).runTask()
      expect(toldFor(told, seeded.txid)).toHaveLength(1)
      const review = new TaskReviewDoubleSpends(ctx.monitor, 0, 100, 0, 0)

      // A service that only knows the transaction does not start a review of a final request.
      const status = jest.spyOn(ctx.monitor.services, 'getStatusForTxids')
      status.mockImplementation(async txids => ({
        name: 'test',
        status: 'success',
        results: txids.map(txid => ({ txid, status: 'known' as const, depth: 0 }))
      }))
      await review.runTask()
      expect((await readReq(ctx, seeded)).status).toBe('doubleSpend')

      // A service reports it as mined, with no valid proof: the review ends
      // with the final verdict in place, and the monitor does not report again.
      chain.ownMined.add(seeded.txid)
      useChain(ctx, chain)
      await review.runTask()
      expect((await readReq(ctx, seeded)).status).toBe('unfail')
      expect(hasFinalDispute(await readReq(ctx, seeded))).toBe(true)
      await new TaskUnFail(ctx.monitor).runTask()
      let req = await readReq(ctx, seeded)
      expect(req.status).toBe('invalid')
      expect(transactionDisputeFromReq(req)).toMatchObject({ final: true, winnerTxid: seeded.winner })
      expect(toldFor(told, seeded.txid)).toHaveLength(1)
      const rejectedHistory = req.history
      // A status that no longer mentions our txid must leave the verdict alone.
      chain.ownMined.clear()
      expect(JSON.parse(await new TaskFinalizeDisputes(ctx.monitor).runTask()).finals).toEqual([])
      chain.ownMined.add(seeded.txid)
      await new TaskFinalizeDisputes(ctx.monitor).runTask()
      expect((await readReq(ctx, seeded)).history).toEqual(rejectedHistory)
      expect(toldFor(told, seeded.txid)).toHaveLength(1)

      // A stale root cannot replace the verdict or trigger another alert.
      chain.mined.set(seeded.txid, 1590)
      chain.validRoots = false
      await new TaskFinalizeDisputes(ctx.monitor).runTask()
      expect((await readReq(ctx, seeded)).status).toBe('invalid')
      expect(toldFor(told, seeded.txid)).toHaveLength(1)
      expect((await readReq(ctx, seeded)).history).toEqual(rejectedHistory)
      // A valid proof of the wallet's transaction wins without a push or
      // an operator changing the status to initiate another review.
      chain.validRoots = true
      await new TaskFinalizeDisputes(ctx.monitor).runTask()
      req = await readReq(ctx, seeded)
      expect(req.status).toBe('unmined')
      const [tx] = await ctx.activeStorage.findTransactions({ partial: { txid: seeded.txid } })
      expect(tx.status).toBe('unproven')
      expect(hasFinalDispute(req)).toBe(false)
      expect(transactionDisputeFromReq(req)).toBeUndefined()

      // Complete normal proof polling and verify the customer's action,
      // not just the monitor's request, reaches its terminal state once.
      const proven = jest.spyOn(ctx.monitor, 'callOnProvenTransaction')
      ctx.monitor.lastNewHeader = proofHeader('ab'.repeat(32), chain.tip)
      const check = new TaskCheckForProofs(ctx.monitor)
      await check.runTask()
      await new TaskFinalizeDisputes(ctx.monitor).runTask()
      await check.runTask()
      expect((await readReq(ctx, seeded)).status).toBe('completed')
      const [completed] = await ctx.activeStorage.findTransactions({ partial: { txid: seeded.txid } })
      expect(completed.status).toBe('completed')
      expect(post).not.toHaveBeenCalled()
      expect(proven).toHaveBeenCalledTimes(1)
      expect(proven).toHaveBeenCalledWith(expect.objectContaining({ txid: seeded.txid, blockHeight: 1590 }))
      expect(toldFor(told, seeded.txid)).toHaveLength(1)
    }
  )

  test.each(WRITE_MODES)(
    'a failed proof lookup for an invalid request does not starve a later dispute (%s)',
    async (_name, fenced) => {
      await setup(fenced)
      const first = await seedDispute(ctx, user, { tag: 0x53, status: 'invalid', reason: 'missingInputs' })
      const second = await seedDispute(ctx, user, { tag: 0x54 })
      const chain = newChain(2000, [first.S, first.T, first.W, second.S, second.T, second.W])
      chain.ownMined.add(first.txid)
      chain.mined.set(first.txid, 1999).set(second.winner, 1500)
      const { getMerklePath } = useChain(ctx, chain)
      getMerklePath.mockRejectedValueOnce(new Error('offline'))
      const previous = await readReq(ctx, first)
      const task = new TaskFinalizeDisputes(ctx.monitor)
      expect(JSON.parse(await task.runTask()).finals).toEqual([second.txid])
      expect(await readReq(ctx, first)).toMatchObject({ status: 'invalid', history: previous.history })
      expect(toldFor(told, first.txid)).toEqual([])
      await task.runTask()
      expect((await readReq(ctx, first)).status).toBe('unmined')
      expect(toldFor(told, second.txid)).toHaveLength(1)
    }
  )

  test('defers valid proof recovery if the captured primary changes and returns during the lookup', async () => {
    await setup(true)
    const seeded = await seedDispute(ctx, user, { status: 'invalid', reason: 'missingInputs', source: 'reconcile' })
    const chain = newChain(2000, [seeded.S, seeded.T, seeded.W])
    chain.mined.set(seeded.winner, 1500)
    const { getMerklePath } = useChain(ctx, chain)
    const task = new TaskFinalizeDisputes(ctx.monitor)
    await task.runTask()
    const rejected = await readReq(ctx, seeded)
    expect(hasFinalDispute(rejected)).toBe(true)

    chain.ownMined.add(seeded.txid)
    chain.mined.set(seeded.txid, 1999)
    const proof = getMerklePath.getMockImplementation()!
    getMerklePath.mockImplementationOnce(async (txid: string) => {
      const identity = ctx.activeStorage.getSettings().storageIdentityKey
      await ctx.activeStorage.updateUser(user.userId, { activeStorage: 'away' })
      await ctx.activeStorage.updateUser(user.userId, { activeStorage: identity })
      return await proof(txid)
    })

    expect(JSON.parse(await task.runTask()).log).toContain('deferred to its current primary')
    expect(await readReq(ctx, seeded)).toMatchObject({ status: 'invalid', history: rejected.history })
    const [tx] = await ctx.activeStorage.findTransactions({ partial: { txid: seeded.txid } })
    expect(tx.status).toBe('failed')
    await task.runTask()
    expect((await readReq(ctx, seeded)).status).toBe('unmined')
    expect(toldFor(told, seeded.txid)).toHaveLength(1)
  })

  test.each(WRITE_MODES)(
    'reports each verdict once when the run fails after a durable write (%s)',
    async (_name, fenced) => {
      await setup(fenced)
      const first = await seedDispute(ctx, user, { tag: 0x53 })
      const second = await seedDispute(ctx, user, { tag: 0x54 })
      const chain = newChain(2000, [first.S, first.T, first.W, second.S, second.T, second.W])
      chain.mined.set(first.winner, 1500).set(second.winner, 1500)
      useChain(ctx, chain)
      const task = new TaskFinalizeDisputes(ctx.monitor)

      // The verdict of the first request is durable and reported. Then the
      // storage fails while the task reads the second request.
      const findWinner = (task as any).findWinner.bind(task)
      jest.spyOn(task as any, 'findWinner').mockImplementation(async (...args: any[]) => {
        if (args[0].txid === second.txid) throw new Error('storage failed')
        return await findWinner(...args)
      })
      await expect(task.runTask()).rejects.toThrow('storage failed')
      expect(toldFor(told, first.txid)).toHaveLength(1)
      expect(toldFor(told, second.txid)).toHaveLength(0)
      expect(hasFinalDispute(await readReq(ctx, first))).toBe(true)
      ;(task as any).findWinner = findWinner

      // The failed run wrote no checkpoint, so the next run reads the same requests.
      const log = JSON.parse(await task.runTask())
      expect(log.finals).toEqual([second.txid])
      await task.runTask()
      expect(toldFor(told, first.txid)).toHaveLength(1)
      expect(toldFor(told, second.txid)).toHaveLength(1)
      expect(records(await readReq(ctx, first))).toHaveLength(2)
      expect(records(await readReq(ctx, second))).toHaveLength(2)
    }
  )

  test.each(WRITE_MODES)(
    'two runs that find the same winner write and report one verdict (%s)',
    async (_name, fenced) => {
      await setup(fenced)
      const seeded = await seedDispute(ctx, user)
      const chain = newChain(2000, [seeded.S, seeded.T, seeded.W])
      chain.mined.set(seeded.winner, 1500)
      const { getMerklePath } = useChain(ctx, chain)
      // A second monitor completes its run while the first asks the services.
      const proof = getMerklePath.getMockImplementation()!
      let raced = false
      getMerklePath.mockImplementation(async (txid: string) => {
        if (!raced) {
          raced = true
          await new TaskFinalizeDisputes(ctx.monitor).runTask()
        }
        return await proof(txid)
      })

      const log = JSON.parse(await new TaskFinalizeDisputes(ctx.monitor).runTask())

      expect(raced).toBe(true)
      expect(log.finals).toEqual([])
      expect(toldFor(told, seeded.txid)).toHaveLength(1)
      expect(records(await readReq(ctx, seeded))).toHaveLength(2)
    }
  )

  test.each(WRITE_MODES)(
    'writes no verdict for a request that left the dispute before the write (%s)',
    async (_name, fenced) => {
      await setup(fenced)
      const seeded = await seedDispute(ctx, user)
      const chain = newChain(2000, [seeded.S, seeded.T, seeded.W])
      chain.mined.set(seeded.winner, 1500)
      const { getMerklePath } = useChain(ctx, chain)
      // The double spend review takes the request while the task asks the services.
      const proof = getMerklePath.getMockImplementation()!
      getMerklePath.mockImplementation(async (txid: string) => {
        await ctx.activeStorage.updateProvenTxReq(seeded.reqId, { status: 'unfail' })
        return await proof(txid)
      })

      const log = JSON.parse(await new TaskFinalizeDisputes(ctx.monitor).runTask())

      expect(log.finals).toEqual([])
      expect(toldFor(told, seeded.txid)).toEqual([])
      const req = await readReq(ctx, seeded)
      expect(req.status).toBe('unfail')
      expect(records(req)).toHaveLength(1)
    }
  )
})
