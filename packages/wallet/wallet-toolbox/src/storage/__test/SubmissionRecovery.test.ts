import { Beef } from '@bsv/sdk'
import { TaskCheckForProofs, getProofs } from '../../monitor/tasks/TaskCheckForProofs'
import { TaskSendWaiting } from '../../monitor/tasks/TaskSendWaiting'
import { TaskFailAbandoned } from '../../monitor/tasks/TaskFailAbandoned'
import { _tu } from '../../../test/utils/TestUtilsWalletStorage'
import { EntityProvenTxReq } from '../schema/entities/EntityProvenTxReq'
import { shareReqsWithWorld } from '../methods/processAction'

test('an interrupted immediate post retains the original action, prevents an abort and keeps inputs reserved', async () => {
  const ctx = await _tu.createLegacyWalletSQLiteCopy('immediate-post-lost-reply', 'legacy')
  try {
    await _tu.installOfflineLegacyChainTracker(ctx)
    const { activeStorage: storage, userId } = ctx
    const signed = await ctx.wallet.createAction({
      description: 'single original for interrupted post',
      outputs: [{ satoshis: 741, lockingScript: '51', outputDescription: 'synthetic payment' }],
      options: { noSend: true, randomizeOutputs: false }
    })
    const txid = signed.txid!
    const getRequest = async () => (await EntityProvenTxReq.fromStorageTxid(storage, txid))!
    const getTx = async () => (await storage.findTransactions({ partial: { userId, txid }, noRawTx: true }))[0]
    const original = await getTx()
    const auth = { userId, identityKey: ctx.identityKey, isActive: true }
    const inputs = async () =>
      (await storage.findOutputs({ partial: { userId, spentBy: original.transactionId } })).map(row => ({
        id: row.outputId,
        spendable: row.spendable
      }))
    const reserved = await inputs()
    expect(reserved.length).toBeGreaterThan(0)
    expect(reserved.every(row => !row.spendable)).toBe(true)
    const provider = jest.spyOn(ctx.services, 'postBeef').mockImplementation(async () => {
      throw new Error('no reply')
    })
    const write = jest
      .spyOn(storage, 'updateProvenTxReqDynamics')
      .mockRejectedValueOnce(new Error('reservation failed'))
    await expect(shareReqsWithWorld(storage, userId, [txid], false)).rejects.toThrow('reservation failed')
    write.mockRestore()
    expect(provider).not.toHaveBeenCalled()
    expect((await getTx()).status).toBe('nosend')
    expect((await getRequest()).status).toBe('nosend')
    expect(await inputs()).toEqual(reserved)

    await expect(shareReqsWithWorld(storage, userId, [txid], false)).rejects.toThrow('no reply')
    expect(provider).toHaveBeenCalledTimes(1)
    expect((await getTx()).status).toBe('sending')
    const pending = await getRequest()
    expect(pending.status).toBe('sending')
    expect(pending.submissionAttempted).toBe(true)
    expect(pending.wasBroadcast).toBe(false)
    await expect(storage.abortAction(auth, { reference: original.reference })).rejects.toMatchObject({
      code: 'WERR_INVALID_PARAMETER'
    })

    // Previously persisted, signed transaction with a lost reply and no attempt marker.
    await storage.updateTransaction(original.transactionId, { status: 'unprocessed', updated_at: new Date(0) })
    await storage.updateProvenTxReq(pending.id, { status: 'unprocessed', history: '{}' })
    await expect(storage.abortAction(auth, { reference: original.reference })).resolves.toEqual({ aborted: false })
    await new TaskFailAbandoned(ctx.monitor!).runTask()
    expect((await getTx()).status).toBe('unprocessed')
    expect((await getRequest()).status).toBe('unprocessed')
    expect(await inputs()).toEqual(reserved)
    expect(provider).toHaveBeenCalledTimes(1)

    // A local lookup failure after a recorded attempt does not invalidate that request.
    await storage.updateProvenTxReq(pending.id, { status: 'sending', attempts: 7 })
    jest.spyOn(storage, 'mergeReqToBeefToShareExternally').mockRejectedValueOnce(new Error('local read failed'))
    const retried = await storage.attemptToPostReqsToNetwork([await getRequest()])
    expect(retried.details[0].status).toBe('serviceError')
    expect((await getRequest()).status).toBe('sending')
    expect(await inputs()).toEqual(reserved)
    expect(provider).toHaveBeenCalledTimes(1)

    // No provider receipt is an ambiguous result even when the post call
    // itself resolves. Exceeding the proof wait budget must retain the inputs.
    provider.mockResolvedValueOnce([])
    const retry = await storage.attemptToPostReqsToNetwork([await getRequest()])
    expect(retry.details[0].status).toBe('serviceError')
    expect(provider).toHaveBeenCalledTimes(2)
    const monitor = ctx.monitor!
    monitor.options.unprovenAttemptsLimitTest = 1
    monitor.options.unprovenAttemptsLimitMain = 1
    const result = await getProofs(
      new TaskCheckForProofs(monitor),
      [(await getRequest()).toApi()],
      Number.MAX_SAFE_INTEGER
    )
    expect(result.invalid).toHaveLength(0)
    expect(result.processed).toEqual([{ provenTxReqId: pending.id, status: 'unsent' }])
    expect((await getRequest()).rebroadcastAttempts).toBe(1)
    expect((await getRequest()).wasBroadcast).toBe(false)
    expect((await getTx()).status).toBe('sending')
    expect(await inputs()).toEqual(reserved)
    expect(provider).toHaveBeenCalledTimes(2)
  } finally {
    await ctx.wallet.destroy()
  }
})

test('a failed second BEEF merge cannot submit a prefix of an immediate sendWith group', async () => {
  const ctx = await _tu.createLegacyWalletSQLiteCopy('immediate-group-merge-failure', 'legacy')
  try {
    await _tu.installOfflineLegacyChainTracker(ctx)
    const { activeStorage: storage, userId } = ctx
    const txids: string[] = []
    for (const satoshis of [741, 742]) {
      const payment = await ctx.wallet.createAction({
        description: 'immediate grouped payment',
        outputs: [{ satoshis, lockingScript: '51', outputDescription: 'synthetic payment' }],
        options: { noSend: true, randomizeOutputs: false }
      })
      txids.push(payment.txid!)
    }
    const prepared = await storage.getReqsAndBeefToShareWithWorld(txids, [])
    expect(prepared.details.map(detail => detail.status)).toEqual(['readyToSend', 'readyToSend'])
    const post = jest.spyOn(ctx.services, 'postBeef').mockResolvedValue([])
    const merge = storage.mergeReqToBeefToShareExternally.bind(storage)
    jest.spyOn(storage, 'mergeReqToBeefToShareExternally').mockImplementation(async (...args) => {
      if (args[0].txid === txids[1]) throw new Error('local merge interrupted')
      return await merge(...args)
    })
    const result = await shareReqsWithWorld(storage, userId, txids, false, prepared)
    expect(post).not.toHaveBeenCalled()
    expect(result.ndr).toEqual(txids.map(txid => ({ txid, status: 'serviceError' })))
    for (const txid of txids) {
      const req = await EntityProvenTxReq.fromStorageTxid(storage, txid)
      expect(req?.status).toBe('nosend')
      expect(req?.submissionAttempted).toBe(false)
      expect(req?.wasBroadcast).toBe(false)
    }
  } finally {
    await ctx.wallet.destroy()
  }
})

test('a timeout after an attempted handoff can retry only the original and does not assert acceptance', () => {
  const req = EntityProvenTxReq.fromTxid('aa'.repeat(32), [1], [])
  req.status = 'sending'
  expect(req.wasBroadcast).toBe(false)
  expect(req.applyProofTimeout(1)).toEqual({ action: 'rebroadcast', rebroadcastAttempts: 1 })
  expect(req.status).toBe('unsent')
  expect(req.submissionAttempted).toBe(true)
  expect(req.wasBroadcast).toBe(false)
  expect(req.holdUnconfirmedSubmission(1)).toBe(true)
  expect(req.holdUnconfirmedSubmission(0)).toBe(false)
  req.status = 'sending'
  expect(req.applyProofTimeout(1)).toEqual({ action: 'hold', rebroadcastAttempts: 1 })
  expect(req.status).toBe('sending')
  const neverSent = EntityProvenTxReq.fromTxid('bb'.repeat(32), [1], [])
  neverSent.status = 'unknown'
  expect(neverSent.applyProofTimeout()).toEqual({ action: 'invalid', rebroadcastAttempts: 0 })
})

test('legacy sending rows without history retain attempt evidence through their first proof timeout', () => {
  const row = EntityProvenTxReq.fromTxid('cc'.repeat(32), [1], []).toApi()
  const req = new EntityProvenTxReq({ ...row, status: 'sending', history: '{}' })
  expect(req.applyProofTimeout().action).toBe('rebroadcast')
  const reloaded = new EntityProvenTxReq(req.toApi())
  expect(reloaded.status).toBe('unsent')
  expect(reloaded.submissionAttempted).toBe(true)
  expect(reloaded.wasBroadcast).toBe(false)
})

test('only a fresh, single delayed request can be cancelled and stale scheduling cannot revive it', async () => {
  const ctx = await _tu.createLegacyWalletSQLiteCopy('queued-abort-race', 'legacy')
  try {
    const { activeStorage: storage, userId } = ctx
    const reference = 'Sfh42EBViQ=='
    const [row] = await storage.findTransactions({ partial: { userId, reference }, noRawTx: true })
    const txid = row.txid!
    const queued = (await EntityProvenTxReq.fromStorageTxid(storage, txid))!
    expect(queued.status).toBe('unsent')
    const auth = { userId, identityKey: ctx.identityKey, isActive: true }
    const post = jest.spyOn(ctx.services, 'postBeef').mockResolvedValue([])
    const before = { ...queued.api }
    const stale = {
      beef: new Beef(),
      details: [{ txid, req: before, status: 'readyToSend' as const }]
    }

    for (const patch of [
      { attempts: 1 },
      { rebroadcastAttempts: 1 },
      { batch: 'another-approval' },
      { wasBroadcast: true },
      { notify: '{}' },
      { history: JSON.stringify({ notes: [{ what: 'submissionStarted' }] }) }
    ]) {
      await storage.updateProvenTxReq(queued.id, patch)
      await expect(storage.abortAction(auth, { reference })).resolves.toEqual({ aborted: false })
      await storage.updateProvenTxReq(queued.id, {
        attempts: 0,
        rebroadcastAttempts: 0,
        batch: undefined,
        wasBroadcast: false,
        notify: before.notify,
        history: before.history
      })
    }
    queued.status = 'unknown'
    queued.history = {}
    queued.status = 'unsent'
    await storage.updateProvenTxReq(queued.id, { history: queued.apiHistory })
    await expect(storage.abortAction(auth, { reference })).resolves.toEqual({ aborted: true })
    await expect(shareReqsWithWorld(storage, userId, [txid], true, stale)).rejects.toMatchObject({
      code: 'WERR_INVALID_OPERATION'
    })
    expect((await EntityProvenTxReq.fromStorageTxid(storage, txid))?.status).toBe('invalid')
    expect(post).not.toHaveBeenCalled()
  } finally {
    await ctx.wallet.destroy()
  }
})

test('a stale delayed member rolls back the whole queue and every sender status', async () => {
  const ctx = await _tu.createLegacyWalletSQLiteCopy('delayed-group-race', 'legacy')
  try {
    await _tu.installOfflineLegacyChainTracker(ctx)
    const { activeStorage: storage, userId } = ctx
    const txids: string[] = []
    for (const satoshis of [741, 742]) {
      const payment = await ctx.wallet.createAction({
        description: 'delayed group preparation',
        outputs: [{ satoshis, lockingScript: '51', outputDescription: 'synthetic payment' }],
        options: { noSend: true, randomizeOutputs: false }
      })
      txids.push(payment.txid!)
    }
    const prepared = await storage.getReqsAndBeefToShareWithWorld(txids, [])
    const post = jest.spyOn(ctx.services, 'postBeef').mockResolvedValue([])
    await storage.updateProvenTxReq(prepared.details[1].req!.provenTxReqId, { status: 'invalid' })
    await expect(shareReqsWithWorld(storage, userId, txids, true, prepared)).rejects.toMatchObject({
      code: 'WERR_INVALID_OPERATION'
    })
    const original = await EntityProvenTxReq.fromStorageTxid(storage, txids[0])
    expect(original?.status).toBe('nosend')
    expect(original?.batch).toBeUndefined()
    for (const txid of txids) {
      const [row] = await storage.findTransactions({ partial: { userId, txid }, noRawTx: true })
      expect(row.status).toBe('nosend')
    }
    const ready = await storage.findProvenTxReqs({ partial: {}, txids, status: ['unsent', 'sending'] })
    await new TaskSendWaiting(ctx.monitor!).processUnsent(ready)
    expect(post).not.toHaveBeenCalled()
    await storage.updateProvenTxReq(prepared.details[1].req!.provenTxReqId, { status: 'nosend' })
    await shareReqsWithWorld(storage, userId, txids, true)
    const group = await storage.findProvenTxReqs({ partial: {}, txids, status: ['unsent'] })
    expect(group).toHaveLength(2)
    expect(group[0].batch).toBeTruthy()
    expect(group[1].batch).toBe(group[0].batch)
    await new TaskSendWaiting(ctx.monitor!).processUnsent(group)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0][1].slice().sort()).toEqual(txids.slice().sort())
  } finally {
    await ctx.wallet.destroy()
  }
})

test('overlapping delayed or immediate submissions cannot split a queued group', async () => {
  const ctx = await _tu.createLegacyWalletSQLiteCopy('overlapping-send-groups', 'legacy')
  try {
    await _tu.installOfflineLegacyChainTracker(ctx)
    const { activeStorage: storage, userId } = ctx
    const post = jest.spyOn(ctx.services, 'postBeef').mockResolvedValue([])
    const txids: string[] = []
    for (const satoshis of [741, 742, 743]) {
      const payment = await ctx.wallet.createAction({
        description: 'scheduled group membership',
        outputs: [{ satoshis, lockingScript: '51', outputDescription: 'synthetic payment' }],
        options: { noSend: true, randomizeOutputs: false }
      })
      txids.push(payment.txid!)
    }
    const [a, b, c] = txids
    const load = async (txid: string) => (await EntityProvenTxReq.fromStorageTxid(storage, txid))!
    await shareReqsWithWorld(storage, userId, [a, b], true)
    const original = (await load(a)).batch
    expect(original).toBeTruthy()
    await expect(storage.attemptToPostReqsToNetwork([await load(b)])).rejects.toMatchObject({
      code: 'WERR_INVALID_OPERATION'
    })
    for (const delayed of [true, false]) {
      for (const proposed of [[c, b], [b], [a, b, c]]) {
        await expect(shareReqsWithWorld(storage, userId, proposed, delayed)).rejects.toMatchObject({
          code: 'WERR_INVALID_OPERATION'
        })
      }
      for (const txid of [a, b]) {
        expect(await load(txid)).toMatchObject({ batch: original, status: 'unsent' })
      }
      expect((await load(c)).batch).toBeUndefined()
      expect((await load(c)).status).toBe('nosend')
      expect(post).not.toHaveBeenCalled()
    }
    // Order does not change membership. Replaying the exact group must retain
    // the original batch identifier, including when it is submitted immediately.
    await shareReqsWithWorld(storage, userId, [b, a], true)
    expect((await load(b)).batch).toBe(original)
    await shareReqsWithWorld(storage, userId, [a, b], false)
    expect((await load(a)).batch).toBe(original)
    expect((await load(b)).batch).toBe(original)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0][1].slice().sort()).toEqual([a, b].sort())

    // A later partial acceptance removes the accepted member from retries.
    await storage.updateProvenTxReq((await load(a)).id, { status: 'unmined' })
    await shareReqsWithWorld(storage, userId, [b, a], false)
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls[1][1]).toEqual([b])
    expect((await load(b)).batch).toBe(original)

    // A recipient can independently obtain evidence for an already accepted
    // member without disturbing its outstanding sibling.
    const { user: recipient } = await storage.findOrInsertUser('02' + '22'.repeat(32))
    const accepted = await load(a)
    const proof = await storage.getReqsAndBeefToShareWithWorld([a], [])
    await storage.mergeReqToBeefToShareExternally(accepted.toApi(), proof.beef, [])
    post.mockRejectedValueOnce(new Error('recipient reply lost'))
    await expect(
      storage.internalizeAction(recipient, {
        tx: proof.beef.toBinaryAtomic(a),
        description: 'recipient submission',
        outputs: [{ outputIndex: 0, protocol: 'basket insertion', insertionRemittance: { basket: 'received' } }]
      })
    ).rejects.toThrow('recipient reply lost')
    expect(post.mock.calls[2][1]).toEqual([a])
    expect(await load(a)).toMatchObject({ batch: original, status: 'unmined' })
    expect((await load(b)).batch).toBe(original)
  } finally {
    await ctx.wallet.destroy()
  }
})

test('a new action that names a member of a queued group is refused before it is signed into storage', async () => {
  const ctx = await _tu.createLegacyWalletSQLiteCopy('new-action-queued-group', 'legacy')
  try {
    await _tu.installOfflineLegacyChainTracker(ctx)
    const { activeStorage: storage, userId } = ctx
    const auth = { userId, identityKey: ctx.identityKey, isActive: true }
    const post = jest.spyOn(ctx.services, 'postBeef').mockResolvedValue([])
    const create = async (satoshis: number, options: object) =>
      await ctx.wallet.createAction({
        description: 'queued group membership',
        outputs: [{ satoshis, lockingScript: '51', outputDescription: 'synthetic payment' }],
        options: { randomizeOutputs: false, ...options }
      })
    const a = (await create(741, { noSend: true })).txid!
    const b = (await create(742, { noSend: true })).txid!
    const c = (await create(743, { sendWith: [a, b], acceptDelayedBroadcast: true })).txid!
    const load = async (txid: string) => (await EntityProvenTxReq.fromStorageTxid(storage, txid))!
    const group = (await load(a)).batch
    expect(group).toBeTruthy()
    const rows = async () => await storage.findTransactions({ partial: { userId }, noRawTx: true })
    const requests = async () => (await storage.findProvenTxReqs({ partial: {} })).length

    for (const acceptDelayedBroadcast of [true, false]) {
      const before = await rows()
      const requestCount = await requests()
      await expect(create(744, { sendWith: [a], acceptDelayedBroadcast })).rejects.toMatchObject({
        code: 'WERR_INVALID_OPERATION'
      })
      // The refusal comes before the signed transaction reaches storage: the
      // action stays an unsigned draft that the caller can abort.
      expect(await requests()).toBe(requestCount)
      const added = (await rows()).filter(row => !before.some(old => old.transactionId === row.transactionId))
      expect(added.map(row => [row.status, row.txid])).toEqual([['unsigned', undefined]])
      await expect(storage.abortAction(auth, { reference: added[0].reference })).resolves.toEqual({ aborted: true })
      expect(await storage.findOutputs({ partial: { userId, spentBy: added[0].transactionId } })).toEqual([])
      for (const txid of [a, b, c]) expect(await load(txid)).toMatchObject({ batch: group, status: 'unsent' })
      expect(post).not.toHaveBeenCalled()
    }

    // An accepted member needs no further submission, so a new action that
    // names it is still allowed and does not change the outstanding group.
    await storage.updateProvenTxReq((await load(a)).id, { status: 'unmined' })
    const later = (await create(745, { sendWith: [a], acceptDelayedBroadcast: true })).txid!
    expect((await load(later)).status).toBe('unsent')
    expect((await load(later)).batch).toBeUndefined()
    for (const txid of [b, c]) expect(await load(txid)).toMatchObject({ batch: group, status: 'unsent' })
  } finally {
    await ctx.wallet.destroy()
  }
})

test('a competing queue claim after preflight leaves the new immediate member cancellable', async () => {
  const ctx = await _tu.createLegacyWalletSQLiteCopy('queued-after-preflight', 'legacy')
  try {
    await _tu.installOfflineLegacyChainTracker(ctx)
    const { activeStorage: storage, userId } = ctx
    const post = jest.spyOn(ctx.services, 'postBeef').mockResolvedValue([])
    const create = async (satoshis: number, options: object) =>
      await ctx.wallet.createAction({
        description: 'race for group membership',
        outputs: [{ satoshis, lockingScript: '51', outputDescription: 'synthetic payment' }],
        options: { randomizeOutputs: false, ...options }
      })
    const a = (await create(746, { noSend: true })).txid!
    const b = (await create(747, { noSend: true })).txid!
    const lookup = storage.getReqsAndBeefToShareWithWorld.bind(storage)
    const load = async (txid: string) => (await EntityProvenTxReq.fromStorageTxid(storage, txid))!
    let newId = ''
    jest.spyOn(storage, 'getReqsAndBeefToShareWithWorld').mockImplementationOnce(async (...args) => {
      newId = args[0][1]
      await shareReqsWithWorld(storage, userId, [a, b], true)
      return await lookup(...args)
    })
    await expect(create(748, { sendWith: [a], acceptDelayedBroadcast: false })).rejects.toMatchObject({
      code: 'WERR_INVALID_OPERATION'
    })
    expect(newId).toHaveLength(64)
    expect(await load(newId)).toMatchObject({ status: 'nosend', submissionAttempted: false })
    const [added] = await storage.findTransactions({ partial: { txid: newId, userId }, noRawTx: true })
    expect(added.status).toBe('nosend')
    jest.spyOn(ctx.services, 'getStatusForTxids').mockResolvedValue({
      name: 'offline',
      status: 'success',
      results: [{ txid: newId, status: 'unknown', depth: undefined }]
    })
    const auth = { userId, identityKey: ctx.identityKey, isActive: true }
    await expect(storage.abortAction(auth, { reference: added.reference })).resolves.toEqual({ aborted: true })
    expect(await storage.findOutputs({ partial: { userId, spentBy: added.transactionId } })).toEqual([])
    const group = (await load(a)).batch
    expect(group).toBeTruthy()
    for (const txid of [a, b]) expect(await load(txid)).toMatchObject({ batch: group, status: 'unsent' })
    expect(post).not.toHaveBeenCalled()
  } finally {
    await ctx.wallet.destroy()
  }
})

test('a lost recipient submission protects the original sender even when the chain reports unknown', async () => {
  const ctx = await _tu.createLegacyWalletSQLiteCopy('recipient-post-lost', 'legacy')
  try {
    await _tu.installOfflineLegacyChainTracker(ctx)
    const { activeStorage: storage, userId } = ctx
    const payment = await ctx.wallet.createAction({
      description: 'original signed payment',
      outputs: [{ satoshis: 741, lockingScript: '51', outputDescription: 'synthetic payment' }],
      options: { noSend: true, randomizeOutputs: false }
    })
    const txid = payment.txid!
    const [original] = await storage.findTransactions({ partial: { userId, txid }, noRawTx: true })
    const { user: second } = await storage.findOrInsertUser('02' + '22'.repeat(32))
    const post = jest.spyOn(ctx.services, 'postBeef').mockRejectedValue(new Error('no reply'))
    await expect(
      storage.internalizeAction(second, {
        tx: payment.tx!,
        description: 'recipient submission',
        outputs: [{ outputIndex: 0, protocol: 'basket insertion', insertionRemittance: { basket: 'received' } }]
      })
    ).rejects.toThrow('no reply')
    const shared = await storage.findTransactions({ partial: { txid }, noRawTx: true })
    expect(shared.map(row => row.userId).sort()).toEqual([userId, second.userId].sort())
    expect(shared.find(row => row.userId === userId)?.status).toBe('nosend')
    jest.spyOn(ctx.services, 'getStatusForTxids').mockResolvedValue({
      name: 'offline',
      status: 'success',
      results: [{ txid, status: 'unknown', depth: undefined }]
    })
    const auth = { userId, identityKey: ctx.identityKey, isActive: true }
    const request = (await EntityProvenTxReq.fromStorageTxid(storage, txid))!
    expect(request.submissionAttempted).toBe(true)
    await expect(storage.abortAction(auth, { reference: original.reference })).resolves.toEqual({ aborted: false })
    request.applyProofTimeout()
    await request.updateStorageDynamicProperties(storage)
    await expect(storage.abortAction(auth, { reference: original.reference })).resolves.toEqual({ aborted: false })
    const reserved = await storage.findOutputs({ partial: { userId, spentBy: original.transactionId } })
    expect(reserved.length).toBeGreaterThan(0)
    expect(reserved.every(row => !row.spendable)).toBe(true)
    expect(post).toHaveBeenCalledTimes(1)
  } finally {
    await ctx.wallet.destroy()
  }
})
