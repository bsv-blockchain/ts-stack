import { reusableCancellationSuffix } from '../src/profiles/index.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import { createAuthMiddleware } from '@bsv/auth-express-middleware'
import {
  LockingScript,
  UnlockingScript,
  PrivateKey,
  ProtoWallet,
  Transaction,
  Utils,
  type WalletInterface
} from '@bsv/sdk'
import {
  encodeCode,
  outpoint,
  registrationScript,
  readRegistration,
  type EpicMap
} from '../src/core/index.js'
import { profileId } from '../src/profiles/terms.js'
import { EpicWalletClient, EpicCheckoutClient, newEpicAttempt } from '../src/wallet/index.js'
import { SqliteEpicStore } from '../src/wallet/sqlite.js'
import { EpicCheckout, epicMiddleware } from '../src/server/index.js'
import { SqliteAttemptStore } from '../src/server/sqlite.js'

test('an expired disclosure is renewed in the same attempt, with a fresh nonce and separate consent', async t => {
  const subject = new ProtoWallet(PrivateKey.fromRandom()) as WalletInterface
  const merchant = new ProtoWallet(PrivateKey.fromRandom()) as WalletInterface
  const key = (await merchant.getPublicKey({ identityKey: true })).publicKey,
    verifier = Uint8Array.from(Utils.toArray(key, 'hex'))
  const url = 'https://renewal.example/epic',
    id = '22'.repeat(32),
    profile = profileId('bsv-pay'),
    chain = new Uint8Array(32)
  const payload = { c: outpoint(id, 0), p: { profile, url, payee: verifier } }
  const tx = new Transaction(
    1,
    [{ sourceTXID: id, sourceOutputIndex: 0, unlockingScript: new UnlockingScript() }],
    [
      {
        satoshis: 1,
        lockingScript: LockingScript.fromBinary(
          Array.from(registrationScript(payload, reusableCancellationSuffix(verifier, payload.c)))
        )
      }
    ],
    0
  )
  const code = encodeCode(readRegistration(tx).digest, 'epic-unsafe'),
    local = new SqliteEpicStore(':memory:'),
    store = new SqliteAttemptStore(':memory:')
  t.after(() => {
    local.close()
    store.close()
  })
  let clock = 100,
    n = 0
  const shown: number[] = []
  const payment = new EpicCheckout({
    store,
    scheme: 'epic-unsafe',
    chain,
    now: () => clock,
    beforeReserve: async ({ attempt, code, prior, payer }) => {
      if (prior && Number(prior.expires) > clock) return 'allow'
      return {
        op: 'policy',
        profile,
        code,
        attempt,
        challenge: new Uint8Array(32).fill(++n),
        subject: Uint8Array.from(Utils.toArray(payer, 'hex')),
        verifier,
        requirements: [{ type: chain, fields: ['license'] }],
        certifiers: [verifier],
        policyId: chain,
        purpose: 'Age check',
        retention: 'One day',
        expires: clock + 30
      }
    },
    backend: {
      resolve: async () => ({
        profile,
        registration: tx.id('hex') + '.0',
        asset: 'bsv',
        option: false,
        mode: 'direct'
      }),
      authorize: async () => assert.fail('no invoice marker'),
      preflight: async () => assert.fail('no frames submitted'),
      publishOrRecover: async () => assert.fail('no submission')
    }
  })
  const app = express()
  app.use(
    createAuthMiddleware({ wallet: merchant, captureRawBody: true, allowUnauthenticated: false })
  )
  app.post('/epic', epicMiddleware(payment))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const transport: typeof fetch = async (input, init) => {
    const u = new URL(String(input))
    assert.equal(u.origin, 'https://renewal.example')
    return fetch('http://127.0.0.1:' + addr.port + u.pathname, init)
  }
  const client = await EpicWalletClient.connect({
    wallet: subject,
    store: local,
    chain: { genesis: '00'.repeat(32), branch: 'test' },
    resolve: async () => tx,
    verify: async () => {},
    publish: async () => assert.fail('no publication')
  })
  const checkout = new EpicCheckoutClient(
      client,
      transport,
      async () => assert.fail('no signing'),
      () => clock
    ),
    attempt = newEpicAttempt()
  const disclosure = {
    verifier,
    present: async (policy: EpicMap) => {
      const nonce = (policy.challenge as Uint8Array)[0]
      shown.push(nonce)
      if (nonce === 1) throw Error('interrupted first consent')
      return { state: 'verified', challenge: policy.challenge }
    }
  }
  const policy = {
    disclosure,
    amount: '100',
    asset: 'bsv',
    maxFee: 10,
    approveRoute: async () => {},
    approve: async () => assert.fail('expired disclosure cannot sign'),
    funding: {
      chainTracker: { isValidRootForHeight: async () => false, currentHeight: async () => 0 },
      verifyCandidate: async () => {},
      verifyUnminedAnchor: async () => false
    }
  }
  const invalidTimeout = new EpicCheckoutClient(
    client,
    transport,
    async () => assert.fail('no signing'),
    () => clock,
    { responseTimeoutMs: 0 }
  )
  await assert.rejects(invalidTimeout.prepare(code, profile, 'direct', policy), /endpoint timeout/)
  await assert.rejects(
    checkout.prepare(code, profile, 'direct', policy, attempt),
    /interrupted first consent/
  )
  clock = 140
  await checkout.resumePrepare(code, attempt, disclosure)
  assert.deepEqual(shown, [1, 2])
  const events = []
  for await (const e of client.journal.forAttempt(code, attempt)) events.push(e)
  assert.equal(events.at(-1)?.kind, 'prepared')
  assert.equal((events[events.length - 1].detail.response as EpicMap).until, 170)
  clock = 170
  await assert.rejects(checkout.sign(code, attempt, policy), /current disclosure grant/)
})
