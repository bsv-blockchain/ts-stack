import { Beef, CachedKeyDeriver, PrivateKey, Transaction, Script } from '@bsv/sdk'
import { knex, Knex } from 'knex'
import { Wallet } from '../Wallet'
import { ScriptTemplateBRC29 } from '../utility/ScriptTemplateBRC29'
import { createCoinbaseTransaction } from '../mockchain/MockMiner'
import { WalletPermissionsManager, type ActionCost, type PermissionActionReview } from '../WalletPermissionsManager'
import { MockServices } from '../mockchain/MockServices'
import { StorageKnex } from '../storage/StorageKnex'
import { WalletStorageManager } from '../storage/WalletStorageManager'

/** Real signing and token funding against isolated, empty SQLite storage. No network or real funds. */
describe('unfunded permission grants with a local wallet', () => {
  let databases: Knex[]
  let wallet: Wallet
  let services: MockServices
  let manager: WalletPermissionsManager
  let prompts: number
  let outcomes: string[]
  const originator = 'local-permission-test.example'
  const signatureArgs = {
    data: [1, 2, 3],
    protocolID: [1, 'local permission test'] as [0 | 1 | 2, string],
    keyID: '1',
    counterparty: 'self'
  }

  function memoryDatabase(): Knex {
    const db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
      pool: { min: 1, max: 1 }
    })
    databases.push(db)
    return db
  }

  function permissions(): WalletPermissionsManager {
    const result = new WalletPermissionsManager(wallet, 'admin.local', { seekGroupedPermission: false })
    result.bindCallback('onProtocolPermissionRequested', async request => {
      prompts++
      const outcome = await result.grantPermissionWithOutcome({
        requestID: request.requestID,
        unfundedSessionDurationMs: 120_000
      })
      outcomes.push(outcome.reason ?? outcome.persistence)
    })
    return result
  }

  beforeEach(async () => {
    databases = []
    prompts = 0
    outcomes = []
    services = new MockServices(memoryDatabase())
    await services.initialize()
    const keyDeriver = new CachedKeyDeriver(PrivateKey.fromHex('11'.repeat(32)))
    const active = new StorageKnex({
      chain: 'mock',
      knex: memoryDatabase(),
      commissionSatoshis: 10,
      commissionPubKeyHex: PrivateKey.fromHex('25'.repeat(32)).toPublicKey().toString(),
      feeModel: { model: 'sat/kb', value: 1 }
    })
    await active.migrate('unfunded-permission-test', '02' + '22'.repeat(32))
    await active.makeAvailable()
    const storage = new WalletStorageManager(keyDeriver.identityKey, active)
    await storage.makeAvailable()
    storage.setServices(services)
    wallet = new Wallet({ chain: 'mock', keyDeriver, storage, services })
    manager = permissions()
  })

  afterEach(async () => {
    jest.restoreAllMocks()
    for (const db of databases) await db.destroy()
  })

  it('signs and verifies repeatedly with zero coins, then re-prompts after manager restart', async () => {
    const first = await manager.createSignature(signatureArgs, originator)
    await expect(wallet.verifySignature({ ...signatureArgs, signature: first.signature }, originator)).resolves.toEqual(
      { valid: true }
    )
    expect(outcomes).toEqual(['unfunded'])
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    const second = await manager.createSignature(signatureArgs, originator)
    await expect(
      wallet.verifySignature({ ...signatureArgs, signature: second.signature }, originator)
    ).resolves.toEqual({ valid: true })
    expect(prompts).toBe(1)
    await expect(manager.listProtocolPermissions({ originator })).resolves.toEqual([])
    manager = permissions()
    await manager.createSignature(signatureArgs, originator)
    expect(prompts).toBe(2)
    expect(outcomes).toEqual(['unfunded', 'unfunded'])
  })

  it('revokes a session grant without coins and prompts on the next signature', async () => {
    await manager.createSignature(signatureArgs, originator)
    await expect(manager.revokeAllForOriginator(originator)).resolves.toEqual([])
    await manager.createSignature(signatureArgs, originator)
    expect(prompts).toBe(2)
    expect(outcomes).toEqual(['unfunded', 'unfunded'])
  })

  async function fund(): Promise<void> {
    for (let i = 0; i < 103; i++) await services.mineBlock()
    const source = createCoinbaseTransaction(1)
    const keys = wallet.getClientChangeKeyPair()
    const derivationPrefix = 'YWFh'
    const derivationSuffix = 'YmJi'
    const template = new ScriptTemplateBRC29({ derivationPrefix, derivationSuffix, keyDeriver: wallet.keyDeriver })
    const payment = new Transaction()
    payment.addInput({
      sourceTransaction: source,
      sourceOutputIndex: 0,
      unlockingScript: new Script(),
      sequence: 0xffffffff
    })
    payment.addOutput({ satoshis: 100_000, lockingScript: template.lock(keys.privateKey, keys.publicKey) })
    const chain = new Beef()
    chain.mergeRawTx(
      source.toUint8Array(),
      chain.mergeBump((await services.getMerklePath(source.id('hex'))).merklePath!)
    )
    chain.mergeRawTx(payment.toUint8Array())
    const id = payment.id('hex')
    expect((await services.postBeef(chain, [id]))[0].status).toBe('success')
    await services.mineBlock()
    payment.merklePath = (await services.getMerklePath(id)).merklePath
    await wallet.internalizeAction({
      tx: payment.toAtomicBEEF(),
      description: 'Fund consent tests',
      outputs: [
        {
          outputIndex: 0,
          protocol: 'wallet payment',
          paymentRemittance: { derivationPrefix, derivationSuffix, senderIdentityKey: wallet.identityKey }
        }
      ]
    })
  }

  async function grant(review: PermissionActionReview) {
    const group = { basketAccess: [{ basket: 'receipts', description: 'Save receipts' }] }
    const host = new WalletPermissionsManager(wallet, 'admin.local')
    jest.spyOn(host as any, 'fetchManifestGroupPermissions').mockResolvedValue(group)
    let granted
    host.bindCallback('onGroupedPermissionRequested', async request => {
      granted = await host.grantGroupedPermissionWithOutcome({ requestID: request.requestID, granted: group, review })
    })
    await host.waitForAuthentication({}, originator)
    expect(granted).toMatchObject({ persistence: 'token' })
    return host
  }

  it('reports the same DSAP lifetime and limit the wallet reads after reload', async () => {
    await fund()
    let ready!: (id: string) => void
    const prompted = new Promise<string>(resolve => {
      ready = resolve
    })
    manager.bindCallback('onSpendingAuthorizationRequested', request => {
      ready(request.requestID)
    })
    const payment = manager.ensureSpendingAuthorization({ originator, satoshis: 5 })
    const grant = await manager.grantPermissionWithOutcome({ requestID: await prompted, amount: 75, expiry: 0 })
    await expect(payment).resolves.toBe(true)
    expect(grant.persistence).toBe('token')
    expect(grant.grants[0]).toMatchObject({ expiresAt: 0, request: { spending: { satoshis: 75 } } })
    const [stored] = await permissions().listSpendingAuthorizations({ originator })
    expect(stored.expiry * 1000).toBe(grant.grants[0].expiresAt)
    expect(stored.authorizedAmount).toBe(grant.grants[0].request.spending!.satoshis)
  })

  it('aborts a local spend for a wallet-managed input before handoff and releases its reservation', async () => {
    await fund()
    const signed = jest.spyOn(wallet, 'signAction')
    const abort = jest.spyOn(wallet, 'abortAction')
    const create = () =>
      manager.createAction(
        {
          description: 'Send a test payment',
          outputs: [{ lockingScript: '51', satoshis: 3, outputDescription: 'Test recipient' }],
          options: { signAndProcess: false, acceptDelayedBroadcast: true }
        },
        'admin.local'
      )
    const { reference } = (await create()).signableTransaction!
    await expect(
      manager.signAction({ reference, spends: { 0: { unlockingScript: '51' } } }, 'admin.local')
    ).rejects.toThrow(/unlockingScriptLength/)
    expect(signed).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalledWith({ reference })
    expect(manager.listUnresolvedSubmissions()).toEqual([])
    const replacement = (await create()).signableTransaction!
    await expect(manager.abortAction({ reference: replacement.reference }, 'admin.local')).resolves.toEqual({
      aborted: true
    })
  })

  it('reviews the full fee before minting and counts returned value when revoking a saved grant', async () => {
    await fund()
    const costs: Readonly<ActionCost>[] = []
    const confirm = async (cost: Readonly<ActionCost>) => {
      costs.push(cost)
      return true
    }
    const review = { confirm, beforeSubmit: jest.fn(async () => true) }
    const host = await grant(review)
    expect(costs[0]).toMatchObject({ requestedOutputs: 1, recoveredInputs: 0, storageFee: 10 })
    expect(costs[0].total).toBe(11 + costs[0].networkFee)
    const tokens = await host.listBasketAccess({ originator })
    expect(tokens).toHaveLength(1)
    await expect(host.revokePermissions([...tokens, ...tokens], review)).rejects.toThrow(/Duplicate/)
    await expect(host.revokePermissions(tokens, review)).resolves.toHaveLength(1)
    expect(costs[1]).toMatchObject({ requestedOutputs: 0, recoveredInputs: 1, storageFee: 10 })
    expect(costs[1].total).toBe(9 + costs[1].networkFee)
    expect(costs[0].reference).not.toBe(costs[1].reference)
    expect(review.beforeSubmit).toHaveBeenCalledTimes(2)
    expect(await host.listBasketAccess({ originator })).toEqual([])
  })

  it('releases a declined preview and refuses a stale review before signing', async () => {
    await fund()
    const sign = jest.spyOn(wallet, 'signAction')
    const abort = jest.spyOn(wallet, 'abortAction')
    const beforeSubmit = jest.fn(async () => false)
    await expect(grant({ confirm: async () => false, beforeSubmit })).rejects.toMatchObject({
      code: 'PERMISSION_ACTION_CANCELLED'
    })
    expect(beforeSubmit).not.toHaveBeenCalled()
    await expect(grant({ confirm: async () => true, beforeSubmit })).rejects.toThrow(/no longer current/)
    expect(sign).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalledTimes(2)
  })

  it('leaves one signed token intact when the storage reply is lost, even with a typed funding error', async () => {
    await fund()
    const sign = wallet.signAction.bind(wallet)
    const signed = jest.spyOn(wallet, 'signAction').mockImplementation(async (...args) => {
      await sign(...args)
      throw Object.assign(new Error('lost response'), { code: 'WERR_INSUFFICIENT_FUNDS' })
    })
    const abort = jest.spyOn(wallet, 'abortAction')
    let original = ''
    await expect(
      grant({
        confirm: async () => true,
        beforeSubmit: async cost => {
          original = cost.reference
          return true
        }
      })
    ).rejects.toThrow('lost response')
    expect(original.length).toBeGreaterThan(0)
    expect(signed).toHaveBeenCalledTimes(1)
    expect(abort).not.toHaveBeenCalled()
    expect(await manager.listBasketAccess({ originator })).toHaveLength(1)
  })

  it.each([true, false])('prevents re-sign and abort after a lost reply (explicit signing %s)', async explicit => {
    await fund()
    const sign = wallet.signAction.bind(wallet)
    const signed = jest.spyOn(wallet, 'signAction').mockImplementation(async (...args) => {
      await sign(...args)
      throw new Error('reply lost')
    })
    const abort = jest.spyOn(wallet, 'abortAction')
    const payment = manager.createAction(
      {
        description: 'Send a test payment',
        outputs: [{ lockingScript: '51', satoshis: 3, outputDescription: 'Test recipient' }],
        options: { acceptDelayedBroadcast: true, ...(explicit ? { signAndProcess: false } : {}) }
      },
      'admin.local'
    )
    const attempt = explicit
      ? manager.signAction({ reference: (await payment).signableTransaction!.reference, spends: {} }, 'admin.local')
      : payment
    await expect(attempt).rejects.toThrow('reply lost')
    const [reference] = manager.listUnresolvedSubmissions()
    expect(reference).toBeDefined()
    await expect(manager.signAction({ reference, spends: {} }, 'admin.local')).rejects.toThrow(/blocked/)
    await expect(manager.abortAction({ reference }, 'admin.local')).resolves.toEqual({ aborted: false })
    expect(signed).toHaveBeenCalledTimes(1)
    expect(abort).not.toHaveBeenCalled()
  })
})
