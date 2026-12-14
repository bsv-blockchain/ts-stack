import { Beef } from '@bsv/sdk'
import { TaskCheckForProofs, getProofs } from '../../monitor/tasks/TaskCheckForProofs'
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
