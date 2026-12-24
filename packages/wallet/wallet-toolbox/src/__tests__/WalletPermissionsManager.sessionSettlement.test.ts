import { _tu, type TestWalletNoSetup } from '../../test/utils/TestUtilsWalletStorage'
import { WalletPermissionsManager, type GrantOptions, type GroupedPermissions } from '../WalletPermissionsManager'

const originator = 'settlement.example'
const temporary = { sessionDurationMs: 60_000 }

describe('permission decisions when the application session ends', () => {
  let ctx: TestWalletNoSetup
  const manager = (seekGroupedPermission = false) =>
    new WalletPermissionsManager(ctx.wallet, 'local.wallet', { seekGroupedPermission })

  beforeAll(async () => {
    ctx = await _tu.createLegacyWalletSQLiteCopy('offline-permission-session-settlement', 'legacy')
    await _tu.installOfflineLegacyChainTracker(ctx)
    _tu.mockPostServicesAsSuccess([ctx])
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })
  afterAll(async () => {
    await ctx.storage.destroy()
  })

  async function prompt(kind: 'individual' | 'grouped', name: string) {
    const grouped = kind === 'grouped'
    const host = manager(grouped)
    const item = { originator, basket: `${kind} ${name}`, usageType: 'listing' as const }
    const granted = { basketAccess: [{ basket: item.basket, description: 'Read records' }] }
    if (grouped) {
      const manifests = host as unknown as { fetchManifestGroupPermissions: () => Promise<GroupedPermissions> }
      jest.spyOn(manifests, 'fetchManifestGroupPermissions').mockResolvedValue(granted)
    }
    const prompted = new Promise<string>(resolve => {
      const event = grouped ? 'onGroupedPermissionRequested' : 'onBasketAccessRequested'
      host.bindCallback(event, ({ requestID }: { requestID: string }) => resolve(requestID))
    })
    const access = grouped
      ? host.waitForAuthentication({}, originator).then(result => result.authenticated)
      : host.ensureBasketAccess(item)
    const requestID = await prompted
    const grant = (options: Omit<GrantOptions, 'requestID'>) =>
      grouped
        ? host.grantGroupedPermissionWithOutcome({ ...options, requestID, granted })
        : host.grantPermissionWithOutcome({ ...options, requestID })
    return { host, item, requestID, access, grant }
  }

  describe.each(['individual', 'grouped'] as const)('%s basket grant', kind => {
    it('prevents a temporary grant when cancellation wins first', async () => {
      const { host, item, requestID, access, grant } = await prompt(kind, 'cancelled')
      const denied = expect(access).rejects.toMatchObject({ code: 'ERR_PERMISSION_DENIED' })
      expect(host.cancelPermissionRequest(requestID)).toBe(true)
      await expect(grant(temporary)).rejects.toThrow(/not found/)
      await denied
      expect(host.listSessionPermissions()).toEqual([])
      expect(await host.hasBasketAccess(item)).toBe(false)
    })

    it('cannot cancel a temporary grant after it becomes visible, even before the host awaits it', async () => {
      const { host, item, requestID, access, grant } = await prompt(kind, 'temporary')
      const create = jest.spyOn(ctx.wallet, 'createAction')
      const decision = grant(temporary)
      // Individual grants install synchronously. Group preparation yields before
      // installing the grant, so observe the first microtask where it is visible.
      for (let step = 0; step < 16 && host.listSessionPermissions().length === 0; step++) await Promise.resolve()
      const visible = host.listSessionPermissions()
      const cancelled = host.cancelPermissionRequest(requestID)
      const [result, allowed] = await Promise.all([decision, access])
      expect(visible).toMatchObject([{ request: { originator, type: 'basket', basket: item.basket } }])
      expect(cancelled).toBe(false)
      expect(result).toMatchObject({ persistence: 'session', grants: visible })
      expect(allowed).toBe(true)
      expect(host.isPermissionRequestActive(requestID)).toBe(false)
      expect(await host.hasBasketAccess(item)).toBe(true)
      expect(await manager().hasBasketAccess(item)).toBe(false)
      expect(create).not.toHaveBeenCalled()
    })

    it('aborts the prepared action when the session ends before submission', async () => {
      const { host, item, requestID, access, grant } = await prompt(kind, 'before submission')
      const denied = expect(access).rejects.toMatchObject({ code: 'ERR_PERMISSION_DENIED' })
      const sign = jest.spyOn(ctx.wallet, 'signAction')
      const review = {
        confirm: async () => true,
        beforeSubmit: async () => {
          host.revokeSessionPermissions(originator, ['basket'])
          return true
        }
      }
      await expect(grant({ review })).rejects.toThrow(/no longer current/)
      await denied
      expect(sign).not.toHaveBeenCalled()
      expect(host.isPermissionRequestActive(requestID)).toBe(false)
      expect(host.listUnresolvedSubmissions()).toEqual([])
      expect(await host.hasBasketAccess(item)).toBe(false)
      expect(await manager().listBasketAccess(item)).toEqual([])
    })

    it.each(['confirmed', 'lost reply'] as const)(
      'ends app access during signing and preserves the host outcome for a %s save',
      async status => {
        const { host, item, requestID, access, grant } = await prompt(kind, status)
        const denied = expect(access).rejects.toMatchObject({ code: 'ERR_PERMISSION_DENIED' })
        const review = { confirm: async () => true, beforeSubmit: async () => true }
        const create = jest.spyOn(ctx.wallet, 'createAction')
        const sign = ctx.wallet.signAction.bind(ctx.wallet)
        const lost = new Error('Lost the reply after storage committed')
        const signed = jest.spyOn(ctx.wallet, 'signAction').mockImplementationOnce(async (...args) => {
          host.revokeSessionPermissions(originator, ['basket'])
          expect(host.isPermissionRequestActive(requestID)).toBe(false)
          const result = await sign(...args)
          if (status === 'lost reply') throw lost
          return result
        })
        const outcome = grant({ review })
        if (status === 'lost reply') {
          await expect(outcome).rejects.toBe(lost)
          expect(host.listUnresolvedSubmissions()).toEqual([signed.mock.calls[0][0].reference])
        } else {
          await expect(outcome).resolves.toMatchObject({
            persistence: 'token',
            grants: [{ request: { originator, type: 'basket', basket: item.basket } }]
          })
          expect(host.listUnresolvedSubmissions()).toEqual([])
        }
        await denied
        await expect(grant({ review })).rejects.toThrow(/not found/)
        expect(create).toHaveBeenCalledTimes(1)
        expect(signed).toHaveBeenCalledTimes(1)
        expect(host.listSessionPermissions()).toEqual([])
        const reopened = manager()
        expect(await reopened.hasBasketAccess(item)).toBe(true)
        expect(await reopened.listBasketAccess(item)).toHaveLength(1)
      }
    )
  })
})
