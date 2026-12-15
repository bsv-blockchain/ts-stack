import { AuthFetch, HttpClient, HttpClientResponse, PrivateKey, type WalletInterface } from '@bsv/sdk'
import { WERR_UTXO_REVIEW_INCONCLUSIVE } from '../../../sdk/WERR_errors'
import { Services } from '../../../services/Services'
import { WhatsOnChain } from '../../../services/providers/WhatsOnChain'
import type { PaidOutpointSource } from '../../../services/providers/paidOutpoints'
import { MAX_UTXO_REVIEW_CANDIDATES, reviewUtxoOutputs, UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS } from '../reviewUtxoOutputs'

function output(outputId: number): any {
  return {
    outputId,
    userId: 7,
    basketId: 1,
    transactionId: outputId,
    txid: outputId.toString(16).padStart(64, '0'),
    vout: 0,
    satoshis: outputId * 10,
    spendable: true,
    lockingScript: [0]
  }
}

function harness(outputs: any[], verdict: (output: any) => any) {
  const current = new Map(outputs.map(candidate => [candidate.outputId, { ...candidate }]))
  const storage = {
    getServices: () => ({
      hashOutputScript: () => 'aa'.repeat(32),
      getUtxoStatus: async (_hash: string, _format: undefined, outpoint: string) => {
        const candidate = outputs.find(output => outpoint.startsWith(output.txid))
        return verdict(candidate)
      }
    }),
    validateOutputScript: jest.fn().mockResolvedValue(undefined),
    findOutputById: jest.fn(async (outputId: number) => current.get(outputId)),
    updateOutput: jest.fn(async (outputId: number, update: any) => {
      Object.assign(current.get(outputId), update)
      return 1
    }),
    insertMonitorEvent: jest.fn().mockResolvedValue(1),
    transaction: jest.fn(async (scope: (trx: object) => Promise<void>) => await scope({ kind: 'trx' }))
  }
  return { storage, current }
}

describe('reviewUtxoOutputs', () => {
  const auth = { userId: 7, identityKey: 'identity-7' }

  test('read-only review reports unknown separately from confirmed spent', async () => {
    const outputs = [output(1), output(2), output(3)]
    const h = harness(outputs, candidate => {
      if (candidate.outputId === 1) return { name: 'mock', status: 'success', details: [], isUtxo: false }
      if (candidate.outputId === 2) return { name: 'mock', status: 'error', details: [] }
      return { name: 'mock', status: 'success', details: [], isUtxo: true }
    })

    const result = await reviewUtxoOutputs(h.storage as any, auth, outputs)

    expect(result.confirmedSpentOutputs).toEqual([outputs[0]])
    expect(result.unknownOutputs).toEqual([outputs[1]])
    expect(result.diagnostics).toMatchObject({
      checked: 3,
      confirmedSpent: 1,
      confirmedUnspent: 1,
      unknown: 1,
      released: 0
    })
    expect(h.storage.updateOutput).not.toHaveBeenCalled()
  })

  test('atomic release throws a machine-readable error and mutates nothing on unknown', async () => {
    const outputs = [output(4), output(5)]
    const h = harness(outputs, candidate =>
      candidate.outputId === 4
        ? { name: 'mock', status: 'success', details: [], isUtxo: false }
        : { name: 'mock', status: 'error', details: [] }
    )

    await expect(reviewUtxoOutputs(h.storage as any, auth, outputs, 'atomic')).rejects.toMatchObject({
      name: 'WERR_UTXO_REVIEW_INCONCLUSIVE',
      checked: 2,
      confirmedSpent: 1,
      unknown: 1
    } satisfies Partial<WERR_UTXO_REVIEW_INCONCLUSIVE>)
    expect(h.storage.transaction).not.toHaveBeenCalled()
    expect(h.storage.updateOutput).not.toHaveBeenCalled()
  })

  test('operator conclusive mode releases the spent subset and quarantines unknowns', async () => {
    const outputs = [output(6), output(7)]
    const h = harness(outputs, candidate =>
      candidate.outputId === 6
        ? { name: 'mock', status: 'success', details: [], isUtxo: false }
        : { name: 'mock', status: 'error', details: [] }
    )

    const result = await reviewUtxoOutputs(h.storage as any, auth, outputs, 'conclusive')

    expect(result.diagnostics).toMatchObject({ confirmedSpent: 1, unknown: 1, released: 1 })
    expect(h.current.get(6).spendable).toBe(false)
    expect(h.current.get(7).spendable).toBe(true)
    expect(h.storage.insertMonitorEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'InvalidChangeConclusiveRelease' }),
      { kind: 'trx' }
    )
  })

  test('bounds a hung provider call to one retry and reports timeout as unknown', async () => {
    jest.useFakeTimers()
    try {
      const outputs = [output(8)]
      const lookups = jest.fn(() => new Promise(() => {}))
      const h = harness(outputs, lookups)
      const pending = reviewUtxoOutputs(h.storage as any, auth, outputs)

      // One deadline for the first pass and one for the single retry pass.
      await jest.advanceTimersByTimeAsync(UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS)
      expect(lookups).toHaveBeenCalledTimes(2)
      await jest.advanceTimersByTimeAsync(UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS)

      await expect(pending).resolves.toMatchObject({
        diagnostics: { checked: 1, unknown: 1, confirmedSpent: 0 },
        classifications: [{ status: { provider: '<review-timeout>', verdict: 'unknown' } }]
      })
      expect(lookups).toHaveBeenCalledTimes(2)
    } finally {
      jest.useRealTimers()
    }
  })

  test('retries a timed-out lookup once and releases on the conclusive second answer', async () => {
    jest.useFakeTimers()
    try {
      const spent = output(13)
      const unspent = output(14)
      let spentLookups = 0
      const h = harness([spent, unspent], candidate => {
        if (candidate.outputId === 14) return { name: 'mock', status: 'success', details: [], isUtxo: true }
        spentLookups++
        return spentLookups === 1
          ? new Promise(() => {})
          : { name: 'mock', status: 'success', details: [], isUtxo: false }
      })
      const pending = reviewUtxoOutputs(h.storage as any, auth, [spent, unspent], 'atomic')

      await jest.advanceTimersByTimeAsync(UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS)

      await expect(pending).resolves.toMatchObject({
        diagnostics: { checked: 2, confirmedSpent: 1, confirmedUnspent: 1, unknown: 0, released: 1 }
      })
      expect(spentLookups).toBe(2)
      expect(h.current.get(13).spendable).toBe(false)
      expect(h.current.get(14).spendable).toBe(true)
    } finally {
      jest.useRealTimers()
    }
  })

  test('keeps the first-pass error when the retry is still unknown', async () => {
    jest.useFakeTimers()
    try {
      const outputs = [output(16)]
      const firstError = new Error('WoC getUtxoStatus remained rate limited (HTTP 429).')
      let lookups = 0
      const h = harness(outputs, () => {
        lookups++
        return lookups === 1 ? { name: 'WoC', status: 'error', details: [], error: firstError } : new Promise(() => {})
      })
      const pending = reviewUtxoOutputs(h.storage as any, auth, outputs)
      await jest.advanceTimersByTimeAsync(UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS)

      const review = await pending
      expect(lookups).toBe(2)
      expect(review.classifications[0].status).toMatchObject({ verdict: 'unknown', provider: 'WoC', error: firstError })
    } finally {
      jest.useRealTimers()
    }
  })

  test('does not retry unknowns caused by local preconditions', async () => {
    const candidate = { ...output(15), lockingScript: [] }
    const lookups = jest.fn()
    const h = harness([candidate], lookups)

    const review = await reviewUtxoOutputs(h.storage as any, auth, [candidate])

    expect(review.classifications[0].status).toMatchObject({ verdict: 'unknown', provider: '<no-locking-script>' })
    expect(lookups).not.toHaveBeenCalled()
  })

  test('rejects excessive, duplicate, foreign, or impossible candidates before provider work', async () => {
    const base = output(9)
    const h = harness([base], () => ({ name: 'mock', status: 'success', details: [], isUtxo: true }))

    await expect(reviewUtxoOutputs(h.storage as any, auth, [base, base])).rejects.toThrow('unique output')
    await expect(reviewUtxoOutputs(h.storage as any, auth, [{ ...base, userId: 8 }])).rejects.toThrow('owned by user 7')
    await expect(
      reviewUtxoOutputs(h.storage as any, auth, [{ ...base, satoshis: Number.MAX_SAFE_INTEGER }])
    ).rejects.toThrow('satoshis')
    const excessive = Array.from({ length: MAX_UTXO_REVIEW_CANDIDATES + 1 }, (_, index) => ({
      ...base,
      outputId: index + 1
    }))
    await expect(reviewUtxoOutputs(h.storage as any, auth, excessive)).rejects.toThrow('bounded array')
    expect(h.storage.validateOutputScript).not.toHaveBeenCalled()
  })

  test('binds a release to the exact output state that was classified', async () => {
    const candidate = output(10)
    const h = harness([candidate], () => ({ name: 'mock', status: 'success', details: [], isUtxo: false }))
    h.current.get(10).vout = 1

    await expect(reviewUtxoOutputs(h.storage as any, auth, [candidate], 'conclusive')).rejects.toThrow(
      'changed state during UTXO review'
    )
    expect(h.storage.updateOutput).not.toHaveBeenCalled()
  })

  test('treats a confirmed output that WhatsOnChain reports spent in mempool as spent', async () => {
    const spentInMempool = output(11)
    const unspent = output(12)
    const scriptHash = 'aa'.repeat(32)
    const entry = (candidate: any, isSpentInMempoolTx: boolean) => ({
      height: 10,
      tx_pos: candidate.vout,
      tx_hash: candidate.txid,
      value: candidate.satoshis,
      isSpentInMempoolTx,
      status: 'confirmed'
    })
    const httpClient: HttpClient = {
      async request<T>(): Promise<HttpClientResponse<T>> {
        const result = [entry(spentInMempool, true), entry(unspent, false)]
        return { ok: true, status: 200, statusText: 'OK', data: { script: scriptHash, result, error: '' } as T }
      }
    }
    const woc = new WhatsOnChain('main', { httpClient, requestGate: async () => {} }, {} as never)
    const h = harness(
      [spentInMempool, unspent],
      async candidate => await woc.getUtxoStatus(scriptHash, 'hashBE', `${candidate.txid}.${candidate.vout}`)
    )

    const review = await reviewUtxoOutputs(h.storage as any, auth, [spentInMempool, unspent])
    expect(review.confirmedSpentOutputs).toEqual([spentInMempool])
    expect(review.unknownOutputs).toEqual([])
    expect(review.diagnostics).toMatchObject({ checked: 2, confirmedSpent: 1, confirmedUnspent: 1, unknown: 0 })

    // reviewSpendableOutputs(all, release = true) runs the atomic mode.
    const released = await reviewUtxoOutputs(h.storage as any, auth, [spentInMempool, unspent], 'atomic')
    expect(released.diagnostics).toMatchObject({ confirmedSpent: 1, released: 1 })
    expect(h.current.get(11).spendable).toBe(false)
    expect(h.current.get(12).spendable).toBe(true)
  })

  describe('with a rate-limited WhatsOnChain provider', () => {
    const scriptHash = 'aa'.repeat(32)
    const entry = (candidate: any) => ({
      height: 10,
      tx_pos: candidate.vout,
      tx_hash: candidate.txid,
      value: candidate.satoshis,
      isSpentInMempoolTx: false,
      status: 'confirmed'
    })
    const rateLimited = <T>(): HttpClientResponse<T> => ({
      ok: false,
      status: 429,
      statusText: '',
      // An empty UTXO set: as a 200 this body would prove every outpoint spent.
      data: { script: scriptHash, result: [], error: '' } as T
    })

    function wocHarness(outputs: any[], respond: (call: number) => 'throttle' | 'answer', unspentIds: number[]) {
      let calls = 0
      const httpClient: HttpClient = {
        async request<T>(): Promise<HttpClientResponse<T>> {
          calls++
          if (respond(calls) === 'throttle') return rateLimited<T>()
          const result = outputs.filter(candidate => unspentIds.includes(candidate.outputId)).map(entry)
          return { ok: true, status: 200, statusText: 'OK', data: { script: scriptHash, result, error: '' } as T }
        }
      }
      const woc = new WhatsOnChain('main', { httpClient, requestGate: async () => {} }, {} as never)
      const h = harness(
        outputs,
        async candidate => await woc.getUtxoStatus(scriptHash, 'hashBE', `${candidate.txid}.${candidate.vout}`)
      )
      return { h, calls: () => calls }
    }

    afterEach(() => {
      jest.useRealTimers()
    })

    test('a 429 followed by a 200 completes conclusively and releases only the spent output', async () => {
      jest.useFakeTimers()
      const spent = output(21)
      const unspent = output(22)
      const { h } = wocHarness([spent, unspent], call => (call === 1 ? 'throttle' : 'answer'), [22])

      const pending = reviewUtxoOutputs(h.storage as any, auth, [spent, unspent], 'atomic')
      await jest.advanceTimersByTimeAsync(UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS)

      await expect(pending).resolves.toMatchObject({
        diagnostics: { checked: 2, confirmedSpent: 1, confirmedUnspent: 1, unknown: 0, released: 1 }
      })
      expect(h.current.get(21).spendable).toBe(false)
      expect(h.current.get(22).spendable).toBe(true)
    })

    test('a persistent 429 stays unknown: atomic release refuses and changes nothing', async () => {
      jest.useFakeTimers()
      const outputs = [output(23), output(24)]
      const { h, calls } = wocHarness(outputs, () => 'throttle', [])

      const pending = reviewUtxoOutputs(h.storage as any, auth, outputs, 'atomic')
      const settled = pending.then(
        () => undefined,
        (error: unknown) => error
      )
      await jest.advanceTimersByTimeAsync(4 * UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS)

      expect(await settled).toMatchObject({
        name: 'WERR_UTXO_REVIEW_INCONCLUSIVE',
        checked: 2,
        confirmedSpent: 0,
        unknown: 2
      })
      // Three throttled attempts per lookup, one lookup per pass, two passes.
      expect(calls()).toBe(12)
      expect(h.storage.transaction).not.toHaveBeenCalled()
      expect(h.storage.updateOutput).not.toHaveBeenCalled()
      expect(outputs.every(candidate => h.current.get(candidate.outputId).spendable)).toBe(true)
      expect(h.storage.insertMonitorEvent).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'InvalidChangeReleaseBlocked' })
      )
    })

    test('a persistent 429 is never released in conclusive mode', async () => {
      jest.useFakeTimers()
      const outputs = [output(25)]
      const { h } = wocHarness(outputs, () => 'throttle', [])

      const pending = reviewUtxoOutputs(h.storage as any, auth, outputs, 'conclusive')
      await jest.advanceTimersByTimeAsync(4 * UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS)

      await expect(pending).resolves.toMatchObject({
        confirmedSpentOutputs: [],
        diagnostics: { checked: 1, confirmedSpent: 0, unknown: 1, released: 0 }
      })
      expect(h.storage.updateOutput).not.toHaveBeenCalled()
      expect(h.current.get(25).spendable).toBe(true)
    })

    test('a lookup past its review deadline stops and sends no more requests', async () => {
      jest.useFakeTimers()
      // A real keyless Services: WhatsOnChain retries, Services rounds and the shared public-rate gate.
      // WhatsOnChain is an explicit legacy selection.
      const services = new Services({
        ...Services.createDefaultOptions('main'),
        legacyExplorers: { whatsOnChain: true }
      })
      let requests = 0
      const httpClient: HttpClient = {
        async request<T>(): Promise<HttpClientResponse<T>> {
          requests++
          return rateLimited<T>()
        }
      }
      Object.defineProperty(services.whatsonchain, 'httpClient', { value: httpClient })
      const outputs = [output(26), output(27)]
      const h = harness(outputs, () => undefined)
      // The review uses the script lookup only for services without exact-outpoint queries.
      h.storage.getServices = () =>
        ({
          hashOutputScript: services.hashOutputScript.bind(services),
          getUtxoStatus: services.getUtxoStatus.bind(services)
        }) as any

      const pending = reviewUtxoOutputs(h.storage as any, auth, outputs)
      await jest.advanceTimersByTimeAsync(2 * UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS)
      await expect(pending).resolves.toMatchObject({ diagnostics: { checked: 2, unknown: 2, confirmedSpent: 0 } })

      const requestsAtSettle = requests
      expect(requestsAtSettle).toBeGreaterThan(0)
      await jest.advanceTimersByTimeAsync(60_000)
      expect(requests).toBe(requestsAtSettle)
    })
  })

  describe('with paid exact-outpoint operators', () => {
    const operator = (name: string, key: number, lastResort = false): PaidOutpointSource => ({
      name,
      url: `https://${name}.example/api/v1`,
      chain: 'main',
      identityKey: new PrivateKey(key).toPublicKey().toString(),
      lastResort
    })

    afterEach(() => {
      jest.useRealTimers()
      jest.restoreAllMocks()
    })

    test('a paid lookup past the review deadline starts no later request or payment', async () => {
      jest.useFakeTimers()
      const sources = [operator('primary', 17), operator('recovery', 21, true)]
      const shared = new Services({ ...Services.createDefaultOptions('main'), paidOutpointSources: sources })
      const tipHeader = Array.from({ length: 80 }, () => 7)
      shared.getHeight = jest.fn(async () => 50)
      shared.getHeaderForHeight = jest.fn(async () => tipHeader)
      shared.getChainTracker = jest.fn(async () => ({
        currentHeight: async () => 50,
        isValidRootForHeight: async () => false
      }))

      const wire: string[] = []
      let release!: () => void
      const held = new Promise<void>(resolve => {
        release = resolve
      })
      jest.spyOn(AuthFetch, 'withPaymentAuthorization').mockImplementation(
        (payer, authorize, host) =>
          ({
            fetch: async (url: string) => {
              wire.push(String(host))
              // The operator answers only after the review deadline and ignores cancellation.
              await held
              const serverIdentityKey = sources.find(source => new URL(source.url).hostname === host)!.identityKey
              if (await authorize({ url, serverIdentityKey, satoshis: 1 }))
                await payer.createAction(
                  {
                    description: 'BRC-105 HTTP request payment',
                    outputs: [{ satoshis: 1, lockingScript: '51', outputDescription: 'query' }]
                  },
                  host
                )
              return new Response(null, { status: 402 })
            }
          }) as unknown as AuthFetch
      )
      const createAction = jest.fn(async () => ({}))
      const payer = { createAction, getNetwork: async () => ({ network: 'mainnet' }) } as unknown as WalletInterface
      const paid = shared.withOutpointPayments(payer, { maxSatoshisPerRequest: 3, maxSatoshisPerQuery: 7 })
      const outputs = [output(31)]
      const h = harness(outputs, () => undefined)
      h.storage.getServices = () => paid as any

      const pending = reviewUtxoOutputs(h.storage as any, auth, outputs)
      await jest.advanceTimersByTimeAsync(UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS)
      await expect(pending).resolves.toMatchObject({ diagnostics: { checked: 1, unknown: 1, confirmedSpent: 0 } })
      expect(wire).toEqual(['primary.example'])

      release()
      await jest.advanceTimersByTimeAsync(60_000)
      expect(wire).toEqual(['primary.example'])
      expect(createAction).not.toHaveBeenCalled()
    })

    test('a paid query past its own deadline starts no later request or payment', async () => {
      jest.useFakeTimers()
      const sources = [operator('primary', 17), operator('recovery', 21, true)]
      const shared = new Services({ ...Services.createDefaultOptions('main'), paidOutpointSources: sources })
      const tipHeader = Array.from({ length: 80 }, () => 7)
      shared.getHeight = jest.fn(async () => 50)
      shared.getHeaderForHeight = jest.fn(async () => tipHeader)
      shared.getChainTracker = jest.fn(async () => ({
        currentHeight: async () => 50,
        isValidRootForHeight: async () => false
      }))

      const wire: string[] = []
      let release!: () => void
      const held = new Promise<void>(resolve => {
        release = resolve
      })
      jest.spyOn(AuthFetch, 'withPaymentAuthorization').mockImplementation(
        (payer, authorize, host) =>
          ({
            fetch: async (url: string) => {
              wire.push(String(host))
              // The operator answers only after the review deadline and ignores cancellation.
              await held
              const serverIdentityKey = sources.find(source => new URL(source.url).hostname === host)!.identityKey
              if (await authorize({ url, serverIdentityKey, satoshis: 1 }))
                await payer.createAction(
                  {
                    description: 'BRC-105 HTTP request payment',
                    outputs: [{ satoshis: 1, lockingScript: '51', outputDescription: 'query' }]
                  },
                  host
                )
              return new Response(null, { status: 402 })
            }
          }) as unknown as AuthFetch
      )
      const createAction = jest.fn(async () => ({}))
      const payer = { createAction, getNetwork: async () => ({ network: 'mainnet' }) } as unknown as WalletInterface
      const paid = shared.withOutpointPayments(payer, { maxSatoshisPerRequest: 3, maxSatoshisPerQuery: 7 })
      const pending = paid.getOutpointStatuses!([{ txid: output(32).txid, vout: 0 }])
      await jest.advanceTimersByTimeAsync(10_000)
      await expect(pending).resolves.toMatchObject([{ status: 'unknown' }])
      const requestsAtSettle = [...wire]

      release()
      await jest.advanceTimersByTimeAsync(60_000)
      expect(wire).toEqual(requestsAtSettle)
      expect(createAction).not.toHaveBeenCalled()
    })
  })
})
