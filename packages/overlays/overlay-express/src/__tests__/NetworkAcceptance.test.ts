import type { Broadcaster, Transaction } from '@bsv/sdk'
import { ArcadeProvider } from '../ArcadeProvider.js'
import {
  classifyBroadcastFailures,
  definitiveRejection,
  hasNetworkAcceptance
} from '../NetworkAcceptance.js'
import { ProviderChainBroadcaster } from '../ProviderChainBroadcaster.js'

const txid = 'ab'.repeat(32)
const tx = { id: () => txid, toHexEF: () => 'abcd' } as unknown as Transaction
const accepted = { txid, txStatus: 'SEEN_ON_NETWORK' }
const intake = { txid, txStatus: 'RECEIVED' }

function strict(...responses: Array<Record<string, unknown> | number>) {
  const fetcher = jest.fn(async () => {
    const body = responses.shift()
    if (body === undefined) throw new Error('unexpected repeat')
    if (typeof body === 'number') return new Response('failed', { status: body })
    return new Response(JSON.stringify(body), { status: 202 })
  })
  const provider = new ArcadeProvider('https://arcade.example', {
    requireNetworkAcceptance: true,
    fetch: fetcher
  })
  return { provider, fetcher }
}

it.each([
  'RECEIVED',
  'STORED',
  'STUMP_PROCESSING',
  'SENT_TO_NETWORK',
  'ANNOUNCED_TO_NETWORK',
  'PENDING_RETRY'
])('checks %s once without sending again', async txStatus => {
  const { provider, fetcher } = strict({ txid, txStatus }, intake)
  await expect(provider.broadcast(tx)).resolves.toMatchObject({
    status: 'error',
    code: 'ERR_NETWORK_ACCEPTANCE_PENDING',
    txid,
    more: { terminal: false }
  })
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(fetcher).toHaveBeenNthCalledWith(
    1,
    'https://arcade.example/tx',
    expect.objectContaining({ method: 'POST' })
  )
  expect(fetcher).toHaveBeenNthCalledWith(
    2,
    'https://arcade.example/tx/' + txid,
    expect.objectContaining({ method: 'GET' })
  )
})

it.each(['ACCEPTED_BY_NETWORK', 'SEEN_ON_NETWORK', 'SEEN_MULTIPLE_NODES', 'MINED', 'IMMUTABLE'])(
  'accepts the matching network observation %s immediately or on read',
  async txStatus => {
    const verdict = { txid, txStatus, status: 202 }
    const direct = strict(verdict)
    await expect(direct.provider.broadcast(tx)).resolves.toMatchObject({ status: 'success', txid })
    expect(direct.fetcher).toHaveBeenCalledTimes(1)
    await expect(strict(intake, verdict).provider.broadcast(tx)).resolves.toMatchObject({
      status: 'success',
      txid
    })
  }
)

it('preserves receipt compatibility unless enabled and rejects invalid configuration', async () => {
  const provider = new ArcadeProvider('https://arcade.example', {
    fetch: async () => new Response(JSON.stringify(intake), { status: 202 })
  })
  await expect(provider.broadcast(tx)).resolves.toMatchObject({ status: 'success' })
  expect(
    () => new ArcadeProvider('https://arcade.example', { requireNetworkAcceptance: 'true' as any })
  ).toThrow()
})

it('never infers a matching acceptance from missing, contradictory or failed observations', async () => {
  for (const body of [
    { txStatus: 'MINED' },
    { ...accepted, status: 466 },
    { ...accepted, status: '200' },
    { ...accepted, competingTxs: ['cd'.repeat(32)] },
    { ...accepted, txid: 'cd'.repeat(32) }
  ]) {
    await expect(strict(body).provider.broadcast(tx)).resolves.toMatchObject({ status: 'error' })
    await expect(strict(intake, body).provider.broadcast(tx)).resolves.toMatchObject({
      status: 'error'
    })
  }
  for (const status of [400, 404, 500]) {
    await expect(strict(intake, status).provider.broadcast(tx)).resolves.toMatchObject({
      status: 'error',
      more: { terminal: false }
    })
  }
})

it('stops on a rejected original, and only allows a fallback with a network verdict', async () => {
  const fetcher = jest.fn(async () => new Response(JSON.stringify(intake), { status: 202 }))
  const fallback = new ArcadeProvider('https://arc.example/v1', {
    fetch: fetcher,
    requireNetworkAcceptance: true
  })
  const chain = (primary: Broadcaster) =>
    classifyBroadcastFailures(
      new ProviderChainBroadcaster([
        { name: 'Arcade', broadcaster: primary },
        { name: 'ARC', broadcaster: fallback }
      ])
    )
  const rejected = strict(intake, { txid, txStatus: 'REJECTED', status: 466 })
  await expect(chain(rejected.provider).broadcast(tx)).resolves.toMatchObject({
    status: 'error',
    more: { submitCode: 'broadcast-refused' }
  })
  expect(fetcher).not.toHaveBeenCalled()
  await expect(chain(strict(intake, intake).provider).broadcast(tx)).resolves.toMatchObject({
    status: 'error',
    more: { submitCode: 'broadcast-unavailable' }
  })
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify(accepted)))
  await expect(chain(strict(intake, 503).provider).broadcast(tx)).resolves.toMatchObject({
    status: 'success',
    txid
  })
  expect(fetcher).toHaveBeenLastCalledWith(
    'https://arc.example/v1/tx',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ rawTx: 'abcd' })
    })
  )
})

it.each(['REJECTED', 'DOUBLE_SPEND_ATTEMPTED', '460'])(
  'preserves a terminal ARC %s without provider-specific metadata',
  async code => {
    const broadcaster: Broadcaster = {
      broadcast: async () => ({ status: 'error', code, description: 'declined', txid })
    }
    const chain = new ProviderChainBroadcaster([{ name: 'ARC', broadcaster }])
    await expect(classifyBroadcastFailures(chain).broadcast(tx)).resolves.toMatchObject({
      status: 'error',
      more: { submitCode: 'broadcast-refused' }
    })
  }
)

it('requires durable rejection evidence for the exact transaction', async () => {
  const rejected = { txid, txStatus: 'REJECTED' }
  for (const body of [
    400,
    { txStatus: 'REJECTED', status: 466 },
    rejected,
    { ...rejected, status: 476 },
    { ...rejected, status: 471, competingTxs: ['cd'.repeat(32), 'CD'.repeat(32)] },
    { ...rejected, status: '466' },
    { ...rejected, status: 461, extraInfo: 'not final' },
    { ...rejected, status: 466, extraInfo: 'no network verdict' },
    { ...rejected, status: 471, extraInfo: 'parent rejected' },
    { ...rejected, status: 466, competingTxs: [txid] },
    { ...rejected, status: 471, extraInfo: 'non-final transaction' }
  ]) {
    await expect(strict(body).provider.broadcast(tx)).resolves.toMatchObject({
      status: 'error',
      txid,
      code: 'ERR_NETWORK_ACCEPTANCE_PENDING',
      more: { terminal: false }
    })
  }
  await expect(
    strict({ ...accepted, competingTxs: null }).provider.broadcast(tx)
  ).resolves.toMatchObject({
    status: 'success',
    txid
  })
  for (const status of [466, 471]) {
    await expect(strict({ ...rejected, status }).provider.broadcast(tx)).resolves.toMatchObject({
      status: 'error',
      txid,
      more: { terminal: true }
    })
  }
})

it('shares one deadline across intake, lookup and response body', async () => {
  const late = new ReadableStream({
    start(controller) {
      setTimeout(() => {
        controller.enqueue(new TextEncoder().encode(JSON.stringify(accepted)))
        controller.close()
      }, 100)
    }
  })
  const provider = new ArcadeProvider('https://arc.example/v1', {
    fetch: async (_, init) =>
      init?.method === 'POST' ? new Response(JSON.stringify(intake)) : new Response(late),
    requireNetworkAcceptance: true,
    requestTimeoutMs: 20
  })
  await expect(provider.broadcast(tx)).resolves.toMatchObject({
    status: 'error',
    txid,
    code: 'ERR_NETWORK_ACCEPTANCE_PENDING'
  })
})

it.each([400, 466, 500])(
  'treats HTTP %i consistently on submission and status lookup',
  async status => {
    for (const lookup of [false, true]) {
      const rejection = { txid, txStatus: 'REJECTED', status: 466 }
      const provider = new ArcadeProvider('https://arc.example/v1', {
        requireNetworkAcceptance: true,
        fetch: async (_, init) =>
          lookup && init?.method === 'POST'
            ? new Response(JSON.stringify(intake), { status: 202 })
            : new Response(JSON.stringify(rejection), { status })
      })
      const fallback = strict(accepted)
      const chain = classifyBroadcastFailures(
        new ProviderChainBroadcaster([
          { name: 'ARC', broadcaster: provider },
          { name: 'other', broadcaster: fallback.provider }
        ])
      )
      const result = await chain.broadcast(tx)
      if (status === 500) {
        expect(result.status).toBe('success')
        expect(fallback.fetcher).toHaveBeenCalledTimes(1)
      } else {
        expect(result).toMatchObject({ status: 'error', more: { submitCode: 'broadcast-refused' } })
        expect(fallback.fetcher).not.toHaveBeenCalled()
      }
    }
  }
)

it('does not evict on malformed callback evidence or a conflicting copy of the original', () => {
  const competitor = 'cd'.repeat(32)
  const rejection = { txid, txStatus: 'REJECTED', status: 466 }
  for (const competingTxs of [
    { txid: competitor },
    Array(101).fill(competitor),
    [undefined],
    ['invalid'],
    [competitor, competitor.toUpperCase()],
    [txid.toUpperCase()]
  ]) {
    expect(definitiveRejection({ ...rejection, competingTxs })).toBe(false)
  }
  for (const status of [99, 600, 466.5, '466']) {
    expect(definitiveRejection({ ...rejection, status })).toBe(false)
  }
  expect(definitiveRejection({ ...rejection, txid: undefined })).toBe(false)
  expect(definitiveRejection({ ...rejection, txid: 'bad' })).toBe(false)
  expect(definitiveRejection({ ...rejection, extraInfo: 1 as unknown as string })).toBe(false)
  expect(definitiveRejection({ txid, txStatus: 'REJECTED', competingTxs: [competitor] })).toBe(true)
  expect(definitiveRejection({ txid, txStatus: 'SEEN_IN_ORPHAN_MEMPOOL' })).toBe(true)
  expect(definitiveRejection({ ...rejection, competingTxs: null })).toBe(true)
  expect(definitiveRejection({ ...rejection, competingTxs: [] })).toBe(true)
})

it('accepts a network state only with compatible status evidence', () => {
  expect(hasNetworkAcceptance('MINED', undefined)).toBe(true)
  expect(hasNetworkAcceptance('MINED', 200, [])).toBe(true)
  for (const status of [null, '200', 200.5, 199, 300]) {
    expect(hasNetworkAcceptance('MINED', status)).toBe(false)
  }
  expect(hasNetworkAcceptance('MINED', 200, ['cd'.repeat(32)])).toBe(false)
  expect(hasNetworkAcceptance(undefined, 200)).toBe(false)
})

it('keeps a transport outage distinct from a refusal when provider metadata is absent', async () => {
  const provider: Broadcaster = {
    broadcast: async () => ({ status: 'error', code: '503', description: 'Unavailable' })
  }
  await expect(classifyBroadcastFailures(provider).broadcast(tx)).resolves.toMatchObject({
    status: 'error',
    more: { submitCode: 'broadcast-unavailable' }
  })
})
