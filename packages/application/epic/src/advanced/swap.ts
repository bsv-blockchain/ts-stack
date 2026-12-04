import { eachInOrder } from '../core/sequence.js'
import { readTokenOutput } from '@bsv/color-permission-module'
import {
  Transaction,
  UnlockingScript,
  Utils,
  type TransactionInput,
  type TransactionOutput,
  type WalletInterface
} from '@bsv/sdk'
import {
  MAX_BODY,
  decodePayload,
  encodeCanonical,
  isMap,
  type EpicMap,
  type EpicValue
} from '../core/index.js'
import {
  MAX_COLOR,
  MAX_MONEY,
  URI,
  bytes,
  decimal,
  fields,
  hexOf,
  input,
  key,
  markerPayload,
  op,
  outpoint,
  output,
  outputBytes,
  p2pkh,
  push,
  requireValue,
  same,
  size,
  source,
  sourceID,
  tokenPrefix,
  uniqueInputs,
  verifyInput,
  witness,
  type Bytes
} from './bitcoin.js'

export interface SwapLeg {
  asset: string
  units: bigint
}
export function swapLeg(v: EpicValue): SwapLeg {
  requireValue(isMap(v), 'Invalid swap leg')
  fields(v, 'asset amount')
  requireValue(
    typeof v.asset === 'string' &&
      (v.asset === 'bsv' || (v.asset.length === 66 && /^[0-9a-f]{64}_0$/.test(v.asset))),
    'Invalid swap asset'
  )
  return { asset: v.asset, units: decimal(v.amount, v.asset === 'bsv' ? MAX_MONEY : MAX_COLOR) }
}
/** Canonical offer/receipt balance. Requires caller to verify the PKH derivation and topical admission. */
export function swapBalance(leg: SwapLeg, pkh: Bytes): TransactionOutput {
  return leg.asset === 'bsv'
    ? output(Number(leg.units), p2pkh(pkh))
    : output(1, bytes(tokenPrefix(leg.asset, leg.units), p2pkh(pkh)))
}
export function swapOutputs(payload: Bytes, custodyPKH: Bytes): TransactionOutput[] {
  const { p } = decodePayload(payload),
    give = swapLeg(p.give),
    want = swapLeg(p.want)
  requireValue(p.profile === URI + 'swap-offer' && give.asset !== want.asset, 'Invalid swap offer')
  return [
    output(1, bytes(push(payload), op('DROP'), push(key(p.payee)), op('CHECKSIG'))),
    swapBalance(give, custodyPKH)
  ]
}
/** Parse native and BRC-162 value outputs including optional token metadata, validating the actual custody remainder. */
export function readSwapBalance(
  o: TransactionOutput,
  txid: string,
  index: number
): SwapLeg & { pkh: Bytes } {
  outputBytes(o)
  const raw = o.lockingScript.toBinary(),
    pkh = Uint8Array.from(raw.slice(-22, -2))
  if (raw.length === 25 && same(raw, p2pkh(pkh)))
    return { asset: 'bsv', units: BigInt(o.satoshis!), pkh }
  const token = readTokenOutput(o.lockingScript, { txid, vout: index })
  requireValue(
    o.satoshis === 1 &&
      token?.encoding === 'brc162' &&
      token.role === 'value' &&
      !token.deploy &&
      token.pubKeyHash &&
      same(token.pubKeyHash, pkh),
    'Invalid token balance'
  )
  return { asset: token.assetId, units: token.amount, pkh }
}
export function swapLotPKH(tx: Transaction, payload: Bytes): Bytes {
  requireValue(tx.outputs[0] && tx.outputs[1], 'Missing swap lot')
  const lot = readSwapBalance(tx.outputs[1], tx.id('hex'), 1),
    give = swapLeg(decodePayload(payload).p.give)
  requireValue(
    lot.asset === give.asset &&
      lot.units === give.units &&
      same(outputBytes(swapOutputs(payload, lot.pkh)[0]), outputBytes(tx.outputs[0])),
    'Invalid lot or marker'
  )
  return lot.pkh
}
export interface SwapEvidence {
  confirmAndCheckLive(i: TransactionInput): Promise<void>
  /** Resolve token lineage, topical eligibility and owner; bind exactly to this prevout. */
  funding(i: TransactionInput): Promise<SwapLeg & { pkh: Bytes }>
  /** Derive beneficiary outputs from actual remittance, signing identity and receiving mode. */
  recipient(receipt: EpicMap, leg: SwapLeg, index: 0 | 1): Promise<Bytes>
  preflight(tx: Transaction, assets: string[]): Promise<void>
}
export interface SwapReview {
  issuance: Transaction
  code: Bytes
  tx: Transaction
  giveReceipt: EpicMap
  wantReceipt: EpicMap
  until: number
  now: number
  maximumFee: number
  evidence: SwapEvidence
}
type SwapStage = 'construct' | 'fill' | 'complete'
type SwapReviewPolicy = Pick<SwapReview, 'issuance' | 'maximumFee' | 'evidence'>

function checkInputWitness(tx: Transaction, n: number, stage: SwapStage) {
  const i = tx.inputs[n]
  if (stage === 'complete' || (stage === 'fill' && n >= 2)) {
    const chunks = i.unlockingScript?.chunks
    requireValue(
      chunks?.length === (n === 0 ? 1 : 2) && chunks[0].data?.at(-1) === 65,
      'Expected ALL|FORKID'
    )
    verifyInput(tx, n)
  } else
    requireValue(
      !i.unlockingScript?.toBinary().length,
      'Unexpected input signature before approval'
    )
}
class SwapBalances {
  readonly assets = new Map<string, bigint>()
  readonly custody = new Map<string, Set<string>>()
  takerNative = 0n
  record(leg: SwapLeg, direction: 1n | -1n) {
    if (leg.asset !== 'bsv')
      this.assets.set(leg.asset, (this.assets.get(leg.asset) ?? 0n) + direction * leg.units)
  }
  addFunding(coin: SwapLeg & { pkh: Bytes }, index: number) {
    this.record(coin, 1n)
    if (index < 2) return
    if (coin.asset === 'bsv') this.takerNative += coin.units
    const set = this.custody.get(coin.asset) ?? new Set<string>()
    set.add(hexOf(coin.pkh))
    this.custody.set(coin.asset, set)
  }
  deductChange(tx: Transaction) {
    for (let n = 2; n < tx.outputs.length; n++) {
      const coin = readSwapBalance(tx.outputs[n], tx.id('hex'), n)
      requireValue(
        coin.units > 0n && this.custody.get(coin.asset)?.has(hexOf(coin.pkh)),
        'Unauthorized change'
      )
      this.record(coin, -1n)
      if (coin.asset === 'bsv') this.takerNative -= coin.units
    }
  }
}
async function checkedSwapFunding(
  i: TransactionInput,
  evidence: SwapEvidence,
  give: SwapLeg,
  want: SwapLeg,
  n: number
) {
  const prev = await evidence.funding(i),
    actual = readSwapBalance(source(i), sourceID(i), i.sourceOutputIndex)
  requireValue(
    prev.units > 0n &&
      prev.asset === actual.asset &&
      prev.units === actual.units &&
      same(actual.pkh, prev.pkh),
    'Source proof differs from actual value/script'
  )
  if (n === 1)
    requireValue(prev.asset === give.asset && prev.units === give.units, 'Wrong offer lot')
  requireValue([give.asset, want.asset, 'bsv'].includes(prev.asset), 'Unapproved input asset')
  return prev
}
async function checkSwapReceipt(
  tx: Transaction,
  evidence: SwapEvidence,
  n: 0 | 1,
  leg: SwapLeg,
  receipt: EpicMap
) {
  const actual = readSwapBalance(tx.outputs[n], tx.id('hex'), n)
  const receiver = await evidence.recipient(receipt, leg, n)
  requireValue(
    receipt.outputIndex === n &&
      actual.units === leg.units &&
      actual.asset === leg.asset &&
      same(actual.pkh, receiver),
    'Incorrect swap receipt'
  )
}
export async function validateSwap(a: SwapReview, stage: SwapStage): Promise<void> {
  const { tx, evidence, issuance } = a,
    payload = markerPayload(issuance, a.code),
    { p } = decodePayload(payload)
  const give = swapLeg(p.give),
    want = swapLeg(p.want)
  swapLotPKH(issuance, payload)
  requireValue(
    Number.isSafeInteger(a.now) &&
      Number.isSafeInteger(a.until) &&
      a.now >= 0 &&
      a.until > a.now &&
      a.until - a.now <= 300,
    'Expired or invalid reservation'
  )
  requireValue(
    tx.inputs.length >= 3 &&
      tx.outputs.length >= 2 &&
      [0, 1].every(n => same(outpoint(input(issuance, n)), outpoint(tx.inputs[n]))),
    'Wrong offer sources'
  )
  uniqueInputs(tx)
  const balances = new SwapBalances()
  await eachInOrder(tx.inputs, async (i, n) => {
    await evidence.confirmAndCheckLive(i)
    if (n > 0) balances.addFunding(await checkedSwapFunding(i, evidence, give, want, n), n)
    checkInputWitness(tx, n, stage)
  })
  await Promise.all([
    checkSwapReceipt(tx, evidence, 0, give, a.giveReceipt),
    checkSwapReceipt(tx, evidence, 1, want, a.wantReceipt)
  ])
  balances.record(give, -1n)
  balances.record(want, -1n)
  if (want.asset === 'bsv') balances.takerNative -= want.units
  balances.deductChange(tx)
  requireValue(
    [...balances.assets.values()].every(v => v === 0n),
    'Token conservation'
  )
  const fee =
    tx.inputs.reduce((s, i) => s + BigInt(source(i).satoshis!), 0n) -
    tx.outputs.reduce((s, o) => s + BigInt(o.satoshis!), 0n)
  requireValue(
    Number.isSafeInteger(a.maximumFee) &&
      a.maximumFee >= 0 &&
      balances.takerNative >= 0n &&
      fee >= 1n &&
      fee <= BigInt(a.maximumFee),
    'Swap fee outside approval'
  )
  await evidence.preflight(
    tx,
    [give.asset, want.asset].filter(asset => asset !== 'bsv')
  )
}

export interface FillFields {
  chain: Bytes
  code: Bytes
  attempt: Bytes
  taker: Bytes
  maker: Bytes
  until: number
  tx: Transaction
  sources: Bytes[]
  giveReceipt: EpicMap
  wantReceipt: EpicMap
}
function fillMap(f: FillFields): EpicMap {
  requireValue(
    Number.isSafeInteger(f.until) &&
      f.until > 0 &&
      f.sources.length === f.tx.inputs.length &&
      f.sources.every(b => b.length > 0),
    'Invalid fill'
  )
  return {
    op: 'fill',
    code: size(f.code, 20),
    attempt: size(f.attempt, 32),
    until: f.until,
    tx: Uint8Array.from(f.tx.toBinary()),
    sources: f.sources,
    giveReceipt: f.giveReceipt,
    wantReceipt: f.wantReceipt
  }
}
function fillAuth(f: FillFields, body: EpicMap) {
  return {
    protocolID: [2, 'epic swap fill'] as [2, string],
    keyID: Utils.toBase64(Array.from(f.attempt)),
    data: Array.from(
      encodeCanonical([
        'EPIC swap fill v1',
        size(f.chain, 32),
        f.code,
        f.attempt,
        URI + 'swap-offer',
        key(f.taker),
        key(f.maker),
        body
      ])
    )
  }
}
async function signSwapFill(
  wallet: Pick<WalletInterface, 'createSignature'>,
  f: FillFields
): Promise<EpicMap> {
  const body = fillMap(f)
  const { signature } = await wallet.createSignature({
    ...fillAuth(f, body),
    counterparty: hexOf(f.maker)
  })
  const signed = { ...body, sig: Uint8Array.from(signature) }
  requireValue(encodeCanonical(signed).length <= MAX_BODY, 'Fill too large')
  return signed
}
export async function verifySwapFill(
  wallet: Pick<WalletInterface, 'verifySignature'>,
  f: FillFields,
  sig: Bytes
): Promise<void> {
  const result = await wallet.verifySignature({
    ...fillAuth(f, fillMap(f)),
    signature: Array.from(sig),
    counterparty: hexOf(f.taker)
  })
  requireValue(result.valid, 'Invalid signed swap fill')
}

/** Prepare unsigned maker inputs and taker funding according to the independently derived remittances. */
export async function buildSwapPlan(
  a: Omit<SwapReview, 'tx'>,
  funding: TransactionInput[],
  change: TransactionOutput[]
): Promise<Transaction> {
  const { p } = decodePayload(markerPayload(a.issuance, a.code)),
    give = swapLeg(p.give),
    want = swapLeg(p.want)
  const tx = new Transaction(
    1,
    [input(a.issuance, 0), input(a.issuance, 1), ...funding],
    [
      swapBalance(give, await a.evidence.recipient(a.giveReceipt, give, 0)),
      swapBalance(want, await a.evidence.recipient(a.wantReceipt, want, 1)),
      ...change
    ],
    0
  )
  await validateSwap({ ...a, tx }, 'construct')
  return tx
}
export interface SwapAuthorization {
  /** Compare all fields to the original authenticated ready reservation, including identities, issuance, until and attempt. */
  reservation(f: FillFields): Promise<void>
  /** Independently evaluate confirmed BEEF ancestry on the issuance network; return its exact proven parent. */
  provenParent(proof: Bytes, source: TransactionInput): Promise<Transaction>
  /** Check every enclosing body (including final BEEF, receipts and any facilitated wrapper) with worst-case signature sizes. */
  checkWireSizes(f: FillFields): Promise<void>
  now(): number
}
export type SwapSignature = (tx: Transaction, index: number) => Promise<UnlockingScript>
function freshTx(tx: Transaction): Transaction {
  const clone = Transaction.fromBinary(tx.toBinary())
  clone.inputs.forEach((i, n) => {
    i.sourceTransaction = tx.inputs[n].sourceTransaction
  })
  return clone
}
async function prepareFill(f: FillFields, policy: SwapAuthorization, review: SwapReviewPolicy) {
  const tx = freshTx(f.tx)
  const { p } = decodePayload(markerPayload(review.issuance, f.code))
  requireValue(same(key(p.payee), key(f.maker)), 'Maker differs from issuance')
  fillMap(f)
  await eachInOrder(tx.inputs, async (i, n) => {
    i.sourceTransaction = await policy.provenParent(f.sources[n], i)
    source(i)
  })
  await policy.reservation(f)
  checkSwapMessageSizes({ ...f, tx }, p.facilitator !== undefined)
  await policy.checkWireSizes({ ...f, tx })
  return {
    ...review,
    tx,
    code: f.code,
    giveReceipt: f.giveReceipt,
    wantReceipt: f.wantReceipt,
    until: f.until,
    now: policy.now()
  }
}
/** Retain the returned exact fill before delivery. Retries send these same bytes. */
export async function authorizeSwapFill(
  f: FillFields,
  policy: SwapAuthorization,
  review: SwapReviewPolicy,
  sign: SwapSignature,
  wallet: Pick<WalletInterface, 'createSignature' | 'getPublicKey'>
): Promise<{ body: EpicMap; partial: Transaction }> {
  requireValue(
    (await wallet.getPublicKey({ identityKey: true })).publicKey === hexOf(key(f.taker)),
    'Taker identity differs from signing wallet'
  )
  const a = await prepareFill(f, policy, review)
  await validateSwap(a, 'construct')
  await eachInOrder(a.tx.inputs.slice(2), async (i, index) => {
    requireValue(policy.now() < f.until, 'Expired before taker signature')
    i.unlockingScript = await sign(freshTx(a.tx), index + 2)
  })
  await validateSwap({ ...a, now: policy.now() }, 'fill')
  requireValue(policy.now() < f.until, 'Expired before fill')
  return { body: await signSwapFill(wallet, { ...f, tx: a.tx }), partial: a.tx }
}
/** Compare the original partial bytes to the final transaction, blanking only the maker's two signatures. */
/** Compare the complete transaction with the retained taker fill, leaving only the two maker witnesses open. */
export function matchesSwapFill(partial: Transaction, final: Transaction): boolean {
  if (final.inputs.length < 3) return false
  const withoutMaker = freshTx(final)
  for (const n of [0, 1]) withoutMaker.inputs[n].unlockingScript = new UnlockingScript()
  return same(partial.toBinary(), withoutMaker.toBinary())
}
export function verifyCompletedSwap(partial: Transaction, final: Transaction): void {
  requireValue(matchesSwapFill(partial, final), 'Final transaction differs from retained fill')
  final.inputs.forEach((_, n) => {
    requireValue(
      final.inputs[n].unlockingScript?.chunks[0]?.data?.at(-1) === 65,
      'Missing ALL|FORKID signature'
    )
    verifyInput(final, n)
  })
}
export interface MakerSwapPolicy extends SwapAuthorization {
  /** Atomically claim these exact canonical signed request bytes against the active original reservation. */
  claim(f: FillFields, signedRequest: Bytes): Promise<void>
  /** Persist the final raw bytes and txid before returning. Reconcile the same raw transaction after restarts. */
  persist(f: FillFields, final: Bytes, txid: string): Promise<void>
  /** Initiate chain, EPIC and every distinct asset-topic publication before the exclusive deadline. */
  publish(f: FillFields, tx: Transaction, assets: string[]): Promise<void>
}
export async function countersignSwapFill(
  f: FillFields,
  sig: Bytes,
  policy: MakerSwapPolicy,
  review: SwapReviewPolicy,
  sign: SwapSignature,
  wallet: Pick<WalletInterface, 'verifySignature'>
): Promise<Transaction> {
  const a = await prepareFill(f, policy, review)
  await verifySwapFill(wallet, { ...f, tx: a.tx }, sig)
  await validateSwap({ ...a, now: policy.now() }, 'fill')
  await policy.claim(f, encodeCanonical({ ...fillMap(f), sig }))
  await eachInOrder([0, 1], async n => {
    requireValue(policy.now() < f.until, 'Expired before maker signature')
    a.tx.inputs[n].unlockingScript = await sign(freshTx(a.tx), n)
  })
  verifyCompletedSwap(f.tx, a.tx)
  await validateSwap({ ...a, now: policy.now() }, 'complete')
  await policy.persist(f, a.tx.toUint8Array(), a.tx.id('hex'))
  requireValue(policy.now() < f.until, 'Publication deadline elapsed; retain signed exposure')
  const { p } = decodePayload(markerPayload(review.issuance, f.code))
  await policy.publish(
    f,
    a.tx,
    [swapLeg(p.give).asset, swapLeg(p.want).asset].filter(id => id !== 'bsv')
  )
  return a.tx
}

/** Parse the exact taker-signed request in the authenticated session and original reservation. */
export function readSwapFill(
  body: EpicMap,
  binding: Pick<FillFields, 'chain' | 'code' | 'attempt' | 'taker' | 'maker' | 'until'>
): { fields: FillFields; signature: Bytes } {
  fields(body, 'op code attempt until tx sources giveReceipt wantReceipt sig')
  requireValue(
    body.op === 'fill' &&
      same(size(body.code, 20), binding.code) &&
      same(size(body.attempt, 32), binding.attempt) &&
      body.until === binding.until,
    'Fill differs from original reservation'
  )
  requireValue(
    body.tx instanceof Uint8Array &&
      Array.isArray(body.sources) &&
      body.sources.every((s): s is Bytes => s instanceof Uint8Array && s.length > 0) &&
      isMap(body.giveReceipt) &&
      isMap(body.wantReceipt) &&
      body.sig instanceof Uint8Array &&
      body.sig.length >= 8 &&
      body.sig.length <= 72,
    'Malformed signed fill'
  )
  const tx = Transaction.fromBinary(body.tx)
  requireValue(
    same(new Transaction(tx.version, tx.inputs, tx.outputs, tx.lockTime).toBinary(), body.tx),
    'Noncanonical or trailing transaction bytes'
  )
  const f = {
    ...binding,
    tx,
    sources: body.sources,
    giveReceipt: body.giveReceipt,
    wantReceipt: body.wantReceipt
  }
  fillMap(f)
  return { fields: f, signature: body.sig }
}
export async function reviewPartialSwap(
  f: FillFields,
  policy: SwapAuthorization,
  review: SwapReviewPolicy
): Promise<Transaction> {
  const a = await prepareFill(f, policy, review)
  await validateSwap(a, 'fill')
  return a.tx
}
export function swapDelivery(final: Bytes, txid: Bytes, receipt: EpicMap): Bytes {
  return encodeCanonical({
    version: 1,
    txid: size(txid, 32),
    beef: final,
    outputs: [receipt],
    lifecycles: []
  })
}
/** Serialize upper bounds with the same SDK ordinary BEEF encoding used in finalization. All sources must be attached. */
export function checkSwapMessageSizes(f: FillFields, facilitated: boolean): void {
  const tx = freshTx(f.tx),
    dummy = new Uint8Array(73).fill(1),
    pk = new Uint8Array(33).fill(2)
  for (let n = 2; n < tx.inputs.length; n++)
    if (!tx.inputs[n].unlockingScript?.toBinary().length)
      tx.inputs[n].unlockingScript = witness(dummy, pk)
  const fill = encodeCanonical({ ...fillMap({ ...f, tx }), sig: dummy.slice(1) })
  const id = new Uint8Array(32)
  if (facilitated) encodeCanonical({ kind: 'fill', plan: id, request: fill, taker: f.taker })
  tx.inputs[0].unlockingScript = witness(dummy)
  tx.inputs[1].unlockingScript = witness(dummy, pk)
  const final = Uint8Array.from(tx.toBEEF())
  swapDelivery(final, id, f.giveReceipt)
  swapDelivery(final, id, f.wantReceipt)
  const status: EpicMap = {
    code: f.code,
    attempt: f.attempt,
    state: 'accepted',
    txid: id,
    vout: 1,
    rev: Number.MAX_SAFE_INTEGER,
    final
  }
  if (facilitated) status.proof = { id, sig: dummy.slice(1), deliveryHash: id }
  encodeCanonical(status)
}
