import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  Beef,
  PushDrop,
  Hash,
  LockingScript,
  MerklePath,
  P2PKH,
  PrivateKey,
  ProtoWallet,
  Transaction,
  UnlockingScript,
  Utils,
  type InternalizeActionArgs
} from '@bsv/sdk'
import { OneColor } from '@bsv/templates'
import { assetBasket, colorProtocolID } from '@bsv/color-permission-module'
import { encodeCanonical, outpoint, registrationScript, type EpicMap } from '../src/core/index.js'
import { deriveInvoiceKeys, createSealedOptions } from '../src/protocol/invoices.js'
import { invoiceSuffix, profileId } from '../src/profiles/index.js'
import { EpicReceiverBackend, type ReceiverPorts } from '../src/server/receiver.js'
import type { CheckoutTerms } from '../src/server/index.js'

const asBytes = (hex: string) => Uint8Array.from(Utils.toArray(hex, 'hex'))
const hashOf = (key: string) => Hash.hash160(Utils.toArray(key, 'hex'))
async function setup(color: boolean, facilitated: boolean, invoice = false) {
  const receiving = new ProtoWallet(new PrivateKey(7)),
    payerKey = new PrivateKey(9),
    payerWallet = new ProtoWallet(payerKey)
  const beneficiary = (await receiving.getPublicKey({ identityKey: true })).publicKey,
    payer = payerKey.toPublicKey().toString()
  const sender = facilitated ? new ProtoWallet('anyone') : payerWallet
  const senderIdentityKey = (await sender.getPublicKey({ identityKey: true })).publicKey
  const roots = new Set<string>()
  const parent = (lock: LockingScript, amount: number, n: number) => {
    const tx = new Transaction(
      1,
      [
        {
          sourceTXID: 'bb'.repeat(32),
          sourceOutputIndex: n,
          unlockingScript: new UnlockingScript()
        }
      ],
      [{ satoshis: amount, lockingScript: lock }],
      0
    )
    const id = tx.id('hex')
    tx.merklePath = new MerklePath(n + 3, [
      [
        { offset: 0, hash: 'ef'.repeat(32) },
        { offset: 1, hash: id, txid: true }
      ]
    ])
    roots.add(tx.merklePath.computeRoot(id))
    return tx
  }
  const funding = parent(new P2PKH().lock(hashOf(payer)), 1000, 0)
  const deploy = parent(new OneColor().lock(null, 89n, hashOf(payer)), 1, 1)
  const asset = color ? deploy.id('hex') + '_0' : 'bsv'
  const prefix = 'YWJj',
    suffix = 'ZGVm'
  const { publicKey: child } = await sender.getPublicKey({
    protocolID: color ? colorProtocolID(asset, prefix, suffix) : [2, '3241645161d8'],
    keyID: color ? 'color' : prefix + ' ' + suffix,
    counterparty: beneficiary,
    forSelf: false
  })
  const outputScript = color
    ? new OneColor().lock(asset, 89n, hashOf(child))
    : new P2PKH().lock(hashOf(child))
  const tx = new Transaction(
    1,
    [
      {
        sourceTransaction: funding,
        sourceOutputIndex: 0,
        sequence: 0xffffffff,
        unlockingScriptTemplate: new P2PKH().unlock(payerKey)
      }
    ],
    [{ satoshis: color ? 1 : 89, lockingScript: outputScript }],
    0
  )
  if (color)
    tx.addInput({
      sourceTransaction: deploy,
      sourceOutputIndex: 0,
      sequence: 0xffffffff,
      unlockingScriptTemplate: new OneColor().unlock(payerKey)
    })
  let registration = 'cd'.repeat(32) + '.0',
    issuance: Transaction | undefined,
    source: Transaction | undefined
  if (invoice) {
    assert(!facilitated)
    const q = new Uint8Array(32).fill(4)
    source = parent(new P2PKH().lock(hashOf(payer)), 900, 2)
    const c = outpoint(source.id('hex'), 0),
      chain = new Uint8Array(32).fill(8)
    const roles = await deriveInvoiceKeys(payerWallet, q, asBytes(beneficiary), 'payer')
    const profile = profileId(color ? '1color-invoice' : 'bsv-invoice')
    const full = {
      ...roles,
      profile,
      url: 'https://merchant.example/pay',
      payee: asBytes(beneficiary),
      payer: asBytes(payer),
      amount: '89',
      expires: 1800000200,
      ...(color ? { asset } : {})
    }
    const [p] = await createSealedOptions(receiving, { c, q, chain, ...roles }, [full], {
      payer: asBytes(PrivateKey.fromRandom().toPublicKey().toString()),
      merchant: asBytes(PrivateKey.fromRandom().toPublicKey().toString())
    })
    const lock = LockingScript.fromBinary(
      registrationScript({ c, p }, invoiceSuffix(roles.settleKey, roles.cancelKey))
    )
    issuance = new Transaction(
      1,
      [
        {
          sourceTransaction: source,
          sourceOutputIndex: 0,
          sequence: 0xffffffff,
          unlockingScriptTemplate: new P2PKH().unlock(payerKey)
        }
      ],
      [{ satoshis: 1, lockingScript: lock }],
      0
    )
    await issuance.sign()
    registration = issuance.id('hex') + '.0'
    const signer = new PushDrop(payerWallet).unlock(
      [2, 'epic invoice spend'],
      Utils.toBase64(Array.from(q)) + ' payer',
      beneficiary,
      'all',
      false,
      1,
      lock
    )
    tx.addInput({
      sourceTransaction: issuance,
      sourceOutputIndex: 0,
      sequence: 0xffffffff,
      unlockingScriptTemplate: {
        async sign(subject, index) {
          const sig = await signer.sign(subject, index)
          return new UnlockingScript([{ op: 0 }, ...sig.chunks])
        },
        async estimateLength() {
          return 75
        }
      }
    })
  }
  await tx.sign()
  const time = { value: 1800000000 },
    until = time.value + 100
  const statement = {
    version: 1,
    network: 'testnet',
    rootTXID: tx.id('hex'),
    anchor: funding.id('hex') + '.0',
    mode: 'timestamp',
    value: until + 120
  }
  const signature = await payerWallet.createSignature({
    protocolID: [2, 'p nosend lifecycle'],
    keyID: '1',
    counterparty: 'anyone',
    data: Array.from(new TextEncoder().encode('BRC177-LIFECYCLE-V1\n' + JSON.stringify(statement)))
  })
  const body: EpicMap = {
    version: 1,
    txid: asBytes(tx.id('hex')),
    beef: Uint8Array.from(tx.toBEEF()),
    outputs: [
      color
        ? {
            outputIndex: 0,
            protocol: 'basket insertion',
            insertionRemittance: {
              basket: assetBasket(asset, 'value'),
              customInstructions: JSON.stringify({
                version: 1,
                assetId: asset,
                derivationPrefix: prefix,
                derivationSuffix: suffix,
                senderIdentityKey
              })
            }
          }
        : {
            outputIndex: 0,
            protocol: 'wallet payment',
            paymentRemittance: {
              derivationPrefix: prefix,
              derivationSuffix: suffix,
              senderIdentityKey: asBytes(senderIdentityKey)
            }
          }
    ],
    lifecycles: [{ statement, signer: payer, signature: Utils.toHex(signature.signature) }]
  }
  const terms: CheckoutTerms = {
    profile: profileId(invoice ? (color ? '1color-invoice' : 'bsv-invoice') : 'intrinsic-tip'),
    asset,
    amount: '89',
    option: false,
    mode: facilitated ? 'facilitated' : 'direct',
    registration,
    beneficiary
  }
  let published = false,
    submissions = 0,
    walletCalls = 0,
    admitted = true
  const seen = new Map<string, InternalizeActionArgs>()
  const ports: ReceiverPorts = {
    now: () => time.value,
    wallet: {
      getPublicKey: receiving.getPublicKey.bind(receiving),
      async internalizeAction(args) {
        walletCalls++
        seen.set(Transaction.fromAtomicBEEF(args.tx).id('hex'), args)
        return { accepted: true }
      }
    },
    lifecycleNetwork: 'testnet',
    async assertActive() {},
    async resolveTerms() {
      return terms
    },
    chain: {
      async currentHeight() {
        return 200
      },
      async isValidRootForHeight(root) {
        return roots.has(root)
      }
    },
    async assertFinal(t) {
      assert.equal(t.lockTime, 0)
    },
    async spend(id) {
      if (id === source?.id('hex') && issuance) return { spender: issuance.id('hex') }
      return published ? { spender: tx.id('hex') } : 'unspent'
    },
    processor: {
      async status(id) {
        return published && id === tx.id('hex') ? { accepted: id } : 'absent'
      },
      async publish(t, deadline) {
        assert(time.value < deadline)
        published = true
        submissions++
        return { accepted: t.id('hex') }
      }
    },
    async registrationSpend(subject) {
      assert(invoice)
      return subject.id('hex') === tx.id('hex')
    },
    color: {
      async deployment() {
        return Uint8Array.from(deploy.toBEEF())
      },
      async verifyInput(a, id, vout) {
        return a === asset && id === deploy.id('hex') && vout === 0
      },
      async admit(a, t, vout) {
        assert.equal(a, asset)
        assert.equal(t.id('hex'), tx.id('hex'))
        assert.equal(vout, 0)
        return admitted
      }
    },
    async review(t, fee) {
      assert(t.inputs.length)
      assert(fee > 0n)
    }
  }
  const backend = new EpicReceiverBackend(ports),
    delivery = encodeCanonical(body)
  const claim = {
    ...terms,
    amount: '89',
    code: new Uint8Array(20),
    attempt: new Uint8Array(32),
    txid: asBytes(tx.id('hex')),
    vout: 0,
    payer,
    delivery,
    until,
    reconcileOnly: false
  }
  return {
    tx,
    ports,
    backend,
    terms,
    payer,
    until,
    body,
    delivery,
    claim,
    time,
    seen,
    setAdmitted(value: boolean) {
      admitted = value
    },
    result: () => ({ submissions, walletCalls })
  }
}
for (const color of [false, true])
  for (const facilitated of [false, true]) {
    test(
      'BRC-232 receiver independently verifies ' +
        (color ? '1Color' : 'BSV') +
        ' in ' +
        (facilitated ? 'facilitated' : 'direct') +
        ' mode',
      async () => {
        const f = await setup(color, facilitated)
        assert.deepEqual(
          await f.backend.preflight(f.terms, f.delivery, f.payer, undefined, f.until),
          { txid: f.claim.txid, vout: 0 }
        )
        if (color) {
          f.setAdmitted(false)
          assert.equal(await f.backend.publishOrRecover(f.claim), 'pending')
          assert.equal(f.result().walletCalls, 0)
          f.setAdmitted(true)
        }
        assert.equal(
          await f.backend.publishOrRecover(f.claim),
          facilitated ? 'delivered' : 'accepted'
        )
        f.time.value = f.until + 1
        assert.equal(
          await f.backend.publishOrRecover({ ...f.claim, reconcileOnly: true }),
          facilitated ? 'delivered' : 'accepted'
        )
        assert.equal(f.result().submissions, 1)
        assert.equal(f.seen.size, facilitated ? 0 : 1)
      }
    )
  }
test('receiver rejects mismatched identities, unsupported assets, lifecycle tampering and deadline publication', async () => {
  const f = await setup(false, false)
  await assert.rejects(
    f.backend.preflight({ ...f.terms, amount: '90' }, f.delivery, f.payer, undefined, f.until),
    /amount/
  )
  const other = (await new ProtoWallet(new PrivateKey(81)).getPublicKey({ identityKey: true }))
    .publicKey
  await assert.rejects(
    f.backend.preflight(f.terms, f.delivery, other, undefined, f.until),
    /signer/
  )
  await assert.rejects(
    f.backend.preflight(
      f.terms,
      encodeCanonical({ ...f.body, lifecycles: [] }),
      f.payer,
      undefined,
      f.until
    ),
    /root/
  )
  await assert.rejects(
    f.backend.preflight(
      { ...f.terms, mode: 'facilitated' },
      f.delivery,
      f.payer,
      undefined,
      f.until
    ),
    /remittance/
  )
  const delegated = await setup(false, true)
  await assert.rejects(
    delegated.backend.preflight(
      { ...delegated.terms, beneficiary: other },
      delegated.delivery,
      delegated.payer,
      undefined,
      delegated.until
    ),
    /payment script/
  )
  const c = await setup(true, false)
  await assert.rejects(
    c.backend.preflight({ ...c.terms, asset: 'bsv' }, c.delivery, c.payer, undefined, c.until),
    /token/
  )
  c.ports.color!.verifyInput = async () => false
  await assert.rejects(
    c.backend.preflight(c.terms, c.delivery, c.payer, undefined, c.until),
    /lineage/
  )
  f.time.value = f.until
  assert.equal(await f.backend.publishOrRecover(f.claim), 'pending')
  assert.equal(f.result().submissions, 0)
})

for (const color of [false, true]) {
  test(
    'addressed ' +
      (color ? '1Color' : 'BSV') +
      ' invoice accepts an unmined signed issuance and binds the exact template',
    async () => {
      const f = await setup(color, false, true)
      const sources = new Beef()
      for (const input of f.tx.inputs) sources.mergeTransaction(input.sourceTransaction!)
      const unsigned = Transaction.fromBinary(f.tx.toBinary())
      for (const input of unsigned.inputs) input.unlockingScript = new UnlockingScript()
      const auth = {
        tx: Uint8Array.from(unsigned.toBinary()),
        sources: Uint8Array.from(sources.toBinary()),
        receipt: (f.body.outputs as EpicMap[])[0]
      }
      await f.backend.authorize(f.terms, auth, f.payer, f.until)
      assert.deepEqual(await f.backend.preflight(f.terms, f.delivery, f.payer, auth, f.until), {
        txid: f.claim.txid,
        vout: 0
      })
      unsigned.lockTime = 1
      await assert.rejects(
        f.backend.preflight(
          f.terms,
          f.delivery,
          f.payer,
          { ...auth, tx: Uint8Array.from(unsigned.toBinary()) },
          f.until
        ),
        /altered/
      )
      assert.equal(await f.backend.publishOrRecover(f.claim), 'accepted')
      assert.equal(
        await f.backend.publishOrRecover({ ...f.claim, reconcileOnly: true }),
        'accepted'
      )
      assert.equal(f.result().submissions, 1)
    }
  )
}

test('receiver can reconcile verified later inclusion after processor evidence disappears', async () => {
  const f = await setup(false, false)
  const id = f.tx.id('hex')
  const proof = new MerklePath(199, [
    [
      { offset: 0, hash: 'fe'.repeat(32) },
      { offset: 1, hash: id, txid: true }
    ]
  ])
  const oldVerify = f.ports.chain.isValidRootForHeight.bind(f.ports.chain)
  f.ports.chain.isValidRootForHeight = (root, height) =>
    height === 199 && root === proof.computeRoot(id)
      ? Promise.resolve(true)
      : oldVerify(root, height)
  f.ports.processor.status = async () => 'unknown'
  f.ports.spend = async () => ({ spender: id })
  f.time.value = f.until + 1
  assert.equal(await f.backend.publishOrRecover({ ...f.claim, reconcileOnly: true }), 'pending')
  f.ports.inclusion = async subject => {
    assert.equal(subject, id)
    return proof
  }
  assert.equal(await f.backend.publishOrRecover({ ...f.claim, reconcileOnly: true }), 'accepted')
  assert.equal(f.result().submissions, 0)
  assert.equal(f.seen.size, 1)
})
