import { WERR_INSUFFICIENT_FUNDS } from '@bsv/sdk/wallet'
import { fixtureCertification } from './fixture-certification.js'
import { createPlatformEpicFetch } from '../src/protocol/transport.js'
import test from 'node:test'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import { createAuthMiddleware } from '@bsv/auth-express-middleware'
import { EpicCheckout, EpicReceiverBackend, epicMiddleware } from '../src/server/index.js'
import { SqliteAttemptStore } from '../src/server/sqlite.js'
import {
  MerklePath,
  Hash,
  LockingScript,
  PrivateKey,
  ProtoWallet,
  Transaction,
  UnlockingScript,
  Utils,
  type WalletInterface
} from '@bsv/sdk'
import {
  encryptMetadata,
  MockServices,
  Setup,
  StorageKnex,
  WalletStorageManager,
  Wallet,
  ScriptTemplateBRC29
} from '@bsv/wallet-toolbox'
import {
  IndexedDbEpicStore,
  EpicActivityJournal,
  EpicWalletClient,
  buildProtectedPayment,
  newEpicAttempt,
  recoverSignedPayment,
  paymentDelivery,
  signChainPayment,
  publishChainPayment,
  WalletInvoiceIssuer,
  EpicCheckoutClient,
  walletColorFunding
} from '../src/wallet/index.js'
import { SqliteEpicStore } from '../src/wallet/sqlite.js'
import {
  decodeCanonical,
  encodeCanonical,
  encodeCode,
  payloadDigest,
  isMap,
  outpoint,
  minimalPush
} from '../src/core/index.js'
import { profileId, reusableCancellationSuffix } from '../src/profiles/index.js'
import { createSealedOptions, deriveInvoiceKeys, freshInvoiceId } from '../src/protocol/invoices.js'
import { fixedInvoiceOutputs } from '../src/advanced/fixed-invoice.js'
import { OneColor } from '@bsv/templates'
import {
  assetBasket,
  colorProtocolID,
  COLOR_KEY_ID,
  ISSUE,
  readTokenOutput
} from '@bsv/color-permission-module'
import 'fake-indexeddb/auto'

// Wallet Toolbox currently exposes its CommonJS SDK types. Cross the module-format boundary with canonical bytes.
const cjs: typeof import('@bsv/sdk', { with: { 'resolution-mode': 'require' } }) = createRequire(
  import.meta.url
)('@bsv/sdk')

test('browser and server journals encrypt revisions, isolate principals and resolve competing claims', async () => {
  for (const store of [await IndexedDbEpicStore.open(), new SqliteEpicStore(':memory:')]) {
    try {
      const wallet = new ProtoWallet(PrivateKey.fromRandom()) as WalletInterface
      const a = new EpicActivityJournal(store, wallet, 'wallet-a')
      const b = new EpicActivityJournal(store, wallet, 'wallet-b')
      const attempt = newEpicAttempt()
      const record = { kind: 'signed' as const, time: Date.now(), detail: { private: 'secret' } }
      const claims = await Promise.allSettled([
        a.transition('code', attempt, [undefined], record),
        a.transition('code', attempt, [undefined], record)
      ])
      assert.equal(claims.filter(r => r.status === 'fulfilled').length, 1)
      assert.deepEqual(await b.page('code'), [])
      assert.equal((await a.page('code'))[0].detail.private, 'secret')
      const index = Utils.toHex(
        (
          await wallet.createHmac({
            protocolID: [2, 'epic local journal index'],
            keyID: 'wallet-a',
            counterparty: 'self',
            data: Array.from(new TextEncoder().encode(JSON.stringify(['code', null])))
          })
        ).hmac
      )
      const raw = (await store.read(index, 0, 1))[0]
      assert.equal(Buffer.from(raw).includes('secret'), false)
      assert.deepEqual(
        await new EpicActivityJournal(
          store,
          new ProtoWallet(PrivateKey.fromRandom()) as WalletInterface,
          'wallet-a'
        ).page('code'),
        []
      )
      assert.equal(await store.append(index, 0, raw), false)
    } finally {
      store.close()
    }
  }
})

test(
  'real BRC-100 wallet issues a registration, saves its independent basket reference, and constructs a BRC-29 payment for another identity',
  { timeout: 120_000 },
  async () => {
    const chainDb = Setup.createSQLiteKnex(':memory:'),
      db = Setup.createSQLiteKnex(':memory:')
    const store = new SqliteEpicStore(':memory:')
    const services = new MockServices(chainDb)
    const keyDeriver = new cjs.CachedKeyDeriver(cjs.PrivateKey.fromRandom())
    const merchantDb = Setup.createSQLiteKnex(':memory:')
    const receiptStore = new SqliteAttemptStore(':memory:')
    let http: ReturnType<ReturnType<typeof express>['listen']> | undefined
    let wallet: Wallet | undefined, payee: Wallet | undefined
    try {
      await services.initialize()
      // The mock miner rejects an already consumed input even on an exact rebroadcast.
      // Model an idempotent processor for the native recipient wallet's second submission.
      const post = services.postBeef.bind(services)
      services.postBeef = async (beef, ids) => {
        const results = []
        for (const id of ids) {
          const known = await services.storage.getTransaction(id)
          if (known && cjs.Transaction.fromBinary(Array.from(known.rawTx)).id('hex') === id) {
            results.push({
              name: 'fixture',
              status: 'success' as const,
              txidResults: [{ txid: id, status: 'success' as const }]
            })
          } else results.push(...(await post(beef, [id])))
        }
        return results
      }
      for (let i = 0; i < 105; i++) await services.mineBlock()
      const provider = new StorageKnex({
        chain: 'mock',
        knex: db,
        commissionSatoshis: 0,
        feeModel: { model: 'sat/kb', value: 1 }
      })
      await provider.migrate('epic_wallet', Utils.toHex(Array(33).fill(42)))
      const storage = new WalletStorageManager(keyDeriver.identityKey, provider)
      await storage.makeAvailable()
      storage.setServices(services)
      wallet = new Wallet({ chain: 'mock', keyDeriver, storage, services })
      const registrationAttempt = newEpicAttempt()
      const unfunded = await EpicWalletClient.connect({
        wallet,
        store,
        chain: { genesis: '00'.repeat(32), branch: 'mockchain' },
        async resolve() {
          throw Error('unexpected resolution')
        },
        async verify() {},
        async publish() {
          throw Error('unexpected publication')
        }
      })
      await assert.rejects(unfunded.createAnchor(registrationAttempt), {
        name: 'WERR_INSUFFICIENT_FUNDS'
      })
      const [coin] = await chainDb('mockchain_utxos')
        .where({ isCoinbase: true, spentByTxid: null })
        .orderBy('blockHeight', 'asc')
        .limit(1)
      const row = await services.storage.getTransaction(coin.txid)
      const source = Transaction.fromBinary(Array.from(row!.rawTx))
      source.merklePath = MerklePath.fromBinary(
        (await services.getMerklePath(coin.txid)).merklePath!.toBinary()
      )
      const prefix = Utils.toBase64(Array(16).fill(21)),
        suffix = Utils.toBase64(Array(16).fill(22))
      const template = new ScriptTemplateBRC29({
        derivationPrefix: prefix,
        derivationSuffix: suffix,
        keyDeriver
      })
      const keys = wallet.getClientChangeKeyPair()
      const initial = new Transaction(
        1,
        [
          {
            sourceTransaction: source,
            sourceOutputIndex: 0,
            sequence: 0xffffffff,
            unlockingScript: new UnlockingScript()
          }
        ],
        [
          {
            satoshis: 1000000,
            lockingScript: LockingScript.fromHex(
              template.lock(keys.privateKey, keys.publicKey).toHex()
            )
          }
        ],
        0
      )
      const seed = cjs.Beef.fromBinary(initial.toBEEF())
      assert.equal((await services.postBeef(seed, [initial.id('hex')]))[0].status, 'success')
      await services.mineBlock()
      initial.merklePath = MerklePath.fromBinary(
        (await services.getMerklePath(initial.id('hex'))).merklePath!.toBinary()
      )
      await wallet.internalizeAction({
        tx: initial.toAtomicBEEF(),
        description: 'Fund EPIC test wallet',
        outputs: [
          {
            protocol: 'wallet payment',
            outputIndex: 0,
            paymentRemittance: {
              derivationPrefix: prefix,
              derivationSuffix: suffix,
              senderIdentityKey: wallet.identityKey
            }
          }
        ]
      })
      const payeeKeys = new cjs.CachedKeyDeriver(cjs.PrivateKey.fromRandom())
      const merchantProvider = new StorageKnex({
        chain: 'mock',
        knex: merchantDb,
        commissionSatoshis: 0,
        feeModel: { model: 'sat/kb', value: 1 }
      })
      await merchantProvider.migrate('epic_merchant', Utils.toHex(Array(33).fill(33)))
      const merchantStorage = new WalletStorageManager(payeeKeys.identityKey, merchantProvider)
      await merchantStorage.makeAvailable()
      merchantStorage.setServices(services)
      payee = new Wallet({
        chain: 'mock',
        keyDeriver: payeeKeys,
        storage: merchantStorage,
        services
      })
      const payeePublic = (await payee.getPublicKey({ identityKey: true })).publicKey
      let published: Transaction | undefined
      let grant = true
      const profiles = [
        'bsv-pay',
        'bsv-invoice',
        '1color-invoice',
        'fixed-key-invoice',
        'legacy-address',
        'intrinsic-tip'
      ] as const
      const walletScopes = profiles.flatMap(name =>
        ['issuer', 'payer', 'subject'].flatMap(role =>
          ['direct', 'onchain', 'sealed', 'facilitated', 'public', 'disclosure'].map(mode => ({
            profile: profileId(name),
            role,
            mode
          }))
        )
      )
      const expectedBeneficiary = {
        identityKey: payeePublic,
        displayName: 'Isolated merchant',
        origins: ['https://pay.example']
      }
      const client = await EpicWalletClient.connect({
        wallet,
        store,
        certification: fixtureCertification(walletScopes, () => grant),
        chain: { genesis: '00'.repeat(32), branch: 'mockchain' },
        async resolve() {
          assert.ok(published)
          return published
        },
        async verify() {},
        async publish(tx) {
          const txid = tx.id('hex')
          const beef = cjs.Beef.fromBinary(tx.toBEEF())
          for (const i of tx.inputs)
            beef.mergeBeef(
              await services.getBeefForTxid(i.sourceTXID ?? i.sourceTransaction!.id('hex'))
            )
          const response = (await services.postBeef(beef, [txid]))[0]
          assert.equal(
            response.status,
            'success',
            response.error?.message ?? JSON.stringify(response)
          )
          published = tx
          return { txid }
        }
      })
      const anchor = await client.createAnchor(registrationAttempt)
      assert.equal(
        (await unfunded.createAnchor(registrationAttempt)).tx.id('hex'),
        anchor.tx.id('hex')
      )
      assert.deepEqual(
        (await client.journal.page('anchor:' + registrationAttempt)).map(e => e.kind),
        ['signing', 'declined', 'signing', 'signed']
      )
      await services.mineBlock()
      const payload = {
        c: outpoint(anchor.tx.id('hex'), 0),
        p: {
          profile: profileId('bsv-pay'),
          url: 'https://pay.example/',
          payee: Uint8Array.from(Utils.toArray(payeePublic, 'hex'))
        }
      }
      const plan = {
        scheme: 'epic' as const,
        payload,
        suffix: reusableCancellationSuffix(payload.p.payee, payload.c),
        inputs: [anchor]
      }
      const code = encodeCode(payloadDigest(encodeCanonical(payload)), 'epic')
      const draft = wallet.createAction.bind(wallet)
      const sign = wallet.signAction.bind(wallet)
      let registrationDrafts = 0,
        signatures = 0
      wallet.createAction = async (args, originator) => {
        assert.equal(args.options?.signAndProcess, false)
        if (++registrationDrafts <= 2) throw new WERR_INSUFFICIENT_FUNDS(11, 3)
        return draft(args, originator)
      }
      for (let i = 0; i < 2; i++) {
        await assert.rejects(client.issue(plan, registrationAttempt), {
          name: 'WERR_INSUFFICIENT_FUNDS'
        })
        const history = await client.issuanceHistory(code)
        // Existing consumers interpret the second lifecycle event as a signed transaction.
        assert.deepEqual(
          history.map(e => e.kind),
          ['signing']
        )
        let latest
        for await (const event of client.journal.forAttempt(code, registrationAttempt))
          latest = event
        assert.equal(latest?.kind, 'declined')
        assert.equal(latest.detail.moreSatoshisNeeded, 3)
        assert.equal(latest.revision, 2 * (i + 1))
      }
      await assert.rejects(client.issue(plan, newEpicAttempt()), /existing EPIC issuance/)
      await assert.rejects(
        client.issue(
          { ...plan, inputs: [{ ...anchor, unlockingScriptLength: 75 }] },
          registrationAttempt
        ),
        /changed issuance request/
      )
      const changed = { ...payload, p: { ...payload.p, url: 'https://other.example/' } }
      await assert.rejects(
        client.issue({ ...plan, payload: changed }, registrationAttempt),
        /changed issuance request/
      )
      const additional = { satoshis: 2, lockingScript: '51', outputDescription: 'Extra output' }
      await assert.rejects(
        client.issue({ ...plan, outputs: [additional] }, registrationAttempt),
        /changed issuance request/
      )
      grant = false
      await assert.rejects(client.issue(plan, registrationAttempt), /certification required/)
      grant = true
      assert.equal(registrationDrafts, 2)
      // A real signature succeeded, then the response was lost. Even a typed shortfall here
      // cannot reopen the draft. Only the exact original transaction may be reconciled.
      let original: Transaction | undefined
      wallet.signAction = async (args, originator) => {
        signatures++
        const result = await sign(args, originator)
        original = Transaction.fromAtomicBEEF(result.tx!)
        throw new WERR_INSUFFICIENT_FUNDS(11, 3)
      }
      await assert.rejects(client.issue(plan, registrationAttempt), {
        name: 'WERR_INSUFFICIENT_FUNDS'
      })
      await assert.rejects(client.issue(plan, registrationAttempt), /existing EPIC issuance/)
      assert.equal(registrationDrafts, 3)
      assert.equal(signatures, 1)
      wallet.signAction = sign
      wallet.createAction = draft
      assert.ok(original)
      const tx = original
      assert.equal((await client.issuanceHistory(code)).length, 1)
      await client.recordIssued(code, registrationAttempt, tx)
      assert.deepEqual(
        (await client.issuanceHistory(code)).map(e => e.kind),
        ['signing', 'signed']
      )
      assert.equal(await client.publishIssued(code), tx.id('hex'))
      const beforeRetry = await db('transactions').count({ n: '*' }).first()
      assert.equal(await client.publishIssued(code), tx.id('hex'))
      assert.deepEqual(await db('transactions').count({ n: '*' }).first(), beforeRetry)
      assert.equal((await client.basket.find(code))?.issuerTxid, tx.id('hex'))
      assert.equal((await client.basket.page()).references[0]?.code, code)
      const attempt = newEpicAttempt()
      await services.mineBlock()
      const result = await buildProtectedPayment(client, code, profileId('bsv-pay'), 'direct', {
        amount: '100',
        asset: 'bsv',
        expectedBeneficiary,
        attempt,
        until: Math.floor(Date.now() / 1000) + 250,
        maxFee: 10000,
        funding: {
          chainTracker: services.tracker,
          verifyCandidate: async () => {},
          verifyUnminedAnchor: async () => true
        },
        approve: async p => {
          assert.equal(p.beneficiary, payeePublic)
        }
      })
      const rem = result.receipt.paymentRemittance as {
        derivationPrefix: string
        derivationSuffix: string
      }
      const child = await payee.getPublicKey({
        protocolID: [2, '3241645161d8'],
        keyID: rem.derivationPrefix + ' ' + rem.derivationSuffix,
        counterparty: client.identityKey,
        forSelf: true
      })
      assert.equal(
        result.tx.outputs[0].lockingScript.toHex(),
        LockingScript.fromHex(
          '76a914' + Utils.toHex(Hash.hash160(Utils.toArray(child.publicKey, 'hex'))) + '88ac'
        ).toHex()
      )
      assert.equal(result.tx.outputs[0].satoshis, 100)
      assert.equal(
        (await recoverSignedPayment(client, code, attempt, result.tx)).tx.id('hex'),
        result.tx.id('hex')
      )
      const rootPolicy = async (txid: string) => {
        const root = await db('transactions').where({ txid }).first()
        assert.equal(root.noSendExpiryMode, 'timestamp')
        return {
          network: 'testnet' as const,
          anchor: root.noSendExpiryAnchorTxid + '.' + root.noSendExpiryAnchorVout,
          deadline: root.noSendExpiryValue
        }
      }
      grant = false
      await assert.rejects(paymentDelivery(client, result, rootPolicy), /certification/)
      assert.equal(await client.publishIssued(code, true), tx.id('hex'))
      grant = true
      const delivery = await paymentDelivery(client, result, rootPolicy)
      const body = decodeCanonical(delivery)
      assert.ok(
        isMap(body) &&
          body.beef instanceof Uint8Array &&
          Array.isArray(body.lifecycles) &&
          body.lifecycles.length === 1
      )

      const registration = published!.id('hex') + '.0'
      const receiver = new EpicReceiverBackend({
        wallet: payee,
        chain: services.tracker,
        lifecycleNetwork: 'testnet',
        resolveTerms: async () => ({
          profile: profileId('bsv-pay'),
          registration,
          mode: 'direct',
          asset: 'bsv',
          option: false,
          beneficiary: payeePublic
        }),
        assertActive: async () => {
          const o = await services.storage.getUtxo(registration.slice(0, 64), 0)
          assert.ok(o && !o.spentByTxid)
        },
        assertFinal: async tx => {
          assert.equal(tx.lockTime, 0)
        },
        spend: async (id, vout) => {
          const u = await services.storage.getUtxo(id, vout)
          return !u ? 'unknown' : u.spentByTxid ? { spender: u.spentByTxid } : 'unspent'
        },
        processor: {
          status: async id =>
            (await services.storage.getTransaction(id)) ? { accepted: id } : 'absent',
          publish: async subject => {
            const id = subject.id('hex'),
              response = (await services.postBeef(cjs.Beef.fromBinary(subject.toBEEF()), [id]))[0]
            assert.equal(
              response.status,
              'success',
              response.error?.message ?? 'processor refused payment'
            )
            return { accepted: id }
          }
        },
        registrationSpend: async () => false,
        review: async (_, fee) => assert.ok(fee <= 10000n)
      })
      let publicationError: unknown
      const publishReceiver = receiver.publishOrRecover.bind(receiver)
      receiver.publishOrRecover = async claim => {
        try {
          return await publishReceiver(claim)
        } catch (error) {
          publicationError = error
          throw error
        }
      }
      const verifiedChallenges = new Set<string>()
      const service = new EpicCheckout({
        beforeReserve: async ({ code, attempt, terms, payer, prior }) => {
          if (prior && verifiedChallenges.has(Utils.toHex(Array.from(attempt)))) return 'allow'
          return (
            prior ?? {
              op: 'policy',
              code,
              attempt,
              profile: terms.profile,
              subject: Uint8Array.from(Utils.toArray(payer, 'hex')),
              verifier: Uint8Array.from(Utils.toArray(payeePublic, 'hex')),
              challenge: freshInvoiceId(),
              requirements: [{ type: new Uint8Array(32).fill(1), fields: ['name'] }],
              certifiers: [Uint8Array.from(Utils.toArray(payeePublic, 'hex'))],
              policyId: new Uint8Array(32).fill(3),
              purpose: 'Check customer name',
              retention: 'One day',
              expires: Math.floor(Date.now() / 1000) + 120
            }
          )
        },
        branch: 'mockchain',
        scheme: 'epic',
        chain: new Uint8Array(32),
        gate: fixtureCertification([
          { profile: profileId('bsv-pay'), role: 'receiver', mode: 'direct' }
        ]),
        store: receiptStore,
        backend: receiver
      })
      const app = express()
      app.use(
        createAuthMiddleware({ wallet: payee, captureRawBody: true, allowUnauthenticated: false })
      )
      app.post('/', epicMiddleware(service))
      http = app.listen(0, '127.0.0.1')
      await once(http, 'listening')
      const addr = http.address()
      assert.ok(addr && typeof addr === 'object')
      const testTransport: typeof fetch = async (input, init) => {
        const route = new URL(String(input))
        assert.equal(route.origin, 'https://pay.example')
        return fetch('http://127.0.0.1:' + addr.port + route.pathname, init)
      }
      const cashier = new EpicCheckoutClient(
        client,
        createPlatformEpicFetch({
          async resolve() {
            return ['93.184.216.34']
          },
          async connect(url, [address], init) {
            return { address, response: await testTransport(url, init) }
          }
        }),
        rootPolicy
      )
      const nativePolicy = {
        amount: '125',
        asset: 'bsv',
        expectedBeneficiary,
        maxFee: 10000,
        approveRoute: async () => {},
        approve: async () => {},
        funding: {
          chainTracker: services.tracker,
          getMerklePath: async (id: string) => {
            const row = await services.storage.getTransaction(id)
            if (!row?.blockHeight) return undefined
            return MerklePath.fromBinary((await services.getMerklePath(id)).merklePath!.toBinary())
          },
          verifyCandidate: async () => {},
          verifyUnminedAnchor: async (parent: Transaction) =>
            Boolean(await services.storage.getTransaction(parent.id('hex')))
        }
      }
      const declinedAttempt = newEpicAttempt()
      await assert.rejects(
        cashier.prepare(
          code,
          profileId('bsv-pay'),
          'direct',
          {
            ...nativePolicy,
            disclosure: {
              verifier: Uint8Array.from(Utils.toArray(payeePublic, 'hex')),
              present: async challenge => ({ challenge: challenge.challenge, state: 'declined' })
            }
          },
          declinedAttempt
        ),
        /disclosure declined/
      )
      await assert.rejects(cashier.sign(code, declinedAttempt, nativePolicy), /not prepared/)
      const mismatch = newEpicAttempt()
      await assert.rejects(
        cashier.prepare(
          code,
          profileId('bsv-pay'),
          'direct',
          {
            ...nativePolicy,
            disclosure: {
              verifier: Uint8Array.from(Utils.toArray(client.identityKey, 'hex')),
              present: async () => {
                throw Error('wrong verifier invoked')
              }
            }
          },
          mismatch
        ),
        /approved disclosure verifier/
      )
      const authorizedPolicy = {
        ...nativePolicy,
        disclosure: {
          verifier: Uint8Array.from(Utils.toArray(payeePublic, 'hex')),
          present: async (challenge: import('../src/core/index.js').EpicMap) => {
            assert.equal(challenge.purpose, 'Check customer name')
            verifiedChallenges.add(Utils.toHex(Array.from(challenge.attempt as Uint8Array)))
            return { state: 'verified', challenge: challenge.challenge }
          }
        }
      }
      const online = await cashier.prepare(code, profileId('bsv-pay'), 'direct', authorizedPolicy)
      await cashier.sign(code, online, nativePolicy)
      const paid = await cashier.reconcile(code, online, 'submit')
      assert.equal(
        paid.state,
        'accepted',
        publicationError instanceof Error
          ? (publicationError.stack ?? publicationError.message)
          : String(publicationError)
      )
      grant = false
      assert.deepEqual(await cashier.reconcile(code, online, 'status'), paid)
      await assert.rejects(cashier.reconcile(code, online, 'submit'), /certification/)
      grant = true
      assert.equal(
        (
          await merchantDb('transactions')
            .where({ txid: Utils.toHex(Array.from(paid.txid as Uint8Array)) })
            .first()
        ).status,
        'unproven'
      )
      assert.ok(isMap(body.lifecycles[0]) && typeof body.lifecycles[0].signature === 'string')
      const portable = Uint8Array.from(Utils.toArray(body.lifecycles[0].signature, 'hex'))
      assert.deepEqual(
        await paymentDelivery(client, result, async id => ({
          ...(await rootPolicy(id)),
          signature: portable
        })),
        delivery
      )
      const resolver = published!
      const fixed = {
        verifyCandidate: async () => {},
        verifyUnminedAnchor: async () => true,
        chainTracker: services.tracker
      }
      await assert.rejects(
        buildProtectedPayment(client, code, profileId('bsv-pay'), 'direct', {
          amount: '100',
          asset: 'bsv',
          expectedBeneficiary,
          attempt,
          until: Math.floor(Date.now() / 1000) + 250,
          maxFee: 10000,
          funding: fixed,
          approve: async () => {
            throw Error('duplicate approval')
          }
        }),
        /reconciliation/
      )
      await client.basket.forget(code)
      assert.equal(await client.basket.find(code), undefined)
      assert.equal(resolver.id('hex'), tx.id('hex'))

      const sourcePayer = Uint8Array.from(Utils.toArray(payeePublic, 'hex'))
      const request = freshInvoiceId(),
        q = freshInvoiceId(),
        expires = Math.floor(Date.now() / 1000) + 600
      const invoiceIssuer = new WalletInvoiceIssuer(
        client,
        'epic',
        async () => expires,
        async () => undefined,
        (['bsv-invoice', '1color-invoice'] as const).map(name => ({
          profile: profileId(name),
          mode: 'direct' as const,
          visibility: 'sealed' as const
        }))
      )
      const reservation = await invoiceIssuer.reserve(request, sourcePayer)
      assert.deepEqual(await invoiceIssuer.reserve(request, sourcePayer), reservation)
      await services.mineBlock()
      const invoiceKeys = await deriveInvoiceKeys(wallet, q, sourcePayer, 'payee')
      const context = { ...invoiceKeys, c: reservation.c, chain: new Uint8Array(32), q }
      const merchant = Uint8Array.from(Utils.toArray(client.identityKey, 'hex'))
      const invoiceTerms = {
        profile: profileId('bsv-invoice'),
        url: 'https://invoice.example/',
        payee: merchant,
        payer: sourcePayer,
        amount: '101',
        expires,
        ...invoiceKeys
      }
      const view = () =>
        Uint8Array.from(Utils.toArray(PrivateKey.fromRandom().toPublicKey().toString(), 'hex'))
      const alternative = {
        ...invoiceTerms,
        profile: profileId('1color-invoice'),
        asset: 'dc'.repeat(32) + '_0'
      }
      const sealed = await createSealedOptions(wallet, context, [invoiceTerms, alternative], {
        payer: view(),
        merchant: view()
      })
      const invoicePayload = {
        c: context.c,
        p: {
          profile: sealed.map(option => option.profile),
          options: sealed.map(({ profile: _profile, ...option }) => option)
        }
      }
      wallet.createAction = async () => {
        throw new WERR_INSUFFICIENT_FUNDS(50, 10)
      }
      await assert.rejects(
        invoiceIssuer.issueOrRecover(request, invoicePayload, context, expires),
        { name: 'WERR_INSUFFICIENT_FUNDS' }
      )
      assert.equal(
        await invoiceIssuer.issueOrRecover(request, invoicePayload, context, expires, true),
        undefined
      )
      wallet.createAction = draft
      const invoice = await invoiceIssuer.issueOrRecover(request, invoicePayload, context, expires)
      assert.ok(invoice)
      grant = false
      assert.equal(
        await invoiceIssuer.issueOrRecover(request, invoicePayload, context, expires, true),
        invoice
      )
      grant = true
      assert.equal((await client.basket.find(invoice))?.profile, profileId('bsv-invoice'))
      await services.mineBlock()
      await client.remember(invoice, profileId('1color-invoice'))
      assert.equal((await client.basket.find(invoice))?.profile, profileId('1color-invoice'))
      const cancel = {
        kind: 'cancel-invoice',
        q,
        payer: sourcePayer,
        profile: profileId('bsv-invoice')
      } as const
      const canceled = await signChainPayment(client, invoice, cancel, {
        maxFee: 10000,
        approve: async () => {}
      })
      assert.equal(
        canceled.tx.inputs.find(i => i.sourceTXID === published!.id('hex'))?.unlockingScript
          ?.chunks[0].op,
        0
      )
      assert.equal(
        await publishChainPayment(client, invoice, canceled.attempt, cancel, async () => false),
        canceled.tx.id('hex')
      )
      await services.mineBlock()
      const covenantAnchor = await client.createAnchor(newEpicAttempt())
      await services.mineBlock()
      const fixedPayload = {
        c: outpoint(covenantAnchor.tx.id('hex'), 0),
        p: { profile: profileId('fixed-key-invoice'), amount: '207', key: sourcePayer }
      }
      const encoded = encodeCanonical(fixedPayload)
      const covenantScript = fixedInvoiceOutputs(encoded)[0].lockingScript.toUint8Array()
      const fixedRegistration = await client.issue({
        payload: fixedPayload,
        suffix: covenantScript.slice(minimalPush(encoded).length + 1),
        inputs: [covenantAnchor]
      })
      await client.publishIssued(fixedRegistration.code)
      const fixedPlan = { kind: 'fixed-invoice' } as const
      const settlement = await signChainPayment(client, fixedRegistration.code, fixedPlan, {
        maxFee: 10000,
        approve: async () => {}
      })
      assert.equal(settlement.tx.outputs[0].satoshis, 207)
      assert.equal(
        await publishChainPayment(
          client,
          fixedRegistration.code,
          settlement.attempt,
          fixedPlan,
          async () => false
        ),
        settlement.tx.id('hex')
      )
      await services.mineBlock()
      const legacyAnchor = await client.createAnchor(newEpicAttempt())
      await services.mineBlock()
      const address = PrivateKey.fromHex('1'.padStart(64, '0')).toPublicKey().toAddress()
      const legacy = await client.issue({
        payload: {
          c: outpoint(legacyAnchor.tx.id('hex'), 0),
          p: { profile: profileId('legacy-address'), address }
        },
        suffix: Uint8Array.from([33, ...sourcePayer, 172]),
        inputs: [legacyAnchor]
      })
      await client.publishIssued(legacy.code)
      let stage = 0
      const legacyPlan = { kind: 'legacy', satoshis: '105', stage: async () => stage } as const
      const legacyPayment = await signChainPayment(client, legacy.code, legacyPlan, {
        maxFee: 10000,
        approve: async () => {}
      })
      stage = 27
      await assert.rejects(
        publishChainPayment(
          client,
          legacy.code,
          legacyPayment.attempt,
          legacyPlan,
          async () => false
        ),
        /ineligible/
      )
      assert.equal(published!.id('hex'), legacy.tx.id('hex'))
      // Spend both forms of admitted value, with the original custody selector.
      for (const useDeployment of [true, false]) {
        const [free] = await chainDb('mockchain_utxos')
          .where({ isCoinbase: true, spentByTxid: null })
          .orderBy('blockHeight', 'asc')
          .limit(1)
        const parent = Transaction.fromBinary(
          Array.from((await services.storage.getTransaction(free.txid))!.rawTx)
        )
        parent.merklePath = MerklePath.fromBinary(
          (await services.getMerklePath(free.txid)).merklePath!.toBinary()
        )
        const seedKey = PrivateKey.fromRandom()
        const initialOwner = useDeployment
          ? (
              await wallet.getPublicKey({
                protocolID: colorProtocolID(ISSUE, prefix, suffix),
                keyID: COLOR_KEY_ID,
                counterparty: wallet.identityKey
              })
            ).publicKey
          : seedKey.toPublicKey().toString()
        const color = new OneColor()
        const deploy = new Transaction(
          1,
          [
            {
              sourceTransaction: parent,
              sourceOutputIndex: 0,
              unlockingScript: new UnlockingScript(),
              sequence: 0xffffffff
            }
          ],
          [
            {
              satoshis: 1,
              lockingScript: color.lock(
                null,
                100n,
                Hash.hash160(Utils.toArray(initialOwner, 'hex'))
              )
            }
          ],
          0
        )
        const mine = async (subject: Transaction) => {
          const id = subject.id('hex'),
            resp = (await services.postBeef(cjs.Beef.fromBinary(subject.toBEEF()), [id]))[0]
          assert.equal(resp.status, 'success', resp.error?.message ?? 'asset transaction refused')
          await services.mineBlock()
          subject.merklePath = MerklePath.fromBinary(
            (await services.getMerklePath(id)).merklePath!.toBinary()
          )
        }
        await mine(deploy)
        const asset = deploy.id('hex') + '_0'
        let token = deploy
        if (!useDeployment) {
          const remainder = await wallet.getPublicKey({
            protocolID: colorProtocolID(asset, prefix, suffix),
            keyID: COLOR_KEY_ID,
            counterparty: wallet.identityKey
          })
          token = new Transaction(
            1,
            [
              {
                sourceTransaction: deploy,
                sourceOutputIndex: 0,
                unlockingScriptTemplate: color.unlock(seedKey),
                sequence: 0xffffffff
              }
            ],
            [
              {
                satoshis: 1,
                lockingScript: color.lock(
                  asset,
                  100n,
                  Hash.hash160(Utils.toArray(remainder.publicKey, 'hex'))
                )
              }
            ],
            0
          )
          await token.sign()
          await mine(token)
        }
        const custody = JSON.stringify({
          version: 1,
          assetId: useDeployment ? ISSUE : asset,
          derivationPrefix: prefix,
          derivationSuffix: suffix,
          senderIdentityKey: wallet.identityKey
        })
        await wallet.internalizeAction({
          description: 'Receive native EPIC test tokens',
          tx: token.toAtomicBEEF(),
          outputs: [
            {
              outputIndex: 0,
              protocol: 'basket insertion',
              insertionRemittance: {
                basket: assetBasket(asset, 'value'),
                tags: ['p color ' + Utils.toHex(Array(32).fill(2))],
                customInstructions: useDeployment ? await encryptMetadata(wallet, custody) : custody
              }
            }
          ]
        })
        const tipAnchor = await client.createAnchor(newEpicAttempt())
        await services.mineBlock()
        const tip = await client.issue({
          scheme: 'epic',
          payload: {
            c: outpoint(tipAnchor.tx.id('hex'), 0),
            p: {
              profile: profileId('intrinsic-tip'),
              url: 'https://pay.example/',
              payee: sourcePayer,
              assets: ['bsv', asset]
            }
          },
          suffix: Uint8Array.of(0, 105),
          inputs: [tipAnchor]
        })
        await client.publishIssued(tip.code)
        const unavailable = walletColorFunding({
          wallet,
          walletHost: true,
          spendable: async () => false
        })
        await assert.rejects(unavailable(asset, 35n), /insufficient admitted/)
        let admitted = true
        const external = walletColorFunding({ wallet, spendable: async () => admitted })
        const plan = await external(asset, 35n)
        assert.equal(plan.inputs.length, 0)
        const proposed = new Transaction()
        proposed.addInput({ sourceTransaction: token, sourceOutputIndex: 0 })
        await plan.preflight(proposed)
        admitted = false
        await assert.rejects(plan.preflight(proposed), /unadmitted actual token/)
        const colorFunding = walletColorFunding({
          wallet,
          walletHost: true,
          spendable: async (selected, src, vout) => {
            const u = await services.storage.getUtxo(src.id('hex'), vout)
            return (
              selected === asset &&
              src.id('hex') === token.id('hex') &&
              vout === 0 &&
              Boolean(u && !u.spentByTxid)
            )
          }
        })
        const colored = await buildProtectedPayment(
          client,
          tip.code,
          profileId('intrinsic-tip'),
          'direct',
          {
            amount: '35',
            asset,
            expectedBeneficiary,
            attempt: newEpicAttempt(),
            until: Math.floor(Date.now() / 1000) + 180,
            maxFee: 10000,
            colorFunding,
            funding: nativePolicy.funding,
            approve: async review => {
              assert.equal(review.asset, asset)
            }
          }
        )
        assert.equal(
          readTokenOutput(colored.tx.outputs[0].lockingScript, {
            txid: colored.tx.id('hex'),
            vout: 0
          })?.amount,
          35n
        )
        assert.equal(
          readTokenOutput(colored.tx.outputs[1].lockingScript, {
            txid: colored.tx.id('hex'),
            vout: 1
          })?.amount,
          65n
        )
        assert.equal(await colored.tx.verify('scripts only'), true)
        await mine(colored.tx)
        const receipt = colored.receipt.insertionRemittance
        assert.ok(isMap(receipt) && typeof receipt.customInstructions === 'string')
        await payee.internalizeAction({
          description: 'Receive EPIC 1Color tip',
          tx: colored.tx.toAtomicBEEF(),
          outputs: [
            {
              protocol: 'basket insertion',
              outputIndex: 0,
              insertionRemittance: {
                basket: assetBasket(asset, 'value'),
                customInstructions: receipt.customInstructions
              }
            }
          ]
        })
        assert.equal(
          (await payee.listOutputs({ basket: assetBasket(asset, 'value') })).outputs[0].outpoint,
          colored.tx.id('hex') + '.0'
        )
      }
    } finally {
      http?.close()
      receiptStore.close()
      store.close()
      await payee?.destroy()
      await merchantDb.destroy()
      await wallet?.destroy()
      await db.destroy()
      await chainDb.destroy()
    }
  }
)
