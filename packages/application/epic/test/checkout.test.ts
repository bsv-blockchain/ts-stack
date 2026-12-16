import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import express from 'express'
import { createAuthMiddleware } from '@bsv/auth-express-middleware'
import { PrivateKey, ProtoWallet, type WalletInterface } from '@bsv/sdk'
import { encodeCanonical, MAX_BODY, type EpicMap } from '../src/core/index.js'
import { EpicEndpointClient, MEDIA, responseRevision } from '../src/protocol/index.js'
import { profileId } from '../src/profiles/index.js'
import {
  EpicCheckout,
  epicMiddleware,
  epicAuthTransportLimits,
  type CheckoutBackend
} from '../src/server/index.js'
import { SqliteAttemptStore } from '../src/server/sqlite.js'
const cryptoWallet = (n: number) => new ProtoWallet(new PrivateKey(n)) as unknown as WalletInterface
const wallet = cryptoWallet(2),
  merchant = cryptoWallet(3)
const identity = async (w: WalletInterface) =>
  (await w.getPublicKey({ identityKey: true })).publicKey
const code = new Uint8Array(20).fill(4),
  attempt = new Uint8Array(32).fill(7),
  chain = new Uint8Array(32).fill(2)
const prepare = { op: 'prepare', code, attempt, amount: '15' },
  delivery = Uint8Array.of(1, 2, 3),
  txid = new Uint8Array(32).fill(34)
test('mutually authenticated checkout binds payer and merchant, persists a claim through a lost response and reorg', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'epic-checkout-')),
    file = join(directory, 'checkout.sqlite'),
    secret = new Uint8Array(32).fill(25)
  let store = new SqliteAttemptStore(file, secret)
  t.after(() => {
    store.close()
    rmSync(directory, { force: true, recursive: true })
  })
  let accepted = false,
    now = 1000,
    publishes = 0,
    unknown = false
  const backend: CheckoutBackend = {
    async resolve() {
      return {
        registration: 'fixture:0',
        profile: profileId('bsv-pay'),
        asset: 'bsv',
        option: false,
        mode: 'direct'
      }
    },
    async authorize() {
      throw Error('unexpected invoice operation')
    },
    async preflight(terms, body, payer) {
      assert.equal(payer, await identity(wallet))
      assert.equal(terms.amount, '15')
      assert.equal(Buffer.from(body).toString('hex'), '010203')
      return { txid, vout: 1 }
    },
    async publishOrRecover({ reconcileOnly, until }) {
      if (unknown) return 'pending'
      if (!accepted && !reconcileOnly && now < until) {
        accepted = true
        publishes++
        throw Error('lost reply')
      }
      return accepted ? 'accepted' : 'pending'
    }
  }
  const service = () =>
    new EpicCheckout({ store, chain, scheme: 'epic-unsafe', backend, now: () => now })
  let checkout = service()
  const app = express()
  app.use(
    createAuthMiddleware({
      wallet: merchant,
      captureRawBody: true,
      allowUnauthenticated: false,
      transportLimits: { ...epicAuthTransportLimits }
    })
  )
  app.post('/epic', epicMiddleware({ processBytes: (p, r) => checkout.processBytes(p, r) }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  // Only this test maps the authenticated HTTPS fixture origin to a loopback test server.
  const local: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://merchant.example')
    return fetch('http://127.0.0.1:' + addr.port + url.pathname, init)
  }
  const url = 'https://merchant.example/epic',
    key = Uint8Array.from(Buffer.from(await identity(merchant), 'hex'))
  const client = new EpicEndpointClient(wallet, { url, key }, local)
  const ready = await client.exchange(prepare)
  assert.equal(ready.state, 'ready')
  assert.equal(ready.amount, '15')
  const payer = await identity(wallet)
  await assert.rejects(
    checkout.process(payer, { code, attempt, op: 'refund' }),
    /unsupported checkout operation/
  )
  await assert.rejects(
    checkout.process(payer, { code, attempt, op: ['status'] }),
    /unsupported checkout operation/
  )
  await assert.rejects(
    checkout.process(payer, { code, attempt, op: 'status', amount: '15' }),
    /unexpected normative field/
  )
  assert.equal(publishes, 0)
  assert.equal((await client.exchange({ ...prepare, amount: '19' })).reason, 'attempt-conflict')
  const status = { op: 'status', code, attempt },
    signed = { op: 'submit', code, attempt, delivery }
  const pending = await client.exchange(signed)
  assert.equal(pending.state, 'pending')
  assert.equal(publishes, 1)
  store.close()
  store = new SqliteAttemptStore(file, secret)
  checkout = service()
  now += 500
  const credited = await client.exchange(status)
  assert.equal(credited.state, 'accepted')
  assert.equal((await client.exchange(signed)).rev, credited.rev)
  assert.equal(publishes, 1)
  assert.equal(
    (await client.exchange({ ...signed, delivery: Uint8Array.of(4) })).reason,
    'attempt-conflict'
  )
  unknown = true
  const reorg = await client.exchange(status)
  assert.equal(reorg.state, 'pending')
  assert.ok(Number(reorg.rev) > Number(credited.rev))
  assert.equal(responseRevision(reorg, credited), reorg)
  assert.throws(() => responseRevision(credited, { ...credited, state: 'closed' }))
  const other = new EpicEndpointClient(cryptoWallet(8), { url, key }, local)
  assert.equal((await other.exchange(status)).reason, 'unknown-attempt')
  const impostor = new EpicEndpointClient(
    wallet,
    { url, key: Uint8Array.from(Buffer.from(await identity(cryptoWallet(8)), 'hex')) },
    local
  )
  await assert.rejects(impostor.exchange(prepare))
  assert.equal(Buffer.from(readFileSync(file)).includes(Buffer.from(await identity(wallet))), false)
  assert.throws(() => new SqliteAttemptStore(file, new Uint8Array(32).fill(5)))
})
test('addressed alternatives share one reservation and authorization across expiry', async () => {
  const store = new SqliteAttemptStore(':memory:')
  try {
    let now = 100
    const backend: CheckoutBackend = {
      resolve: async (_code, profile) => ({
        profile: profile!,
        asset: profile === profileId('bsv-invoice') ? 'bsv' : '1'.repeat(64) + '_0',
        amount: '15',
        expires: 1000,
        mode: 'direct',
        registration: 'marker:0',
        option: true
      }),
      authorize: async () => {},
      preflight: async () => ({ txid, vout: 0 }),
      publishOrRecover: async () => 'accepted'
    }
    const checkout = new EpicCheckout({
        chain,
        scheme: 'epic-unsafe',
        store,
        backend,
        now: () => now
      }),
      payer = await identity(wallet),
      profile = profileId('bsv-invoice')
    const m = { ...prepare, profile },
      other = {
        ...prepare,
        profile: profileId('1color-invoice'),
        attempt: new Uint8Array(32).fill(8)
      }
    const result = await Promise.all([checkout.process(payer, m), checkout.process(payer, other)])
    assert.deepEqual(result.map(r => r.state).sort(), ['error', 'ready'])
    const winner = result[0].state === 'ready' ? m : other,
      loser = winner === m ? other : m
    const auth = {
      op: 'authorize',
      code,
      attempt: winner.attempt,
      profile: winner.profile,
      tx: delivery,
      sources: delivery,
      receipt: {}
    }
    assert.equal((await checkout.process(payer, auth)).state, 'authorized')
    assert.equal(
      (await checkout.process(payer, { ...auth, tx: Uint8Array.of(9) })).reason,
      'attempt-conflict'
    )
    now += 301
    assert.equal((await checkout.process(payer, loser)).reason, 'invoice-busy')
    assert.equal(
      (
        await checkout.process(payer, {
          op: 'submit',
          code,
          attempt: winner.attempt,
          profile: winner.profile,
          delivery
        })
      ).reason,
      'inactive'
    )
    assert.equal(
      (
        await checkout.process(payer, {
          op: 'status',
          code,
          attempt: winner.attempt,
          profile: winner.profile
        })
      ).state,
      'authorized'
    )
  } finally {
    store.close()
  }
})
test('DAG-CBOR checkout bodies use application/octet-stream', () => {
  const request: EpicMap = { ...prepare }
  assert.equal(MEDIA, 'application/octet-stream')
  assert.ok(encodeCanonical(request).length > 32)
})

test('authenticated middleware admits bounded octet views and owns the admitted bytes', async () => {
  let admitted: Uint8Array | undefined
  const middleware = epicMiddleware({
    async processBytes(_peer, raw) {
      admitted = raw
      return raw
    }
  })
  const incoming = {
    method: 'POST',
    headers: { 'content-type': MEDIA },
    auth: { identityKey: await identity(merchant) }
  }
  let status = 0
  const reply = {
    status(code: number) {
      status = code
      return this
    },
    set() {
      return this
    },
    end() {}
  }
  for (const body of [
    'data',
    [1, 2],
    { length: 2 },
    new Uint16Array(1),
    new DataView(new ArrayBuffer(1))
  ]) {
    await middleware({ ...incoming, body }, reply)
    assert.equal(status, 400)
  }
  await middleware({ ...incoming, rawBody: new Uint8Array(MAX_BODY + 1) }, reply)
  assert.equal(status, 413)
  assert.equal(admitted, undefined)
  const captured = Buffer.from([0, 1, 2, 3]).subarray(1, 3)
  await middleware({ ...incoming, rawBody: captured, body: 'decoded by another middleware' }, reply)
  assert.equal(status, 200)
  captured.fill(0)
  assert.deepEqual(admitted, Uint8Array.of(1, 2))
})

test('authenticated endpoint timeouts reject invalid host timer ranges', async () => {
  const route = {
    url: 'https://size.example/echo',
    key: Uint8Array.from(Buffer.from(await identity(merchant), 'hex'))
  }
  for (const limit of [0, -1, 1.5, NaN, Infinity, 2_147_483_648]) {
    for (const field of ['requestTimeoutMs', 'responseTimeoutMs']) {
      assert.throws(
        () => new EpicEndpointClient(wallet, route, fetch, undefined, { [field]: limit }),
        /endpoint timeout/
      )
    }
  }
})

test('BRC-104 preserves a full 16,000,000-byte canonical request and response', async t => {
  const app = express()
  app.use(
    createAuthMiddleware({
      wallet: merchant,
      captureRawBody: true,
      allowUnauthenticated: false,
      transportLimits: {
        ...epicAuthTransportLimits,
        requestTimeoutMs: 120_000
      }
    })
  )
  app.post('/echo', epicMiddleware({ processBytes: async (_peer, raw) => raw }))
  app.post(
    '/slow',
    epicMiddleware({
      processBytes: async (_peer, raw) => {
        await delay(750)
        return raw
      }
    })
  )
  const server = app.listen(0, '127.0.0.1')
  // Both peers sign on the same event loop. A large signature can outlast the
  // handshake socket's idle timeout before its queued close event can run.
  server.maxRequestsPerSocket = 1
  let connections = 0
  server.on('connection', () => connections++)
  await once(server, 'listening')
  t.after(() => server[Symbol.asyncDispose]())
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const local: typeof fetch = async (input, init) =>
    fetch('http://127.0.0.1:' + addr.port + new URL(String(input)).pathname, init)
  const route = {
    url: 'https://size.example/echo',
    key: Uint8Array.from(Buffer.from(await identity(merchant), 'hex'))
  }
  const client = new EpicEndpointClient(wallet, route, local, undefined, {
    requestTimeoutMs: 120_000,
    responseTimeoutMs: 120_000
  })
  const overhead = encodeCanonical({ payload: new Uint8Array() }).length + 4
  const payload = new Uint8Array(MAX_BODY - overhead)
  payload[0] = 42
  payload[payload.length - 1] = 43
  const result = await client.exchangeBytes({ payload })
  assert.equal(result.length, MAX_BODY)
  assert.deepEqual(result, encodeCanonical({ payload }))
  await assert.rejects(client.exchangeBytes({ payload: new Uint8Array(payload.length + 1) }))
  assert.equal(connections, 2, 'one handshake connection and one authenticated exchange')
  const slowRoute = { ...route, url: 'https://size.example/slow' }
  for (const [timeouts, error] of [
    [
      { requestTimeoutMs: 10_000, responseTimeoutMs: 100 },
      /Timed out waiting for authenticated response/
    ],
    [{ requestTimeoutMs: 100, responseTimeoutMs: 10_000 }, /timed out after 100 milliseconds/]
  ] as const) {
    const slow = new EpicEndpointClient(wallet, slowRoute, local, undefined, timeouts)
    await assert.rejects(slow.exchangeBytes({ payload: Uint8Array.of(1) }), error)
  }
})
