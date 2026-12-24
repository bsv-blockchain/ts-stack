import { Beef, MerklePath, Script, Transaction } from '@bsv/sdk'
import { _tu } from '../../../../test/utils/TestUtilsWalletStorage'
import { WERR_NOT_ACTIVE } from '../../../sdk/WERR_errors'
import { EntityProvenTxReq } from '../../../storage/schema/entities/EntityProvenTxReq'
import { TaskSendWaiting } from '../TaskSendWaiting'
import { NoActiveRequestProfile } from '../../../storage/StorageReqWrite'
import { allowScheduledGroup, validScheduledRequests, type ScheduledBroadcast } from '../scheduledBroadcast'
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

function payment(id: number, batch?: string) {
  const tx = new Transaction()
  tx.addOutput({ satoshis: id, lockingScript: Script.fromHex('51') })
  const entry = row(id, batch)
  entry.txid = tx.id('hex')
  entry.rawTx = tx.toBinary()
  entry.created_at = new Date(1)
  entry.updated_at = new Date(2)
  return entry
}

test('strict scheduling accepts old signed originals but never duplicate, ineligible or malformed requests', () => {
  const req = new EntityProvenTxReq(payment(2))
  expect(validScheduledRequests([req])).toBe(true)
  expect(validScheduledRequests([])).toBe(false)
  expect(validScheduledRequests([req, req])).toBe(false)
  for (const change of [
    { attempts: -1 },
    { rebroadcastAttempts: 2.5 },
    { created_at: new Date(3) },
    { updated_at: new Date(Date.now() + 60000) },
    { provenTxReqId: 0 },
    { status: 'invalid' as const },
    { rawTx: [1] },
    { inputBEEF: undefined }
  ]) {
    expect(validScheduledRequests([new EntityProvenTxReq({ ...payment(2), ...change })])).toBe(false)
  }
  const beef = new Beef()
  beef.mergeTxidOnly(req.txid)
  expect(allowScheduledGroup([req], beef, [req.txid], undefined, true)).toBe(false)
  beef.mergeRawTx(req.rawTx)
  expect(allowScheduledGroup([req], beef, [req.txid], undefined, true)).toBe(true)
  beef.mergeRawTx(payment(3).rawTx)
  expect(allowScheduledGroup([req], beef, [req.txid], () => true, true)).toBe(false)
})

test('strict scheduling does not borrow another group member’s owner and reaches the next eligible group', async () => {
  const rows = [payment(2, 'batch'), payment(3, 'batch'), payment(4)]
  const f = setup(rows)
  f.monitor.options.requireProvenAncestors = true
  f.provider.mergeReqToBeefToShareExternally.mockImplementation(async (req, beef) => {
    beef.mergeRawTx(req.rawTx)
  })
  jest
    .spyOn(f.provider, 'findTransactions')
    .mockImplementation(async ({ partial }) => (partial.txid === rows[1].txid ? [] : [{ userId: 2, transactionId: 2 }]))
  expect(await f.task.runTask()).toContain('deferred: no active wallet profile')
  expect(f.allowScheduledBroadcast).toHaveBeenCalledTimes(1)
  expect(f.allowScheduledBroadcast).toHaveBeenCalledWith(expect.objectContaining({ rawTxids: [rows[2].txid] }))
  expect(f.postBeef).not.toHaveBeenCalled()
  expect(f.provider.updateProvenTxReqDynamics).not.toHaveBeenCalled()
})

test('a missing input during assembly does not increment attempts or mask a later group', async () => {
  const rows = [{ ...payment(2), attempts: 9 }, payment(3)]
  const f = setup(rows)
  f.monitor.options.requireProvenAncestors = true
  f.provider.mergeReqToBeefToShareExternally
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockImplementation(async (req, beef) => {
      beef.mergeRawTx(req.rawTx)
    })
  expect(await f.task.runTask()).toContain('deferred: parent proof unavailable')
  expect(f.allowScheduledBroadcast).toHaveBeenCalledWith(expect.objectContaining({ rawTxids: [rows[1].txid] }))
  expect(f.provider.updateProvenTxReqDynamics).not.toHaveBeenCalled()
  expect(f.postBeef).not.toHaveBeenCalled()
})

test('a change to the original bytes between review and reservation prevents handoff', async () => {
  const rows = [payment(2)]
  const f = setup(rows)
  f.monitor.options.requireProvenAncestors = true
  f.provider.mergeReqToBeefToShareExternally.mockImplementation(async (req, beef) => {
    beef.mergeRawTx(req.rawTx)
  })
  const selected = { ...rows[0] }
  f.allowScheduledBroadcast.mockImplementation(() => {
    rows[0].rawTx = [42]
    return true
  })
  expect(await f.task.processUnsent([selected])).toContain('deferred: scheduled request changed')
  expect(f.postBeef).not.toHaveBeenCalled()
  expect(f.provider.updateProvenTxReqDynamics).not.toHaveBeenCalled()
})

test('bad dates do not split a batch or set the next monitor delay to an invalid or distant time', async () => {
  for (const updated_at of [new Date(Number.NaN), new Date(Date.now() + 86_400_000)]) {
    const f = setup([payment(2, 'batch'), { ...payment(3, 'batch'), updated_at }, payment(4)])
    f.monitor.options.requireProvenAncestors = true
    f.provider.mergeReqToBeefToShareExternally.mockImplementation(async (req, beef) => {
      beef.mergeRawTx(req.rawTx)
    })
    await f.task.runTask()
    expect(f.allowScheduledBroadcast).toHaveBeenCalledTimes(1)
    expect(f.allowScheduledBroadcast).toHaveBeenCalledWith(expect.objectContaining({ rawTxids: [payment(4).txid] }))
    expect(f.task.triggerNextMsecs).toBe(f.task.triggerMsecs)
  }
})

test('strict batches need a common owner even when each member has a separate active profile', async () => {
  const rows = [payment(2, 'group'), payment(3, 'group'), payment(4)]
  const f = setup(rows)
  f.monitor.options.requireProvenAncestors = true
  jest.spyOn(f.provider, 'findTransactions').mockImplementation(async ({ partial }) => {
    const userId = partial.txid === rows[0].txid ? 2 : 3
    return [{ userId, transactionId: userId }]
  })
  f.provider.mergeReqToBeefToShareExternally.mockImplementation(async (req, beef) => {
    beef.mergeRawTx(req.rawTx)
  })
  expect(await f.task.runTask()).toContain('deferred: no shared active owner for atomic broadcast')
  expect(f.allowScheduledBroadcast).toHaveBeenCalledTimes(1)
  expect(f.allowScheduledBroadcast).toHaveBeenCalledWith(expect.objectContaining({ rawTxids: [rows[2].txid] }))
  expect(f.provider.updateProvenTxReqDynamics).not.toHaveBeenCalled()
  expect(f.postBeef).not.toHaveBeenCalled()
})

test('a changed sibling or failed second write cannot strand the first payment on its final retry', async () => {
  const ctx = await _tu.createLegacyWalletSQLiteCopy('scheduled-batch-atomic')
  const storage = ctx.activeStorage
  try {
    _tu.mockPostServicesAsSuccess([ctx])
    const { user } = await storage.findOrInsertUser(ctx.identityKey)
    const ids: number[] = []
    for (const index of [2, 3]) {
      const { txid, rawTx } = payment(index)
      const inputBEEF = new Beef().toBinary()
      const { tx } = await _tu.insertTestTransaction(storage, user, false, {
        txid,
        rawTx,
        inputBEEF,
        status: 'unprocessed'
      })
      const req = EntityProvenTxReq.fromTxid(txid, rawTx, inputBEEF)
      req.status = 'unsent'
      req.batch = 'scheduled-atomic-test'
      req.rebroadcastAttempts = 1
      req.addNotifyTransactionId(tx.transactionId)
      ids.push(await storage.insertProvenTxReq(req.toApi()))
    }
    const saved = () => Promise.all(ids.map(id => EntityProvenTxReq.fromStorageId(storage, id)))
    const send = async () => task.processUnsent((await saved()).map(req => req.toApi()))
    const initial = (await saved()).map(req => req.toApi())
    const find = storage.findProvenTxReqs.bind(storage)
    const allow = jest
      .fn(() => true)
      .mockImplementationOnce(() => {
        // Simulate a concurrent change discovered when re-reading the second row under its write lock.
        jest.spyOn(storage, 'findProvenTxReqs').mockImplementation(async args => {
          const rows = await find(args)
          if (args.trx && args.partial.provenTxReqId === ids[1]) rows[0].attempts++
          return rows
        })
        return true
      })
    const task = new TaskSendWaiting({
      storage: ctx.storage,
      options: { requireProvenAncestors: true, maxRebroadcastAttempts: 1, allowScheduledBroadcast: allow }
    } as unknown as Monitor)
    expect(await send()).toContain('deferred: scheduled request changed')
    jest.restoreAllMocks()
    expect((await saved()).map(req => req.toApi())).toEqual(initial)
    const update = storage.updateProvenTxReqDynamics.bind(storage)
    const writes = jest
      .spyOn(storage, 'updateProvenTxReqDynamics')
      .mockImplementationOnce(update)
      .mockRejectedValueOnce(new Error('second write failed'))
    await expect(send()).rejects.toThrow('second write failed')
    expect(writes).toHaveBeenCalledTimes(2)
    writes.mockRestore()
    expect((await saved()).map(req => req.toApi())).toEqual(initial)
    expect(ctx.services.postBeef).not.toHaveBeenCalled()

    // A provider can resolve successfully even when the second reservation matched no row.
    for (const count of [0, 2]) {
      const mismatch = jest
        .spyOn(storage, 'updateProvenTxReqDynamics')
        .mockImplementationOnce(update)
        .mockResolvedValueOnce(count)
      expect(await send()).toContain('deferred: scheduled request changed')
      expect(mismatch).toHaveBeenCalledTimes(2)
      mismatch.mockRestore()
      expect((await saved()).map(req => req.toApi())).toEqual(initial)
      expect(ctx.services.postBeef).not.toHaveBeenCalled()
    }

    expect(await send()).toContain('post.status success')
    expect(ctx.services.postBeef).toHaveBeenCalledTimes(1)
    expect((await saved()).map(req => req.status)).toEqual(['unmined', 'unmined'])
  } finally {
    jest.restoreAllMocks()
    await ctx.storage.destroy()
  }
})
