import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  BigNumber,
  ECDSA,
  Transaction,
  UnlockingScript,
  PrivateKey,
  type TransactionInput
} from '@bsv/sdk'
import { payloadDigest } from '../src/core/index.js'
import {
  cancelCampaign,
  inspectPledge,
  withdrawGuardedCoin,
  campaignTarget,
  auctionOutputs,
  buildAuctionBid,
  buildAuctionMaturity,
  closeAuction,
  campaignOutputs,
  campaignTerms,
  createPledge,
  encodePledge,
  assemblePledges,
  fixedInvoiceOutputs,
  buildFixedInvoicePayment,
  validateAdvancedRegistration,
  verifyInput,
  type CampaignEvidence
} from '../src/advanced/index.js'
import {
  hex,
  hexOf,
  bytes,
  hash256,
  preimage,
  witness,
  input,
  outpoint,
  output,
  p2pkh,
  hash160,
  outputBytes,
  same,
  uint,
  type Bytes
} from '../src/advanced/bitcoin.js'

function fixture(name: string) {
  return JSON.parse(
    readFileSync(new URL('./advanced-fixtures/' + name + '.json', import.meta.url), 'utf8')
  )
}
function readInput(raw: string): TransactionInput {
  const tx = Transaction.fromHex('0100000001' + raw + '0000000000')
  return tx.inputs[0]
}
function pub(n: number): Bytes {
  return hex(new PrivateKey(n).toPublicKey().toString())
}
test('fixed invoice builds identical scripts, and each frozen source/input has its expected Script verdict', () => {
  const f = fixture('fixed-key'),
    issue = Transaction.fromHex(f.issuance),
    payload = hex(f.payload)
  validateAdvancedRegistration(issue, payload)
  assert.deepEqual(outputBytes(fixedInvoiceOutputs(payload)[0]), outputBytes(issue.outputs[0]))
  const parents = [issue, Transaction.fromHex(f.secondIssuance), Transaction.fromHex(f.funding)]
  for (const c of f.cases) {
    const tx = Transaction.fromHex(c.rawTx)
    for (const i of tx.inputs) i.sourceTransaction = parents.find(p => p.id('hex') === i.sourceTXID)
    for (const [j] of tx.inputs.entries()) {
      if (j !== c.inputIndex || c.expectedMarkerValid) verifyInput(tx, j)
      else assert.throws(() => verifyInput(tx, j), c.name)
    }
    if (c.name === 'change-output') {
      const plan = buildFixedInvoicePayment(
        issue,
        payloadDigest(payload),
        tx.inputs.slice(1),
        tx.outputs.slice(1),
        10000
      )
      assert.equal(plan.inputs[0].unlockingScript?.toHex(), tx.inputs[0].unlockingScript?.toHex())
    }
  }
})
test('auction mirrors reference issuance, two independent bidders, refund, maturity, award and no sale', async () => {
  const f = fixture('auction'),
    payload = hex(f.payload)
  const issuance = new Transaction(1, f.issuanceInputs.map(readInput), auctionOutputs(payload), 0)
  assert.equal(issuance.id('hex'), f.issue)
  validateAdvancedRegistration(issuance, payload)
  const h = { issuance, digest: payloadDigest(payload), raises: [] as Transaction[] }
  const evidence = { async confirm() {}, async live() {}, async approveLot() {} }
  const clock = await buildAuctionMaturity(h, evidence)
  assert.equal(clock.id('hex'), f.maturity)
  verifyInput(clock, 0)
  const emptyClose = await closeAuction(h, evidence, clock)
  assert.equal(emptyClose.id('hex'), f['no sale'])
  emptyClose.inputs.forEach((_, i) => verifyInput(emptyClose, i))
  for (let i = 0; i < 2; i++) {
    const pk = hash160(pub(12 + i)),
      bid = await buildAuctionBid(h, evidence, {
        deposit: Transaction.fromHex(f.deposits[i]),
        price: i ? 110n : 80n,
        receivePKH: pk,
        refundPKH: pk,
        fundingPKH: pk,
        minerFee: i ? 140 : 70
      })
    bid.inputs[2].unlockingScript = UnlockingScript.fromHex(f.unlocks[i])
    assert.equal(bid.id('hex'), i ? f.raise : f.first)
    bid.inputs.forEach((_, j) => verifyInput(bid, j))
    h.raises.push(bid)
  }
  assert.equal(h.raises[1].outputs[0].satoshis, 80)
  const award = await closeAuction(h, evidence, clock)
  assert.equal(award.id('hex'), f.award)
  award.inputs.forEach((_, i) => verifyInput(award, i))
  await assert.rejects(closeAuction({ ...h, raises: [h.raises[1]] }, evidence, clock))
})
for (const name of ['basic', 'once', 'color'])
  test('portable funding signatures aggregate offline in ' + name, async () => {
    const f = fixture('crowdfunding')[name],
      payload = hex(f.registration),
      t = campaignTerms(payload)
    const issuance = new Transaction(1, f.inputs.map(readInput), campaignOutputs(payload), 0)
    const deposits = Transaction.fromHex(f.deposits),
      code = payloadDigest(payload),
      chain = new Uint8Array(32)
    validateAdvancedRegistration(issuance, payload)
    assert.equal(hexOf(outpoint(input(issuance, 0))), f.marker)
    const evidence: CampaignEvidence = {
      async approveSettlement(tx) {
        tx.inputs.forEach((_, n) => verifyInput(tx, n))
      },
      async assertActive() {},
      async approveDestination() {},
      async source(ref) {
        const index = Number(uint(ref.slice(32))),
          owner = pub(12 + index)
        assert.ok(same(outpoint(input(deposits, index)), ref))
        const units =
          t.coins?.find(c => same(ref, c.outpoint))?.units ??
          BigInt(deposits.outputs[index].satoshis!)
        return {
          parent: deposits,
          owner,
          units,
          beef: Uint8Array.of(1),
          colorProof: t.asset === 'bsv' ? undefined : Uint8Array.of(2)
        }
      }
    }
    const cancel = await cancelCampaign({
      issuance,
      code,
      outputs: [output(1, p2pkh(hash160(pub(11))))],
      maximumFee: 1000,
      async assertLive() {},
      async sign(d) {
        return Uint8Array.from(
          ECDSA.sign(new BigNumber(Array.from(d)), new PrivateKey(11), true).toDER() as number[]
        )
      }
    })
    cancel.inputs.forEach((_, n) => verifyInput(cancel, n))
    const offers: Bytes[] = []
    for (const fOffer of f.offers) {
      const o = await createPledge({
        issuance,
        code,
        chain,
        source: hex(fOffer.outpoint),
        now: 100,
        evidence,
        async sign(digest) {
          assert.equal(hexOf(digest), fOffer.digest)
          return hex(fOffer.signature).slice(0, -1)
        }
      })
      offers.push(encodePledge(o))
    }
    const first = await inspectPledge({
      issuance,
      chain,
      code,
      offer: offers[0],
      now: 100,
      evidence
    })
    assert.equal(first.asset, t.asset)
    assert.equal(hexOf(first.source), f.offers[0].outpoint)
    const verified = await evidence.source(first.source, t.asset, true)
    assert.equal(first.units, verified.units)
    await assert.rejects(
      inspectPledge({
        issuance,
        chain: new Uint8Array(32).fill(1),
        code,
        offer: offers[0],
        now: 100,
        evidence
      })
    )
    if (t.coins) {
      const donor = 12 + Number(uint(first.source.slice(32)))
      const feeKey = 44,
        feeParent = new Transaction(
          1,
          [input(deposits, 0)],
          [output(400, p2pkh(hash160(pub(feeKey))))],
          0
        )
      const sig = (d: Bytes, k: number) =>
        Uint8Array.from(
          ECDSA.sign(new BigNumber(Array.from(d)), new PrivateKey(k), true).toDER() as number[]
        )
      const config = {
        coin: verified,
        source: first.source,
        asset: t.asset,
        outputs: [
          campaignTarget({ ...t, goal: verified.units }),
          output(300, p2pkh(hash160(pub(feeKey))))
        ],
        maximumFee: 100,
        feeFunding: [
          {
            input: input(feeParent, 0),
            async sign(tx: Transaction, n: number) {
              return witness(bytes(sig(hash256(preimage(tx, n)), feeKey), [65]), pub(feeKey))
            }
          }
        ],
        async sign(d: Bytes) {
          return sig(d, donor)
        },
        async approve() {}
      }
      const withdrawn = await withdrawGuardedCoin(config)
      withdrawn.inputs.forEach((_, n) => verifyInput(withdrawn, n))
      await assert.rejects(withdrawGuardedCoin({ ...config, maximumFee: 99 }))
      await assert.rejects(withdrawGuardedCoin({ ...config, feeFunding: [] }))
      await assert.rejects(
        cancelCampaign({
          issuance,
          code,
          outputs: config.outputs,
          feeFunding: config.feeFunding,
          maximumFee: 200,
          async assertLive() {},
          sign: config.sign
        }),
        /only the marker and reserve/
      )
    }
    const args = { issuance, chain, code, offers, now: 100, evidence }
    const tx = await assemblePledges(args)
    assert.equal(tx.id('hex'), f.settlementTxid)
    tx.inputs.forEach((_, n) => verifyInput(tx, n))
    await assert.rejects(assemblePledges({ ...args, offers: [offers[0], offers[0]] }))
    await assert.rejects(assemblePledges({ ...args, now: t.expires }))
  })
