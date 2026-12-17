import test from 'node:test'
import assert from 'node:assert/strict'
import { PrivateKey } from '@bsv/sdk'
import { encodeCanonical, decodeCanonical, isMap, type EpicMap } from '../src/core/index.js'
import { profileId } from '../src/profiles/index.js'
import { digest, hex } from '../src/protocol/invoices.js'
import { EpicCheckout, EpicServiceRouter, type CheckoutBackend } from '../src/server/index.js'
import { SqliteAttemptStore } from '../src/server/sqlite.js'
const key = (n: number) =>
  Uint8Array.from(Buffer.from(new PrivateKey(n).toPublicKey().toString(), 'hex'))
const filled = (n: number, b: number) => new Uint8Array(n).fill(b)
const code = filled(20, 1),
  attempt = filled(32, 2),
  profile = profileId('bsv-pay'),
  payer = hex(key(2))
const policy: EpicMap = {
  op: 'policy',
  code,
  attempt,
  profile,
  challenge: filled(32, 3),
  subject: key(2),
  verifier: key(3),
  requirements: [{ type: filled(32, 4), fields: ['name'] }],
  certifiers: [key(4)],
  policyId: filled(32, 5),
  purpose: 'Verify name',
  retention: 'Session only',
  expires: 2000000000
}
const backend: CheckoutBackend = {
  resolve: async () => ({
    registration: 'marker:0',
    profile,
    asset: 'bsv',
    option: false,
    mode: 'direct'
  }),
  authorize: async () => {
    throw Error('unexpected')
  },
  preflight: async () => {
    throw Error('unexpected')
  },
  publishOrRecover: async () => 'pending'
}
test('independent BRC vector and idempotent policy-gated checkout with no early reservation', async () => {
  const store = new SqliteAttemptStore(':memory:')
  try {
    let allowed = false,
      offered = policy
    const service = new EpicCheckout({
      chain: filled(32, 9),
      scheme: 'epic-unsafe',
      store,
      backend,
      now: () => 100,
      beforeReserve: async ({ prior, session }) => {
        assert.equal(session, 'authenticated-session')
        if (allowed) {
          assert.ok(prior)
          return 'allow'
        }
        return offered
      }
    })
    const prepare = { op: 'prepare', amount: '19', code, attempt },
      status = { op: 'status', code, attempt }
    const send = (m: EpicMap) => service.process(payer, m, 'authenticated-session')
    const waiting = await send(prepare),
      encoded = encodeCanonical(waiting)
    assert.equal(encoded.length, 570)
    assert.equal(
      hex(digest(encoded)),
      'c1ff73f39f2c280095e4a67c269b34b56e16c75f6bdea2004ca791844f636edb'
    )
    assert.deepEqual(encodeCanonical(await send(status)), encoded)
    assert.deepEqual(encodeCanonical(await send(prepare)), encoded)
    assert.equal((await send({ ...prepare, amount: '20' })).reason, 'attempt-conflict')
    offered = { ...policy, attempt: filled(32, 4) }
    await assert.rejects(send(prepare))
    offered = policy
    assert.equal(
      (await send({ op: 'submit', code, attempt, delivery: new Uint8Array() })).reason,
      'inactive'
    )
    allowed = true
    const ready = await send(prepare)
    assert.equal(ready.rev, 2)
    assert.equal(ready.state, 'ready')
    assert.deepEqual(encodeCanonical(await send(prepare)), encodeCanonical(ready))
  } finally {
    store.close()
  }
})
test('authenticated dispatcher selects by durable code for status including spent swaps', async () => {
  const service = (kind: string) => ({
    async processBytes(peer: string) {
      return encodeCanonical({ kind, peer })
    }
  })
  const router = new EpicServiceRouter({
    checkout: service('checkout'),
    swap: service('swap'),
    viewer: service('view'),
    isSwap: async () => true
  })
  for (const [request, kind] of [
    [{ op: 'status', code, attempt }, 'swap'],
    [{ op: 'invoice-view', role: 'facilitator' }, 'view'],
    [{ op: 'owner-next', code }, 'swap'],
    [{ op: 'collect', code, cursor: null }, 'checkout']
  ] as const) {
    const result = decodeCanonical(await router.processBytes(payer, encodeCanonical(request)))
    assert.ok(isMap(result))
    assert.equal(result.kind, kind)
    assert.equal(result.peer, payer)
  }
  await assert.rejects(
    router.processBytes(payer, encodeCanonical({ op: 'policy-poll', code, attempt, profile }))
  )
})

test('renewal and publication stay inside the verified challenge deadline', async () => {
  const store = new SqliteAttemptStore(':memory:')
  let now = 100,
    allow = false,
    canPublish = true
  let challenge: EpicMap = { ...policy, expires: 102 }
  const service = new EpicCheckout({
    chain: filled(32, 9),
    scheme: 'epic-unsafe',
    store,
    backend: {
      ...backend,
      preflight: async () => ({ txid: filled(32, 9), vout: 0 }),
      publishOrRecover: async p => {
        assert.ok(canPublish && !p.reconcileOnly && now < p.until)
        return 'accepted'
      }
    },
    now: () => now,
    beforeReserve: async () => (allow ? 'allow' : challenge)
  })
  const prepare = { op: 'prepare', code, attempt, amount: '11' },
    signed = { op: 'submit', code, attempt, delivery: filled(1, 4) }
  try {
    assert.equal((await service.process(payer, prepare)).rev, 1)
    now = 102
    allow = true
    assert.equal((await service.process(payer, prepare)).reason, 'inactive')
    allow = false
    challenge = { ...policy, expires: 107, challenge: filled(32, 8) }
    assert.equal((await service.process(payer, prepare)).rev, 2)
    allow = true
    const ready = await service.process(payer, prepare)
    assert.equal(ready.rev, 3)
    assert.equal(ready.until, 107)
    allow = false
    canPublish = false
    assert.equal((await service.process(payer, signed)).reason, 'inactive')
    allow = true
    now = 107
    assert.equal((await service.process(payer, signed)).reason, 'inactive')
    assert.equal((await service.process(payer, { op: 'status', code, attempt })).state, 'closed')
  } finally {
    store.close()
  }
})
