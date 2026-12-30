import assert from 'node:assert/strict'
import test from 'node:test'
import { PrivateKey, ProtoWallet, type WalletInterface } from '@bsv/sdk'
import { WERR_INSUFFICIENT_FUNDS } from '@bsv/sdk/wallet'
import { EpicWalletClient, newEpicAttempt, WalletInvoiceIssuer } from '../src/wallet/index.js'
import { SqliteEpicStore } from '../src/wallet/sqlite.js'

const shortfall = () => new WERR_INSUFFICIENT_FUNDS(479, 299)
const attempt = newEpicAttempt()
const stream = 'anchor:' + attempt

function fixture(t: test.TestContext, createAction: WalletInterface['createAction']) {
  const store = new SqliteEpicStore(':memory:')
  t.after(() => store.close())
  const wallet = new ProtoWallet(PrivateKey.fromRandom()) as WalletInterface
  const counts = { drafts: 0, signatures: 0 }
  wallet.createAction = async (args, originator) => {
    counts.drafts++
    assert.equal(args.options?.signAndProcess, false)
    return createAction(args, originator)
  }
  wallet.signAction = async () => {
    counts.signatures++
    throw Error('unexpected signature')
  }
  const connect = () =>
    EpicWalletClient.connect({
      wallet,
      store,
      chain: { genesis: '00'.repeat(32), branch: 'fixture' },
      async resolve() {
        throw Error('unexpected resolution')
      },
      async verify() {
        throw Error('unexpected verification')
      },
      async publish() {
        throw Error('unexpected publication')
      }
    })
  return { counts, connect }
}

test('durable draft refusal allows a single competing retry and rejects reentry', async t => {
  let reenter = false
  const { counts, connect } = fixture(t, async () => {
    if (reenter) {
      await assert.rejects((await connect()).createAnchor(attempt), /reconciliation/)
      throw {
        code: 'WERR_INSUFFICIENT_FUNDS',
        moreSatoshisNeeded: -2,
        totalSatoshisNeeded: Infinity
      }
    }
    throw shortfall()
  })
  const original = await connect()
  await assert.rejects(original.createAnchor(attempt), shortfall())
  const other = await connect()
  const [first, declined] = await other.journal.page(stream)
  assert.equal(first.kind, 'signing')
  assert.equal(declined.kind, 'declined')
  assert.deepEqual(
    { ...declined.detail },
    {
      operation: 'unsigned-draft',
      reason: 'WERR_INSUFFICIENT_FUNDS',
      request: first.detail.request,
      moreSatoshisNeeded: 299,
      totalSatoshisNeeded: 479
    }
  )
  reenter = true
  const competing = await Promise.allSettled([
    original.createAnchor(attempt),
    other.createAnchor(attempt)
  ])
  assert.ok(competing.every(r => r.status === 'rejected'))
  const events = await original.journal.page(stream)
  assert.deepEqual(
    events.map(e => e.kind),
    ['signing', 'declined', 'signing', 'declined']
  )
  assert.equal(events[3].detail.moreSatoshisNeeded, undefined)
  assert.equal(events[3].detail.totalSatoshisNeeded, undefined)
  assert.deepEqual(counts, { drafts: 2, signatures: 0 })
})

test('legacy or interrupted signing and stale retry markers stay closed', async t => {
  const { counts, connect } = fixture(t, async () => {
    throw shortfall()
  })
  const client = await connect()
  const prior = newEpicAttempt()
  await client.journal.append('anchor:' + prior, 0, {
    kind: 'signing',
    attempt: prior,
    detail: {},
    time: 0
  })
  await assert.rejects(client.createAnchor(prior), /reconciliation/)
  await assert.rejects(client.createAnchor(attempt), shortfall())
  const [, refused] = await client.journal.page(stream)
  // Another worker takes the claim and exits before the wallet responds.
  await client.journal.transition(
    stream,
    attempt,
    ['declined'],
    {
      kind: 'signing',
      detail: { operation: 'retry-draft', request: refused.detail.request },
      time: 1
    },
    refused.revision
  )
  await assert.rejects((await connect()).createAnchor(attempt), /reconciliation/)
  assert.deepEqual(counts, { drafts: 1, signatures: 0 })
})

test('ambiguous failures including errors with possible action results cannot be retried', async t => {
  const errors = [
    Error('WERR_INSUFFICIENT_FUNDS'),
    { code: 7 },
    Error('response lost'),
    ...['tx', 'txid', 'reference', 'signableTransaction', 'sendWithResults', 'noSendChange'].map(
      key => ({ name: 'WERR_INSUFFICIENT_FUNDS', [key]: null })
    )
  ]
  const { counts, connect } = fixture(t, async () => {
    throw errors[counts.drafts - 1]
  })
  const client = await connect()
  for (const failure of errors) {
    const id = newEpicAttempt()
    await assert.rejects(client.createAnchor(id), err => err === failure)
    await assert.rejects(client.createAnchor(id), /reconciliation/)
  }
  assert.deepEqual(counts, { drafts: errors.length, signatures: 0 })
})

test('invoice retry still requires authorization and the original payer', async t => {
  const { counts, connect } = fixture(t, async () => {
    throw shortfall()
  })
  const client = await connect()
  const request = new Uint8Array(32).fill(5)
  const payer = new Uint8Array(33).fill(2)
  const issuer = (scheme: 'epic' | 'epic-unsafe') =>
    new WalletInvoiceIssuer(
      client,
      scheme,
      async () => Math.floor(Date.now() / 1000) + 500,
      async () => undefined
    )
  await assert.rejects(issuer('epic-unsafe').reserve(request, payer), shortfall())
  await assert.rejects(issuer('epic').reserve(request, payer), /reservation scope/)
  await assert.rejects(
    issuer('epic-unsafe').reserve(request, payer.slice(1)),
    /changed order principal/
  )
  assert.deepEqual(counts, { drafts: 1, signatures: 0 })
})
