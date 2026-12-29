import { _tu, type TestWalletNoSetup } from '../../test/utils/TestUtilsWalletStorage'
import { WalletPermissionsManager, type ActionCost, type PermissionActionReview } from '../WalletPermissionsManager'

const originator = 'records.example'
const basket = { originator, basket: 'receipts', usageType: 'listing' as const }
const protocol = {
  originator,
  privileged: false,
  protocolID: [1, 'receipt sharing'] as [1, string],
  counterparty: 'self',
  usageType: 'signing' as const
}

function consent() {
  return {
    confirm: jest.fn(async (_cost: Readonly<ActionCost>) => true),
    beforeSubmit: jest.fn(async (_cost: Readonly<ActionCost>) => true)
  }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => {
    resolve = done
  })
  return { promise, resolve }
}

function expectCost(review: ReturnType<typeof consent>, requestedOutputs: number, recoveredInputs: number) {
  expect(review.confirm).toHaveBeenCalledTimes(1)
  const quote = review.confirm.mock.calls[0][0]
  expect(quote).toMatchObject({ requestedOutputs, recoveredInputs, storageFee: 10 })
  expect(quote.total).toBe(requestedOutputs - recoveredInputs + 10 + quote.networkFee)
  expect(Object.isFrozen(quote)).toBe(true)
  expect(review.beforeSubmit).toHaveBeenCalledTimes(1)
  expect(review.beforeSubmit.mock.calls[0][0]).toBe(quote)
  return quote.reference
}

describe('reviewed permission grants with a funded local signer', () => {
  let ctx: TestWalletNoSetup
  let host: WalletPermissionsManager
  const manager = () => new WalletPermissionsManager(ctx.wallet, 'local.wallet', { seekGroupedPermission: false })
  beforeAll(async () => {
    ctx = await _tu.createLegacyWalletSQLiteCopy('offline-reviewed-permission-grants', 'legacy')
    await _tu.installOfflineLegacyChainTracker(ctx)
    _tu.mockPostServicesAsSuccess([ctx])
    ctx.activeStorage.commissionSatoshis = 10
    ctx.activeStorage.commissionPubKeyHex = ctx.identityKey
  })
  beforeEach(() => {
    host = manager()
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })
  afterAll(async () => {
    await ctx.storage.destroy()
  })

  function prompt(
    event: 'onBasketAccessRequested' | 'onSpendingAuthorizationRequested' | 'onProtocolPermissionRequested',
    ignore?: string
  ) {
    return new Promise<string>(resolve => {
      const id = host.bindCallback(event, ({ requestID }) => {
        if (requestID === ignore) return
        host.unbindCallback(event, id)
        resolve(requestID)
      })
    })
  }

  it('keeps the app waiting through individual approval and one storage submission', async () => {
    const review = consent()
    const prompted = prompt('onBasketAccessRequested')
    let released = false
    const access = host.ensureBasketAccess(basket).then(value => {
      released = true
      return value
    })
    const requestID = await prompted
    review.confirm.mockImplementationOnce(async () => {
      expect(await host.hasBasketAccess(basket)).toBe(false)
      return true
    })
    const sign = ctx.wallet.signAction.bind(ctx.wallet)
    const signed = jest.spyOn(ctx.wallet, 'signAction').mockImplementationOnce(async (...args) => {
      expect(released).toBe(false)
      expect(host.cancelPermissionRequest(requestID)).toBe(false)
      await expect(host.denyPermission(requestID)).rejects.toThrow(/submission is already in progress/)
      await expect(host.denyGroupedPermission(requestID)).rejects.toThrow(/submission is already in progress/)
      await expect(host.denyCounterpartyPermission(requestID)).rejects.toThrow(/submission is already in progress/)
      await expect(host.dismissGroupedPermission(requestID)).rejects.toThrow(/submission is already in progress/)
      expect(host.isPermissionRequestActive(requestID)).toBe(true)
      return await sign(...args)
    })
    await host.grantPermission({ requestID, review })
    await expect(access).resolves.toBe(true)
    expectCost(review, 1, 0)
    expect(signed).toHaveBeenCalledTimes(1)
    expect(host.isPermissionRequestActive(requestID)).toBe(false)
    expect(await manager().hasBasketAccess(basket)).toBe(true)
  })

  it.each(['confirm', 'beforeSubmit'] as const)('stops if the grant expires during %s', async phase => {
    const item = { ...basket, basket: `expired during ${phase}` }
    const prompted = prompt('onBasketAccessRequested')
    const denied = expect(host.ensureBasketAccess(item)).rejects.toThrow(/expired before submission/)
    const requestID = await prompted
    const review = consent()
    const signed = jest.spyOn(ctx.wallet, 'signAction')
    const expiry = Math.floor(Date.now() / 1000) + 30
    review[phase].mockImplementationOnce(async () => {
      jest.spyOn(Date, 'now').mockReturnValue((expiry + 1) * 1000)
      return true
    })
    await expect(host.grantPermission({ requestID, review, expiry })).rejects.toThrow(/expired before submission/)
    await denied
    if (phase === 'confirm') expect(review.beforeSubmit).not.toHaveBeenCalled()
    expect(signed).not.toHaveBeenCalled()
    expect(await host.hasBasketAccess(item)).toBe(false)
  })

  it('caps the recent-grant window at the reviewed expiry', async () => {
    const item = { ...basket, basket: 'brief access' }
    const prompted = prompt('onBasketAccessRequested')
    const access = host.ensureBasketAccess(item)
    const expiry = Math.floor(Date.now() / 1000) + 8
    await host.grantPermission({ requestID: await prompted, review: consent(), expiry })
    await expect(access).resolves.toBe(true)
    jest.spyOn(Date, 'now').mockReturnValue((expiry + 1) * 1000)
    expect(await host.hasBasketAccess(item)).toBe(false)
  })

  it('does not release or charge a competing legacy grant during review', async () => {
    const item = { ...basket, basket: 'shared scope' }
    const first = prompt('onBasketAccessRequested')
    const access = host.ensureBasketAccess(item)
    const requestID = await first
    const second = prompt('onBasketAccessRequested', requestID)
    const denied = expect(host.ensureBasketAccess({ ...item, usageType: 'insertion' })).rejects.toThrow(
      /review already/
    )
    const otherID = await second
    const review = consent()
    const signed = jest.spyOn(ctx.wallet, 'signAction')
    const created = jest.spyOn(ctx.wallet, 'createAction')
    review.confirm.mockImplementationOnce(async () => {
      await expect(host.grantPermission({ requestID: otherID })).rejects.toThrow(/review already/)
      await denied
      expect(host.isPermissionRequestActive(otherID)).toBe(false)
      expect(await host.hasBasketAccess(item)).toBe(false)
      return true
    })
    await host.grantPermission({ requestID, review })
    await expect(access).resolves.toBe(true)
    expect(created).toHaveBeenCalledTimes(1)
    expect(signed).toHaveBeenCalledTimes(1)
  })

  it('blocks a reviewed grant while the same legacy permission is being saved', async () => {
    const item = { ...basket, basket: 'legacy first' }
    const first = prompt('onBasketAccessRequested')
    const access = host.ensureBasketAccess(item)
    const requestID = await first
    const second = prompt('onBasketAccessRequested', requestID)
    const denied = expect(host.ensureBasketAccess({ ...item, usageType: 'insertion' })).rejects.toThrow(/in progress/)
    const otherID = await second
    const review = consent()
    const create = ctx.wallet.createAction.bind(ctx.wallet)
    const created = jest.spyOn(ctx.wallet, 'createAction').mockImplementationOnce(async (...args) => {
      await expect(access).resolves.toBe(true)
      await expect(host.grantPermission({ requestID: otherID, review })).rejects.toThrow(/in progress/)
      await denied
      return await create(...args)
    })
    await host.grantPermission({ requestID })
    expect(review.confirm).not.toHaveBeenCalled()
    expect(created).toHaveBeenCalledTimes(1)
    expect(await manager().hasBasketAccess(item)).toBe(true)
  })

  it('replaces an expired protocol and creates a new basket in a single reviewed action', async () => {
    const prompted = prompt('onProtocolPermissionRequested')
    const access = host.ensureProtocolPermission(protocol)
    await host.grantPermission({
      requestID: await prompted,
      expiry: Math.floor(Date.now() / 1000) + 60,
      review: consent()
    })
    await access
    const previous = await host.listProtocolPermissions({ originator })
    expect(previous).toHaveLength(1)
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000)
    const group = {
      protocolPermissions: [{ protocolID: protocol.protocolID, description: 'Share a receipt' }],
      basketAccess: [{ basket: 'new records', description: 'Save a new record' }]
    }
    host = new WalletPermissionsManager(ctx.wallet, 'local.wallet')
    jest.spyOn(host as any, 'fetchManifestGroupPermissions').mockResolvedValue(group)
    const review = consent()
    host.bindCallback('onGroupedPermissionRequested', async ({ requestID, permissions }) => {
      await host.grantGroupedPermission({ requestID, granted: permissions, review })
    })
    await host.waitForAuthentication({}, originator)
    expectCost(review, 2, 1)
    const next = await manager().listProtocolPermissions({ originator })
    expect(next).toHaveLength(1)
    expect(next[0].txid).not.toBe(previous[0].txid)
    expect(await manager().hasBasketAccess({ ...basket, basket: 'new records' })).toBe(true)
  })

  it('creates and renews a counterparty grant for exactly the selected peer', async () => {
    const counterparty = '02' + 'ab'.repeat(32)
    const peer = { ...protocol, counterparty, protocolID: [2, 'authorize a record'] as [2, string] }
    const protocols = [{ protocolName: peer.protocolID[1] }]
    const approvePeer = async (expiry: number, recoveredInputs: number) => {
      host = new WalletPermissionsManager(ctx.wallet, 'local.wallet')
      jest
        .spyOn(host as any, 'fetchManifestPermissions')
        .mockResolvedValue({ groupPermissions: null, counterpartyPermissions: { protocols } })
      const review = consent()
      host.bindCallback('onCounterpartyPermissionRequested', async ({ requestID, permissions }) => {
        await host.grantCounterpartyPermission({ requestID, granted: permissions, review, expiry })
      })
      await expect(host.ensureProtocolPermission(peer)).resolves.toBe(true)
      expectCost(review, 1, recoveredInputs)
      expect(await manager().hasProtocolPermission(peer)).toBe(true)
      expect(await manager().hasProtocolPermission({ ...peer, counterparty: '03' + 'ab'.repeat(32) })).toBe(false)
    }
    await approvePeer(Math.floor(Date.now() / 1000) + 60, 0)
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000)
    await approvePeer(0, 1)
  })

  async function spendingGrant(amount: number, requested: number, review: PermissionActionReview) {
    const prompted = prompt('onSpendingAuthorizationRequested')
    const payment = host.ensureSpendingAuthorization({ originator, satoshis: requested })
    const result = await host.grantPermissionWithOutcome({ requestID: await prompted, review, amount })
    await expect(payment).resolves.toBe(true)
    expect(result.grants[0].request.spending?.satoshis).toBe(amount)
    expect(await manager().listSpendingAuthorizations({ originator })).toMatchObject([{ authorizedAmount: amount }])
  }

  it('requires an independent spending decision and credits the old spending token on renewal', async () => {
    const create = consent(),
      renew = consent()
    await spendingGrant(75, 5, create)
    await spendingGrant(150, 100, renew)
    expect(expectCost(create, 1, 0)).not.toBe(expectCost(renew, 1, 1))
  })

  it('does not mint a second standing limit for a payment queued before the first grant', async () => {
    const payment = { originator: 'parallel.example', satoshis: 3 }
    const first = prompt('onSpendingAuthorizationRequested')
    const accepted = host.ensureSpendingAuthorization(payment)
    const requestID = await first
    const second = prompt('onSpendingAuthorizationRequested', requestID)
    const expired = expect(host.ensureSpendingAuthorization(payment)).rejects.toThrow(/limit changed/)
    const staleID = await second
    const signed = jest.spyOn(ctx.wallet, 'signAction')
    await host.grantPermission({ requestID, amount: 10, review: consent() })
    await expect(accepted).resolves.toBe(true)
    const review = consent()
    await expect(host.grantPermission({ requestID: staleID, amount: 20, review })).rejects.toThrow(/limit changed/)
    await expired
    expect(review.confirm).not.toHaveBeenCalled()
    expect(signed).toHaveBeenCalledTimes(1)
  })

  it('refreshes an overlapping approval when the saved limit changes during the history read', async () => {
    const payment = { originator: 'overlap.example', satoshis: 3 }
    const first = prompt('onSpendingAuthorizationRequested')
    const accepted = host.ensureSpendingAuthorization(payment)
    const requestID = await first
    const second = prompt('onSpendingAuthorizationRequested', requestID)
    const rejected = expect(host.ensureSpendingAuthorization(payment)).rejects.toThrow(/limit changed.*Refresh/)
    const staleID = await second
    const reading = deferred()
    const resume = deferred()
    const list = ctx.wallet.listActions.bind(ctx.wallet)
    jest.spyOn(ctx.wallet, 'listActions').mockImplementationOnce(async (...args) => {
      const history = await list(...args)
      reading.resolve()
      await resume.promise
      return history
    })
    const signed = jest.spyOn(ctx.wallet, 'signAction')
    const stale = consent()
    const refresh = expect(host.grantPermission({ requestID: staleID, amount: 20, review: stale })).rejects.toThrow(
      /limit changed.*Refresh/
    )
    await reading.promise
    try {
      await host.grantPermission({ requestID, amount: 10, review: consent() })
      await expect(accepted).resolves.toBe(true)
    } finally {
      resume.resolve()
    }
    await refresh
    await rejected
    expect(stale.confirm).not.toHaveBeenCalled()
    expect(signed).toHaveBeenCalledTimes(1)
    expect(await manager().listSpendingAuthorizations({ originator: payment.originator })).toMatchObject([
      { authorizedAmount: 10 }
    ])
  })

  it.each(['individual', 'grouped'])('rejects a stale ordinary %s limit before releasing the app', async kind => {
    const site = `mixed-${kind}.example`
    host = new WalletPermissionsManager(ctx.wallet, 'local.wallet')
    const manifest = jest.spyOn(host as any, 'fetchManifestGroupPermissions').mockResolvedValue(null)
    const first = prompt('onSpendingAuthorizationRequested')
    const accepted = host.ensureSpendingAuthorization({ originator: site, satoshis: 3 })
    const requestID = await first
    const granted = { spendingAuthorization: { amount: 20, description: 'Monthly limit' } }
    const second =
      kind === 'individual'
        ? prompt('onSpendingAuthorizationRequested', requestID)
        : new Promise<string>(resolve => {
            host.bindCallback('onGroupedPermissionRequested', pending => resolve(pending.requestID))
          })
    if (kind === 'grouped') manifest.mockResolvedValue(granted)
    const waiting =
      kind === 'individual'
        ? host.ensureSpendingAuthorization({ originator: site, satoshis: 4 })
        : host.waitForAuthentication({}, site)
    const denied = expect(waiting).rejects.toThrow(/limit changed.*Refresh/)
    const staleID = await second
    const signed = jest.spyOn(ctx.wallet, 'signAction')
    await host.grantPermission({ requestID, amount: 10, review: consent() })
    await expect(accepted).resolves.toBe(true)

    const stale =
      kind === 'individual'
        ? host.grantPermission({ requestID: staleID, amount: 20 })
        : host.grantGroupedPermission({ requestID: staleID, granted })
    await expect(stale).rejects.toThrow(/limit changed.*Refresh/)
    await denied
    expect(signed).toHaveBeenCalledTimes(1)
    expect(await manager().listSpendingAuthorizations({ originator: site })).toMatchObject([{ authorizedAmount: 10 }])
  })

  it('reserves one site across managers sharing the signer through confirmation and submission', async () => {
    const site = 'shared-limits.example'
    const other = manager()
    const first = prompt('onSpendingAuthorizationRequested')
    const accepted = host.ensureSpendingAuthorization({ originator: site, satoshis: 3 })
    const requestID = await first
    async function competitor() {
      const requested = new Promise<string>(resolve => {
        const id = other.bindCallback('onSpendingAuthorizationRequested', pending => {
          other.unbindCallback('onSpendingAuthorizationRequested', id)
          resolve(pending.requestID)
        })
      })
      const denied = expect(
        other.ensureSpendingAuthorization({ originator: `${site}:8443`, satoshis: 4 })
      ).rejects.toThrow(/in progress.*Refresh/)
      return { requestID: await requested, denied }
    }
    const reviewed = await competitor()
    const ordinary = await competitor()
    const review = consent()
    const competingReview = consent()
    review.confirm.mockImplementationOnce(async () => {
      await expect(
        other.grantPermissionWithOutcome({ requestID: reviewed.requestID, amount: 20, review: competingReview })
      ).rejects.toThrow(/in progress.*Refresh/)
      await reviewed.denied
      return true
    })
    const sign = ctx.wallet.signAction.bind(ctx.wallet)
    const signed = jest.spyOn(ctx.wallet, 'signAction').mockImplementationOnce(async (...args) => {
      await expect(other.grantPermission({ requestID: ordinary.requestID, amount: 30 })).rejects.toThrow(
        /in progress.*Refresh/
      )
      await ordinary.denied
      return await sign(...args)
    })
    await host.grantPermission({ requestID, amount: 10, review })
    await expect(accepted).resolves.toBe(true)
    expect(competingReview.confirm).not.toHaveBeenCalled()
    expect(signed).toHaveBeenCalledTimes(1)
    expect(await manager().listSpendingAuthorizations({ originator: site })).toMatchObject([{ authorizedAmount: 10 }])
  })

  async function unreviewedBasket(kind: 'individual' | 'grouped', name: string) {
    const item = { ...basket, basket: name }
    if (kind === 'individual') {
      const prompted = prompt('onBasketAccessRequested')
      const access = host.ensureBasketAccess(item)
      const requestID = await prompted
      return { item, requestID, access, grant: () => host.grantPermissionWithOutcome({ requestID }) }
    }

    host = new WalletPermissionsManager(ctx.wallet, 'local.wallet')
    const granted = { basketAccess: [{ basket: name, description: 'Read these receipts' }] }
    jest.spyOn(host as any, 'fetchManifestGroupPermissions').mockResolvedValue(granted)
    const prompted = new Promise<string>(resolve => {
      host.bindCallback('onGroupedPermissionRequested', ({ requestID }) => resolve(requestID))
    })
    const access = host.waitForAuthentication({}, originator)
    const requestID = await prompted
    return { item, requestID, access, grant: () => host.grantGroupedPermissionWithOutcome({ requestID, granted }) }
  }

  describe.each(['individual', 'grouped'] as const)('unreviewed %s grant', kind => {
    it('leaves no write or cached grant when cancellation succeeds before persistence', async () => {
      const { item, requestID, access, grant } = await unreviewedBasket(kind, `${kind} cancelled`)
      const denied = expect(access).rejects.toMatchObject({ code: 'ERR_PERMISSION_DENIED' })
      const create = jest.spyOn(ctx.wallet, 'createAction')
      // Group preparation awaits token lookups. An individual grant can start saving synchronously.
      const preparing = kind === 'grouped' ? grant() : undefined
      expect(host.cancelPermissionRequest(requestID)).toBe(true)
      await expect(preparing ?? grant()).rejects.toThrow(/session ended|not found/)
      await denied
      expect(create).not.toHaveBeenCalled()
      expect(await host.hasBasketAccess(item)).toBe(false)
      expect(host.listSessionPermissions()).toEqual([])
    })

    it('refuses cancellation during a save and reports its successful result', async () => {
      const { item, requestID, access, grant } = await unreviewedBasket(kind, `${kind} saving`)
      const create = ctx.wallet.createAction.bind(ctx.wallet)
      const saving = jest.spyOn(ctx.wallet, 'createAction').mockImplementationOnce(async (...args) => {
        expect(host.cancelPermissionRequest(requestID)).toBe(false)
        expect(host.isPermissionRequestActive(requestID)).toBe(true)
        return await create(...args)
      })
      await expect(grant()).resolves.toMatchObject({ persistence: 'token' })
      await access
      expect(saving).toHaveBeenCalledTimes(1)
      expect(host.isPermissionRequestActive(requestID)).toBe(false)
      expect(await host.hasBasketAccess(item)).toBe(true)
      expect(await manager().hasBasketAccess(item)).toBe(true)
    })

    it('preserves the save error for both callers when cancellation is too late', async () => {
      const { item, requestID, access, grant } = await unreviewedBasket(kind, `${kind} failed`)
      const failed = expect(access).rejects.toThrow('permission store unavailable')
      jest.spyOn(ctx.wallet, 'createAction').mockImplementationOnce(async () => {
        expect(host.cancelPermissionRequest(requestID)).toBe(false)
        throw new Error('permission store unavailable')
      })
      await expect(grant()).rejects.toThrow('permission store unavailable')
      await failed
      expect(host.isPermissionRequestActive(requestID)).toBe(false)
      expect(await host.hasBasketAccess(item)).toBe(false)
    })
  })

  it('does not release the app or replay after storage commits but the response is lost', async () => {
    const prompted = prompt('onBasketAccessRequested')
    const access = host.ensureBasketAccess({ ...basket, basket: 'lost reply' })
    const failed = expect(access).rejects.toThrow('lost reply')
    const requestID = await prompted
    const sign = ctx.wallet.signAction.bind(ctx.wallet)
    const signed = jest.spyOn(ctx.wallet, 'signAction').mockImplementationOnce(async (...args) => {
      await sign(...args)
      throw new Error('lost reply')
    })
    const review = consent()
    await expect(host.grantPermission({ requestID, review })).rejects.toThrow('lost reply')
    await failed
    const reference = expectCost(review, 1, 0)
    expect(host.listUnresolvedSubmissions()).toEqual([reference])
    await expect(host.grantPermission({ requestID, review })).rejects.toThrow('not found')
    expect(signed).toHaveBeenCalledTimes(1)
    expect(await manager().hasBasketAccess({ ...basket, basket: 'lost reply' })).toBe(true)
  })

  it('cancels only the actual prompt, including a stale confirmation, without granting a replacement', async () => {
    const item = { ...basket, basket: 'cancelled' }
    const review = consent()
    const prompted = prompt('onBasketAccessRequested')
    const denied = expect(host.ensureBasketAccess(item)).rejects.toMatchObject({ code: 'ERR_PERMISSION_DENIED' })
    const requestID = await prompted
    const signed = jest.spyOn(ctx.wallet, 'signAction')
    const abort = jest.spyOn(ctx.wallet, 'abortAction')
    review.confirm.mockImplementationOnce(async () => {
      expect(host.isPermissionRequestActive(requestID)).toBe(true)
      expect(manager().cancelPermissionRequest(requestID)).toBe(false)
      expect(host.cancelPermissionRequest(requestID)).toBe(true)
      return true
    })
    await expect(host.grantPermission({ requestID, review })).rejects.toMatchObject({
      code: 'PERMISSION_ACTION_CANCELLED'
    })
    await denied
    expect(review.beforeSubmit).not.toHaveBeenCalled()
    expect(signed).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalledTimes(1)
    const again = prompt('onBasketAccessRequested')
    const replacement = host.ensureBasketAccess(item)
    const next = await again
    expect(host.cancelPermissionRequest(requestID)).toBe(false)
    expect(host.isPermissionRequestActive(next)).toBe(true)
    await host.grantPermission({ requestID: next, ephemeral: true })
    await expect(replacement).resolves.toBe(true)
    expect(await host.hasBasketAccess(item)).toBe(false)
  })

  it('rejects session fallback and a declined standing limit without granting or signing', async () => {
    const create = jest.spyOn(ctx.wallet, 'createAction')
    const review = consent()
    for (const options of [{ sessionDurationMs: 60000 }, { unfundedSessionDurationMs: 60000 }, { ephemeral: true }]) {
      const prompted = prompt('onBasketAccessRequested')
      const waiting = expect(host.ensureBasketAccess({ ...basket, basket: 'visit only' })).rejects.toThrow(/reviewed/)
      await expect(host.grantPermission({ requestID: await prompted, review, ...options })).rejects.toThrow(/reviewed/)
      await waiting
    }
    for (const amount of [undefined, 0, 1, Number.NaN]) {
      const prompted = prompt('onSpendingAuthorizationRequested')
      const payment = expect(
        host.ensureSpendingAuthorization({ originator: 'budget.example', satoshis: 5 })
      ).rejects.toThrow(/limit/)
      await expect(host.grantPermission({ requestID: await prompted, review, amount })).rejects.toThrow(/limit/)
      await payment
    }
    expect(create).not.toHaveBeenCalled()
    expect(review.confirm).not.toHaveBeenCalled()
    expect(host.listSessionPermissions()).toEqual([])
    review.confirm.mockResolvedValueOnce(false)
    const prompted = prompt('onSpendingAuthorizationRequested')
    const payment = expect(
      host.ensureSpendingAuthorization({ originator: 'budget.example', satoshis: 5 })
    ).rejects.toMatchObject({ code: 'PERMISSION_ACTION_CANCELLED' })
    await expect(host.grantPermission({ requestID: await prompted, review, amount: 10 })).rejects.toMatchObject({
      code: 'PERMISSION_ACTION_CANCELLED'
    })
    await payment
    expect(create).toHaveBeenCalledTimes(1)
    expect(review.beforeSubmit).not.toHaveBeenCalled()
    expect(await host.hasSpendingAuthorization({ originator: 'budget.example', satoshis: 5 })).toBe(false)
  })

  it('keeps reviewed spending separate from app permissions and rejects duplicate scopes', async () => {
    const review = consent()
    const create = jest.spyOn(ctx.wallet, 'createAction')
    const entry = { basket: 'group records', description: 'View records' }
    const group = { basketAccess: [entry], spendingAuthorization: { amount: 12, description: 'Monthly limit' } }
    for (const granted of [group, { basketAccess: [entry, entry] }]) {
      const target = new WalletPermissionsManager(ctx.wallet, 'local.wallet')
      jest.spyOn(target as any, 'fetchManifestGroupPermissions').mockResolvedValue(group)
      target.bindCallback('onGroupedPermissionRequested', async ({ requestID }) => {
        await target.grantGroupedPermission({ requestID, granted, review })
      })
      await expect(target.waitForAuthentication({}, 'groups.example')).rejects.toThrow(
        /spending separately|Duplicate permission/
      )
    }
    expect(create).not.toHaveBeenCalled()
    expect(review.confirm).not.toHaveBeenCalled()
  })

  it('closes one site during pre-submit without affecting another site or leaving an active grant', async () => {
    const review = consent()
    const item = { ...basket, basket: 'focus' }
    const first = prompt('onBasketAccessRequested')
    const denied = expect(host.ensureBasketAccess(item)).rejects.toMatchObject({ code: 'ERR_PERMISSION_DENIED' })
    const requestID = await first
    const second = prompt('onBasketAccessRequested', requestID)
    const different = host.ensureBasketAccess({ ...item, originator: 'another.example' })
    const otherID = await second
    expect(otherID).not.toBe(requestID)
    expect(host.isPermissionRequestActive(otherID)).toBe(true)
    const signed = jest.spyOn(ctx.wallet, 'signAction')
    review.beforeSubmit.mockImplementationOnce(async () => {
      host.revokeSessionPermissions(originator, ['basket'])
      expect(host.isPermissionRequestActive(otherID)).toBe(true)
      return true
    })
    await expect(host.grantPermissionWithOutcome({ requestID, review })).rejects.toThrow(/no longer current/)
    await denied
    expect(signed).not.toHaveBeenCalled()
    expect(await host.hasBasketAccess(item)).toBe(false)
    await host.grantPermission({ requestID: otherID, sessionDurationMs: 60000 })
    await expect(different).resolves.toBe(true)
    expect(host.listSessionPermissions()).toHaveLength(1)
  })

  it('will not downgrade a reviewed limit under an always-prompt policy', async () => {
    host = new WalletPermissionsManager(ctx.wallet, 'local.wallet', { spendingAuthorizationMode: 'alwaysPrompt' })
    const review = consent()
    const prompted = prompt('onSpendingAuthorizationRequested')
    const payment = expect(host.ensureSpendingAuthorization({ originator, satoshis: 3 })).rejects.toThrow(/disabled/)
    await expect(host.grantPermission({ requestID: await prompted, review, amount: 75 })).rejects.toThrow(/disabled/)
    await payment
    expect(review.confirm).not.toHaveBeenCalled()
  })
})
