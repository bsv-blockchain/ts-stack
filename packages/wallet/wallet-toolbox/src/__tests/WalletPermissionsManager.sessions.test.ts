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
  it.each(['listing', 'removal'] as const)(
    'keeps %s distinct from insertion across a partial group choice',
    async usageType => {
      const { manager } = setup()
      jest.spyOn(manager as any, 'findBasketToken').mockResolvedValue(undefined)
      const basket = { originator: protocol.originator, basket: 'cards' }
      manager.bindCallback('onBasketAccessRequested', async ({ requestID }) => {
        await manager.grantPermission({ requestID, sessionDurationMs: 60_000 })
      })
      await manager.ensureBasketAccess({ ...basket, usageType: 'insertion' })
      const basketAccess = [
        { basket: 'cards', description: 'Cards' },
        { basket: 'scores', description: 'Scores' }
      ]
      jest.spyOn(manager as any, 'fetchManifestGroupPermissions').mockResolvedValue({ basketAccess })
      let offered: unknown
      manager.bindCallback('onGroupedPermissionRequested', async request => {
        offered = request.permissions.basketAccess
        await manager.grantGroupedPermission({
          requestID: request.requestID,
          granted: { basketAccess: [basketAccess[1]] },
          sessionDurationMs: 60_000
        })
      })
      await expect(manager.ensureBasketAccess({ ...basket, usageType })).rejects.toMatchObject({
        code: 'ERR_PERMISSION_DENIED'
      })
      expect(offered).toEqual(basketAccess)
      await expect(manager.hasBasketAccess({ ...basket, usageType })).resolves.toBe(false)
      await expect(manager.hasBasketAccess(basket)).resolves.toBe(true)
      await expect(manager.hasBasketAccess({ ...basket, basket: 'scores', usageType })).resolves.toBe(true)
    }
  )

  it.each([false, true])(
    'rejects stale decisions and settles revocation with the dialog still open (group %s)',
    async group => {
      const { manager } = setup()
      const declared = {
        protocolPermissions: [{ protocolID: protocol.protocolID, counterparty: 'anyone', description: 'Sign' }]
      }
      if (group) jest.spyOn(manager as any, 'fetchManifestGroupPermissions').mockResolvedValue(declared)
      const ids: string[] = []
      let close!: () => void
      const dialog = new Promise<void>(resolve => {
        close = resolve
      })
      const open = async ({ requestID }: { requestID: string }) => {
        ids.push(requestID)
        await dialog
      }
      manager.bindCallback(group ? 'onGroupedPermissionRequested' : 'onProtocolPermissionRequested', open)
      const first = expect(manager.ensureProtocolPermission(protocol)).rejects.toMatchObject({
        code: 'ERR_PERMISSION_DENIED'
      })
      await new Promise(resolve => setImmediate(resolve))
      expect(ids).toHaveLength(1)
      manager.revokeSessionPermissions(protocol.originator)
      await first
      const second = manager.ensureProtocolPermission(protocol)
      await new Promise(resolve => setImmediate(resolve))
      expect(ids).toHaveLength(2)
      expect(ids[0]).not.toBe(ids[1])
      const grant = (requestID: string) =>
        group
          ? manager.grantGroupedPermission({ requestID, granted: declared, sessionDurationMs: 60_000 })
          : manager.grantPermission({ requestID, sessionDurationMs: 60_000 })
      await expect(grant(ids[0])).rejects.toThrow(/not found/)
      await expect(group ? manager.denyGroupedPermission(ids[0]) : manager.denyPermission(ids[0])).rejects.toThrow(
        /not found/
      )
      expect(manager.listSessionPermissions()).toEqual([])
      await grant(ids[1])
      await expect(second).resolves.toBe(true)
      close()
    }
  )

  it.each(['single', 'bulk'])(
    'keeps unrelated access and pending requests after a failed and successful %s revoke',
    async route => {
      const { manager } = setup()
      jest.spyOn(manager as any, 'findBasketToken').mockResolvedValue(undefined)
      const basket = { originator: protocol.originator, usageType: 'listing' as const }
      let pendingID = ''
      manager.bindCallback('onBasketAccessRequested', async request => {
        if (request.basket === 'pending') pendingID = request.requestID
        else await manager.grantPermission({ requestID: request.requestID, sessionDurationMs: 60_000 })
      })
      for (const name of ['cards', 'scores']) await manager.ensureBasketAccess({ ...basket, basket: name })
      const pending = manager.ensureBasketAccess({ ...basket, basket: 'pending' })
      await new Promise(resolve => setImmediate(resolve))
      const token = {
        originator: protocol.originator,
        basketName: 'cards',
        txid: 'aa'.repeat(32),
        outputIndex: 0,
        outputScript: '51',
        satoshis: 1,
        tx: [],
        expiry: 0
      }
      const write = jest.spyOn(
        manager as any,
        route === 'single' ? 'completePermissionTokenAction' : 'revokePermissionTokensChunk'
      )
      write.mockRejectedValueOnce(new Error('write failed')).mockResolvedValueOnce(undefined)
      if (route === 'single') await expect(manager.revokePermission(token)).rejects.toThrow('write failed')
      else await expect(manager.revokePermissions([token])).resolves.toEqual([])
      expect(manager.listSessionPermissions()).toHaveLength(2)
      if (route === 'single') await manager.revokePermission(token)
      else await expect(manager.revokePermissions([token])).resolves.toEqual([token])
      expect(manager.listSessionPermissions().map(g => g.request.basket)).toEqual(['scores'])
      await manager.grantPermission({ requestID: pendingID, ephemeral: true })
      await expect(pending).resolves.toBe(true)
    }
  )

  it('evicts cached certificate subsets by their source token and preserves independent disclosures', async () => {
    const { manager } = setup()
    const cert = {
      originator: protocol.originator,
      privileged: false,
      certType: 'membership',
      verifier: 'verifier',
      fields: ['name'],
      usageType: 'disclosure' as const
    }
    const source = {
      originator: cert.originator,
      certType: cert.certType,
      verifier: cert.verifier,
      certFields: ['name', 'role'],
      txid: 'aa'.repeat(32),
      outputIndex: 0,
      outputScript: '51',
      satoshis: 1,
      tx: [],
      expiry: 0
    }
    const lookup = jest
      .spyOn(manager as any, 'findCertificateToken')
      .mockResolvedValueOnce(source)
      .mockResolvedValueOnce({ ...source, outputIndex: 1, certType: 'other' })
      .mockResolvedValue(undefined)
    jest.spyOn(manager as any, 'completePermissionTokenAction').mockResolvedValue(undefined)
    const other = { ...cert, certType: 'other' }
    await manager.ensureCertificateAccess(cert)
    await manager.ensureCertificateAccess(other)
    await manager.revokePermission(source)
    await expect(manager.hasCertificateAccess(other)).resolves.toBe(true)
    expect(lookup).toHaveBeenCalledTimes(2)
    await expect(manager.hasCertificateAccess(cert)).resolves.toBe(false)
  })

  it('revokes a level-one token across its usages while leaving another protocol available', async () => {
    const { manager } = setup()
    jest.spyOn(manager as any, 'completePermissionTokenAction').mockResolvedValue(undefined)
    manager.bindCallback('onProtocolPermissionRequested', async request => {
      await manager.grantPermission({ requestID: request.requestID, sessionDurationMs: 60_000 })
    })
    const levelOne = { ...protocol, protocolID: [1, 'profile'] as [1, string] }
    await manager.ensureProtocolPermission(levelOne)
    await manager.ensureProtocolPermission({ ...levelOne, usageType: 'encrypting' })
    await manager.ensureProtocolPermission(protocol)
    await manager.revokePermission({
      originator: protocol.originator,
      securityLevel: 1,
      protocol: 'profile',
      counterparty: 'self',
      txid: 'aa'.repeat(32),
      outputIndex: 0,
      outputScript: '51',
      satoshis: 1,
      tx: [],
      expiry: 0
    })
    await expect(manager.ensureProtocolPermission({ ...levelOne, seekPermission: false })).rejects.toThrow()
    await expect(manager.ensureProtocolPermission({ ...protocol, seekPermission: false })).resolves.toBe(true)
    expect(manager.listSessionPermissions()).toHaveLength(1)
  })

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
    await expect(
      manager.ensureProtocolPermission({ ...protocol, usageType: 'encrypting', seekPermission: false })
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
    const individual = jest.fn<() => void>()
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

  it('preserves other apps when one originator is revoked', async () => {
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

  it('matches grouped certificate fields whose distinct names collate equally', async () => {
    const { manager } = setup()
    const fields = ['\u00e9', 'e\u0301']
    jest.spyOn(manager as any, 'findCertificateToken').mockResolvedValue(undefined)
    jest.spyOn(manager as any, 'fetchManifestGroupPermissions').mockResolvedValue({
      certificateAccess: [{ type: 'poker-license', verifierPublicKey: 'verifier', fields, description: 'Cards' }]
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
      fields,
      usageType: 'disclosure' as const
    }
    await expect(manager.ensureCertificateAccess(certificate)).resolves.toBe(true)
    await expect(
      manager.ensureCertificateAccess({ ...certificate, fields: [...fields].reverse(), seekPermission: false })
    ).resolves.toBe(true)
  })

  it('keeps distinct certificate field sets separate when names contain separators', async () => {
    const { manager } = setup()
    jest.spyOn(manager as any, 'findCertificateToken').mockResolvedValue(undefined)
    manager.bindCallback('onCertificateAccessRequested', async request => {
      await manager.grantPermission({ requestID: request.requestID, sessionDurationMs: 60_000 })
    })
    const certificate = {
      originator: protocol.originator,
      privileged: false,
      verifier: 'verifier',
      certType: 'poker-license',
      fields: ['a|b', 'c'],
      usageType: 'disclosure' as const
    }
    await expect(manager.ensureCertificateAccess(certificate)).resolves.toBe(true)
    await expect(
      manager.ensureCertificateAccess({ ...certificate, fields: ['a', 'b|c'], seekPermission: false })
    ).rejects.toThrow()
  })

  it('keeps an unrelated grouped prompt pending during selective revocation', async () => {
    const { manager } = setup()
    jest.spyOn(manager, 'listBasketAccess').mockResolvedValue([])
    jest.spyOn(manager as any, 'fetchManifestGroupPermissions').mockResolvedValue({
      protocolPermissions: [{ protocolID: protocol.protocolID, counterparty: 'anyone', description: 'Signing' }]
    })
    let requestID = ''
    let promptReady!: () => void
    const ready = new Promise<void>(resolve => {
      promptReady = resolve
    })
    manager.bindCallback('onGroupedPermissionRequested', request => {
      requestID = request.requestID
      promptReady()
    })
    const pending = manager.ensureProtocolPermission(protocol)
    await ready
    await manager.revokeAllForOriginator(protocol.originator, {
      protocol: false,
      basket: true,
      certificate: false,
      spending: false
    })
    await manager.grantGroupedPermission({
      requestID,
      granted: {
        protocolPermissions: [{ protocolID: protocol.protocolID, counterparty: 'anyone', description: 'Signing' }]
      },
      sessionDurationMs: 60_000
    })
    await expect(pending).resolves.toBe(true)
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

  it('invalidates cached peer consent on app revocation', async () => {
    const { manager } = setup()
    jest.spyOn(manager as any, 'fetchManifestPermissions').mockResolvedValue({
      counterpartyPermissions: { protocols: [{ protocolName: 'poker peer' }] }
    })
    const hasProtocolPermission = jest.spyOn(manager, 'hasProtocolPermission').mockResolvedValue(true)
    const hasPactEstablished = (manager as any).hasPactEstablished.bind(manager) as (
      originator: string,
      counterparty: string
    ) => Promise<boolean>
    await expect(hasPactEstablished('poker.example', 'peer-key')).resolves.toBe(true)
    await expect(hasPactEstablished('poker.example', 'peer-key')).resolves.toBe(true)
    expect(hasProtocolPermission).toHaveBeenCalledTimes(1)
    manager.revokeSessionPermissions('poker.example')
    await expect(hasPactEstablished('poker.example', 'peer-key')).resolves.toBe(true)
    expect(hasProtocolPermission).toHaveBeenCalledTimes(2)
  })

  it('omits ambiguous level-2 declarations from a grouped session', async () => {
    const { manager } = setup()
    jest.spyOn(manager as any, 'fetchManifestGroupPermissions').mockResolvedValue({
      protocolPermissions: [
        { protocolID: [1, 'poker profile'], description: 'Profile' },
        { protocolID: [2, 'poker peer'], description: 'Peer' }
      ]
    })
    manager.bindCallback('onGroupedPermissionRequested', async request => {
      expect(request.permissions.protocolPermissions).toHaveLength(1)
      await manager.grantGroupedPermission({
        requestID: request.requestID,
        granted: request.permissions,
        sessionDurationMs: 60_000
      })
    })
    await expect(
      manager.ensureProtocolPermission({
        ...protocol,
        protocolID: [1, 'poker profile'],
        counterparty: 'self'
      })
    ).resolves.toBe(true)
    expect(manager.listSessionPermissions()).toHaveLength(1)
    await expect(
      manager.ensureProtocolPermission({
        ...protocol,
        protocolID: [2, 'poker peer'],
        counterparty: 'peer-key',
        seekPermission: false
      })
    ).rejects.toThrow()
  })
})
