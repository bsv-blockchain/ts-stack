import { Monitor } from '../../Monitor'
import { TaskBsvBroadcasterSSE } from '../TaskArcSSE'
import { ArcSSEEvent } from '../../../services/providers/ArcSSEClient'
import { EntityProvenTx } from '../../../storage/schema/entities'
import { MerklePath, Utils } from '@bsv/sdk'

const TXID_A = 'aa'.repeat(32)
const TXID_B = 'bb'.repeat(32)
const TXID_C = 'cc'.repeat(32)
const TXID_D = 'dd'.repeat(32)
const TXID_E = 'ee'.repeat(32)
const TXID_F = 'ff'.repeat(32)
const DEFAULT_TXID = '01'.repeat(32)

// ── Fake EventSource ─────────────────────────────────────────────────────────

class FakeEventSource {
  static instances: FakeEventSource[] = []
  private listeners: Record<string, Array<(e: any) => void>> = {}
  closed = false

  constructor(
    public url: string,
    public opts: any
  ) {
    FakeEventSource.instances.push(this)
  }

  addEventListener(type: string, fn: (e: any) => void): void {
    if (this.listeners[type] == null) this.listeners[type] = []
    this.listeners[type].push(fn)
  }

  emit(type: string, event: any = {}): void {
    for (const fn of this.listeners[type] ?? []) fn(event)
  }

  close(): void {
    this.closed = true
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Build a minimal TableProvenTxReq API object that EntityProvenTxReq can parse */
function makeReqApi(status: string, txid = DEFAULT_TXID): any {
  const now = new Date()
  const sourceTxid = '11'.repeat(32)
  const rawTx = `0100000001${sourceTxid}0000000000ffffffff0101000000000000000000000000`
  return {
    provenTxReqId: 1,
    created_at: now,
    updated_at: now,
    txid,
    rawTx: Utils.toArray(rawTx, 'hex'),
    status,
    history: JSON.stringify({}),
    notify: JSON.stringify({ transactionIds: [1] }),
    attempts: 0,
    notified: false
  }
}

function makeStorageWithReqs(reqApis: any[]): any {
  const sourceTxid = '11'.repeat(32)
  const sp = {
    isStorageProvider: jest.fn().mockReturnValue(true),
    loadMonitorCheckpoint: jest.fn().mockResolvedValue([]),
    saveMonitorCheckpoint: jest.fn().mockResolvedValue(undefined),
    updateProvenTxReqDynamics: jest.fn().mockResolvedValue(undefined),
    updateTransactionsStatus: jest.fn().mockResolvedValue(undefined),
    updateOutput: jest.fn().mockResolvedValue(undefined),
    findTransactions: jest.fn().mockResolvedValue([{ transactionId: 1, userId: 7, txid: reqApis[0]?.txid }]),
    findOutputsByOutpoints: jest.fn().mockResolvedValue({
      [`${sourceTxid}.0`]: {
        outputId: 9,
        userId: 7,
        transactionId: 99,
        txid: sourceTxid,
        vout: 0,
        spendable: true
      }
    }),
    transaction: jest.fn(async (fn: any) => await fn(undefined)),
    // No other pending request spends the failed one: nothing to cascade.
    findProvenTxReqs: jest.fn().mockResolvedValue([]),
    updateProvenTxReqWithNewProvenTx: jest.fn().mockResolvedValue({
      status: 'completed',
      history: '{}',
      provenTxId: 123
    })
  }
  return {
    isStorageProvider: jest.fn().mockReturnValue(false),
    findProvenTxReqs: jest.fn().mockResolvedValue(reqApis),
    runAsStorageProvider: jest.fn(async (fn: any) => fn(sp)),
    sp
  }
}

function makeEmptyStorage(): any {
  return makeStorageWithReqs([])
}

/** Build a minimal Monitor stub */
function makeMonitor(
  overrides: {
    callbackToken?: string | null
    arcadeUrl?: string
    EventSourceClass?: any
    loadLastSSEEventId?: () => Promise<string | undefined>
    saveLastSSEEventId?: (id: string) => Promise<void>
    storageOverride?: any
    servicesOverride?: any
  } = {}
): any {
  const storage = overrides.storageOverride ?? makeEmptyStorage()

  return {
    options: {
      callbackToken: overrides.callbackToken === null ? undefined : (overrides.callbackToken ?? 'test-token'),
      EventSourceClass: overrides.EventSourceClass ?? FakeEventSource,
      loadLastSSEEventId: overrides.loadLastSSEEventId,
      saveLastSSEEventId: overrides.saveLastSSEEventId
    },
    services: overrides.servicesOverride ?? {
      options: { arcadeUrl: overrides.arcadeUrl ?? 'https://arcade.example.com' },
      getMerklePath: jest.fn()
    },
    chain: 'test',
    chaintracks: {
      isValidRootForHeight: jest.fn().mockResolvedValue(true)
    },
    storage,
    logEvent: jest.fn().mockResolvedValue(undefined),
    callOnTransactionStatusChanged: jest.fn(),
    callOnTransactionDisputed: jest.fn(),
    reportDisputedReq: Monitor.prototype.reportDisputedReq,
    reportFailedDescendants: Monitor.prototype.reportFailedDescendants,
    callOnProvenTransaction: jest.fn()
  }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('TaskBsvBroadcasterSSE', () => {
  beforeEach(() => {
    FakeEventSource.instances = []
    jest.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })

  // ── asyncSetup ─────────────────────────────────────────────────────────

  describe('asyncSetup()', () => {
    test('creates and connects SSE client when fully configured', async () => {
      const task = new TaskBsvBroadcasterSSE(makeMonitor())
      await task.asyncSetup()
      expect(task.sseClient).not.toBeNull()
      expect(FakeEventSource.instances).toHaveLength(1)
      await task.asyncSetup()
      expect(FakeEventSource.instances).toHaveLength(1)
    })

    test('skips setup when callbackToken is absent', async () => {
      const task = new TaskBsvBroadcasterSSE(makeMonitor({ callbackToken: null }))
      await task.asyncSetup()
      expect(task.sseClient).toBeNull()
      expect(FakeEventSource.instances).toHaveLength(0)
    })

    test('skips setup when arcadeUrl is absent', async () => {
      const monitor = makeMonitor({ arcadeUrl: '' })
      monitor.services.options.arcadeUrl = ''
      const task = new TaskBsvBroadcasterSSE(monitor)
      await task.asyncSetup()
      expect(task.sseClient).toBeNull()
    })

    test('skips setup when EventSourceClass is absent', async () => {
      const monitor = makeMonitor()
      monitor.options.EventSourceClass = undefined
      const task = new TaskBsvBroadcasterSSE(monitor)
      await task.asyncSetup()
      expect(task.sseClient).toBeNull()
    })

    test('passes loadLastSSEEventId result as lastEventId to client', async () => {
      const task = new TaskBsvBroadcasterSSE(makeMonitor({ loadLastSSEEventId: async () => '77' }))
      await task.asyncSetup()
      expect(task.sseClient?.lastEventId).toBe('77')
    })

    test('persists the default feed checkpoint only after committed work and reloads it', async () => {
      const monitor = makeMonitor()
      const sp = monitor.storage.sp
      sp.loadMonitorCheckpoint.mockResolvedValue(['"41"'])
      const task = new TaskBsvBroadcasterSSE(monitor)
      await task.asyncSetup()
      const key: string = sp.loadMonitorCheckpoint.mock.calls[0][0]
      expect(key).toMatch(/^ArcadeSSECursor\.[a-f0-9]{40}$/)
      expect(task.sseClient?.lastEventId).toBe('41')
      FakeEventSource.instances[0].emit('status', {
        lastEventId: '42',
        data: JSON.stringify({ txid: TXID_A, txStatus: 'MINED', timestamp: '' })
      })
      expect(sp.saveMonitorCheckpoint).not.toHaveBeenCalled()
      sp.saveMonitorCheckpoint.mockRejectedValueOnce(new Error('checkpoint unavailable'))
      await expect(task.runTask()).rejects.toThrow('checkpoint unavailable')
      expect(task.sseClient?.lastEventId).toBe('41')
      await task.runTask()
      expect(sp.saveMonitorCheckpoint).toHaveBeenLastCalledWith(key, '"42"')
      sp.loadMonitorCheckpoint.mockResolvedValue(['"42"'])
      const restarted = new TaskBsvBroadcasterSSE(monitor)
      await restarted.asyncSetup()
      expect(restarted.sseClient?.lastEventId).toBe('42')
      task.close()
      restarted.close()
    })

    test('retries reconnect after the accepted prefix drains and backs off repeated errors', async () => {
      const clock = jest.spyOn(Date, 'now').mockReturnValue(10000)
      const task = new TaskBsvBroadcasterSSE(makeMonitor())
      await task.asyncSetup()
      const drain = jest.spyOn(task.sseClient!, 'isDraining', 'get').mockReturnValue(true)
      FakeEventSource.instances[0].emit('error', {})
      expect(task.trigger(14999).run).toBe(false)
      clock.mockReturnValue(15000)
      await task.runTask()
      expect(FakeEventSource.instances).toHaveLength(1)
      expect(task.trigger(15000).run).toBe(true)
      drain.mockReturnValue(false)
      await task.runTask()
      expect(FakeEventSource.instances).toHaveLength(2)
      FakeEventSource.instances[1].emit('error', {})
      expect(task.trigger(24999).run).toBe(false)
      expect(task.trigger(25000).run).toBe(true)
      task.close()
    })

    test('continues setup when loadLastSSEEventId throws', async () => {
      const task = new TaskBsvBroadcasterSSE(
        makeMonitor({
          loadLastSSEEventId: async () => {
            throw new Error('db error')
          }
        })
      )
      await expect(task.asyncSetup()).resolves.not.toThrow()
      expect(task.sseClient).not.toBeNull()
    })

    test('does not persist endpoint, credential, or cursor values in setup diagnostics', async () => {
      const monitor = makeMonitor({
        arcadeUrl: 'https://private-arcade.example.com',
        loadLastSSEEventId: async () => 'private-cursor'
      })
      monitor.options.callbackToken = 'private-token'
      const task = new TaskBsvBroadcasterSSE(monitor)
      await task.asyncSetup()
      const diagnostics = monitor.logEvent.mock.calls.flat().join(' ')
      expect(diagnostics).not.toContain('private-arcade')
      expect(diagnostics).not.toContain('private-cursor')
      expect(diagnostics).not.toContain('private-token')
    })
  })

  // ── trigger ────────────────────────────────────────────────────────────

  describe('trigger()', () => {
    test('returns run=false when no pending events', () => {
      const task = new TaskBsvBroadcasterSSE(makeMonitor())
      expect(task.trigger(Date.now()).run).toBe(false)
    })

    test('returns run=true after an SSE event is received', async () => {
      const task = new TaskBsvBroadcasterSSE(makeMonitor())
      await task.asyncSetup()
      const payload: ArcSSEEvent = { txid: TXID_A, txStatus: 'MINED', timestamp: '' }
      FakeEventSource.instances[0].emit('status', { data: JSON.stringify(payload) })
      expect(task.trigger(Date.now()).run).toBe(true)
    })
  })

  // ── runTask ────────────────────────────────────────────────────────────

  describe('runTask()', () => {
    test('returns empty string when there are no pending events', async () => {
      const task = new TaskBsvBroadcasterSSE(makeMonitor())
      expect(await task.runTask()).toBe('')
    })

    test('drains serially delivered events without accumulating task promises', async () => {
      const task = new TaskBsvBroadcasterSSE(makeMonitor())
      await task.asyncSetup()
      const payload: ArcSSEEvent = { txid: TXID_B, txStatus: 'SEEN_ON_NETWORK', timestamp: '' }
      FakeEventSource.instances[0].emit('status', { data: JSON.stringify(payload) })
      FakeEventSource.instances[0].emit('status', { data: JSON.stringify(payload) })
      expect(task.trigger(Date.now()).run).toBe(true)
      await task.runTask()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(task.trigger(Date.now()).run).toBe(true)
      await task.runTask()
      expect(task.trigger(Date.now()).run).toBe(false)
    })

    test('calls callOnTransactionStatusChanged for each processed event', async () => {
      const reqApi = makeReqApi('unsent', TXID_C)
      const monitor = makeMonitor({ storageOverride: makeStorageWithReqs([reqApi]) })
      const task = new TaskBsvBroadcasterSSE(monitor)
      await task.asyncSetup()
      FakeEventSource.instances[0].emit('status', {
        data: JSON.stringify({ txid: TXID_C, txStatus: 'SEEN_ON_NETWORK', timestamp: '' })
      })
      await task.runTask()
      expect(monitor.callOnTransactionStatusChanged).toHaveBeenCalledWith(TXID_C, 'SEEN_ON_NETWORK')
    })

    test('logs "No matching ProvenTxReq" when storage returns empty', async () => {
      const task = new TaskBsvBroadcasterSSE(makeMonitor())
      await task.asyncSetup()
      FakeEventSource.instances[0].emit('status', {
        data: JSON.stringify({ txid: TXID_D, txStatus: 'MINED', timestamp: '' })
      })
      const log = await task.runTask()
      expect(log).toContain('No matching ProvenTxReq')
    })
  })

  // ── SSE status → ProvenTxReq transitions ──────────────────────────────

  describe('SSE status → ProvenTxReq transitions', () => {
    async function runWithStatus(
      txStatus: string,
      reqStatus: string,
      extra: Partial<ArcSSEEvent> = {},
      requireNetworkAcceptance = false
    ): Promise<{ log: string; monitor: any }> {
      FakeEventSource.instances = []
      const reqApi = makeReqApi(reqStatus)
      const storage = makeStorageWithReqs([reqApi])
      const monitor = makeMonitor({ storageOverride: storage })
      if (requireNetworkAcceptance) monitor.services.options.arcadeConfig = { requireNetworkAcceptance }
      const task = new TaskBsvBroadcasterSSE(monitor)
      await task.asyncSetup()
      FakeEventSource.instances[0].emit('status', {
        data: JSON.stringify({ txid: reqApi.txid, txStatus, timestamp: '', ...extra })
      })
      const log = await task.runTask()
      return { log, monitor }
    }

    test('SEEN_ON_NETWORK advances unsent req to unmined', async () => {
      const { log } = await runWithStatus('SEEN_ON_NETWORK', 'unsent')
      expect(log).toContain('=> unmined')
    })

    test('ACCEPTED_BY_NETWORK advances sending req to unmined', async () => {
      const { log } = await runWithStatus('ACCEPTED_BY_NETWORK', 'sending')
      expect(log).toContain('=> unmined')
    })

    test('SENT_TO_NETWORK advances callback req to unmined', async () => {
      const { log } = await runWithStatus('SENT_TO_NETWORK', 'callback')
      expect(log).toContain('=> unmined')
    })

    test('strict SSE keeps a forwarded payment pending until the network observes it', async () => {
      const { log, monitor } = await runWithStatus('SENT_TO_NETWORK', 'sending', {}, true)
      expect(log).toContain('SENT_TO_NETWORK recorded; awaiting resolution')
      expect(monitor.storage.sp.updateProvenTxReqDynamics).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ status: 'sending' }),
        undefined
      )
      expect(monitor.storage.sp.updateTransactionsStatus).not.toHaveBeenCalled()
      const accepted = await runWithStatus('ACCEPTED_BY_NETWORK', 'sending', {}, true)
      expect(accepted.log).toContain('=> unmined')
    })

    test('SEEN_MULTIPLE_NODES is accepted without an unhandled warning', async () => {
      const { log } = await runWithStatus('SEEN_MULTIPLE_NODES', 'unmined')
      expect(log).not.toContain('unhandled status')
    })

    test('DOUBLE_SPEND_ATTEMPTED sets req to doubleSpend', async () => {
      const { log } = await runWithStatus('DOUBLE_SPEND_ATTEMPTED', 'unmined')
      expect(log).toContain('=> doubleSpend')
    })

    test('SEEN_IN_ORPHAN_MEMPOOL sets req to doubleSpend and quarantines its inputs', async () => {
      const { log, monitor } = await runWithStatus('SEEN_IN_ORPHAN_MEMPOOL', 'unmined')
      expect(log).toContain('=> doubleSpend')
      expect(monitor.storage.sp.updateTransactionsStatus).toHaveBeenCalledWith([1], 'failed', undefined)
      expect(monitor.storage.sp.updateOutput).toHaveBeenCalledWith(9, { spendable: false }, undefined)
      // An orphan status does not prove that another transaction spent an input.
      expect(monitor.callOnTransactionDisputed).toHaveBeenCalledTimes(1)
      expect(monitor.callOnTransactionDisputed).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'missingInputs', source: 'arcSSE', competingTxs: [] })
      )
    })

    test('REJECTED records the event without releasing wallet inputs', async () => {
      const { log, monitor } = await runWithStatus('REJECTED', 'unmined')
      expect(log).toContain('rejection recorded; awaiting resolution')
      expect(monitor.storage.sp.updateProvenTxReqDynamics).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ status: 'unmined' }),
        undefined
      )
      expect(monitor.storage.sp.updateTransactionsStatus).not.toHaveBeenCalled()
    })

    test.each([
      { status: 460, extraInfo: 'missing input source data: input 0' },
      { status: 462, extraInfo: 'inputs too large' },
      { status: 465, extraInfo: 'fee too low' },
      { extraInfo: 'validator policy rejection' },
      { status: 466, extraInfo: 'no network verdict after 5 durable retry attempts: giving up' }
    ])('REJECTED without a network verdict keeps inputs held: %j', async fields => {
      const { log, monitor } = await runWithStatus('REJECTED', 'unmined', fields)
      expect(log).toContain('awaiting resolution')
      expect(monitor.storage.sp.updateTransactionsStatus).not.toHaveBeenCalled()
      expect(monitor.storage.sp.updateOutput).not.toHaveBeenCalled()
    })

    test('REJECTED with a terminal network verdict records invalid', async () => {
      const { log, monitor } = await runWithStatus('REJECTED', 'unmined', { status: 471 })
      expect(log).toContain('=> invalid')
      expect(monitor.storage.sp.updateTransactionsStatus).toHaveBeenCalledWith([1], 'failed', undefined)
      expect(monitor.storage.sp.updateOutput).not.toHaveBeenCalled()
    })

    test('REJECTED conflict fails the request and quarantines local input copies without a UTXO provider', async () => {
      const { log, monitor } = await runWithStatus('REJECTED', 'unmined', {
        status: 466,
        extraInfo: 'UTXO_SPENT: input already spent'
      })
      expect(log).toContain('=> doubleSpend')
      expect(log).toContain('quarantined 1 local input copy/copies')
      expect(monitor.storage.sp.updateTransactionsStatus).toHaveBeenCalledWith([1], 'failed', undefined)
      expect(monitor.storage.sp.updateOutput).toHaveBeenCalledWith(9, { spendable: false }, undefined)
    })

    test('REJECTED conflict reports a double spend dispute with the competing txids', async () => {
      const { monitor } = await runWithStatus('REJECTED', 'unmined', {
        status: 466,
        extraInfo: 'UTXO_SPENT (70): utxo already spent',
        competingTxs: [TXID_B.toUpperCase(), TXID_C]
      })
      expect(monitor.callOnTransactionDisputed).toHaveBeenCalledTimes(1)
      expect(monitor.callOnTransactionDisputed).toHaveBeenCalledWith({
        txid: DEFAULT_TXID,
        reason: 'doubleSpend',
        source: 'arcSSE',
        statusCode: 466,
        competingTxs: [TXID_B, TXID_C],
        detail: 'UTXO_SPENT (70): utxo already spent',
        when: expect.any(String)
      })
      const history = monitor.storage.sp.updateProvenTxReqDynamics.mock.calls
        .map((call: any[]) => JSON.stringify(call))
        .join('\n')
      expect(history).toContain(`${TXID_B},${TXID_C}`)
    })

    test('REJECTED conflict takes the competing txid from the rejection detail when Arcade sends no list', async () => {
      const { monitor } = await runWithStatus('REJECTED', 'unmined', {
        status: 466,
        extraInfo: `UTXO_SPENT (70): utxo already spent by tx ${TXID_D}`
      })
      expect(monitor.callOnTransactionDisputed).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'doubleSpend', competingTxs: [TXID_D] })
      )
    })

    test('REJECTED with a terminal network verdict reports an invalid dispute', async () => {
      const { monitor } = await runWithStatus('REJECTED', 'unmined', { status: 471, extraInfo: 'script rejected' })
      expect(monitor.callOnTransactionDisputed).toHaveBeenCalledWith(
        expect.objectContaining({ txid: DEFAULT_TXID, reason: 'invalid', statusCode: 471, competingTxs: [] })
      )
    })

    test('REJECTED with a validator code that is no network verdict reports no dispute', async () => {
      const { monitor } = await runWithStatus('REJECTED', 'unmined', { status: 461, extraInfo: 'script rejected' })
      expect(monitor.callOnTransactionDisputed).not.toHaveBeenCalled()
    })

    test('a retryable REJECTED and an accepted status report no dispute', async () => {
      const pending = await runWithStatus('REJECTED', 'unmined', { status: 476, extraInfo: 'transaction not final' })
      expect(pending.monitor.callOnTransactionDisputed).not.toHaveBeenCalled()
      const seen = await runWithStatus('SEEN_ON_NETWORK', 'unsent')
      expect(seen.monitor.callOnTransactionDisputed).not.toHaveBeenCalled()
    })

    test('a request that is already terminal reports no second dispute', async () => {
      const { monitor } = await runWithStatus('REJECTED', 'doubleSpend', { status: 466, extraInfo: 'UTXO_SPENT' })
      expect(monitor.callOnTransactionDisputed).not.toHaveBeenCalled()
    })

    test.each([
      [{ status: 476, extraInfo: 'transaction not final' }, 'not final'],
      [{ extraInfo: 'parent rejected abc' }, 'parent']
    ])('keeps retryable REJECTED evidence pending: %s', async (extra, _label) => {
      const { log, monitor } = await runWithStatus('REJECTED', 'unmined', extra)
      expect(log).toContain('awaiting resolution')
      expect(monitor.storage.sp.updateTransactionsStatus).not.toHaveBeenCalled()
    })

    test('RECEIVED persists an intermediate status without changing the request', async () => {
      const { log, monitor } = await runWithStatus('RECEIVED', 'sending')
      expect(log).toContain('RECEIVED recorded; awaiting resolution')
      expect(monitor.storage.sp.updateProvenTxReqDynamics).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ status: 'sending' }),
        undefined
      )
      expect(monitor.storage.sp.updateTransactionsStatus).not.toHaveBeenCalled()
    })

    test('SEEN_MULTIPLE_NODES cannot recover a req previously marked invalid', async () => {
      const { log, monitor } = await runWithStatus('SEEN_MULTIPLE_NODES', 'invalid')
      expect(log).toContain('already terminal: invalid')
      expect(monitor.storage.sp.updateTransactionsStatus).not.toHaveBeenCalled()
    })

    test('MINED may recover an invalid req only through the validated proof path', async () => {
      const { log, monitor } = await runWithStatus('MINED', 'invalid')
      expect(log).not.toContain('already terminal')
      expect(monitor.services.getMerklePath).toHaveBeenCalledWith(DEFAULT_TXID)
      expect(monitor.storage.sp.updateTransactionsStatus).not.toHaveBeenCalled()
    })

    test('MINED may recover a doubleSpend req only through the validated proof path', async () => {
      const { log, monitor } = await runWithStatus('MINED', 'doubleSpend')
      expect(log).not.toContain('already terminal')
      expect(monitor.services.getMerklePath).toHaveBeenCalledWith(DEFAULT_TXID)
      expect(monitor.storage.sp.updateTransactionsStatus).not.toHaveBeenCalled()
    })

    test('unknown status produces unhandled log entry', async () => {
      const { log } = await runWithStatus('SOMETHING_NEW', 'unmined')
      expect(log).toContain('unhandled status: SOMETHING_NEW')
    })

    test('does not process already-terminal reqs', async () => {
      const terminalStatuses = ['completed']
      for (const s of terminalStatuses) {
        const { log } = await runWithStatus('MINED', s)
        expect(log).toContain(`already terminal: ${s}`)
      }
    })

    test('MINED uses configured proof services and stores validated proof', async () => {
      const reqApi = makeReqApi('unmined', '44'.repeat(32))
      const storage = makeStorageWithReqs([reqApi])
      const merklePath = new MerklePath(99, [[{ offset: 0, hash: reqApi.txid, txid: true }]])
      const proof = {
        name: 'Arcade',
        merklePath,
        header: {
          version: 1,
          previousHash: '00'.repeat(32),
          height: 99,
          merkleRoot: merklePath.computeRoot(reqApi.txid),
          time: 1,
          bits: 1,
          nonce: 1,
          hash: '55'.repeat(32)
        }
      } as any
      const getMerklePath = jest.fn().mockResolvedValue(proof)
      const fromReq = jest.spyOn(EntityProvenTx, 'fromReq').mockResolvedValue({
        toApi: () => ({
          index: 7,
          height: 99,
          blockHash: 'blockhash',
          merklePath: [1, 2, 3],
          merkleRoot: 'merkleroot'
        })
      } as any)
      const monitor = makeMonitor({
        storageOverride: storage,
        servicesOverride: {
          options: { arcadeUrl: 'https://arcade.example.com' },
          getMerklePath
        }
      })
      const task = new TaskBsvBroadcasterSSE(monitor)
      await task.asyncSetup()

      FakeEventSource.instances[0].emit('status', {
        data: JSON.stringify({ txid: reqApi.txid, txStatus: 'MINED', timestamp: '' })
      })
      const log = await task.runTask()

      expect(getMerklePath).toHaveBeenCalledWith(reqApi.txid)
      expect(fromReq).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          name: proof.name,
          merklePath: expect.any(MerklePath),
          header: expect.objectContaining({
            height: proof.header.height,
            merkleRoot: proof.header.merkleRoot
          })
        }),
        false,
        expect.any(Number),
        monitor.chaintracks
      )
      expect(storage.runAsStorageProvider).toHaveBeenCalled()
      expect(storage.sp.updateProvenTxReqDynamics).toHaveBeenLastCalledWith(
        reqApi.provenTxReqId,
        expect.objectContaining({ notified: true }),
        undefined
      )
      expect(monitor.callOnProvenTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          txid: reqApi.txid,
          txIndex: 7,
          blockHeight: 99
        })
      )
      expect(log).toContain('proved by Arcade')
    })
  })

  // ── fetchNow ───────────────────────────────────────────────────────────

  describe('fetchNow()', () => {
    test('returns 0 when sseClient is null', async () => {
      const task = new TaskBsvBroadcasterSSE(makeMonitor({ callbackToken: null }))
      await task.asyncSetup()
      expect(await task.fetchNow()).toBe(0)
    })

    test('returns 0 when sseClient is present', async () => {
      const task = new TaskBsvBroadcasterSSE(makeMonitor())
      await task.asyncSetup()
      expect(await task.fetchNow()).toBe(0)
    })

    test('close releases the EventSource and rejects unacknowledged task work', async () => {
      const task = new TaskBsvBroadcasterSSE(makeMonitor())
      await task.asyncSetup()
      const source = FakeEventSource.instances[0]
      source.emit('status', { data: JSON.stringify({ txid: TXID_A, txStatus: 'MINED', timestamp: '' }) })
      expect(task.trigger(Date.now()).run).toBe(true)

      expect(() => task.close()).not.toThrow()
      expect(source.closed).toBe(true)
      expect(task.trigger(Date.now()).run).toBe(false)
      expect(task.sseClient).toBeNull()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
  })

  // ── saveLastSSEEventId persistence ────────────────────────────────────

  describe('saveLastSSEEventId', () => {
    test('is called when lastEventId changes on an incoming event', async () => {
      const saveLastSSEEventId = jest.fn().mockResolvedValue(undefined)
      const task = new TaskBsvBroadcasterSSE(makeMonitor({ saveLastSSEEventId }))
      await task.asyncSetup()
      FakeEventSource.instances[0].emit('status', {
        data: JSON.stringify({ txid: TXID_E, txStatus: 'MINED', timestamp: '' }),
        lastEventId: '55'
      })
      expect(saveLastSSEEventId).not.toHaveBeenCalled()
      await task.runTask()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(saveLastSSEEventId).toHaveBeenCalledWith('55')
    })

    test('does not checkpoint a storage failure and retries the event', async () => {
      const saveLastSSEEventId = jest.fn().mockResolvedValue(undefined)
      const storage = makeEmptyStorage()
      storage.findProvenTxReqs.mockRejectedValueOnce(new Error('temporary database error')).mockResolvedValue([])
      const task = new TaskBsvBroadcasterSSE(makeMonitor({ storageOverride: storage, saveLastSSEEventId }))
      await task.asyncSetup()
      FakeEventSource.instances[0].emit('status', {
        data: JSON.stringify({ txid: TXID_F, txStatus: 'REJECTED', timestamp: '', status: 466 }),
        lastEventId: '56'
      })

      await expect(task.runTask()).rejects.toThrow('temporary database error')
      expect(task.trigger(Date.now()).run).toBe(true)
      expect(saveLastSSEEventId).not.toHaveBeenCalled()

      await expect(task.runTask()).resolves.toContain('No matching ProvenTxReq')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(task.trigger(Date.now()).run).toBe(false)
      expect(saveLastSSEEventId).toHaveBeenCalledWith('56')
    })

    test('retries the event when cursor persistence fails', async () => {
      const saveLastSSEEventId = jest
        .fn()
        .mockRejectedValueOnce(new Error('cursor store unavailable'))
        .mockResolvedValue(undefined)
      const task = new TaskBsvBroadcasterSSE(makeMonitor({ saveLastSSEEventId }))
      await task.asyncSetup()
      FakeEventSource.instances[0].emit('status', {
        data: JSON.stringify({ txid: TXID_F, txStatus: 'REJECTED', timestamp: '' }),
        lastEventId: '57'
      })

      await expect(task.runTask()).rejects.toThrow('cursor store unavailable')
      expect(task.trigger(Date.now()).run).toBe(true)

      await expect(task.runTask()).resolves.toContain('No matching ProvenTxReq')
      expect(task.trigger(Date.now()).run).toBe(false)
      expect(saveLastSSEEventId).toHaveBeenCalledTimes(2)
      expect(saveLastSSEEventId).toHaveBeenLastCalledWith('57')
    })
  })
})
