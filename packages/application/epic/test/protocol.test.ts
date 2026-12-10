import assert from 'node:assert/strict'
import test from 'node:test'
import { PrivateKey, ProtoWallet, Utils, type WalletInterface } from '@bsv/sdk'
import {
  compare,
  encodeCanonical,
  encodeCode,
  payloadDigest,
  type EpicMap
} from '../src/core/index.js'
import { profileId } from '../src/profiles/index.js'
import {
  approvePublicInvoice,
  bindPresentation,
  createPublicOptions,
  createSealedOptions,
  delegateRoute,
  deriveInvoiceKeys,
  digest,
  hex,
  identityDecision,
  invoiceContext,
  openInvoiceOption,
  openLimitedRoute,
  presentationHash,
  publicInvoiceProposal,
  signPolicyDecision,
  termsCommitment,
  verifyPolicyDecision,
  verifyPresentationBinding,
  verifyRoute
} from '../src/protocol/index.js'
import { InvoiceIntroduction } from '../src/server/introduction.js'
import { SqliteAttemptStore } from '../src/server/sqlite.js'
const crypto = (n: number) => new ProtoWallet(new PrivateKey(n)) as unknown as WalletInterface
const publicKey = (n: number) =>
  Uint8Array.from(Utils.toArray(new PrivateKey(n).toPublicKey().toString(), 'hex'))
const payer = crypto(2),
  merchant = crypto(3),
  facilitator = crypto(9),
  chain = new Uint8Array(32).fill(17),
  c = new Uint8Array(36)
c[32] = 1
const q = Uint8Array.from({ length: 32 }, (_, i) => i),
  salt = new Uint8Array(32).fill(34)
async function fixture() {
  const own = await deriveInvoiceKeys(payer, q, publicKey(3), 'payer'),
    peer = await deriveInvoiceKeys(merchant, q, publicKey(2), 'payee')
  assert.deepEqual(own, peer)
  const ctx = { ...own, q, chain, c },
    terms = {
      ...own,
      profile: profileId('bsv-invoice'),
      url: 'https://pay.example/epic',
      amount: '1000',
      payer: publicKey(2),
      payee: publicKey(3),
      expires: 2000000000
    }
  return { ctx, terms }
}
test('independent BRC-42 children, salted terms, public bilateral approval and exact merchant signature', async () => {
  const { ctx, terms } = await fixture()
  assert.equal(
    hex(ctx.settleKey),
    '0265650a89d02106ab8f2850718290db3f13a45eb7fd542b1aa0aed740ffa272bb'
  )
  assert.equal(
    hex(ctx.cancelKey),
    '021c03e0a3fa4ef713e6673be6d44be8ddf753db391af509e4c07b36a34b8d46d3'
  )
  assert.equal(
    hex(termsCommitment(ctx, terms, salt)),
    'ff659692e2d0f4659222f0b43a61c78cf460636f8e00a26cb548300ba4e56466'
  )
  const p = publicInvoiceProposal(ctx, [terms], [salt])
  assert.equal(p.H.length, 266)
  assert.equal(
    hex(digest(invoiceContext(ctx, p.L))),
    '133b777c427d4d48fdbd9306a5cb6c7a4ddd6f0edb4f47a79720e6839751f38e'
  )
  await assert.rejects(approvePublicInvoice(payer, ctx, [terms], [salt], p.H, async () => false))
  const sig = await approvePublicInvoice(payer, ctx, [terms], [salt], p.H, async () => true)
  await assert.rejects(
    createPublicOptions(
      merchant,
      ctx,
      [{ ...terms, amount: '1001' }],
      [salt],
      sig,
      async () => true
    )
  )
  const [pub] = await createPublicOptions(merchant, ctx, [terms], [salt], sig, async () => true)
  const open = {
    index: 0,
    context: ctx,
    uris: [terms.profile],
    wallet: payer,
    merchant: terms.payee,
    now: 100
  }
  assert.equal((await openInvoiceOption({ ...open, option: pub })).amount, '1000')
  await assert.rejects(openInvoiceOption({ ...open, option: { ...pub, salt: q } }))
  await assert.rejects(openInvoiceOption({ ...open, option: pub, now: terms.expires }))
})
test('sealed invoice opens only authorized roles and binds its delegated price, chain and URL', async () => {
  const { ctx, terms } = await fixture(),
    url = 'https://route.example/epic',
    signed = await delegateRoute(merchant, chain, c, { ...terms, url }, publicKey(9))
  const route = await verifyRoute(payer, chain, c, signed)
  assert.equal(route.mode, 'facilitated')
  await assert.rejects(verifyRoute(payer, chain, c, { ...signed, url: 'https://other.example' }))
  const [option] = await createSealedOptions(merchant, ctx, [signed], {
    payer: publicKey(4),
    merchant: publicKey(5),
    facilitator: publicKey(6)
  })
  const open = {
    option,
    uris: [terms.profile],
    index: 0,
    context: ctx,
    wallet: payer,
    merchant: terms.payee,
    now: 100
  }
  assert.equal((await openInvoiceOption({ ...open, view: new PrivateKey(4) })).url, url)
  await assert.rejects(openInvoiceOption({ ...open, view: new PrivateKey(9) }))
  const limited = {
    wallet: facilitator,
    box: option.boxes[2],
    view: new PrivateKey(6),
    context: ctx,
    uris: [terms.profile],
    index: 0,
    payer: terms.payer,
    payee: terms.payee,
    facilitator: publicKey(9),
    url,
    now: 100
  }
  assert.deepEqual(await openLimitedRoute(limited), {
    amount: '1000',
    asset: 'bsv',
    expires: terms.expires
  })
  await assert.rejects(openLimitedRoute({ ...limited, payer: publicKey(4) }))
  await assert.rejects(openLimitedRoute({ ...limited, context: { ...ctx, c: new Uint8Array(36) } }))
  assert.equal(Buffer.from(encodeCanonical(option)).includes(Buffer.from(terms.payee)), false)
})
test('invoice introduction survives retries, binds payer and view and waits for explicit public consent', async () => {
  const store = new SqliteAttemptStore(':memory:'),
    pid = hex(publicKey(2)),
    request = new Uint8Array(32).fill(3)
  let publications = 0
  const port = {
    reserve: async () => ({ c, expires: 2000 }),
    viewers: async () => ({ merchant: publicKey(5) }),
    terms: async (context: Awaited<ReturnType<typeof fixture>>['ctx']) => ({
      public: true,
      terms: [
        {
          profile: profileId('bsv-invoice'),
          amount: '55',
          expires: 2000,
          payee: publicKey(3),
          payer: publicKey(2),
          url: 'https://pay.example/epic',
          settleKey: context.settleKey,
          cancelKey: context.cancelKey
        }
      ]
    }),
    approvePermanentPublication: async () => true,
    issueOrRecover: async (_r: Uint8Array, payload: EpicMap) => {
      publications++
      return encodeCode(payloadDigest(encodeCanonical(payload)), 'epic-unsafe')
    }
  }
  try {
    const restart = () =>
      new InvoiceIntroduction(merchant, store, port, chain, 'epic-unsafe', undefined, () => 500)
    const intro = await restart().process(pid, { op: 'invoice-start', request }),
      q = intro.q as Uint8Array
    await assert.rejects(restart().process(hex(publicKey(4)), { op: 'invoice-start', request }))
    const m = { op: 'invoice-view', request, q, c, chain, role: 'payer', view: publicKey(4) },
      approval = await restart().process(pid, m)
    assert.equal(approval.state, 'approval')
    assert.equal(publications, 0)
    await assert.rejects(restart().process(pid, { ...m, view: publicKey(6) }))
    const ctx = { c, q, chain, ...(await deriveInvoiceKeys(payer, q, publicKey(3), 'payer')) },
      H = approval.H as Uint8Array
    const sig = await approvePublicInvoice(
      payer,
      ctx,
      approval.terms as EpicMap[],
      approval.salts as Uint8Array[],
      H,
      async () => true
    )
    const ready = await restart().process(pid, { op: 'invoice-public', request, q, H, sig })
    assert.equal(ready.state, 'ready')
    assert.equal(publications, 1)
    assert.deepEqual(await restart().process(pid, m), ready)
    assert.equal(publications, 1)
  } finally {
    store.close()
  }
})
test('disclosure binds exact UTF-8 bytes, session policy, subject and designated verifier', async () => {
  const p: EpicMap = {
    op: 'policy',
    code: new Uint8Array(20),
    attempt: q,
    profile: profileId('bsv-pay'),
    challenge: q,
    subject: publicKey(2),
    verifier: publicKey(3),
    requirements: [{ type: new Uint8Array(32).fill(1), fields: ['name'] }],
    certifiers: [publicKey(4)],
    policyId: chain,
    purpose: 'Verify customer name',
    retention: 'One day',
    expires: 2000
  }
  const text = JSON.stringify({
      version: '0.1',
      messageType: 'certificateResponse',
      identityKey: hex(publicKey(2)),
      certificates: [],
      initialNonce: Buffer.alloc(48, 1).toString('base64'),
      yourNonce: Buffer.alloc(48, 2).toString('base64'),
      nonce: Buffer.alloc(32, 3).toString('base64'),
      signature: [1]
    }),
    raw = new TextEncoder().encode(text)
  await assert.rejects(bindPresentation(payer, c, p, raw, 100, async () => true))
  const frame = await bindPresentation(payer, chain, p, raw, 100, async () => true)
  await verifyPresentationBinding(merchant, chain, p, frame, raw, 100)
  await assert.rejects(
    verifyPresentationBinding(merchant, chain, p, frame, new TextEncoder().encode(text + ' '), 100)
  )
  assert.throws(() =>
    presentationHash(
      new TextEncoder().encode(
        text.replace('"certificates":[]', '"certificates":[],"certificates":[]')
      ),
      p,
      100
    )
  )
  const signed = await signPolicyDecision(merchant, chain, p, publicKey(9), true, 100)
  assert.ok(await verifyPolicyDecision(facilitator, chain, p, signed, 100))
  await assert.rejects(verifyPolicyDecision(facilitator, chain, { ...p, policyId: q }, signed, 100))
  await assert.rejects(verifyPolicyDecision(facilitator, chain, p, signed, 2000))
  const a = {
    mode: 'advisory' as const,
    verified: false,
    expectedMismatch: false,
    amount: 40n,
    prior: 60n,
    limit: 100n,
    valuationCurrent: true
  }
  assert.equal(identityDecision(a), 'explicit-warning')
  assert.equal(identityDecision({ ...a, prior: 59n }), 'advisory')
  assert.equal(identityDecision({ ...a, mode: 'strict' }), 'blocked')
  assert.equal(compare(presentationHash(raw, p, 100), digest(raw)), 0)
})
