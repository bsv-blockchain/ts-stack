import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Monitor } from '../Monitor'
import { WalletMonitorTask } from '../tasks/WalletMonitorTask'
import { genesisHeader } from '../../services/chaintracker/chaintracks/util/blockHeaderUtilities'
import { TaskBsvBroadcasterSSE } from '../tasks/TaskArcSSE'

class ControlledTask extends WalletMonitorTask {
  constructor(
    monitor: Monitor,
    name: string,
    readonly setup: jest.Mock<Promise<void>, []>,
    readonly shouldRun: WalletMonitorTask['trigger'],
    readonly execute: jest.Mock<Promise<string>, []>
  ) {
    super(monitor, name)
  }

  override async asyncSetup(): Promise<void> {
    await this.setup()
  }

  override trigger(now: number): { run: boolean } {
    return this.shouldRun(now)
  }

  override async runTask(): Promise<string> {
    return await this.execute()
  }
}

function createMonitor(): {
  monitor: Monitor
  events: Array<{ event: string; details?: string }>
  setProvider: (value: boolean) => void
} {
  let provider = true
  const events: Array<{ event: string; details?: string }> = []
  const storage = {
    getActive: () => ({ isStorageProvider: () => provider }),
    runAsStorageProvider: async (
      callback: (storageProvider: {
        insertMonitorEvent: (event: { event: string; details?: string }) => Promise<void>
      }) => Promise<void>
    ) => {
      await callback({
        insertMonitorEvent: async event => {
          events.push({ event: event.event, details: event.details })
        }
      })
    }
  }
  const monitor = new Monitor({
    chain: 'main',
    services: { chain: 'main' },
    storage,
    chaintracks: {},
    msecsWaitPerMerkleProofServiceReq: 0,
    taskRunWaitMsecs: 0,
    abandonedMsecs: 0,
    unprovenAttemptsLimitTest: 0,
    unprovenAttemptsLimitMain: 0,
    maxRebroadcastAttempts: 0
  } as any)
  return {
    monitor,
    events,
    setProvider: value => {
      provider = value
    }
  }
}

function createMonitorWithEvents(eventSource: unknown): {
  monitor: Monitor
  events: Array<{ event: string; details?: string }>
} {
  const events: Array<{ event: string; details?: string }> = []
  const storage = {
    getActive: () => ({ isStorageProvider: () => true }),
    runAsStorageProvider: async (
      callback: (storageProvider: {
        insertMonitorEvent: (event: { event: string; details?: string }) => Promise<void>
      }) => Promise<void>
    ) => {
      await callback({
        insertMonitorEvent: async event => {
          events.push({ event: event.event, details: event.details })
        }
      })
    }
  }
  const monitor = new Monitor({
    chain: 'main',
    services: { chain: 'main' },
    storage,
    chaintracks: {},
    chaintracksWithEvents: eventSource,
    msecsWaitPerMerkleProofServiceReq: 0,
    taskRunWaitMsecs: 0,
    abandonedMsecs: 0,
    unprovenAttemptsLimitTest: 0,
    unprovenAttemptsLimitMain: 0,
    maxRebroadcastAttempts: 0
  } as any)
  return { monitor, events }
}

describe('Monitor.runOnce compatibility', () => {
  const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {})

  afterAll(() => {
    consoleLog.mockRestore()
  })

  it('stops before triggers during setup and still allows a standalone pass', async () => {
    const { monitor } = createMonitor()
    const trigger = jest.fn(() => ({ run: true }))
    const execute = jest.fn(async () => '')
    const setup = jest.fn(async () => monitor.stopTasks())
    monitor.addTask(new ControlledTask(monitor, 'First', setup, trigger, execute))
    await monitor.startTasks()
    expect(trigger).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    await monitor.runOnce()
    expect(execute).toHaveBeenCalledTimes(1)
    expect(setup).toHaveBeenCalledTimes(1)
  })

  it('honors a stop before setup, between triggers and after a fresh start', async () => {
    const { monitor } = createMonitor()
    const setup = jest.fn(async () => {})
    const trigger = jest.fn(() => {
      monitor.stopTasks()
      return { run: true }
    })
    const skipped = jest.fn(() => ({ run: true }))
    const execute = jest.fn(async () => '')
    monitor.addTask(new ControlledTask(monitor, 'First', setup, trigger, execute))
    monitor.addTask(new ControlledTask(monitor, 'Second', setup, skipped, execute))

    const first = monitor.startTasks()
    monitor.stopTasks()
    await first
    expect(setup).not.toHaveBeenCalled()
    await monitor.startTasks()
    expect(trigger).toHaveBeenCalledTimes(1)
    expect(skipped).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it('drains the active task without dispatching the remaining queue or starting a second loop', async () => {
    const { monitor, events } = createMonitor()
    const trigger = () => ({ run: true })
    const setup = jest.fn(async () => {})
    const second = jest.fn(async () => '')
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    let started!: () => void
    const running = new Promise<void>(resolve => {
      started = resolve
    })
    const first = jest.fn(async () => {
      started()
      await held
      return 'committed'
    })
    monitor.addTask(new ControlledTask(monitor, 'First', setup, trigger, first))
    monitor.addTask(new ControlledTask(monitor, 'Second', setup, trigger, second))
    const drained = jest.fn()
    const loop = monitor.startTasks().then(drained)
    await running
    monitor.stopTasks()
    expect(drained).not.toHaveBeenCalled()
    const restart = monitor.startTasks()
    monitor.stopTasks()
    release()
    await expect(restart).rejects.toThrow('already')
    await loop
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    expect(events).toEqual([{ event: 'First', details: 'committed' }])
    expect(drained).toHaveBeenCalledTimes(1)
  })

  it('wakes the idle scheduler immediately and clears the pending timer on repeated stops', async () => {
    const { monitor } = createMonitor()
    monitor.options.taskRunWaitMsecs = 60000
    jest.useFakeTimers()
    try {
      const delivered = jest.fn()
      const pass = jest.spyOn(monitor, 'runOnce')
      const loop = monitor.startTasks().then(delivered)
      await jest.advanceTimersByTimeAsync(0)
      expect(jest.getTimerCount()).toBe(1)
      await jest.advanceTimersByTimeAsync(60000)
      expect(pass).toHaveBeenCalledTimes(2)
      monitor.stopTasks()
      monitor.stopTasks()
      await jest.advanceTimersByTimeAsync(0)
      expect(jest.getTimerCount()).toBe(0)
      expect(delivered).toHaveBeenCalledTimes(1)
      await loop
    } finally {
      jest.useRealTimers()
    }
  })

  it('sets tasks up once, runs ready tasks in order, and records their full logs', async () => {
    const { monitor, events } = createMonitor()
    const setup = jest.fn(async () => {})
    const shouldRun = jest.fn(() => ({ run: true }))
    const execute = jest.fn(async () => 'completed maintenance')
    const task = new ControlledTask(monitor, 'Maintenance', setup, shouldRun, execute)
    monitor.addTask(task)

    await monitor.runOnce()
    await monitor.runOnce()

    expect(setup).toHaveBeenCalledTimes(1)
    expect(shouldRun).toHaveBeenCalledTimes(2)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(events).toEqual([
      { event: 'Maintenance', details: 'completed maintenance' },
      { event: 'Maintenance', details: 'completed maintenance' }
    ])
    expect(task.lastRunMsecsSinceEpoch).toBeGreaterThan(0)
  })

  it('sets up every task during a standalone runOnce call', async () => {
    const { monitor } = createMonitor()
    const tasks = ['First', 'Second'].map(
      name =>
        new ControlledTask(
          monitor,
          name,
          jest.fn(async () => {}),
          jest.fn(() => ({ run: false })),
          jest.fn(async () => '')
        )
    )
    for (const task of tasks) monitor.addTask(task)

    await monitor.runOnce()

    expect(tasks[0].setup).toHaveBeenCalledTimes(1)
    expect(tasks[1].setup).toHaveBeenCalledTimes(1)
  })

  it('rejects unsafe custom task names and bounds persisted monitor events', async () => {
    const { monitor, events } = createMonitor()
    const invalid = new ControlledTask(
      monitor,
      'forged\nname',
      jest.fn(async () => {}),
      jest.fn(() => ({ run: false })),
      jest.fn(async () => '')
    )
    expect(() => monitor.addTask(invalid)).toThrow('task.name')
    await expect(monitor.logEvent('forged\nname', 'details')).rejects.toThrow('event')
    await monitor.logEvent('SafeEvent', `line one\n${'x'.repeat(10_000)}`)
    expect(events[0].details).not.toContain('\n')
    expect(events[0].details!.length).toBeLessThanOrEqual(8192)
  })

  it('does not evaluate triggers or run work for a non-provider', async () => {
    const { monitor, setProvider } = createMonitor()
    const task = new ControlledTask(
      monitor,
      'Inactive',
      jest.fn(async () => {}),
      jest.fn(() => ({ run: true })),
      jest.fn(async () => 'must not run')
    )
    monitor.addTask(task)
    setProvider(false)

    await monitor.runOnce()

    expect(task.setup).toHaveBeenCalledTimes(1)
    expect(task.shouldRun).not.toHaveBeenCalled()
    expect(task.execute).not.toHaveBeenCalled()
  })

  it('starts prepared-proof invalidation immediately when a reorg is received', async () => {
    let releaseInvalidation!: () => void
    const pending = new Promise<void>(resolve => {
      releaseInvalidation = resolve
    })
    const invalidatePreparedBeefsForReorg = jest.fn(() => pending)
    const monitor = new Monitor({
      chain: 'main',
      services: { chain: 'main' },
      storage: { invalidatePreparedBeefsForReorg },
      chaintracks: {},
      msecsWaitPerMerkleProofServiceReq: 0,
      taskRunWaitMsecs: 0,
      abandonedMsecs: 0,
      unprovenAttemptsLimitTest: 0,
      unprovenAttemptsLimitMain: 0,
      maxRebroadcastAttempts: 0
    } as any)
    const oldTip = { ...genesisHeader('main'), height: 10 }
    const newTip = { ...genesisHeader('main'), height: 11 }
    const deactivated = [{ ...oldTip }]

    monitor.processReorg(1, oldTip, newTip, deactivated)

    expect(invalidatePreparedBeefsForReorg).toHaveBeenCalledTimes(1)
    expect(monitor.deactivatedHeaders).toHaveLength(1)
    releaseInvalidation()
    await monitor.reorgInvalidationPromise
  })

  it('starts reorg invalidation without waiting and records sync and async failures', async () => {
    const source = readFileSync(join(__dirname, '../Monitor.ts'), 'utf8')
    const method = source.slice(source.indexOf('private requestPreparedBeefInvalidation'))
    expect(method).not.toContain('invalidatePreparedBeefsForReorg()')
    expect(method).toContain('preparedBeefInvalidation()')

    const events: Array<{ event: string; details?: string }> = []
    const invalidatePreparedBeefsForReorg = jest.fn<Promise<void>, []>(() => {
      throw new Error('sync-invalidation')
    })
    const monitor = new Monitor({
      chain: 'main',
      services: { chain: 'main' },
      storage: {
        invalidatePreparedBeefsForReorg,
        runAsStorageProvider: async (
          callback: (storageProvider: {
            insertMonitorEvent: (event: { event: string; details?: string }) => Promise<void>
          }) => Promise<void>
        ) => {
          await callback({
            insertMonitorEvent: async event => {
              events.push({ event: event.event, details: event.details })
            }
          })
        }
      },
      chaintracks: {},
      msecsWaitPerMerkleProofServiceReq: 0,
      taskRunWaitMsecs: 0,
      abandonedMsecs: 0,
      unprovenAttemptsLimitTest: 0,
      unprovenAttemptsLimitMain: 0,
      maxRebroadcastAttempts: 0
    } as any)
    const oldTip = { ...genesisHeader('main'), height: 10 }
    const newTip = { ...genesisHeader('main'), height: 11 }
    const deactivated = [{ ...oldTip }]

    expect(() => monitor.processReorg(1, oldTip, newTip, deactivated)).not.toThrow()
    await monitor.reorgInvalidationPromise
    expect(invalidatePreparedBeefsForReorg).toHaveBeenCalledTimes(1)
    expect(events.map(event => event.event)).toContain('error1')

    invalidatePreparedBeefsForReorg.mockImplementation(() => Promise.reject(new Error('async-invalidation')))
    monitor.processReorg(1, oldTip, newTip, deactivated)
    await monitor.reorgInvalidationPromise
    expect(invalidatePreparedBeefsForReorg).toHaveBeenCalledTimes(2)
    expect(events.filter(event => event.event === 'error1').length).toBeGreaterThanOrEqual(2)

    let released = false
    let releaseInvalidation!: () => void
    const pending = new Promise<void>(resolve => {
      releaseInvalidation = () => {
        released = true
        resolve()
      }
    })
    invalidatePreparedBeefsForReorg.mockImplementation(() => pending)
    monitor.processReorg(1, oldTip, newTip, deactivated)
    expect(invalidatePreparedBeefsForReorg).toHaveBeenCalledTimes(3)
    expect(released).toBe(false)
    releaseInvalidation()
    await monitor.reorgInvalidationPromise
  })

  it('validates, deduplicates, bounds, and copy-isolates reorg work', async () => {
    const invalidatePreparedBeefsForReorg = jest.fn(async () => {})
    const monitor = new Monitor({
      chain: 'main',
      services: { chain: 'main' },
      storage: { invalidatePreparedBeefsForReorg },
      chaintracks: {},
      maxQueuedDeactivatedHeaders: 1,
      msecsWaitPerMerkleProofServiceReq: 0,
      taskRunWaitMsecs: 0,
      abandonedMsecs: 0,
      unprovenAttemptsLimitTest: 0,
      unprovenAttemptsLimitMain: 0,
      maxRebroadcastAttempts: 0
    } as any)
    const first = { ...genesisHeader('main'), height: 10 }
    const second = { ...genesisHeader('test'), height: 11 }

    monitor.processReorg(1, first, second, [first])
    monitor.processReorg(1, first, second, [first])
    first.height = 999
    expect(monitor.deactivatedHeaders).toHaveLength(1)
    expect(monitor.deactivatedHeaders[0].header.height).toBe(10)
    expect(invalidatePreparedBeefsForReorg).toHaveBeenCalledTimes(1)

    monitor.enqueueDeactivatedHeader({ whenMsecs: Date.now(), tries: 0, header: second })
    expect(monitor.deactivatedHeaders).toHaveLength(1)
    expect(monitor.deactivatedHeaders[0].header.hash).toBe(second.hash)

    expect(() => monitor.processReorg(0, first, second, [])).toThrow('depth')
    expect(() => monitor.processReorg(1, second, first, [first])).toThrow('old tip')
    expect(() =>
      monitor.processReorg(
        1,
        second,
        first,
        Array.from({ length: 2 }, () => second)
      )
    ).toThrow('deactivatedHeaders')
    await monitor.reorgInvalidationPromise
  })

  it('cleans up a partial event subscription when monitor initialization fails', async () => {
    const unsubscribe = jest.fn(async () => true)
    const eventSource = {
      getChain: jest.fn(async () => 'main'),
      subscribeReorgs: jest.fn(async () => 'reorg-1'),
      subscribeHeaders: jest
        .fn()
        .mockRejectedValueOnce(new Error('header subscription failed'))
        .mockResolvedValue('header-2'),
      unsubscribe
    }
    const monitor = new Monitor({
      chain: 'main',
      services: { chain: 'main' },
      storage: {},
      chaintracks: {},
      chaintracksWithEvents: eventSource,
      msecsWaitPerMerkleProofServiceReq: 0,
      taskRunWaitMsecs: 0,
      abandonedMsecs: 0,
      unprovenAttemptsLimitTest: 0,
      unprovenAttemptsLimitMain: 0,
      maxRebroadcastAttempts: 0
    } as any)

    await expect(monitor.ready).rejects.toThrow('header subscription failed')
    expect(unsubscribe).toHaveBeenCalledWith('reorg-1')
    await expect(monitor.ready).resolves.toBeUndefined()
    expect(eventSource.subscribeReorgs).toHaveBeenCalledTimes(2)
    await monitor.destroy()
    expect(unsubscribe).toHaveBeenCalledWith('header-2')
  })

  it('closes Arcade SSE tasks during monitor destruction', async () => {
    const { monitor } = createMonitor()
    const task = new TaskBsvBroadcasterSSE(monitor)
    const close = jest.fn()
    task.sseClient = { close } as any
    monitor.addTask(task)

    await monitor.destroy()

    expect(close).toHaveBeenCalledTimes(1)
    expect(task.sseClient).toBeNull()
  })

  it('fetches SSE events through the BSV Broadcaster task and closes it on removal', async () => {
    const { monitor } = createMonitor()
    await expect(monitor.fetchSSEEvents()).resolves.toBe(0)

    const task = new TaskBsvBroadcasterSSE(monitor)
    const fetchNow = jest.spyOn(task, 'fetchNow').mockResolvedValue(3)
    const close = jest.spyOn(task, 'close')
    monitor.addTask(task)

    await expect(monitor.fetchSSEEvents()).resolves.toBe(3)
    expect(fetchNow).toHaveBeenCalledTimes(1)

    monitor.removeTask(TaskBsvBroadcasterSSE.taskName)
    expect(close).toHaveBeenCalledTimes(1)
    await expect(monitor.fetchSSEEvents()).resolves.toBe(0)

    const other = new ControlledTask(
      monitor,
      'Other',
      jest.fn(async () => {}),
      () => ({ run: false }),
      jest.fn(async () => '')
    )
    monitor.addTask(other)
    monitor.removeTask('Other')
    expect(close).toHaveBeenCalledTimes(1)
    await monitor.destroy()
  })

  it('isolates setup and trigger errors while continuing other tasks', async () => {
    const { monitor, events } = createMonitor()
    const setupFailure = new ControlledTask(
      monitor,
      'SetupFailure',
      jest.fn(async () => {
        throw new Error('setup failed')
      }),
      jest.fn(() => ({ run: false })),
      jest.fn(async () => '')
    )
    const triggerFailure = new ControlledTask(
      monitor,
      'TriggerFailure',
      jest.fn(async () => {}),
      jest.fn(() => {
        throw new Error('trigger failed')
      }),
      jest.fn(async () => '')
    )
    monitor.addTask(setupFailure)
    monitor.addTask(triggerFailure)

    await monitor.runOnce()

    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ event: 'error0' })
    expect(events[0].details).toContain('SetupFailure asyncSetup error')
    expect(events[1]).toMatchObject({ event: 'error0' })
    expect(events[1].details).toContain('TriggerFailure trigger error')
  })

  it('records run failures with a stack and preserves call-history log redaction', async () => {
    const { monitor, events } = createMonitor()
    monitor.addTask(
      new ControlledTask(
        monitor,
        'Failure',
        jest.fn(async () => {}),
        jest.fn(() => ({ run: true })),
        jest.fn(async () => {
          throw new Error('run failed')
        })
      )
    )
    monitor.addTask(
      new ControlledTask(
        monitor,
        'MonitorCallHistory',
        jest.fn(async () => {}),
        jest.fn(() => ({ run: true })),
        jest.fn(async () => 'sensitive history')
      )
    )

    await monitor.runOnce()

    expect(events[0]).toMatchObject({ event: 'error1' })
    expect(events[0].details).toContain('Failure runTask error')
    expect(events[0].details).not.toContain('\n')
    expect(events[0].details!.length).toBeLessThanOrEqual(8192)
    expect(events[1]).toEqual({
      event: 'MonitorCallHistory',
      details: 'sensitive history'
    })
    expect(consoleLog).not.toHaveBeenCalledWith('TaskMonitorCallHistory ...')
  })

  it('runs scheduled tasks even when chaintracksWithEvents subscriptions fail (subscriptions are optional)', async () => {
    const eventSource = {
      getChain: jest.fn(async () => 'main'),
      subscribeReorgs: jest.fn(async () => {
        throw new Error('offline')
      }),
      subscribeHeaders: jest.fn(async () => 'header-1'),
      unsubscribe: jest.fn(async () => true)
    }
    const { monitor, events } = createMonitorWithEvents(eventSource)
    const execute = jest.fn(async () => 'ran')
    const task = new ControlledTask(
      monitor,
      'Maintenance',
      jest.fn(async () => {}),
      jest.fn(() => ({ run: true })),
      execute
    )
    monitor.addTask(task)

    await expect(monitor.runOnce()).resolves.toBeUndefined()

    expect(execute).toHaveBeenCalledTimes(1)
    expect(monitor.reorgSubscriptionPromise).toBeUndefined()
    expect(monitor.headersSubscriptionPromise).toBeUndefined()
    expect(events.some(event => event.event === 'chaintracksEventsError')).toBe(true)
  })

  it('still registers chaintracksWithEvents subscriptions through runOnce on the success path', async () => {
    const eventSource = {
      getChain: jest.fn(async () => 'main'),
      subscribeReorgs: jest.fn(async () => 'reorg-1'),
      subscribeHeaders: jest.fn(async () => 'header-1'),
      unsubscribe: jest.fn(async () => true)
    }
    const { monitor, events } = createMonitorWithEvents(eventSource)

    await monitor.runOnce()

    expect(eventSource.subscribeReorgs).toHaveBeenCalledTimes(1)
    expect(eventSource.subscribeHeaders).toHaveBeenCalledTimes(1)
    await expect(monitor.reorgSubscriptionPromise).resolves.toBe('reorg-1')
    await expect(monitor.headersSubscriptionPromise).resolves.toBe('header-1')
    expect(events.some(event => event.event === 'chaintracksEventsError')).toBe(false)
  })

  it('fails closed on a genuine chaintracksWithEvents chain mismatch without stopping the scheduler', async () => {
    const eventSource = {
      getChain: jest.fn(async () => 'test'), // monitor is configured for 'main'
      subscribeReorgs: jest.fn(async () => 'reorg-1'),
      subscribeHeaders: jest.fn(async () => 'header-1'),
      unsubscribe: jest.fn(async () => true)
    }
    const { monitor, events } = createMonitorWithEvents(eventSource)
    const execute = jest.fn(async () => 'ran')
    monitor.addTask(
      new ControlledTask(
        monitor,
        'Maintenance',
        jest.fn(async () => {}),
        jest.fn(() => ({ run: true })),
        execute
      )
    )

    await monitor.runOnce()
    await monitor.runOnce()

    expect(execute).toHaveBeenCalledTimes(2)
    expect(eventSource.subscribeReorgs).not.toHaveBeenCalled()
    expect(eventSource.subscribeHeaders).not.toHaveBeenCalled()
    expect(monitor.reorgSubscriptionPromise).toBeUndefined()
    expect(monitor.headersSubscriptionPromise).toBeUndefined()
    expect(events.filter(event => event.event === 'chaintracksEventsError')).toHaveLength(1)
  })

  it('records one chaintracksEventsError per outage, not one per scheduler tick', async () => {
    let online = false
    const eventSource = {
      getChain: jest.fn(async () => {
        if (!online) throw new Error('offline')
        return 'main'
      }),
      subscribeReorgs: jest.fn(async () => 'reorg-1'),
      subscribeHeaders: jest.fn(async () => 'header-1'),
      unsubscribe: jest.fn(async () => true)
    }
    const { monitor, events } = createMonitorWithEvents(eventSource)
    const errorCount = (): number => events.filter(event => event.event === 'chaintracksEventsError').length

    await monitor.runOnce()
    await monitor.runOnce()
    await monitor.runOnce()
    expect(eventSource.getChain).toHaveBeenCalledTimes(3)
    expect(errorCount()).toBe(1)

    online = true
    await monitor.runOnce()
    await expect(monitor.headersSubscriptionPromise).resolves.toBe('header-1')
    expect(errorCount()).toBe(1)
  })

  it('never calls getChain or subscribes when the event source declares supportsReorgEvents: false', async () => {
    const eventSource = {
      supportsReorgEvents: false,
      getChain: jest.fn(async () => 'main'),
      subscribeReorgs: jest.fn(async () => {
        throw new Error('Method not implemented.')
      }),
      subscribeHeaders: jest.fn(async () => {
        throw new Error('Method not implemented.')
      }),
      unsubscribe: jest.fn(async () => {
        throw new Error('Method not implemented.')
      })
    }
    const { monitor, events } = createMonitorWithEvents(eventSource)
    const execute = jest.fn(async () => 'ran')
    monitor.addTask(
      new ControlledTask(
        monitor,
        'Maintenance',
        jest.fn(async () => {}),
        jest.fn(() => ({ run: true })),
        execute
      )
    )

    await monitor.runOnce()

    expect(eventSource.getChain).not.toHaveBeenCalled()
    expect(eventSource.subscribeReorgs).not.toHaveBeenCalled()
    expect(eventSource.subscribeHeaders).not.toHaveBeenCalled()
    expect(execute).toHaveBeenCalledTimes(1)
    expect(events.some(event => event.event === 'chaintracksEventsError')).toBe(false)
    await expect(monitor.ready).resolves.toBeUndefined()
  })

  it('rechecks provider status before each scheduled task', async () => {
    const { monitor, setProvider } = createMonitor()
    const task = new ControlledTask(
      monitor,
      'ProviderChanged',
      jest.fn(async () => {}),
      jest.fn(() => {
        setProvider(false)
        return { run: true }
      }),
      jest.fn(async () => 'must not run')
    )
    monitor.addTask(task)

    await monitor.runOnce()

    expect(task.execute).not.toHaveBeenCalled()
    expect(task.lastRunMsecsSinceEpoch).toBeGreaterThan(0)
  })
})
