import type { Chain } from '../../sdk/types'
import { blockHash, genesisHeader } from '../../services/chaintracker/chaintracks/util/blockHeaderUtilities'
import { Monitor } from '../Monitor'
import { copyValidatedMonitorHeader } from '../monitorValidation'
import { TaskCheckForProofs } from '../tasks/TaskCheckForProofs'
import { TaskCheckNoSends } from '../tasks/TaskCheckNoSends'
import { TaskFailAbandoned } from '../tasks/TaskFailAbandoned'
import { TaskNewHeader } from '../tasks/TaskNewHeader'
import { TaskReconcilePendingTransactions } from '../tasks/TaskReconcilePendingTransactions'
import { TaskReviewDoubleSpends } from '../tasks/TaskReviewDoubleSpends'
import { TaskReviewProvenTxs } from '../tasks/TaskReviewProvenTxs'
import { TaskSendWaiting } from '../tasks/TaskSendWaiting'

function monitorOptions(): any {
  return {
    chain: 'main',
    services: { chain: 'main' },
    storage: {},
    chaintracks: {},
    msecsWaitPerMerkleProofServiceReq: 0,
    taskRunWaitMsecs: 0,
    abandonedMsecs: 0,
    unprovenAttemptsLimitTest: 0,
    unprovenAttemptsLimitMain: 0,
    maxRebroadcastAttempts: 0
  }
}

describe('monitor configuration and header trust boundaries', () => {
  test('proven-ancestor checks are an explicit option for scheduled and manually invoked tasks', () => {
    expect(Monitor.supportsProvenAncestorPolicy).toBe(true)
    expect(new Monitor(monitorOptions()).options.requireProvenAncestors).toBeUndefined()
    expect(() => new Monitor({ ...monitorOptions(), requireProvenAncestors: 'false' })).toThrow(
      'requireProvenAncestors'
    )
    for (const startupTaskMode of ['default', 'multiuser', 'alltoother']) {
      const monitor = new Monitor({ ...monitorOptions(), startupTaskMode, requireProvenAncestors: true })
      const jobs = [...monitor._tasks, ...monitor._otherTasks].filter(task =>
        ['NoSendExpiry', 'SendWaiting'].includes(task.name)
      )
      expect(jobs).toHaveLength(2)
      expect(jobs.every(job => job.monitor.options.requireProvenAncestors)).toBe(true)
    }
  })

  test('rejects accessor-backed options without invoking them', () => {
    let invoked = false
    const options = monitorOptions()
    Object.defineProperty(options, 'taskRunWaitMsecs', {
      enumerable: true,
      get: () => {
        invoked = true
        return 0
      }
    })

    expect(() => new Monitor(options)).toThrow('accessor-free')
    expect(invoked).toBe(false)
  })

  test.each([
    ['msecsWaitPerMerkleProofServiceReq', -1],
    ['taskRunWaitMsecs', Number.NaN],
    ['abandonedMsecs', Number.MAX_SAFE_INTEGER],
    ['unprovenAttemptsLimitTest', 1.5],
    ['unprovenAttemptsLimitMain', -1],
    ['maxRebroadcastAttempts', 1_000_001]
  ])('rejects invalid %s', (property, value) => {
    const options = monitorOptions()
    options[property] = value
    expect(() => new Monitor(options)).toThrow(property)
  })

  test('copies a proof-of-work-valid header and rejects accessor or forged fields', () => {
    const source = genesisHeader('main')
    const copy = copyValidatedMonitorHeader(source)
    expect(copy).toEqual(source)
    expect(copy).not.toBe(source)

    let invoked = false
    const accessor = { ...source }
    Object.defineProperty(accessor, 'nonce', {
      enumerable: true,
      get: () => {
        invoked = true
        return source.nonce
      }
    })
    expect(() => copyValidatedMonitorHeader(accessor)).toThrow('accessor-free')
    expect(invoked).toBe(false)
    expect(() => copyValidatedMonitorHeader({ ...source, hash: '11'.repeat(32) })).toThrow('proof-of-work-valid')
  })

  test('permits only the explicit mock-chain caller to skip consensus proof of work', () => {
    const source = genesisHeader('main')
    const mockTargetHeader = { ...source, bits: 0x207fffff }
    mockTargetHeader.hash = blockHash(mockTargetHeader)

    expect(() => copyValidatedMonitorHeader(mockTargetHeader)).toThrow('proof-of-work-valid')
    expect(copyValidatedMonitorHeader(mockTargetHeader, 'mock header', false)).toEqual(mockTargetHeader)
  })

  // MockMiner uses a regtest-style target and an arbitrary nonce. This
  // fixture has a canonical hash but does not meet even the regtest target.
  const mockTip = { ...genesisHeader('main'), bits: 0x207fffff, nonce: 1 }
  mockTip.hash = blockHash(mockTip)

  function pollingMonitor(chain: Chain) {
    const findChainTipHeader = jest.fn().mockResolvedValue(mockTip)
    const monitor = new Monitor({
      ...monitorOptions(),
      chain,
      services: { chain },
      chaintracks: { chain, findChainTipHeader },
      startupTaskMode: 'multiuser'
    })
    return { monitor, findChainTipHeader }
  }

  test('polls and processes a stable mock tip while rejecting a mismatched hash', async () => {
    const { monitor, findChainTipHeader } = pollingMonitor('mock')
    await expect(monitor.runTask('NewHeader')).resolves.toContain('first header')
    expect(monitor.lastNewHeader).toBeUndefined()
    await expect(monitor.runTask('NewHeader')).resolves.toContain('process header')
    expect(monitor.lastNewHeader).toEqual(mockTip)
    expect(monitor.lastNewHeader).not.toBe(mockTip)

    findChainTipHeader.mockResolvedValueOnce({ ...mockTip, nonce: 2 })
    await expect(monitor.runTask('NewHeader')).rejects.toThrow('canonical block header')
    expect(monitor.lastNewHeader).toEqual(mockTip)
  })

  test.each<Chain>(['main', 'test', 'stn', 'ttn', 'tstn', 'regtest'])(
    'enforces proof of work when polling %s',
    async chain => {
      const { monitor, findChainTipHeader } = pollingMonitor(chain)
      await expect(monitor.runTask('NewHeader')).rejects.toThrow('proof-of-work-valid')
      expect(monitor.lastNewHeader).toBeUndefined()
      findChainTipHeader.mockResolvedValueOnce(genesisHeader(chain))
      await expect(monitor.runTask('NewHeader')).resolves.toContain('first header')
    }
  )

  test('task constructors reject negative, fractional, and excessive work controls', () => {
    const monitor = { storage: {} } as never
    expect(() => new TaskNewHeader(monitor, -1)).toThrow('triggerMsecs')
    expect(() => new TaskCheckForProofs(monitor, 1.5)).toThrow('triggerMsecs')
    expect(() => new TaskCheckNoSends(monitor, Number.MAX_SAFE_INTEGER)).toThrow('triggerMsecs')
    expect(() => new TaskFailAbandoned(monitor, -1)).toThrow('triggerMsecs')
    expect(() => new TaskReviewDoubleSpends(monitor, 0, 1001)).toThrow('reviewLimit')
    expect(() => new TaskReconcilePendingTransactions(monitor, 0, 0)).toThrow('reviewLimit')
    expect(() => new TaskReviewProvenTxs(monitor, 0, 1.5)).toThrow('maxHeightsPerRun')
    expect(() => new TaskSendWaiting(monitor, 0, 0, 0, 0, 0)).toThrow('chunkLimit')
  })
})
