import { Monitor } from '../../src/monitor/Monitor'
import { LockingScript, Script, Transaction } from '@bsv/sdk'
import { _tu, setLogging } from '../utils/TestUtilsWalletStorage'
import { StorageProvider, WalletStorageManager } from '../../src/index.all'
import { TaskBsvBroadcasterSSE } from '../../src/monitor/tasks/TaskArcSSE'
import { TaskReconcilePendingTransactions } from '../../src/monitor/tasks/TaskReconcilePendingTransactions'
import { failPendingDescendants } from '../../src/storage/methods/reconcileFailedTransactionInputs'
import { transactionDisputeFromReq } from '../../src/monitor/transactionDispute'
import { TRANSACTION_DISPUTE_NOTE } from '../../src/utility/transactionDisputeRecord'
import { specOpFailedActions, TransactionDispute } from '../../src/sdk/types'
import { WERR_NOT_ACTIVE } from '../../src/sdk/WERR_errors'
import { StorageReqWrite } from '../../src/storage/StorageReqWrite'
import { Wallet } from '../../src/Wallet'
import type { TableOutput, TableTransaction, TableUser } from '../../src/storage/schema/tables'

setLogging(false)

/**
 * The jam seen on a phone wallet (bsv-browser, Arcade broadcaster):
 *
 * - M, a move, is mined. Its change M:1 (3,253) is unspent on chain.
 * - R, a retry, spends a head H:0 that M already spent, plus M:1. Arcade
 *   answers RECEIVED (202), so the wallet records R as unproven, then rejects
 *   it: REJECTED 466, "UTXO_SPENT (70): ... H:0 utxo already spent by tx M".
 * - C, a later action, is funded by M:0, F:0 (8,404) and R's change R:1.
 *   Arcade rejects it too: "parent rejected".
 *
 * The chain holds M:1 + F:0 = 11,657 of this wallet's change. The wallet,
 * holding R and C as unproven, shows C's change, 6,654.
 */

class FakeEventSource {
  static instances: FakeEventSource[] = []
  private readonly listeners: Record<string, Array<(e: any) => void>> = {}

  constructor(
    public url: string,
    public opts: any
  ) {
    FakeEventSource.instances.push(this)
  }

  addEventListener(type: string, fn: (e: any) => void): void {
    ;(this.listeners[type] ??= []).push(fn)
  }

  emit(type: string, event: any = {}): void {
    for (const fn of this.listeners[type] ?? []) fn(event)
  }

  close(): void {}
}

function p2pkh(): LockingScript {
  return LockingScript.fromHex('76a914' + '00'.repeat(20) + '88ac')
}

function makeTx(inputs: Array<{ txid: string; vout: number }>, outputs: number[]): Transaction {
  const tx = new Transaction()
  for (const input of inputs) {
    tx.addInput({
      sourceTXID: input.txid,
      sourceOutputIndex: input.vout,
      unlockingScript: new Script(),
      sequence: 0xffffffff
    })
  }
  for (const satoshis of outputs) tx.addOutput({ satoshis, lockingScript: p2pkh() })
  return tx
}

interface Jam {
  storage: StorageProvider
  manager: WalletStorageManager
  user: TableUser
  txids: { M: string; F: string; R: string; C: string; H: string }
  rows: { R: TableTransaction; C: TableTransaction }
  outputs: Record<'M0' | 'M1' | 'F0' | 'R0' | 'R1' | 'C0' | 'C1', TableOutput>
}

async function seedJam(reqCreatedAt: Date): Promise<Jam> {
  const storage = await _tu.createFreshSQLiteStorage({
    databasePrefix: 'rejectedAfterReceived',
    migrationName: 'rejectedAfterReceived'
  })
  const user = await _tu.insertTestUser(storage)
  const basket = await _tu.insertTestOutputBasket(storage, user, { name: 'default' })

  const H = 'aa'.repeat(32) // the stale head, spent on chain by M; never this wallet's
  const txM = makeTx([{ txid: H, vout: 0 }], [1, 3253])
  const txF = makeTx([{ txid: 'bb'.repeat(32), vout: 0 }], [8404])
  const M = txM.id('hex')
  const F = txF.id('hex')
  const txR = makeTx(
    [
      { txid: H, vout: 0 },
      { txid: M, vout: 1 }
    ],
    [1, 759]
  )
  const R = txR.id('hex')
  const txC = makeTx(
    [
      { txid: M, vout: 0 },
      { txid: F, vout: 0 },
      { txid: R, vout: 1 }
    ],
    [1, 6654]
  )
  const C = txC.id('hex')

  const insertTx = async (
    txid: string,
    tx: Transaction,
    status: TableTransaction['status']
  ): Promise<TableTransaction> =>
    (await _tu.insertTestTransaction(storage, user, false, { txid, status, rawTx: tx.toBinary(), satoshis: 0 })).tx
  const rowM = await insertTx(M, txM, 'unproven')
  const rowF = await insertTx(F, txF, 'unproven')
  const rowR = await insertTx(R, txR, 'unproven')
  const rowC = await insertTx(C, txC, 'unproven')

  const insertOutput = async (
    row: TableTransaction,
    vout: number,
    satoshis: number,
    change: boolean,
    spentBy?: TableTransaction
  ): Promise<TableOutput> =>
    await _tu.insertTestOutput(storage, row, vout, satoshis, change ? basket : undefined, false, {
      txid: row.txid,
      change,
      type: 'P2PKH',
      spendable: spentBy == null,
      spentBy: spentBy?.transactionId
    })
  const outputs = {
    M0: await insertOutput(rowM, 0, 1, false, rowC),
    M1: await insertOutput(rowM, 1, 3253, true, rowR),
    F0: await insertOutput(rowF, 0, 8404, true, rowC),
    R0: await insertOutput(rowR, 0, 1, false),
    R1: await insertOutput(rowR, 1, 759, true, rowC),
    C0: await insertOutput(rowC, 0, 1, false),
    C1: await insertOutput(rowC, 1, 6654, true)
  }

  // Arcade's RECEIVED 202 was aggregated as success: both requests unmined.
  for (const [txid, tx, row] of [
    [R, txR, rowR],
    [C, txC, rowC]
  ] as const) {
    await storage.insertProvenTxReq({
      created_at: reqCreatedAt,
      updated_at: reqCreatedAt,
      provenTxReqId: 0,
      txid,
      status: 'unmined',
      attempts: 0,
      notified: false,
      history: '{}',
      notify: JSON.stringify({ transactionIds: [row.transactionId] }),
      rawTx: tx.toBinary()
    })
  }

  const manager = new WalletStorageManager(user.identityKey, storage)
  await manager.makeAvailable()
  return { storage, manager, user, txids: { M, F, R, C, H }, rows: { R: rowR, C: rowC }, outputs }
}

async function changeBalance(jam: Jam): Promise<number> {
  const outputs = await jam.storage.findOutputs({ partial: { userId: jam.user.userId, change: true, spendable: true } })
  return outputs.reduce((sum, o) => sum + o.satoshis, 0)
}

async function output(jam: Jam, o: TableOutput): Promise<TableOutput> {
  return (await jam.storage.findOutputs({ partial: { outputId: o.outputId } }))[0]
}

async function txStatus(jam: Jam, row: TableTransaction): Promise<string> {
  return (await jam.storage.findTransactions({ partial: { transactionId: row.transactionId }, noRawTx: true }))[0]
    .status
}

async function reqStatus(jam: Jam, txid: string): Promise<string> {
  return (await jam.storage.findProvenTxReqs({ partial: { txid } }))[0].status
}

function utxoSpent(jam: Jam): string {
  return (
    `UTXO_SPENT (70): [ProcessTransaction][${jam.txids.R}] UTXO_SPENT: ` +
    `${jam.txids.H}:0 utxo already spent by tx ${jam.txids.M}[0]`
  )
}

async function expectChainState(jam: Jam): Promise<void> {
  // The rejected retry and the action funded from its change are both failed.
  expect(await txStatus(jam, jam.rows.R)).toBe('failed')
  expect(await reqStatus(jam, jam.txids.R)).toBe('doubleSpend')
  expect(await txStatus(jam, jam.rows.C)).toBe('failed')
  expect(await reqStatus(jam, jam.txids.C)).toBe('invalid')

  // Their inputs that are still unspent on chain return to the wallet.
  expect(await output(jam, jam.outputs.M1)).toMatchObject({ spendable: true, spentBy: undefined })
  expect(await output(jam, jam.outputs.M0)).toMatchObject({ spendable: true, spentBy: undefined })
  expect(await output(jam, jam.outputs.F0)).toMatchObject({ spendable: true, spentBy: undefined })

  // Outputs of dead transactions are never offered.
  for (const dead of [jam.outputs.R0, jam.outputs.R1, jam.outputs.C0, jam.outputs.C1]) {
    expect((await output(jam, dead)).spendable).toBe(false)
  }

  // The balance reads the chain: M:1 + F:0.
  expect(await changeBalance(jam)).toBe(3253 + 8404)
}

/**
 * Add D, a pending transaction that spends C. With R rejected, C fails because
 * of R, and D fails because of C: R is not a parent of D.
 */
async function addGrandchild(jam: Jam, reqCreatedAt: Date): Promise<string> {
  const txD = makeTx([{ txid: jam.txids.C, vout: 1 }], [6000])
  const D = txD.id('hex')
  const rowD = (
    await _tu.insertTestTransaction(jam.storage, jam.user, false, {
      txid: D,
      status: 'unproven',
      rawTx: txD.toBinary(),
      satoshis: 0
    })
  ).tx
  await jam.storage.insertProvenTxReq({
    created_at: reqCreatedAt,
    updated_at: reqCreatedAt,
    provenTxReqId: 0,
    txid: D,
    status: 'unmined',
    attempts: 0,
    notified: false,
    history: '{}',
    notify: JSON.stringify({ transactionIds: [rowD.transactionId] }),
    rawTx: txD.toBinary()
  })
  return D
}

/**
 * The dispute the application is told of, the dispute a later read of storage
 * returns, and the wallet query must be equal, field for field, for R, for C,
 * and for a grandchild when the test added one.
 */
async function expectDisputes(
  jam: Jam,
  monitor: any,
  source: 'arcSSE' | 'reconcile',
  grandchild?: string
): Promise<void> {
  const { R, C, M } = jam.txids
  const txids = grandchild == null ? [R, C] : [R, C, grandchild]
  const told: TransactionDispute[] = monitor.callOnTransactionDisputed.mock.calls.map((call: any[]) => call[0])
  expect(told.map(dispute => dispute.txid)).toEqual(txids)

  expect(told[0]).toMatchObject({ reason: 'doubleSpend', source, statusCode: 466, competingTxs: [M] })
  // A descendant names the failed transaction that it spends directly.
  expect(told[1]).toEqual({
    txid: C,
    reason: 'ancestorFailed',
    source: 'storage',
    competingTxs: [],
    ancestorTxid: R,
    when: told[1].when
  })
  if (grandchild != null) {
    expect(told[2]).toEqual({
      txid: grandchild,
      reason: 'ancestorFailed',
      source: 'storage',
      competingTxs: [],
      ancestorTxid: C,
      when: told[2].when
    })
  }

  const reqs = await jam.manager.findProvenTxReqs({ partial: {}, txids })
  const stored = txids.map(txid => transactionDisputeFromReq(reqs.find(req => req.txid === txid)!))
  expect(stored).toEqual(told)

  // Each verdict wrote one dispute record, and the record is what the reader
  // returns: `when` is the time of the record. Without the record, the reader
  // of older requests rebuilds the same dispute from the other notes.
  for (const [index, txid] of txids.entries()) {
    const req = reqs.find(candidate => candidate.txid === txid)!
    const notes: Array<{ what: string; when?: string }> = JSON.parse(req.history).notes
    const records = notes.filter(note => note.what === TRANSACTION_DISPUTE_NOTE)
    expect(records).toHaveLength(1)
    expect(records[0].when).toBe(told[index].when)
    const older = { ...req, history: JSON.stringify({ notes: notes.filter(note => !records.includes(note)) }) }
    expect(transactionDisputeFromReq(older)).toEqual({ ...told[index], when: expect.any(String) })
  }

  const wallet: any = {
    storage: jam.manager,
    listFailedActions: async (args: { limit: number; offset: number }) =>
      await jam.manager.listActions({
        ...args,
        labels: [specOpFailedActions],
        labelQueryMode: 'any',
        includeLabels: false,
        includeInputs: false,
        includeInputSourceLockingScripts: false,
        includeInputUnlockingScripts: false,
        includeOutputs: false,
        includeOutputLockingScripts: false,
        seekPermission: false
      } as any)
  }
  const listed = await Wallet.prototype.listTransactionDisputes.call(wallet)
  expect(listed.totalFailedActions).toBe(txids.length)
  // Newest first: the reverse of the order in which the actions were created.
  expect(listed.disputes).toEqual([...told].reverse())
}

/**
 * After R is durably terminal, make the next scan for pending requests fail as
 * it does when the storage profile is no longer the primary.
 */
function failScanAfterTerminal(jam: Jam): void {
  const original = jam.storage.findProvenTxReqs.bind(jam.storage)
  jest.spyOn(jam.storage, 'findProvenTxReqs').mockImplementation(async args => {
    if (args.status != null && args.trx == null) {
      const r = (await original({ partial: { txid: jam.txids.R } }))[0]
      if (r.status === 'doubleSpend') throw new WERR_NOT_ACTIVE('profile is not the primary')
    }
    return await original(args)
  })
}

describe('a REJECTED answer after RECEIVED', () => {
  jest.setTimeout(60_000)

  let jam: Jam | undefined

  afterEach(async () => {
    jest.restoreAllMocks()
    await jam?.storage.destroy()
    jam = undefined
  })

  test('the seeded store is the jam: 6,654 shown', async () => {
    jam = await seedJam(new Date())
    expect(await changeBalance(jam)).toBe(6654)
  })

  test("Arcade's REJECTED event fails the action, releases its inputs, and fails every action funded from its change", async () => {
    jam = await seedJam(new Date())
    FakeEventSource.instances = []
    const monitor: any = {
      options: { callbackToken: 'token', EventSourceClass: FakeEventSource },
      services: { options: { arcadeUrl: 'https://arcade.example' } },
      storage: jam.manager,
      logEvent: jest.fn(async () => {}),
      callOnTransactionStatusChanged: jest.fn(),
      callOnTransactionDisputed: jest.fn(),
      reportDisputedReq: Monitor.prototype.reportDisputedReq,
      reportFailedDescendants: Monitor.prototype.reportFailedDescendants
    }
    const task = new TaskBsvBroadcasterSSE(monitor)
    await task.asyncSetup()

    FakeEventSource.instances[0].emit('status', {
      data: JSON.stringify({
        txid: jam.txids.R,
        txStatus: 'REJECTED',
        timestamp: '2026-10-14T17:44:39Z',
        status: 466,
        extraInfo: utxoSpent(jam)
      })
    })
    await task.runTask()

    await expectChainState(jam)
    expect(monitor.callOnTransactionStatusChanged).toHaveBeenCalledWith(jam.txids.C, 'REJECTED')
    await expectDisputes(jam, monitor, 'arcSSE')
  })

  test("the reconcile poll's terminal verdict does the same when the event was missed", async () => {
    jam = await seedJam(new Date(Date.now() - 2 * 60 * 60 * 1000))
    const { R, C } = jam.txids
    const monitor: any = {
      storage: jam.manager,
      services: {
        getStatusForTxids: jest.fn(async () => ({
          name: 'Arcade',
          status: 'success',
          results: [
            {
              txid: R,
              status: 'unknown',
              depth: undefined,
              providerStatus: 'REJECTED',
              terminal: true,
              inputConflict: true,
              statusCode: 466,
              description: utxoSpent(jam),
              competingTxs: []
            },
            { txid: C, status: 'unknown', depth: undefined, providerStatus: 'REJECTED' }
          ]
        }))
      },
      callOnTransactionStatusChanged: jest.fn(),
      callOnTransactionDisputed: jest.fn(),
      reportDisputedReq: Monitor.prototype.reportDisputedReq,
      reportFailedDescendants: Monitor.prototype.reportFailedDescendants
    }
    const task = new TaskReconcilePendingTransactions(monitor, 0, 100, 60, 1)

    await task.runTask()

    await expectChainState(jam)
    await expectDisputes(jam, monitor, 'reconcile')
  })

  test('a rejection that names no input of the action still quarantines every local input', async () => {
    jam = await seedJam(new Date())
    FakeEventSource.instances = []
    const monitor: any = {
      options: { callbackToken: 'token', EventSourceClass: FakeEventSource },
      services: { options: { arcadeUrl: 'https://arcade.example' } },
      storage: jam.manager,
      logEvent: jest.fn(async () => {}),
      callOnTransactionStatusChanged: jest.fn(),
      callOnTransactionDisputed: jest.fn(),
      reportDisputedReq: Monitor.prototype.reportDisputedReq,
      reportFailedDescendants: Monitor.prototype.reportFailedDescendants
    }
    const task = new TaskBsvBroadcasterSSE(monitor)
    await task.asyncSetup()

    FakeEventSource.instances[0].emit('status', {
      data: JSON.stringify({ txid: jam.txids.R, txStatus: 'DOUBLE_SPEND_ATTEMPTED', timestamp: '' })
    })
    await task.runTask()

    expect(await reqStatus(jam, jam.txids.R)).toBe('doubleSpend')
    expect((await output(jam, jam.outputs.M1)).spendable).toBe(false)
  })

  test('the cascade finds a descendant by txid and leaves completed transactions and unparseable requests alone', async () => {
    jam = await seedJam(new Date())
    const { storage } = jam
    // C's request lists no transaction ids, and C is already completed locally.
    const reqC = (await storage.findProvenTxReqs({ partial: { txid: jam.txids.C } }))[0]
    await storage.updateProvenTxReq(reqC.provenTxReqId, { notify: '{}' })
    await storage.updateTransaction(jam.rows.C.transactionId, { status: 'completed' })
    // A pending request whose raw transaction does not parse spends nothing.
    const unparseable = 'cc'.repeat(32)
    await storage.insertProvenTxReq({
      created_at: new Date(),
      updated_at: new Date(),
      provenTxReqId: 0,
      txid: unparseable,
      status: 'unmined',
      attempts: 0,
      notified: false,
      history: '{}',
      notify: '{}',
      rawTx: [0xff]
    })

    expect(await failPendingDescendants([jam.txids.R], storage)).toEqual([jam.txids.C])

    expect(await reqStatus(jam, jam.txids.C)).toBe('invalid')
    expect(await txStatus(jam, jam.rows.C)).toBe('completed')
    expect(await reqStatus(jam, unparseable)).toBe('unmined')
  })

  function sseMonitor(storage: WalletStorageManager): any {
    return {
      options: { callbackToken: 'token', EventSourceClass: FakeEventSource },
      services: { options: { arcadeUrl: 'https://arcade.example' } },
      storage,
      logEvent: jest.fn(async () => {}),
      callOnTransactionStatusChanged: jest.fn(),
      callOnTransactionDisputed: jest.fn(),
      reportDisputedReq: Monitor.prototype.reportDisputedReq,
      reportFailedDescendants: Monitor.prototype.reportFailedDescendants
    }
  }

  function reconcileMonitor(jam: Jam, pending: string[]): any {
    return {
      storage: jam.manager,
      services: {
        getStatusForTxids: jest.fn(async () => ({
          name: 'Arcade',
          status: 'success',
          results: [
            {
              txid: jam.txids.R,
              status: 'unknown',
              depth: undefined,
              providerStatus: 'REJECTED',
              terminal: true,
              inputConflict: true,
              statusCode: 466,
              description: utxoSpent(jam),
              competingTxs: []
            },
            ...pending.map(txid => ({ txid, status: 'unknown', depth: undefined, providerStatus: 'REJECTED' }))
          ]
        }))
      },
      callOnTransactionStatusChanged: jest.fn(),
      callOnTransactionDisputed: jest.fn(),
      reportDisputedReq: Monitor.prototype.reportDisputedReq,
      reportFailedDescendants: Monitor.prototype.reportFailedDescendants
    }
  }

  function emitRejected(jam: Jam): void {
    FakeEventSource.instances[0].emit('status', {
      data: JSON.stringify({
        txid: jam.txids.R,
        txStatus: 'REJECTED',
        timestamp: '2026-10-14T17:44:39Z',
        status: 466,
        extraInfo: utxoSpent(jam)
      })
    })
  }

  // A Knex storage commits each request on its own (fenced). Other storages,
  // such as IndexedDB, write the whole rejection in one storage transaction.
  const WRITE_MODES = [
    ['fenced writes', true],
    ['one storage transaction', false]
  ] as const

  function useWriteMode(jam: Jam, fenced: boolean): void {
    if (!fenced) jest.spyOn(jam.storage, 'supportsPrimaryWriteFences').mockResolvedValue(false)
  }

  test.each(WRITE_MODES)('the SSE event reports a grandchild with its direct parent (%s)', async (_name, fenced) => {
    jam = await seedJam(new Date())
    useWriteMode(jam, fenced)
    const D = await addGrandchild(jam, new Date())
    FakeEventSource.instances = []
    const monitor = sseMonitor(jam.manager)
    const task = new TaskBsvBroadcasterSSE(monitor)
    await task.asyncSetup()

    emitRejected(jam)
    await task.runTask()

    expect(await reqStatus(jam, D)).toBe('invalid')
    await expectDisputes(jam, monitor, 'arcSSE', D)
  })

  test.each(WRITE_MODES)(
    'the reconcile poll reports a grandchild with its direct parent (%s)',
    async (_name, fenced) => {
      const aged = new Date(Date.now() - 2 * 60 * 60 * 1000)
      jam = await seedJam(aged)
      useWriteMode(jam, fenced)
      const D = await addGrandchild(jam, aged)
      const monitor = reconcileMonitor(jam, [jam.txids.C, D])
      const task = new TaskReconcilePendingTransactions(monitor, 0, 100, 60, 1)

      await task.runTask()

      expect(await reqStatus(jam, D)).toBe('invalid')
      await expectDisputes(jam, monitor, 'reconcile', D)
    }
  )

  test('the SSE event reports the dispute once when a step after the terminal write fails', async () => {
    jam = await seedJam(new Date())
    expect(await jam.storage.supportsPrimaryWriteFences()).toBe(true)
    FakeEventSource.instances = []
    const monitor = sseMonitor(jam.manager)
    const task = new TaskBsvBroadcasterSSE(monitor)
    await task.asyncSetup()
    failScanAfterTerminal(jam)

    emitRejected(jam)
    await task.runTask()
    jest.restoreAllMocks()

    expect(await reqStatus(jam, jam.txids.R)).toBe('doubleSpend')
    // The cascade did not run: the injected failure stopped the task after the terminal write.
    expect(await reqStatus(jam, jam.txids.C)).toBe('unmined')
    expect(monitor.callOnTransactionDisputed).toHaveBeenCalledTimes(1)
    expect(monitor.callOnTransactionDisputed).toHaveBeenCalledWith(
      expect.objectContaining({ txid: jam.txids.R, reason: 'doubleSpend', competingTxs: [jam.txids.M] })
    )

    // The request is terminal now, so a repeated event reports nothing more.
    emitRejected(jam)
    await task.runTask()
    expect(monitor.callOnTransactionDisputed).toHaveBeenCalledTimes(1)
  })

  test('the reconcile poll reports the dispute once when a step after the terminal write fails', async () => {
    jam = await seedJam(new Date(Date.now() - 2 * 60 * 60 * 1000))
    expect(await jam.storage.supportsPrimaryWriteFences()).toBe(true)
    const monitor = reconcileMonitor(jam, [jam.txids.C])
    const task = new TaskReconcilePendingTransactions(monitor, 0, 100, 60, 1)
    failScanAfterTerminal(jam)

    await task.runTask().catch(() => {})
    jest.restoreAllMocks()

    expect(await reqStatus(jam, jam.txids.R)).toBe('doubleSpend')
    expect(await reqStatus(jam, jam.txids.C)).toBe('unmined')
    const told = monitor.callOnTransactionDisputed.mock.calls.map((call: any[]) => call[0].txid)
    expect(told.filter((txid: string) => txid === jam!.txids.R)).toEqual([jam.txids.R])
  })

  /** Make the step that marks the action failed throw, as it does when the profile is no longer the primary. */
  function failMarkFailed(): void {
    jest.spyOn(StorageReqWrite.prototype, 'status').mockRejectedValue(new WERR_NOT_ACTIVE('profile is not the primary'))
  }

  test('the SSE event reports the dispute once when the action cannot be marked failed', async () => {
    jam = await seedJam(new Date())
    FakeEventSource.instances = []
    const monitor = sseMonitor(jam.manager)
    const task = new TaskBsvBroadcasterSSE(monitor)
    await task.asyncSetup()
    failMarkFailed()

    emitRejected(jam)
    await task.runTask()
    jest.restoreAllMocks()

    expect(await reqStatus(jam, jam.txids.R)).toBe('doubleSpend')
    expect(await txStatus(jam, jam.rows.R)).not.toBe('failed')
    expect(monitor.callOnTransactionDisputed).toHaveBeenCalledTimes(1)
    expect(monitor.callOnTransactionDisputed).toHaveBeenCalledWith(
      expect.objectContaining({ txid: jam.txids.R, reason: 'doubleSpend', competingTxs: [jam.txids.M] })
    )
  })

  test('the reconcile poll reports the dispute once when the action cannot be marked failed', async () => {
    jam = await seedJam(new Date(Date.now() - 2 * 60 * 60 * 1000))
    const monitor = reconcileMonitor(jam, [jam.txids.C])
    const task = new TaskReconcilePendingTransactions(monitor, 0, 100, 60, 1)
    failMarkFailed()

    await task.runTask().catch(() => {})
    jest.restoreAllMocks()

    expect(await reqStatus(jam, jam.txids.R)).toBe('doubleSpend')
    expect(await txStatus(jam, jam.rows.R)).not.toBe('failed')
    const told = monitor.callOnTransactionDisputed.mock.calls.map((call: any[]) => call[0].txid)
    expect(told.filter((txid: string) => txid === jam!.txids.R)).toEqual([jam.txids.R])
  })

  test('the action is failed before the application hears of the dispute', async () => {
    jam = await seedJam(new Date())
    FakeEventSource.instances = []
    const monitor = sseMonitor(jam.manager)
    const failedWhenTold: string[] = []
    const current = jam
    monitor.callOnTransactionDisputed = jest.fn((dispute: TransactionDispute) => {
      if (dispute.txid === current.txids.R) failedWhenTold.push('told')
    })
    const status = StorageReqWrite.prototype.status
    jest.spyOn(StorageReqWrite.prototype, 'status').mockImplementation(async function (this: StorageReqWrite, ...args) {
      const result = await status.apply(this, args as Parameters<typeof status>)
      if (args[0].txid === current.txids.R) failedWhenTold.push('failed')
      return result
    })
    const task = new TaskBsvBroadcasterSSE(monitor)
    await task.asyncSetup()

    emitRejected(jam)
    await task.runTask()

    expect(failedWhenTold).toEqual(['failed', 'told'])
  })

  /**
   * R recovered from an earlier rejection, and the note of that recovery is
   * dated after the time at which the task read the new rejection.
   */
  async function seedLateRecovery(jam: Jam): Promise<void> {
    const req = (await jam.storage.findProvenTxReqs({ partial: { txid: jam.txids.R } }))[0]
    const history = {
      notes: [
        { when: '2026-01-01T00:00:00.000Z', what: 'arcSSETerminalRejection', statusCode: 461, inputConflict: false },
        {
          when: new Date(Date.now() + 60_000).toISOString(),
          what: 'status',
          status_was: 'unfail',
          status_now: 'unmined'
        }
      ]
    }
    await jam.storage.updateProvenTxReq(req.provenTxReqId, { history: JSON.stringify(history) })
  }

  test.each(WRITE_MODES)('the SSE rejection is not taken for an earlier, recovered one (%s)', async (_name, fenced) => {
    jam = await seedJam(new Date())
    useWriteMode(jam, fenced)
    await seedLateRecovery(jam)
    FakeEventSource.instances = []
    const monitor = sseMonitor(jam.manager)
    const task = new TaskBsvBroadcasterSSE(monitor)
    await task.asyncSetup()

    emitRejected(jam)
    await task.runTask()

    await expectDisputes(jam, monitor, 'arcSSE')
  })

  test.each(WRITE_MODES)(
    'the poll rejection is not taken for an earlier, recovered one (%s)',
    async (_name, fenced) => {
      jam = await seedJam(new Date(Date.now() - 2 * 60 * 60 * 1000))
      useWriteMode(jam, fenced)
      await seedLateRecovery(jam)
      const monitor = reconcileMonitor(jam, [jam.txids.C])
      const task = new TaskReconcilePendingTransactions(monitor, 0, 100, 60, 1)

      await task.runTask()

      await expectDisputes(jam, monitor, 'reconcile')
    }
  )

  /** Set R to a terminal status in storage, with the given history, before the poll runs. */
  async function failParent(jam: Jam, status: 'invalid' | 'doubleSpend', notes: object[]): Promise<void> {
    const req = (await jam.storage.findProvenTxReqs({ partial: { txid: jam.txids.R } }))[0]
    await jam.storage.updateProvenTxReq(req.provenTxReqId, { status, history: JSON.stringify({ notes }) })
  }

  function unknownMonitor(jam: Jam, pending: string[]): any {
    const monitor = reconcileMonitor(jam, pending)
    monitor.services.getStatusForTxids = jest.fn(async () => ({
      name: 'Arcade',
      status: 'success',
      results: pending.map(txid => ({ txid, status: 'unknown', depth: undefined }))
    }))
    return monitor
  }

  test.each(WRITE_MODES)(
    'a child of a parent that the wallet itself declared invalid is not a dispute (%s)',
    async (_name, fenced) => {
      const aged = new Date(Date.now() - 2 * 60 * 60 * 1000)
      jam = await seedJam(aged)
      useWriteMode(jam, fenced)
      const D = await addGrandchild(jam, aged)
      // The proof of R never arrived: the wallet, not the network, declared it invalid.
      await failParent(jam, 'invalid', [
        { when: '2026-12-01T10:00:00.000Z', what: 'status', status_was: 'unmined', status_now: 'invalid' }
      ])
      const monitor = unknownMonitor(jam, [jam.txids.C, D])
      const task = new TaskReconcilePendingTransactions(monitor, 0, 100, 60, 1)

      await task.runTask()

      expect(await reqStatus(jam, jam.txids.C)).toBe('invalid')
      expect(await reqStatus(jam, D)).toBe('invalid')
      expect(monitor.callOnTransactionDisputed).not.toHaveBeenCalled()
      const reqs = await jam.manager.findProvenTxReqs({ partial: {}, txids: [jam.txids.R, jam.txids.C, D] })
      expect(reqs).toHaveLength(3)
      for (const req of reqs) expect(transactionDisputeFromReq(req)).toBeUndefined()
    }
  )

  test.each(WRITE_MODES)('a child of a parent that the network rejected is a dispute (%s)', async (_name, fenced) => {
    const aged = new Date(Date.now() - 2 * 60 * 60 * 1000)
    jam = await seedJam(aged)
    useWriteMode(jam, fenced)
    await failParent(jam, 'doubleSpend', [
      { when: '2026-12-01T10:00:00.000Z', what: 'arcSSETerminalRejection', statusCode: 466, inputConflict: true }
    ])
    const monitor = unknownMonitor(jam, [jam.txids.C])
    const task = new TaskReconcilePendingTransactions(monitor, 0, 100, 60, 1)

    await task.runTask()

    expect(await reqStatus(jam, jam.txids.C)).toBe('invalid')
    expect(monitor.callOnTransactionDisputed).toHaveBeenCalledTimes(1)
    const told = monitor.callOnTransactionDisputed.mock.calls[0][0]
    expect(told).toMatchObject({
      txid: jam.txids.C,
      reason: 'ancestorFailed',
      source: 'reconcile',
      ancestorTxid: jam.txids.R
    })
    const stored = (await jam.manager.findProvenTxReqs({ partial: {}, txids: [jam.txids.C] }))[0]
    expect(transactionDisputeFromReq(stored)).toEqual(told)
  })
})
