import { Monitor } from '../../Monitor'
import { TaskReviewConfirmedSpends } from '../TaskReviewConfirmedSpends'
import type { StorageWriterAdmission } from '../../../storage/StorageActiveWrite'

function makeProvider() {
  const saved: string[] = []
  return {
    loadMonitorCheckpoint: jest.fn(async () => saved.slice(-1)),
    saveMonitorCheckpoint: jest.fn(async (_event: string, details: string) => {
      saved.push(details)
    }),
    reviewConfirmedSpendPage: jest.fn(
      async (
        _after: number,
        _height: number,
        _admission: StorageWriterAdmission
      ): Promise<{ after: number; examined: number; repaired: number; unavailable: number } | undefined> => ({
        after: 25,
        examined: 1,
        repaired: 0,
        unavailable: 0
      })
    ),
    reviewConfirmedSpendRecoveries: jest.fn(async () => ({ after: 0, legacyAfter: null, restored: 0, unavailable: 0 }))
  }
}

function makeMonitor(initial: ReturnType<typeof makeProvider>) {
  let provider = initial
  const monitor = {
    options: {},
    lastNewHeader: { height: 142 },
    storage: { runAsStorageProvider: async (fn: (p: typeof initial) => unknown) => await fn(provider) }
  } as unknown as Monitor
  return {
    monitor,
    select: (next: typeof initial) => {
      provider = next
    }
  }
}

test('reloads the spend cursor and honors the durable hourly recovery cadence', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(10 * Monitor.oneHour)
  try {
    const provider = makeProvider()
    const { monitor } = makeMonitor(provider)
    const task = new TaskReviewConfirmedSpends(monitor)
    await task.runTask()
    expect(provider.reviewConfirmedSpendRecoveries).toHaveBeenCalledTimes(1)
    const restarted = new TaskReviewConfirmedSpends(monitor)
    await restarted.asyncSetup()
    await restarted.runTask()
    expect(provider.reviewConfirmedSpendPage).toHaveBeenLastCalledWith(
      25,
      142,
      expect.any(Function),
      undefined,
      undefined
    )
    expect(provider.reviewConfirmedSpendRecoveries).toHaveBeenCalledTimes(1)
    now.mockReturnValue(11 * Monitor.oneHour)
    await restarted.runTask()
    expect(provider.reviewConfirmedSpendRecoveries).toHaveBeenCalledTimes(2)
  } finally {
    now.mockRestore()
  }
})

test('an unsupported provider does not permanently disable work on a later SQL provider', async () => {
  const unavailable = makeProvider()
  unavailable.reviewConfirmedSpendPage.mockResolvedValue(undefined)
  const { monitor, select } = makeMonitor(unavailable)
  const task = new TaskReviewConfirmedSpends(monitor)
  await task.runTask()
  expect(unavailable.saveMonitorCheckpoint).not.toHaveBeenCalled()
  const sql = makeProvider()
  select(sql)
  await task.runTask()
  expect(sql.loadMonitorCheckpoint).toHaveBeenCalledWith('ReviewConfirmedSpends')
  expect(sql.saveMonitorCheckpoint).toHaveBeenCalledTimes(1)
})

test('provider replacement rejects both a prepared spend write and a stale checkpoint', async () => {
  const provider = makeProvider()
  const replacement = makeProvider()
  const { monitor, select } = makeMonitor(provider)
  const task = new TaskReviewConfirmedSpends(monitor)
  const write = jest.fn(async () => 1)
  provider.reviewConfirmedSpendPage.mockImplementationOnce(async (_after, _tip, admit) => {
    select(replacement)
    await expect(admit(write)).rejects.toMatchObject({ code: 'WERR_NOT_ACTIVE' })
    return { after: 25, examined: 1, repaired: 0, unavailable: 0 }
  })
  await expect(task.runTask()).rejects.toMatchObject({ code: 'WERR_NOT_ACTIVE' })
  expect(write).not.toHaveBeenCalled()
  expect(provider.saveMonitorCheckpoint).not.toHaveBeenCalled()
  await task.runTask()
  expect(replacement.reviewConfirmedSpendPage).toHaveBeenCalledWith(0, 142, expect.any(Function), undefined, undefined)
})

test('external reconciliation limits each burst and resumes against a fixed high-water mark after restart', async () => {
  const provider = Object.assign(makeProvider(), {
    reviewExternalSpendBatch: jest.fn(async (after: number) => ({
      after: after + 64 < 600 ? after + 64 : 0,
      through: 600,
      examined: Math.min(64, 600 - after),
      unavailable: 0,
      repaired: 0
    }))
  })
  const { monitor } = makeMonitor(provider)
  const task = new TaskReviewConfirmedSpends(monitor)
  expect(await task.runTask()).toContain('external=running')
  expect(provider.reviewExternalSpendBatch).toHaveBeenCalledTimes(8)
  expect(JSON.parse((await provider.loadMonitorCheckpoint())[0])).toMatchObject({
    externalAfter: 512,
    externalThrough: 600,
    externalFinishedAt: 0,
    externalExamined: 512
  })
  const restarted = new TaskReviewConfirmedSpends(monitor)
  expect(await restarted.runTask()).toContain('external=complete checked=600')
  expect(provider.reviewExternalSpendBatch).toHaveBeenNthCalledWith(9, 512, 142, expect.any(Function), 600)
  expect((await restarted.runTask()).length).toBe(0)
  expect(provider.reviewExternalSpendBatch).toHaveBeenCalledTimes(10)
})

test('an absent, failing or inconclusive external source never marks a successful sweep or loses local progress', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(10 * Monitor.oneHour)
  try {
    const provider = Object.assign(makeProvider(), {
      reviewExternalSpendBatch: jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('provider unavailable'))
        .mockResolvedValueOnce({ after: 64, through: 65, examined: 64, unavailable: 64, repaired: 0 })
        .mockResolvedValueOnce({ after: 0, through: 65, examined: 1, unavailable: 0, repaired: 0 })
        .mockResolvedValueOnce({ after: 0, through: 65, examined: 65, unavailable: 0, repaired: 0 })
    })
    const { monitor } = makeMonitor(provider)
    const run = async () => await new TaskReviewConfirmedSpends(monitor).runTask()
    const checkpoint = async () => JSON.parse((await provider.loadMonitorCheckpoint())[0])
    expect(await run()).toContain('external=disabled')
    expect(await checkpoint()).toMatchObject({ after: 25, externalFinishedAt: 0 })
    now.mockReturnValue(11 * Monitor.oneHour)
    expect(await run()).toContain('external=degraded')
    expect(await checkpoint()).toMatchObject({ after: 25, externalFinishedAt: 0 })
    await run()
    expect(provider.reviewExternalSpendBatch).toHaveBeenCalledTimes(2)
    now.mockReturnValue(12 * Monitor.oneHour)
    await run()
    expect(await checkpoint()).toMatchObject({ externalAfter: 64, externalFinishedAt: 0, externalUnavailable: 64 })
    expect(await run()).toContain('external=degraded checked=65 unresolved=64')
    expect((await checkpoint()).externalFinishedAt).toBe(0)
    now.mockReturnValue(13 * Monitor.oneHour)
    expect(await run()).toContain('external=complete checked=65 unresolved=0')
    expect((await checkpoint()).externalFinishedAt).toBe(Date.now())
  } finally {
    now.mockRestore()
  }
})

test('a legacy numeric cursor or a clock jump cannot advertise a healthy external sweep', async () => {
  const provider = Object.assign(makeProvider(), {
    reviewExternalSpendBatch: jest.fn(async () => ({ after: 0, through: 6, examined: 6, unavailable: 1, repaired: 0 }))
  })
  await provider.saveMonitorCheckpoint(
    'ReviewConfirmedSpends',
    JSON.stringify({
      after: 11,
      externalAfter: 4,
      externalFinishedAt: Date.now(),
      externalNextAt: Date.now() + 24 * Monitor.oneHour
    })
  )
  const { monitor } = makeMonitor(provider)
  const task = new TaskReviewConfirmedSpends(monitor)
  expect(await task.runTask()).toContain('external=degraded checked=6 unresolved=1')
  expect(provider.reviewExternalSpendBatch).toHaveBeenCalledWith(0, 142, expect.any(Function), undefined)
  expect(JSON.parse((await provider.loadMonitorCheckpoint())[0])).toMatchObject({ externalFinishedAt: 0 })
})
