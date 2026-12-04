import {
  Beef,
  ProtoWallet,
  Validation,
  parseOutputJSON,
  type ChainTracker,
  type Transaction,
  type TransactionInput,
  type WalletInterface,
  type WalletProtocol
} from '@bsv/sdk'
import { isMap, MAX_BODY, type EpicMap } from '../core/index.js'
import {
  fields,
  hash160,
  hex,
  hexOf,
  key,
  requireValue,
  source,
  sourceID,
  type Bytes
} from './bitcoin.js'
import { readSwapBalance, type SwapEvidence, type SwapLeg } from './swap.js'

type PublicWallet = Pick<WalletInterface, 'getPublicKey'>
const anyone = new ProtoWallet('anyone')
/** Each source must be independently confirmed. This concrete verifier requires complete BEEF. */
export function confirmedSwapParent(chain: ChainTracker) {
  return async (raw: Bytes, i: TransactionInput): Promise<Transaction> => {
    requireValue(raw.length > 0 && raw.length <= MAX_BODY, 'Invalid source proof size')
    const id = sourceID(i),
      beef = Beef.fromBinaryStrict(raw)
    requireValue(await beef.verify(chain, false), 'Invalid source BEEF')
    const parent = beef.findAtomicTransaction(id)
    requireValue(
      parent?.outputs[i.sourceOutputIndex] &&
        parent.merklePath &&
        (await parent.merklePath.verify(id, chain)),
      'Confirmed source required'
    )
    return parent
  }
}
export interface SwapCustody {
  maker: Bytes
  taker: Bytes
  mode: 'direct' | 'facilitated'
  wallet: PublicWallet
  originator?: string
}
interface ReceiptKey {
  protocolID: WalletProtocol
  keyID: string
}
function nativeReceiptKey(receipt: EpicMap, index: 0 | 1, sender: string): ReceiptKey {
  fields(receipt, 'outputIndex protocol paymentRemittance')
  const r = receipt.paymentRemittance
  requireValue(receipt.protocol === 'wallet payment' && isMap(r), 'Invalid BRC-29 receipt')
  fields(r, 'derivationPrefix derivationSuffix senderIdentityKey')
  requireValue(
    hexOf(key(r.senderIdentityKey)) === sender &&
      typeof r.derivationPrefix === 'string' &&
      typeof r.derivationSuffix === 'string',
    'Wrong remittance sender'
  )
  Validation.validateInternalizeOutput({
    outputIndex: index,
    protocol: 'wallet payment',
    paymentRemittance: {
      derivationPrefix: r.derivationPrefix,
      derivationSuffix: r.derivationSuffix,
      senderIdentityKey: sender
    }
  })
  return { protocolID: [2, '3241645161d8'], keyID: r.derivationPrefix + ' ' + r.derivationSuffix }
}
async function colorReceiptKey(
  receipt: EpicMap,
  leg: SwapLeg,
  index: 0 | 1,
  sender: string
): Promise<ReceiptKey> {
  const { assetBasket, COLOR_KEY_ID, colorProtocolID } =
    await import('@bsv/color-permission-module')
  fields(receipt, 'outputIndex protocol insertionRemittance')
  const r = receipt.insertionRemittance
  requireValue(receipt.protocol === 'basket insertion' && isMap(r), 'Invalid BRC-207 receipt')
  fields(r, 'basket customInstructions' + (Object.hasOwn(r, 'tags') ? ' tags' : ''))
  requireValue(
    r.basket === assetBasket(leg.asset, 'value') && typeof r.customInstructions === 'string',
    'Wrong 1Color receipt'
  )
  requireValue(
    r.tags === undefined ||
      (Array.isArray(r.tags) &&
        r.tags.every(
          (v): v is string =>
            typeof v === 'string' && !v.startsWith('p ') && !v.startsWith('color_')
        )),
    'Invalid 1Color tags'
  )
  const args = parseOutputJSON(r.customInstructions, { bytes: 1000 })
  requireValue(isMap(args), 'Invalid 1Color instructions')
  fields(
    args,
    'version assetId derivationPrefix derivationSuffix senderIdentityKey' +
      (Object.hasOwn(args, 'profileData') ? ' profileData' : '')
  )
  requireValue(
    args.version === 1 &&
      args.assetId === leg.asset &&
      args.senderIdentityKey === sender &&
      typeof args.derivationPrefix === 'string' &&
      typeof args.derivationSuffix === 'string' &&
      (args.profileData === undefined ||
        (isMap(args.profileData) && Object.keys(args.profileData).length === 0)),
    'Wrong 1Color asset, profile or sender'
  )
  Validation.validateInternalizeOutput({
    outputIndex: index,
    protocol: 'basket insertion',
    insertionRemittance: {
      basket: r.basket,
      customInstructions: r.customInstructions,
      ...(r.tags ? { tags: r.tags as string[] } : {})
    }
  })
  return {
    protocolID: colorProtocolID(leg.asset, args.derivationPrefix, args.derivationSuffix),
    keyID: COLOR_KEY_ID
  }
}
/** Validate each BRC-232 remittance and derive its beneficiary lock through the BRC-29 or BRC-207 wallet contract. */
export function swapRecipient(ctx: SwapCustody): SwapEvidence['recipient'] {
  const maker = hexOf(key(ctx.maker)),
    taker = hexOf(key(ctx.taker))
  return async (receipt: EpicMap, leg: SwapLeg, index: 0 | 1) => {
    const target = index === 0 ? taker : maker,
      other = index === 0 ? maker : taker
    const signer = ctx.mode === 'facilitated' ? anyone : ctx.wallet
    const self = (await signer.getPublicKey({ identityKey: true }, ctx.originator)).publicKey
    const sender = ctx.mode === 'facilitated' ? self : other
    requireValue(
      receipt.outputIndex === index &&
        (ctx.mode === 'facilitated' || self === target || self === other),
      'Wrong wallet or receipt position'
    )
    const { protocolID, keyID } =
      leg.asset === 'bsv'
        ? nativeReceiptKey(receipt, index, sender)
        : await colorReceiptKey(receipt, leg, index, sender)
    const forSelf = ctx.mode === 'direct' && self === target
    const { publicKey } = await signer.getPublicKey(
      { protocolID, keyID, forSelf, counterparty: forSelf ? other : target },
      ctx.originator
    )
    return hash160(key(hex(publicKey)))
  }
}
export interface SwapCoinPolicy {
  chain: ChainTracker
  /** Resolve real outpoint liveness and known conflicts on the selected network. */
  live(i: TransactionInput): Promise<void>
  /** Check authoritative source ownership and independent complete BRC-176 lineage, eligibility and active admission. */
  eligible(i: TransactionInput, coin: SwapLeg & { pkh: Bytes }): Promise<void>
  /** Reproduce whole-transaction preflight for every involved asset, including funding policy and applicable fee limits. */
  preflight: SwapEvidence['preflight']
}
export function verifiedSwapEvidence(ctx: SwapCustody, policy: SwapCoinPolicy): SwapEvidence {
  return {
    recipient: swapRecipient(ctx),
    preflight: policy.preflight,
    async confirmAndCheckLive(i) {
      const id = sourceID(i)
      requireValue(
        i.sourceTransaction?.merklePath &&
          (await i.sourceTransaction.merklePath.verify(id, policy.chain)),
        'Unconfirmed swap input'
      )
      await policy.live(i)
    },
    async funding(i) {
      const coin = readSwapBalance(source(i), sourceID(i), i.sourceOutputIndex)
      await policy.eligible(i, coin)
      return coin
    }
  }
}
