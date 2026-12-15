import { Beef, CachedKeyDeriver, CreateActionResult, PrivateKey, Script, Transaction, Utils } from '@bsv/sdk'
import { Knex, knex as makeKnex } from 'knex'
import { Wallet } from '../../../src/Wallet'
import { MockServices } from '../../../src/mockchain/MockServices'
import { Monitor } from '../../../src/monitor/Monitor'
import { exportBRC39, importBRC39 } from '../../../src/storage/portable'
import { StorageKnex } from '../../../src/storage/StorageKnex'
import { WalletStorageManager } from '../../../src/storage/WalletStorageManager'
import { ScriptTemplateBRC29 } from '../../../src/utility/ScriptTemplateBRC29'
import { randomBytesHex } from '../../../src/utility/utilityHelpers'
import { asArray } from '../../../src/utility/utilityHelpers.noBuffer'

/**
 * A declared ancestor must never be left half-carried in the result BEEF.
 *
 * THE INVARIANT. A recipient can handle an ancestor that is absent or txid-only: it skips it and
 * restores it from its own records. It can handle one carried complete. It can do NEITHER with
 * one that is present, unproven, and whose input sources are missing -- that is not provable and
 * not marked as omitted. Under BRC-105 the payer has already broadcast by the time a recipient
 * rejects, so that shape costs the payer real satoshis and buys nothing.
 *
 * WHY THIS USES THE TWO-STEP SIGNABLE FLOW, and why a one-shot createAction cannot show it.
 * Storage omits a declared ancestor from inputBeef correctly. What re-materializes it is a
 * SEPARATE channel: for each funding output, storage also supplies `sourceTransaction` from its
 * own records, gated on isSignAction (storage/methods/actionBatch.ts) --
 *
 *     if (args.isSignAction && args.includeAllSourceTransactions) {
 *       copy.sourceTransaction = await storage.getRawTxOfKnownValidTransaction(output.txid)
 *     }
 *
 * -- which knownTxids does not touch. signAction then does `beef.mergeTransaction(prior.tx)` over
 * a BEEF storage had already trimmed, and Beef.mergeTransactionGraph merges that source as a FULL
 * entry, overwriting the omission. The walk stops there, because the source transaction carries no
 * sources of its own: ancestor whole, grandparents gone.
 *
 * isSignAction is false for a one-shot createAction, so sourceTransaction is never populated,
 * nothing is re-materialized, and the result is correct by accident. That is why three earlier
 * harnesses driving createAction directly all produced a correct BEEF while the real wallet did
 * not: an interactive wallet must show the user a payment before signing it, so every BRC-105
 * payment it makes goes through createAction(signAndProcess: false) + signAction.
 *
 * The funding action is genuinely broadcast and mined, via MockServices, so that
 * getRawTxOfKnownValidTransaction has raw bytes to return.
 */
describe('knownTxids in the result BEEF', () => {
  jest.setTimeout(120_000)

  let chainDb: Knex
  let services: MockServices

  beforeAll(async () => {
    chainDb = makeKnex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
      pool: { min: 1, max: 1 }
    })
    services = new MockServices(chainDb)
    await services.initialize()
    // Mature coinbases, so the wallet can be funded by a transaction the mock processor
    // validates normally.
    for (let i = 0; i < 105; i++) await services.mineBlock()
  })

  afterAll(async () => {
    await chainDb.destroy()
  })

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
    const template = new ScriptTemplateBRC29({ derivationPrefix, derivationSuffix, keyDeriver: wallet.keyDeriver })
    const payment = new Transaction()
    payment.addInput({
      sourceTransaction: source,
      sourceOutputIndex: 0,
      unlockingScript: new Script(),
      sequence: 0xffffffff
    })
    payment.addOutput({ satoshis: 1_000_000, lockingScript: template.lock(keys.privateKey, keys.publicKey) })

    const sourceProof = await services.getMerklePath(utxo.txid)
    const submitBeef = new Beef()
    const sourceBump = submitBeef.mergeBump(sourceProof.merklePath!)
    submitBeef.mergeRawTx(sourceRaw, sourceBump)
    submitBeef.mergeRawTx(payment.toUint8Array())
    const paymentTxid = payment.id('hex')
    expect((await services.postBeef(submitBeef, [paymentTxid]))[0].status).toBe('success')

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
            paymentRemittance: { derivationPrefix, derivationSuffix, senderIdentityKey: wallet.identityKey }
          }
        ],
        description: 'Fund the knownTxids test wallet'
      })
    ).resolves.toMatchObject({ accepted: true })
  }

  async function createWallet(
    rootKey = PrivateKey.fromHex(randomBytesHex(32)),
    network = services,
    restore?: { bytes: number[] | Uint8Array; password: string }
  ) {
    const keyDeriver = new CachedKeyDeriver(rootKey)
    const identityKey = rootKey.toPublicKey().toString()
    const db = makeKnex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
      pool: { min: 1, max: 1 }
    })
    const key = randomBytesHex(33)
    const provider = new StorageKnex({
      chain: 'mock',
      knex: db,
      commissionSatoshis: 0,
      feeModel: { model: 'sat/kb', value: 1 }
    })
    await provider.migrate('knownTxids_wallet', key)
    await provider.makeAvailable()
    if (restore) await importBRC39(provider, restore.bytes, restore.password, { mode: 'restore' })
    const storage = new WalletStorageManager(identityKey, provider)
    await storage.makeAvailable()
    storage.setServices(network)
    if (restore) await storage.setActive(key)
    const monitor = new Monitor({
      chain: 'mock',
      storage,
      services: network,
      chaintracks: network.tracker as any,
      msecsWaitPerMerkleProofServiceReq: 0,
      taskRunWaitMsecs: 5_000,
      abandonedMsecs: 300_000,
      unprovenAttemptsLimitTest: 100,
      unprovenAttemptsLimitMain: 144,
      maxRebroadcastAttempts: 0,
      startupTaskMode: 'default'
    })
    const wallet = new Wallet({ chain: 'mock', keyDeriver, storage, services: network, monitor })
    if (!restore) await fundWallet(wallet)
    return {
      provider,
      wallet,
      destroy: async () => {
        await wallet.destroy()
        await db.destroy()
      }
    }
  }

  test('restores an offline BRC-29 receipt and spends after loss of the device, storage and original proof service', async () => {
    const keyHex = randomBytesHex(32)
    const password = randomBytesHex(32)
    const original = await createWallet(PrivateKey.fromHex(keyHex))
    let bytes: number[] | Uint8Array
    try {
      bytes = await exportBRC39(original.provider, original.wallet.identityKey, password)
    } finally {
      await original.destroy()
    }

    // Both nodes see the same simulated blockchain. Only the recovery service
    // is installed on the new device, and it cannot supply transaction history.
    const recovery = new MockServices(chainDb)
    await recovery.initialize()
    const proofRead = jest
      .spyOn(recovery, 'getMerklePath')
      .mockRejectedValue(new Error('Original proof service offline'))
    const bodyRead = jest.spyOn(recovery, 'getRawTx').mockRejectedValue(new Error('Original transaction store offline'))
    const restored = await createWallet(PrivateKey.fromHex(keyHex), recovery, { bytes, password })
    try {
      const result = await restored.wallet.createAction({
        description: 'Spend a restored BRC-29 receipt',
        outputs: [{ satoshis: 5000, lockingScript: '51', outputDescription: 'recipient' }],
        options: { randomizeOutputs: false, acceptDelayedBroadcast: false }
      })
      expect(result.txid).toBeDefined()
      expect(result.tx).toBeDefined()
      expect(await Beef.fromBinary(result.tx!).verify(recovery.tracker)).toBe(true)
      expect(proofRead).not.toHaveBeenCalled()
      expect(bodyRead).not.toHaveBeenCalled()
      await recovery.mineBlock()
      proofRead.mockRestore()
      const proof = (await recovery.getMerklePath(result.txid!)).merklePath
      expect(proof).toBeDefined()
      expect(await proof!.verify(result.txid!, recovery.tracker)).toBe(true)
    } finally {
      proofRead.mockRestore()
      bodyRead.mockRestore()
      await restored.destroy()
    }
  })

  const reorgSpend = {
    description: 'Spend a re-mined receipt',
    outputs: [{ satoshis: 5000, lockingScript: '51', outputDescription: 'recipient' }],
    options: { randomizeOutputs: false, acceptDelayedBroadcast: false }
  }

  test('preserves the original signed payment and its reserved funding across a stale proof', async () => {
    const original = await createWallet()
    try {
      const userId = await original.wallet.storage.getUserId()
      const [coin] = await original.provider.findOutputs({ partial: { userId, spendable: true } })
      const [previous] = await original.provider.findProvenTxs({ partial: { txid: coin.txid } })
      await services.reorg(previous.height, 1)
      await expect(
        original.wallet.createAction({ ...reorgSpend, options: { ...reorgSpend.options, returnTXIDOnly: true } })
      ).rejects.toMatchObject({ code: 'WERR_INVALID_MERKLE_ROOT', txid: coin.txid })
      const [pendingSend] = await original.provider.findTransactions({ partial: { userId }, status: ['unprocessed'] })
      expect(pendingSend.txid).toBeDefined()
      const signedTxid = pendingSend.txid!
      const [request] = await original.provider.findProvenTxReqs({ partial: { txid: signedTxid } })
      expect(request.status).toBe('unprocessed')
      original.wallet.monitor!.options.abandonedMsecs = 0
      await original.wallet.monitor!.runTask('FailAbandoned')
      expect(
        (await original.provider.findTransactions({ partial: { transactionId: pendingSend.transactionId } }))[0].status
      ).toBe('unprocessed')
      expect((await original.provider.findProvenTxReqs({ partial: { txid: pendingSend.txid } }))[0].status).toBe(
        'unprocessed'
      )
      const [held] = await original.provider.findOutputs({ partial: { outputId: coin.outputId } })
      expect(held).toMatchObject({ purpose: 'change-proof-hold', spendable: false, spentBy: pendingSend.transactionId })
      await services.reorg(previous.height, 2, { [coin.txid!]: 1 })
      const broadcast = jest.spyOn(services, 'postBeef')
      try {
        const result = await original.wallet.createAction({
          description: 'Submit original after re-mining',
          options: { sendWith: [signedTxid], acceptDelayedBroadcast: false }
        })
        expect(result.sendWithResults).toContainEqual(expect.objectContaining({ txid: signedTxid, status: 'unproven' }))
        expect(broadcast).toHaveBeenCalledTimes(1)
        const [posted, txids] = broadcast.mock.calls[0]
        expect(txids).toEqual([signedTxid])
        expect(await posted.verify(services.tracker)).toBe(true)
        expect(posted.findTxid(signedTxid)?.tx?.toBinary()).toEqual(asArray(request.rawTx))
      } finally {
        broadcast.mockRestore()
      }
    } finally {
      await original.destroy()
    }
  })

  test('preserves the orphaned-change hold through encrypted portable restore and spends after re-mining', async () => {
    const key = PrivateKey.fromRandom()
    const password = randomBytesHex(32)
    const original = await createWallet(key)
    let archive: number[] | Uint8Array
    let outpoint: string
    try {
      const userId = await original.wallet.storage.getUserId()
      const [coin] = await original.provider.findOutputs({ partial: { userId, spendable: true } })
      outpoint = `${coin.txid}.${coin.vout}`
      const [previous] = await original.provider.findProvenTxs({ partial: { txid: coin.txid } })
      const baseline = await original.wallet.listOutputs({ basket: 'default', include: 'entire transactions' })
      expect(original.wallet.getKnownTxids()).toContain(coin.txid)
      const omitted = new Beef()
      omitted.mergeTxidOnly(coin.txid!)
      // Simulate a peer sending the negotiated txid-only BEEF wire shape.
      // The fallback still goes through real storage and the mock chain.
      const listing = jest.spyOn(original.wallet.storage, 'listOutputs')
      const omit = (entry: typeof baseline) => listing.mockResolvedValueOnce({ ...entry, BEEF: omitted.toBinary() })
      omit(baseline)
      expect(
        await Beef.fromBinary(
          (await original.wallet.listOutputs({ basket: 'default', include: 'entire transactions' })).BEEF!
        ).verify(services.tracker)
      ).toBe(true)
      expect(listing).toHaveBeenCalledTimes(1)
      listing.mockClear()
      await services.reorg(previous.height, 1)
      omit(baseline)
      await expect(
        original.wallet.listOutputs({ basket: 'default', include: 'entire transactions' })
      ).rejects.toMatchObject({
        code: 'WERR_INVALID_MERKLE_ROOT',
        txid: coin.txid
      })
      expect(listing).toHaveBeenCalledTimes(2)
      listing.mockClear()
      // Include the funding proof so the stale root is caught before signing.
      await expect(
        original.wallet.createAction({ ...reorgSpend, options: { ...reorgSpend.options, knownTxids: [] } })
      ).rejects.toMatchObject({
        code: 'WERR_INVALID_MERKLE_ROOT',
        txid: coin.txid
      })
      const [held] = await original.provider.findOutputs({ partial: { outputId: coin.outputId } })
      expect(held).toMatchObject({ purpose: 'change-proof-hold', basketId: coin.basketId, userId })
      await expect(original.wallet.relinquishOutput({ basket: 'default', output: outpoint })).rejects.toThrow(
        'awaiting canonical evidence'
      )
      await services.reorg(previous.height, 2, { [coin.txid!]: 1 })
      omit(baseline)
      const listed = await original.wallet.listOutputs({ basket: 'default', include: 'entire transactions' })
      expect(listing).toHaveBeenCalledTimes(2)
      listing.mockClear()
      omit(listed)
      const repeated = await original.wallet.listOutputs({ basket: 'default', include: 'entire transactions' })
      expect(await Beef.fromBinary(repeated.BEEF!).verify(services.tracker)).toBe(true)
      expect(listing).toHaveBeenCalledTimes(1)
      listing.mockRestore()
      expect(listed.totalOutputs).toBe(1)
      expect(listed.outputs[0]).toMatchObject({ outpoint, spendable: false })
      expect((await original.provider.findProvenTxs({ partial: { txid: coin.txid } }))[0].height).toBe(
        previous.height + 1
      )
      archive = await exportBRC39(original.provider, original.wallet.identityKey, password)
    } finally {
      await original.destroy()
    }

    const replacement = new MockServices(chainDb)
    await replacement.initialize()
    const restored = await createWallet(key, replacement, { bytes: archive, password })
    try {
      const [coin] = await restored.provider.findOutputs({ partial: { purpose: 'change-proof-hold' } })
      expect(`${coin.txid}.${coin.vout}`).toBe(outpoint)
      const unavailable = jest.spyOn(replacement, 'getOutpointStatuses').mockResolvedValueOnce([])
      await expect(restored.wallet.createAction(reorgSpend)).rejects.toThrow('confirmed unspent evidence')
      expect((await restored.provider.findOutputs({ partial: { outputId: coin.outputId } }))[0].purpose).toBe(
        'change-proof-hold'
      )
      unavailable.mockRestore()
      const recovered = await restored.wallet.createAction(reorgSpend)
      expect(recovered.txid).toBeDefined()
      expect(await Beef.fromBinary(recovered.tx!).verify(replacement.tracker)).toBe(true)
      expect((await restored.provider.findOutputs({ partial: { outputId: coin.outputId } }))[0]).toMatchObject({
        purpose: 'change',
        spendable: false
      })
    } finally {
      await restored.destroy()
    }
  })

  /**
   * Mirrors the recipient's own rule. A source counts as resolvable if it is carried in full, or
   * if it was declared -- a declared one is restored from the recipient's records. Anything else
   * is a dead end the recipient can neither verify nor look up.
   */
  function unverifiableInFull(beef: Beef, declared: string[]): string[] {
    const carriedInFull = new Set(beef.txs.filter(btx => !btx.isTxidOnly).map(btx => btx.txid))
    const broken: string[] = []
    for (const btx of beef.txs) {
      if (btx.isTxidOnly || btx.bumpIndex !== undefined) continue
      for (const input of btx.tx?.inputs ?? []) {
        const sourceTxid = input.sourceTXID
        if (sourceTxid == null) continue
        if (carriedInFull.has(sourceTxid) || declared.includes(sourceTxid)) continue
        broken.push(`${btx.txid} is carried in full but its source ${sourceTxid} is neither present nor declared`)
      }
    }
    return broken
  }

  test('a deferred wallet payment quotes the same proof ancestry that the recipient will receive', async () => {
    const { wallet, destroy } = await createWallet()
    try {
      const outputs = [{ satoshis: 5_000, lockingScript: '51', outputDescription: 'recipient' }]
      const parent = await wallet.createAction({
        description: 'Create unconfirmed change',
        outputs,
        options: { randomizeOutputs: false }
      })
      const draft = await wallet.createAction({
        description: 'Spend unconfirmed change',
        outputs,
        options: { knownTxids: [], randomizeOutputs: false, signAndProcess: false, returnTXIDOnly: false }
      })
      const { reference, tx } = draft.signableTransaction!
      const proposal = Beef.fromBinaryStrict(tx)
      expect(proposal.findTxid(parent.txid!)).toBeDefined()
      expect(unverifiableInFull(proposal, [])).toEqual([])
      expect(proposal.bumps.length).toBeGreaterThan(0)

      const signed = await wallet.signAction({ reference, spends: {} })
      const preview = Transaction.fromAtomicBEEF(tx)
      const actual = Transaction.fromAtomicBEEF(signed.tx!)
      const quotedLength = preview.toAtomicBEEF(false).length
      expect(actual.toAtomicBEEF(false).length).toBeLessThanOrEqual(quotedLength + 256 * preview.inputs.length)
      // Filling in the unlocks must reproduce the exact token without needing new proof data.
      preview.inputs.forEach((input, i) => {
        input.unlockingScript = actual.inputs[i].unlockingScript
      })
      expect(preview.toAtomicBEEF(false)).toEqual(actual.toAtomicBEEF(false))
    } finally {
      await destroy()
    }
  })

  test('a declared ancestor is never left carried in full with its sources missing', async () => {
    const { wallet, destroy } = await createWallet()
    try {
      // Sent, not noSend: this is what makes it a KNOWN VALID transaction, which is what causes
      // storage to hand back its raw bytes as an input's sourceTransaction later.
      const first: CreateActionResult = await wallet.createAction({
        description: 'first payment',
        outputs: [{ satoshis: 5_000, lockingScript: '51', outputDescription: 'recipient' }],
        options: { randomizeOutputs: false }
      })
      expect(first.txid).toBeDefined()

      // Spends the first payment's change while it is still unconfirmed -- the self-chained case
      // a declaration exists to collapse.
      // TWO-STEP SIGNABLE FLOW. isSignAction is what gates
      // actionBatch.ts:375 `if (args.isSignAction && args.includeAllSourceTransactions)`,
      // the line that populates sourceTransaction from storage.
      const second: CreateActionResult = await wallet.createAction({
        description: 'second payment, declaring the first',
        outputs: [{ satoshis: 5_000, lockingScript: '51', outputDescription: 'recipient' }],
        options: {
          knownTxids: [first.txid!],
          randomizeOutputs: false,
          signAndProcess: false
        }
      })
      expect(second.signableTransaction).toBeDefined()
      const signed = await wallet.signAction({
        reference: second.signableTransaction!.reference,
        spends: {}
      })
      expect(signed.tx).toBeDefined()

      const beef = Beef.fromBinary(signed.tx!)
      expect(unverifiableInFull(beef, [first.txid!])).toEqual([])

      // returnTXIDOnly is decided at sign time. The result must carry no transaction bytes,
      // including no re-materialized ancestor.
      const third = await wallet.createAction({
        description: 'txid-only sign result',
        outputs: [{ satoshis: 5_000, lockingScript: '51', outputDescription: 'recipient' }],
        options: { randomizeOutputs: false, signAndProcess: false }
      })
      expect(third.signableTransaction).toBeDefined()
      const txidOnly = await wallet.signAction({
        reference: third.signableTransaction!.reference,
        spends: {},
        options: { returnTXIDOnly: true }
      })
      expect(txidOnly.txid).toBeDefined()
      expect(txidOnly.tx).toBeUndefined()
    } finally {
      await destroy()
    }
  })
})
