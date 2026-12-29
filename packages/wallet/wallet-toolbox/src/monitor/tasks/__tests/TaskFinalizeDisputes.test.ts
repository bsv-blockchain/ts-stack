import { TaskFinalizeDisputes } from '../TaskFinalizeDisputes'
import { TRANSACTION_DISPUTE_NOTE } from '../../../utility/transactionDisputeRecord'
import { WERR_NOT_ACTIVE } from '../../../sdk/WERR_errors'

/** A rejected request row. `open` gives it an open dispute over an input. */
function row(id: number, open: boolean): any {
  const notes = open
    ? [
        {
          when: '2026-12-01T10:00:00.000Z',
          what: TRANSACTION_DISPUTE_NOTE,
          disputed: true,
          reason: 'doubleSpend',
          source: 'arcSSE'
        }
      ]
    : []
  return {
    provenTxReqId: id,
    txid: id.toString(16).padStart(64, '0'),
    status: open ? 'doubleSpend' : 'invalid',
    rawTx: [],
    history: JSON.stringify({ notes })
  }
}

/** A monitor over rows in memory. Each run result is stored as the monitor event of the task, as the monitor does. */
function fakeMonitor(rows: any[]) {
  const events: Array<{ details?: string }> = []
  const provider = {
    findMonitorEvents: jest.fn(async () => events.slice(-1)),
    supportsPrimaryWriteFences: async () => false,
    transaction: jest.fn(async (_scope: unknown): Promise<void> => {})
  }
  const findProvenTxReqs = jest.fn(async ({ paged }: any) => rows.slice(paged.offset, paged.offset + paged.limit))
  const services = {
    getStatusForTxids: jest.fn(async (txids: string[]) => ({
      name: 'test',
      status: 'success',
      results: txids.map(txid => ({ txid, status: 'unknown', depth: undefined }))
    })),
    getMerklePath: jest.fn(async () => ({ name: 'none' })),
    getRawTx: jest.fn(async (txid: string) => ({ txid })),
    getScriptHashHistory: jest.fn(),
    hashOutputScript: jest.fn()
  }
  const monitor: any = {
    storage: {
      findProvenTxReqs,
      runAsStorageProvider: async (run: (sp: any) => Promise<unknown>) => await run(provider)
    },
    services,
    chaintracks: { currentHeight: jest.fn(async () => 1000), isValidRootForHeight: async () => true },
    disputeFinalDepth: 100,
    reportDisputedReq: jest.fn()
  }
  const run = async (task: TaskFinalizeDisputes): Promise<any> => {
    const log = await task.runTask()
    if (log === '') return undefined
    events.push({ details: log })
    return JSON.parse(log)
  }
  return { monitor, provider, services, findProvenTxReqs, events, run }
}

describe('TaskFinalizeDisputes', () => {
  test('goes round all rejected requests, one page in each run', async () => {
    const fake = fakeMonitor([1, 2, 3, 4, 5].map(id => row(id, false)))
    const task = new TaskFinalizeDisputes(fake.monitor, 0, 2, 2)

    expect(await fake.run(task)).toMatchObject({ resumeOffset: 2, scanned: 2, checked: 0 })
    expect(await fake.run(task)).toMatchObject({ resumeOffset: 4, scanned: 2, checked: 0 })
    // The last page is short: the next run starts again at the first request.
    expect(await fake.run(task)).toMatchObject({ resumeOffset: 0, scanned: 1, checked: 0 })
    expect(await fake.run(task)).toMatchObject({ resumeOffset: 2 })
    expect(fake.findProvenTxReqs.mock.calls.map(([args]) => args.paged.offset)).toEqual([0, 2, 4, 0])
    expect(fake.findProvenTxReqs.mock.calls[0][0]).toMatchObject({ status: ['doubleSpend', 'invalid'] })
    // No open dispute: the task asks no service.
    expect(fake.services.getStatusForTxids).not.toHaveBeenCalled()
    expect(fake.monitor.chaintracks.currentHeight).not.toHaveBeenCalled()
  })

  test('a page that ends exactly at the last request sends the run after it back to the start', async () => {
    const fake = fakeMonitor([1, 2].map(id => row(id, false)))
    const task = new TaskFinalizeDisputes(fake.monitor, 0, 2, 2)

    expect(await fake.run(task)).toMatchObject({ resumeOffset: 2 })
    expect(await fake.run(task)).toMatchObject({ resumeOffset: 0, scanned: 0 })
  })

  test('records nothing when one page holds every rejected request and none is an open dispute', async () => {
    const fake = fakeMonitor([row(1, false)])
    const task = new TaskFinalizeDisputes(fake.monitor, 0, 100, 10)

    expect(await task.runTask()).toBe('')
    expect(await new TaskFinalizeDisputes(fakeMonitor([]).monitor).runTask()).toBe('')
  })

  test('examines at most checkLimit open disputes in one run and goes on from the next one', async () => {
    const fake = fakeMonitor([row(1, true), row(2, false), row(3, true), row(4, true)])
    const task = new TaskFinalizeDisputes(fake.monitor, 0, 100, 2)

    const first = await fake.run(task)
    expect(first).toMatchObject({ resumeOffset: 3, scanned: 3, checked: 2, finals: [] })
    expect(fake.services.getStatusForTxids).toHaveBeenLastCalledWith([row(1, true).txid, row(3, true).txid])
    const second = await fake.run(task)
    expect(second).toMatchObject({ resumeOffset: 0, scanned: 1, checked: 1 })
    expect(fake.services.getStatusForTxids).toHaveBeenLastCalledWith([row(4, true).txid])
    expect(second.log).toContain('stays open')
    expect(fake.monitor.reportDisputedReq).not.toHaveBeenCalled()
  })

  test('final proof retries share the check limit without reconsidering the winner or unrelated invalid rows', async () => {
    const retry = row(2, true)
    retry.status = 'invalid'
    const history = JSON.parse(retry.history)
    Object.assign(history.notes[0], { final: true, winnerTxid: 'ab'.repeat(32) })
    retry.history = JSON.stringify(history)
    const fake = fakeMonitor([row(1, false), retry, row(3, true)])
    const task = new TaskFinalizeDisputes(fake.monitor, 0, 100, 1)
    const findWinner = jest.spyOn(task as any, 'findWinner')

    expect(await fake.run(task)).toMatchObject({ checked: 1, scanned: 2, resumeOffset: 2, finals: [] })
    expect(fake.services.getStatusForTxids).toHaveBeenLastCalledWith([retry.txid])
    expect(findWinner).not.toHaveBeenCalled()
    expect(fake.services.getMerklePath).not.toHaveBeenCalled()
    expect(await fake.run(task)).toMatchObject({ checked: 1, scanned: 1, resumeOffset: 0 })
    expect(fake.services.getStatusForTxids).toHaveBeenLastCalledWith([row(3, true).txid])
    expect(findWinner).toHaveBeenCalledTimes(1)
    expect(fake.monitor.reportDisputedReq).not.toHaveBeenCalled()
  })

  test.each([
    ['an error answer', async () => ({ name: 'test', status: 'error', results: [] })],
    [
      'a thrown error',
      async () => {
        throw new Error('offline')
      }
    ]
  ])('gives no verdict in a run in which the status service fails with %s', async (_name, answer) => {
    const fake = fakeMonitor([row(1, true)])
    fake.services.getStatusForTxids.mockImplementation(answer as any)

    const result = await fake.run(new TaskFinalizeDisputes(fake.monitor))

    expect(result).toMatchObject({ checked: 1, finals: [] })
    expect(result.log).toContain('no verdict in this run')
    expect(fake.services.getMerklePath).not.toHaveBeenCalled()
    expect(fake.provider.transaction).not.toHaveBeenCalled()
  })

  test.each(['not json', '{"resumeOffset":-1}', '{"resumeOffset":"1"}', undefined])(
    'starts at the first request when the recorded checkpoint is %s',
    async details => {
      const fake = fakeMonitor([row(1, false), row(2, false)])
      fake.events.push({ details })

      await new TaskFinalizeDisputes(fake.monitor, 0, 1, 1).runTask()

      expect(fake.findProvenTxReqs).toHaveBeenLastCalledWith(
        expect.objectContaining({ paged: { limit: 1, offset: 0 } })
      )
    }
  )

  test('defers a request whose storage profile is no longer the primary, and reports nothing', async () => {
    const fake = fakeMonitor([row(1, true)])
    const task = new TaskFinalizeDisputes(fake.monitor)
    jest.spyOn(task as any, 'findWinner').mockResolvedValue({ txid: 'bb'.repeat(32), height: 1 })
    fake.provider.transaction.mockRejectedValue(new WERR_NOT_ACTIVE('profile is not the primary'))

    const result = await fake.run(task)

    expect(result.log).toContain('deferred to its current primary')
    expect(result.finals).toEqual([])
    expect(fake.monitor.reportDisputedReq).not.toHaveBeenCalled()
  })

  test('keeps the run result within the size of a monitor event, so that the offset stays readable', async () => {
    const fake = fakeMonitor(Array.from({ length: 300 }, (_, index) => row(index + 1, true)))
    const task = new TaskFinalizeDisputes(fake.monitor, 0, 200, 200)
    jest.spyOn(task as any, 'findWinner').mockResolvedValue({ txid: 'bb'.repeat(32), height: 1 })
    fake.provider.transaction.mockImplementation(async (scope: any) => await scope({}))
    jest.spyOn(task as any, 'writeFinalVerdict').mockImplementation(async (r: any) => ({
      txid: r.txid,
      status: 'doubleSpend',
      history: '{}'
    }))

    const log = await task.runTask()

    expect(fake.monitor.reportDisputedReq).toHaveBeenCalledTimes(200)
    expect(log.length).toBeLessThan(8192)
    expect(JSON.parse(log)).toMatchObject({ resumeOffset: 200, scanned: 200, checked: 200 })
    expect(JSON.parse(log).finals).toHaveLength(40)
  })

  test('validates its limits and runs on its interval or on request', () => {
    const { monitor } = fakeMonitor([])
    expect(() => new TaskFinalizeDisputes(monitor, -1)).toThrow()
    expect(() => new TaskFinalizeDisputes(monitor, 0, 0)).toThrow()
    expect(() => new TaskFinalizeDisputes(monitor, 0, 1, 0)).toThrow()

    const task = new TaskFinalizeDisputes(monitor, 1000)
    task.lastRunMsecsSinceEpoch = 5000
    expect(task.trigger(6000).run).toBe(false)
    expect(task.trigger(6001).run).toBe(true)
    const manual = new TaskFinalizeDisputes(monitor, 0)
    expect(manual.trigger(Number.MAX_SAFE_INTEGER).run).toBe(false)
    TaskFinalizeDisputes.checkNow = true
    expect(TaskFinalizeDisputes.checkNow).toBe(true)
    expect(manual.trigger(0).run).toBe(true)
    TaskFinalizeDisputes.checkNow = false
  })
})
