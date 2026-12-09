import { mockUnderlyingWallet, MockedBSV_SDK } from './WalletPermissionsManager.fixtures'
import { WalletPermissionsManager, type PermissionToken } from '../WalletPermissionsManager'
import { applyBrc153ReferenceLabel, parseBrc153ReferenceLabel } from '../utility/brc153ReferenceLabels'

jest.mock('@bsv/sdk', () => MockedBSV_SDK)

/**
 * Models the storage history createAction writes before spending authorization.
 * Unsigned actions have an empty txid. The reference is visible only as the
 * BRC-153 label, and only when listActions is asked for labels.
 */
function trackMonthlyActions(underlying: ReturnType<typeof mockUnderlyingWallet>) {
  const originalCreate = underlying.createAction.getMockImplementation()
  const originalSign = underlying.signAction.getMockImplementation()
  const originalAbort = underlying.abortAction.getMockImplementation()
  if (originalCreate == null || originalSign == null || originalAbort == null) {
    throw new Error('wallet fixture is missing create, sign, or abort implementations')
  }

  const actions: Array<{
    reference: string
    satoshis: number
    labels: string[]
    status: string
    txid: string
  }> = []
  const fixtureReference = new Map<string, string>()
  let sequence = 0

  underlying.createAction.mockImplementation(async (args: any) => {
    const created = await originalCreate(args)
    const storedReference = created.signableTransaction?.reference
    if (storedReference == null) return created
    sequence += 1
    const reference = Buffer.from(`spend-${sequence}`).toString('base64')
    fixtureReference.set(reference, storedReference)
    created.signableTransaction.reference = reference
    const outputSatoshis = (args.outputs ?? []).reduce(
      (sum: number, output: { satoshis?: number }) => sum + (output.satoshis ?? 0),
      0
    )
    actions.push({
      reference,
      satoshis: -outputSatoshis,
      labels: [...(args.labels ?? [])],
      status: 'unsigned',
      txid: ''
    })
    return created
  })

  underlying.signAction.mockImplementation(async (args: any) => {
    const signed = await originalSign({ ...args, reference: fixtureReference.get(args.reference) ?? args.reference })
    const action = actions.find(candidate => candidate.reference === args.reference)
    if (action != null) {
      action.status = 'unproven'
      action.txid = signed.txid
    }
    return signed
  })

  underlying.abortAction.mockImplementation(async (args: any) => {
    const index = actions.findIndex(candidate => candidate.reference === args.reference)
    if (index >= 0) actions.splice(index, 1)
    return await originalAbort({ ...args, reference: fixtureReference.get(args.reference) ?? args.reference })
  })

  underlying.listActions.mockImplementation(async (args: { labels?: string[]; includeLabels?: boolean }) => {
    const required = args.labels ?? []
    expect(args.includeLabels).toBeUndefined()
    const matched = actions.filter(action =>
      required.every(label => {
        const reference = parseBrc153ReferenceLabel(label)
        return reference != null ? reference === action.reference : action.labels.includes(label)
      })
    )
    return {
      totalActions: matched.length,
      actions: matched.map(action => ({
        txid: action.txid,
        satoshis: action.satoshis,
        status: action.status,
        isOutgoing: true,
        description: '',
        version: 1,
        lockTime: 0
      }))
    }
  })

  return actions
}

function currentMonthYearUTC(): string {
  const now = new Date()
  return `${now.getUTCFullYear()}-${(now.getUTCMonth() + 1).toString().padStart(2, '0')}`
}

describe('WalletPermissionsManager spending self-count', () => {
  const originator = 'shopper.com'
  const limit = 1_000_000

  function spendingToken(): PermissionToken {
    return {
      tx: [],
      txid: 'dsap-token',
      outputIndex: 0,
      outputScript: 'scriptHex',
      satoshis: 1,
      originator,
      rawOriginator: originator,
      authorizedAmount: limit,
      expiry: 0
    }
  }

  function managerFor(underlying: ReturnType<typeof mockUnderlyingWallet>) {
    const manager = new WalletPermissionsManager(underlying, 'admin.example.com', {
      seekGroupedPermission: false
    })
    jest.spyOn(manager as any, 'findSpendingToken').mockResolvedValue(spendingToken())
    return manager
  }

  function spend(satoshis: number) {
    return {
      description: 'Pay a labeled monthly spend',
      outputs: [{ outputDescription: 'Nothing to see here', lockingScript: '006a', satoshis }]
    }
  }

  it('allows one spend larger than half the remaining authorization when it is still within the limit', async () => {
    const underlying = mockUnderlyingWallet()
    const actions = trackMonthlyActions(underlying)
    actions.push({
      reference: Buffer.from('already-spent').toString('base64'),
      satoshis: -400_000,
      labels: [`admin originator ${originator}`, `admin month ${currentMonthYearUTC()}`],
      status: 'completed',
      txid: 'aa'.repeat(32)
    })
    const manager = managerFor(underlying)
    const renewals: number[] = []
    manager.bindCallback('onSpendingAuthorizationRequested', async request => {
      renewals.push(await manager.querySpentSince(request.previousToken!))
      await manager.denyPermission(request.requestID)
    })

    // Remaining authorization is 600_000. 500_000 is more than half of that and
    // still within the limit. Counting the stored action twice would be 1_400_000.
    await expect(manager.createAction(spend(500_000), originator)).resolves.toBeDefined()
    expect(renewals).toEqual([])
    expect(underlying.abortAction).not.toHaveBeenCalled()
  })

  it('refuses a second spend whose total with the first exceeds the monthly limit', async () => {
    const underlying = mockUnderlyingWallet()
    trackMonthlyActions(underlying)
    const manager = managerFor(underlying)
    manager.bindCallback('onSpendingAuthorizationRequested', async request => {
      await manager.denyPermission(request.requestID)
    })

    await expect(manager.createAction(spend(400_000), originator)).resolves.toBeDefined()
    await expect(manager.createAction(spend(700_000), originator)).rejects.toThrow(/Permission denied/)
    expect(underlying.abortAction).toHaveBeenCalledTimes(1)
  })

  it('still counts another unsigned action, so a spend that fits alone is refused when the sum exceeds the limit', async () => {
    const underlying = mockUnderlyingWallet()
    const actions = trackMonthlyActions(underlying)
    actions.push({
      reference: Buffer.from('other-unsigned').toString('base64'),
      satoshis: -600_000,
      labels: [`admin originator ${originator}`, `admin month ${currentMonthYearUTC()}`],
      status: 'unsigned',
      txid: ''
    })
    const manager = managerFor(underlying)
    manager.bindCallback('onSpendingAuthorizationRequested', async request => {
      await manager.denyPermission(request.requestID)
    })

    // 500_000 alone is within 1_000_000. Together with the other unsigned
    // action it is 1_100_000, so authorization must not treat unsigned actions
    // as free.
    await expect(manager.createAction(spend(500_000), originator)).rejects.toThrow(/Permission denied/)
    expect(underlying.abortAction).toHaveBeenCalledTimes(1)
  })

  it('reports the same prior spending to the renewal callback, excluding only the action being authorized', async () => {
    const underlying = mockUnderlyingWallet()
    const actions = trackMonthlyActions(underlying)
    const monthLabels = [`admin originator ${originator}`, `admin month ${currentMonthYearUTC()}`]
    actions.push(
      {
        reference: Buffer.from('already-spent').toString('base64'),
        satoshis: -400_000,
        labels: monthLabels,
        status: 'completed',
        txid: 'aa'.repeat(32)
      },
      {
        reference: Buffer.from('other-unsigned').toString('base64'),
        satoshis: -50_000,
        labels: monthLabels,
        status: 'unsigned',
        txid: ''
      }
    )
    const manager = managerFor(underlying)
    const renewals: number[] = []
    manager.bindCallback('onSpendingAuthorizationRequested', async request => {
      expect(request.previousToken).toBeDefined()
      expect(request.actionReference).toEqual(expect.any(String))
      // A bare query still counts the action under review. Passing the
      // reference from the request omits only that action.
      renewals.push(
        await manager.querySpentSince(request.previousToken!),
        await manager.querySpentSince(request.previousToken!, request.actionReference)
      )
      await manager.denyPermission(request.requestID)
    })

    await expect(manager.createAction(spend(600_000), originator)).rejects.toThrow(/Permission denied/)
    expect(renewals).toEqual([1_050_000, 450_000])
  })

  it('counts a pending action in a bare check while another authorization is in progress', async () => {
    const underlying = mockUnderlyingWallet()
    trackMonthlyActions(underlying)
    const manager = new WalletPermissionsManager(underlying, 'admin.example.com', {
      seekGroupedPermission: false
    })
    jest.spyOn(manager as any, 'findSpendingToken').mockResolvedValue({
      ...spendingToken(),
      authorizedAmount: 500_000
    })
    let releaseRenewal: () => void = () => {}
    const renewalOpen = new Promise<void>(resolve => {
      releaseRenewal = resolve
    })
    let bareAllowsSmallerSpend: boolean | undefined
    manager.bindCallback('onSpendingAuthorizationRequested', async request => {
      bareAllowsSmallerSpend = await manager.hasSpendingAuthorization({ originator, satoshis: 400_000 })
      await renewalOpen
      await manager.denyPermission(request.requestID)
    })

    const pending = manager.createAction(spend(600_000), originator)
    try {
      for (let attempt = 0; attempt < 50 && bareAllowsSmallerSpend === undefined; attempt += 1) {
        await new Promise(resolve => setImmediate(resolve))
      }
      // 600_000 is already stored. Omitting it would make 400_000 look allowed
      // against the 500_000 limit.
      expect(bareAllowsSmallerSpend).toBe(false)
    } finally {
      releaseRenewal()
    }
    await expect(pending).rejects.toThrow(/Permission denied/)
  })

  it('keeps both unsigned spends in a bare renewal query when two authorizations overlap', async () => {
    const underlying = mockUnderlyingWallet()
    const manager = managerFor(underlying)
    const firstReference = Buffer.from('overlap-a').toString('base64')
    const secondReference = Buffer.from('overlap-b').toString('base64')
    const monthLabels = [`admin originator ${originator}`, `admin month ${currentMonthYearUTC()}`]
    const rows = [
      {
        txid: '',
        satoshis: -600_000,
        status: 'unsigned',
        labels: applyBrc153ReferenceLabel([...monthLabels], firstReference)
      },
      {
        txid: '',
        satoshis: -500_000,
        status: 'unsigned',
        labels: applyBrc153ReferenceLabel([...monthLabels], secondReference)
      }
    ]
    underlying.listActions.mockImplementation(async (args: { labels?: string[] }) => {
      const required = args.labels ?? []
      const matched = rows.filter(action => required.every(label => action.labels.includes(label)))
      return { totalActions: matched.length, actions: matched }
    })

    let releaseOverlappingRenewals: () => void = () => {}
    const bothRenewing = new Promise<void>(resolve => {
      releaseOverlappingRenewals = resolve
    })
    const seen: number[] = []
    manager.bindCallback('onSpendingAuthorizationRequested', async request => {
      seen.push(await manager.querySpentSince(request.previousToken!))
      await bothRenewing
      await manager.denyPermission(request.requestID)
    })

    const first = manager.ensureSpendingAuthorization({
      originator,
      satoshis: 600_000,
      excludeAction: { reference: firstReference }
    })
    const second = manager.ensureSpendingAuthorization({
      originator,
      satoshis: 500_000,
      excludeAction: { reference: secondReference }
    })

    try {
      for (let attempt = 0; attempt < 50 && seen.length < 2; attempt += 1) {
        await new Promise(resolve => setImmediate(resolve))
      }
      // Neither renewal query drops the other unsigned spend. Omitting every
      // in-flight action would report 0 and let each authorization ignore the other.
      expect(seen).toEqual([1_100_000, 1_100_000])
    } finally {
      releaseOverlappingRenewals()
    }
    await expect(first).rejects.toThrow(/Permission denied/)
    await expect(second).rejects.toThrow(/Permission denied/)
  })

  it('omits only the referenced action and counts every action when no reference is passed', async () => {
    const underlying = mockUnderlyingWallet()
    const actions = trackMonthlyActions(underlying)
    const manager = new WalletPermissionsManager(underlying, 'admin.example.com')
    const monthLabels = [`admin originator ${originator}`, `admin month ${currentMonthYearUTC()}`]
    const referenced = Buffer.from('this-spend').toString('base64')
    actions.push(
      {
        reference: referenced,
        satoshis: -400_000,
        labels: [...monthLabels],
        status: 'unsigned',
        txid: ''
      },
      {
        reference: Buffer.from('other-unsigned').toString('base64'),
        satoshis: -300_000,
        labels: [...monthLabels],
        status: 'unsigned',
        txid: ''
      }
    )

    const token = spendingToken()
    await expect(manager.querySpentSince(token, referenced)).resolves.toBe(300_000)
    await expect(manager.querySpentSince(token)).resolves.toBe(700_000)
  })

  it('leaves the monthly total unchanged when the excluded reference matches no action', async () => {
    const underlying = mockUnderlyingWallet()
    const actions = trackMonthlyActions(underlying)
    const manager = new WalletPermissionsManager(underlying, 'admin.example.com')
    const monthLabels = [`admin originator ${originator}`, `admin month ${currentMonthYearUTC()}`]
    actions.push({
      reference: Buffer.from('stored-spend').toString('base64'),
      satoshis: -250_000,
      labels: [...monthLabels],
      status: 'completed',
      txid: 'bb'.repeat(32)
    })

    const token = spendingToken()
    const unmatched = Buffer.from('not-stored').toString('base64')
    // An absent reference removes nothing, so the strict total stays in place.
    await expect(manager.querySpentSince(token, unmatched)).resolves.toBe(250_000)
    await expect(manager.querySpentSince(token)).resolves.toBe(250_000)
  })
})
