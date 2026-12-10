import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import { createAuthMiddleware } from '@bsv/auth-express-middleware'
import {
  LockingScript,
  PrivateKey,
  ProtoWallet,
  Transaction,
  Utils,
  type WalletInterface
} from '@bsv/sdk'
import { encodeCode, outpoint, readRegistration, registrationScript } from '../src/core/index.js'
import { InvoiceIntroduction } from '../src/server/introduction.js'
import { SqliteAttemptStore } from '../src/server/sqlite.js'
import { epicMiddleware } from '../src/server/index.js'
import { invoiceSuffix, profileId } from '../src/profiles/terms.js'
import { EpicWalletClient, EpicInvoiceClient, newInvoiceRequest } from '../src/wallet/index.js'
import { SqliteEpicStore } from '../src/wallet/sqlite.js'

test('payer introduction survives restart, authenticates sealed terms, and requires exact public approval', async t => {
  const merchant = new ProtoWallet(PrivateKey.fromRandom()) as WalletInterface
  const payer = new ProtoWallet(PrivateKey.fromRandom()) as WalletInterface
  const identity = async (w: WalletInterface) =>
    Uint8Array.from(Utils.toArray((await w.getPublicKey({ identityKey: true })).publicKey, 'hex'))
  const key = await identity(merchant),
    chain = new Uint8Array(32)
  const serverStore = new SqliteAttemptStore(':memory:'),
    local = new SqliteEpicStore(':memory:')
  t.after(() => {
    serverStore.close()
    local.close()
  })
  const registrations = new Map<string, Transaction>()
  const deadline = Math.floor(Date.now() / 1000) + 200
  let publicForm = false,
    issued = 0
  const issuer = new InvoiceIntroduction(
    merchant,
    serverStore,
    {
      reserve: async req => ({ c: outpoint(Utils.toHex(Array.from(req)), 0), expires: deadline }),
      viewers: async () => ({
        merchant: Uint8Array.from(
          Utils.toArray(PrivateKey.fromRandom().toPublicKey().toString(), 'hex')
        )
      }),
      terms: async (ctx, customer) => ({
        public: publicForm,
        terms: [
          {
            profile: profileId('bsv-invoice'),
            payer: customer,
            payee: key,
            url: 'https://shop.example/invoice',
            expires: deadline,
            amount: '19',
            settleKey: ctx.settleKey,
            cancelKey: ctx.cancelKey
          }
        ]
      }),
      approvePermanentPublication: async () => true,
      issueOrRecover: async (req, payload, ctx) => {
        const tx = new Transaction(
          1,
          [{ sourceTXID: Utils.toHex(Array.from(req)), sourceOutputIndex: 0 }],
          [
            {
              satoshis: 1,
              lockingScript: LockingScript.fromBinary(
                Array.from(registrationScript(payload, invoiceSuffix(ctx.settleKey, ctx.cancelKey)))
              )
            }
          ],
          0
        )
        const code = encodeCode(readRegistration(tx).digest, 'epic-unsafe')
        registrations.set(code, tx)
        issued++
        return code
      }
    },
    chain,
    'epic-unsafe'
  )
  const app = express()
  app.use(
    createAuthMiddleware({ wallet: merchant, captureRawBody: true, allowUnauthenticated: false })
  )
  app.post('/invoice', epicMiddleware(issuer))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const transport: typeof fetch = async (input, init) => {
    const u = new URL(String(input))
    assert.equal(u.origin, 'https://shop.example')
    return fetch('http://127.0.0.1:' + addr.port + u.pathname, init)
  }
  const connect = async () =>
    await EpicWalletClient.connect({
      wallet: payer,
      store: local,
      chain: { genesis: '00'.repeat(32), branch: 'intro fixture' },
      resolve: async code => {
        const tx = registrations.get(code)
        assert.ok(tx)
        return tx
      },
      verify: async () => {},
      publish: async () => {
        throw Error('payer cannot issue')
      }
    })
  const client = new EpicInvoiceClient(await connect(), transport),
    order = {
      scheme: 'epic-unsafe',
      profile: profileId('bsv-invoice'),
      mode: 'direct',
      merchant: { url: 'https://shop.example/invoice', key }
    } as const
  const invalidTimeout = new EpicInvoiceClient(await connect(), transport, { requestTimeoutMs: 0 })
  await assert.rejects(invalidTimeout.get(newInvoiceRequest(), order), /endpoint timeout/)
  const sealed = newInvoiceRequest(),
    first = await client.get(sealed, order)
  assert.equal(first.state, 'ready')
  assert.deepEqual(
    await new EpicInvoiceClient(await connect(), transport).get(sealed, order),
    first
  )
  assert.equal(issued, 1)
  publicForm = true
  const published = newInvoiceRequest()
  await assert.rejects(client.get(published, order), /unapproved/)
  await assert.rejects(
    client.get(published, { ...order, approvePublic: async () => false }),
    /declined/
  )
  assert.equal(issued, 1)
  let reviewed = 0
  const final = await client.get(published, {
    ...order,
    approvePublic: async terms => {
      reviewed++
      assert.equal(terms[0].amount, '19')
      return true
    }
  })
  assert.equal(final.state, 'ready')
  assert.equal(reviewed, 1)
  assert.equal(issued, 2)
})
