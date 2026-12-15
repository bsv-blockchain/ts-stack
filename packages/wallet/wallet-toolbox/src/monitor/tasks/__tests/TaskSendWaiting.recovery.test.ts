import { Beef, MerklePath, Script, Transaction } from '@bsv/sdk'
import { WERR_INVALID_MERKLE_ROOT, WERR_NOT_ACTIVE } from '../../../sdk/WERR_errors'
import { EntityProvenTxReq } from '../../../storage/schema/entities/EntityProvenTxReq'
import { TaskSendWaiting } from '../TaskSendWaiting'
import { NoActiveRequestProfile } from '../../../storage/StorageReqWrite'
import { allowScheduledGroup, type ScheduledBroadcast } from '../scheduledBroadcast'
import type { Monitor } from '../../Monitor'
import type { TableProvenTxReq } from '../../../storage/schema/tables/TableProvenTxReq'

function row(id: number, batch?: string) {
  const req = EntityProvenTxReq.fromTxid(id.toString(16).padStart(64, '0'), [1], [1])
  req.id = id
  req.status = 'unsent'
  req.updated_at = new Date(0)
  req.addNotifyTransactionId(id)
  req.batch = batch
  return req.toApi()
}

function setup(rows: TableProvenTxReq[], chunkLimit = 100) {
  const checked: number[] = []
  const findProvenTxReqs = jest.fn(async ({ partial, status, paged }) => {
    const selected = rows.filter(
      row =>
        (partial.batch == null || partial.batch === row.batch) &&
        (partial.provenTxReqId == null || partial.provenTxReqId === row.provenTxReqId) &&
        (status == null || status.includes(row.status))
    )
    return paged == null ? selected : selected.slice(paged.offset, paged.offset + paged.limit)
  })
  const allowScheduledBroadcast = jest.fn(() => false)
  const postBeef = jest.fn()
  const provider = {
    supportsPrimaryWriteFences: async () => true,
    findProvenTxReqs,
    findTransactions: async ({ partial }: { partial: { txid: string } }) => {
      const userId = parseInt(partial.txid, 16)
      checked.push(userId)
      return [{ transactionId: userId, userId }]
    },
    findUsers: async ({ partial }: { partial: { userId: number } }) => [partial],
    activeWriteTransaction: async ({ userId }: { userId: number }) => {
      if (userId === 1) throw new WERR_NOT_ACTIVE('inactive')
      return {
        prepareOutsideManager: true,
        assertCurrent: async () => {},
        transaction: async (work: () => Promise<void>) => await work()
      }
    },
    isStorageProvider: () => true,
    updateProvenTxReqDynamics: jest.fn(),
    mergeReqToBeefToShareExternally: jest.fn(),
    getServices: () => ({ postBeef })
  }
  const monitor = {
    options: { allowScheduledBroadcast },
    storage: {
      findProvenTxReqs,
      runAsStorageProvider: async (work: (p: typeof provider) => Promise<unknown>) => await work(provider)
    }
  } as unknown as Monitor
  return {
    task: new TaskSendWaiting(monitor, 80, 0, 300_000, 10, chunkLimit),
    checked,
    provider,
    monitor,
    allowScheduledBroadcast,
    postBeef
  }
}

test('defers an inactive owner only before transport and advances to an unrelated group', async () => {
  const f = setup([row(1), row(2)])
  const result = await f.task.runTask()
  expect(result).toContain('deferred: no active wallet profile')
  expect(result).toContain('deferred: incomplete or held broadcast group')
  expect(f.checked).toEqual([1, 2])
  expect(f.allowScheduledBroadcast).toHaveBeenCalledTimes(1)
  expect(f.provider.updateProvenTxReqDynamics).not.toHaveBeenCalled()
  expect(f.postBeef).not.toHaveBeenCalled()
})

test('an orphaned proof defers only its scheduled group before handoff', async () => {
  const f = setup([row(2), row(3)])
  const stale = new WERR_INVALID_MERKLE_ROOT('00'.repeat(32), 100, '11'.repeat(32), row(2).txid)
  f.provider.mergeReqToBeefToShareExternally.mockImplementationOnce((_, beef: Beef) => {
    beef.mergeBump(MerklePath.fromCoinbaseTxidAndHeight(row(2).txid, 100))
  })
  Object.assign(f.provider, {
    getServices: () => ({
      postBeef: f.postBeef,
      getChainTracker: async () => ({
        isValidRootForHeight: async () => {
          throw stale
        }
      })
    })
  })
  const result = await f.task.runTask()
  expect(result).toContain('deferred: awaiting a canonical input proof')
  expect(f.checked).toEqual([2, 3])
  expect(f.allowScheduledBroadcast).toHaveBeenCalledTimes(1)
  expect(f.provider.updateProvenTxReqDynamics).not.toHaveBeenCalled()
  expect(f.postBeef).not.toHaveBeenCalled()
})

test('advances bounded pages independently for retry and first-send passes and wraps at the tail', async () => {
  const f = setup([row(1), row(2)], 1)
  await f.task.runTask()
  f.task.includeSending = false
  await f.task.runTask()
  await f.task.runTask()
  await f.task.runTask()
  await f.task.runTask()
  f.task.includeSending = true
  await f.task.runTask()
  expect(f.checked).toEqual([1, 1, 2, 1, 2])
})

test('mixed-age owners and mixed statuses cannot split a group or borrow authority', async () => {
  const rows = [row(2, 'group'), row(1, 'group'), row(3)]
  const f = setup(rows)
  expect(await f.task.runTask()).toContain('deferred: no active wallet profile')
  expect(f.allowScheduledBroadcast).toHaveBeenCalledTimes(1)
  rows[1].status = 'sending'
  f.task.includeSending = false
  expect(await f.task.runTask()).toContain('mixed or changed atomic batch')
  expect(f.allowScheduledBroadcast).toHaveBeenCalledTimes(2)
  expect(f.postBeef).not.toHaveBeenCalled()
})

test('does not consume a transport, provider or unexpected owner error as a deferred request', async () => {
  const f = setup([row(2), row(3)])
  f.allowScheduledBroadcast.mockReturnValue(true)
  const lost = new NoActiveRequestProfile()
  f.postBeef.mockRejectedValueOnce(lost)
  await expect(f.task.runTask()).rejects.toBe(lost)
  expect(f.postBeef).toHaveBeenCalledTimes(1)
  const fault = new Error('storage failure')
  jest.spyOn(f.provider, 'activeWriteTransaction').mockRejectedValueOnce(fault)
  await expect(f.task.runTask()).rejects.toBe(fault)
})

test('a host sees only submission metadata, can hold unproven ancestors and fails closed', () => {
  const req = new EntityProvenTxReq(row(4))
  const extra = new Transaction()
  extra.addOutput({ satoshis: 10, lockingScript: Script.fromHex('51') })
  const beef = new Beef()
  beef.mergeTransaction(extra)
  const hold = jest.fn((_group: ScheduledBroadcast) => false)
  expect(allowScheduledGroup([req], beef, [req.txid], hold)).toBe(false)
  const group = hold.mock.calls[0][0]
  expect(group.unprovenAncestors).toEqual([extra.id('hex')])
  expect(group.requests[0]).not.toHaveProperty('rawTx')
  expect(
    allowScheduledGroup([req], beef, [req.txid], () => {
      throw new Error('unavailable')
    })
  ).toBe(false)
  expect(allowScheduledGroup([req], beef, [], () => true)).toBe(false)
})

test('a host can defer a group containing a proved raw parent without treating a txid-only reference as bytes', () => {
  const parent = new Transaction()
  parent.addOutput({ satoshis: 10, lockingScript: Script.fromHex('51') })
  const parentId = parent.id('hex')
  parent.merklePath = MerklePath.fromCoinbaseTxidAndHeight(parentId, 100)
  const child = new Transaction()
  child.addInput({ sourceTXID: parentId, sourceOutputIndex: 0, unlockingScript: Script.fromHex('') })
  child.addOutput({ satoshis: 9, lockingScript: Script.fromHex('51') })
  const childId = child.id('hex')
  const req = new EntityProvenTxReq({ ...row(4), txid: childId })
  const beef = new Beef()
  beef.mergeTransaction(parent)
  beef.mergeTransaction(child)
  beef.mergeTxidOnly(row(5).txid)
  const policy = jest.fn((group: ScheduledBroadcast) => !group.rawTxids.includes(parentId))
  expect(allowScheduledGroup([req], beef, [childId], policy)).toBe(false)
  const [group] = policy.mock.calls[0]
  expect(group.unprovenAncestors).toEqual([])
  expect(group.rawTxids).toEqual([parentId, childId])
  const reference = new Beef()
  reference.mergeTxidOnly(parentId)
  reference.mergeTransaction(child)
  expect(allowScheduledGroup([req], reference, [childId], policy)).toBe(true)
})

test('a capped unresolved request retains proof monitoring and does not prevent another group from sending', async () => {
  const held = { ...row(2), status: 'sending' as const, rebroadcastAttempts: 1 }
  const f = setup([held, row(3)])
  f.monitor.options.maxRebroadcastAttempts = 1
  expect(await f.task.runTask()).toContain('unconfirmed submission at retry limit')
  expect(f.checked).toEqual([3])
  expect(f.allowScheduledBroadcast).toHaveBeenCalledTimes(1)
  expect(f.postBeef).not.toHaveBeenCalled()
})

test('a status change or an incomplete first-send reservation does not split a batch', async () => {
  for (const status of ['nosend', 'unprocessed'] as const) {
    const f = setup([row(2, 'group'), { ...row(3, 'group'), status }, row(4)])
    expect(await f.task.runTask()).toContain('mixed or changed atomic batch')
    expect(f.checked).toEqual([4])
    expect(f.postBeef).not.toHaveBeenCalled()
  }
})

test('a repeated final merge failure retains every member and holds only its own group', async () => {
  const rows = [row(2, 'group'), { ...row(3, 'group'), attempts: 7 }, row(4)]
  const f = setup(rows)
  f.provider.mergeReqToBeefToShareExternally.mockImplementation(async req => {
    if (req.provenTxReqId === 3) throw new Error('read failed')
  })
  expect(await f.task.runTask()).toContain('deferred: incomplete or held broadcast group')
  expect(f.provider.updateProvenTxReqDynamics).toHaveBeenCalledWith(
    3,
    expect.objectContaining({ status: 'unsent', attempts: 8 }),
    undefined
  )
  expect(f.allowScheduledBroadcast).toHaveBeenCalledTimes(1)
  expect(f.allowScheduledBroadcast).toHaveBeenCalledWith(
    expect.objectContaining({ requests: [expect.objectContaining({ txid: rows[2].txid })] })
  )
  expect(f.postBeef).not.toHaveBeenCalled()
})

test('a monitor poll that is not due cannot consume the next stale-sending pass', () => {
  const { task } = setup([])
  task.lastRunMsecsSinceEpoch = 400_000
  task.lastSendingRunMsecsSinceEpoch = 1
  expect(task.trigger(400_001).run).toBe(false)
  expect(task.trigger(400_011).run).toBe(true)
  expect(task.includeSending).toBe(true)
})
