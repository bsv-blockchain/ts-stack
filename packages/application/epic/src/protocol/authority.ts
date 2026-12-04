import type { PrivateKey, WalletInterface } from '@bsv/sdk'
import {
  check,
  compare,
  encodeCanonical,
  isMap,
  type EpicMap,
  type EpicValue
} from '../core/index.js'
import { amount, bytes, endpointUrl, exact, pubkey, profileId } from '../profiles/terms.js'
import {
  deriveInvoiceKeys,
  digest,
  hex,
  invoiceCommitments,
  invoiceContext,
  openBox,
  signRecord,
  verifyRecord,
  type InvoiceContext
} from './invoices.js'

function equals(a: EpicValue, b: EpicValue) {
  return compare(encodeCanonical(a), encodeCanonical(b)) === 0
}
export function delegationBytes(chain: Uint8Array, c: Uint8Array, terms: EpicMap) {
  check(isMap(terms.facilitator), 'missing facilitator')
  const key = pubkey(terms.facilitator.key)
  check(compare(key, pubkey(terms.payee)) !== 0, 'beneficiary cannot delegate to self')
  return encodeCanonical([
    'EPIC delegation v1',
    bytes(chain, 32),
    bytes(c, 36),
    { ...terms, facilitator: { key } }
  ])
}
export async function delegateRoute(
  wallet: WalletInterface,
  chain: Uint8Array,
  c: Uint8Array,
  terms: EpicMap,
  facilitator: Uint8Array
): Promise<EpicMap> {
  const data = delegationBytes(chain, c, { ...terms, facilitator: { key: facilitator } })
  check(
    (await wallet.getPublicKey({ identityKey: true })).publicKey === hex(pubkey(terms.payee)),
    'wrong authorizing wallet'
  )
  return {
    ...terms,
    facilitator: {
      key: facilitator,
      sig: await signRecord(wallet, 'epic delivery route', c, data, 'anyone')
    }
  }
}
export async function verifyRoute(
  wallet: WalletInterface,
  chain: Uint8Array,
  c: Uint8Array,
  terms: EpicMap
) {
  const url = endpointUrl(terms.url),
    payee = pubkey(terms.payee)
  if (terms.facilitator === undefined)
    return { url, key: payee, beneficiary: payee, mode: 'direct' as const }
  check(isMap(terms.facilitator), 'invalid delegation')
  exact(terms.facilitator, ['key', 'sig'])
  await verifyRecord(
    wallet,
    'epic delivery route',
    c,
    delegationBytes(chain, c, terms),
    payee,
    terms.facilitator.sig
  )
  return {
    url,
    key: pubkey(terms.facilitator.key),
    beneficiary: payee,
    mode: 'facilitated' as const
  }
}
export async function openLimitedRoute(input: {
  wallet: WalletInterface
  context: InvoiceContext
  box: Uint8Array
  view: PrivateKey
  index: number
  uris: string[]
  payer: Uint8Array
  payee: Uint8Array
  facilitator: Uint8Array
  url: string
  now: number
}) {
  check(
    (await input.wallet.getPublicKey({ identityKey: true })).publicKey ===
      hex(pubkey(input.facilitator)),
    'wrong facilitator wallet'
  )
  const { context, uris, index } = input,
    opening = openBox(input.box, input.view)
  check(
    Array.isArray(opening) &&
      opening.length === 2 &&
      Array.isArray(opening[0]) &&
      opening[0].length === 15,
    'invalid limited authorization'
  )
  const [r, sig] = opening,
    [
      tag,
      chain,
      c,
      q,
      list,
      j,
      settle,
      cancel,
      payee,
      facilitator,
      url,
      asset,
      quantity,
      expires,
      payerBinding
    ] = r
  check(
    tag === 'EPIC invoice route v1' &&
      equals(chain, context.chain) &&
      equals(c, context.c) &&
      equals(q, context.q) &&
      equals(settle, context.settleKey) &&
      equals(cancel, context.cancelKey) &&
      equals(payee, input.payee) &&
      equals(facilitator, input.facilitator) &&
      endpointUrl(url) === input.url &&
      j === index,
    'invoice route mismatch'
  )
  check(
    Array.isArray(list) && list.length === uris.length && index >= 0 && index < uris.length,
    'invalid route option list'
  )
  list.forEach((entry, i) => {
    check(
      Array.isArray(entry) && entry.length === 2 && entry[0] === uris[i],
      'invalid route commitment'
    )
    bytes(entry[1], 32)
  })
  check(
    uris[index] === profileId(asset === 'bsv' ? 'bsv-invoice' : '1color-invoice'),
    'route asset differs from selected profile'
  )
  check(
    typeof expires === 'number' && Number.isSafeInteger(expires) && expires > input.now,
    'expired invoice route'
  )
  amount(quantity, asset)
  check(
    equals(
      payerBinding,
      digest(encodeCanonical(['EPIC payer v1', context.q, pubkey(input.payer)]))
    ),
    'wrong authenticated payer'
  )
  await verifyRecord(
    input.wallet,
    'epic delivery route',
    context.q,
    encodeCanonical(r),
    input.payee,
    sig
  )
  return { asset: asset as string, amount: quantity as string, expires }
}
export function publicInvoiceProposal(
  context: InvoiceContext,
  terms: EpicMap[],
  salts: Uint8Array[]
) {
  const L = invoiceCommitments(context, terms, salts)
  return { terms, salts, L, H: invoiceContext(context, L) }
}
export async function approvePublicInvoice(
  wallet: WalletInterface,
  context: InvoiceContext,
  terms: EpicMap[],
  salts: Uint8Array[],
  H: Uint8Array,
  approve: (terms: readonly EpicMap[]) => Promise<boolean>
) {
  const proposal = publicInvoiceProposal(context, terms, salts),
    payee = pubkey(terms[0].payee),
    own = (await wallet.getPublicKey({ identityKey: true })).publicKey
  check(equals(proposal.H, H) && hex(pubkey(terms[0].payer)) === own, 'unexpected public invoice')
  const roles = await deriveInvoiceKeys(wallet, context.q, payee, 'payer')
  check(
    equals(roles.settleKey, context.settleKey) && equals(roles.cancelKey, context.cancelKey),
    'wrong public invoice role keys'
  )
  check(await approve(terms), 'public disclosure declined')
  check(
    equals(publicInvoiceProposal(context, terms, salts).H, proposal.H) && equals(H, proposal.H),
    'invoice changed during disclosure approval'
  )
  return signRecord(
    wallet,
    'epic public consent',
    context.q,
    encodeCanonical(['EPIC public consent v1', context.chain, context.c, context.q, H]),
    hex(payee)
  )
}
export async function createPublicOptions(
  wallet: WalletInterface,
  context: InvoiceContext,
  terms: EpicMap[],
  salts: Uint8Array[],
  payerSig: Uint8Array,
  merchantApproval: (terms: readonly EpicMap[]) => Promise<boolean>
) {
  const { H, L } = publicInvoiceProposal(context, terms, salts),
    payer = pubkey(terms[0].payer)
  check(
    (await wallet.getPublicKey({ identityKey: true })).publicKey === hex(pubkey(terms[0].payee)),
    'wrong merchant'
  )
  const keys = await deriveInvoiceKeys(wallet, context.q, payer, 'payee')
  check(
    equals(keys.settleKey, context.settleKey) && equals(keys.cancelKey, context.cancelKey),
    'wrong public invoice role keys'
  )
  await verifyRecord(
    wallet,
    'epic public consent',
    context.q,
    encodeCanonical(['EPIC public consent v1', context.chain, context.c, context.q, H]),
    payer,
    payerSig,
    false
  )
  check(await merchantApproval(terms), 'merchant declined public disclosure')
  const sig = await signRecord(wallet, 'epic invoice terms', context.q, H, 'anyone')
  check(
    equals(publicInvoiceProposal(context, terms, salts).H, H),
    'invoice changed during publication approval'
  )
  return terms.map((t, i) => ({
    profile: t.profile,
    public: true,
    q: context.q,
    L,
    salt: salts[i],
    terms: t,
    sig
  }))
}
