import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  EpicSwapService,
  signSwapOwnerJob,
  storedSwapMaker,
  type SwapMode
} from '../src/server/swap.js'
import { SqliteAttemptStore } from '../src/server/sqlite.js'
import { digest } from '../src/protocol/invoices.js'
import { inboxId } from '../src/protocol/client.js'
import {
  BigNumber,
  ECDSA,
  MerklePath,
  PrivateKey,
  ProtoWallet,
  Transaction,
  UnlockingScript,
  type TransactionInput
} from '@bsv/sdk'
import {
  confirmedSwapParent,
  verifiedSwapEvidence,
  authorizeSwapFill,
  buildSwapPlan,
  countersignSwapFill,
  swapBalance,
  swapOutputs,
  validateSwap,
  verifyCompletedSwap,
  type FillFields,
  type MakerSwapPolicy,
  type SwapLeg
} from '../src/advanced/index.js'
import {
  URI,
  bytes,
  hash160,
  hash256,
  hex,
  input,
  outpoint,
  preimage,
  witness
} from '../src/advanced/bitcoin.js'
import {
  decodeCanonical,
  encodeCanonical,
  isMap,
  payloadDigest,
  type EpicMap
} from '../src/core/index.js'
const maker = new PrivateKey(2),
  taker = new PrivateKey(3)
const pub = (key: PrivateKey) => hex(key.toPublicKey().toString())
const owner = (k: PrivateKey) => hash160(pub(k))
const one = '11'.repeat(32) + '_0',
  two = '22'.repeat(32) + '_0'
function paymentReceipt(leg: SwapLeg, index: number, sender: PrivateKey): EpicMap {
  const r = { derivationPrefix: 'AQ==', derivationSuffix: 'Ag==' }
  if (leg.asset === 'bsv')
    return {
      outputIndex: index,
      protocol: 'wallet payment',
      paymentRemittance: { ...r, senderIdentityKey: pub(sender) }
    }
  return {
    outputIndex: index,
    protocol: 'basket insertion',
    insertionRemittance: {
      basket: 'p color ' + leg.asset.replace('_', 'v'),
      customInstructions: JSON.stringify({
        version: 1,
        assetId: leg.asset,
        ...r,
        senderIdentityKey: sender.toPublicKey().toString()
      })
    }
  }
}
function sign(tx: Transaction, n: number) {
  const k = n < 2 ? maker : taker,
    digest = hash256(preimage(tx, n)),
    sig = ECDSA.sign(new BigNumber(Array.from(digest)), k, true)
  const scoped = bytes(sig.toDER() as number[], [65])
  return Promise.resolve(n === 0 ? witness(scoped) : witness(scoped, pub(k)))
}
for (const [g, w, mode, fault] of [
  [one, 'bsv', 'direct', 'before-sign'],
  ['bsv', one, 'direct', 'after-sign'],
  [one, two, 'direct', 'none'],
  [one, two, 'facilitated', 'none'],
  [one, two, 'direct', 'partial-expiry'],
  [one, two, 'direct', 'held-expiry']
] as const)
  test(
    mode + ' two-party whole fill ' + g.slice(0, 3) + ' for ' + w.slice(0, 3) + ' / ' + fault,
    async () => {
      const give = { asset: g, units: 60n },
        want = { asset: w, units: 40n },
        money = { asset: 'bsv', units: 150n }
      const roots = new Map<number, string>()
      function anchored(tx: Transaction) {
        const height = roots.size + 1
        tx.merklePath = new MerklePath(height, [
          [
            { offset: 0, hash: '77'.repeat(32) },
            { offset: 1, hash: tx.id('hex'), txid: true }
          ]
        ])
        roots.set(height, tx.merklePath.computeRoot(tx.id('hex')))
        return tx
      }
      const previous = (id: string): TransactionInput => ({
        sourceTXID: id.repeat(32),
        sourceOutputIndex: 1,
        unlockingScript: new UnlockingScript(),
        sequence: 0xffffffff
      })
      const funding = anchored(
        new Transaction(
          1,
          [previous('33')],
          [
            swapBalance(money, owner(taker)),
            ...(w === 'bsv' ? [] : [swapBalance(want, owner(taker))])
          ],
          0
        )
      )
      const regInput = previous('44'),
        p: EpicMap = {
          profile: URI + 'swap-offer',
          url: 'https://example.org/checkout',
          payee: pub(maker),
          give: { asset: g, amount: '60' },
          want: { asset: w, amount: '40' }
        }
      const facilitator = pub(new PrivateKey(9)),
        chain = new Uint8Array(32)
      if (mode === 'facilitated') {
        p.facilitator = { key: facilitator }
        const signature = Uint8Array.from(
          (
            await new ProtoWallet(maker).createSignature({
              protocolID: [2, 'epic delivery route'],
              keyID: Buffer.from(outpoint(regInput)).toString('base64'),
              counterparty: 'anyone',
              data: Array.from(
                encodeCanonical(['EPIC delegation v1', chain, outpoint(regInput), p])
              )
            })
          ).signature
        )
        p.facilitator = { key: facilitator, sig: signature }
      }
      const payload = encodeCanonical({ c: outpoint(regInput), p }),
        issue = anchored(new Transaction(1, [regInput], swapOutputs(payload, owner(maker)), 0))
      const sender = (k: PrivateKey) => (mode === 'facilitated' ? new PrivateKey(1) : k)
      const giveReceipt = paymentReceipt(give, 0, sender(maker)),
        wantReceipt = paymentReceipt(want, 1, sender(taker))
      const tracker = {
        async currentHeight() {
          return roots.size
        },
        async isValidRootForHeight(r: string, h: number) {
          return roots.get(h) === r
        }
      }
      let live = true,
        admitted = true,
        now = 10
      const coinPolicy = {
        chain: tracker,
        async live() {
          assert.ok(live)
        },
        async eligible(i: TransactionInput, c: SwapLeg & { pkh: Uint8Array }) {
          const makerLot = i.sourceTXID === issue.id('hex'),
            leg = makerLot ? give : i.sourceOutputIndex === 0 ? money : want
          assert.equal(c.asset, leg.asset)
          assert.equal(c.units, leg.units)
          assert.deepEqual(c.pkh, owner(makerLot ? maker : taker))
        },
        async preflight() {
          assert.ok(admitted)
        }
      }
      const e = verifiedSwapEvidence(
        { maker: pub(maker), taker: pub(taker), mode, wallet: new ProtoWallet(taker) },
        coinPolicy
      )
      const a = {
        issuance: issue,
        code: payloadDigest(payload),
        giveReceipt,
        wantReceipt,
        until: 100,
        now,
        maximumFee: 10,
        evidence: e
      }
      const ins = funding.outputs.map((_, n) => input(funding, n)),
        change = swapBalance({ asset: 'bsv', units: w === 'bsv' ? 105n : 145n }, owner(taker))
      const tx = await buildSwapPlan(a, ins, [change]),
        f: FillFields = {
          code: a.code,
          chain: new Uint8Array(32),
          attempt: new Uint8Array(32).fill(4),
          maker: pub(maker),
          taker: pub(taker),
          giveReceipt,
          wantReceipt,
          until: 100,
          tx,
          sources: tx.inputs.map(i => Uint8Array.from(i.sourceTransaction!.toBEEF()))
        }
      let claim: Uint8Array | undefined,
        persisted: Uint8Array | undefined,
        failPublish = true
      const policy: MakerSwapPolicy = {
        now: () => now,
        async checkWireSizes() {},
        async reservation(q) {
          assert.equal(q.until, 100)
          assert.deepEqual(q.attempt, f.attempt)
        },
        provenParent: confirmedSwapParent(tracker),
        async claim(_f, raw) {
          if (claim) assert.deepEqual(raw, claim)
          claim = raw
        },
        async persist(_f, raw) {
          if (persisted) assert.deepEqual(raw, persisted)
          persisted = raw
        },
        async publish(_f, t, assets) {
          assert.deepEqual(t.toUint8Array(), persisted)
          assert.deepEqual(
            assets,
            [g, w].filter(id => id !== 'bsv')
          )
          if (failPublish) throw Error('network timeout')
        }
      }
      const signed = await authorizeSwapFill(f, policy, a, sign, new ProtoWallet(taker)),
        filled = { ...f, tx: signed.partial }
      const sig = signed.body.sig as Uint8Array
      await assert.rejects(
        countersignSwapFill({ ...filled, until: 99 }, sig, policy, a, sign, new ProtoWallet(maker))
      )
      await assert.rejects(
        countersignSwapFill(filled, sig, policy, a, sign, new ProtoWallet(taker))
      )
      await assert.rejects(
        countersignSwapFill(filled, sig, policy, a, sign, new ProtoWallet(maker)),
        /timeout/
      )
      assert.ok(persisted)
      failPublish = false
      const final = await countersignSwapFill(filled, sig, policy, a, sign, new ProtoWallet(maker))
      assert.deepEqual(final.toUint8Array(), persisted)
      verifyCompletedSwap(signed.partial, final)
      const wrong = new Transaction(1, tx.inputs, [tx.outputs[1], tx.outputs[0], change], 0)
      await assert.rejects(validateSwap({ ...a, tx: wrong }, 'construct'))
      await assert.rejects(
        buildSwapPlan(a, ins, [swapBalance({ asset: 'bsv', units: 100n }, owner(maker))])
      )
      admitted = false
      await assert.rejects(buildSwapPlan(a, ins, [change]))
      admitted = true
      live = false
      await assert.rejects(buildSwapPlan(a, ins, [change]))
      live = true
      now = 100
      await assert.rejects(
        countersignSwapFill(filled, sig, policy, a, sign, new ProtoWallet(maker)),
        /Expired/
      )
      // Exercise the durable authenticated application protocol with independent principals and a restarted service.
      now = 200
      const dir = mkdtempSync(join(tmpdir(), 'epic-swap-test-')),
        path = join(dir, 'db')
      let journal = new SqliteAttemptStore(path, new Uint8Array(32).fill(5))
      const hostOffer = {
        issuance: issue,
        evidence: verifiedSwapEvidence(
          { maker: pub(maker), taker: pub(taker), mode, wallet: new ProtoWallet(maker) },
          coinPolicy
        ),
        maximumFee: 10,
        mode: mode as SwapMode,
        provenParent: policy.provenParent
      }
      let outcome: 'accepted' | 'pending' | 'conflicted' = 'accepted',
        published: string | undefined,
        recordedFault = false,
        lookup = true
      const signerCalls = [0, 0],
        durableWitnesses: Uint8Array[] = []
      const signingStore = () =>
        storedSwapMaker(
          new ProtoWallet(maker),
          journal,
          async (tx, n) => {
            signerCalls[n]++
            return sign(tx, n)
          },
          () => now
        )
      const publicationRights: boolean[] = []
      const host = {
        async offer() {
          assert.ok(lookup, 'closed status must not resolve the spent offer')
          return hostOffer
        },
        maker: {
          wallet: new ProtoWallet(maker),
          recover: (operation: string) => signingStore().recover(operation),
          async signOnce(operation: string, tx: Transaction, n: number, until: number) {
            if (!recordedFault && n === 0 && fault === 'before-sign') {
              recordedFault = true
              throw Error('maker restart after claim')
            }
            const witness = await signingStore().signOnce(operation, tx, n, until)
            durableWitnesses[n] = Uint8Array.from(witness.toBinary())
            if (
              !recordedFault &&
              ((n === 1 && ['after-sign', 'held-expiry'].includes(fault)) ||
                (n === 0 && fault === 'partial-expiry'))
            ) {
              recordedFault = true
              throw Error('maker restart after witness commit')
            }
            return witness
          }
        },
        async publishOrRecover(x: { txid: string; final: Uint8Array; allowPublication: boolean }) {
          publicationRights.push(x.allowPublication)
          assert.equal(Transaction.fromBEEF(x.final, x.txid).id('hex'), x.txid)
          if (published) assert.equal(published, x.txid)
          published = x.txid
          return outcome
        }
      }
      const service = () =>
        new EpicSwapService({
          chain: f.chain,
          scheme: 'epic-unsafe',
          endpoint: {
            url: String(p.url),
            identityKey: mode === 'facilitated' ? facilitator : pub(maker)
          },
          store: journal,
          now: () => now,
          host
        })
      const exchange = async (p: PrivateKey, req: EpicMap) => {
        const r = decodeCanonical(
          await service().processBytes(p.toPublicKey().toString(), encodeCanonical(req))
        )
        assert.ok(isMap(r))
        return r
      }
      const base = { code: f.code, attempt: f.attempt }
      try {
        const ready = await exchange(taker, { op: 'prepare', ...base })
        assert.equal(ready.state, 'ready')
        assert.equal(ready.until, 500)
        assert.equal(
          (await exchange(new PrivateKey(7), { op: 'prepare', ...base })).reason,
          'invoice-busy'
        )
        const current = { ...f, until: Number(ready.until) },
          approval = {
            ...policy,
            reservation: async (x: FillFields) => assert.equal(x.until, ready.until)
          }
        const offer = await authorizeSwapFill(current, approval, a, sign, new ProtoWallet(taker))
        assert.equal(
          (await exchange(taker, { ...offer.body, until: 501 })).reason,
          'attempt-conflict'
        )
        let reply: EpicMap
        if (fault !== 'none') {
          await assert.rejects(exchange(taker, offer.body), /maker restart/)
          assert.equal(publicationRights.length, 0)
          journal.close()
          journal = new SqliteAttemptStore(path, new Uint8Array(32).fill(5))
          const status = { op: 'status', ...base }
          assert.equal(
            (await exchange(taker, { ...offer.body, sig: Uint8Array.of(1) })).reason,
            'attempt-conflict'
          )
          if (fault === 'held-expiry' || fault === 'partial-expiry') {
            now = 500
            outcome = 'pending'
            const missing = await exchange(taker, status)
            assert.equal(missing.reason, 'unavailable')
            assert.equal(missing.final, undefined)
            assert.ok(publicationRights.every(canPublish => !canPublish))
            if (fault === 'partial-expiry') {
              assert.deepEqual(signerCalls, [1, 0])
              assert.equal(publicationRights.length, 0)
              assert.equal((await exchange(taker, offer.body)).reason, 'unavailable')
              return
            }
            // Once the processor independently proves prior processing, the retained artifact
            // can be reconciled even after the deadline. No new signatures or publication.
            outcome = 'accepted'
          }
          reply = await exchange(taker, status)
          const same = await exchange(taker, offer.body)
          assert.deepEqual(encodeCanonical(same), encodeCanonical(reply))
          assert.deepEqual(signerCalls, [1, 1])
          assert.ok(reply.final instanceof Uint8Array && reply.txid instanceof Uint8Array)
          const recoveredTx = Transaction.fromBEEF(
            reply.final,
            Buffer.from(reply.txid).toString('hex')
          )
          for (const n of [0, 1])
            assert.deepEqual(
              Uint8Array.from(recoveredTx.inputs[n].unlockingScript!.toBinary()),
              durableWitnesses[n]
            )
        } else reply = await exchange(taker, offer.body)
        if (mode === 'facilitated') {
          assert.equal(reply.reason, 'unavailable')
          const jobs = await exchange(maker, { op: 'owner-next', code: f.code, after: null })
          assert.ok(Array.isArray(jobs.jobs) && isMap(jobs.jobs[0]))
          const job = jobs.jobs[0],
            opts = { code: f.code, id: job.id },
            read = await exchange(maker, { op: 'owner-read', ...opts })
          await assert.rejects(exchange(taker, { op: 'owner-read', ...opts }))
          const owner = await signSwapOwnerJob({
            job,
            read,
            binding: { ...current },
            policy: approval,
            offer: hostOffer,
            wallet: new ProtoWallet(maker),
            sign,
            save: async () => {}
          })
          assert.equal((await exchange(maker, owner)).state, 'recorded')
          assert.equal((await exchange(maker, owner)).state, 'recorded')
          assert.ok(Array.isArray(owner.unlocks))
          await assert.rejects(
            exchange(maker, { ...owner, unlocks: [owner.unlocks[1], owner.unlocks[0]] })
          )
        } else assert.equal(reply.state, 'accepted')
        journal.close()
        journal = new SqliteAttemptStore(path, new Uint8Array(32).fill(5))
        const status = { op: 'status', ...base }
        const settled = await exchange(taker, status)
        assert.ok(settled.final instanceof Uint8Array)
        assert.equal(settled.state, mode === 'direct' ? 'accepted' : 'delivered')
        assert.equal(
          (await exchange(taker, { ...offer.body, sig: Uint8Array.of(0) })).reason,
          'attempt-conflict'
        )
        if (mode === 'facilitated') {
          const collect = { op: 'collect', code: f.code, cursor: null }
          async function ack(k: PrivateKey, n: number) {
            const page = await exchange(k, collect)
            assert.ok(Array.isArray(page.items) && isMap(page.items[0]))
            const item = page.items[0]
            assert.equal(item.vout, n)
            assert.ok(
              item.id instanceof Uint8Array &&
                item.txid instanceof Uint8Array &&
                item.delivery instanceof Uint8Array
            )
            const body = decodeCanonical(item.delivery)
            assert.ok(isMap(body))
            assert.deepEqual(body.beef, settled.final)
            assert.deepEqual(
              encodeCanonical(body.outputs),
              encodeCanonical([n ? wantReceipt : giveReceipt])
            )
            assert.deepEqual(
              item.id,
              inboxId(
                f.chain,
                f.code,
                f.attempt,
                URI + 'swap-offer',
                item.txid,
                n,
                digest(item.delivery)
              )
            )
            // The public acknowledgement is a BRC-3 anyone-counterparty signature.
            const signature = Uint8Array.from(
              (
                await new ProtoWallet(k).createSignature({
                  protocolID: [2, 'epic delivery ack'],
                  keyID: Buffer.from(item.id).toString('base64'),
                  counterparty: 'anyone',
                  data: Array.from(
                    encodeCanonical([
                      'EPIC accepted v1',
                      f.chain,
                      f.code,
                      f.attempt,
                      URI + 'swap-offer',
                      item.id,
                      item.txid,
                      n
                    ])
                  )
                })
              ).signature
            )
            const msg = { op: 'ack', code: f.code, id: item.id, sig: signature }
            await assert.rejects(exchange(n ? taker : maker, msg))
            await exchange(k, msg)
            return msg
          }
          await ack(taker, 0)
          assert.equal((await exchange(taker, status)).state, 'delivered')
          const old = await ack(maker, 1)
          assert.equal((await exchange(taker, status)).state, 'accepted')
          outcome = 'pending'
          assert.equal((await exchange(taker, status)).state, 'pending')
          await assert.rejects(exchange(maker, old))
          outcome = 'accepted'
          assert.equal((await exchange(taker, status)).state, 'delivered')
          await ack(maker, 1)
        }
        outcome = 'conflicted'
        const closed = await exchange(taker, status)
        assert.equal(closed.reason, 'conflicted')
        lookup = false
        assert.deepEqual(encodeCanonical(await exchange(taker, status)), encodeCanonical(closed))
      } finally {
        journal.close()
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
