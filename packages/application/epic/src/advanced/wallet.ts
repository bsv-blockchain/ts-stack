import { Transaction, type WalletInterface, type WalletProtocol } from '@bsv/sdk'
import {
  check,
  decodeCanonical,
  decodeCode,
  encodeCanonical,
  encodeCode,
  isMap,
  type EpicMap
} from '../core/index.js'
import { verifyRoute } from '../protocol/authority.js'
import { digest } from '../protocol/invoices.js'
import type { EpicActivity } from '../wallet/journal.js'
import { type EpicWalletClient } from '../wallet/client.js'
import { type AuctionHistory, type AuctionEvidence, buildAuctionBid } from './auction.js'
import { campaignTerms, campaignTarget, campaignTag } from './assurance-scripts.js'
import { type CampaignEvidence, createPledge, decodePledge, encodePledge } from './crowdfunding.js'
import {
  bytes,
  hash160,
  hash256,
  hex,
  hexOf,
  key,
  input,
  outpoint,
  outputBytes,
  preimage,
  same,
  witness,
  type Bytes
} from './bitcoin.js'
import {
  authorizeSwapFill,
  matchesSwapFill,
  verifyCompletedSwap,
  type FillFields,
  type SwapAuthorization,
  type SwapEvidence,
  type SwapSignature
} from './swap.js'
import { URI, verifyInput } from './bitcoin.js'

/** The wallet retains the private BRC-43 derivation and decides whether the application can sign with it. */
export interface EpicSigningKey {
  protocolID: WalletProtocol
  keyID: string
  counterparty: string
}
type SigningWallet = Pick<WalletInterface, 'getPublicKey' | 'createSignature'>
export function walletInputSigner(
  wallet: SigningWallet,
  resolve: (n: number) => EpicSigningKey,
  originator?: string
): SwapSignature {
  return async (tx, n) => {
    const k = resolve(n),
      pub = key(hex((await wallet.getPublicKey({ ...k, forSelf: true }, originator)).publicKey))
    const digest = hash256(preimage(tx, n)),
      sig = await wallet.createSignature(
        { ...k, hashToDirectlySign: Array.from(digest) },
        originator
      )
    return witness(bytes(sig.signature, [65]), pub)
  }
}
export type AdvancedOperation = 'bid' | 'pledge' | 'fill'
export type AdvancedArtifact = {
  kind: AdvancedOperation
  bytes: Bytes
  txid?: string
  expires?: number
}
type Review = { code: string; attempt: string; operation: AdvancedOperation; terms: EpicMap }
export interface AdvancedReleasePolicy {
  /** Show the exact inputs, beneficiary, fees, quantities, conditions and counterparties before authorizing. */
  approve(review: Review): Promise<boolean>
  /** Recheck current source availability, eligibility and topical admission before external release or retry. */
  live(review: Review): Promise<void>
}
interface Operation {
  code: string
  attempt: string
  kind: AdvancedOperation
  profile: string
  role: string
  modes: string[]
  terms: EpicMap
  counterparty?: string
  facilitator?: string
}
function plannedTransaction(a: AdvancedArtifact): Transaction | undefined {
  if (a.kind === 'bid') return Transaction.fromBinary(a.bytes)
  if (a.kind !== 'fill') return
  const f = decodeCanonical(a.bytes)
  check(isMap(f) && f.tx instanceof Uint8Array, 'invalid signed swap')
  return Transaction.fromBinary(f.tx)
}
type Pledge = ReturnType<typeof decodePledge>
function checkConflictingSpend(
  tx: Transaction,
  a: AdvancedArtifact,
  planned: Transaction | undefined,
  pledge: Pledge | undefined
) {
  if (a.kind === 'bid') check(tx.id('hex') !== a.txid, 'original bid is not a conflicting spend')
  if (pledge)
    check(
      !tx.inputs.some(
        i =>
          same(pledge.source, outpoint(i)) &&
          i.unlockingScript?.chunks.some(c => c.data && same(c.data, pledge.sig))
      ),
      'pledged signature in purported competing spend'
    )
  if (a.kind === 'fill' && planned)
    check(!matchesSwapFill(planned, tx), 'completed swap is not a conflicting spend')
  const points = planned?.inputs.map(outpoint) ?? (pledge ? [pledge.source] : [])
  check(
    tx.inputs.some(i => points.some(p => same(p, outpoint(i)))),
    'unrelated competing spend'
  )
}
function checkPledgePayment(tx: Transaction, pledge: Pledge, terms: EpicMap | undefined) {
  const outputs = terms?.outputs
  check(
    Array.isArray(outputs) &&
      tx.version === 1 &&
      tx.lockTime === 0 &&
      tx.outputs.length === 2 &&
      tx.outputs.every((o, n) => {
        const actual = outputs[n]
        return actual instanceof Uint8Array && same(outputBytes(o), actual)
      }),
    'incorrect crowdfunding settlement outputs'
  )
  const matches = tx.inputs.filter(i => same(outpoint(i), pledge.source))
  check(
    matches.length === 1 &&
      matches[0].unlockingScript?.chunks.some(c => c.data && same(c.data, pledge.sig)),
    'missing pledged signature'
  )
  tx.inputs.forEach((_, n) => verifyInput(tx, n))
}
export class EpicAdvancedWallet {
  constructor(
    readonly client: EpicWalletClient,
    readonly releasePolicy: AdvancedReleasePolicy,
    readonly now = () => Math.floor(Date.now() / 1000)
  ) {}
  async #scope(o: Operation) {
    const { scheme } = decodeCode(o.code)
    await Promise.all(o.modes.map(mode => this.client.scope(scheme, o.profile, o.role, mode)))
  }
  async #signed(
    o: Operation,
    make: (wallet: WalletInterface) => Promise<AdvancedArtifact>
  ): Promise<AdvancedArtifact> {
    const { scheme, digest: code } = decodeCode(o.code)
    o.code = encodeCode(code, scheme)
    check(o.attempt.length === 64 && /^[0-9a-f]{64}$/.test(o.attempt), 'invalid attempt')
    const planHash = digest(encodeCanonical(o.terms)),
      scope = { profile: o.profile, role: o.role, modes: o.modes, operation: o.kind, planHash }
    let last: EpicActivity | undefined
    for await (const e of this.client.journal.forAttempt(o.code, o.attempt)) {
      last = e
      check(
        e.detail.operation === o.kind &&
          e.detail.planHash instanceof Uint8Array &&
          same(e.detail.planHash, planHash),
        'attempt binding differs'
      )
    }
    if (last && last.kind !== 'authorized') {
      const old = await this.recover(o.code, o.attempt)
      check(old, 'signing requires reconciliation')
      return old
    }
    await this.#scope(o)
    const metadata = {
      ...(o.counterparty ? { counterparty: o.counterparty } : {}),
      ...(o.facilitator ? { facilitator: o.facilitator } : {})
    }
    const review = { code: o.code, attempt: o.attempt, operation: o.kind, terms: o.terms }
    if (!last) {
      check(await this.releasePolicy.approve(review), 'wallet approval declined')
      check(same(digest(encodeCanonical(o.terms)), planHash), 'approval changed the original plan')
      await this.client.journal.transition(o.code, o.attempt, [undefined], {
        kind: 'authorized',
        time: this.now() * 1000,
        ...metadata,
        detail: { ...scope, terms: o.terms }
      })
    }
    await this.releasePolicy.live(review)
    // createSignature is local-only. On interruption a repeat may recompute this identical
    // approved plan. No signature is returned to the application before the CAS succeeds.
    const artifact = await make(this.client.guardedWallet(() => this.#scope(o)))
    await this.#scope(o)
    try {
      await this.client.journal.transition(o.code, o.attempt, ['authorized'], {
        kind: 'signed',
        time: this.now() * 1000,
        ...metadata,
        ...(artifact.txid ? { txid: artifact.txid } : {}),
        detail: { ...scope, bytes: artifact.bytes, expires: artifact.expires ?? null }
      })
    } catch (err) {
      const old = await this.recover(o.code, o.attempt)
      if (old) return old
      throw err
    }
    return artifact
  }
  async recover(code: string, attempt: string): Promise<AdvancedArtifact | undefined> {
    for await (const e of this.client.journal.forAttempt(code, attempt))
      if (e.kind === 'signed') {
        const { operation, bytes, expires } = e.detail
        check(
          (operation === 'fill' || operation === 'pledge' || operation === 'bid') &&
            bytes instanceof Uint8Array,
          'invalid signed economic artifact'
        )
        return {
          kind: operation,
          bytes,
          txid: e.txid,
          ...(typeof expires === 'number' ? { expires } : {})
        }
      }
  }
  async pledge(a: {
    code: string
    attempt: string
    source: Bytes
    key: EpicSigningKey
    evidence: CampaignEvidence
  }) {
    const profile = URI + 'crowdfund',
      r = await this.client.resolve(a.code, profile, 'onchain', 'contributor'),
      t = campaignTerms(r.registration.bytes)
    const c = await a.evidence.source(a.source, t.asset, true)
    const terms = {
      source: a.source,
      units: String(c.units),
      asset: t.asset,
      goal: String(t.goal),
      fee: t.fee,
      expires: t.expires,
      repeatable: !t.coins,
      destination: t.script,
      outputs: [outputBytes(campaignTarget(t)), outputBytes(campaignTag(outpoint(input(r.tx, 0))))],
      issuance: r.tx.id('hex'),
      key: c.owner
    }
    const o: Operation = {
      code: r.code,
      attempt: a.attempt,
      kind: 'pledge',
      profile,
      role: 'contributor',
      modes: ['onchain', t.coins ? 'once' : 'basic'],
      terms
    }
    return this.#signed(o, async wallet => {
      const derived = key(
        hex(
          (await wallet.getPublicKey({ ...a.key, forSelf: true }, this.client.originator)).publicKey
        )
      )
      check(same(derived, c.owner), 'wrong pledge key')
      const pledge = await createPledge({
        issuance: r.tx,
        code: r.registration.digest,
        chain: hex(this.client.chain.genesis),
        source: a.source,
        now: this.now(),
        evidence: a.evidence,
        sign: async d => {
          check(this.now() < t.expires, 'campaign expired')
          return Uint8Array.from(
            (
              await wallet.createSignature(
                { ...a.key, hashToDirectlySign: Array.from(d) },
                this.client.originator
              )
            ).signature
          )
        }
      })
      check(this.now() < t.expires, 'campaign expired')
      return { kind: 'pledge', bytes: encodePledge(pledge), expires: t.expires }
    })
  }
  async bid(a: {
    code: string
    attempt: string
    raises: AuctionHistory['raises']
    evidence: AuctionEvidence
    coin: Transaction
    key: EpicSigningKey
    price: bigint
    receivePKH: Bytes
    refundPKH: Bytes
    minerFee: number
  }) {
    const profile = URI + 'auction',
      r = await this.client.resolve(a.code, profile, 'onchain', 'bidder')
    const funder = hash160(
      key(
        hex(
          (
            await this.client.wallet.getPublicKey(
              { ...a.key, forSelf: true },
              this.client.originator
            )
          ).publicKey
        )
      )
    )
    const tx = await buildAuctionBid(
      { issuance: r.tx, digest: r.registration.digest, raises: a.raises },
      a.evidence,
      {
        deposit: a.coin,
        price: a.price,
        receivePKH: a.receivePKH,
        refundPKH: a.refundPKH,
        fundingPKH: funder,
        minerFee: a.minerFee
      }
    )
    const terms = {
      template: tx.toUint8Array(),
      reserve: r.option.reserve,
      tick: r.option.tick,
      closeHeight: r.option.closeHeight,
      asset: r.option.asset,
      units: r.option.amount,
      issuer: r.tx.id('hex'),
      currentRound: a.raises.length,
      price: a.price.toString(),
      fee: a.minerFee,
      receive: a.receivePKH,
      refund: a.refundPKH
    }
    return this.#signed(
      {
        code: r.code,
        attempt: a.attempt,
        kind: 'bid',
        profile,
        role: 'bidder',
        modes: ['onchain'],
        terms
      },
      async wallet => {
        tx.inputs[2].unlockingScript = await walletInputSigner(
          wallet,
          () => a.key,
          this.client.originator
        )(tx, 2)
        tx.inputs.forEach((_, n) => verifyInput(tx, n))
        return { kind: 'bid', bytes: tx.toUint8Array(), txid: tx.id('hex') }
      }
    )
  }
  async fill(a: {
    code: string
    attempt: string
    fields: FillFields
    fundingKeys: EpicSigningKey[]
    policy: SwapAuthorization
    maximumFee: number
    evidence: SwapEvidence
    mode: 'direct' | 'facilitated'
  }) {
    const profile = URI + 'swap-offer',
      r = await this.client.resolve(a.code, profile, a.mode, 'taker'),
      f = a.fields
    check(
      same(f.chain, hex(this.client.chain.genesis)) &&
        same(f.code, r.registration.digest) &&
        hexOf(f.attempt) === a.attempt &&
        hexOf(key(f.taker)) === this.client.identityKey &&
        same(f.maker, key(r.option.payee)) &&
        (r.option.facilitator !== undefined) === (a.mode === 'facilitated') &&
        a.fundingKeys.length === f.tx.inputs.length - 2,
      'wrong swap chain, parties, mode or input keys'
    )
    const route = await verifyRoute(
      this.client.wallet,
      hex(this.client.chain.genesis),
      r.registration.payload.c,
      r.option
    )
    const terms = {
      endpoint: route.url,
      endpointKey: route.key,
      give: r.option.give,
      want: r.option.want,
      template: f.tx.toUint8Array(),
      sourceHashes: f.sources.map(digest),
      giveReceipt: f.giveReceipt,
      wantReceipt: f.wantReceipt,
      maker: f.maker,
      deadline: f.until,
      feeLimit: a.maximumFee,
      issue: r.tx.id('hex')
    }
    return this.#signed(
      {
        code: r.code,
        attempt: a.attempt,
        kind: 'fill',
        profile,
        role: 'taker',
        modes: [a.mode],
        terms,
        counterparty: hexOf(f.maker),
        ...(a.mode === 'facilitated' ? { facilitator: route.url } : {})
      },
      async wallet => {
        check(
          same(f.tx.toUint8Array(), terms.template) &&
            f.sources.length === terms.sourceHashes.length &&
            f.sources.every((v, i) => same(digest(v), terms.sourceHashes[i])),
          'changed swap source or template'
        )
        const signer = walletInputSigner(wallet, n => a.fundingKeys[n - 2], this.client.originator)
        const signed = await authorizeSwapFill(
          f,
          { ...a.policy, now: this.now },
          { issuance: r.tx, maximumFee: a.maximumFee, evidence: a.evidence },
          signer,
          wallet
        )
        return { kind: 'fill', bytes: encodeCanonical(signed.body), expires: f.until }
      }
    )
  }
  /** The sole external release operation. Keep timeouts as submitted and recheck live conditions and authority before every resend. */
  async release(
    code: string,
    attempt: string,
    send: (a: Readonly<AdvancedArtifact>) => Promise<void>
  ): Promise<void> {
    const original = await this.recover(code, attempt)
    check(original, 'missing signed artifact')
    let approval: EpicActivity | undefined, last: EpicActivity | undefined
    for await (const e of this.client.journal.forAttempt(code, attempt)) {
      last = e
      if (e.kind === 'authorized') approval = e
    }
    check(
      last && approval && isMap(approval.detail.terms) && Array.isArray(approval.detail.modes),
      'missing wallet approval'
    )
    check(last.kind === 'signed' || last.kind === 'submitted', 'attempt already reconciled')
    const o: Operation = {
      code,
      attempt,
      kind: original.kind,
      role: String(approval.detail.role),
      profile: String(approval.detail.profile),
      modes: approval.detail.modes.map(String),
      terms: approval.detail.terms
    }
    await this.#scope(o)
    await this.releasePolicy.live({ code, attempt, operation: o.kind, terms: o.terms })
    check(
      original.expires === undefined || this.now() < original.expires,
      'release deadline expired'
    )
    if (last.kind === 'signed')
      await this.client.journal.transition(
        code,
        attempt,
        ['signed'],
        {
          kind: 'submitted',
          time: this.now() * 1000,
          ...(original.txid ? { txid: original.txid } : {}),
          detail: { operation: o.kind, planHash: approval.detail.planHash }
        },
        last.revision
      )
    await this.#scope(o)
    check(
      original.expires === undefined || this.now() < original.expires,
      'release deadline expired'
    )
    await send(original)
  }
  /** Record an observed Bitcoin effect only after independent acceptance, all required asset admissions and beneficiary custody checks. */
  async observe(
    code: string,
    attempt: string,
    tx: Transaction,
    state: 'pending' | 'confirmed' | 'conflicted' | 'reorganized',
    verify: (tx: Transaction, artifact: Readonly<AdvancedArtifact>, state: string) => Promise<void>
  ) {
    const a = await this.recover(code, attempt)
    check(a, 'missing source artifact')
    const planned = plannedTransaction(a)
    const pledge = a.kind === 'pledge' ? decodePledge(a.bytes) : undefined
    if (state === 'conflicted') checkConflictingSpend(tx, a, planned, pledge)
    else if (pledge) {
      let terms: EpicMap | undefined
      for await (const e of this.client.journal.forAttempt(code, attempt))
        if (e.kind === 'authorized' && isMap(e.detail.terms)) terms = e.detail.terms
      checkPledgePayment(tx, pledge, terms)
    } else if (a.kind === 'bid') check(tx.id('hex') === a.txid, 'different bid')
    else {
      check(planned, 'invalid signed swap')
      verifyCompletedSwap(planned, tx)
    }
    await verify(tx, a, state)
    let last: EpicActivity | undefined
    for await (const e of this.client.journal.forAttempt(code, attempt)) last = e
    check(last, 'unknown attempt')
    if (last.kind === state && last.txid === tx.id('hex')) return
    await this.client.journal.transition(
      code,
      attempt,
      ['signed', 'submitted', 'pending', 'confirmed', 'conflicted', 'reorganized'],
      {
        kind: state,
        time: this.now() * 1000,
        txid: tx.id('hex'),
        detail: { operation: a.kind, planHash: last.detail.planHash }
      },
      last.revision
    )
  }
}
