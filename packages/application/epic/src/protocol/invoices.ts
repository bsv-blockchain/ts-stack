import {
  EncryptedMessage,
  Hash,
  PrivateKey,
  ProtoWallet,
  PublicKey,
  Random,
  Signature,
  Utils,
  type WalletInterface
} from '@bsv/sdk'
import {
  check,
  compare,
  decodeCanonical,
  encodeCanonical,
  isMap,
  type EpicMap,
  type EpicValue
} from '../core/index.js'
import { bytes, invoiceSuffix, isAddressed, pubkey, validateTerms } from '../profiles/terms.js'
export const hex = (b: Uint8Array) => Utils.toHex(Array.from(b))
export const digest = (b: Uint8Array) => Uint8Array.from(Hash.sha256(Array.from(b)))
const base64 = (b: Uint8Array) => Utils.toBase64(Array.from(b))
export async function signRecord(
  wallet: Pick<WalletInterface, 'createSignature'>,
  name: string,
  id: Uint8Array,
  value: Uint8Array,
  peer: string
) {
  const { signature } = await wallet.createSignature({
    protocolID: [2, name],
    keyID: base64(id),
    counterparty: peer,
    data: Array.from(value)
  })
  return Uint8Array.from(signature)
}
export async function verifyRecord(
  wallet: Pick<WalletInterface, 'verifySignature'>,
  name: string,
  id: Uint8Array,
  value: Uint8Array,
  signer: Uint8Array,
  signature: EpicValue,
  publiclyVerifiable = true
) {
  check(
    signature instanceof Uint8Array && signature.length >= 8 && signature.length <= 72,
    'invalid signature length'
  )
  const canonical = Uint8Array.from(Signature.fromDER(Array.from(signature)).toDER() as number[])
  check(compare(canonical, signature) === 0, 'noncanonical DER signature')
  const verifier = publiclyVerifiable ? new ProtoWallet('anyone') : wallet
  const { valid } = await verifier.verifySignature({
    protocolID: [2, name],
    keyID: base64(id),
    counterparty: hex(pubkey(signer)),
    forSelf: false,
    data: Array.from(value),
    signature: Array.from(signature)
  })
  check(valid, 'invalid signed record')
}
export interface InvoiceContext {
  chain: Uint8Array
  c: Uint8Array
  q: Uint8Array
  settleKey: Uint8Array
  cancelKey: Uint8Array
}
export function invoiceContext(context: InvoiceContext, commitments: EpicValue[]) {
  return encodeCanonical([
    'EPIC invoice v1',
    bytes(context.chain, 32),
    bytes(context.c, 36),
    bytes(context.q, 32),
    commitments,
    pubkey(context.settleKey),
    pubkey(context.cancelKey)
  ])
}
export function termsCommitment(context: InvoiceContext, terms: EpicMap, salt: Uint8Array) {
  return digest(
    encodeCanonical(['EPIC terms v1', context.chain, context.c, context.q, bytes(salt, 32), terms])
  )
}
export function sealFor(value: EpicValue, recipient: Uint8Array) {
  return Uint8Array.from(
    EncryptedMessage.encrypt(
      Array.from(encodeCanonical(value)),
      PrivateKey.fromRandom(),
      PublicKey.fromString(hex(pubkey(recipient)))
    )
  )
}
export function openBox(box: Uint8Array, view: PrivateKey) {
  return decodeCanonical(Uint8Array.from(EncryptedMessage.decrypt(Array.from(box), view)))
}
export function invoiceCommitments(context: InvoiceContext, terms: EpicMap[], salts: Uint8Array[]) {
  check(
    terms.length === salts.length && terms.length >= 1 && terms.length <= 2,
    'invalid invoice option count'
  )
  check(new Set(salts.map(hex)).size === salts.length, 'invoice salts must be independent')
  const suffix = invoiceSuffix(context.settleKey, context.cancelKey)
  for (const t of terms) {
    check(isAddressed(t.profile), 'unsupported invoice')
    validateTerms(t, suffix)
  }
  if (terms.length === 2) {
    check(terms[0].profile !== terms[1].profile, 'duplicate invoice option')
    for (const field of ['payee', 'payer', 'url', 'expires', 'settleKey', 'cancelKey']) {
      check(
        compare(encodeCanonical(terms[0][field]), encodeCanonical(terms[1][field])) === 0,
        'inconsistent invoice choices'
      )
    }
    const route = (t: EpicMap) => (isMap(t.facilitator) ? t.facilitator.key : null)
    check(
      compare(encodeCanonical(route(terms[0])), encodeCanonical(route(terms[1]))) === 0,
      'different receiving modes'
    )
  }
  return terms.map((t, i) => [t.profile, termsCommitment(context, t, salts[i])])
}
function openingFields(option: EpicMap, view?: PrivateKey): EpicValue[] {
  if (option.public === true) {
    return [option.q, option.L, option.salt, option.terms, option.sig]
  } else {
    check(view && Array.isArray(option.boxes), 'invoice viewing key required')
    const key = view.toPublicKey().toString(),
      boxes = option.boxes.filter(
        (v): v is Uint8Array => v instanceof Uint8Array && hex(v.subarray(37, 70)) === key
      )
    check(boxes.length === 1, 'invoice viewer mismatch')
    const record = openBox(boxes[0], view)
    check(Array.isArray(record) && record.length === 5, 'invalid invoice opening')
    return record
  }
}
function viewerRole(identity: string, payer: Uint8Array, merchant: Uint8Array) {
  if (identity === hex(payer)) return 'payer'
  if (identity === hex(merchant)) return 'payee'
  throw new Error('wallet is not a full invoice viewer')
}
export function openInvoiceOption(args: {
  option: EpicMap
  uris: string[]
  index: number
  context: InvoiceContext
  view?: PrivateKey
  merchant: Uint8Array
  wallet: WalletInterface
  now: number
}): Promise<EpicMap> {
  return verify()
  async function verify() {
    const { option, uris, index, context, merchant, wallet, now } = args
    const [q, L, salt, t, sig] = openingFields(option, args.view)
    check(
      Array.isArray(L) &&
        L.length === uris.length &&
        isMap(t) &&
        isAddressed(t.profile) &&
        t.profile === uris[index] &&
        option.profile === t.profile,
      'invoice option mismatch'
    )
    check(
      compare(bytes(q, 32), context.q) === 0 && compare(pubkey(t.payee), merchant) === 0,
      'invoice identity mismatch'
    )
    for (const [i, v] of L.entries()) {
      check(Array.isArray(v) && v.length === 2 && v[0] === uris[i], 'commitment list mismatch')
      bytes(v[1], 32)
    }
    const entry = L[index]
    check(
      Array.isArray(entry) &&
        compare(bytes(entry[1], 32), termsCommitment(context, t, bytes(salt, 32))) === 0,
      'invoice commitment mismatch'
    )
    validateTerms(t, invoiceSuffix(context.settleKey, context.cancelKey), { now })
    const self = (await wallet.getPublicKey({ identityKey: true })).publicKey,
      payer = pubkey(t.payer)
    const role = viewerRole(self, payer, merchant)
    const keys = await deriveInvoiceKeys(
      wallet,
      context.q,
      role === 'payer' ? merchant : payer,
      role
    )
    check(
      compare(keys.settleKey, context.settleKey) === 0 &&
        compare(keys.cancelKey, context.cancelKey) === 0,
      'invalid invoice role derivation'
    )
    if (option.public !== true)
      check(
        Array.isArray(option.boxes) && option.boxes.length === (isMap(t.facilitator) ? 3 : 2),
        'wrong invoice viewer count'
      )
    await verifyRecord(
      wallet,
      'epic invoice terms',
      context.q,
      invoiceContext(context, L),
      merchant,
      sig
    )
    return t
  }
}
export async function deriveInvoiceKeys(
  wallet: Pick<WalletInterface, 'getPublicKey'>,
  q: Uint8Array,
  other: Uint8Array,
  role: 'payer' | 'payee'
) {
  const derive = async (r: 'payer' | 'payee') =>
    Uint8Array.from(
      Utils.toArray(
        (
          await wallet.getPublicKey({
            protocolID: [2, 'epic invoice spend'],
            keyID: base64(bytes(q, 32)) + ' ' + r,
            counterparty: hex(pubkey(other)),
            forSelf: r === role
          })
        ).publicKey,
        'hex'
      )
    )
  return { settleKey: await derive('payer'), cancelKey: await derive('payee') }
}
export function freshInvoiceId() {
  return Uint8Array.from(Random(32))
}
export async function createSealedOptions(
  wallet: Pick<WalletInterface, 'createSignature' | 'getPublicKey'>,
  context: InvoiceContext,
  terms: EpicMap[],
  viewers: { payer: Uint8Array; merchant: Uint8Array; facilitator?: Uint8Array }
) {
  const salts = terms.map(freshInvoiceId),
    L = invoiceCommitments(context, terms, salts)
  const termsHash = invoiceContext(context, L)
  const payee = pubkey(terms[0].payee),
    payer = pubkey(terms[0].payer)
  check(
    (await wallet.getPublicKey({ identityKey: true })).publicKey === hex(payee),
    'wrong invoice issuer'
  )
  const roles = await deriveInvoiceKeys(wallet, context.q, payer, 'payee')
  check(
    compare(roles.settleKey, context.settleKey) === 0 &&
      compare(roles.cancelKey, context.cancelKey) === 0,
    'wrong invoice role keys'
  )
  const publicIdentities = new Set([
    hex(payer),
    hex(payee),
    hex(context.settleKey),
    hex(context.cancelKey)
  ])
  if (isMap(terms[0].facilitator)) publicIdentities.add(hex(pubkey(terms[0].facilitator.key)))
  const viewKeys = Object.values(viewers).map(k => hex(pubkey(k)))
  check(
    new Set(viewKeys).size === viewKeys.length && viewKeys.every(k => !publicIdentities.has(k)),
    'invoice viewers require distinct one-use keys'
  )
  const sig = await signRecord(wallet, 'epic invoice terms', context.q, termsHash, 'anyone')
  check(
    compare(invoiceContext(context, invoiceCommitments(context, terms, salts)), termsHash) === 0,
    'changed invoice terms'
  )
  return Promise.all(
    terms.map(async (t, i) => {
      const record = [context.q, L, salts[i], t, sig],
        boxes = [sealFor(record, viewers.payer), sealFor(record, viewers.merchant)]
      if (isMap(t.facilitator)) {
        check(viewers.facilitator, 'missing facilitator viewing key')
        const r = [
          'EPIC invoice route v1',
          context.chain,
          context.c,
          context.q,
          L,
          i,
          context.settleKey,
          context.cancelKey,
          t.payee,
          t.facilitator.key,
          t.url,
          t.asset ?? 'bsv',
          t.amount,
          t.expires,
          digest(encodeCanonical(['EPIC payer v1', context.q, t.payer]))
        ]
        boxes.push(
          sealFor(
            [
              r,
              await signRecord(
                wallet,
                'epic delivery route',
                context.q,
                encodeCanonical(r),
                'anyone'
              )
            ],
            viewers.facilitator
          )
        )
      } else check(!viewers.facilitator, 'unexpected facilitator')
      return { profile: t.profile, boxes }
    })
  )
}
