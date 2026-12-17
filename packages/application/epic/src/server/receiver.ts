import {
  Beef,
  Hash,
  P2PKH,
  ProtoWallet,
  Signature,
  Transaction,
  UnlockingScript,
  Utils,
  Validation,
  parseOutputJSON,
  type ChainTracker,
  type InternalizeActionArgs,
  type InternalizeOutput,
  type MerklePath,
  type WalletInterface,
  type WalletProtocol
} from '@bsv/sdk'
import {
  assetBasket,
  assertUnlocks,
  COLOR_KEY_ID,
  colorProtocolID,
  readAnyTokenOutput,
  readTokenOutput
} from '@bsv/color-permission-module'
import {
  check,
  compare,
  decodeCanonical,
  encodeCanonical,
  isMap,
  MAX_BODY,
  readRegistration,
  type EpicMap
} from '../core/index.js'
import { eachInOrder } from '../core/sequence.js'
import { amount, bytes, exact, isAddressed, pubkey } from '../profiles/index.js'
import {
  checkSignature,
  hash256,
  preimage,
  source,
  sourceID,
  uniqueInputs
} from '../advanced/bitcoin.js'
import type { CheckoutBackend, CheckoutTerms } from './index.js'

const anyoneKey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const toHex = (b: Uint8Array) => Utils.toHex(Array.from(b))
const asBytes = (hex: string) => Uint8Array.from(Utils.toArray(hex, 'hex'))
type Claim = Parameters<CheckoutBackend['publishOrRecover']>[0]
type ReceiptWallet = Pick<WalletInterface, 'getPublicKey' | 'internalizeAction'>

/** Every method is scoped to the configured chain. Read operations must consult a synchronized view. */
export interface ReceiverPorts {
  /** Atomically deduplicate credits by wallet and exact transaction outpoint, including after a lost reply. */
  wallet: ReceiptWallet
  originator?: string
  lifecycleNetwork: 'mainnet' | 'testnet'
  /** Must verify local issuance, commitments, active state, payer binding, delegation and policy. */
  resolveTerms: CheckoutBackend['resolve']
  /** Verify this exact registration remains usable in the current authorized branch. */
  assertActive: (
    code: Uint8Array,
    registration: string,
    payer: string,
    profile: string
  ) => Promise<void>
  chain: ChainTracker
  /** Obtain fresh evidence for the exact subject even when its saved delivery predates mining. */
  inclusion?: (txid: string) => Promise<MerklePath | undefined>
  /** Consensus finality includes absolute/relative locks under the current branch's rules. */
  assertFinal: (tx: Transaction) => Promise<void>
  /** An authoritative current UTXO observation; a known spender is named by its exact txid. */
  spend: (txid: string, vout: number) => Promise<'unspent' | 'unknown' | { spender: string }>
  processor: {
    status: (txid: string) => Promise<'absent' | 'unknown' | { accepted: string }>
    /** Dispatch only before until, atomically deduplicate by subject txid, return its exact processor receipt. */
    publish: (tx: Transaction, until: number) => Promise<{ accepted: string } | undefined>
  }
  /** Return true only on an exact acknowledged tm_epic spend; duplicate submissions are idempotent. */
  registrationSpend: (tx: Transaction) => Promise<boolean>
  /** The deploy and every historic source need independent evidence from the named asset topic. */
  color?: {
    deployment: (asset: string) => Promise<Uint8Array>
    verifyInput: (asset: string, txid: string, vout: number) => Promise<boolean>
    /** Reconcile admission, submitting the same processed subject if necessary. */
    admit: (asset: string, tx: Transaction, paymentIndex: number) => Promise<boolean>
  }
  /** Optional custom funding scripts must prove their input/output commitments and bound their witness before signing. */
  customFunding?: {
    maxWitnessBytes: (tx: Transaction, input: number) => number
    assertAllForkId: (tx: Transaction, input: number) => Promise<void>
  }
  /** Wallet/processor-local policy for fees, other outputs and collection-side constraints. */
  review: (tx: Transaction, fee: bigint, terms: CheckoutTerms) => Promise<void>
  now?: () => number
}

function ordinaryBeef(raw: unknown): Beef {
  check(raw instanceof Uint8Array && raw.length <= MAX_BODY, 'invalid BRC-62 BEEF size')
  const beef = Beef.fromBinaryStrict(raw)
  check(
    !beef.atomicTxid && beef.txs.length > 0 && beef.txs.length <= 4096,
    'expected ordinary BRC-62 evidence'
  )
  check(new Set(beef.txs.map(t => t.txid)).size === beef.txs.length, 'duplicate evidence entry')
  return beef
}
function attachInputs(tx: Transaction, beef: Beef) {
  for (const i of tx.inputs) {
    const id = sourceID(i)
    i.sourceTransaction = beef.findAtomicTransaction(id)
    check(
      i.sourceTransaction?.id('hex') === id && i.sourceTransaction.outputs[i.sourceOutputIndex],
      'missing exact input source'
    )
  }
  uniqueInputs(tx)
}
function parseDelivery(raw: Uint8Array) {
  const body = decodeCanonical(raw)
  check(isMap(body), 'malformed delivery')
  exact(body, ['version', 'txid', 'beef', 'outputs', 'lifecycles'], ['memo', 'profileData'])
  check(
    body.version === 1 &&
      Array.isArray(body.outputs) &&
      body.outputs.length === 1 &&
      isMap(body.outputs[0]),
    'one payment output required'
  )
  if (body.memo !== undefined)
    check(
      typeof body.memo === 'string' && new TextEncoder().encode(body.memo).length <= 2000,
      'invalid BRC-232 memo'
    )
  if (body.profileData !== undefined)
    check(
      isMap(body.profileData) && !Object.keys(body.profileData).length,
      'default profiles require baseline admission'
    )
  const txid = toHex(bytes(body.txid, 32)),
    beef = ordinaryBeef(body.beef),
    tx = beef.findAtomicTransaction(txid)
  check(tx && tx.id('hex') === txid, 'missing BRC-232 subject')
  attachInputs(tx, beef)
  return { body, tx, receipt: body.outputs[0] }
}
function blank(tx: Transaction): Uint8Array {
  const copy = Transaction.fromBinary(tx.toBinary())
  for (const i of copy.inputs) i.unlockingScript = new UnlockingScript()
  return Uint8Array.from(copy.toBinary())
}
function unix() {
  return Math.floor(Date.now() / 1000)
}
function outpoint(tx: Transaction, i: number) {
  const e = tx.inputs[i]
  return sourceID(e) + '.' + e.sourceOutputIndex
}

async function lifecycle(
  body: EpicMap,
  tx: Transaction,
  payer: string,
  until: number,
  network: ReceiverPorts['lifecycleNetwork']
) {
  check(
    Array.isArray(body.lifecycles) && body.lifecycles.length === 1 && isMap(body.lifecycles[0]),
    'one protected root required'
  )
  const proof = body.lifecycles[0]
  exact(proof, ['statement', 'signer', 'signature'])
  const s = proof.statement
  check(isMap(s), 'missing lifecycle')
  exact(s, ['version', 'network', 'rootTXID', 'anchor', 'mode', 'value'])
  check(
    s.version === 1 &&
      s.network === network &&
      s.rootTXID === tx.id('hex') &&
      s.mode === 'timestamp' &&
      typeof s.value === 'number' &&
      Number.isSafeInteger(s.value) &&
      s.value >= until + 120 &&
      typeof s.anchor === 'string' &&
      tx.inputs.some((_, n) => outpoint(tx, n) === s.anchor),
    'invalid protected root relationship or deadline'
  )
  check(
    proof.signer === payer &&
      typeof proof.signature === 'string' &&
      /^(?:[a-f0-9]{2}){8,72}$/.test(proof.signature),
    'invalid lifecycle signer or signature'
  )
  const sig = Utils.toArray(proof.signature, 'hex')
  check(
    Utils.toHex(Signature.fromDER(sig).toDER() as number[]) === proof.signature,
    'noncanonical lifecycle DER'
  )
  const message =
    'BRC177-LIFECYCLE-V1\n' +
    JSON.stringify({
      version: 1,
      network,
      rootTXID: s.rootTXID,
      anchor: s.anchor,
      mode: 'timestamp',
      value: s.value
    })
  check(
    (
      await new ProtoWallet('anyone').verifySignature({
        protocolID: [2, 'p nosend lifecycle'],
        keyID: '1',
        counterparty: payer,
        signature: sig,
        data: Array.from(new TextEncoder().encode(message))
      })
    ).valid,
    'invalid BRC-177 lifecycle signature'
  )
  return s.anchor
}

interface PaymentRemittance {
  output: InternalizeOutput
  protocolID: WalletProtocol
  keyID: string
}
function bsvRemittance(receipt: EpicMap, index: number, expectedSender: string): PaymentRemittance {
  exact(receipt, ['outputIndex', 'protocol', 'paymentRemittance'])
  const rem = receipt.paymentRemittance
  check(receipt.protocol === 'wallet payment' && isMap(rem), 'invalid BRC-29 receipt')
  exact(rem, ['senderIdentityKey', 'derivationPrefix', 'derivationSuffix'])
  check(
    toHex(pubkey(rem.senderIdentityKey)) === expectedSender &&
      typeof rem.derivationPrefix === 'string' &&
      typeof rem.derivationSuffix === 'string',
    'invalid BRC-29 remittance'
  )
  const prefix = rem.derivationPrefix
  const suffix = rem.derivationSuffix
  const protocolID: WalletProtocol = [2, '3241645161d8']
  const keyID = prefix + ' ' + suffix
  const output: InternalizeOutput = {
    outputIndex: index,
    protocol: 'wallet payment',
    paymentRemittance: {
      derivationPrefix: prefix,
      derivationSuffix: suffix,
      senderIdentityKey: expectedSender
    }
  }
  return { output, protocolID, keyID }
}

function colorRemittance(
  receipt: EpicMap,
  index: number,
  expectedSender: string,
  asset: string
): PaymentRemittance {
  exact(receipt, ['outputIndex', 'protocol', 'insertionRemittance'])
  const rem = receipt.insertionRemittance
  check(receipt.protocol === 'basket insertion' && isMap(rem), 'invalid BRC-207 receipt')
  exact(rem, ['basket', 'customInstructions'], ['tags'])
  check(
    rem.basket === assetBasket(asset, 'value') &&
      typeof rem.customInstructions === 'string' &&
      new TextEncoder().encode(rem.customInstructions).length <= 1000,
    'invalid asset basket or instructions'
  )
  const instructions = parseOutputJSON(rem.customInstructions, { bytes: 1000 })
  check(isMap(instructions), 'invalid remittance JSON')
  exact(
    instructions,
    ['version', 'assetId', 'derivationPrefix', 'derivationSuffix', 'senderIdentityKey'],
    ['profileData']
  )
  if (instructions.profileData !== undefined)
    check(
      isMap(instructions.profileData) && !Object.keys(instructions.profileData).length,
      'unsupported receipt profile data'
    )
  check(
    instructions.version === 1 &&
      instructions.assetId === asset &&
      instructions.senderIdentityKey === expectedSender &&
      typeof instructions.derivationPrefix === 'string' &&
      typeof instructions.derivationSuffix === 'string',
    'incorrect 1Color remittance'
  )
  const prefix = instructions.derivationPrefix
  const suffix = instructions.derivationSuffix
  const protocolID: WalletProtocol = colorProtocolID(asset, prefix, suffix)
  const keyID = COLOR_KEY_ID
  check(
    rem.tags === undefined ||
      (Array.isArray(rem.tags) &&
        rem.tags.every(
          t => typeof t === 'string' && !t.startsWith('p ') && !t.startsWith('color_')
        )),
    'invalid receipt tags'
  )
  const output: InternalizeOutput = {
    outputIndex: index,
    protocol: 'basket insertion',
    insertionRemittance: {
      basket: rem.basket,
      customInstructions: rem.customInstructions,
      ...(rem.tags === undefined ? {} : { tags: rem.tags as string[] })
    }
  }
  return { output, protocolID, keyID }
}

async function paymentOutput(
  ports: ReceiverPorts,
  terms: CheckoutTerms,
  payer: string,
  tx: Transaction,
  receipt: EpicMap
): Promise<InternalizeOutput> {
  const index = receipt.outputIndex
  check(
    typeof index === 'number' &&
      Number.isInteger(index) &&
      index >= 0 &&
      index <= 0xffffffff &&
      tx.outputs[index],
    'invalid receipt index'
  )
  const mode = terms.mode,
    expectedSender = mode === 'facilitated' ? anyoneKey : payer
  const payee = terms.beneficiary
  check(
    typeof payee === 'string' && /^0[23][a-f0-9]{64}$/.test(payee),
    'missing beneficiary identity'
  )
  pubkey(asBytes(payee))
  const units = amount(terms.amount, terms.asset)
  const { output, protocolID, keyID } =
    terms.asset === 'bsv'
      ? bsvRemittance(receipt, index, expectedSender)
      : colorRemittance(receipt, index, expectedSender, terms.asset)
  const derive = mode === 'direct' ? ports.wallet : new ProtoWallet('anyone')
  if (mode === 'direct')
    check(
      (await derive.getPublicKey({ identityKey: true }, ports.originator)).publicKey === payee,
      'incorrect receiving wallet'
    )
  const derived = await derive.getPublicKey(
    {
      protocolID,
      keyID,
      counterparty: mode === 'direct' ? payer : payee,
      forSelf: mode === 'direct'
    },
    ports.originator
  )
  const hash = Hash.hash160(Array.from(pubkey(asBytes(derived.publicKey))))
  const designated = tx.outputs[index]
  if (terms.asset === 'bsv') {
    check(
      designated.satoshis === Number(units) &&
        designated.lockingScript.toHex() === new P2PKH().lock(hash).toHex(),
      'payment script or amount mismatch'
    )
  } else {
    const token = readTokenOutput(designated.lockingScript, { txid: tx.id('hex'), vout: index })
    check(
      designated.satoshis === 1 &&
        token?.role === 'value' &&
        !token.deploy &&
        token.assetId === terms.asset &&
        token.amount === units &&
        token.pubKeyHash &&
        Utils.toHex(token.pubKeyHash) === Utils.toHex(hash),
      'payment script or amount mismatch'
    )
  }
  Validation.validateInternalizeOutput(output)
  return output
}

function standardFundingKeyHash(tx: Transaction, n: number): string | undefined {
  const i = tx.inputs[n],
    lock = source(i).lockingScript
  const raw = lock.toHex()
  if (/^76a914[0-9a-f]{40}88ac$/.test(raw)) return raw.slice(6, -4)
  const token = readAnyTokenOutput(lock, { txid: sourceID(i), vout: i.sourceOutputIndex })
  return token?.pubKeyHash ? Utils.toHex(token.pubKeyHash) : undefined
}

function assertFundingScope(tx: Transaction, n: number, ports: ReceiverPorts): Promise<void> {
  const expected = standardFundingKeyHash(tx, n)
  if (!expected) {
    check(ports.customFunding, 'unsupported custom funding signature scope')
    return ports.customFunding.assertAllForkId(tx, n)
  }
  const chunks = tx.inputs[n].unlockingScript?.chunks
  const sig = chunks?.[0]?.data,
    key = chunks?.[1]?.data
  check(
    chunks?.length === 2 && sig && key && Utils.toHex(Hash.hash160(key)) === expected,
    'invalid funding witness'
  )
  checkSignature(Uint8Array.from(sig), Uint8Array.from(key), hash256(preimage(tx, n)), 0x41)
  return Promise.resolve()
}

async function verifyColorDeployment(asset: string, ports: ReceiverPorts) {
  check(ports.color, '1Color evidence unavailable')
  const deployment = ordinaryBeef(await ports.color.deployment(asset)).findAtomicTransaction(
    asset.slice(0, 64)
  )
  check(deployment && (await deployment.verify(ports.chain)), 'invalid deploy evidence')
  const deploy = readTokenOutput(deployment.outputs[0].lockingScript, {
    txid: deployment.id('hex'),
    vout: 0
  })
  check(
    deploy?.deploy && deploy.assetId === asset && deploy.encoding === 'brc162',
    'ineligible deployment'
  )
}

function checkPaymentWitness(
  tx: Transaction,
  i: number,
  registration: string,
  ports: ReceiverPorts
) {
  if (outpoint(tx, i) !== registration) return assertFundingScope(tx, i, ports)
  const chunks = tx.inputs[i].unlockingScript!.chunks
  const witness = chunks[1]?.data
  check(
    chunks.length === 2 && chunks[0].op === 0 && witness && chunks[1].op === witness.length,
    'invalid addressed marker witness'
  )
  const keys = readRegistration(tx.inputs[i].sourceTransaction!).suffix
  checkSignature(Uint8Array.from(witness), keys.subarray(2, 35), hash256(preimage(tx, i)), 0x41)
  return Promise.resolve()
}

function witnessSize(tx: Transaction, n: number, registration: string, ports: ReceiverPorts) {
  if (outpoint(tx, n) === registration) return 75
  if (standardFundingKeyHash(tx, n)) return 108
  return ports.customFunding?.maxWitnessBytes(tx, n)
}

/** Size the actual ancestor graph, maximal witnesses, root authenticator and containing submit. */
function checkInvoiceWireSize(
  tx: Transaction,
  terms: CheckoutTerms,
  receipt: EpicMap,
  payer: string,
  ports: ReceiverPorts
): void {
  const projected = Transaction.fromBinary(tx.toBinary())
  for (const [n, i] of projected.inputs.entries()) {
    i.sourceTransaction = tx.inputs[n].sourceTransaction
    const size = witnessSize(tx, n, terms.registration, ports)
    check(
      typeof size === 'number' && Number.isSafeInteger(size) && size > 0 && size <= MAX_BODY,
      'invalid or missing witness size bound'
    )
    // Only the serialized length matters. OP_0 repeated size times never executes here.
    i.unlockingScript = UnlockingScript.fromBinary(new Uint8Array(size))
  }
  const rootTXID = projected.id('hex'),
    anchor = projected.inputs
      .map((_, n) => outpoint(projected, n))
      .sort((a, b) => b.length - a.length)[0]
  const statement = {
    version: 1,
    network: ports.lifecycleNetwork,
    rootTXID,
    anchor,
    mode: 'timestamp',
    value: Number.MAX_SAFE_INTEGER
  }
  const delivery = encodeCanonical({
    version: 1,
    txid: asBytes(rootTXID),
    beef: Uint8Array.from(projected.toBEEF()),
    outputs: [receipt],
    lifecycles: [{ statement, signer: payer, signature: '00'.repeat(72) }]
  })
  encodeCanonical({
    op: 'submit',
    code: new Uint8Array(20),
    attempt: new Uint8Array(32),
    ...(terms.option ? { profile: terms.profile } : {}),
    delivery
  })
}

export class EpicReceiverBackend implements CheckoutBackend {
  constructor(readonly ports: ReceiverPorts) {}
  async resolve(...args: Parameters<CheckoutBackend['resolve']>) {
    const t = await this.ports.resolveTerms(...args)
    check(
      typeof t.beneficiary === 'string' &&
        /^0[23][a-f0-9]{64}$/.test(t.beneficiary) &&
        /^[a-f0-9]{64}\.0$/.test(t.registration),
      'invalid resolved terms'
    )
    return t
  }
  private now() {
    return (this.ports.now ?? unix)()
  }
  private async inspect(
    tx: Transaction,
    terms: CheckoutTerms,
    anchor: string | undefined,
    signed: boolean,
    observed: boolean
  ) {
    const { ports } = this
    check(
      tx.inputs.length > 0 && tx.inputs.length <= 16384 && tx.outputs.length > 0,
      'invalid payment structure'
    )
    uniqueInputs(tx)
    await ports.assertFinal(tx)
    const invoice = isAddressed(terms.profile)
    check(
      tx.inputs.filter((_, n) => outpoint(tx, n) === terms.registration).length === Number(invoice),
      'incorrect registration consumption'
    )
    if (anchor !== undefined)
      check(anchor !== terms.registration, 'registration cannot be funding anchor')
    let colorIn = 0n,
      colorOut = 0n,
      satoshis = 0n,
      unconfirmedFunding = 0
    if (terms.asset !== 'bsv') await verifyColorDeployment(terms.asset, ports)
    const scan = (o: (typeof tx.outputs)[number], txid: string, vout: number) => {
      check(
        Number.isSafeInteger(o.satoshis) && o.satoshis! >= 0 && o.satoshis! <= 2100000000000000,
        'invalid source or output value'
      )
      const token = readAnyTokenOutput(o.lockingScript, { txid, vout })
      if (token) {
        check(
          terms.asset !== 'bsv' &&
            token.assetId === terms.asset &&
            token.role === 'value' &&
            token.encoding === 'brc162' &&
            o.satoshis === 1,
          'unauthorized token or authority'
        )
        readTokenOutput(o.lockingScript, { txid, vout })
      }
      return token
    }
    const verified = new Set<string>(),
      consumed = new Map<string, string>()
    let work = 0
    const inspectAncestors = async (root: Transaction) => {
      const pending = [root],
        unconfirmed: Transaction[] = []
      while (pending.length) {
        const parent = pending.pop()!,
          id = parent.id('hex')
        if (verified.has(id)) continue
        verified.add(id)
        check(verified.size <= 4096, 'BEEF ancestry limit')
        if (parent.merklePath) continue
        uniqueInputs(parent)
        unconfirmed.push(parent)
        for (const input of parent.inputs) {
          check(++work <= 16384, 'BEEF input limit')
          const point = sourceID(input) + '.' + input.sourceOutputIndex
          const owner = consumed.get(point)
          check(owner === undefined || owner === id, 'internal double spend')
          consumed.set(point, id)
          check(input.sourceTransaction, 'missing signed ancestor')
          pending.push(input.sourceTransaction)
        }
      }
      await eachInOrder(unconfirmed, async parent => {
        const parentID = parent.id('hex')
        await ports.assertFinal(parent)
        await eachInOrder(parent.inputs, async input => {
          const s = await ports.spend(sourceID(input), input.sourceOutputIndex)
          check(
            s === 'unspent' || (typeof s === 'object' && s.spender === parentID),
            'missing or conflicting ancestor'
          )
        })
      })
    }
    await eachInOrder(tx.inputs, async (input, i) => {
      const prev = source(input),
        id = sourceID(input),
        point = outpoint(tx, i),
        parent = input.sourceTransaction!
      const consumer = tx.id('hex')
      check(!consumed.has(point), 'internal double spend')
      consumed.set(point, consumer)
      const token = scan(prev, id, input.sourceOutputIndex)
      if (token) {
        check(point !== anchor, 'funding anchor must carry ordinary satoshis')
        check(
          ports.color && (await ports.color.verifyInput(terms.asset, id, input.sourceOutputIndex)),
          'unverified 1Color source lineage'
        )
        colorIn += token.amount
      }
      satoshis += BigInt(prev.satoshis!)
      await inspectAncestors(parent)
      check(
        await parent.verify(ports.chain, undefined, 16_000_000),
        'invalid Bitcoin input evidence'
      )
      const state = await ports.spend(id, input.sourceOutputIndex)
      check(
        state === 'unspent' ||
          (observed && typeof state === 'object' && state.spender === consumer),
        'input unavailable or spent'
      )
      if (!parent.merklePath && point !== terms.registration) {
        check(
          ++unconfirmedFunding <= 1 && (!signed || point === anchor),
          'ordinary funding must be confirmed'
        )
        const status = await ports.processor.status(id)
        check(
          typeof status === 'object' && status.accepted === id,
          'unconfirmed funding missing processor acceptance'
        )
      }
      if (signed) {
        assertUnlocks(tx, i)
        if (invoice || point === anchor) await checkPaymentWitness(tx, i, terms.registration, ports)
      }
    })
    tx.outputs.forEach((o, i) => {
      const token = scan(o, tx.id('hex'), i)
      check(!token?.deploy, 'unexpected deploy in payment')
      colorOut += token?.amount ?? 0n
      satoshis -= BigInt(o.satoshis!)
    })
    check(satoshis >= 0n && colorIn === colorOut, 'invalid fees or token conservation')
    await ports.review(tx, satoshis, terms)
  }

  async authorize(terms: CheckoutTerms, request: EpicMap, payer: string, until: number) {
    check(
      isAddressed(terms.profile) &&
        this.now() < until &&
        request.tx instanceof Uint8Array &&
        isMap(request.receipt),
      'invalid authorization'
    )
    const tx = Transaction.fromBinary(request.tx),
      sources = ordinaryBeef(request.sources)
    check(compare(blank(tx), request.tx) === 0, 'nonempty unlock or noncanonical template')
    attachInputs(tx, sources)
    checkInvoiceWireSize(tx, terms, request.receipt, payer, this.ports)
    await this.inspect(tx, terms, undefined, false, false)
    await paymentOutput(this.ports, terms, payer, tx, request.receipt)
  }
  async preflight(
    terms: CheckoutTerms,
    delivery: Uint8Array,
    payer: string,
    authorized: EpicMap | undefined,
    until: number
  ) {
    const { body, tx, receipt } = parseDelivery(delivery)
    check(this.now() < until, 'reservation expired')
    if (isAddressed(terms.profile)) {
      check(
        authorized?.tx instanceof Uint8Array &&
          authorized.sources instanceof Uint8Array &&
          isMap(authorized.receipt) &&
          compare(blank(tx), authorized.tx) === 0 &&
          compare(encodeCanonical(receipt), encodeCanonical(authorized.receipt)) === 0,
        'altered invoice authorization'
      )
      const sources = ordinaryBeef(authorized.sources)
      for (const input of tx.inputs) {
        const id = sourceID(input),
          authorizedParent = sources.findTxid(id)?.tx
        check(
          authorizedParent?.toHex() === input.sourceTransaction!.toHex(),
          'altered authorized input'
        )
      }
    }
    const anchor = await lifecycle(body, tx, payer, until, this.ports.lifecycleNetwork)
    await this.inspect(tx, terms, anchor, true, false)
    const output = await paymentOutput(this.ports, terms, payer, tx, receipt)
    Validation.validateInternalizeActionArgs({
      tx: tx.toAtomicBEEF(),
      description: 'Receive EPIC payment',
      outputs: [output]
    })
    return { txid: asBytes(tx.id('hex')), vout: output.outputIndex }
  }
  private async publishBeforeDeadline(claim: Claim, tx: Transaction, id: string) {
    await this.ports.assertActive(claim.code, claim.registration, claim.payer, claim.profile)
    if (this.now() >= claim.until) return false
    const ack = await this.ports.processor.publish(tx, claim.until)
    if (ack?.accepted !== id) return false
    const status = await this.ports.processor.status(id)
    return typeof status === 'object' && status.accepted === id
  }
  private async observePublication(
    tx: Transaction,
    id: string
  ): Promise<'observed' | 'absent' | 'uncertain'> {
    const { chain, processor } = this.ports
    if (tx.merklePath && (await tx.merklePath.verify(id, chain))) return 'observed'
    const current = await this.ports.inclusion?.(id)
    if (current && (await current.verify(id, chain))) {
      tx.merklePath = current
      return 'observed'
    }
    tx.merklePath = undefined
    const status = await processor.status(id)
    if (status === 'absent') return 'absent'
    return typeof status === 'object' && status.accepted === id ? 'observed' : 'uncertain'
  }

  async publishOrRecover(claim: Claim): Promise<'pending' | 'accepted' | 'delivered'> {
    const { body, tx, receipt } = parseDelivery(claim.delivery),
      id = tx.id('hex')
    check(
      toHex(claim.txid) === id && receipt.outputIndex === claim.vout,
      'claimed outpoint mismatch'
    )
    const terms: CheckoutTerms = { ...claim, option: false }
    const { ports } = this
    const anchor = await lifecycle(body, tx, claim.payer, claim.until, ports.lifecycleNetwork)
    const observation = await this.observePublication(tx, id)
    if (observation === 'uncertain') return 'pending'
    const observed = observation === 'observed'
    if (!observed && (claim.reconcileOnly || this.now() >= claim.until)) return 'pending'
    await this.inspect(tx, terms, anchor, true, observed)
    const output = await paymentOutput(ports, terms, claim.payer, tx, receipt)
    const args: InternalizeActionArgs = {
      tx: tx.toAtomicBEEF(),
      outputs: [output],
      description: 'Receive EPIC payment'
    }
    Validation.validateInternalizeActionArgs(args)
    if (!observed && !(await this.publishBeforeDeadline(claim, tx, id))) return 'pending'
    if (isAddressed(claim.profile) && !(await ports.registrationSpend(tx))) return 'pending'
    if (claim.asset !== 'bsv' && !(await ports.color?.admit(claim.asset, tx, claim.vout)))
      return 'pending'
    if (claim.mode === 'facilitated') return 'delivered'
    return (await ports.wallet.internalizeAction(args, ports.originator)).accepted === true
      ? 'accepted'
      : 'pending'
  }
}
