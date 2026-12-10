import { Utils } from '@bsv/sdk/primitives'
import { P2PKH, PushDrop, UnlockingScript } from '@bsv/sdk/script'
import { Transaction } from '@bsv/sdk/transaction'
import {
  completeBoundAction,
  type BoundActionOptions,
  type CreateActionOutput
} from '@bsv/sdk/wallet'
import { check, compare, decodeCode, type EpicMap } from '../core/index.js'
import {
  eligibleLegacyAddress,
  amount,
  invoiceSuffix,
  isAddressed,
  isReusablePayment,
  profileId,
  pubkey,
  reusableCancellationKeyId,
  reusableCancellationProtocol,
  reusableCancellationSuffix
} from '../profiles/index.js'
import { deriveInvoiceKeys, digest, hex } from '../protocol/invoices.js'
import {
  actionLabel,
  newEpicAttempt,
  walletModes,
  type EpicResolved,
  type EpicWalletClient
} from './client.js'
import { reviewingWallet, transactionFee } from './payment.js'

export type ChainPayment =
  | {
      kind: 'legacy'
      satoshis: string
      /** Active BRC-234 stage under the selected, verified header history. */ stage: () => Promise<number>
    }
  | { kind: 'fixed-invoice'; maxWitnessBytes?: number }
  | { kind: 'cancel-invoice'; profile: string; q: Uint8Array; payer: Uint8Array }
  | { kind: 'cancel-reusable'; profile: string }

export interface OnChainReview {
  maxFee: number
  /** Verify live funding, branch binding, intended recipient, wallet-owned change and consent for these exact bytes. */
  approve(tx: Transaction, fee: number, registration: EpicResolved): Promise<void>
}

function isCancellation(plan: ChainPayment): boolean {
  return plan.kind === 'cancel-invoice' || plan.kind === 'cancel-reusable'
}

function choice(plan: ChainPayment): string {
  if (plan.kind === 'legacy') return profileId('legacy-address')
  if (plan.kind === 'fixed-invoice') return profileId('fixed-key-invoice')
  check(
    plan.kind === 'cancel-reusable' ? isReusablePayment(plan.profile) : isAddressed(plan.profile),
    'wrong cancellation profile'
  )
  return plan.profile
}
async function resolveChain(
  client: EpicWalletClient,
  code: string,
  plan: ChainPayment
): Promise<EpicResolved> {
  const r = await client.resolve(
    code,
    choice(plan),
    'onchain',
    isCancellation(plan) ? 'issuer' : 'payer'
  )
  if (plan.kind === 'legacy') eligibleLegacyAddress(r.option.address, await plan.stage())
  return r
}

function templateHash(tx: Transaction): Uint8Array {
  const blank = Transaction.fromBinary(tx.toBinary())
  for (const i of blank.inputs) i.unlockingScript = new UnlockingScript()
  return digest(Uint8Array.from(blank.toBinary()))
}

/** Sign once and persist. Broadcast with publishChainPayment, including the final BRC-234 stage check. */
export async function signChainPayment(
  client: EpicWalletClient,
  code: string,
  plan: ChainPayment,
  review: OnChainReview,
  attempt = newEpicAttempt()
): Promise<{ attempt: string; tx: Transaction }> {
  check(Number.isSafeInteger(review.maxFee) && review.maxFee >= 0, 'invalid fee cap')
  const r = await resolveChain(client, code, plan)
  const outputs: CreateActionOutput[] = []
  const signers: NonNullable<BoundActionOptions['inputSigners']> = {}
  const marker = r.tx.id('hex') + '.0'
  let witnessLimit = 0
  if (plan.kind === 'legacy') {
    const value = Number(amount(plan.satoshis)),
      address = eligibleLegacyAddress(r.option.address, await plan.stage())
    outputs.push({
      satoshis: value,
      lockingScript: new P2PKH().lock(address).toHex(),
      outputDescription: 'EPIC legacy payment'
    })
  } else if (plan.kind === 'fixed-invoice') {
    const { fixedInvoicePayout, buildFixedInvoicePayment } =
      await import('../advanced/fixed-invoice.js')
    const pay = fixedInvoicePayout(r.registration.bytes)
    outputs.push({
      satoshis: pay.satoshis!,
      lockingScript: pay.lockingScript.toHex(),
      outputDescription: 'EPIC fixed invoice payment'
    })
    witnessLimit = plan.maxWitnessBytes ?? 4096
    check(
      Number.isSafeInteger(witnessLimit) && witnessLimit >= 128 && witnessLimit <= 16_000_000,
      'invalid witness budget'
    )
    signers[marker] = (tx, i) => {
      check(
        i === 0 && tx.version === 1 && tx.lockTime === 0 && tx.inputs[0].sequence === 0xffffffff,
        'incorrect covenant placement or transaction header'
      )
      const spend = buildFixedInvoicePayment(
        r.tx,
        r.registration.digest,
        tx.inputs.slice(1),
        tx.outputs.slice(1),
        review.maxFee
      )
      const script = spend.inputs[0].unlockingScript!
      check(script.toBinary().length <= witnessLimit, 'covenant witness exceeds declared budget')
      return Promise.resolve(script)
    }
  } else {
    const template = new PushDrop(client.wallet, client.originator)
    const lockingScript = r.tx.outputs[0].lockingScript
    if (plan.kind === 'cancel-reusable') {
      const payee = pubkey(r.option.payee)
      check(
        hex(payee) === client.identityKey &&
          compare(
            reusableCancellationSuffix(payee, r.registration.payload.c),
            r.registration.suffix
          ) === 0,
        'wallet does not control reusable cancellation'
      )
      const unlock = template.unlock(
        reusableCancellationProtocol(),
        reusableCancellationKeyId(r.registration.payload.c),
        'anyone',
        'all',
        false,
        1,
        lockingScript
      )
      signers[marker] = (tx, i) => unlock.sign(tx, i)
      witnessLimit = 74
    } else {
      const keys = await deriveInvoiceKeys(client.wallet, plan.q, pubkey(plan.payer), 'payee')
      check(
        compare(invoiceSuffix(keys.settleKey, keys.cancelKey), r.registration.suffix) === 0,
        'wallet does not control invoice cancellation'
      )
      const unlock = template.unlock(
        [2, 'epic invoice spend'],
        Utils.toBase64(Array.from(plan.q)) + ' payee',
        hex(plan.payer),
        'all',
        false,
        1,
        lockingScript
      )
      signers[marker] = async (tx, i) =>
        new UnlockingScript([{ op: 0 }, ...(await unlock.sign(tx, i)).chunks])
      witnessLimit = 75
    }
    // One supplied output ensures a valid transaction even for a one-satoshi marker. Any
    // additional change belongs to the funder and is checked during approval.
    const refund = await client.wallet.getPublicKey(
      { protocolID: [2, 'epic cancellation return'], keyID: attempt, counterparty: 'self' },
      client.originator
    )
    const { Hash } = await import('@bsv/sdk/primitives')
    const script = new P2PKH().lock(Hash.hash160(Utils.toArray(refund.publicKey, 'hex')))
    outputs.push({
      satoshis: 1,
      lockingScript: script.toHex(),
      outputDescription: 'EPIC cancellation return',
      basket: client.basket.name,
      customInstructions: JSON.stringify({
        version: 1,
        protocol: 'epic cancellation return',
        keyID: attempt
      })
    })
  }
  // No private keys, attempt identifiers or order data appear in a public registration marker.
  const detail: EpicMap = {
    operation: plan.kind,
    profile: r.profile,
    issuance: r.tx.id('hex'),
    maxFee: review.maxFee
  }
  await client.journal.transition(r.code, attempt, [undefined], {
    kind: 'signing',
    time: Date.now(),
    detail
  })
  const authorizeMoney = () =>
    client.scopes(
      r.scheme,
      r.profile,
      isCancellation(plan) ? 'issuer' : 'payer',
      walletModes(r.option)
    )
  for (const [point, sign] of Object.entries(signers))
    signers[point] = async (tx, i) => {
      await authorizeMoney()
      return sign(tx, i)
    }
  const wallet = reviewingWallet(client.guardedWallet(authorizeMoney), async tx => {
    const active = await resolveChain(client, r.code, plan)
    check(active.tx.id('hex') === r.tx.id('hex'), 'changed issuance')
    check(
      tx.outputs[0]?.satoshis === outputs[0].satoshis &&
        tx.outputs[0].lockingScript.toHex() === outputs[0].lockingScript,
      'changed payment output'
    )
    const fee = transactionFee(tx)
    check(fee <= review.maxFee, 'excessive transaction fee')
    if (plan.kind !== 'legacy')
      check(
        tx.inputs.some(
          i =>
            (i.sourceTXID ?? i.sourceTransaction?.id('hex')) === r.tx.id('hex') &&
            i.sourceOutputIndex === 0
        ),
        'missing marker'
      )
    const { readAnyTokenOutput } = await import('@bsv/color-permission-module')
    for (const i of tx.inputs) {
      const source = i.sourceTransaction!
      check(
        !readAnyTokenOutput(source.outputs[i.sourceOutputIndex].lockingScript, {
          txid: source.id('hex'),
          vout: i.sourceOutputIndex
        }),
        'unexpected token funding'
      )
    }
    for (const [vout, output] of tx.outputs.entries())
      check(
        !readAnyTokenOutput(output.lockingScript, { txid: tx.id('hex'), vout }),
        'unexpected token output'
      )
    await review.approve(tx, fee, r)
    if (plan.kind === 'legacy') eligibleLegacyAddress(r.option.address, await plan.stage())
    await client.journal.transition(r.code, attempt, ['signing'], {
      kind: 'authorized',
      time: Date.now(),
      detail: { ...detail, template: templateHash(tx) }
    })
  })
  const tx = await completeBoundAction(
    wallet,
    {
      version: 1,
      lockTime: 0,
      description: isCancellation(plan) ? 'Cancel EPIC registration' : 'Pay EPIC on chain',
      labels: [actionLabel(attempt)],
      outputs,
      options: { noSend: true, randomizeOutputs: false },
      ...(witnessLimit
        ? {
            inputBEEF: r.tx.toBEEF(),
            inputs: [
              {
                outpoint: marker,
                inputDescription: 'EPIC invoice marker',
                sequenceNumber: 0xffffffff,
                unlockingScriptLength: witnessLimit
              }
            ]
          }
        : {})
    },
    { inputSigners: signers },
    client.originator
  )
  await recoverChainPayment(client, r.code, attempt, tx)
  return { attempt, tx }
}

export async function recoverChainPayment(
  client: EpicWalletClient,
  code: string,
  attempt: string,
  tx: Transaction
): Promise<void> {
  let authorization: EpicMap | undefined
  for await (const e of client.journal.forAttempt(code, attempt))
    if (e.attempt === attempt) {
      if (e.kind === 'signed') {
        check(e.txid === tx.id('hex'), 'different recovered transaction')
        return
      }
      if (e.kind === 'authorized') authorization = e.detail
    }
  check(
    authorization &&
      ['legacy', 'fixed-invoice', 'cancel-invoice', 'cancel-reusable'].includes(
        String(authorization.operation)
      ) &&
      authorization.template instanceof Uint8Array &&
      compare(templateHash(tx), authorization.template) === 0 &&
      tx.inputs.every(i => i.unlockingScript?.toBinary().length),
    'unmatched reviewed action'
  )
  await client.journal.transition(code, attempt, ['authorized'], {
    kind: 'signed',
    time: Date.now(),
    txid: tx.id('hex'),
    detail: { ...authorization, beef: Uint8Array.from(tx.toAtomicBEEF()) }
  })
}

export async function publishChainPayment(
  client: EpicWalletClient,
  code: string,
  attempt: string,
  plan: ChainPayment,
  /** Independently verify original TXID inclusion or processor acceptance, plus tm_epic admission on marker spends. */
  alreadyPublished: (tx: Transaction) => Promise<boolean>
): Promise<string> {
  const profile = choice(plan)
  let signed: EpicMap | undefined, txid: string | undefined
  for await (const e of client.journal.forAttempt(code, attempt)) {
    if (e.kind === 'signed') {
      signed = e.detail
      txid = e.txid
    }
    if (e.kind === 'submitted' && txid === e.txid) return txid!
  }
  check(
    signed &&
      txid &&
      signed.profile === profile &&
      signed.operation === plan.kind &&
      signed.beef instanceof Uint8Array,
    'original signed payment required'
  )
  const tx = Transaction.fromAtomicBEEF(signed.beef)
  check(tx.id('hex') === txid, 'changed stored transaction')
  if (!(await alreadyPublished(tx))) {
    const r = await resolveChain(client, code, plan)
    check(r.tx.id('hex') === signed.issuance, 'wrong issuance')
    await client.scopes(
      decodeCode(code).scheme,
      profile,
      isCancellation(plan) ? 'issuer' : 'payer',
      walletModes(r.option)
    )
    await client.publishSpend(tx, profile)
  }
  await client.journal.transition(code, attempt, ['signed'], {
    kind: 'submitted',
    time: Date.now(),
    txid,
    detail: { profile }
  })
  return txid
}
