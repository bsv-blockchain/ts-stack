import { walletPages } from './pages.js'
import { eachInOrder } from '../core/sequence.js'
import { Hash, Random, Utils } from '@bsv/sdk/primitives'
import { PushDrop, UnlockingScript } from '@bsv/sdk/script'
import { Transaction } from '@bsv/sdk/transaction'
import {
  validateWalletResult,
  type CreateActionOutput,
  type WalletInterface
} from '@bsv/sdk/wallet'
import {
  ColorPlan,
  COLOR_KEY_ID,
  COLOR_OFFLINE_TAG,
  assetBasket,
  colorProtocolID,
  readTokenOutput
} from '@bsv/color-permission-module'
import { OneColor } from '@bsv/templates'
import { check } from '../core/index.js'
import { amount } from '../profiles/terms.js'
import type { EpicSourceInput } from './client.js'
import type { ReservedPayment } from './payment.js'

export interface ColorFundingPolicy {
  wallet: WalletInterface
  originator?: string
  /** An ordinary external application uses the installed BRC-207 permission module.
   * A wallet internals implementation may use its underlying protected key and basket authority. */
  walletHost?: boolean
  /** Confirm the exact named BRC-162 deployment, required-profile policy and outpoint admission
   * on the selected chain. False means unavailable, conflicted or inadmissible. */
  spendable: (asset: string, source: Transaction, vout: number) => Promise<boolean>
}
const base64 = () => Utils.toBase64(Random(16))

async function custodyInput(
  policy: ColorFundingPolicy,
  asset: string,
  source: Transaction,
  vout: number,
  instructions: string | undefined,
  pubKeyHash: number[]
): Promise<EpicSourceInput> {
  const wallet = policy.wallet,
    origin = policy.originator
  check(typeof instructions === 'string', 'missing token custody')
  const data: unknown = JSON.parse(instructions)
  check(
    data !== null &&
      typeof data === 'object' &&
      'version' in data &&
      data.version === 1 &&
      'assetId' in data &&
      data.assetId === asset &&
      'senderIdentityKey' in data &&
      typeof data.senderIdentityKey === 'string' &&
      'derivationPrefix' in data &&
      typeof data.derivationPrefix === 'string' &&
      'derivationSuffix' in data &&
      typeof data.derivationSuffix === 'string',
    'incorrect token custody'
  )
  const protocol = colorProtocolID(asset, data.derivationPrefix, data.derivationSuffix)
  const child = (
    await wallet.getPublicKey(
      {
        protocolID: protocol,
        keyID: COLOR_KEY_ID,
        counterparty: data.senderIdentityKey,
        forSelf: true
      },
      origin
    )
  ).publicKey
  const key = Utils.toArray(child, 'hex')
  check(Utils.toHex(Hash.hash160(key)) === Utils.toHex(pubKeyHash), 'token custody key mismatch')
  const signer = new PushDrop(wallet, origin).unlock(
    protocol,
    COLOR_KEY_ID,
    data.senderIdentityKey,
    'all',
    false,
    1,
    source.outputs[vout].lockingScript
  )
  return {
    tx: source,
    vout,
    unlockingScriptLength: 108,
    sign: async (tx, i) => {
      const sig = await signer.sign(tx, i)
      return new UnlockingScript([...sig.chunks, { op: key.length, data: key }])
    }
  }
}

async function selectInputs(
  policy: ColorFundingPolicy,
  asset: string,
  units: bigint,
  basket: string
) {
  const wallet = policy.wallet,
    origin = policy.originator
  let total = 0n,
    expected: number | undefined
  const selected: EpicSourceInput[] = [],
    points = new Set<string>()
  const pages = walletPages(async offset => {
    const args = {
      basket,
      include: 'entire transactions' as const,
      includeCustomInstructions: true,
      includeTags: true,
      limit: 50,
      offset
    }
    const result = validateWalletResult('listOutputs', await wallet.listOutputs(args, origin), args)
    expected ??= result.totalOutputs
    check(expected === result.totalOutputs, '1Color inventory changed during listing')
    const next = offset + result.outputs.length
    check(result.outputs.length > 0 || next >= expected, 'incomplete token inventory')
    return { page: result, next: next < expected ? next : undefined }
  })
  for await (const result of pages) {
    await eachInOrder(result.outputs, async row => {
      if (total >= units) return
      check(!points.has(row.outpoint), 'duplicate token outpoint')
      points.add(row.outpoint)
      if (!row.spendable || row.tags?.includes(COLOR_OFFLINE_TAG)) return
      check(result.BEEF, 'missing token source evidence')
      const [id, index] = row.outpoint.split('.'),
        vout = Number(index)
      const source = Transaction.fromBEEF(result.BEEF, id),
        o = source.outputs[vout]
      check(source.id('hex') === id && o?.satoshis === 1, 'misidentified token source')
      const token = readTokenOutput(o.lockingScript, { txid: id, vout })
      check(
        token?.role === 'value' &&
          token.encoding === 'brc162' &&
          token.assetId === asset &&
          token.pubKeyHash,
        'unexpected token in value basket'
      )
      if (token.deploy || !(await policy.spendable(asset, source, vout))) return
      if (policy.walletHost)
        selected.push(
          await custodyInput(policy, asset, source, vout, row.customInstructions, token.pubKeyHash)
        )
      total += token.amount
    })
    if (total >= units) break
  }
  check(total >= units, 'insufficient admitted 1Color funds')
  return { selected, total }
}

/** Source, value and change selection for BRC-207 wallet baskets, with independent topic preflight. */
export function walletColorFunding(
  policy: ColorFundingPolicy
): NonNullable<ReservedPayment['colorFunding']> {
  return async (asset, units) => {
    check(asset !== 'bsv' && amount(units.toString(), asset) === units, 'invalid 1Color request')
    const basket = assetBasket(asset, 'value'),
      wallet = policy.wallet,
      origin = policy.originator
    const { selected, total } = await selectInputs(policy, asset, units, basket)
    const plan: ColorPlan = {
      version: 1,
      assets: [asset],
      ownedOutputs: [],
      operations: [{ assetId: asset, operation: 'transfer' }],
      inputPositions: [],
      changePositions: [],
      sighashTypes: []
    }
    const change: CreateActionOutput[] = []
    if (policy.walletHost && total > units) {
      const prefix = base64(),
        suffix = base64()
      const payer = (await wallet.getPublicKey({ identityKey: true }, origin)).publicKey
      const protocolID = colorProtocolID(asset, prefix, suffix)
      const child = (
        await wallet.getPublicKey(
          { protocolID, keyID: COLOR_KEY_ID, counterparty: payer, forSelf: true },
          origin
        )
      ).publicKey
      const lock = new OneColor().lock(
        asset,
        total - units,
        Hash.hash160(Utils.toArray(child, 'hex'))
      )
      const rem = {
        assetId: asset,
        senderIdentityKey: payer,
        derivationPrefix: prefix,
        derivationSuffix: suffix
      }
      change.push({
        basket,
        outputDescription: 'EPIC token change',
        satoshis: 1,
        lockingScript: lock.toHex(),
        tags: ['p color ' + Utils.toHex(Random(32))],
        customInstructions: JSON.stringify({ version: 1, ...rem })
      })
      plan.ownedOutputs = [{ outputIndex: 1, ...rem }]
    }
    return {
      inputs: selected,
      change,
      planLabels: ColorPlan.toLabels(plan),
      preflight: async tx => {
        let seen = 0n
        await eachInOrder(tx.inputs, async i => {
          const parent = i.sourceTransaction
          check(parent, 'incomplete actual funder evidence')
          const vout = i.sourceOutputIndex,
            o = parent.outputs[vout]
          const token = readTokenOutput(o.lockingScript, { txid: parent.id('hex'), vout })
          if (!token) return
          check(
            token.assetId === asset &&
              token.role === 'value' &&
              !token.deploy &&
              (await policy.spendable(asset, parent, vout)),
            'unadmitted actual token input'
          )
          seen += token.amount
        })
        check(seen >= units, 'wallet did not fund the native token transfer')
      }
    }
  }
}
