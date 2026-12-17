import { eachInOrder } from '../core/sequence.js'
import {
  Transaction,
  type TransactionInput,
  type UnlockingScript,
  type TransactionOutput,
  type WalletInterface,
  type WalletProtocol
} from '@bsv/sdk'
import { compare, decodeCanonical, encodeCanonical } from '../core/index.js'
import {
  campaignGuard,
  campaignOutputs,
  campaignTag,
  campaignTarget,
  campaignTerms,
  guardCode,
  markerCode,
  type CampaignTerms
} from './assurance-scripts.js'
import {
  bytes,
  checkSignature,
  empty,
  hash160,
  hash256,
  input,
  join,
  key,
  markerPayload,
  outpoint,
  outputBytes,
  p2pkh,
  preimage,
  requireValue,
  same,
  size,
  uniqueInputs,
  source,
  verifyInput,
  witness,
  type Bytes
} from './bitcoin.js'

/** The host verifies chain anchoring, actual UTXO/known-conflict status and topical lineage.
 * The SDK also recomputes the source identity, script, quantity and signature before use. */
export interface VerifiedCoin {
  parent: Transaction
  owner: Bytes
  units: bigint
  beef: Bytes
  colorProof?: Bytes
}
export interface CampaignEvidence {
  assertActive(issuance: Transaction): Promise<void>
  source(
    outpoint: Bytes,
    asset: string,
    live: boolean,
    provided?: { beef: Bytes; colorProof?: Bytes }
  ): Promise<VerifiedCoin>
  /** Check the complete signed transaction, prospective admissions, processing fee and every required submission/BEEF size. */
  approveSettlement(tx: Transaction, asset: string): Promise<void>
  approveDestination(
    output: ReturnType<typeof campaignTarget>,
    asset: string,
    units: bigint
  ): Promise<void>
}
export interface CampaignPledge {
  v: 1
  chain: Bytes
  code: Bytes
  marker: Bytes
  source: Bytes
  key: Bytes
  sig: Bytes
  beef: Bytes
  colorProof?: Bytes
}
export type PledgeSigner = (digest: Bytes) => Promise<Bytes>
export function walletPledgeSigner(
  wallet: WalletInterface,
  protocolID: WalletProtocol,
  keyID: string,
  counterparty: string
): PledgeSigner {
  return async digest =>
    Uint8Array.from(
      (
        await wallet.createSignature({
          protocolID,
          keyID,
          counterparty,
          hashToDirectlySign: Array.from(digest)
        })
      ).signature
    )
}
export function encodePledge(offer: CampaignPledge): Bytes {
  const raw = encodeCanonical({ ...offer })
  requireValue(raw.length <= 16000000, 'Pledge exceeds transport limit')
  return raw
}
export function decodePledge(raw: Bytes): CampaignPledge {
  requireValue(raw.length <= 16000000, 'Pledge exceeds transport limit')
  const value = decodeCanonical(raw)
  requireValue(
    typeof value === 'object' && value !== null && !Array.isArray(value),
    'Invalid pledge'
  )
  const v = value as Record<string, unknown>
  const names = ['v', 'chain', 'code', 'marker', 'source', 'key', 'sig', 'beef']
  requireValue(
    Object.keys(v).every(k => names.includes(k) || k === 'colorProof') &&
      names.every(k => Object.hasOwn(v, k)) &&
      v.v === 1,
    'Unexpected pledge fields'
  )
  requireValue(
    v.beef instanceof Uint8Array &&
      v.beef.length > 0 &&
      v.sig instanceof Uint8Array &&
      v.sig.length <= 73,
    'Invalid evidence or signature'
  )
  const offer: CampaignPledge = {
    v: 1,
    chain: size(v.chain, 32),
    code: size(v.code, 20),
    marker: size(v.marker, 36),
    source: size(v.source, 36),
    key: key(v.key),
    sig: v.sig,
    beef: v.beef
  }
  if ('colorProof' in v) {
    requireValue(
      v.colorProof instanceof Uint8Array && v.colorProof.length > 0,
      'Missing token proof'
    )
    offer.colorProof = v.colorProof
  }
  return offer
}
function checkCoin(t: CampaignTerms, ref: Bytes, coin: VerifiedCoin) {
  const n = new DataView(ref.buffer, ref.byteOffset, ref.byteLength).getUint32(32, true)
  const i = input(coin.parent, n),
    o = coin.parent.outputs[n]
  requireValue(same(outpoint(i), ref), 'Source proof is for another outpoint')
  const listed = t.coins?.find(c => same(c.outpoint, ref))
  const units = listed?.units ?? BigInt(o.satoshis!)
  requireValue(
    (!t.coins || listed) &&
      units > 0n &&
      coin.units === units &&
      o.satoshis === (t.asset === 'bsv' ? Number(units) : 1),
    'Source value or asset evidence differs'
  )
  const script = t.coins
    ? campaignGuard(coin.owner, t.asset, units)
    : p2pkh(hash160(key(coin.owner)))
  requireValue(same(o.lockingScript.toBinary(), script), 'Unexpected funding script')
  return i
}
async function context(issuance: Transaction, digest: Bytes, e: CampaignEvidence, now: number) {
  const payload = markerPayload(issuance, digest),
    t = campaignTerms(payload),
    outputs = campaignOutputs(payload)
  requireValue(
    outputs.every(
      (o, i) => issuance.outputs[i] && same(outputBytes(o), outputBytes(issuance.outputs[i]))
    ),
    'Campaign issuance differs'
  )
  requireValue(Number.isSafeInteger(now) && now >= 0 && now < t.expires, 'Expired campaign')
  await e.assertActive(issuance)
  await e.approveDestination(campaignTarget(t), t.asset, t.goal)
  await eachInOrder(t.coins ?? [], async coin => {
    checkCoin(t, coin.outpoint, await e.source(coin.outpoint, t.asset, false))
  })
  return { t, marker: outpoint(input(issuance, 0)) }
}
export async function createPledge(args: {
  issuance: Transaction
  code: Bytes
  chain: Bytes
  source: Bytes
  now: number
  evidence: CampaignEvidence
  sign: PledgeSigner
}): Promise<CampaignPledge> {
  const { issuance, code, chain, evidence } = args
  size(chain, 32)
  size(args.source, 36)
  const { t, marker } = await context(issuance, code, evidence, args.now)
  const coin = await evidence.source(args.source, t.asset, true)
  requireValue(
    coin.beef.length > 0 && (t.asset === 'bsv' || !!coin.colorProof?.length),
    'Missing source evidence'
  )
  const tx = new Transaction(
    1,
    [checkCoin(t, args.source, coin)],
    [campaignTarget(t), campaignTag(marker)],
    0
  )
  const offer: CampaignPledge = {
    v: 1,
    chain,
    code,
    marker,
    source: args.source,
    key: coin.owner,
    sig: new Uint8Array(73),
    beef: coin.beef
  }
  if (t.asset !== 'bsv') offer.colorProof = coin.colorProof
  encodePledge(offer)
  const digest = hash256(preimage(tx, 0, undefined, 193))
  offer.sig = bytes(await args.sign(digest), [193])
  checkSignature(offer.sig, coin.owner, digest, 193)
  return decodePledge(encodePledge(offer))
}
export async function assemblePledges(args: {
  issuance: Transaction
  code: Bytes
  chain: Bytes
  offers: Bytes[]
  now: number
  evidence: CampaignEvidence
}): Promise<Transaction> {
  const { issuance, code, chain, evidence } = args
  const { t, marker } = await context(issuance, code, evidence, args.now)
  const offers = args.offers.map(decodePledge).sort((a, b) => compare(a.source, b.source))
  requireValue(offers.length > 0, 'No pledges')
  const ins = t.coins ? [input(issuance, 0), input(issuance, 1)] : []
  let total = 0n
  await eachInOrder(offers, async offer => {
    requireValue(
      same(chain, offer.chain) &&
        same(marker, offer.marker) &&
        same(code, offer.code) &&
        (t.asset === 'bsv') === (offer.colorProof === undefined),
      'Incompatible campaign offer'
    )
    const coin = await evidence.source(offer.source, t.asset, true, offer)
    requireValue(same(coin.owner, offer.key), 'Unexpected funding key')
    ins.push(checkCoin(t, offer.source, coin))
    total += coin.units
  })
  requireValue(
    t.coins ? total === t.goal : total >= t.goal && total - t.goal <= BigInt(t.fee),
    'Goal or fee mismatch'
  )
  const tx = new Transaction(1, ins, [campaignTarget(t), campaignTag(marker)], 0)
  uniqueInputs(tx)
  const points = join(ins.map(outpoint))
  if (t.coins) {
    const flags = t.coins
      .map(c => (offers.some(o => same(o.source, c.outpoint)) ? Uint8Array.of(1) : empty))
      .reverse()
    tx.inputs[0].unlockingScript = witness(...flags, preimage(tx, 0, markerCode()), empty)
    tx.inputs[1].unlockingScript = witness(
      join(offers.map(o => o.source)),
      preimage(tx, 1, markerCode())
    )
  }
  for (const [idx, offer] of offers.entries()) {
    const n = idx + (t.coins ? 2 : 0)
    checkSignature(offer.sig, offer.key, hash256(preimage(tx, n, undefined, 193)), 193)
    tx.inputs[n].unlockingScript = t.coins
      ? witness(offer.sig, outputBytes(tx.outputs[0]), points, preimage(tx, n, guardCode()), empty)
      : witness(offer.sig, offer.key)
  }
  await evidence.approveSettlement(tx, t.asset)
  return tx
}

export interface ReclaimFunding {
  input: TransactionInput
  sign: (tx: Transaction, index: number) => Promise<UnlockingScript>
}
function reclaimFee(inputs: TransactionInput[], outputs: TransactionOutput[], maximum: number) {
  const total = inputs.reduce((sum, i) => sum + BigInt(source(i).satoshis!), 0n)
  const paid = outputs.reduce((sum, o) => {
    outputBytes(o)
    return sum + BigInt(o.satoshis!)
  }, 0n)
  requireValue(total >= paid && total - paid <= BigInt(maximum), 'Reclaim fee outside approval')
}
async function signReclaimFunding(tx: Transaction, extra: ReclaimFunding[]) {
  await eachInOrder(extra, async (f, j) => {
    const n = tx.inputs.length - extra.length + j
    tx.inputs[n].unlockingScript = await f.sign(tx, n)
    verifyInput(tx, n)
  })
}

/** Revokes the marker without attaching any pledge. Native pledges already released can still settle. */
export async function cancelCampaign(args: {
  issuance: Transaction
  code: Bytes
  outputs: TransactionOutput[]
  feeFunding?: ReclaimFunding[]
  maximumFee: number
  assertLive: (parent: Transaction, vout: number) => Promise<void>
  sign: PledgeSigner
}): Promise<Transaction> {
  const payload = markerPayload(args.issuance, args.code),
    t = campaignTerms(payload),
    expected = campaignOutputs(payload)
  requireValue(
    expected.every(
      (o, i) =>
        args.issuance.outputs[i] && same(outputBytes(o), outputBytes(args.issuance.outputs[i]))
    ),
    'Campaign marker or reserve differs'
  )
  requireValue(
    args.outputs.length > 0 && Number.isSafeInteger(args.maximumFee) && args.maximumFee >= 0,
    'Invalid cancellation'
  )
  const extra = args.feeFunding ?? []
  requireValue(
    !t.coins || extra.length === 0,
    'One-shot cancellation allows only the marker and reserve'
  )
  const ins = [...expected.map((_, n) => input(args.issuance, n)), ...extra.map(f => f.input)]
  await eachInOrder(ins, async i => {
    source(i)
    await args.assertLive(i.sourceTransaction!, i.sourceOutputIndex)
  })
  const tx = new Transaction(1, ins, args.outputs, 0)
  uniqueInputs(tx)
  reclaimFee(tx.inputs, tx.outputs, args.maximumFee)
  const digest = hash256(preimage(tx, 0)),
    sig = bytes(await args.sign(digest), [65])
  checkSignature(sig, t.key, digest, 65)
  tx.inputs[0].unlockingScript = t.coins
    ? witness(sig, preimage(tx, 0, markerCode()), Uint8Array.of(1))
    : witness(sig)
  if (t.coins) tx.inputs[1].unlockingScript = witness(empty, preimage(tx, 1, markerCode()))
  await signReclaimFunding(tx, extra)
  return tx
}

/** Verify a single portable offer against its original fixed outputs, regardless of whether enough pledges arrived. */
export async function inspectPledge(args: {
  issuance: Transaction
  code: Bytes
  chain: Bytes
  offer: Bytes
  now: number
  evidence: CampaignEvidence
}) {
  const { t, marker } = await context(args.issuance, args.code, args.evidence, args.now),
    offer = decodePledge(args.offer)
  requireValue(
    same(offer.chain, size(args.chain, 32)) &&
      same(offer.code, args.code) &&
      same(offer.marker, marker) &&
      (t.asset === 'bsv') === (offer.colorProof === undefined),
    'Incompatible campaign pledge'
  )
  const coin = await args.evidence.source(offer.source, t.asset, true, offer)
  requireValue(same(coin.owner, offer.key), 'Wrong source owner')
  const tx = new Transaction(
    1,
    [checkCoin(t, offer.source, coin)],
    [campaignTarget(t), campaignTag(marker)],
    0
  )
  checkSignature(offer.sig, offer.key, hash256(preimage(tx, 0, undefined, 193)), 193)
  return { source: offer.source, units: coin.units, asset: t.asset }
}
/** Independent owner spends the pledged coin before a competing settlement confirms. No creator signature is needed. */
export async function withdrawGuardedCoin(args: {
  coin: VerifiedCoin
  source: Bytes
  asset: string
  outputs: TransactionOutput[]
  feeFunding?: ReclaimFunding[]
  maximumFee: number
  sign: PledgeSigner
  approve: (tx: Transaction, asset: string) => Promise<void>
}): Promise<Transaction> {
  const n = new DataView(size(args.source, 36).buffer, args.source.byteOffset, 36).getUint32(
    32,
    true
  )
  const i = input(args.coin.parent, n),
    o = args.coin.parent.outputs[n],
    { coin, asset } = args
  requireValue(
    same(outpoint(i), args.source) &&
      same(o.lockingScript.toBinary(), campaignGuard(coin.owner, asset, coin.units)),
    'Wrong guarded output'
  )
  requireValue(
    args.outputs.length > 0 && Number.isSafeInteger(args.maximumFee) && args.maximumFee >= 0,
    'Invalid withdrawal'
  )
  const extra = args.feeFunding ?? [],
    tx = new Transaction(1, [i, ...extra.map(f => f.input)], args.outputs, 0)
  uniqueInputs(tx)
  reclaimFee(tx.inputs, tx.outputs, args.maximumFee)
  await args.approve(tx, asset)
  const digest = hash256(preimage(tx, 0)),
    sig = bytes(await args.sign(digest), [65])
  checkSignature(sig, coin.owner, digest, 65)
  i.unlockingScript = witness(sig, Uint8Array.of(1))
  await signReclaimFunding(tx, extra)
  return tx
}
