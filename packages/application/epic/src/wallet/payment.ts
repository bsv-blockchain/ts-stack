import { eachInOrder } from '../core/sequence.js'
import { verifyRoute } from '../protocol/authority.js'
import { Hash, Random, Signature, Utils } from '@bsv/sdk/primitives'
import { P2PKH, PushDrop, UnlockingScript } from '@bsv/sdk/script'
import { Beef, Transaction, type ChainTracker, type MerklePath } from '@bsv/sdk/transaction'
import {
  ProtoWallet,
  completeBoundAction,
  validateWalletResult,
  type BoundActionOptions,
  type CreateActionArgs,
  type CreateActionOutput,
  type WalletInterface,
  type WalletProtocol
} from '@bsv/sdk/wallet'
import { check, compare, decodeCode, encodeCanonical, isMap, type EpicMap } from '../core/index.js'
import {
  amount as parseAmount,
  bytes,
  isAddressed,
  profileId,
  pubkey,
  validateTerms
} from '../profiles/index.js'
import { verifyEpicBeneficiary, type EpicBeneficiaryExpectation } from './beneficiary.js'
import { deriveInvoiceKeys, digest, hex } from '../protocol/invoices.js'
import {
  actionLabel,
  walletModes,
  type EpicResolved,
  type EpicSourceInput,
  type EpicWalletClient
} from './client.js'

export interface PaymentReview {
  tx: Transaction
  receipt: EpicMap
  beneficiary: string
  beneficiaryName?: string
  asset: string
  amount: string
  fee: number
}

export interface ReservedPayment {
  /** Verified, authenticated §6 ready reply for this payer and attempt. */
  until: number
  attempt: string
  amount: string
  asset: string
  expectedBeneficiary?: EpicBeneficiaryExpectation
  /** For an addressed invoice, open and authenticate §5.2 options with the protocol helpers. */
  openInvoice?: (resolved: EpicResolved) => Promise<{ terms: EpicMap; q: Uint8Array }>
  /** Present the verified beneficiary, fees, change, and each actual confirmed funding source. */
  approve: (view: PaymentReview) => Promise<void>
  /** Authenticated §6.2 authorize request, checked against the actual plan before any input is signed. */
  authorize?: (request: EpicMap) => Promise<EpicMap>
  /** Wallet-specific BRC-207 source selection, change, signatures and topic preflight. */
  colorFunding?: (
    asset: string,
    units: bigint
  ) => Promise<{
    inputs: EpicSourceInput[]
    change: CreateActionOutput[]
    planLabels: string[]
    preflight: (tx: Transaction) => Promise<void>
  }>
  /** Authentic selected-chain headers and mempool observations. Only the wallet's designated
   * protected funding anchor may use this exception to the confirmed funding rule. */
  funding: {
    chainTracker: ChainTracker
    getMerklePath?: (txid: string) => Promise<MerklePath | undefined>
    verifyUnminedAnchor(tx: Transaction, vout: number): Promise<boolean>
    verifyCandidate(tx: Transaction): Promise<void>
  }
  maxFee: number
}

export interface SignedPayment {
  tx: Transaction
  receipt: EpicMap
  deadline: number
  attempt: string
  code: string
}

const hexBytes = (s: string) => Uint8Array.from(Utils.toArray(s, 'hex'))
const now = () => Math.floor(Date.now() / 1000)

export function transactionFee(tx: Transaction): number {
  let total = 0n
  for (const i of tx.inputs) {
    const o = i.sourceTransaction?.outputs[i.sourceOutputIndex]
    check(o && Number.isSafeInteger(o.satoshis) && o.satoshis! >= 0, 'incomplete input evidence')
    total += BigInt(o.satoshis!)
  }
  for (const o of tx.outputs) {
    check(Number.isSafeInteger(o.satoshis) && o.satoshis! >= 0, 'invalid output amount')
    total -= BigInt(o.satoshis!)
  }
  check(total >= 0n && total <= 2100000000000000n, 'invalid transaction fee')
  return Number(total)
}

/** Hook on the unsigned wallet template. No network-release step may precede the actual user review. */
export function reviewingWallet(
  wallet: WalletInterface,
  review: (tx: Transaction) => Promise<void>
): WalletInterface {
  return new Proxy(wallet, {
    get(target, key) {
      if (key === 'createAction')
        return async (args: CreateActionArgs, originator?: string) => {
          const result = validateWalletResult(
            'createAction',
            await target.createAction(args, originator),
            args
          )
          const candidate = result.signableTransaction
          check(
            candidate && typeof candidate.reference === 'string',
            'wallet did not return a signable action'
          )
          try {
            await review(Transaction.fromAtomicBEEF(candidate.tx))
          } catch (error) {
            try {
              await target.abortAction({ reference: candidate.reference }, originator)
            } catch {
              /* preserve review failure */
            }
            throw error
          }
          return result
        }
      const v = Reflect.get(target, key, target) as unknown
      return typeof v === 'function' ? v.bind(target) : v
    }
  })
}

async function beneficiaryOutput(
  client: EpicWalletClient,
  mode: 'direct' | 'facilitated',
  payee: Uint8Array,
  asset: string,
  units: bigint,
  reservation: ReservedPayment
) {
  const sender = mode === 'direct' ? client.wallet : new ProtoWallet('anyone')
  const senderIdentityKey =
    mode === 'direct'
      ? client.identityKey
      : (await sender.getPublicKey({ identityKey: true })).publicKey
  const prefix = Utils.toBase64(Random(16)),
    suffix = Utils.toBase64(Random(16))
  let protocolID: WalletProtocol = [2, '3241645161d8']
  let keyID = prefix + ' ' + suffix
  if (asset !== 'bsv') {
    const color = await import('@bsv/color-permission-module')
    protocolID = color.colorProtocolID(asset, prefix, suffix)
    keyID = color.COLOR_KEY_ID
  }
  const derived = await sender.getPublicKey(
    { protocolID, keyID, counterparty: hex(payee), forSelf: false },
    client.originator
  )
  const pkh = Hash.hash160(Array.from(pubkey(hexBytes(derived.publicKey))))
  let lock = new P2PKH().lock(pkh)
  let receipt: EpicMap = {
    outputIndex: 0,
    protocol: 'wallet payment',
    paymentRemittance: {
      derivationPrefix: prefix,
      derivationSuffix: suffix,
      senderIdentityKey: hexBytes(senderIdentityKey)
    }
  }
  const extra = asset === 'bsv' ? undefined : await reservation.colorFunding?.(asset, units)
  if (asset !== 'bsv') {
    check(extra, 'BRC-207 funding and preflight required')
    const [{ OneColor }, { assetBasket }] = await Promise.all([
      import('@bsv/templates'),
      import('@bsv/color-permission-module')
    ])
    lock = new OneColor().lock(asset, units, pkh)
    receipt = {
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
  }
  return { lock, receipt, extra }
}

async function hydrateFunding(tx: Transaction, funding: ReservedPayment['funding']) {
  const getProof = funding.getMerklePath
  if (!getProof) return
  await eachInOrder(tx.inputs, async i => {
    const parent = i.sourceTransaction
    check(parent, 'missing funding evidence')
    if (!parent.merklePath) {
      const id = parent.id('hex'),
        proof = await getProof(id)
      if (proof) {
        check(await proof.verify(id, funding.chainTracker), 'invalid fetched confirmation')
        parent.merklePath = proof
      }
    }
  })
}

async function verifyColorConservation(tx: Transaction, asset: string) {
  const sums = { in: 0n, out: 0n }
  const checkColor = (
    o: (typeof tx.outputs)[number],
    id: string,
    j: number,
    side: 'in' | 'out'
  ) => {
    const token = readToken(o.lockingScript, { txid: id, vout: j })
    if (token) {
      check(
        asset !== 'bsv' &&
          token.assetId === asset &&
          token.role === 'value' &&
          token.encoding === 'brc162' &&
          (side === 'in' || !token.deploy) &&
          o.satoshis === 1,
        'unexpected token or authority'
      )
      sums[side] += token.amount
    }
  }
  const { readAnyTokenOutput: readToken } = await import('@bsv/color-permission-module')
  for (const i of tx.inputs) {
    const parent = i.sourceTransaction!
    checkColor(parent.outputs[i.sourceOutputIndex], parent.id('hex'), i.sourceOutputIndex, 'in')
  }
  tx.outputs.forEach((o, i) => checkColor(o, tx.id('hex'), i, 'out'))
  check(sums.in === sums.out, 'token conservation failed')
}

async function verifyInputFunding(
  tx: Transaction,
  funding: ReservedPayment['funding'],
  markerTxid?: string
) {
  let unminedAnchor: string | undefined
  await eachInOrder(tx.inputs, async i => {
    const parent = i.sourceTransaction!
    const id = parent.id('hex')
    if (id === markerTxid && i.sourceOutputIndex === 0) return
    if (parent.merklePath && (await parent.merklePath.verify(id, funding.chainTracker))) return
    check(
      unminedAnchor === undefined &&
        (await funding.verifyUnminedAnchor(parent, i.sourceOutputIndex)),
      'ordinary funding requires verified confirmation'
    )
    unminedAnchor = id + '.' + i.sourceOutputIndex
  })
  return unminedAnchor
}

function verifyDeliveryBudget(
  tx: Transaction,
  sources: EpicSourceInput[],
  receipt: EpicMap,
  deadline: number,
  identity: string,
  r: EpicResolved,
  attempt: string
) {
  const padded = Transaction.fromAtomicBEEF(tx.toAtomicBEEF())
  for (const i of padded.inputs) {
    const id = i.sourceTXID ?? i.sourceTransaction?.id('hex')
    const source = sources.find(s => s.tx.id('hex') === id && s.vout === i.sourceOutputIndex)
    const length = source?.unlockingScriptLength ?? 108
    check(
      Number.isSafeInteger(length) && length > 0 && length <= 16_000_000,
      'invalid witness estimate'
    )
    i.unlockingScript = UnlockingScript.fromHex('00'.repeat(length))
  }
  const paddedTx = padded.id('hex')
  const paddedDelivery = encodeCanonical({
    version: 1,
    txid: hexBytes(paddedTx),
    beef: Uint8Array.from(padded.toBEEF()),
    outputs: [receipt],
    lifecycles: [
      {
        statement: {
          version: 1,
          network: 'mainnet',
          rootTXID: paddedTx,
          anchor: 'f'.repeat(64) + '.4294967295',
          mode: 'timestamp',
          value: deadline
        },
        signer: identity,
        signature: 'f'.repeat(144)
      }
    ]
  })
  encodeCanonical({
    op: 'submit',
    code: r.registration.digest,
    attempt: hexBytes(attempt),
    ...(Array.isArray(r.registration.payload.p.profile) ? { profile: r.profile } : {}),
    delivery: paddedDelivery
  })
}

export async function buildProtectedPayment(
  client: EpicWalletClient,
  code: string,
  selected: string,
  mode: 'direct' | 'facilitated',
  reservation: ReservedPayment
): Promise<SignedPayment> {
  const r = await client.resolve(code, selected, mode)
  check(
    [
      profileId('bsv-pay'),
      profileId('bsv-invoice'),
      profileId('1color-invoice'),
      profileId('expiring-pay'),
      profileId('intrinsic-tip')
    ].includes(selected),
    'not an endpoint payment'
  )
  const scopes = walletModes(r.option)
  const authorizeMoney = () => client.scopes(r.scheme, selected, 'payer', scopes)
  const invoice = isAddressed(selected)
  const opened = invoice ? await reservation.openInvoice?.(r) : undefined
  check(!invoice || opened, 'authenticated invoice terms required')
  const terms = opened?.terms ?? r.option
  validateTerms(terms, r.registration.suffix, { now: now() })
  const attempt = reservation.attempt
  actionLabel(attempt)
  const until = reservation.until
  const checkTime = () =>
    check(
      Number.isSafeInteger(until) &&
        until > now() &&
        until <= now() + 300 &&
        (!Object.hasOwn(terms, 'expires') ||
          (typeof terms.expires === 'number' && until <= terms.expires)),
      'invalid reservation deadline'
    )
  checkTime()
  const asset = reservation.asset
  const units = parseAmount(reservation.amount, asset)
  if (invoice)
    check(
      terms.amount === reservation.amount &&
        terms.payer instanceof Uint8Array &&
        hex(terms.payer) === client.identityKey &&
        terms.profile === selected,
      'mismatched addressed invoice'
    )
  if (selected === profileId('intrinsic-tip'))
    check(Array.isArray(terms.assets) && terms.assets.includes(asset), 'unoffered tip asset')
  else check(asset === (terms.asset ?? 'bsv'), 'wrong reserved asset')
  check(Number.isSafeInteger(reservation.maxFee) && reservation.maxFee >= 0, 'invalid fee budget')
  const { beneficiary: payee, mode: verifiedMode } = await verifyRoute(
    client.wallet,
    hexBytes(client.chain.genesis),
    r.registration.payload.c,
    terms
  )
  check(mode === verifiedMode, 'receiving mode mismatch')
  const expected =
    r.scheme === 'epic' || reservation.expectedBeneficiary !== undefined
      ? verifyEpicBeneficiary(reservation.expectedBeneficiary, payee, terms.url)
      : undefined
  const reviewBeneficiary = {
    beneficiary: hex(payee),
    ...(expected ? { beneficiaryName: expected.displayName } : {})
  }
  const { lock, receipt, extra } = await beneficiaryOutput(
    client,
    mode,
    payee,
    asset,
    units,
    reservation
  )
  const sources: EpicSourceInput[] = [...(extra?.inputs ?? [])]
  if (opened) {
    check(reservation.authorize, 'merchant authorization required')
    const role = await deriveInvoiceKeys(client.wallet, opened.q, payee, 'payer')
    check(
      compare(role.settleKey, bytes(terms.settleKey, 33)) === 0 &&
        compare(role.cancelKey, bytes(terms.cancelKey, 33)) === 0,
      'incorrect marker roles'
    )
    const script = r.tx.outputs[0].lockingScript
    const unlock = new PushDrop(client.wallet, client.originator).unlock(
      [2, 'epic invoice spend'],
      Utils.toBase64(Array.from(opened.q)) + ' payer',
      hex(payee),
      'all',
      false,
      1,
      script
    )
    sources.unshift({
      tx: r.tx,
      vout: 0,
      unlockingScriptLength: 75,
      sign: async (tx, i) => {
        await authorizeMoney()
        const sig = await unlock.sign(tx, i)
        return new UnlockingScript([{ op: 0 }, ...sig.chunks])
      }
    })
  }
  const parents = new Beef()
  const inputSigners: NonNullable<BoundActionOptions['inputSigners']> = {}
  const inputs = sources.map(source => {
    parents.mergeTransaction(source.tx)
    const point = source.tx.id('hex') + '.' + source.vout
    check(!inputSigners[point], 'duplicate funding input')
    inputSigners[point] = async (tx, i) => {
      await authorizeMoney()
      return source.sign(tx, i)
    }
    return {
      outpoint: point,
      unlockingScriptLength: source.unlockingScriptLength,
      inputDescription: 'EPIC funding input'
    }
  })
  const amount = asset === 'bsv' ? Number(units) : 1
  const deadline = until + 120
  const partialCheck = async (tx: Transaction) => {
    await hydrateFunding(tx, reservation.funding)
    checkTime()
    check(
      tx.outputs[0]?.satoshis === amount && tx.outputs[0].lockingScript.toHex() === lock.toHex(),
      'wallet substituted the recipient output'
    )
    const points = tx.inputs.map(
      i => (i.sourceTXID ?? i.sourceTransaction?.id('hex')) + '.' + i.sourceOutputIndex
    )
    const marker = r.tx.id('hex') + '.0'
    check(
      new Set(points).size === points.length && points.includes(marker) === invoice,
      'wrong input identity or marker usage'
    )
    const cost = transactionFee(tx)
    check(cost <= reservation.maxFee, 'fee exceeds approval limit')
    await verifyColorConservation(tx, asset)
    if (extra) await extra.preflight(tx)
    await reservation.funding.verifyCandidate(tx)
    const unminedAnchor = await verifyInputFunding(
      tx,
      reservation.funding,
      opened ? r.tx.id('hex') : undefined
    )
    verifyDeliveryBudget(tx, sources, receipt, deadline, client.identityKey, r, attempt)
    await reservation.approve({
      tx,
      receipt,
      ...reviewBeneficiary,
      asset,
      amount: reservation.amount,
      fee: cost
    })
    let authorizedResponse: EpicMap | undefined
    if (opened) {
      const blank = Transaction.fromBinary(tx.toBinary())
      for (const i of blank.inputs) i.unlockingScript = new UnlockingScript()
      const evidence = new Beef()
      for (const i of tx.inputs) evidence.mergeTransaction(i.sourceTransaction!)
      const raw = Uint8Array.from(blank.toBinary()),
        sourceBytes = Uint8Array.from(evidence.toBinary())
      const response = await reservation.authorize!({
        op: 'authorize',
        code: r.registration.digest,
        attempt: hexBytes(attempt),
        ...(Array.isArray(r.registration.payload.p.profile) ? { profile: selected } : {}),
        tx: raw,
        sources: sourceBytes,
        receipt
      })
      check(
        response.state === 'authorized' &&
          response.until === until &&
          compare(bytes(response.attempt, 32), hexBytes(attempt)) === 0 &&
          compare(bytes(response.code, 20), r.registration.digest) === 0 &&
          compare(
            bytes(response.plan, 32),
            digest(encodeCanonical([raw, sourceBytes, receipt]))
          ) === 0,
        'unbound invoice authorization'
      )
      authorizedResponse = response
    }
    checkTime()
    const blank = Transaction.fromBinary(tx.toBinary())
    for (const i of blank.inputs) i.unlockingScript = new UnlockingScript()
    await client.journal.transition(r.code, attempt, ['signing'], {
      kind: 'authorized',
      time: Date.now(),
      detail: {
        ...(authorizedResponse ? { response: authorizedResponse } : {}),
        template: digest(Uint8Array.from(blank.toBinary())),
        ...(unminedAnchor ? { unminedAnchor } : {}),
        ...fields
      }
    })
  }
  const fields = {
    asset,
    amount: reservation.amount,
    profile: selected,
    scopes,
    until,
    deadline,
    receipt,
    ...(opened ? { marker: r.tx.id('hex') + '.0', settleKey: terms.settleKey } : {}),
    lock: lock.toHex(),
    satoshis: amount
  }
  await client.journal.transition(r.code, attempt, [undefined, 'prepared'], {
    kind: 'signing',
    time: Date.now(),
    counterparty: hex(payee),
    ...(verifiedMode === 'facilitated' ? { facilitator: String(terms.url) } : {}),
    detail: fields
  })
  const tx = await completeBoundAction(
    reviewingWallet(client.guardedWallet(authorizeMoney), partialCheck),
    {
      description: 'Prepare EPIC payment',
      version: 1,
      lockTime: 0,
      inputs,
      ...(inputs.length ? { inputBEEF: parents.toBinary() } : {}),
      labels: [
        actionLabel(attempt),
        'p nosend expiry timestamp ' + deadline,
        ...(extra?.planLabels ?? [])
      ],
      outputs: [
        { outputDescription: 'EPIC payment output', satoshis: amount, lockingScript: lock.toHex() },
        ...(extra?.change ?? [])
      ],
      options: { randomizeOutputs: false, noSend: true }
    },
    { inputSigners },
    client.originator
  )
  await hydrateFunding(tx, reservation.funding)
  return await recoverSignedPayment(client, r.code, attempt, tx)
}

async function checkPaymentWitnesses(tx: Transaction, authorized: EpicMap) {
  const { checkSignature, preimage, hash256 } = await import('../advanced/bitcoin.js')
  const { readAnyTokenOutput } = await import('@bsv/color-permission-module')
  for (const [n, i] of tx.inputs.entries()) {
    const parent = i.sourceTransaction
    check(parent, 'missing signed source')
    const id = parent.id('hex'),
      output = parent.outputs[i.sourceOutputIndex]
    const chunks = i.unlockingScript!.chunks
    const msg = hash256(preimage(tx, n))
    if (id + '.' + i.sourceOutputIndex === authorized.marker) {
      const sig = chunks[1]?.data
      check(
        chunks.length === 2 && chunks[0].op === 0 && sig && chunks[1].op === sig.length,
        'invalid payer marker witness'
      )
      checkSignature(Uint8Array.from(sig), bytes(authorized.settleKey, 33), msg, 0x41)
    } else {
      const raw = output.lockingScript.toHex()
      const token = readAnyTokenOutput(output.lockingScript, {
        txid: id,
        vout: i.sourceOutputIndex
      })
      let expected: string | undefined
      if (token?.pubKeyHash) expected = Utils.toHex(token.pubKeyHash)
      else if (/^76a914[0-9a-f]{40}88ac$/.test(raw)) expected = raw.slice(6, -4)
      const sig = chunks[0]?.data,
        key = chunks[1]?.data
      check(
        expected &&
          chunks.length === 2 &&
          sig &&
          key &&
          chunks[0].op === sig.length &&
          chunks[1].op === key.length &&
          Utils.toHex(Hash.hash160(key)) === expected,
        'unsupported or invalid payment funding witness'
      )
      checkSignature(Uint8Array.from(sig), Uint8Array.from(key), msg, 0x41)
    }
  }
}

/** Reconcile a lost signAction response from the original action label; never sign again. */
export async function recoverSignedPayment(
  client: EpicWalletClient,
  code: string,
  attempt: string,
  tx: Transaction
): Promise<SignedPayment> {
  let authorized: EpicMap | undefined
  for await (const e of client.journal.forAttempt(code, attempt)) {
    if (e.kind === 'authorized') authorized = e.detail
    if (e.kind === 'signed') {
      check(
        e.txid === tx.id('hex') && isMap(e.detail.receipt) && typeof e.detail.deadline === 'number',
        'different signed payment'
      )
      return { tx, code, attempt, receipt: e.detail.receipt, deadline: e.detail.deadline }
    }
  }
  check(
    authorized && isMap(authorized.receipt) && typeof authorized.deadline === 'number',
    'missing reviewed template'
  )
  const blank = Transaction.fromBinary(tx.toBinary())
  for (const i of blank.inputs) {
    check(i.unlockingScript && i.unlockingScript.toBinary().length > 0, 'missing signed input')
    i.unlockingScript = new UnlockingScript()
  }
  check(
    compare(digest(Uint8Array.from(blank.toBinary())), bytes(authorized.template, 32)) === 0,
    'changed signed payment template'
  )
  await checkPaymentWitnesses(tx, authorized)
  await client.journal.transition(code, attempt, ['authorized'], {
    kind: 'signed',
    time: Date.now(),
    txid: tx.id('hex'),
    detail: { ...authorized, beef: Uint8Array.from(tx.toAtomicBEEF()) }
  })
  return { tx, code, attempt, receipt: authorized.receipt, deadline: authorized.deadline }
}

/** Only the authoritative wallet can attest its persisted BRC-177 root and real anchor. */
export async function paymentDelivery(
  client: EpicWalletClient,
  payment: SignedPayment,
  rootPolicy: (txid: string) => Promise<{
    network: 'mainnet' | 'testnet'
    anchor: string
    deadline: number
    /** DER from the responsible wallet's lifecycle facility when its reserved signing key is protected. */
    signature?: Uint8Array
  }>
): Promise<Uint8Array> {
  const tx = payment.tx,
    rootTXID = tx.id('hex')
  let previous: EpicMap | undefined
  for await (const e of client.journal.forAttempt(payment.code, payment.attempt))
    if (e.kind === 'signed' && e.txid === rootTXID) previous = e.detail
  check(
    previous?.deadline === payment.deadline &&
      isMap(previous.receipt) &&
      compare(encodeCanonical(previous.receipt), encodeCanonical(payment.receipt)) === 0 &&
      typeof previous.profile === 'string' &&
      Array.isArray(previous.scopes) &&
      previous.scopes.length > 0,
    'no matching signed wallet payment'
  )
  const profile = previous.profile,
    scopes = previous.scopes
  const authorize = () =>
    client.scopes(decodeCode(payment.code).scheme, profile, 'payer', scopes.map(String))
  await authorize()
  const record = await rootPolicy(rootTXID)
  check(
    record.deadline === payment.deadline &&
      ['mainnet', 'testnet'].includes(record.network) &&
      tx.inputs.some(
        i =>
          (i.sourceTransaction?.id('hex') ?? i.sourceTXID) + '.' + i.sourceOutputIndex ===
          record.anchor
      ) &&
      record.anchor !== previous.marker &&
      (!Object.hasOwn(previous, 'unminedAnchor') || previous.unminedAnchor === record.anchor),
    'incorrect persisted BRC-177 policy'
  )
  const statement = {
    version: 1,
    network: record.network,
    rootTXID,
    anchor: record.anchor,
    mode: 'timestamp',
    value: record.deadline
  }
  const data = Array.from(
    new TextEncoder().encode('BRC177-LIFECYCLE-V1\n' + JSON.stringify(statement))
  )
  const parameters = { protocolID: [2, 'p nosend lifecycle'] as WalletProtocol, keyID: '1', data }
  await authorize()
  const signature =
    record.signature === undefined
      ? (
          await client.wallet.createSignature(
            { ...parameters, counterparty: 'anyone' },
            client.originator
          )
        ).signature
      : Array.from(record.signature)
  check(
    signature.length >= 8 &&
      signature.length <= 72 &&
      Utils.toHex(Signature.fromDER(signature).toDER() as number[]) === Utils.toHex(signature),
    'invalid lifecycle DER'
  )
  check(
    (
      await new ProtoWallet('anyone').verifySignature({
        ...parameters,
        signature,
        counterparty: client.identityKey
      })
    ).valid,
    'invalid lifecycle signature'
  )
  const body = encodeCanonical({
    version: 1,
    txid: hexBytes(rootTXID),
    beef: Uint8Array.from(tx.toBEEF()),
    outputs: [payment.receipt],
    lifecycles: [{ statement, signer: client.identityKey, signature: Utils.toHex(signature) }]
  })
  return body
}
