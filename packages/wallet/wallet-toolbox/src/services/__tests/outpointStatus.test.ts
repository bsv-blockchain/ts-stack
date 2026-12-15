import { LockingScript, MerklePath, Transaction, UnlockingScript } from '@bsv/sdk'
import type { WalletServices } from '../../sdk/WalletServices.interfaces'
import { doubleSha256BE, sha256Hash } from '../../utility/utilityHelpers'
import { asString } from '../../utility/utilityHelpers.noBuffer'
import {
  queryOutpointStatuses,
  type OutpointObservation,
  type KnownOutpoint,
  type OutpointProvider
} from '../outpointStatus'
import { serialEvidenceProviders } from '../outpointEvidence'
import { settlingProviders } from '../requestDeadline'
import { toBinaryBaseBlockHeader } from '../Services'
import { TeranodeOutpointProvider } from '../providers/TeranodeOutpointProvider'

const header = Array<number>(80).fill(47)
const tip = { hash: asString(doubleSha256BE(header)), height: 50 }
const source = new Transaction()
source.addInput({ sourceTXID: 'ab'.repeat(32), sourceOutputIndex: 1, unlockingScript: new UnlockingScript() })
source.addOutput({ satoshis: 20, lockingScript: LockingScript.fromBinary([0x51]) })
const point = { txid: source.id('hex'), vout: 0 }
const spend = new Transaction()
spend.addInput({ sourceTXID: point.txid, sourceOutputIndex: point.vout, unlockingScript: new UnlockingScript() })
spend.addOutput({ satoshis: 12, lockingScript: LockingScript.fromBinary([0x51]) })
const spender = spend.id('hex')
const txs = new Map([
  [point.txid, source],
  [spender, spend]
])
const makeServices = () => ({
  getHeight: jest.fn(async () => tip.height),
  getHeaderForHeight: jest.fn(async () => header),
  getRawTx: jest.fn(async (txid: string) => ({ txid, rawTx: txs.get(txid)?.toBinary() })),
  getMerklePath: jest.fn(async (txid: string) => ({ merklePath: MerklePath.fromCoinbaseTxidAndHeight(txid, 8) })),
  getChainTracker: jest.fn(async () => ({
    isValidRootForHeight: async (root: string, height: number) => txs.has(root) && height === 8
  }))
})
function provider(status: OutpointObservation, anchored = true, name = 'primary'): OutpointProvider {
  return {
    name,
    lookup: jest.fn(async (points: readonly KnownOutpoint[]) => ({
      tip: anchored ? tip : undefined,
      observedAt: Date.now(),
      results: points.map(p => ({ ...p, ...status }))
    }))
  }
}
const confirmedSpend: OutpointObservation = { status: 'spent', spender, vin: 0 }

test('exact status verifies both the spending input and proof and the asserted current-tip unspent funding', async () => {
  const services = makeServices() as unknown as WalletServices
  for (const [candidate, status] of [
    [provider(confirmedSpend, false), 'spent'],
    [provider({ status: 'unspent' }), 'unspent']
  ] as const) {
    const [result] = await queryOutpointStatuses(services, [candidate], [point])
    expect(result).toMatchObject({
      ...point,
      status,
      tip,
      source: 'primary',
      observedAt: expect.any(Number),
      blockHeight: 8
    })
  }
  const missing = await queryOutpointStatuses(services, [provider({ status: 'unspent' })], [{ ...point, vout: 9 }])
  expect(missing[0].status).toBe('unknown')
})
test('incomplete or contradictory spent evidence and unanchored unspent assertions remain unknown', async () => {
  for (const row of [provider({ ...confirmedSpend, vin: 1 }), provider({ status: 'unspent' }, false)]) {
    const result = await queryOutpointStatuses(makeServices() as unknown as WalletServices, [row], [point])
    expect(result[0].status).toBe('unknown')
  }
  const services = makeServices()
  services.getRawTx.mockResolvedValue({ txid: spender, rawTx: source.toBinary() })
  expect(
    (await queryOutpointStatuses(services as unknown as WalletServices, [provider(confirmedSpend)], [point]))[0].status
  ).toBe('unknown')
  const reorg = makeServices()
  reorg.getHeaderForHeight.mockResolvedValueOnce(header).mockResolvedValue(header.map(() => 0))
  expect(
    (await queryOutpointStatuses(reorg as unknown as WalletServices, [provider(confirmedSpend)], [point]))[0].status
  ).toBe('unknown')
})
test('stale, wrong-fork and reordered results fail closed; unavailable or pruned primary falls back', async () => {
  const services = makeServices() as unknown as WalletServices
  for (const override of [{ observedAt: 0 }, { tip: { ...tip, hash: '12'.repeat(32) } }, { results: [] }]) {
    const primary = provider(confirmedSpend)
    primary.lookup = async () => ({ observedAt: Date.now(), results: [{ ...point, ...confirmedSpend }], ...override })
    expect((await queryOutpointStatuses(services, [primary], [point]))[0].status).toBe('unknown')
  }
  const recovery = provider(confirmedSpend, false, 'independent recovery')
  expect(
    (await queryOutpointStatuses(services, [provider({ status: 'unknown' }), recovery], [point]))[0]
  ).toMatchObject({ status: 'spent', source: recovery.name, spender })
  for (const status of ['pending', 'conflicting'] as const)
    expect((await queryOutpointStatuses(services, [provider({ status }), recovery], [point]))[0]).toMatchObject({
      status: 'unknown',
      observation: status
    })
})
test.each(['reassigned', 'frozen', 'locked'])(
  'an anchored %s result stays unknown while a pruned sibling recovers',
  async reason => {
    const services = makeServices() as unknown as WalletServices
    const sibling = { txid: spender, vout: 0 }
    const primary = new TeranodeOutpointProvider(
      'primary',
      'https://primary.example/api/v1',
      async () =>
        Response.json({
          bestBlock: tip,
          bestBlockChanged: false,
          results: [
            { ...point, status: 'unknown', reason },
            { ...sibling, status: 'unknown', reason: 'not_found_may_be_pruned' }
          ]
        }),
      'anchored'
    )
    const recovery = provider({ status: 'unspent' }, true, 'recovery')
    const rows = await queryOutpointStatuses(services, [primary, recovery], [point, sibling, point])
    expect(recovery.lookup).toHaveBeenCalledWith([sibling], expect.any(AbortSignal))
    expect(rows[0]).toEqual({ ...point, status: 'unknown', source: primary.name, observedAt: expect.any(Number), tip })
    expect(rows[1]).toMatchObject({ ...sibling, status: 'unspent', source: recovery.name })
    expect(rows[2]).toEqual(rows[0])
    expect(await queryOutpointStatuses(services, [recovery], [point])).toMatchObject([{ ...point, status: 'unspent' }])
  }
)

test('a restriction on another fork does not block recovery on the accepted chain', async () => {
  const primary = new TeranodeOutpointProvider(
    'primary',
    'https://primary.example/api/v1',
    async () =>
      Response.json({
        bestBlock: { ...tip, hash: '11'.repeat(32) },
        bestBlockChanged: false,
        results: [{ ...point, status: 'unknown', reason: 'frozen' }]
      }),
    'anchored'
  )
  const recovery = provider(confirmedSpend, false, 'recovery')
  const [row] = await queryOutpointStatuses(makeServices() as unknown as WalletServices, [primary, recovery], [point])
  expect(row).toMatchObject({ ...point, status: 'spent', source: recovery.name, spender })
})

test('Teranode binary route uses internal hash order, LE vout and fixed-size ordered responses', async () => {
  const bytes = new Uint8Array(3 * 48)
  bytes[0] = 1
  bytes[12] = 4
  bytes.set(Buffer.from(spender, 'hex').reverse(), 16)
  bytes[96] = 3
  const mockFetch = jest.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(bytes))
  const node = new TeranodeOutpointProvider('operator', 'https://example.test/api/v1/', mockFetch)
  const requested = [point, { ...point, vout: 0x1234 }, { ...point, vout: 2 }]
  const batch = await node.lookup(requested, new AbortController().signal)
  expect(batch.results).toEqual([
    { ...point, status: 'spent', spender, vin: 4 },
    { ...requested[1], status: 'unknown' },
    { ...requested[2], status: 'unknown' }
  ])
  const [url, init] = mockFetch.mock.calls[0]
  expect(url).toBe('https://example.test/api/v1/utxos')
  expect(Buffer.from(init?.body as Uint8Array).subarray(36, 72)).toEqual(
    Buffer.concat([Buffer.from(point.txid, 'hex').reverse(), Buffer.from([0x34, 0x12, 0, 0])])
  )
  await expect(node.lookup([point], new AbortController().signal)).rejects.toThrow('too large')
})

test('a hung primary is cancelled in time for the independent operator to answer', async () => {
  jest.useFakeTimers()
  try {
    let primarySignal: AbortSignal | undefined
    const primary: OutpointProvider = {
      name: 'offline',
      lookup: (_points, signal) => {
        primarySignal = signal
        return new Promise(() => {})
      }
    }
    const result = queryOutpointStatuses(
      makeServices() as unknown as WalletServices,
      [primary, provider(confirmedSpend, false, 'recovery')],
      [point]
    )
    await jest.advanceTimersByTimeAsync(5100)
    expect(primarySignal?.aborted).toBe(true)
    expect((await result)[0]).toMatchObject({ status: 'spent', source: 'recovery' })
  } finally {
    jest.useRealTimers()
  }
})

test('Teranode raw and EF responses yield the same validated wire transaction, and BUMP binds to the active header', async () => {
  const tx = new Transaction()
  tx.addInput({ sourceTransaction: source, sourceOutputIndex: 0, unlockingScript: new UnlockingScript() })
  tx.addOutput({ satoshis: 12, lockingScript: LockingScript.fromBinary([0x51]) })
  const txid = tx.id('hex')
  const path = MerklePath.fromCoinbaseTxidAndHeight(txid, 8)
  const activeHeader = toBinaryBaseBlockHeader({
    version: 1,
    previousHash: '00'.repeat(32),
    merkleRoot: txid,
    time: 1,
    bits: 0,
    nonce: 0
  })
  const fetchImpl = jest
    .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
    .mockImplementationOnce(async () => new Response(Uint8Array.from(tx.toEF())))
    .mockImplementationOnce(async () => new Response(Uint8Array.from(tx.toBinary())))
    .mockImplementation(async () => new Response(Uint8Array.from(path.toBinary())))
  const provider = new TeranodeOutpointProvider('operator', 'https://example.test/api/v1', fetchImpl)
  for (let i = 0; i < 2; i++) expect((await provider.getRawTx(txid)).rawTx).toEqual(tx.toBinary())
  const services = makeServices()
  services.getHeaderForHeight.mockResolvedValueOnce(activeHeader)
  expect((await provider.getMerklePath(txid, services as unknown as WalletServices)).merklePath?.toBinary()).toEqual(
    path.toBinary()
  )
  await expect(provider.getMerklePath(txid, services as unknown as WalletServices)).rejects.toThrow('another fork')
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(
    ['tx', 'tx', 'merkle_proof', 'merkle_proof'].map(route => 'https://example.test/api/v1/' + route + '/' + txid)
  )
})

test('opted-in anchored mode binds reported funding value, script, block hash and height; a moved tip remains unknown', async () => {
  const fundingHeader = toBinaryBaseBlockHeader({
    version: 1,
    previousHash: '00'.repeat(32),
    merkleRoot: point.txid,
    time: 1,
    bits: 0,
    nonce: 0
  })
  const baseRow = {
    ...point,
    status: 'unspent',
    funding: { mined: true, unconfirmed: false, blockHeight: 8, blockHash: asString(doubleSha256BE(fundingHeader)) },
    satoshis: 20,
    lockingScriptSha256: asString(sha256Hash([0x51]))
  }
  const reply = (row: object, changed = false) =>
    new Response(JSON.stringify({ bestBlock: tip, bestBlockChanged: changed, results: [row] }))
  const fetchImpl = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>().mockImplementation(async url => {
    if (url.toString().endsWith('/tx/' + point.txid)) return new Response(Uint8Array.from(source.toBinary()))
    if (url.toString().endsWith('/merkle_proof/' + point.txid))
      return new Response(Uint8Array.from(MerklePath.fromCoinbaseTxidAndHeight(point.txid, 8).toBinary()))
    throw new Error('Unexpected request')
  })
  const node = new TeranodeOutpointProvider('operator', 'https://example.test/api/v1', fetchImpl, 'anchored')
  const services = makeServices() as unknown as WalletServices
  services.getHeaderForHeight = async height => (height === 8 ? fundingHeader : header)
  fetchImpl.mockResolvedValueOnce(reply(baseRow))
  expect((await queryOutpointStatuses(services, [node], [point]))[0]).toMatchObject({
    ...point,
    status: 'unspent',
    source: 'operator',
    blockHeight: 8
  })
  for (const patch of [
    { satoshis: 21 },
    { lockingScriptSha256: '00'.repeat(32) },
    { funding: { ...baseRow.funding, blockHash: 'ff'.repeat(32) } },
    { immature: true }
  ]) {
    fetchImpl.mockResolvedValueOnce(reply({ ...baseRow, ...patch }))
    expect((await queryOutpointStatuses(services, [node], [point]))[0].status).toBe('unknown')
  }
  fetchImpl.mockResolvedValueOnce(reply(baseRow, true))
  expect((await queryOutpointStatuses(services, [node], [point]))[0].status).toBe('unknown')
  fetchImpl.mockResolvedValueOnce(
    reply({ ...point, status: 'spent', spender: { txid: spender, vin: 0, mined: false } })
  )
  expect((await queryOutpointStatuses(services, [node], [point]))[0]).toMatchObject({
    status: 'unknown',
    observation: 'pending'
  })
  expect(
    fetchImpl.mock.calls
      .filter(([, options]) => options?.method === 'POST')
      .every(([url]) => url === 'https://example.test/api/v1/utxos/status')
  ).toBe(true)
})

test.each(['lookup', 'getRawTx', 'getMerklePath'] as const)('%s cancels a partial Teranode response', async method => {
  let started!: () => void
  const reading = new Promise<void>(resolve => {
    started = resolve
  })
  const cancelled = jest.fn()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1]))
    },
    pull() {
      started()
    },
    cancel: cancelled
  })
  const request = new AbortController()
  const node = new TeranodeOutpointProvider(
    'truncated',
    'https://example.test/api/v1',
    async () => new Response(stream)
  )
  const services = makeServices()
  const result =
    method === 'lookup'
      ? node.lookup([point], request.signal)
      : method === 'getRawTx'
        ? node.getRawTx(point.txid, request.signal)
        : node.getMerklePath(point.txid, services as unknown as WalletServices, request.signal)
  await reading
  request.abort()
  await expect(result).rejects.toThrow('cancelled')
  expect(cancelled).toHaveBeenCalledTimes(1)
  expect(services.getHeaderForHeight).not.toHaveBeenCalled()
})

test('recovery gets only the unresolved subset of a mixed batch', async () => {
  const second = { txid: spender, vout: 0 }
  const first = provider(confirmedSpend)
  first.lookup = async () => ({
    observedAt: Date.now(),
    results: [
      { ...point, ...confirmedSpend },
      { ...second, status: 'unknown' }
    ]
  })
  const recovery = provider({ status: 'unspent' }, true, 'fallback')
  const results = await queryOutpointStatuses(
    makeServices() as unknown as WalletServices,
    [first, recovery],
    [point, second]
  )
  expect(results.map(row => [row.status, row.source])).toEqual([
    ['spent', 'primary'],
    ['unspent', 'fallback']
  ])
  expect(recovery.lookup).toHaveBeenCalledWith([second], expect.any(AbortSignal))
})

test('duplicate outpoints share one query and one verdict while retaining input cardinality', async () => {
  const primary = provider(confirmedSpend)
  const rows = await queryOutpointStatuses(makeServices() as unknown as WalletServices, [primary], [point, point])
  expect(rows).toHaveLength(2)
  expect(rows[0]).toEqual(rows[1])
  expect(primary.lookup).toHaveBeenCalledWith([point], expect.any(AbortSignal))
})

test('late transaction bytes from the primary never launch a proof request after its budget', async () => {
  jest.useFakeTimers()
  try {
    const primary = provider(confirmedSpend)
    let release!: () => void
    let signal!: AbortSignal
    primary.getRawTx = async (txid, requestSignal) => {
      signal = requestSignal!
      await new Promise<void>(resolve => {
        release = resolve
      })
      return { txid, rawTx: spend.toBinary() }
    }
    primary.getMerklePath = jest.fn()
    const recovery = provider(confirmedSpend, false, 'recovery')
    const services = makeServices()
    const query = queryOutpointStatuses(services as unknown as WalletServices, [primary, recovery], [point])
    await jest.advanceTimersByTimeAsync(5000)
    expect(signal.aborted).toBe(true)
    expect((await query)[0]).toMatchObject({ status: 'spent', source: 'recovery' })
    release()
    await jest.advanceTimersByTimeAsync(0)
    expect(primary.getMerklePath).not.toHaveBeenCalled()
    expect(services.getChainTracker).toHaveBeenCalledTimes(1)
  } finally {
    jest.useRealTimers()
  }
})

test('late tip and canonical-proof responses cannot start a header read or fallback after the shared deadline', async () => {
  jest.useFakeTimers()
  try {
    const candidate = provider(confirmedSpend)
    const services = makeServices()
    let release!: () => void
    services.getHeight.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = () => resolve(tip.height)
        })
    )
    const query = queryOutpointStatuses(services as unknown as WalletServices, [candidate], [point])
    await jest.advanceTimersByTimeAsync(10000)
    expect((await query)[0].status).toBe('unknown')
    release()
    await jest.advanceTimersByTimeAsync(0)
    expect(services.getHeaderForHeight).not.toHaveBeenCalled()
    expect(candidate.lookup).not.toHaveBeenCalled()

    const getValidatedMerklePath = jest.fn()
    const isValidRootForHeight = jest.fn(
      () =>
        new Promise<boolean>(resolve => {
          release = () => resolve(false)
        })
    )
    services.getChainTracker.mockResolvedValue({ isValidRootForHeight })
    const proof = queryOutpointStatuses(
      { ...services, getValidatedMerklePath } as unknown as WalletServices,
      [candidate],
      [point]
    )
    await jest.advanceTimersByTimeAsync(10000)
    expect(isValidRootForHeight).toHaveBeenCalledTimes(1)
    expect((await proof)[0].status).toBe('unknown')
    release()
    await jest.advanceTimersByTimeAsync(0)
    expect(getValidatedMerklePath).not.toHaveBeenCalled()
  } finally {
    jest.useRealTimers()
  }
})

test('an overdue timer cannot let a late response start another proof or operator request', async () => {
  jest.useFakeTimers()
  try {
    const primary = provider(confirmedSpend)
    primary.getRawTx = async txid => {
      jest.setSystemTime(Date.now() + 10_001)
      return { txid, rawTx: spend.toBinary() }
    }
    primary.getMerklePath = jest.fn()
    const recovery = provider(confirmedSpend, false, 'recovery')
    const result = await queryOutpointStatuses(
      makeServices() as unknown as WalletServices,
      [primary, recovery],
      [point]
    )
    expect(result[0].status).toBe('unknown')
    expect(primary.getMerklePath).not.toHaveBeenCalled()
    expect(recovery.lookup).not.toHaveBeenCalled()
  } finally {
    jest.useRealTimers()
  }
})

test('bounded verification works with the basic browser AbortController interface', async () => {
  const unsupported = () => {
    throw new Error('Unsupported AbortSignal extension')
  }
  const guard = jest.spyOn(AbortSignal.prototype, 'throwIfAborted').mockImplementation(unsupported)
  const any = jest.spyOn(AbortSignal, 'any').mockImplementation(unsupported)
  try {
    const result = await queryOutpointStatuses(
      makeServices() as unknown as WalletServices,
      [provider(confirmedSpend)],
      [point]
    )
    expect(result[0].status).toBe('spent')
    expect(guard).not.toHaveBeenCalled()
    expect(any).not.toHaveBeenCalled()
  } finally {
    guard.mockRestore()
    any.mockRestore()
  }
})

test('the original observation must still be fresh when the final header and proof are verified', async () => {
  const clock = jest.spyOn(Date, 'now')
  const start = Date.now()
  clock.mockReturnValue(start)
  const services = makeServices()
  let heights = 0
  services.getHeight.mockImplementation(async () => {
    if (++heights === 2) clock.mockReturnValue(start + 1100)
    return tip.height
  })
  const paid = provider({ status: 'unspent' })
  const observedAt = start - 9000
  paid.lookup = async points => ({ observedAt, tip, results: points.map(p => ({ ...p, status: 'unspent' })) })
  try {
    expect((await queryOutpointStatuses(services as unknown as WalletServices, [paid], [point]))[0]).toMatchObject({
      status: 'unknown',
      observedAt
    })
  } finally {
    clock.mockRestore()
  }
})

test('a full ordinary batch finishes under the freshness deadline with bounded in-flight evidence', async () => {
  jest.useFakeTimers()
  try {
    const rows = Array.from({ length: 64 }, (_, i) => {
      const tx = new Transaction()
      tx.addInput({ sourceTXID: point.txid, sourceOutputIndex: i, unlockingScript: new UnlockingScript() })
      tx.addOutput({ satoshis: i + 1, lockingScript: LockingScript.fromBinary([0x51]) })
      return { txid: tx.id('hex'), rawTx: tx.toBinary(), height: i + 1 }
    })
    const byId = new Map(rows.map(row => [row.txid, row]))
    const services = makeServices()
    services.getHeight.mockResolvedValue(100)
    services.getChainTracker.mockResolvedValue({
      isValidRootForHeight: async (root, height) => byId.get(root)?.height === height
    })
    let active = 0
    let peak = 0
    const delay = async () => {
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setTimeout(resolve, 85))
      active--
    }
    const candidate = provider({ status: 'unspent' })
    candidate.lookup = async points => ({
      observedAt: Date.now(),
      tip: { ...tip, height: 100 },
      results: points.map(p => ({ ...p, status: 'unspent' as const }))
    })
    candidate.getRawTx = jest.fn(async txid => {
      await delay()
      return { txid, rawTx: byId.get(txid)!.rawTx }
    })
    candidate.getMerklePath = jest.fn(async txid => {
      await delay()
      return { merklePath: MerklePath.fromCoinbaseTxidAndHeight(txid, byId.get(txid)!.height) }
    })
    const query = queryOutpointStatuses(
      services as unknown as WalletServices,
      [candidate],
      rows.map(({ txid }) => ({ txid, vout: 0 }))
    )
    await jest.advanceTimersByTimeAsync(10_000)
    expect((await query).map(r => r.status)).toEqual(Array(64).fill('unspent'))
    expect(peak).toBe(4)
    expect(candidate.getRawTx).toHaveBeenCalledTimes(64)
    expect(candidate.getMerklePath).toHaveBeenCalledTimes(64)
  } finally {
    jest.useRealTimers()
  }
})

test('non-adjacent siblings and a repeated query reuse verified evidence but request fresh spend observations', async () => {
  const siblingTx = new Transaction()
  siblingTx.addInput({ sourceTXID: point.txid, sourceOutputIndex: 4, unlockingScript: new UnlockingScript() })
  for (let i = 1; i <= 2; i++) siblingTx.addOutput({ satoshis: i, lockingScript: LockingScript.fromBinary([0x51]) })
  const txid = siblingTx.id('hex')
  const services = makeServices()
  services.getChainTracker.mockResolvedValue({
    isValidRootForHeight: async (root, height) => (root === txid || root === point.txid) && height === 8
  })
  const candidate = provider({ status: 'unspent', blockHash: tip.hash })
  const retained = jest.fn(async (id: string) => ({
    rawTx: (id === txid ? siblingTx : source).toBinary(),
    merklePath: MerklePath.fromCoinbaseTxidAndHeight(id, 8)
  }))
  const requested = [{ txid, vout: 0 }, point, { txid, vout: 1 }]
  const view = services as unknown as WalletServices
  for (const query of [retained, undefined]) {
    const statuses = await queryOutpointStatuses(view, [candidate], requested, undefined, query)
    expect(statuses.map(s => s.status)).toEqual(['unspent', 'unspent', 'unspent'])
  }
  expect(retained).toHaveBeenCalledTimes(2)
  expect(candidate.lookup).toHaveBeenCalledTimes(2)
  expect(services.getHeaderForHeight).toHaveBeenCalledTimes(6)
  expect(services.getRawTx).not.toHaveBeenCalled()
  expect(services.getMerklePath).not.toHaveBeenCalled()
  services.getChainTracker.mockResolvedValue({ isValidRootForHeight: async () => false })
  const afterReorg = await queryOutpointStatuses(view, [candidate], [point])
  expect(afterReorg[0].status).toBe('unknown')
  expect(services.getRawTx).not.toHaveBeenCalled()
  expect(services.getMerklePath).toHaveBeenCalledTimes(1)
})

test.each([false, true])(
  'a stalled sibling cannot erase a verified row or promote an observed conflict (settlement %s)',
  async paid => {
    jest.useFakeTimers()
    try {
      const provider = {
        name: 'slow',
        lookup: async (points: readonly KnownOutpoint[]) => ({
          observedAt: Date.now(),
          tip,
          results: points.map((p, i) => ({ ...p, status: i === 2 ? ('conflicting' as const) : ('unspent' as const) }))
        }),
        getRawTx: async (id: string) => {
          if (id !== point.txid) await new Promise(() => {})
          return { txid: id, rawTx: source.toBinary() }
        }
      }
      if (paid) {
        serialEvidenceProviders.add(provider)
        settlingProviders.add(provider)
      }
      const query = queryOutpointStatuses(
        makeServices() as unknown as WalletServices,
        [provider],
        [point, { txid: spender, vout: 0 }, { txid: spender, vout: 1 }]
      )
      await jest.advanceTimersByTimeAsync(10_000)
      expect(await query).toMatchObject([
        { status: 'unspent' },
        { status: 'unknown' },
        { status: 'unknown', observation: 'conflicting' }
      ])
    } finally {
      jest.useRealTimers()
    }
  }
)
