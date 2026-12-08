import { jest } from '@jest/globals'
import { mockUnderlyingWallet, MockedBSV_SDK } from './WalletPermissionsManager.fixtures'
import { WalletPermissionsManager, type PermissionRequest } from '../WalletPermissionsManager'
jest.mock('@bsv/sdk', () => MockedBSV_SDK)

const protocol = {
  originator: 'poker.example',
  privileged: false,
  protocolID: [2, 'poker transcript'] as [2, string],
  counterparty: 'anyone',
  usageType: 'signing' as const
}
function setup() {
  const underlying = mockUnderlyingWallet()
  const manager = new WalletPermissionsManager(underlying, 'admin.example', {
    differentiateActionLabelOperations: true,
    preferAppPermissionGroups: true
  })
  jest.spyOn(manager as any, 'findProtocolToken').mockResolvedValue(undefined)
  jest.spyOn(manager as any, 'fetchManifestGroupPermissions').mockResolvedValue(null)
  return { manager, underlying }
}

describe('bounded wallet session permissions', () => {
  it('allows a whole feature without token creation, isolates origins and counterparties, and revokes immediately', async () => {
    const { manager, underlying } = setup()
    manager.bindCallback('onProtocolPermissionRequested', async request => {
      await manager.grantPermission({ requestID: request.requestID, sessionDurationMs: 60_000 })
    })
    await expect(manager.ensureProtocolPermission(protocol)).resolves.toBe(true)
    await expect(manager.ensureProtocolPermission({ ...protocol, seekPermission: false })).resolves.toBe(true)
    await expect(
      manager.ensureProtocolPermission({ ...protocol, originator: 'other.example', seekPermission: false })
    ).rejects.toThrow()
    await expect(
      manager.ensureProtocolPermission({ ...protocol, counterparty: 'self', seekPermission: false })
    ).rejects.toThrow()
    expect(underlying.createAction).not.toHaveBeenCalled()
    expect(manager.listSessionPermissions()).toHaveLength(1)
    manager.revokeSessionPermissions('poker.example')
    await expect(manager.ensureProtocolPermission({ ...protocol, seekPermission: false })).rejects.toThrow()
  })

  it('expires and rejects invalid lifetimes without allowing the pending call', async () => {
    const { manager } = setup()
    manager.bindCallback('onProtocolPermissionRequested', async request => {
      await expect(
        manager.grantPermission({ requestID: request.requestID, sessionDurationMs: 1_800_001 })
      ).rejects.toThrow(/duration/)
      await manager.grantPermission({ requestID: request.requestID, sessionDurationMs: 10 })
    })
    await manager.ensureProtocolPermission(protocol)
    await new Promise(resolve => setTimeout(resolve, 15))
    await expect(manager.ensureProtocolPermission({ ...protocol, seekPermission: false })).rejects.toThrow()
  })

  it('separates applying a label from reading history and retains legacy broad grants', async () => {
    const { manager } = setup()
    const seen: PermissionRequest[] = []
    manager.bindCallback('onProtocolPermissionRequested', async request => {
      seen.push(request)
      await manager.grantPermission({ requestID: request.requestID, sessionDurationMs: 60_000 })
    })
    await manager.ensureLabelAccess({ originator: protocol.originator, label: 'Poker', usageType: 'apply' })
    await expect(
      manager.ensureLabelAccess({
        originator: protocol.originator,
        label: 'Poker',
        usageType: 'list',
        seekPermission: false
      })
    ).rejects.toThrow()
    expect(seen[0].actionLabel).toEqual({ label: 'Poker', operation: 'apply' })
    await manager.ensureLabelAccess({ originator: protocol.originator, label: 'Poker', usageType: 'list' })
    expect(seen).toHaveLength(2)
    expect(seen[1].usageType).toBe('labelList')
    await expect(
      manager.ensureProtocolPermission({ ...protocol, protocolID: [1, 'admin label apply Poker'] })
    ).rejects.toThrow(/admin-only/)
    const legacy = setup().manager
    jest.spyOn(legacy as any, 'findProtocolToken').mockResolvedValue({ expiry: 0 })
    for (const usageType of ['apply', 'list'] as const) {
      await expect(
        legacy.ensureLabelAccess({
          originator: protocol.originator,
          label: 'Poker',
          usageType,
          seekPermission: false
        })
      ).resolves.toBe(true)
    }
  })

  it('groups ECPM and signatures across declared self/anyone scopes without minting', async () => {
    const { manager, underlying } = setup()
    const permissions = {
      protocolPermissions: [
        { protocolID: [2, 'p ecpm poker deck'] as [2, string], counterparty: 'self', description: 'Protect cards' },
        { protocolID: protocol.protocolID, counterparty: 'anyone', description: 'Sign gameplay' }
      ]
    }
    jest.spyOn(manager as any, 'fetchManifestGroupPermissions').mockResolvedValue(permissions)
    manager.bindCallback('onGroupedPermissionRequested', async request => {
      expect(request.permissions.protocolPermissions).toHaveLength(2)
      await manager.grantGroupedPermission({
        requestID: request.requestID,
        granted: request.permissions,
        sessionDurationMs: 60_000
      })
    })
    await manager.ensureProtocolPermission(protocol)
    await expect(
      manager.ensureProtocolPermission({
        ...protocol,
        protocolID: [2, 'p ecpm poker deck'],
        counterparty: 'self',
        seekPermission: false
      })
    ).resolves.toBe(true)
    expect(underlying.createAction).not.toHaveBeenCalled()
  })
  it('does not re-prompt for a capability unchecked in an explicit app group', async () => {
    const { manager } = setup()
    jest.spyOn(manager as any, 'fetchManifestGroupPermissions').mockResolvedValue({
      protocolPermissions: [
        { protocolID: protocol.protocolID, counterparty: 'anyone', description: 'Signing' },
        { protocolID: [2, 'p ecpm poker deck'], counterparty: 'self', description: 'Cards' }
      ]
    })
    const individual = jest.fn()
    manager.bindCallback('onProtocolPermissionRequested', individual)
    manager.bindCallback('onGroupedPermissionRequested', async request => {
      await manager.grantGroupedPermission({
        requestID: request.requestID,
        granted: {
          protocolPermissions: request.permissions.protocolPermissions!.filter(p => p.counterparty === 'self')
        },
        sessionDurationMs: 60_000
      })
    })
    await expect(manager.ensureProtocolPermission(protocol)).rejects.toMatchObject({ code: 'ERR_PERMISSION_DENIED' })
    expect(individual).not.toHaveBeenCalled()
  })

  it('preserves other apps when one originator is revoked, including cached PACT state', async () => {
    const { manager } = setup()
    const tokenLookup = jest.spyOn(manager as any, 'findProtocolToken')
    manager.bindCallback('onProtocolPermissionRequested', async request => {
      await manager.grantPermission({ requestID: request.requestID, sessionDurationMs: 60_000 })
    })
    await manager.ensureProtocolPermission(protocol)
    const other = { ...protocol, originator: 'other.example' }
    await manager.ensureProtocolPermission(other)
    const lookupsBeforeRevocation = tokenLookup.mock.calls.length
    manager.revokeSessionPermissions('poker.example')
    await expect(manager.ensureProtocolPermission({ ...other, seekPermission: false })).resolves.toBe(true)
    expect(tokenLookup).toHaveBeenCalledTimes(lookupsBeforeRevocation)
    await expect(manager.ensureProtocolPermission({ ...protocol, seekPermission: false })).rejects.toThrow()
    expect(manager.listSessionPermissions().map(grant => grant.request.originator)).toEqual(['other.example'])
  })

  it('revokes memory-only grants without tokens and respects selective revocation', async () => {
    const { manager } = setup()
    jest.spyOn(manager as any, 'findBasketToken').mockResolvedValue(undefined)
    jest.spyOn(manager, 'listProtocolPermissions').mockResolvedValue([])
    jest.spyOn(manager, 'listBasketAccess').mockResolvedValue([])
    jest.spyOn(manager, 'listCertificateAccess').mockResolvedValue([])
    jest.spyOn(manager, 'listSpendingAuthorizations').mockResolvedValue([])
    const grantSession = async (request: { requestID: string }) => {
      await manager.grantPermission({ requestID: request.requestID, sessionDurationMs: 60_000 })
    }
    manager.bindCallback('onProtocolPermissionRequested', grantSession)
    manager.bindCallback('onBasketAccessRequested', grantSession)
    const basket = {
      originator: protocol.originator,
      basket: 'poker-cards',
      usageType: 'insertion' as const
    }
    await manager.ensureProtocolPermission(protocol)
    await manager.ensureBasketAccess(basket)
    await manager.revokeAllForOriginator(protocol.originator, {
      protocol: false,
      basket: true,
      certificate: false,
      spending: false
    })
    await expect(manager.ensureProtocolPermission({ ...protocol, seekPermission: false })).resolves.toBe(true)
    await expect(manager.ensureBasketAccess({ ...basket, seekPermission: false })).rejects.toThrow()
    await manager.revokeAllForOriginator(protocol.originator)
    await expect(manager.ensureProtocolPermission({ ...protocol, seekPermission: false })).rejects.toThrow()
    expect(manager.listSessionPermissions()).toHaveLength(0)
  })

  it('matches declared level-1 and explicit level-2 counterparties', async () => {
    const { manager } = setup()
    jest.spyOn(manager as any, 'fetchManifestGroupPermissions').mockResolvedValue({
      protocolPermissions: [
        { protocolID: [1, 'poker profile'], description: 'Profile' },
        { protocolID: protocol.protocolID, counterparty: 'anyone', description: 'Signing' }
      ]
    })
    await expect(
      manager.hasDeclaredProtocolPermission({
        originator: protocol.originator,
        protocolID: [1, 'poker profile'],
        counterparty: 'self'
      })
    ).resolves.toBe(true)
    await expect(
      manager.hasDeclaredProtocolPermission({
        originator: protocol.originator,
        protocolID: protocol.protocolID,
        counterparty: 'anyone'
      })
    ).resolves.toBe(true)
    await expect(
      manager.hasDeclaredProtocolPermission({
        originator: protocol.originator,
        protocolID: protocol.protocolID,
        counterparty: 'self'
      })
    ).resolves.toBe(false)
  })

  it('matches grouped certificate grants when requested fields have another order', async () => {
    const { manager } = setup()
    jest.spyOn(manager as any, 'findCertificateToken').mockResolvedValue(undefined)
    jest.spyOn(manager as any, 'fetchManifestGroupPermissions').mockResolvedValue({
      certificateAccess: [
        { type: 'poker-license', verifierPublicKey: 'verifier', fields: ['name', 'role'], description: 'Cards' }
      ]
    })
    manager.bindCallback('onGroupedPermissionRequested', async request => {
      await manager.grantGroupedPermission({
        requestID: request.requestID,
        granted: request.permissions,
        sessionDurationMs: 60_000
      })
    })
    const certificate = {
      originator: protocol.originator,
      privileged: false,
      verifier: 'verifier',
      certType: 'poker-license',
      fields: ['role', 'name'],
      usageType: 'disclosure' as const
    }
    await expect(manager.ensureCertificateAccess(certificate)).resolves.toBe(true)
    await expect(manager.ensureCertificateAccess({ ...certificate, seekPermission: false })).resolves.toBe(true)
  })

  it('rejects mixed session and token lifetimes for grouped grants', async () => {
    const { manager } = setup()
    jest.spyOn(manager as any, 'fetchManifestGroupPermissions').mockResolvedValue({
      protocolPermissions: [{ protocolID: protocol.protocolID, counterparty: 'anyone', description: 'Signing' }]
    })
    manager.bindCallback('onGroupedPermissionRequested', async request => {
      await expect(
        manager.grantGroupedPermission({
          requestID: request.requestID,
          granted: request.permissions,
          sessionDurationMs: 60_000,
          expiry: 123
        })
      ).rejects.toThrow(/one permission lifetime/)
    })
    await expect(manager.ensureProtocolPermission(protocol)).rejects.toThrow(/one permission lifetime/)
    expect(manager.listSessionPermissions()).toHaveLength(0)
  })

  it('rejects session grants when privileged operations share ordinary permissions', async () => {
    const manager = new WalletPermissionsManager(mockUnderlyingWallet(), 'admin.example', {
      differentiatePrivilegedOperations: false,
      seekGroupedPermission: false
    })
    jest.spyOn(manager as any, 'findProtocolToken').mockResolvedValue(undefined)
    manager.bindCallback('onProtocolPermissionRequested', async request => {
      await expect(
        manager.grantPermission({ requestID: request.requestID, sessionDurationMs: 60_000 })
      ).rejects.toThrow(/privileged-operation differentiation/)
      await manager.denyPermission(request.requestID)
    })
    await expect(manager.ensureProtocolPermission(protocol)).rejects.toMatchObject({
      code: 'ERR_PERMISSION_DENIED'
    })
    expect(manager.listSessionPermissions()).toHaveLength(0)
  })
})
