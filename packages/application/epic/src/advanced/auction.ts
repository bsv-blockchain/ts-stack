import { Transaction, type TransactionInput } from '@bsv/sdk'
import {
  auctionFunding,
  auctionOutputs,
  auctionPermit,
  auctionPot,
  auctionState,
  auctionTerms,
  type AuctionTerms
} from './auction-scripts.js'
import {
  FINAL,
  MAX_MONEY,
  bytes,
  empty,
  hex,
  input,
  le,
  markerPayload,
  outpoint,
  output,
  outputBytes,
  p2pkh,
  preimage,
  requireValue,
  same,
  size,
  source,
  tokenPrefix,
  uint,
  uniqueInputs,
  verifyInput,
  witness,
  type Bytes
} from './bitcoin.js'

export interface AuctionEvidence {
  /** Verify the transaction and its confirmed place on the intended chain, including provenance and applicable topic admission. */
  confirm(tx: Transaction): Promise<void>
  /** Recheck currently unspent, conflict-free status of this specific outpoint. */
  live(input: TransactionInput): Promise<void>
  /** Verify asset deployment, available units and applicable topic rules, and local valuation. */
  approveLot(tx: Transaction, index: number, asset: string, units: bigint): Promise<void>
}
export interface AuctionHistory {
  issuance: Transaction
  digest: Bytes
  raises: Transaction[]
}
function initial(h: AuctionHistory): AuctionTerms {
  const payload = markerPayload(h.issuance, h.digest)
  requireValue(
    auctionOutputs(payload).every(
      (o, i) => h.issuance.outputs[i] && same(outputBytes(h.issuance.outputs[i]), outputBytes(o))
    ),
    'Incorrect auction issuance'
  )
  return auctionTerms(payload)
}
function state(t: AuctionTerms, head: Transaction) {
  const script = Uint8Array.from(head.outputs[1].lockingScript.toBinary()),
    offset = tokenPrefix(t.asset, t.amount).length + 4,
    md = script.slice(offset, offset + 81)
  requireValue(same(script, auctionState(t, md)), 'Incorrect lot covenant')
  const high = uint(md.slice(1, 9))
  requireValue(
    head.outputs[1].satoshis === 1 &&
      same(head.outputs[2].lockingScript.toBinary(), auctionPot()) &&
      BigInt(head.outputs[2].satoshis!) === high + BigInt(t.fee),
    'Incorrect pot'
  )
  return {
    round: md[0],
    high,
    owner: md.slice(9, 29),
    refund: md.slice(29, 49),
    root: md.slice(49)
  }
}
async function checkedHead(h: AuctionHistory, e: AuctionEvidence) {
  const t = initial(h),
    root = hex(h.issuance.id('hex')).reverse()
  requireValue(h.raises.length <= 32, 'Too many raises')
  await e.confirm(h.issuance)
  let head = h.issuance
  for (const [i, tx] of h.raises.entries()) {
    requireValue(
      tx.version === 1 &&
        tx.lockTime === 0 &&
        tx.inputs.length === 3 &&
        tx.toBinary().length <= 12288 &&
        [1, 2].every((v, n) => same(outpoint(tx.inputs[n]), outpoint(input(head, v)))),
      'Unrelated auction history'
    )
    const s = state(t, tx)
    requireValue(s.round === i + 1 && same(s.root, root), 'Auction root or round changed')
    head = tx
  }
  await Promise.all(h.raises.map(tx => e.confirm(tx)))
  await e.approveLot(head, 1, t.asset, t.amount)
  await Promise.all([e.live(input(h.issuance, 0)), e.live(input(head, 1)), e.live(input(head, 2))])
  return { t, head, ...state(t, head) }
}
const publicUnlock = (tx: Transaction, n: number) =>
  witness(bytes(...tx.inputs.map(outpoint)), preimage(tx, n))
export async function buildAuctionMaturity(
  h: AuctionHistory,
  e: AuctionEvidence
): Promise<Transaction> {
  const t = initial(h)
  await e.confirm(h.issuance)
  await e.live(input(h.issuance, 3))
  const tx = new Transaction(
    1,
    [input(h.issuance, 3, FINAL - 1)],
    [output(1, auctionPermit(hex(h.issuance.id('hex')).reverse()))],
    t.height - 1
  )
  tx.inputs[0].unlockingScript = publicUnlock(tx, 0)
  return tx
}
export async function buildAuctionBid(
  h: AuctionHistory,
  e: AuctionEvidence,
  args: {
    deposit: Transaction
    price: bigint
    receivePKH: Bytes
    refundPKH: Bytes
    fundingPKH: Bytes
    minerFee: number
  }
): Promise<Transaction> {
  const { t, head, round, high, refund } = await checkedHead(h, e),
    { deposit, price, minerFee } = args
  const receive = size(args.receivePKH, 20),
    nextRefund = size(args.refundPKH, 20),
    funder = size(args.fundingPKH, 20)
  requireValue(
    round < 32 &&
      price > high &&
      price >= t.reserve &&
      price + BigInt(t.fee) <= MAX_MONEY &&
      (price - t.reserve) % t.tick === 0n,
    'Invalid auction bid'
  )
  requireValue(
    Number.isSafeInteger(minerFee) &&
      minerFee >= 0 &&
      deposit.version === 1 &&
      deposit.lockTime === 0 &&
      deposit.inputs.length === 1 &&
      deposit.outputs.length === 1,
    'Invalid funding transaction'
  )
  const prev = deposit.inputs[0],
    script = prev.unlockingScript?.toBinary()
  requireValue(
    script &&
      script.length <= 252 &&
      (prev.sequence ?? FINAL) === FINAL &&
      same(deposit.outputs[0].lockingScript.toBinary(), auctionFunding(funder)),
    'Wrong funding coin'
  )
  await e.confirm(deposit)
  await e.live(input(deposit, 0))
  const change = BigInt(deposit.outputs[0].satoshis!) - price - BigInt(minerFee)
  requireValue(change >= 0n, 'Insufficient deposit')
  const root = hex(h.issuance.id('hex')).reverse(),
    next = bytes(le(round + 1, 1), le(price, 8), receive, nextRefund, root)
  const tx = new Transaction(
    1,
    [input(head, 1), input(head, 2), input(deposit, 0)],
    [
      round ? output(Number(high), p2pkh(refund)) : output(0, hex('006a')),
      output(1, auctionState(t, next)),
      output(Number(price) + t.fee, auctionPot())
    ],
    0
  )
  uniqueInputs(tx)
  if (change > 0n) tx.outputs.push(output(Number(change), p2pkh(funder)))
  tx.inputs[0].unlockingScript = witness(
    bytes(...tx.inputs.map(outpoint)),
    le(price, 8),
    receive,
    nextRefund,
    outpoint(prev),
    Uint8Array.from(script),
    funder,
    le(deposit.outputs[0].satoshis!, 8),
    le(change, 8),
    preimage(tx, 0),
    Uint8Array.of(1)
  )
  tx.inputs[1].unlockingScript = publicUnlock(tx, 1)
  return tx
}
export async function closeAuction(
  h: AuctionHistory,
  e: AuctionEvidence,
  clock: Transaction,
  feeDonation?: TransactionInput
): Promise<Transaction> {
  const { t, head, round, high, owner } = await checkedHead(h, e)
  requireValue(
    clock.version === 1 &&
      clock.lockTime === t.height - 1 &&
      clock.inputs.length === 1 &&
      clock.inputs[0].sequence === FINAL - 1 &&
      same(outpoint(clock.inputs[0]), outpoint(input(h.issuance, 3))) &&
      clock.outputs.length === 1 &&
      same(
        outputBytes(clock.outputs[0]),
        outputBytes(output(1, auctionPermit(hex(h.issuance.id('hex')).reverse())))
      ),
    'Invalid maturity permit'
  )
  await e.confirm(clock)
  await e.live(input(clock, 0))
  const ins = [input(head, 1), input(head, 2), input(h.issuance, 0), input(clock, 0)]
  if (feeDonation) {
    source(feeDonation)
    await e.live(feeDonation)
    ins.push(feeDonation)
  }
  const tx = new Transaction(
    1,
    ins,
    [output(1, bytes(tokenPrefix(t.asset, t.amount), p2pkh(round ? owner : t.seller)))],
    0
  )
  uniqueInputs(tx)
  if (round) tx.outputs.push(output(Number(high), p2pkh(t.seller)))
  const points = bytes(...tx.inputs.map(outpoint))
  tx.inputs[0].unlockingScript = witness(
    points,
    empty,
    empty,
    empty,
    Uint8Array.from(clock.toBinary()),
    empty,
    empty,
    empty,
    empty,
    preimage(tx, 0),
    empty
  )
  tx.inputs[1].unlockingScript = publicUnlock(tx, 1)
  tx.inputs[2].unlockingScript = witness(
    ...h.raises.map(r => Uint8Array.from(r.toBinary())),
    points,
    preimage(tx, 2)
  )
  tx.inputs[3].unlockingScript = publicUnlock(tx, 3)
  return tx
}

/** Normalize a single native input to the funding coin whose parent can be authenticated by the raise covenant. */
export async function prepareAuctionFunding(args: {
  source: TransactionInput
  fundingPKH: Bytes
  fee: number
  approve: (i: TransactionInput) => Promise<void>
  sign: (tx: Transaction) => Promise<import('@bsv/sdk').UnlockingScript>
}): Promise<Transaction> {
  const prev = source(args.source),
    fee = args.fee
  requireValue(
    Number.isSafeInteger(fee) && fee >= 0 && fee < prev.satoshis!,
    'Invalid preparation fee'
  )
  await args.approve(args.source)
  const tx = new Transaction(
    1,
    [{ ...args.source, sequence: FINAL }],
    [output(prev.satoshis! - fee, auctionFunding(size(args.fundingPKH, 20)))],
    0
  )
  tx.inputs[0].unlockingScript = await args.sign(tx)
  requireValue(
    tx.inputs[0].unlockingScript.toBinary().length <= 252,
    'Funding input witness too long'
  )
  verifyInput(tx, 0)
  return tx
}
