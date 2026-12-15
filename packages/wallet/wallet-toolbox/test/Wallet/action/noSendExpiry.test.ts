import { TaskNoSendExpiry } from '../../../src/monitor/tasks/TaskNoSendExpiry'
import {
  Beef,
  CachedKeyDeriver,
  type CreateActionArgs,
  PrivateKey,
  Script,
  Transaction,
  Utils,
  Validation,
  WalletWireProcessor,
  WalletWireTransceiver
} from '@bsv/sdk'
import { Knex, knex as makeKnex } from 'knex'
import { Wallet } from '../../../src/Wallet'
import type { OutpointStatus } from '../../../src/services/outpointStatus'
import { MockServices } from '../../../src/mockchain/MockServices'
import { Monitor } from '../../../src/monitor/Monitor'
import { TaskCheckForProofs } from '../../../src/monitor/tasks/TaskCheckForProofs'
import { StorageKnex } from '../../../src/storage/StorageKnex'
import { WalletStorageManager } from '../../../src/storage/WalletStorageManager'
import { processNoSendExpiryLifecycle } from '../../../src/storage/methods/noSendExpiryLifecycle'
import { ScriptTemplateBRC29 } from '../../../src/utility/ScriptTemplateBRC29'
import { randomBytesHex, verifyOne } from '../../../src/utility/utilityHelpers'
import { getExactActionSpend } from '../../../src/utility/exactActionSpend'
import { asArray } from '../../../src/utility/utilityHelpers.noBuffer'
import { transactionSize } from '../../../src/storage/methods/utils'

function memoryKnex(_name: string): Knex {
  return makeKnex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    pool: { min: 1, max: 1 }
  })
}

interface WalletHarness {
  wallet: Wallet
  storage: WalletStorageManager
  active: StorageKnex
  activeKey: string
  backup?: StorageKnex
  backupKey?: string
  monitor: Monitor
  destroy: () => Promise<void>
}

describe('BRC-177 noSend expiry reference implementation', () => {
  jest.setTimeout(120_000)

  let chainDb: Knex
  let services: MockServices

  function spentAnchorObservation() {
    return jest.spyOn(services, 'getOutpointStatuses').mockImplementationOnce(async points =>
      points.map((point, vin) => ({
        ...point,
        status: 'spent',
        source: 'confirmed-spender',
        observedAt: Date.now(),
        spender: 'ab'.repeat(32),
        vin,
        blockHeight: 100
      }))
    )
  }

  beforeAll(async () => {
    chainDb = memoryKnex('brc177_chain')
    services = new MockServices(chainDb)
    await services.initialize()
    // Keep several mature coinbases available so each isolated wallet can be
    // funded by a transaction the mock processor validates normally.
    for (let i = 0; i < 105; i++) await services.mineBlock()
  })

  afterAll(async () => {
    await chainDb.destroy()
  })

  async function createProvider(name: string): Promise<{ provider: StorageKnex; key: string; db: Knex }> {
    const db = memoryKnex(name)
    const key = randomBytesHex(33)
    const provider = new StorageKnex({
      chain: 'mock',
      knex: db,
      commissionSatoshis: 0,
      feeModel: { model: 'sat/kb', value: 1 }
    })
    await provider.migrate(name, key)
    await provider.makeAvailable()
    return { provider, key, db }
  }

  async function fundWallet(wallet: Wallet): Promise<void> {
    const height = await services.getHeight()
    const [utxo] = await services.storage
      .knex('mockchain_utxos')
      .where({ isCoinbase: true, spentByTxid: null })
      .where('blockHeight', '<=', height - 100)
      .orderBy('blockHeight', 'asc')
      .limit(1)
    expect(utxo).toBeDefined()

    const sourceRow = await services.storage.getTransaction(utxo.txid)
    const sourceRaw = asArray(sourceRow!.rawTx)
    const source = Transaction.fromBinary(sourceRaw)
    const derivationPrefix = Utils.toBase64(Array(16).fill(21))
    const derivationSuffix = Utils.toBase64(Array(16).fill(22))
    const keys = wallet.getClientChangeKeyPair()
    const template = new ScriptTemplateBRC29({
      derivationPrefix,
      derivationSuffix,
      keyDeriver: wallet.keyDeriver
    })
    const payment = new Transaction()
    payment.addInput({
      sourceTransaction: source,
      sourceOutputIndex: 0,
      unlockingScript: new Script(),
      sequence: 0xffffffff
    })
    payment.addOutput({
      satoshis: 1_000_000,
      lockingScript: template.lock(keys.privateKey, keys.publicKey)
    })

    const sourceProof = await services.getMerklePath(utxo.txid)
    const submitBeef = new Beef()
    const sourceBump = submitBeef.mergeBump(sourceProof.merklePath!)
    submitBeef.mergeRawTx(sourceRaw, sourceBump)
    submitBeef.mergeRawTx(payment.toUint8Array())
    const paymentTxid = payment.id('hex')
    const posted = await services.postBeef(submitBeef, [paymentTxid])
    expect(posted[0].status).toBe('success')

    await services.mineBlock()
    const paymentProof = await services.getMerklePath(paymentTxid)
    const atomic = new Beef()
    const paymentBump = atomic.mergeBump(paymentProof.merklePath!)
    atomic.mergeRawTx(payment.toUint8Array(), paymentBump)
    await expect(
      wallet.internalizeAction({
        tx: atomic.toBinaryAtomic(paymentTxid),
        outputs: [
          {
            outputIndex: 0,
            protocol: 'wallet payment',
            paymentRemittance: {
              derivationPrefix,
              derivationSuffix,
              senderIdentityKey: wallet.identityKey
            }
          }
        ],
        description: 'Fund BRC-177 integration wallet'
      })
    ).resolves.toMatchObject({ accepted: true })
  }

  async function createHarness(withBackup = false): Promise<WalletHarness> {
    const rootKey = PrivateKey.fromHex(randomBytesHex(32))
    const keyDeriver = new CachedKeyDeriver(rootKey)
    const identityKey = rootKey.toPublicKey().toString()
    const activeSetup = await createProvider('brc177_wallet')
    const backupSetup = withBackup ? await createProvider('brc177_backup') : undefined
    if (backupSetup != null) {
      const { user } = await backupSetup.provider.findOrInsertUser(identityKey)
      await backupSetup.provider.setActive({ identityKey, userId: user.userId }, activeSetup.key)
    }
    const storage = new WalletStorageManager(
      identityKey,
      activeSetup.provider,
      backupSetup == null ? undefined : [backupSetup.provider]
    )
    await storage.makeAvailable()
    storage.setServices(services)
    const monitor = new Monitor({
      chain: 'mock',
      storage,
      services,
      chaintracks: services.tracker as any,
      msecsWaitPerMerkleProofServiceReq: 0,
      taskRunWaitMsecs: 5_000,
      abandonedMsecs: 300_000,
      unprovenAttemptsLimitTest: 100,
      unprovenAttemptsLimitMain: 144,
      maxRebroadcastAttempts: 0,
      startupTaskMode: 'default'
    })
    const wallet = new Wallet({ chain: 'mock', keyDeriver, storage, services, monitor })
    await fundWallet(wallet)
    return {
      wallet,
      storage,
      active: activeSetup.provider,
      activeKey: activeSetup.key,
      backup: backupSetup?.provider,
      backupKey: backupSetup?.key,
      monitor,
      async destroy() {
        await wallet.destroy()
        await activeSetup.db.destroy()
        if (backupSetup != null) await backupSetup.db.destroy()
      }
    }
  }

  function protectedArgs(seconds: number, signAndProcess = true): CreateActionArgs {
    return {
      description: 'BRC-177 protected payment',
      labels: [`p nosend expiry seconds ${seconds}`],
      outputs: [
        {
          satoshis: 5_000,
          lockingScript: '51',
          outputDescription: 'Protected recipient output'
        }
      ],
      options: {
        noSend: true,
        randomizeOutputs: false,
        signAndProcess
      }
    }
  }

  // Mirrors noSendExpiry.ts: P2PKH reclaim (107-byte unlock, 25-byte lock)
  // priced at no less than 1000 sat/kB, leaving at least twice the reclaim's
  // fee at the storage's own rate.
  function reclaimFloor(ctx: WalletHarness): { reclaimFee: number; minimumOutput: number } {
    const satsPerKb = ctx.active.feeModel.value!
    const size = transactionSize([107], [25])
    const reclaimFee = Math.ceil((size / 1000) * Math.max(satsPerKb, 1000))
    const minimumOutput = Math.max(1, Math.ceil((size / 1000) * satsPerKb) * 2)
    return { reclaimFee, minimumOutput }
  }

  function reclaimFloorSatoshis(ctx: WalletHarness): number {
    const { reclaimFee, minimumOutput } = reclaimFloor(ctx)
    return reclaimFee + minimumOutput
  }

  function protectedActionNeed(
    ctx: WalletHarness,
    inputs: Array<{ satoshis: number; unlockingScriptLength: number }>,
    outputs: Array<{ satoshis: number; lockingScriptLength: number }>
  ): number {
    const size = transactionSize(
      [...inputs.map(input => input.unlockingScriptLength), 107],
      outputs.map(output => output.lockingScriptLength)
    )
    const fee = Math.ceil((size / 1000) * ctx.active.feeModel.value!)
    return (
      outputs.reduce((sum, output) => sum + output.satoshis, 0) +
      fee -
      inputs.reduce((sum, input) => sum + input.satoshis, 0)
    )
  }

  async function anchorOf(ctx: WalletHarness, txid: string) {
    const target = verifyOne(await ctx.active.findTransactions({ partial: { txid } }))
    return verifyOne(
      await ctx.active.findOutputs({
        partial: { txid: target.noSendExpiryAnchorTxid, vout: target.noSendExpiryAnchorVout }
      })
    )
  }

  test.each([false, true])('binary BRC-100 returns the protected action (signAndProcess=%s)', async signAndProcess => {
    const ctx = await createHarness()
    try {
      const create = jest.spyOn(ctx.wallet, 'createAction')
      const wire = new WalletWireTransceiver(new WalletWireProcessor(ctx.wallet))
      const received = await wire.createAction(protectedArgs(3600, signAndProcess), 'wallet.example')
      const local = await create.mock.results[0].value
      expect(getExactActionSpend(local)).toBeGreaterThanOrEqual(5000)
      expect(Object.getOwnPropertySymbols(local)).toEqual([])
      expect(Object.getOwnPropertySymbols(received)).toEqual([])
      if (signAndProcess) {
        expect(received.txid).toBe(local.txid)
        expect(Array.from(received.tx!)).toEqual(Array.from(local.tx!))
      } else {
        expect(received.signableTransaction?.reference).toBe(local.signableTransaction.reference)
        expect(Array.from(received.signableTransaction!.tx)).toEqual(Array.from(local.signableTransaction.tx))
      }
    } finally {
      await ctx.destroy()
    }
  })

  async function expectArmFailure(
    mutate: (
      ctx: WalletHarness,
      args: Parameters<WalletStorageManager['armNoSendExpiry']>[0]
    ) =>
      | Parameters<WalletStorageManager['armNoSendExpiry']>[0]
      | Promise<Parameters<WalletStorageManager['armNoSendExpiry']>[0]>,
    message: string
  ): Promise<void> {
    const ctx = await createHarness()
    try {
      const arm = ctx.storage.armNoSendExpiry.bind(ctx.storage)
      jest.spyOn(ctx.storage, 'armNoSendExpiry').mockImplementationOnce(async args => {
        return await arm(await mutate(ctx, args))
      })
      await expect(ctx.wallet.createAction(protectedArgs(3600))).rejects.toThrow(message)
    } finally {
      jest.restoreAllMocks()
      await ctx.destroy()
    }
  }

  async function expectActivationFailure(
    mutate: (
      ctx: WalletHarness,
      args: Parameters<WalletStorageManager['activateNoSendExpiry']>[0]
    ) =>
      | Parameters<WalletStorageManager['activateNoSendExpiry']>[0]
      | Promise<Parameters<WalletStorageManager['activateNoSendExpiry']>[0]>,
    message: string
  ): Promise<void> {
    const ctx = await createHarness()
    try {
      const activate = ctx.storage.activateNoSendExpiry.bind(ctx.storage)
      jest.spyOn(ctx.storage, 'activateNoSendExpiry').mockImplementationOnce(async args => {
        return await activate(await mutate(ctx, args))
      })
      await expect(ctx.wallet.createAction(protectedArgs(3600))).rejects.toThrow(message)
    } finally {
      jest.restoreAllMocks()
      await ctx.destroy()
    }
  }

  async function expectProcessFailure(
    mutate: (
      ctx: WalletHarness,
      args: Parameters<WalletStorageManager['processAction']>[0]
    ) =>
      | Parameters<WalletStorageManager['processAction']>[0]
      | Promise<Parameters<WalletStorageManager['processAction']>[0]>,
    message: string
  ): Promise<void> {
    const ctx = await createHarness()
    try {
      const process = ctx.storage.processAction.bind(ctx.storage)
      jest.spyOn(ctx.storage, 'processAction').mockImplementation(async args => {
        return await process(args.isNoSend ? await mutate(ctx, args) : args)
      })
      await expect(ctx.wallet.createAction(protectedArgs(3600))).rejects.toThrow(message)
    } finally {
      jest.restoreAllMocks()
      await ctx.destroy()
    }
  }

  test('pre-funds, releases noSend, atomically reclaims, and finalizes after proof', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600))
      expect(created.txid).toBeDefined()
      expect(created.tx).toBeDefined()
      expect(await services.storage.getTransaction(created.txid!)).toBeUndefined()
      await expect(
        ctx.wallet.internalizeAction({
          tx: created.tx!,
          description: 'Inbound actions cannot claim BRC-177 protection',
          labels: ['p nosend expiry seconds 3600'],
          outputs: [
            {
              outputIndex: 0,
              protocol: 'basket insertion',
              insertionRemittance: {
                basket: 'inbound',
                customInstructions: 'BRC-177 rejection test',
                tags: []
              }
            }
          ]
        })
      ).rejects.toThrow('only on outgoing createAction requests')

      const target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryState).toBe('signed')
      expect(target.noSendExpiryReclaimRawTx).toBeDefined()
      const funding = verifyOne(await ctx.active.findTransactions({ partial: { txid: target.noSendExpiryAnchorTxid } }))
      const anchor = verifyOne(
        await ctx.active.findOutputs({
          partial: {
            txid: target.noSendExpiryAnchorTxid,
            vout: target.noSendExpiryAnchorVout
          }
        })
      )
      // The anchor is fixed managed change, not an external spend. Only the
      // already-paid funding fee is charged to the application's monthly
      // authorization; the protected action accounts for the anchor later.
      expect(funding.satoshis).toBeLessThan(0)
      expect(-funding.satoshis).toBeLessThan(anchor.satoshis)
      const targetTx = Transaction.fromAtomicBEEF(created.tx!)
      expect(targetTx.inputs).toHaveLength(1)
      expect(targetTx.outputs).toHaveLength(1)

      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      // Funding acceptance has released the protected action, but the exact-outpoint
      // service cannot confirm this anchor until its funding transaction is mined.
      const point = { txid: anchor.txid!, vout: anchor.vout }
      await expect(services.getOutpointStatuses([point])).resolves.toMatchObject([
        { ...point, status: 'unknown', observation: 'pending' }
      ])
      await expect(processNoSendExpiryLifecycle(ctx.active)).resolves.toMatchObject({
        reclaimActivated: 0,
        deferred: 1
      })
      expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid!)).toBeUndefined()
      await services.mineBlock()
      await expect(services.getOutpointStatuses([point])).resolves.toMatchObject([{ ...point, status: 'unspent' }])
      const runs = await Promise.all([
        processNoSendExpiryLifecycle(ctx.active),
        processNoSendExpiryLifecycle(ctx.active)
      ])
      expect(runs.reduce((sum, run) => sum + run.reclaimActivated, 0)).toBe(1)

      const reclaimTxid = target.noSendExpiryReclaimTxid!
      expect(await services.storage.getTransaction(reclaimTxid)).toBeDefined()
      const reclaimRows = await ctx.active.findTransactions({ partial: { txid: reclaimTxid } })
      expect(reclaimRows).toHaveLength(1)
      const pendingReclaimOutput = verifyOne(
        await ctx.active.findOutputs({
          partial: { transactionId: reclaimRows[0].transactionId, vout: 0 }
        })
      )
      expect(pendingReclaimOutput.spendable).toBe(false)

      const header = await services.mineBlock()
      ctx.monitor.processNewBlockHeader(header)
      await ctx.monitor.runTask(TaskCheckForProofs.taskName)
      await processNoSendExpiryLifecycle(ctx.active)

      const finalTarget = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      const finalReclaim = verifyOne(await ctx.active.findTransactions({ partial: { txid: reclaimTxid } }))
      expect(finalTarget.noSendExpiryState).toBe('reclaimed')
      expect(finalTarget.status).toBe('failed')
      expect(finalReclaim.status).toBe('completed')
      const reclaimOutput = verifyOne(
        await ctx.active.findOutputs({
          partial: { transactionId: finalReclaim.transactionId, vout: 0 }
        })
      )
      expect(reclaimOutput.spendable).toBe(true)
      expect(reclaimOutput.change).toBe(true)
    } finally {
      await ctx.destroy()
    }
  })

  test('observation cancels reclaim but only a validated proof finalizes the target winner', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600))
      const beef = Beef.fromBinary(created.tx!)
      const posted = await services.postBeef(beef, [created.txid!])
      expect(posted[0].status).toBe('success')

      await processNoSendExpiryLifecycle(ctx.active)
      let target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryState).toBe('broadcast')
      expect(target.status).toBe('unproven')
      await expect(ctx.wallet.abortAction({ reference: target.reference })).resolves.toEqual({ aborted: false })

      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      await processNoSendExpiryLifecycle(ctx.active)
      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryState).toBe('broadcast')
      expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid!)).toBeUndefined()

      const header = await services.mineBlock()
      await processNoSendExpiryLifecycle(ctx.active)
      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryState).toBe('broadcast')

      ctx.monitor.processNewBlockHeader(header)
      await ctx.monitor.runTask(TaskCheckForProofs.taskName)
      await processNoSendExpiryLifecycle(ctx.active)
      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryState).toBe('target-won')
      expect(target.status).toBe('completed')
    } finally {
      await ctx.destroy()
    }
  })

  test('a target observed during the reclaim race still wins only after local proof', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600))
      let target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      await services.mineBlock()
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })

      const broadcast = jest
        .spyOn(ctx.active, 'attemptToPostReqsToNetwork')
        .mockRejectedValueOnce(new Error('processor temporarily unavailable'))
      const expired = await processNoSendExpiryLifecycle(ctx.active)
      broadcast.mockRestore()
      expect(expired.reclaimActivated).toBe(1)
      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryState).toBe('reclaiming')
      expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid!)).toBeUndefined()

      const posted = await services.postBeef(Beef.fromBinary(created.tx!), [created.txid!])
      expect(posted[0].status).toBe('success')
      const header = await services.mineBlock()

      const lostObservationRace = jest.spyOn(ctx.active, 'compareAndSetNoSendExpiryState').mockResolvedValueOnce(false)
      const raced = await processNoSendExpiryLifecycle(ctx.active)
      lostObservationRace.mockRestore()
      expect(raced.observed).toBe(0)
      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryState).toBe('reclaiming')
      expect(target.status).toBe('nosend')

      const observed = await processNoSendExpiryLifecycle(ctx.active)
      expect(observed.observed).toBe(1)
      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryState).toBe('reclaiming')
      expect(target.status).toBe('unproven')
      const suppressedReclaimReq = verifyOne(
        await ctx.active.findProvenTxReqs({
          partial: { txid: target.noSendExpiryReclaimTxid }
        })
      )
      expect(suppressedReclaimReq.status).toBe('unmined')
      expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid!)).toBeUndefined()

      ctx.monitor.processNewBlockHeader(header)
      await ctx.monitor.runTask(TaskCheckForProofs.taskName)
      await processNoSendExpiryLifecycle(ctx.active)
      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      const reclaim = verifyOne(
        await ctx.active.findTransactions({
          partial: { txid: target.noSendExpiryReclaimTxid }
        })
      )
      expect(target.noSendExpiryState).toBe('target-won')
      expect(target.status).toBe('completed')
      expect(reclaim.status).toBe('failed')
    } finally {
      await ctx.destroy()
    }
  })

  test('contradictory proof state keeps both race outputs quarantined', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600))
      let target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      await services.mineBlock()
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      await processNoSendExpiryLifecycle(ctx.active)

      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      const reclaim = verifyOne(
        await ctx.active.findTransactions({ partial: { txid: target.noSendExpiryReclaimTxid } })
      )
      await ctx.active.updateTransaction(target.transactionId, { status: 'completed' })
      await ctx.active.updateTransaction(reclaim.transactionId, { status: 'completed' })

      const runs = await Promise.all([
        processNoSendExpiryLifecycle(ctx.active),
        processNoSendExpiryLifecycle(ctx.active)
      ])
      expect(runs.reduce((sum, run) => sum + run.reclaimed + run.targetWon, 0)).toBe(0)
      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryState).toBe('reclaiming')
      const targetOutput = verifyOne(
        await ctx.active.findOutputs({ partial: { transactionId: target.transactionId, vout: 0 } })
      )
      const reclaimOutput = verifyOne(
        await ctx.active.findOutputs({ partial: { transactionId: reclaim.transactionId, vout: 0 } })
      )
      expect(targetOutput.spendable).toBe(false)
      expect(reclaimOutput.spendable).toBe(false)
    } finally {
      await ctx.destroy()
    }
  })

  test('a rejected reclaim never releases the revocation anchor to ordinary coin selection', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600))
      let target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      await services.mineBlock()
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      await processNoSendExpiryLifecycle(ctx.active)

      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      const reclaim = verifyOne(
        await ctx.active.findTransactions({ partial: { txid: target.noSendExpiryReclaimTxid } })
      )
      await ctx.active.updateTransactionStatus('failed', reclaim.transactionId)

      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      const anchor = verifyOne(
        await ctx.active.findOutputs({
          partial: {
            userId: target.userId,
            txid: target.noSendExpiryAnchorTxid,
            vout: target.noSendExpiryAnchorVout
          }
        })
      )
      const reclaimOutput = verifyOne(
        await ctx.active.findOutputs({ partial: { transactionId: reclaim.transactionId, vout: 0 } })
      )
      expect(target.noSendExpiryState).toBe('reclaiming')
      expect(anchor.spendable).toBe(false)
      expect(anchor.spentBy).toBe(reclaim.transactionId)
      expect(reclaimOutput.spendable).toBe(false)
    } finally {
      await ctx.destroy()
    }
  })

  test('a terminally rejected reclaim retries once after backoff when chain evidence is safe', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600))
      let target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      await services.mineBlock()
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })

      const initialPost = jest
        .spyOn(ctx.active, 'attemptToPostReqsToNetwork')
        .mockRejectedValueOnce(new Error('processor disconnected before submission'))
      await processNoSendExpiryLifecycle(ctx.active)
      initialPost.mockRestore()

      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      const reclaim = verifyOne(
        await ctx.active.findTransactions({ partial: { txid: target.noSendExpiryReclaimTxid } })
      )
      const req = verifyOne(await ctx.active.findProvenTxReqs({ partial: { txid: target.noSendExpiryReclaimTxid } }))
      await ctx.active.updateTransactionStatus('failed', reclaim.transactionId)
      await ctx.active.updateProvenTxReq(req.provenTxReqId, { status: 'invalid' })

      const backedOff = await processNoSendExpiryLifecycle(ctx.active)
      expect(backedOff).toMatchObject({ reclaimRetried: 0, deferred: 1 })
      expect(
        verifyOne(await ctx.active.findTransactions({ partial: { transactionId: reclaim.transactionId } })).status
      ).toBe('failed')

      await ctx.active.updateProvenTxReq(req.provenTxReqId, {
        updated_at: new Date(Date.now() - 31_000)
      })
      const spentAnchor = spentAnchorObservation()
      const stillConflicted = await processNoSendExpiryLifecycle(ctx.active)
      spentAnchor.mockRestore()
      expect(stillConflicted).toMatchObject({ reclaimRetried: 0, deferred: 1 })

      const retries = await Promise.all([
        processNoSendExpiryLifecycle(ctx.active),
        processNoSendExpiryLifecycle(ctx.active)
      ])
      expect(retries.reduce((sum, run) => sum + run.reclaimRetried, 0)).toBe(1)
      expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid!)).toBeDefined()

      const retriedReclaim = verifyOne(
        await ctx.active.findTransactions({ partial: { transactionId: reclaim.transactionId } })
      )
      const retriedReq = verifyOne(await ctx.active.findProvenTxReqs({ partial: { provenTxReqId: req.provenTxReqId } }))
      const anchor = verifyOne(
        await ctx.active.findOutputs({
          partial: {
            userId: target.userId,
            txid: target.noSendExpiryAnchorTxid,
            vout: target.noSendExpiryAnchorVout
          }
        })
      )
      const reclaimOutput = verifyOne(
        await ctx.active.findOutputs({ partial: { transactionId: reclaim.transactionId, vout: 0 } })
      )
      expect(retriedReclaim.status).toBe('unproven')
      expect(retriedReq.status).toBe('unmined')
      expect(retriedReq.rebroadcastAttempts).toBe(1)
      expect(anchor).toMatchObject({ spendable: false, spentBy: reclaim.transactionId })
      expect(reclaimOutput.spendable).toBe(false)
    } finally {
      jest.restoreAllMocks()
      await ctx.destroy()
    }
  })

  test('a rejected reclaim never resumes after any target-broadcast observation', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600))
      let target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      await services.mineBlock()
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      const initialPost = jest
        .spyOn(ctx.active, 'attemptToPostReqsToNetwork')
        .mockRejectedValueOnce(new Error('processor disconnected before submission'))
      await processNoSendExpiryLifecycle(ctx.active)
      initialPost.mockRestore()

      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      const reclaim = verifyOne(
        await ctx.active.findTransactions({ partial: { txid: target.noSendExpiryReclaimTxid } })
      )
      const req = verifyOne(await ctx.active.findProvenTxReqs({ partial: { txid: target.noSendExpiryReclaimTxid } }))
      await ctx.active.updateTransactionStatus('failed', reclaim.transactionId)
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryObservedAt: Date.now() })
      await ctx.active.updateProvenTxReq(req.provenTxReqId, {
        status: 'invalid',
        updated_at: new Date(Date.now() - 31_000)
      })

      const isUtxo = jest.spyOn(services, 'getOutpointStatuses')
      const run = await processNoSendExpiryLifecycle(ctx.active)
      expect(run).toMatchObject({ reclaimRetried: 0, deferred: 1 })
      expect(isUtxo).not.toHaveBeenCalled()
      expect(
        verifyOne(await ctx.active.findTransactions({ partial: { transactionId: reclaim.transactionId } })).status
      ).toBe('failed')
    } finally {
      jest.restoreAllMocks()
      await ctx.destroy()
    }
  })

  test('unsigned expiry survives restart semantics and releases the anchor without broadcasting', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600, false))
      const reference = created.signableTransaction!.reference
      let target = verifyOne(await ctx.active.findTransactions({ partial: { reference } }))
      expect(target.noSendExpiryState).toBe('unsigned')

      // Simulate process loss: pending signer state disappears while durable
      // storage retains the expiry and pre-signed reclaim.
      delete ctx.wallet.pendingSignActions[reference]
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      await processNoSendExpiryLifecycle(ctx.active)

      target = verifyOne(await ctx.active.findTransactions({ partial: { reference } }))
      expect(target.noSendExpiryState).toBe('cancelled')
      expect(target.status).toBe('failed')
      const anchor = verifyOne(
        await ctx.active.findOutputs({
          partial: {
            txid: target.noSendExpiryAnchorTxid,
            vout: target.noSendExpiryAnchorVout
          }
        })
      )
      expect(anchor.spendable).toBe(true)
      expect(anchor.spentBy).toBeUndefined()
      expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid!)).toBeUndefined()
      await expect(ctx.wallet.abortAction({ reference })).resolves.toEqual({ aborted: true })
    } finally {
      await ctx.destroy()
    }
  })

  test('signAction releases the protected transaction and storage handoff leaves only the new active monitor in charge', async () => {
    const ctx = await createHarness(true)
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600, false))
      const signed = await ctx.wallet.signAction({
        reference: created.signableTransaction!.reference,
        spends: {},
        options: { noSend: true }
      })
      expect(signed.txid).toBeDefined()
      let target = verifyOne(await ctx.active.findTransactions({ partial: { txid: signed.txid } }))
      expect(target.noSendExpiryState).toBe('signed')

      await ctx.storage.updateBackups()
      await ctx.storage.setActive(ctx.backupKey!)
      await services.mineBlock()
      target = verifyOne(await ctx.backup!.findTransactions({ partial: { txid: signed.txid } }))
      await ctx.backup!.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })

      const { user: oldUser } = await ctx.active.findOrInsertUser(ctx.wallet.identityKey)
      await expect(
        ctx.active.abortAction(
          { identityKey: ctx.wallet.identityKey, userId: oldUser.userId, isActive: false },
          { reference: target.reference }
        )
      ).rejects.toThrow('BRC-177 requires the active storage provider')
      const oldProviderRun = await processNoSendExpiryLifecycle(ctx.active)
      expect(oldProviderRun.inspected).toBe(0)
      const newProviderRun = await processNoSendExpiryLifecycle(ctx.backup!)
      expect(newProviderRun.reclaimActivated).toBe(1)
      expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid!)).toBeDefined()
    } finally {
      await ctx.destroy()
    }
  })

  test('blockheight expiry and early abort both use the same guarded reclaim path', async () => {
    const ctx = await createHarness()
    try {
      const expiryHeight = (await services.getHeight()) + 1
      const created = await ctx.wallet.createAction({
        ...protectedArgs(3600),
        labels: [`p nosend expiry blockheight ${expiryHeight}`]
      })
      let target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryMode).toBe('blockheight')
      expect(target.noSendExpiryDeadline).toBe(expiryHeight)

      await services.mineBlock()
      const expired = await processNoSendExpiryLifecycle(ctx.active)
      expect(expired.reclaimActivated).toBe(1)
      expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid!)).toBeDefined()

      const second = await ctx.wallet.createAction(protectedArgs(3600))
      target = verifyOne(await ctx.active.findTransactions({ partial: { txid: second.txid } }))
      await services.mineBlock()
      const originalDeadline = target.noSendExpiryDeadline
      await expect(ctx.wallet.abortAction({ reference: target.reference })).resolves.toEqual({ aborted: true })
      const aborted = verifyOne(await ctx.active.findTransactions({ partial: { txid: second.txid } }))
      expect(aborted.noSendExpiryState).toBe('reclaiming')
      expect(aborted.noSendExpiryDeadline).toBe(originalDeadline)
      expect(await services.storage.getTransaction(aborted.noSendExpiryReclaimTxid!)).toBeDefined()
      await expect(ctx.wallet.abortAction({ reference: aborted.reference })).resolves.toEqual({ aborted: true })
    } finally {
      await ctx.destroy()
    }
  })

  test('abort remains fail-closed across unsigned, released, and recipient-broadcast races', async () => {
    const unsigned = await createHarness()
    try {
      const created = await unsigned.wallet.createAction(protectedArgs(3600, false))
      const target = verifyOne(
        await unsigned.active.findTransactions({ partial: { reference: created.signableTransaction!.reference } })
      )
      const compareAndSet = unsigned.active.compareAndSetNoSendExpiryState.bind(unsigned.active)
      jest
        .spyOn(unsigned.active, 'compareAndSetNoSendExpiryState')
        .mockImplementation(async (transactionId, expected, next, trx) =>
          expected === 'unsigned' && next === 'cancelled'
            ? false
            : await compareAndSet(transactionId, expected, next, trx)
        )
      await expect(unsigned.wallet.abortAction({ reference: target.reference })).rejects.toThrow(
        'changed while it was being aborted'
      )
    } finally {
      jest.restoreAllMocks()
      await unsigned.destroy()
    }

    const released = await createHarness()
    try {
      const created = await released.wallet.createAction(protectedArgs(3600))
      const target = verifyOne(await released.active.findTransactions({ partial: { txid: created.txid } }))
      const compareAndSet = released.active.compareAndSetNoSendExpiryState.bind(released.active)
      jest
        .spyOn(released.active, 'compareAndSetNoSendExpiryState')
        .mockImplementation(async (transactionId, expected, next, trx) =>
          expected === 'signed' && next === 'revocation-requested'
            ? false
            : await compareAndSet(transactionId, expected, next, trx)
        )
      await expect(released.wallet.abortAction({ reference: target.reference })).rejects.toThrow(
        'changed while early revocation was requested'
      )
    } finally {
      jest.restoreAllMocks()
      await released.destroy()
    }

    const requested = await createHarness()
    try {
      const created = await requested.wallet.createAction(protectedArgs(3600))
      const target = verifyOne(await requested.active.findTransactions({ partial: { txid: created.txid } }))
      await requested.active.updateTransaction(target.transactionId, { noSendExpiryState: 'revocation-requested' })
      await expect(requested.wallet.abortAction({ reference: target.reference })).resolves.toEqual({ aborted: true })
    } finally {
      await requested.destroy()
    }

    const broadcast = await createHarness()
    try {
      const created = await broadcast.wallet.createAction(protectedArgs(3600))
      const target = verifyOne(await broadcast.active.findTransactions({ partial: { txid: created.txid } }))
      const posted = await services.postBeef(Beef.fromBinary(created.tx!), [created.txid!])
      expect(posted[0].status).toBe('success')

      await expect(broadcast.wallet.abortAction({ reference: target.reference })).resolves.toEqual({ aborted: false })
      expect(
        verifyOne(await broadcast.active.findTransactions({ partial: { txid: created.txid } })).noSendExpiryState
      ).toBe('broadcast')
    } finally {
      await broadcast.destroy()
    }
  })

  test('monitor CAS losses and incomplete proof state defer without violating lifecycle ownership', async () => {
    const unsigned = await createHarness()
    try {
      const created = await unsigned.wallet.createAction(protectedArgs(3600, false))
      const target = verifyOne(
        await unsigned.active.findTransactions({ partial: { reference: created.signableTransaction!.reference } })
      )
      await unsigned.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      const compareAndSet = unsigned.active.compareAndSetNoSendExpiryState.bind(unsigned.active)
      jest
        .spyOn(unsigned.active, 'compareAndSetNoSendExpiryState')
        .mockImplementation(async (transactionId, expected, next, trx) =>
          expected === 'unsigned' && next === 'cancelled'
            ? false
            : await compareAndSet(transactionId, expected, next, trx)
        )
      await expect(processNoSendExpiryLifecycle(unsigned.active)).resolves.toMatchObject({ cancelled: 0 })
    } finally {
      jest.restoreAllMocks()
      await unsigned.destroy()
    }

    const activation = await createHarness()
    try {
      const created = await activation.wallet.createAction(protectedArgs(3600))
      await services.mineBlock()
      const target = verifyOne(await activation.active.findTransactions({ partial: { txid: created.txid } }))
      await activation.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      const compareAndSet = activation.active.compareAndSetNoSendExpiryState.bind(activation.active)
      jest
        .spyOn(activation.active, 'compareAndSetNoSendExpiryState')
        .mockImplementation(async (transactionId, expected, next, trx) =>
          expected === 'revocation-requested' && next === 'reclaiming'
            ? false
            : await compareAndSet(transactionId, expected, next, trx)
        )
      await expect(processNoSendExpiryLifecycle(activation.active)).resolves.toMatchObject({ reclaimActivated: 0 })
      expect(
        verifyOne(await activation.active.findTransactions({ partial: { txid: created.txid } })).noSendExpiryState
      ).toBe('revocation-requested')
    } finally {
      jest.restoreAllMocks()
      await activation.destroy()
    }

    const conflicted = await createHarness()
    try {
      const created = await conflicted.wallet.createAction(protectedArgs(3600))
      const target = verifyOne(await conflicted.active.findTransactions({ partial: { txid: created.txid } }))
      await conflicted.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      const spent = spentAnchorObservation()
      await processNoSendExpiryLifecycle(conflicted.active)
      spent.mockRestore()
      const offline = jest.spyOn(services, 'getStatusForTxids').mockResolvedValueOnce({
        status: 'error',
        results: [],
        name: 'offline'
      })
      await expect(processNoSendExpiryLifecycle(conflicted.active)).resolves.toMatchObject({ deferred: 1 })
      offline.mockRestore()
      expect(
        verifyOne(await conflicted.active.findTransactions({ partial: { txid: created.txid } })).noSendExpiryState
      ).toBe('conflicted')
    } finally {
      jest.restoreAllMocks()
      await conflicted.destroy()
    }

    const proofless = await createHarness()
    try {
      const created = await proofless.wallet.createAction(protectedArgs(3600))
      let target = verifyOne(await proofless.active.findTransactions({ partial: { txid: created.txid } }))
      await proofless.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      await services.mineBlock()
      await processNoSendExpiryLifecycle(proofless.active)
      target = verifyOne(await proofless.active.findTransactions({ partial: { txid: created.txid } }))
      const reclaim = verifyOne(
        await proofless.active.findTransactions({ partial: { txid: target.noSendExpiryReclaimTxid } })
      )
      await proofless.active.updateTransaction(reclaim.transactionId, { status: 'completed' })

      await expect(processNoSendExpiryLifecycle(proofless.active)).resolves.toMatchObject({ deferred: 1 })
      expect(
        verifyOne(await proofless.active.findTransactions({ partial: { txid: created.txid } })).noSendExpiryState
      ).toBe('reclaiming')
    } finally {
      await proofless.destroy()
    }
  })

  test('never releases without a deadline or reclaim, funds only the action, and cannot be aborted once released', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction({
        ...protectedArgs(3600),
        labels: ['p nosend expiry never'],
        outputs: [{ satoshis: 1, lockingScript: '51', outputDescription: 'Small protected recipient output' }]
      })
      const target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryMode).toBe('never')
      expect(target.noSendExpiryState).toBe('signed')
      expect(target.noSendExpiryDeadline ?? undefined).toBeUndefined()
      expect(target.noSendExpiryReclaimRawTx ?? undefined).toBeUndefined()
      const need = protectedActionNeed(ctx, [], [{ satoshis: 1, lockingScriptLength: 1 }])
      expect(need).toBeLessThan(reclaimFloorSatoshis(ctx))
      expect((await anchorOf(ctx, created.txid!)).satoshis).toBe(need)

      const statusSpy = jest.spyOn(services, 'getStatusForTxids')
      await expect(processNoSendExpiryLifecycle(ctx.active)).resolves.toMatchObject({ inspected: 0 })
      expect(statusSpy).not.toHaveBeenCalled()
      statusSpy.mockRestore()
      await expect(ctx.wallet.abortAction({ reference: created.txid! })).rejects.toThrow('permanently sent')
      const after = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(after.noSendExpiryState).toBe('signed')
      expect(after.status).toBe('nosend')

      // Still refused once the recipient's broadcast has been observed.
      await ctx.active.updateTransaction(after.transactionId, { noSendExpiryState: 'broadcast' })
      await expect(ctx.wallet.abortAction({ reference: created.txid! })).rejects.toThrow('permanently sent')
    } finally {
      await ctx.destroy()
    }
  })

  test('storage createAction refuses caller-supplied BRC-177 metadata', async () => {
    const ctx = await createHarness()
    try {
      const { user } = await ctx.active.findOrInsertUser(ctx.wallet.identityKey)
      const forged = {
        brc177: { kind: 'protected', expiry: { mode: 'never', value: null, label: 'p nosend expiry never' } }
      } as unknown as Parameters<typeof ctx.active.createAction>[1]
      await expect(
        ctx.active.createAction({ identityKey: ctx.wallet.identityKey, userId: user.userId, isActive: true }, forged)
      ).rejects.toThrow('without BRC-177 metadata')
    } finally {
      await ctx.destroy()
    }
  })

  test('never signs through signAction, and an unreleased never action can still be cancelled', async () => {
    const ctx = await createHarness()
    try {
      const pending = await ctx.wallet.createAction({
        ...protectedArgs(3600, false),
        labels: ['p nosend expiry never']
      })
      const reference = pending.signableTransaction!.reference
      expect(verifyOne(await ctx.active.findTransactions({ partial: { reference } })).noSendExpiryState).toBe(
        'unsigned'
      )
      const signed = await ctx.wallet.signAction({ reference, spends: {} })
      expect(verifyOne(await ctx.active.findTransactions({ partial: { txid: signed.txid } })).noSendExpiryState).toBe(
        'signed'
      )

      const unreleased = await ctx.wallet.createAction({
        ...protectedArgs(3600, false),
        labels: ['p nosend expiry never']
      })
      const unreleasedReference = unreleased.signableTransaction!.reference
      await expect(ctx.wallet.abortAction({ reference: unreleasedReference })).resolves.toEqual({
        aborted: true
      })
      const cancelled = verifyOne(await ctx.active.findTransactions({ partial: { reference: unreleasedReference } }))
      expect(cancelled.status).toBe('failed')
      const anchor = verifyOne(
        await ctx.active.findOutputs({
          partial: { txid: cancelled.noSendExpiryAnchorTxid, vout: cancelled.noSendExpiryAnchorVout }
        })
      )
      expect(anchor.spendable).toBe(true)
      expect(anchor.spentBy).toBeUndefined()
    } finally {
      await ctx.destroy()
    }
  })

  test('timestamp expiry remains the exact absolute deadline after pre-funding', async () => {
    const ctx = await createHarness()
    try {
      const deadline = Math.floor(Date.now() / 1000) + 3600
      const created = await ctx.wallet.createAction({
        ...protectedArgs(3600),
        labels: [`p nosend expiry timestamp ${deadline}`]
      })
      const target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(target.noSendExpiryMode).toBe('timestamp')
      expect(target.noSendExpiryValue).toBe(deadline)
      expect(target.noSendExpiryDeadline).toBe(deadline)
    } finally {
      await ctx.destroy()
    }
  })

  test('arming rejects a blockheight deadline reached after reclaim signature validation', async () => {
    const ctx = await createHarness()
    try {
      const height = await services.getHeight()
      const arm = ctx.storage.armNoSendExpiry.bind(ctx.storage)
      jest.spyOn(ctx.storage, 'armNoSendExpiry').mockImplementationOnce(async args => {
        const target = verifyOne(await ctx.active.findTransactions({ partial: { reference: args.reference } }))
        await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: height })
        return await arm(args)
      })

      await expect(
        ctx.wallet.createAction({
          ...protectedArgs(3600),
          labels: [`p nosend expiry blockheight ${height + 10}`]
        })
      ).rejects.toThrow('expired before it could be armed')
    } finally {
      jest.restoreAllMocks()
      await ctx.destroy()
    }
  })

  test('signAction cannot release an armed transaction at or after its deadline', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600, false))
      const reference = created.signableTransaction!.reference
      const target = verifyOne(await ctx.active.findTransactions({ partial: { reference } }))
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })

      await expect(ctx.wallet.signAction({ reference, spends: {}, options: { noSend: true } })).rejects.toThrow(
        'expired'
      )
      const unchanged = verifyOne(await ctx.active.findTransactions({ partial: { reference } }))
      expect(unchanged.noSendExpiryState).toBe('unsigned')
      expect(unchanged.txid).toBeUndefined()
    } finally {
      await ctx.destroy()
    }
  })

  test('signAction binds its observed blockheight to the row revalidated by the release CAS', async () => {
    const ctx = await createHarness()
    try {
      const height = await services.getHeight()
      const created = await ctx.wallet.createAction({
        ...protectedArgs(3600, false),
        labels: [`p nosend expiry blockheight ${height + 10}`]
      })
      const reference = created.signableTransaction!.reference
      const target = verifyOne(await ctx.active.findTransactions({ partial: { reference } }))
      const getHeight = services.getHeight.bind(services)
      jest.spyOn(services, 'getHeight').mockImplementationOnce(async () => {
        const observed = await getHeight()
        await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: observed })
        return observed
      })

      await expect(ctx.wallet.signAction({ reference, spends: {}, options: { noSend: true } })).rejects.toThrow(
        'expired before signature release'
      )
      expect(
        verifyOne(await ctx.active.findTransactions({ partial: { transactionId: target.transactionId } }))
          .noSendExpiryState
      ).toBe('unsigned')
    } finally {
      jest.restoreAllMocks()
      await ctx.destroy()
    }
  })

  test('signAction cannot weaken the protected noSend release policy', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600, false))
      const reference = created.signableTransaction!.reference

      await expect(
        ctx.wallet.signAction({
          reference,
          spends: {},
          options: { noSend: true, sendWith: ['03'.repeat(32)] }
        })
      ).rejects.toThrow('options.sendWith')
      await expect(
        ctx.wallet.signAction({ reference, spends: {}, options: { noSend: true, returnTXIDOnly: true } })
      ).rejects.toThrow('options.returnTXIDOnly')

      const target = verifyOne(await ctx.active.findTransactions({ partial: { reference } }))
      expect(target.noSendExpiryState).toBe('unsigned')
      await expect(ctx.wallet.abortAction({ reference })).resolves.toEqual({ aborted: true })
    } finally {
      await ctx.destroy()
    }
  })

  test('cleans up a failed funding release and accepts binary input BEEF from storage', async () => {
    const failed = await createHarness()
    try {
      const abort = jest.spyOn(failed.storage, 'abortAction')
      jest.spyOn(failed.storage, 'processAction').mockRejectedValueOnce(new Error('simulated funding release failure'))

      await expect(failed.wallet.createAction(protectedArgs(3600))).rejects.toThrow('simulated funding release failure')
      expect(abort).toHaveBeenCalledTimes(1)
    } finally {
      jest.restoreAllMocks()
      await failed.destroy()
    }

    const binary = await createHarness()
    try {
      const prepare = binary.storage.prepareNoSendExpiry.bind(binary.storage)
      jest.spyOn(binary.storage, 'prepareNoSendExpiry').mockImplementationOnce(async args => {
        const result = await prepare(args)
        return {
          ...result,
          funding: {
            ...result.funding,
            inputBeef: Uint8Array.from(result.funding.inputBeef!)
          }
        }
      })

      await expect(binary.wallet.createAction(protectedArgs(3600))).resolves.toMatchObject({
        txid: expect.any(String)
      })
    } finally {
      jest.restoreAllMocks()
      await binary.destroy()
    }
  })

  test('rejects protected release races at every storage revalidation boundary', async () => {
    await expectProcessFailure((_ctx, args) => ({ ...args, isNoSend: false }), 'must remain noSend')
    await expectProcessFailure(async (ctx, args) => {
      const target = verifyOne(await ctx.active.findTransactions({ partial: { reference: args.reference } }))
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryState: 'signed' })
      return args
    }, 'not armed for signature release')
    await expectProcessFailure(async (ctx, args) => {
      const target = verifyOne(await ctx.active.findTransactions({ partial: { reference: args.reference } }))
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      return args
    }, 'has expired')
    await expectProcessFailure(async (ctx, args) => {
      const target = verifyOne(await ctx.active.findTransactions({ partial: { reference: args.reference } }))
      await ctx.active.updateTransaction(target.transactionId, { status: 'failed' })
      return args
    }, 'invalid transaction status')
    await expectProcessFailure((ctx, args) => {
      const compareAndSet = ctx.active.compareAndSetNoSendExpiryState.bind(ctx.active)
      jest
        .spyOn(ctx.active, 'compareAndSetNoSendExpiryState')
        .mockImplementation(async (transactionId, expected, next, trx) =>
          expected === 'unsigned' && next === 'signed' ? false : await compareAndSet(transactionId, expected, next, trx)
        )
      return args
    }, 'changed before signature release')
  })

  test('accepts a 1-sat protected output with an anchor sized for the reclaim', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction({
        ...protectedArgs(3600),
        outputs: [
          {
            satoshis: 1,
            lockingScript: '51',
            outputDescription: 'Small protected recipient output'
          }
        ]
      })
      expect(protectedActionNeed(ctx, [], [{ satoshis: 1, lockingScriptLength: 1 }])).toBeLessThan(
        reclaimFloorSatoshis(ctx)
      )
      expect((await anchorOf(ctx, created.txid!)).satoshis).toBe(reclaimFloorSatoshis(ctx))
      const targetTx = Transaction.fromAtomicBEEF(created.tx!)
      expect(targetTx.inputs).toHaveLength(1)
      expect(targetTx.outputs).toHaveLength(1)
    } finally {
      await ctx.destroy()
    }
  })

  test('sizes the anchor to cover the reclaim for a value-neutral protected action', async () => {
    const ctx = await createHarness()
    try {
      // A 1-sat output the caller can later spend: OP_DROP OP_1, unlocked by OP_1.
      const source = await ctx.wallet.createAction({
        description: 'BRC-177 value-neutral source',
        outputs: [{ satoshis: 1, lockingScript: '7551', outputDescription: 'Caller token' }],
        options: { randomizeOutputs: false, acceptDelayedBroadcast: false }
      })
      const created = await ctx.wallet.createAction({
        description: 'BRC-177 value-neutral transfer',
        labels: ['p nosend expiry seconds 3600'],
        inputBEEF: source.tx,
        inputs: [{ outpoint: `${source.txid}.0`, unlockingScript: '51', inputDescription: 'Caller token' }],
        outputs: [{ satoshis: 1, lockingScript: '51', outputDescription: 'Transferred token' }],
        options: { noSend: true, randomizeOutputs: false }
      })

      const need = protectedActionNeed(
        ctx,
        [{ satoshis: 1, unlockingScriptLength: 1 }],
        [{ satoshis: 1, lockingScriptLength: 1 }]
      )
      const anchor = await anchorOf(ctx, created.txid!)
      expect(need).toBeLessThan(reclaimFloorSatoshis(ctx))
      expect(anchor.satoshis).toBe(reclaimFloorSatoshis(ctx))

      const targetTx = Transaction.fromAtomicBEEF(created.tx!)
      expect(targetTx.inputs).toHaveLength(2)
      expect(targetTx.inputs.map(input => `${input.sourceTXID}.${input.sourceOutputIndex}`).sort()).toEqual(
        [`${source.txid}.0`, `${anchor.txid}.${anchor.vout}`].sort()
      )
      expect(targetTx.outputs).toHaveLength(1)
      expect(targetTx.outputs[0].satoshis).toBe(1)
      const target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      const outputs = await ctx.active.findOutputs({ partial: { transactionId: target.transactionId } })
      expect(outputs.filter(output => output.change)).toHaveLength(0)

      // The armed reclaim is accepted by the processor once the deadline passes.
      expect(target.noSendExpiryState).toBe('signed')
      expect(target.noSendExpiryReclaimSatoshis).toBe(reclaimFloor(ctx).minimumOutput)
      await services.mineBlock()
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      const run = await processNoSendExpiryLifecycle(ctx.active)
      expect(run.reclaimActivated).toBe(1)
      expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid!)).toBeDefined()
    } finally {
      await ctx.destroy()
    }
  })

  test('keeps the exact anchor when the protected action needs more than the reclaim floor', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600))
      const need = protectedActionNeed(ctx, [], [{ satoshis: 5_000, lockingScriptLength: 1 }])
      expect(need).toBeGreaterThan(reclaimFloorSatoshis(ctx))
      expect((await anchorOf(ctx, created.txid!)).satoshis).toBe(need)
    } finally {
      await ctx.destroy()
    }
  })

  test('preserves exact-anchor semantics when the active storage charges a commission', async () => {
    const ctx = await createHarness()
    try {
      ctx.active.commissionSatoshis = 5
      ctx.active.commissionPubKeyHex = ctx.wallet.identityKey

      const created = await ctx.wallet.createAction(protectedArgs(3600))
      const target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      const targetTx = Transaction.fromAtomicBEEF(created.tx!)
      const outputs = await ctx.active.findOutputs({ partial: { transactionId: target.transactionId } })

      expect(targetTx.inputs).toHaveLength(1)
      expect(outputs.filter(output => output.purpose === 'storage-commission')).toHaveLength(1)
      expect(outputs.filter(output => output.change)).toHaveLength(0)
    } finally {
      await ctx.destroy()
    }
  })

  test('rejects corrupted activation state before constructing a protected transaction', async () => {
    await expectActivationFailure(
      (_ctx, args) => ({ ...args, target: { ...args.target, labels: [] } }),
      'BRC-177 noSend expiry label'
    )
    await expectActivationFailure(async (ctx, args) => {
      const funding = verifyOne(await ctx.active.findTransactions({ partial: { txid: args.fundingTxid } }))
      await ctx.active.updateTransaction(funding.transactionId, { status: 'failed' })
      return args
    }, 'funding transaction was not accepted')
    await expectActivationFailure(async (ctx, args) => {
      const anchor = verifyOne(
        await ctx.active.findOutputs({ partial: { txid: args.fundingTxid, vout: args.anchorVout } })
      )
      await ctx.active.updateOutput(anchor.outputId, { spendable: false })
      return args
    }, 'anchor is not available')
    await expectActivationFailure(async (ctx, args) => {
      const anchor = verifyOne(
        await ctx.active.findOutputs({ partial: { txid: args.fundingTxid, vout: args.anchorVout } })
      )
      await ctx.active.updateOutput(anchor.outputId, { satoshis: anchor.satoshis + 1 })
      return args
    }, 'no longer exactly funds')
    await expectActivationFailure(
      (_ctx, args) => ({
        ...args,
        target: {
          ...args.target,
          labels: [`p nosend expiry timestamp ${Math.floor(Date.now() / 1000) - 1}`]
        }
      }),
      'timestamp later than the current time'
    )
    await expectActivationFailure(
      async (_ctx, args) => ({
        ...args,
        target: { ...args.target, labels: [`p nosend expiry blockheight ${await services.getHeight()}`] }
      }),
      'blockheight later than the current best-chain height'
    )
    await expectActivationFailure(
      (_ctx, args) => ({
        ...args,
        target: { ...args.target, labels: [`p nosend expiry seconds ${Number.MAX_SAFE_INTEGER}`] }
      }),
      'safely schedulable'
    )

    const ctx = await createHarness()
    try {
      const activate = ctx.storage.activateNoSendExpiry.bind(ctx.storage)
      jest.spyOn(ctx.storage, 'activateNoSendExpiry').mockImplementationOnce(async args => {
        const result = await activate(args)
        return {
          ...result,
          action: {
            ...result.action,
            inputs: [...result.action.inputs, ...result.action.inputs]
          }
        }
      })
      await expect(ctx.wallet.createAction(protectedArgs(3600))).rejects.toThrow('exactly one managed anchor input')
    } finally {
      jest.restoreAllMocks()
      await ctx.destroy()
    }
  })

  test('rejects malformed or stale pre-signed reclaim material before arming', async () => {
    await expectArmFailure((_ctx, args) => ({ ...args, reclaimDerivationPrefix: '***' }), '16-byte base64')
    await expectArmFailure(
      (_ctx, args) => ({ ...args, reclaimDerivationPrefix: Utils.toBase64([1]) }),
      'canonical 16-byte base64'
    )
    await expectArmFailure((_ctx, args) => ({ ...args, reclaimRawTx: Array(1001).fill(0) }), 'at most 1000 bytes')
    await expectArmFailure(
      (_ctx, args) => ({ ...args, reclaimRawTx: [1, 0, 0, 0, 1] }),
      'valid serialized reclaim transaction'
    )
    await expectArmFailure((_ctx, args) => {
      const rawTx = [...asArray(args.reclaimRawTx), 0]
      return { ...args, reclaimRawTx: rawTx, reclaimTxid: Transaction.fromBinary(rawTx).id('hex') }
    }, 'Serialized transaction contains trailing data')
    await expectArmFailure((_ctx, args) => ({ ...args, reclaimTxid: '00'.repeat(32) }), 'hash of reclaimRawTx')
    await expectArmFailure(
      (_ctx, args) => ({ ...args, reclaimSatoshis: args.reclaimSatoshis - 1 }),
      'exact BRC-177 reclaim amount'
    )
    await expectArmFailure((_ctx, args) => {
      const reclaim = Transaction.fromBinary(asArray(args.reclaimRawTx))
      reclaim.outputs[0].lockingScript = Script.fromHex('51')
      return {
        ...args,
        reclaimRawTx: reclaim.toUint8Array(),
        reclaimTxid: reclaim.id('hex')
      }
    }, 'canonical P2PKH')
    await expectArmFailure(async (ctx, args) => {
      const target = verifyOne(await ctx.active.findTransactions({ partial: { reference: args.reference } }))
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryState: 'signed' })
      return args
    }, 'not waiting to be armed')
    await expectArmFailure(async (ctx, args) => {
      const target = verifyOne(await ctx.active.findTransactions({ partial: { reference: args.reference } }))
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryAnchorTxid: undefined })
      return args
    }, 'metadata is incomplete')
    await expectArmFailure(async (ctx, args) => {
      const target = verifyOne(await ctx.active.findTransactions({ partial: { reference: args.reference } }))
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      return args
    }, 'expired before it could be armed')
    await expectArmFailure((ctx, args) => {
      jest.spyOn(ctx.active, 'getRawTxOfKnownValidTransaction').mockResolvedValue(undefined)
      return args
    }, 'anchor source transaction is unavailable')
    await expectArmFailure((ctx, args) => {
      jest.spyOn(ctx.active, 'compareAndSetNoSendExpiryState').mockResolvedValueOnce(false)
      return args
    }, 'changed before it could be armed')
  })

  test('service ambiguity defers reclaim and malformed option combinations fail before pre-funding', async () => {
    const ctx = await createHarness()
    try {
      const initiallyUnmined = (await services.storage.getUnminedTransactions()).length
      const capabilities = jest.spyOn(ctx.storage, 'getCapabilities').mockResolvedValueOnce({})
      await expect(ctx.wallet.createAction(protectedArgs(3600))).rejects.toThrow(
        'Active storage does not support BRC-177'
      )
      capabilities.mockRestore()
      expect(await services.storage.getUnminedTransactions()).toHaveLength(initiallyUnmined)

      await expect(
        ctx.storage.prepareNoSendExpiry(
          Validation.validateCreateActionArgs({
            description: 'not a BRC-177 action',
            outputs: [
              {
                satoshis: 5_000,
                lockingScript: '51',
                outputDescription: 'ordinary output'
              }
            ],
            options: { noSend: true }
          })
        )
      ).rejects.toThrow('BRC-177 noSend expiry label')
      expect(await services.storage.getUnminedTransactions()).toHaveLength(initiallyUnmined)

      const arm = ctx.storage.armNoSendExpiry.bind(ctx.storage)
      const tamper = jest.spyOn(ctx.storage, 'armNoSendExpiry').mockImplementationOnce(async args => {
        const raw = Array.from(args.reclaimRawTx)
        raw[43] ^= 1
        return await arm({
          ...args,
          reclaimRawTx: raw,
          reclaimTxid: Transaction.fromBinary(raw).id('hex')
        })
      })
      await expect(ctx.wallet.createAction(protectedArgs(3600))).rejects.toThrow('SIGHASH_ALL')
      tamper.mockRestore()

      const unminedBefore = (await services.storage.getUnminedTransactions()).length
      await expect(
        ctx.wallet.createAction({
          ...protectedArgs(3600),
          options: { noSend: false }
        })
      ).rejects.toThrow('options.noSend')
      expect(await services.storage.getUnminedTransactions()).toHaveLength(unminedBefore)

      const malformedOptions = [
        { noSend: true, sendWith: ['03'.repeat(32)] },
        { noSend: true, noSendChange: [{ txid: '04'.repeat(32), vout: 0 }] },
        { noSend: true, returnTXIDOnly: true }
      ]
      for (const options of malformedOptions) {
        await expect(
          ctx.wallet.createAction({
            ...protectedArgs(3600),
            options: options as NonNullable<CreateActionArgs['options']>
          })
        ).rejects.toThrow()
      }
      expect(await services.storage.getUnminedTransactions()).toHaveLength(unminedBefore)

      await expect(
        ctx.wallet.createAction({
          ...protectedArgs(3600),
          labels: [`p nosend expiry timestamp ${Math.floor(Date.now() / 1000) - 1}`]
        })
      ).rejects.toThrow('timestamp later than the current time')
      expect(await services.storage.getUnminedTransactions()).toHaveLength(unminedBefore)

      await expect(
        ctx.wallet.createAction({
          ...protectedArgs(3600),
          labels: [`p nosend expiry blockheight ${await services.getHeight()}`]
        })
      ).rejects.toThrow('blockheight later than the current best-chain height')
      expect(await services.storage.getUnminedTransactions()).toHaveLength(unminedBefore)

      await expect(
        ctx.wallet.createAction({
          ...protectedArgs(3600),
          labels: [`p nosend expiry seconds ${Number.MAX_SAFE_INTEGER}`]
        })
      ).rejects.toThrow('safely schedulable')
      expect(await services.storage.getUnminedTransactions()).toHaveLength(unminedBefore)

      const created = await ctx.wallet.createAction(protectedArgs(3600))
      const target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      await services.mineBlock()
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      const statusSpy = jest.spyOn(services, 'getStatusForTxids').mockResolvedValueOnce({
        status: 'error',
        results: [],
        name: 'offline'
      })
      const run = await processNoSendExpiryLifecycle(ctx.active)
      statusSpy.mockRestore()
      expect(run.deferred).toBe(1)
      expect(run.reclaimActivated).toBe(0)
      const unchanged = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(unchanged.noSendExpiryState).toBe('revocation-requested')
      expect(await services.storage.getTransaction(unchanged.noSendExpiryReclaimTxid!)).toBeUndefined()

      const utxoSpy = jest
        .spyOn(services, 'getOutpointStatuses')
        .mockRejectedValueOnce(new Error('all UTXO services offline'))
      const inconclusive = await processNoSendExpiryLifecycle(ctx.active)
      utxoSpy.mockRestore()
      expect(inconclusive.deferred).toBe(1)
      expect(inconclusive.reclaimActivated).toBe(0)

      const malformedVerdict = jest
        .spyOn(services, 'getOutpointStatuses')
        .mockResolvedValueOnce('false' as unknown as OutpointStatus[])
      await expect(processNoSendExpiryLifecycle(ctx.active)).resolves.toMatchObject({
        deferred: 1,
        reclaimActivated: 0
      })
      malformedVerdict.mockRestore()
      expect(verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } })).noSendExpiryState).toBe(
        'revocation-requested'
      )
      const spentSpy = spentAnchorObservation()
      const conflicted = await processNoSendExpiryLifecycle(ctx.active)
      spentSpy.mockRestore()
      expect(conflicted).toMatchObject({ deferred: 1, reclaimActivated: 0 })
      expect(verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } })).noSendExpiryState).toBe(
        'conflicted'
      )

      const knownSpy = jest.spyOn(services, 'getStatusForTxids').mockResolvedValueOnce({
        name: 'independent lifecycle status fixture',
        status: 'success',
        results: [{ txid: created.txid!, status: 'known', depth: 0 }]
      })
      const lostObservationRace = jest.spyOn(ctx.active, 'compareAndSetNoSendExpiryState').mockResolvedValueOnce(false)
      const raced = await processNoSendExpiryLifecycle(ctx.active)
      lostObservationRace.mockRestore()
      knownSpy.mockRestore()
      expect(raced.observed).toBe(0)
      expect(verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } })).noSendExpiryState).toBe(
        'conflicted'
      )

      const recovered = await processNoSendExpiryLifecycle(ctx.active)
      expect(recovered.reclaimActivated).toBe(1)
      const reclaiming = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      expect(reclaiming.noSendExpiryState).toBe('reclaiming')
      expect(await services.storage.getTransaction(reclaiming.noSendExpiryReclaimTxid!)).toBeDefined()
    } finally {
      await ctx.destroy()
    }
  })

  test('a malformed expiry record cannot starve later valid reclaims', async () => {
    const ctx = await createHarness()
    try {
      const malformed = await ctx.wallet.createAction(protectedArgs(3600))
      const healthy = await ctx.wallet.createAction(protectedArgs(3600))
      const malformedTarget = verifyOne(await ctx.active.findTransactions({ partial: { txid: malformed.txid } }))
      const healthyTarget = verifyOne(await ctx.active.findTransactions({ partial: { txid: healthy.txid } }))
      await services.mineBlock()
      await ctx.active.updateTransaction(malformedTarget.transactionId, {
        noSendExpiryDeadline: 0,
        noSendExpiryReclaimRawTx: [0]
      })
      await ctx.active.updateTransaction(healthyTarget.transactionId, { noSendExpiryDeadline: 0 })

      const run = await processNoSendExpiryLifecycle(ctx.active)

      expect(run).toMatchObject({ inspected: 2, reclaimActivated: 1, deferred: 1, errors: 1 })
      expect(await services.storage.getTransaction(malformedTarget.noSendExpiryReclaimTxid!)).toBeUndefined()
      expect(await services.storage.getTransaction(healthyTarget.noSendExpiryReclaimTxid!)).toBeDefined()
    } finally {
      await ctx.destroy()
    }
  })

  test('incomplete and undated lifecycle records fail closed without throwing from the monitor pass', async () => {
    const ctx = await createHarness()
    try {
      const incomplete = await ctx.wallet.createAction(protectedArgs(3600))
      const missingDeadline = await ctx.wallet.createAction(protectedArgs(3600))
      const incompleteTarget = verifyOne(await ctx.active.findTransactions({ partial: { txid: incomplete.txid } }))
      const missingDeadlineTarget = verifyOne(
        await ctx.active.findTransactions({ partial: { txid: missingDeadline.txid } })
      )
      await services.mineBlock()
      await ctx.active.updateTransaction(incompleteTarget.transactionId, {
        noSendExpiryDeadline: 0,
        noSendExpiryReclaimRawTx: null as any
      })
      await ctx.active.updateTransaction(missingDeadlineTarget.transactionId, {
        noSendExpiryDeadline: null as any
      })

      const run = await processNoSendExpiryLifecycle(ctx.active)

      expect(run).toMatchObject({ inspected: 2, reclaimActivated: 0, deferred: 1, errors: 1 })
      expect(await services.storage.getTransaction(incompleteTarget.noSendExpiryReclaimTxid!)).toBeUndefined()
      expect(
        verifyOne(
          await ctx.active.findTransactions({ partial: { transactionId: missingDeadlineTarget.transactionId } })
        ).noSendExpiryState
      ).toBe('signed')
    } finally {
      await ctx.destroy()
    }
  })

  test.each([false, true])(
    'lifecycle retains the actual original epoch through preparation, signed=%s',
    async signed => {
      const ctx = await createHarness()
      try {
        const created = await ctx.wallet.createAction(protectedArgs(3600, signed))
        const target = verifyOne(
          await ctx.active.findTransactions({
            partial: signed ? { txid: created.txid } : { reference: created.signableTransaction!.reference }
          })
        )
        await services.mineBlock()
        await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
        const user = verifyOne(await ctx.active.findUsers({ partial: { identityKey: ctx.wallet.identityKey } }))
        const changeRole = async () => {
          await ctx.active.updateUser(user.userId, { activeStorage: 'another-primary' })
          await ctx.active.updateUser(user.userId, { activeStorage: ctx.activeKey })
        }
        if (signed) {
          const status = services.getStatusForTxids.bind(services)
          jest.spyOn(services, 'getStatusForTxids').mockImplementationOnce(async txids => {
            const observed = await status(txids)
            await changeRole()
            return observed
          })
        } else {
          const capture = ctx.active.activeWriteTransaction.bind(ctx.active)
          jest.spyOn(ctx.active, 'activeWriteTransaction').mockImplementationOnce(async auth => {
            const write = await capture(auth)
            await changeRole()
            return write
          })
        }
        const before = verifyOne(
          await ctx.active.findOutputs({
            partial: { userId: target.userId, txid: target.noSendExpiryAnchorTxid, vout: target.noSendExpiryAnchorVout }
          })
        )
        const run = await processNoSendExpiryLifecycle(ctx.active)
        expect(run).toMatchObject({ cancelled: 0, reclaimActivated: 0, deferred: 1, errors: 0 })
        const current = verifyOne(
          await ctx.active.findTransactions({ partial: { transactionId: target.transactionId } })
        )
        expect(current.noSendExpiryState).toBe(signed ? 'signed' : 'unsigned')
        expect(current.status).toBe(target.status)
        expect(verifyOne(await ctx.active.findOutputs({ partial: { outputId: before.outputId } })).spentBy).toBe(
          before.spentBy
        )
        if (target.noSendExpiryReclaimTxid != null)
          expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid)).toBeUndefined()
        const fresh = await processNoSendExpiryLifecycle(ctx.active)
        expect(signed ? fresh.reclaimActivated : fresh.cancelled).toBe(1)
      } finally {
        jest.restoreAllMocks()
        await ctx.destroy()
      }
    }
  )

  test('reclaim activation cannot cross a primary ABA during the actual anchor observation', async () => {
    const ctx = await createHarness()
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600))
      const target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      await services.mineBlock()
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      const anchor = await anchorOf(ctx, created.txid!)
      const user = verifyOne(await ctx.active.findUsers({ partial: { identityKey: ctx.wallet.identityKey } }))
      const lookup = services.getOutpointStatuses.bind(services)
      jest.spyOn(services, 'getOutpointStatuses').mockImplementationOnce(async points => {
        const actual = await lookup(points)
        await ctx.active.updateUser(user.userId, { activeStorage: 'another-primary' })
        await ctx.active.updateUser(user.userId, { activeStorage: ctx.activeKey })
        return actual
      })
      const post = jest.spyOn(services, 'postBeef')
      const stale = await processNoSendExpiryLifecycle(ctx.active)
      expect(stale).toMatchObject({ reclaimActivated: 0, deferred: 1, errors: 0 })
      expect(post).not.toHaveBeenCalled()
      expect(
        verifyOne(await ctx.active.findTransactions({ partial: { transactionId: target.transactionId } }))
          .noSendExpiryState
      ).toBe('revocation-requested')
      expect(verifyOne(await ctx.active.findOutputs({ partial: { outputId: anchor.outputId } })).spentBy).toBe(
        anchor.spentBy
      )
      expect(await ctx.active.findTransactions({ partial: { txid: target.noSendExpiryReclaimTxid } })).toEqual([])
      expect((await processNoSendExpiryLifecycle(ctx.active)).reclaimActivated).toBe(1)
      expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid!)).toBeDefined()
    } finally {
      jest.restoreAllMocks()
      await ctx.destroy()
    }
  })

  test('actual lifecycle status work yields manager ownership to foreground SQL', async () => {
    const ctx = await createHarness()
    let release!: () => void
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    let entered!: () => void
    const reached = new Promise<void>(resolve => {
      entered = resolve
    })
    let pending: Promise<string> | undefined
    let foreground: Promise<unknown> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const created = await ctx.wallet.createAction(protectedArgs(3600))
      const target = verifyOne(await ctx.active.findTransactions({ partial: { txid: created.txid } }))
      await services.mineBlock()
      await ctx.active.updateTransaction(target.transactionId, { noSendExpiryDeadline: 0 })
      const status = services.getStatusForTxids.bind(services)
      jest.spyOn(services, 'getStatusForTxids').mockImplementationOnce(async txids => {
        entered()
        await gate
        return await status(txids)
      })
      pending = new TaskNoSendExpiry(ctx.monitor).runTask()
      await Promise.race([
        reached,
        pending.then(() => {
          throw new Error('Lifecycle did not reach actual status observation')
        })
      ])
      const user = verifyOne(await ctx.active.findUsers({ partial: { identityKey: ctx.wallet.identityKey } }))
      const basket = verifyOne(
        await ctx.active.findOutputBaskets({ partial: { userId: user.userId, name: 'default' } })
      )
      foreground = ctx.storage.runAsStorageProvider(async sp => {
        await sp.updateOutputBasket(basket.basketId, { numberOfDesiredUTXOs: 8 })
        return verifyOne(await sp.findOutputBaskets({ partial: { basketId: basket.basketId } })).numberOfDesiredUTXOs
      })
      await expect(
        Promise.race([
          foreground,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Foreground SQL blocked by expiry status observation')), 1500)
          })
        ])
      ).resolves.toBe(8)
      release()
      expect(await pending).toContain('activated=1')
      expect(await services.storage.getTransaction(target.noSendExpiryReclaimTxid!)).toBeDefined()
    } finally {
      if (timer != null) clearTimeout(timer)
      release()
      await Promise.allSettled([pending, foreground])
      jest.restoreAllMocks()
      await ctx.destroy()
    }
  })
})
