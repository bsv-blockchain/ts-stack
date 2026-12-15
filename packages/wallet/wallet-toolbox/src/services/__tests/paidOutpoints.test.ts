import {
  AuthFetch,
  KeyDeriver,
  LockingScript,
  MerklePath,
  PrivateKey,
  Transaction,
  UnlockingScript,
  type WalletInterface
} from '@bsv/sdk'
import { Wallet } from '../../Wallet'
import { WalletPermissionsManager } from '../../WalletPermissionsManager'
import { WalletStorageManager } from '../../storage/WalletStorageManager'
import { Services, toBinaryBaseBlockHeader } from '../Services'
import { deserializeBlockHeader } from '../chaintracker/chaintracks/util/blockHeaderUtilities'
import { outpointServicesForUser, paidOutpointProviders, type PaidOutpointSource } from '../providers/paidOutpoints'
import { asString } from '../../utility/utilityHelpers.noBuffer'
import { doubleSha256BE, sha256Hash } from '../../utility/utilityHelpers'

const sourceTx = new Transaction()
sourceTx.addInput({ sourceTXID: 'ab'.repeat(32), sourceOutputIndex: 1, unlockingScript: new UnlockingScript() })
sourceTx.addOutput({ lockingScript: LockingScript.fromBinary([0x51]), satoshis: 20 })
const point = { txid: sourceTx.id('hex'), vout: 0 }
const fundingHeader = toBinaryBaseBlockHeader({
  version: 1,
  previousHash: '00'.repeat(32),
  merkleRoot: point.txid,
  time: 1,
  bits: 0,
  nonce: 0
})
const tipHeader = Array.from({ length: 80 }, () => 7)
const tip = { height: 50, hash: asString(doubleSha256BE(tipHeader)) }
const primary: PaidOutpointSource = {
  name: 'primary',
  url: 'https://primary.example/api/v1',
  chain: 'main',
  identityKey: new PrivateKey(17).toPublicKey().toString(),
  authenticatedEvidence: true
}
const recovery: PaidOutpointSource = {
  name: 'recovery',
  url: 'https://recovery.example/api/v1',
  chain: 'main',
  identityKey: new PrivateKey(21).toPublicKey().toString(),
  lastResort: true,
  authenticatedEvidence: true
}
const qualifiedRow = {
  ...point,
  status: 'unspent',
  funding: { mined: true, unconfirmed: false, blockHeight: 8, blockHash: asString(doubleSha256BE(fundingHeader)) },
  satoshis: 20,
  lockingScriptSha256: asString(sha256Hash([0x51]))
}

function setup(sources: PaidOutpointSource[] = [recovery, { ...primary, chain: 'test' }, primary]) {
  const shared = new Services({ ...Services.createDefaultOptions('main'), paidOutpointSources: sources })
  shared.getHeight = jest.fn(async () => tip.height)
  shared.getHeaderForHeight = jest.fn(async height => (height === 8 ? fundingHeader : tipHeader))
  shared.getChainTracker = jest.fn(async () => ({
    currentHeight: async () => tip.height,
    isValidRootForHeight: async (root: string, height: number) => root === point.txid && height === 8
  }))
  return shared
}
function userWallet(services: Services, id: number, maximum?: number) {
  const keyDeriver = new KeyDeriver(new PrivateKey(id))
  const approve = jest.fn(async () => ({}))
  const wallet = new Wallet({
    chain: 'main',
    keyDeriver,
    storage: new WalletStorageManager(keyDeriver.identityKey),
    services,
    outpointPaymentWallet: {
      createAction: approve,
      getNetwork: async () => ({ network: 'mainnet' })
    } as unknown as WalletInterface,
    outpointPayments:
      maximum === undefined
        ? undefined
        : {
            maxSatoshisPerRequest: 3,
            maxSatoshisPerQuery: maximum
          }
  })
  return { wallet, approve }
}

function simulateOperator(now: () => string | undefined = () => String(Date.now()), settleMs = 0, reason?: string) {
  const wire: string[] = []
  const charges: number[] = []
  const factory = jest.spyOn(AuthFetch, 'withPaymentAuthorization').mockImplementation((payer, authorize, host) => {
    const operator = host === 'primary.example' ? primary : recovery
    return {
      fetch: async (url: string, init: Parameters<AuthFetch['fetch']>[1]) => {
        expect(init?.expectedIdentityKey).toBe(operator.identityKey)
        expect(init?.requireMutualAuth).toBe(true)
        const route = new URL(url).pathname.split('/')[3]
        wire.push(host + ':' + route)
        const satoshis = route === 'merkle_proof' ? 3 : operator === primary ? 1 : 2
        if (!init?.allowPayments || !(await authorize({ url, serverIdentityKey: operator.identityKey, satoshis })))
          return new Response(null, { status: 402 })
        await payer.createAction(
          {
            description: 'BRC-105 HTTP request payment',
            outputs: [{ satoshis, lockingScript: '51', outputDescription: 'query' }]
          },
          host
        )
        charges.push(satoshis)
        if (route === 'tx') return new Response(Uint8Array.from(sourceTx.toBinary()))
        if (route === 'merkle_proof')
          return new Response(Uint8Array.from(MerklePath.fromCoinbaseTxidAndHeight(point.txid, 8).toBinary()))
        if (settleMs) await new Promise(resolve => setTimeout(resolve, settleMs))
        const timestamp = now()
        return Response.json(
          {
            bestBlock: tip,
            bestBlockChanged: false,
            results: [operator === primary ? { ...point, status: 'unknown', reason } : qualifiedRow]
          },
          { headers: timestamp === undefined ? undefined : { 'x-bsv-outpoint-observed-at': timestamp } }
        )
      }
    } as AuthFetch
  })
  return { factory, charges, wire }
}

afterEach(() => jest.restoreAllMocks())

test.each([
  [8, 'unspent', [1, 2, 2, 3]],
  [7, 'unknown', [1, 2, 2]],
  [0, 'unknown', []]
] as const)(
  'honors a query limit of %i across ordered network operators, status, transaction and inclusion proof',
  async (maximum, status, charged) => {
    const { charges, wire, factory } = simulateOperator()
    const { wallet, approve } = userWallet(setup(), 15, maximum)
    const [result] = await wallet.getServices().getOutpointStatuses!([point])
    expect(result.status).toBe(status)
    expect(charges).toEqual(charged)
    expect(approve).toHaveBeenCalledTimes(charged.length)
    expect(wire[0]).toBe('primary.example:utxos')
    expect(factory).toHaveBeenCalledTimes(2)
    if (status === 'unspent') {
      expect(result.source).toBe('recovery')
      expect(wire.slice(1)).toEqual(['recovery.example:utxos', 'recovery.example:tx', 'recovery.example:merkle_proof'])
    }
  }
)

test.each(['reassigned', 'frozen', 'locked'])(
  'a paid %s observation ends the query without a second charge',
  async reason => {
    const { charges, wire } = simulateOperator(undefined, 0, reason)
    const { wallet } = userWallet(setup(), 15)
    const [result] = await wallet.getServices().getOutpointStatuses!([point])
    expect(result).toMatchObject({ ...point, status: 'unknown', source: primary.name })
    expect(result).not.toMatchObject({ observation: expect.anything() })
    expect(wire).toEqual(['primary.example:utxos'])
    expect(charges).toEqual([1])
  }
)

test.each(['not_found_may_be_pruned', 'store_unavailable', 'funding_body_unavailable'])(
  'a paid %s observation allows verified recovery',
  async reason => {
    const { charges } = simulateOperator(undefined, 0, reason)
    const { wallet } = userWallet(setup(), 15)
    const [result] = await wallet.getServices().getOutpointStatuses!([point])
    expect(result).toMatchObject({ ...point, status: 'unspent', source: recovery.name })
    expect(charges).toEqual([1, 2, 2, 3])
  }
)

test('a delayed payee can return a fresh observation, but an earlier caller cancellation still wins', async () => {
  jest.useFakeTimers()
  try {
    const { factory, wire } = simulateOperator(undefined, 18_000)
    const { wallet } = userWallet(setup([recovery]), 15)
    const services = wallet.getServices()
    const query = services.getOutpointStatuses!([point])
    await jest.advanceTimersByTimeAsync(18_100)
    expect((await query)[0].status).toBe('unspent')
    const options = factory.mock.calls[0][3]
    expect(options?.requestTimeoutMs).toBeGreaterThan(30_000)
    expect(options?.responseTimeoutMs).toBeGreaterThan(30_000)

    const controller = new AbortController()
    const cancelled = services.getOutpointStatuses!([point], controller.signal)
    await jest.advanceTimersByTimeAsync(5000)
    controller.abort()
    expect((await cancelled)[0].status).toBe('unknown')
    await jest.advanceTimersByTimeAsync(18_000)
    expect(wire.slice(3)).toEqual(['recovery.example:utxos'])
  } finally {
    jest.useRealTimers()
  }
})

test('a stalled payee gets only one settlement allowance across the query', async () => {
  jest.useFakeTimers()
  try {
    const { wire } = simulateOperator(undefined, 60_000)
    const { wallet } = userWallet(setup([recovery]), 15)
    const query = wallet.getServices().getOutpointStatuses!([point])
    await jest.advanceTimersByTimeAsync(55_000)
    expect((await query)[0].status).toBe('unknown')
    await jest.advanceTimersByTimeAsync(60_000)
    expect(wire).toEqual(['recovery.example:utxos'])
  } finally {
    jest.useRealTimers()
  }
})

test('two wallets share a backend without assigning either payer to unscoped or other-user funding work', async () => {
  const { charges } = simulateOperator()
  const shared = setup([recovery])
  const a = userWallet(shared, 15, 7)
  const b = userWallet(shared, 16, 0)
  const other = outpointServicesForUser(shared, b.wallet.identityKey)
  expect(a.wallet.storage.getServices()).toBe(shared)
  expect(outpointServicesForUser(shared)).toBe(shared)
  expect(outpointServicesForUser(shared, 'unregistered')).toBe(shared)
  expect((await other.getOutpointStatuses!([point]))[0].status).toBe('unknown')
  expect(charges).toEqual([])
  const funded = outpointServicesForUser(shared, a.wallet.identityKey)
  expect((await funded.getOutpointStatuses!([point]))[0].status).toBe('unspent')
  expect(charges).toEqual([2, 2, 3])
  await a.wallet.destroy()
  expect(outpointServicesForUser(shared, a.wallet.identityKey)).toBe(shared)
  expect((await funded.getOutpointStatuses!([point]))[0].status).toBe('unknown')
  expect(b.approve).not.toHaveBeenCalled()
})

test.each(['missing', 'stale', 'future', 'malformed'])(
  'rejects %s original observation time before spending on evidence',
  async kind => {
    const timestamps: Record<string, string | undefined> = {
      missing: undefined,
      stale: String(Date.now() - 10_000),
      future: String(Date.now() + 60_000),
      malformed: '1e3'
    }
    const { charges, wire } = simulateOperator(() => timestamps[kind])
    const { wallet } = userWallet(setup([recovery]), 17, 7)
    expect((await wallet.getServices().getOutpointStatuses!([point]))[0].status).toBe('unknown')
    expect(charges).toEqual([2])
    expect(wire).toEqual(['recovery.example:utxos'])
  }
)

test('a permission-managed wallet decides each 402 with its own createAction and no extra setup', async () => {
  const { charges, wire } = simulateOperator()
  const keyDeriver = new KeyDeriver(new PrivateKey(16))
  const wallet = new Wallet({
    chain: 'main',
    services: setup(),
    keyDeriver,
    storage: new WalletStorageManager(keyDeriver.identityKey)
  })
  const sign = jest.spyOn(wallet, 'createAction')
  expect((await wallet.getServices().getOutpointStatuses!([point]))[0].status).toBe('unknown')
  expect(wire).toEqual([])
  const permissioned = new WalletPermissionsManager(wallet, 'wallet.example')
  const decide = jest.spyOn(permissioned, 'createAction').mockRejectedValueOnce(new Error('User declined'))
  expect((await wallet.getServices().getOutpointStatuses!([point]))[0].status).toBe('unknown')
  expect(decide).toHaveBeenCalledTimes(1)
  expect(wire).toEqual(['primary.example:utxos'])
  expect(charges).toEqual([])
  decide.mockResolvedValue({})
  expect((await wallet.getServices().getOutpointStatuses!([point]))[0].status).toBe('unspent')
  expect(charges).toEqual([1, 2, 2, 3])
  expect(sign).not.toHaveBeenCalled()
})

test('an empty source override disables all network lookups', async () => {
  const { factory } = simulateOperator()
  const empty = setup([])
  expect(empty.withOutpointPayments({} as WalletInterface)).toBe(empty)
  expect((await empty.getOutpointStatuses([point]))[0].source).toBe('unconfigured')
  expect(factory).not.toHaveBeenCalled()
})

test('ordinary evidence endpoints receive only credential-free GETs; their 402 cannot trigger signing', async () => {
  const { charges } = simulateOperator()
  const evidence = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 402 }))
  const { wallet, approve } = userWallet(setup([{ ...recovery, authenticatedEvidence: false }]), 16, 50)
  expect((await wallet.getServices().getOutpointStatuses!([point]))[0].status).toBe('unknown')
  expect(charges).toEqual([2])
  expect(approve).toHaveBeenCalledTimes(1)
  expect(evidence).toHaveBeenCalledTimes(1)
  const [url, request] = evidence.mock.calls[0]
  expect(new Request(url).url).toBe(recovery.url + '/tx/' + point.txid)
  expect(request).toMatchObject({ method: 'GET', redirect: 'error' })
  expect(new Headers(request?.headers).get('authorization')).toBeNull()
})

test('authenticated transport keeps Request bytes, headers, method and signal, and honors init overrides', async () => {
  const authenticated = jest.fn(async (_url: string, _options?: Parameters<AuthFetch['fetch']>[1]) => new Response())
  jest.spyOn(AuthFetch, 'withPaymentAuthorization').mockReturnValue({ fetch: authenticated } as unknown as AuthFetch)
  const [provider] = paidOutpointProviders([primary], {} as WalletInterface)
  const transport = provider['fetchImpl']
  const url = primary.url + '/utxos/status'
  const controller = new AbortController()
  const request = () =>
    new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-source': 'original' },
      body: Uint8Array.of(0, 255),
      signal: controller.signal
    })

  await transport(request())
  const [target, config] = authenticated.mock.calls[0]
  expect(target).toBe(url)
  expect(config).toMatchObject({
    expectedIdentityKey: primary.identityKey,
    requireMutualAuth: true,
    retryPaidServiceUnavailable: true,
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-source': 'original' },
    body: Uint8Array.of(0, 255)
  })
  const override = new AbortController()
  await transport(request(), {
    method: 'PUT',
    headers: { 'x-replacement': 'new' },
    body: Uint8Array.of(4),
    signal: override.signal
  })
  const overridden = authenticated.mock.calls[1][1]
  expect(overridden?.method).toBe('PUT')
  expect(overridden?.retryPaidServiceUnavailable).toBe(false)
  expect(overridden?.headers).toEqual({ 'x-replacement': 'new' })
  expect(overridden?.body).toEqual(Uint8Array.of(4))
  controller.abort()
  expect(config?.signal?.aborted).toBe(true)
  expect(overridden?.signal?.aborted).toBe(false)
  override.abort()
  expect(overridden?.signal?.aborted).toBe(true)

  await transport(new URL(url), { method: 'GET' })
  expect(authenticated).toHaveBeenLastCalledWith(url, expect.objectContaining({ method: 'GET' }))
  await expect(transport(new Request(recovery.url))).rejects.toThrow('origin changed')
  await expect(transport(new Request(url, { method: 'POST', body: new Uint8Array(64 * 36 + 1) }))).rejects.toThrow(
    'request too large'
  )
  expect(authenticated).toHaveBeenCalledTimes(3)
})

test.each([false, true])('only fails over a 503 before wallet submission, submitted=%s', async submitted => {
  const visited: string[] = []
  jest.spyOn(AuthFetch, 'withPaymentAuthorization').mockImplementation(
    (payer, _authorize, host) =>
      ({
        fetch: async () => {
          visited.push(String(host))
          if (submitted)
            await payer.createAction({ description: 'Submit query payment', options: { sendWith: [point.txid] } })
          return new Response(null, { status: 503 })
        }
      }) as unknown as AuthFetch
  )
  const { wallet } = userWallet(setup(), 18)
  const [result] = await wallet.getServices().getOutpointStatuses!([point])
  expect(result.status).toBe('unknown')
  expect(visited).toEqual(submitted ? ['primary.example'] : ['primary.example', 'recovery.example'])
})

test('a pinned peer cannot spend above a per-request ceiling, at another origin, or for another identity', async () => {
  const createAction = jest.fn(async () => ({}))
  const { factory } = simulateOperator()
  const shared = setup([primary])
  const view = shared.withOutpointPayments(
    { createAction, getNetwork: async () => ({ network: 'mainnet' }) } as unknown as WalletInterface,
    {
      maxSatoshisPerRequest: 1,
      maxSatoshisPerQuery: 100
    }
  )
  await view.getOutpointStatuses!([point])
  const [, approve] = factory.mock.calls[0]
  const quote = { url: primary.url + '/utxos/status', serverIdentityKey: primary.identityKey, satoshis: 1 }
  expect(await approve({ ...quote, satoshis: 2 })).toBe(false)
  expect(await approve({ ...quote, url: recovery.url + '/utxos/status' })).toBe(false)
  expect(await approve({ ...quote, serverIdentityKey: recovery.identityKey })).toBe(false)
  expect(createAction).toHaveBeenCalledTimes(1)
})

test('rejects credentials, plaintext API roots, malformed pins and invalid payment grants before transport', async () => {
  const { factory } = simulateOperator()
  for (const descriptor of [
    { ...primary, url: 'http://external.example' },
    { ...primary, url: 'https://u:p@external.example' },
    { ...primary, identityKey: 'unpinned' }
  ]) {
    const { wallet } = userWallet(setup([descriptor]), 18, 3)
    await expect(wallet.getServices().getOutpointStatuses!([point])).rejects.toThrow()
  }
  for (const amount of [Number.POSITIVE_INFINITY, -1, 0.5]) {
    const { wallet } = userWallet(setup(), 18, amount)
    await expect(wallet.getServices().getOutpointStatuses!([point])).rejects.toThrow('nonnegative')
  }
  expect(factory).not.toHaveBeenCalled()
})

test('a nested wallet funding lookup cannot open a second spend budget', async () => {
  const { charges } = simulateOperator()
  const shared = setup([recovery])
  let nested: string | undefined
  const payer = {
    getNetwork: async () => ({ network: 'mainnet' }),
    createAction: async () => {
      nested = (await view.getOutpointStatuses!([point]))[0].status
      return {}
    }
  } as WalletInterface
  const view = shared.withOutpointPayments(payer, { maxSatoshisPerRequest: 3, maxSatoshisPerQuery: 7 })
  expect((await view.getOutpointStatuses!([point]))[0].status).toBe('unspent')
  expect(nested).toBe('unknown')
  expect(charges).toEqual([2, 2, 3])
})

test('a host-supplied payer for another network cannot submit a payment', async () => {
  const { charges } = simulateOperator()
  const getNetwork = jest.fn(async () => ({ network: 'testnet' }))
  const createAction = jest.fn()
  const services = setup([recovery]).withOutpointPayments({ getNetwork, createAction } as unknown as WalletInterface)
  expect((await services.getOutpointStatuses!([point]))[0].status).toBe('unknown')
  expect(getNetwork).toHaveBeenCalledWith({}, 'recovery.example')
  expect(createAction).not.toHaveBeenCalled()
  expect(charges).toEqual([])
})

test('only the scoped wallet can retrieve missing historical bytes and proofs, then reuse them for a fresh status', async () => {
  const shared = setup([recovery])
  shared.getMerklePathServices.services = []
  shared.hashToHeader = jest.fn(async () => deserializeBlockHeader(fundingHeader, 8))
  const { charges, wire } = simulateOperator()
  const { wallet } = userWallet(shared, 17)
  const view = wallet.getServices()
  const raw = await view.getRawTx(point.txid)
  expect(raw.rawTx).toEqual(sourceTx.toBinary())
  const proof = await view.getMerklePath(point.txid)
  expect(proof.merklePath?.computeRoot(point.txid)).toBe(point.txid)
  expect(charges).toEqual([2, 3])
  raw.rawTx!.fill(0)
  proof.merklePath!.blockHeight = 12
  expect((await view.getRawTx(point.txid)).rawTx).toEqual(sourceTx.toBinary())
  expect((await view.getMerklePath(point.txid)).merklePath?.blockHeight).toBe(8)
  expect((await view.getOutpointStatuses!([point]))[0].status).toBe('unspent')
  expect((await shared.getRawTx(point.txid)).rawTx).toBeUndefined()
  expect((await shared.getMerklePath(point.txid)).merklePath).toBeUndefined()
  expect(wire).toEqual(['recovery.example:tx', 'recovery.example:merkle_proof', 'recovery.example:utxos'])
  expect(charges).toEqual([2, 3, 2])
})

test('the storage proof reader reuses a status proof and rejects it after a reorg', async () => {
  const shared = setup([recovery])
  shared.getMerklePathServices.services = []
  shared.hashToHeader = jest.fn(async () => deserializeBlockHeader(fundingHeader, 8))
  const { charges } = simulateOperator()
  const { wallet } = userWallet(shared, 17)
  const view = wallet.getServices()
  expect((await view.getOutpointStatuses!([point]))[0].status).toBe('unspent')
  expect((await view.getRawTx(point.txid)).rawTx).toEqual(sourceTx.toBinary())
  expect((await view.getMerklePath(point.txid)).merklePath?.blockHeight).toBe(8)
  expect(charges).toEqual([2, 2, 3])
  shared.getChainTracker = async () => ({
    currentHeight: async () => tip.height,
    isValidRootForHeight: async () => false
  })
  expect((await view.getMerklePath(point.txid)).merklePath).toBeUndefined()
  expect(charges).toEqual([2, 2, 3, 3])
})

test('a declined direct evidence request stops paid failover and cancellation prevents further charges', async () => {
  const shared = setup()
  const { wire } = simulateOperator()
  const { wallet, approve } = userWallet(shared, 19)
  approve.mockRejectedValueOnce(new Error('Declined'))
  const view = wallet.getServices()
  expect((await view.getRawTx(point.txid)).rawTx).toBeUndefined()
  expect(approve).toHaveBeenCalledTimes(1)
  const controller = new AbortController()
  controller.abort()
  await expect(view.getRawTx(point.txid, undefined, controller.signal)).rejects.toThrow('cancelled')
  await wallet.destroy()
  expect((await view.getRawTx(point.txid)).rawTx).toBeUndefined()
  expect(wire).toEqual(['primary.example:tx'])
})

test('retained SQL evidence recovers the full proof using the active header without another purchase', async () => {
  const shared = setup([recovery])
  shared.getMerklePathServices.services = []
  shared.hashToHeader = jest.fn(async () => deserializeBlockHeader(fundingHeader, 8))
  const { charges } = simulateOperator()
  const { wallet } = userWallet(shared, 17)
  const view = wallet.getServices()
  const retained = async () => ({
    rawTx: sourceTx.toBinary(),
    merklePath: MerklePath.fromCoinbaseTxidAndHeight(point.txid, 8)
  })
  const [state] = await view.getOutpointStatuses!([point], undefined, retained)
  expect(state.status).toBe('unspent')
  const validator = jest.fn(async () => {})
  const proof = await view.getValidatedMerklePath!(point.txid, validator)
  expect(validator).toHaveBeenCalledTimes(1)
  expect(proof.header?.hash).toBe(qualifiedRow.funding.blockHash)
  expect(proof.merklePath?.blockHeight).toBe(8)
  expect(charges).toEqual([2])
})

test('concurrent ordinary readers keep independent provider order and never pay when recovery succeeds', async () => {
  const shared = setup([recovery])
  const { wire } = simulateOperator()
  const { wallet } = userWallet(shared, 17)
  const missing = jest.fn(async (txid: string) => ({ txid }))
  const available = jest.fn(async (txid: string) => ({ txid, rawTx: sourceTx.toBinary() }))
  shared.getRawTxServices.services = [
    { name: 'pruned', service: missing },
    { name: 'archive', service: available }
  ]
  const view = wallet.getServices()
  const results = await Promise.all([view.getRawTx(point.txid), view.getRawTx(point.txid)])
  expect(results.map(r => r.name)).toEqual(['archive', 'archive'])
  expect(missing).toHaveBeenCalledTimes(2)
  expect(available).toHaveBeenCalledTimes(2)
  expect(wire).toEqual([])
})
