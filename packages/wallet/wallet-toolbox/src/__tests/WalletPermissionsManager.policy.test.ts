import { MockedBSV_SDK, mockUnderlyingWallet } from './WalletPermissionsManager.fixtures'
import {
  type PermissionRequest,
  type PermissionsManagerConfig,
  WalletPermissionsManager
} from '../WalletPermissionsManager'

jest.mock('@bsv/sdk', () => MockedBSV_SDK)
const originator = 'shop.example'
const calls = {
  protocol: (host: WalletPermissionsManager) =>
    host.ensureProtocolPermission({
      originator,
      privileged: false,
      protocolID: [1, 'checkout'],
      counterparty: 'self',
      usageType: 'signing',
      seekPermission: false
    }),
  basket: (host: WalletPermissionsManager) =>
    host.ensureBasketAccess({
      originator,
      basket: 'invoices',
      usageType: 'listing',
      seekPermission: false
    }),
  certificate: (host: WalletPermissionsManager) =>
    host.ensureCertificateAccess({
      originator,
      privileged: false,
      fields: ['name'],
      verifier: 'self',
      certType: 'profile',
      usageType: 'disclosure',
      seekPermission: false
    }),
  label: (host: WalletPermissionsManager) =>
    host.ensureLabelAccess({ originator, label: 'work', usageType: 'list', seekPermission: false }),
  spending: (host: WalletPermissionsManager) =>
    host.ensureSpendingAuthorization({ originator, satoshis: 2, seekPermission: false })
}

function setup(config: PermissionsManagerConfig) {
  const underlying = mockUnderlyingWallet()
  const manager = new WalletPermissionsManager(underlying, 'admin.example', config)
  const lookup = jest.fn().mockResolvedValue({ expiry: 0, authorizedAmount: 100 })
  Object.assign(manager, {
    findProtocolToken: lookup,
    findBasketToken: lookup,
    findCertificateToken: lookup,
    findSpendingToken: lookup,
    querySpentSince: async () => 0
  })
  return { underlying, manager, lookup }
}

describe('wallet host consent policy', () => {
  it.each(Object.entries(calls))('evaluates %s before the cache and saved grants', async (_, request) => {
    let decision: 'allow' | 'deny' | 'continue' = 'allow'
    const policy = jest.fn((r: PermissionRequest & { seekPermission: boolean }) => {
      expect(r.originator).toBe(originator)
      expect(r.seekPermission).toBe(false)
      return decision
    })
    const { manager, underlying, lookup } = setup({ permissionPolicy: policy })
    await expect(request(manager)).resolves.toBe(true)
    expect(lookup).not.toHaveBeenCalled()
    expect(underlying.createAction).not.toHaveBeenCalled()
    decision = 'continue'
    await expect(request(manager)).resolves.toBe(true)
    expect(lookup).toHaveBeenCalledTimes(1)
    decision = 'deny'
    await expect(request(manager)).rejects.toMatchObject({ code: 'ERR_PERMISSION_DENIED' })
    expect(policy).toHaveBeenCalledTimes(3)
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('does not allow policy to grant admin-only resources', async () => {
    const permissionPolicy = jest.fn(() => 'allow' as const)
    const { manager } = setup({ permissionPolicy })
    await expect(
      manager.ensureBasketAccess({ originator, basket: 'admin tokens', usageType: 'listing' })
    ).rejects.toThrow(/admin-only/)
    await expect(manager.ensureLabelAccess({ originator, label: 'admin label', usageType: 'list' })).rejects.toThrow(
      /admin-only/
    )
    expect(permissionPolicy).not.toHaveBeenCalled()
  })

  it('ignores existing allowances and grants every payment exactly once without minting', async () => {
    const { manager, underlying, lookup } = setup({
      spendingAuthorizationMode: 'alwaysPrompt',
      permissionPolicy: () => 'allow'
    })
    const outcomes: string[] = []
    manager.bindCallback('onSpendingAuthorizationRequested', async ({ requestID }) => {
      const result = await manager.grantPermissionWithOutcome({ requestID, amount: 100 })
      outcomes.push(result.persistence)
    })
    const spend = () => manager.ensureSpendingAuthorization({ originator, satoshis: 2 })
    await Promise.all([spend(), spend()])
    expect(outcomes).toEqual(['once', 'once'])
    await expect(calls.spending(manager)).rejects.toThrow(/seekPermission=false/)
    expect(lookup).not.toHaveBeenCalled()
    expect(underlying.createAction).not.toHaveBeenCalled()
    expect(manager.listSessionPermissions()).toEqual([])
  })

  it('omits standing authorizations from access prompts in per-payment mode', async () => {
    const { manager, lookup } = setup({ spendingAuthorizationMode: 'alwaysPrompt' })
    jest
      .spyOn(manager as any, 'fetchManifestGroupPermissions')
      .mockResolvedValue({ spendingAuthorization: { amount: 10, description: 'Spend' } })
    const prompt = jest.fn()
    manager.bindCallback('onGroupedPermissionRequested', prompt)
    await expect(manager.waitForAuthentication({}, originator)).resolves.toEqual({ authenticated: true })
    expect(prompt).not.toHaveBeenCalled()
    expect(lookup).not.toHaveBeenCalled()
  })
})
