import { fixtureCertification } from './fixture-certification.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PrivateKey,
  ProtoWallet,
  Transaction,
  UnlockingScript,
  type WalletInterface
} from '@bsv/sdk'
import {
  EpicAdvancedWallet,
  assemblePledges,
  auctionFunding,
  auctionOutputs,
  campaignOutputs,
  decodePledge,
  swapOutputs,
  swapBalance,
  buildSwapPlan,
  verifyInput,
  type CampaignEvidence,
  type SwapEvidence
} from '../src/advanced/index.js'
import {
  hex,
  input,
  outpoint,
  hash160,
  output,
  p2pkh,
  type Bytes
} from '../src/advanced/bitcoin.js'
import {
  decodeCanonical,
  encodeCanonical,
  encodeCode,
  isMap,
  payloadDigest,
  type EpicMap
} from '../src/core/index.js'
import { EpicWalletClient } from '../src/wallet/client.js'
import { SqliteEpicStore } from '../src/wallet/sqlite.js'
const pub = (n: number) => hex(new PrivateKey(n).toPublicKey().toString())
const root = new ProtoWallet(new PrivateKey(17)),
  descriptor = {
    protocolID: [2, 'epic funded test'] as [2, string],
    keyID: 'owned input 1',
    counterparty: 'self'
  }
const base = 'https://brc.dev/epic/v1/',
  genesis = '01'.repeat(32),
  asset = '22'.repeat(32) + '_0'
const unsigned = (n: number) => ({
  sourceTXID: n.toString(16).padStart(64, '0'),
  sourceOutputIndex: 1,
  sequence: 0xffffffff,
  unlockingScript: new UnlockingScript()
})
test('BRC-100 economic actions persist signed bid, pledge and fill artifacts; fenced publication and settlement recovery survive wallet restart', async () => {
  const store = new SqliteEpicStore(':memory:'),
    own = hex((await root.getPublicKey({ ...descriptor, forSelf: true })).publicKey),
    pkh = hash160(own)
  const regs = new Map<string, Transaction>()
  let now = 1000,
    certified = true,
    reviewed = 0,
    published = 0
  const options = {
    store,
    wallet: root as unknown as WalletInterface,
    chain: { genesis, branch: 'fixture-a' },
    certification: fixtureCertification(
      [
        ...['onchain', 'basic', 'once'].map(mode => ({
          profile: base + 'crowdfund',
          role: 'contributor',
          mode
        })),
        { profile: base + 'auction', role: 'bidder', mode: 'onchain' },
        { profile: base + 'swap-offer', role: 'taker', mode: 'direct' }
      ],
      () => certified
    ),
    async verify(tx: Transaction) {
      assert.ok([...regs.values()].some(t => t.id('hex') === tx.id('hex')))
    },
    async resolve(code: string) {
      const tx = regs.get(code)
      assert.ok(tx)
      return tx
    },
    async publish(tx: Transaction) {
      return { txid: tx.id('hex') }
    }
  }
  const client = async () =>
    new EpicAdvancedWallet(
      await EpicWalletClient.connect(options),
      {
        async approve() {
          reviewed++
          return true
        },
        async live() {
          assert.ok(certified)
        }
      },
      () => now
    )
  function issue(p: EpicMap, outputs: (raw: Bytes) => ReturnType<typeof campaignOutputs>) {
    const i = unsigned(regs.size + 1),
      payload = encodeCanonical({ p, c: outpoint(i) }),
      tx = new Transaction(1, [i], outputs(payload), 0),
      code = encodeCode(payloadDigest(payload), 'epic')
    regs.set(code, tx)
    return { code, tx, payload }
  }
  try {
    const campaign = issue(
      {
        profile: base + 'crowdfund',
        asset: 'bsv',
        fee: '20',
        goal: '100',
        expires: 2000,
        key: pub(8),
        script: p2pkh(hash160(pub(8)))
      },
      campaignOutputs
    )
    const donor = new Transaction(1, [unsigned(40)], [output(110, p2pkh(pkh))], 0),
      ref = outpoint(input(donor, 0)),
      attempt = '44'.repeat(32)
    const ce: CampaignEvidence = {
      async assertActive() {},
      async source() {
        return { parent: donor, owner: own, units: 110n, beef: Uint8Array.of(1) }
      },
      async approveDestination() {},
      async approveSettlement() {}
    }
    const sdk = await client(),
      offer = await sdk.pledge({
        code: campaign.code,
        attempt,
        source: ref,
        key: descriptor,
        evidence: ce
      })
    assert.deepEqual(decodePledge(offer.bytes).key, own)
    const restarted = await client()
    assert.deepEqual((await restarted.recover(campaign.code, attempt))?.bytes, offer.bytes)
    const delivery = async () => {
      published++
    }
    certified = false
    await assert.rejects(restarted.release(campaign.code, attempt, delivery))
    assert.equal(published, 0)
    certified = true
    await restarted.release(campaign.code, attempt, delivery)
    assert.equal(published, 1)
    const settled = await assemblePledges({
      issuance: campaign.tx,
      chain: hex(genesis),
      code: payloadDigest(campaign.payload),
      offers: [offer.bytes],
      now,
      evidence: ce
    })
    await restarted.observe(campaign.code, attempt, settled, 'confirmed', async tx =>
      verifyInput(tx, 0)
    )
    await assert.rejects(
      restarted.observe(campaign.code, attempt, settled, 'conflicted', async () => {}),
      /competing/
    )
    const auction = issue(
      {
        profile: base + 'auction',
        asset,
        amount: '7',
        reserve: '50',
        tick: '5',
        closeHeight: 300,
        sellerPKH: hash160(pub(10)),
        closeFee: '20'
      },
      auctionOutputs
    )
    const deposit = new Transaction(1, [unsigned(45)], [output(1000, auctionFunding(pkh))], 0)
    const bid = await sdk.bid({
      code: auction.code,
      attempt,
      raises: [],
      evidence: { async confirm() {}, async live() {}, async approveLot() {} },
      coin: deposit,
      key: descriptor,
      price: 60n,
      receivePKH: pkh,
      refundPKH: pkh,
      minerFee: 5
    })
    const signedBid = Transaction.fromBinary(bid.bytes)
    assert.equal(signedBid.id('hex'), bid.txid)
    signedBid.inputs[2].sourceTransaction = deposit
    verifyInput(signedBid, 2)
    const swap = issue(
      {
        profile: base + 'swap-offer',
        payee: pub(8),
        url: 'https://store.example/pay',
        give: { asset, amount: '7' },
        want: { asset: 'bsv', amount: '60' }
      },
      payload => swapOutputs(payload, hash160(pub(8)))
    )
    const e: SwapEvidence = {
      async confirmAndCheckLive() {},
      async funding(i) {
        return i.sourceTXID === swap.tx.id('hex')
          ? { asset, units: 7n, pkh: hash160(pub(8)) }
          : { asset: 'bsv', units: 110n, pkh }
      },
      async recipient(_r, _l, n) {
        return n ? hash160(pub(8)) : pkh
      },
      async preflight() {}
    }
    // Scope the complete fixture ancestry. Source proofs are parsed by the source resolver below.
    const { MerklePath } = await import('@bsv/sdk')
    for (const [n, tx] of [swap.tx, donor].entries())
      tx.merklePath = new MerklePath(n + 1, [
        [
          { offset: 0, hash: '33'.repeat(32) },
          { offset: 1, hash: tx.id('hex'), txid: true }
        ]
      ])
    const ctx = {
      issuance: swap.tx,
      code: payloadDigest(swap.payload),
      giveReceipt: { outputIndex: 0 },
      wantReceipt: { outputIndex: 1 },
      until: 1100,
      now,
      maximumFee: 6,
      evidence: e
    }
    const tx = await buildSwapPlan(
      ctx,
      [input(donor, 0)],
      [swapBalance({ asset: 'bsv', units: 45n }, pkh)]
    )
    const f = {
      ...ctx,
      tx,
      chain: hex(genesis),
      attempt: hex(attempt),
      taker: pub(17),
      maker: pub(8),
      sources: tx.inputs.map(i => Uint8Array.from(i.sourceTransaction!.toBEEF()))
    }
    const fill = await sdk.fill({
      code: swap.code,
      attempt,
      fields: f,
      mode: 'direct',
      maximumFee: 6,
      evidence: e,
      fundingKeys: [descriptor],
      policy: {
        now: () => now,
        async reservation() {},
        async checkWireSizes() {},
        async provenParent(b, i) {
          return Transaction.fromBEEF(b, i.sourceTXID)
        }
      }
    })
    const req = decodeCanonical(fill.bytes)
    assert.ok(isMap(req) && req.sig instanceof Uint8Array)
    assert.equal(reviewed, 3)
    now = 1100
    await assert.rejects(sdk.release(swap.code, attempt, delivery), /deadline/)
    const swapHistory = []
    for await (const event of sdk.client.history(swap.code)) swapHistory.push(event.kind)
    assert.deepEqual(swapHistory, ['authorized', 'signed'])
    const events = []
    for await (const row of sdk.client.history(campaign.code)) events.push(row)
    assert.deepEqual(
      events.map(e => e.kind),
      ['authorized', 'signed', 'submitted', 'confirmed']
    )
    assert.equal(events.at(-1)?.txid, settled.id('hex'))
  } finally {
    store.close()
  }
})
