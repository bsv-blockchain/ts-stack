import { fixtureCertification } from './fixture-certification.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LockingScript,
  MerklePath,
  PrivateKey,
  ProtoWallet,
  Transaction,
  UnlockingScript,
  type WalletInterface
} from '@bsv/sdk'
import { encodeCanonical, type EpicMap } from '../src/core/index.js'
import { inboxId } from '../src/protocol/client.js'
import { digest, hex, verifyRecord } from '../src/protocol/invoices.js'
import { BeneficiaryInbox, type InboxItem } from '../src/protocol/inbox.js'
import { profileId } from '../src/profiles/index.js'
test('beneficiary validates partial reads, exact BEEF subject and durable credit before ack; existing proofs reconcile after withdrawal', async () => {
  const wallet = new ProtoWallet(new PrivateKey(9)) as unknown as WalletInterface
  const beneficiary = Uint8Array.from(
    Buffer.from(new PrivateKey(9).toPublicKey().toString(), 'hex')
  )
  const chain = new Uint8Array(32).fill(13),
    code = new Uint8Array(20).fill(3),
    attempt = new Uint8Array(32).fill(72),
    profile = profileId('swap-offer')
  const tx = new Transaction(
    1,
    [
      {
        sourceTXID: '04'.repeat(32),
        sourceOutputIndex: 0,
        sequence: 0xffffffff,
        unlockingScript: new UnlockingScript()
      }
    ],
    [{ satoshis: 500, lockingScript: LockingScript.fromHex('51') }],
    0
  )
  const txid = Uint8Array.from(Buffer.from(tx.id('hex'), 'hex'))
  tx.merklePath = new MerklePath(8, [
    [
      { offset: 0, hash: '66'.repeat(32) },
      { offset: 1, hash: tx.id('hex'), txid: true }
    ]
  ])
  const body = {
    version: 1,
    txid,
    beef: Uint8Array.from(tx.toBEEF()),
    outputs: [
      {
        outputIndex: 0,
        protocol: 'wallet payment',
        paymentRemittance: {
          senderIdentityKey: beneficiary,
          derivationPrefix: 'AQ==',
          derivationSuffix: 'Ag=='
        }
      }
    ],
    lifecycles: []
  }
  const delivery = encodeCanonical(body),
    id = inboxId(chain, code, attempt, profile, txid, 0, digest(delivery)),
    entry = { id, txid, vout: 0, attempt, profile }
  let approved = false,
    claimed = false,
    credits = 0,
    accesses = 0,
    sends = 0,
    replyDropped = true,
    proof: Uint8Array | undefined
  let original = delivery
  const gate = fixtureCertification(
    [{ profile, role: 'receiver', mode: 'facilitated' }],
    () => approved
  )
  const transport = {
    async exchange(m: EpicMap): Promise<EpicMap> {
      if (m.op === 'collect') return { items: [{ ...entry, partial: true }], next: null }
      assert.equal(m.op, 'ack')
      assert.deepEqual(m.id, id)
      assert.ok(claimed && proof)
      sends++
      await verifyRecord(
        wallet,
        'epic delivery ack',
        id,
        encodeCanonical(['EPIC accepted v1', chain, code, attempt, profile, id, txid, 0]),
        beneficiary,
        m.sig
      )
      if (replyDropped) {
        replyDropped = false
        throw Error('delivery uncertain')
      }
      return { id, state: 'accepted' }
    },
    async exchangeBytes(m: EpicMap) {
      assert.deepEqual(m, { op: 'read', code, id })
      return original
    }
  }
  const ports = {
    async verifyAndCredit(item: InboxItem) {
      accesses++
      assert.equal(hex(item.txid), tx.id('hex'))
      if (!claimed) {
        claimed = true
        credits++
      }
    },
    async proof() {
      return proof
    },
    async recordProof(_id: Uint8Array, sig: Uint8Array) {
      proof ??= sig
      return proof
    }
  }
  const inbox = new BeneficiaryInbox(
    transport,
    wallet,
    chain,
    code,
    beneficiary,
    'epic',
    ports,
    gate
  )
  const [item] = (await inbox.collect()).items
  await assert.rejects(inbox.accept(item), /certification/)
  assert.equal(accesses, 0)
  approved = true
  const wrong = encodeCanonical({ ...body, outputs: [{ ...body.outputs[0], outputIndex: 1 }] })
  await assert.rejects(
    inbox.accept({
      ...item,
      delivery: wrong,
      id: inboxId(chain, code, attempt, profile, txid, 0, digest(wrong))
    }),
    /receipt/
  )
  await assert.rejects(inbox.accept(item), /uncertain/)
  assert.ok(proof)
  const stored = proof.slice()
  approved = false
  assert.equal((await inbox.accept(item)).state, 'accepted')
  assert.equal(credits, 1)
  assert.equal(sends, 2)
  assert.deepEqual(proof, stored)
  original = wrong
  await assert.rejects(inbox.collect(), /commitment/)
  const wrongWallet = new BeneficiaryInbox(
    transport,
    new ProtoWallet(new PrivateKey(7)) as unknown as WalletInterface,
    chain,
    code,
    beneficiary,
    'epic',
    ports,
    gate
  )
  await assert.rejects(wrongWallet.collect(), /beneficiary/)
})
