import { awaitFromSync, mapAwaitFromSync } from '../../utility/promiseFromSync'
import {
  type ValidCreateActionArgs,
  type ValidCreateActionInput,
  type ValidProcessActionArgs
} from '@bsv/sdk/wallet/validationHelpers'
import {
  AtomicBEEF,
  Beef,
  CreateActionResult,
  OutpointString,
  SendWithResult,
  SignableTransaction,
  TelemetrySpan,
  TXIDHexString,
  Transaction
} from '@bsv/sdk'
import { buildSignableTransaction } from './buildSignableTransaction'
import {
  AuthId,
  ReviewActionResult,
  StorageProcessActionArgs,
  StorageProcessActionResults
} from '../../sdk/WalletStorage.interfaces'
import { completeSignedTransaction, verifyUnlockScripts } from './completeSignedTransaction'
import { PendingSignAction, Wallet } from '../../Wallet'
import { WERR_INTERNAL } from '../../sdk/WERR_errors'
import { setResultBeef } from './resultBeef'
import { setExactActionSpend } from '../../utility/exactActionSpend'
import { setActionOutputAuthorizations } from '../../utility/actionOutputAuthorizations'

export interface CreateActionResultX extends CreateActionResult {
  txid?: TXIDHexString
  tx?: AtomicBEEF
  noSendChange?: OutpointString[]
  sendWithResults?: SendWithResult[]
  signableTransaction?: SignableTransaction
  notDelayedResults?: ReviewActionResult[]
}

export async function createAction(
  wallet: Wallet,
  auth: AuthId,
  vargs: ValidCreateActionArgs
): Promise<CreateActionResultX> {
  if (!wallet.telemetry.enabled) return await createActionCore(wallet, auth, vargs)
  return await wallet.telemetry.withSpan(
    'wallet.create_action',
    {
      component: 'wallet-toolbox',
      carrier: vargs,
      attributes: {
        'action.input_count': vargs.inputs.length,
        'action.output_count': vargs.outputs.length,
        'action.is_new_transaction': vargs.isNewTx,
        'action.is_sign_action': vargs.isSignAction
      }
    },
    span =>
      mapAwaitFromSync(
        () => createActionCore(wallet, auth, vargs, span),
        result => {
          span.end({
            attributes: {
              'action.has_transaction': result.tx != null,
              'action.has_signable_transaction': result.signableTransaction != null,
              'action.send_result_count': result.sendWithResults?.length ?? 0
            }
          })
          return result
        }
      )
  )
}

async function createActionCore(
  wallet: Wallet,
  auth: AuthId,
  vargs: ValidCreateActionArgs,
  parent?: TelemetrySpan
): Promise<CreateActionResultX> {
  const r: CreateActionResultX = {}
  const logger = vargs.logger

  let prior: PendingSignAction | undefined

  if (vargs.isNewTx || vargs.isTestWerrReviewActions) {
    prior = await createNewTx(wallet, vargs, parent)
    logger?.log('created new transaction')

    if (vargs.isSignAction) {
      const r = makeSignableTransactionResult(prior, wallet, vargs)
      logger?.log('created signable transaction result')
      return r
    }

    prior.tx = await traceActionStep(wallet, 'wallet.create_action.complete_signing', parent, () =>
      awaitFromSync(() => completeSignedTransaction(prior!, {}, wallet))
    )
    logger?.log('completed signed transaction')

    r.txid = prior.tx.id('hex')
    const beef = await traceActionStep(wallet, 'wallet.create_action.assemble_result_beef', parent, () => {
      const result = new Beef()
      if (prior!.dcr.inputBeef != null) {
        const inputBeef =
          prior!.dcr.inputBeef instanceof Uint8Array
            ? Beef.fromBinaryView(prior!.dcr.inputBeef)
            : Beef.fromBinaryStrict(prior!.dcr.inputBeef)
        result.mergeBeef(inputBeef)
      }
      result.mergeTransaction(prior!.tx)
      return result
    })
    logger?.log('merged beef')

    await traceActionStep(wallet, 'wallet.create_action.verify_unlock_scripts', parent, () =>
      awaitFromSync(() => verifyUnlockScripts(r.txid!, beef, wallet.scriptVerifier))
    )
    logger?.log('verified unlock scripts')

    r.noSendChange = prior.dcr.noSendChangeOutputVouts?.map(vout => `${r.txid}.${vout}`)
    beef.atomicTxid = r.txid
    setResultBeef(r, beef)
    if (!vargs.options.returnTXIDOnly) {
      r.tx = await traceActionStep(wallet, 'wallet.create_action.serialize_result_beef', parent, () =>
        serializeResultBeef(beef, r.txid!, vargs.options.knownTxids)
      )
    }
  }

  const { sendWithResults, notDelayedResults } = await traceActionStep(
    wallet,
    'wallet.create_action.process',
    parent,
    () => awaitFromSync(() => processAction(prior, wallet, auth, vargs))
  )
  logger?.log('processed transaction')

  r.sendWithResults = sendWithResults
  r.notDelayedResults = notDelayedResults

  return r
}

async function traceActionStep<T>(
  wallet: Wallet,
  name: string,
  parent: TelemetrySpan | undefined,
  callback: () => Promise<T> | T
): Promise<T> {
  if (parent == null) return await callback()
  return await wallet.telemetry.withSpan(
    name,
    {
      component: 'wallet-toolbox',
      parent: parent.context
    },
    callback
  )
}

async function createNewTx(
  wallet: Wallet,
  vargs: ValidCreateActionArgs,
  parent?: TelemetrySpan
): Promise<PendingSignAction> {
  const logger = vargs.logger
  const storageArgs = removeUnlockScripts(vargs)
  const dcr = await traceActionStep(
    wallet,
    'wallet.create_action.storage_plan',
    parent,
    async () => (await wallet.actionBatch.plan(storageArgs)) ?? (await wallet.storage.createAction(storageArgs))
  )

  const reference = dcr.reference

  const { tx, amount, pdi } = await traceActionStep(
    wallet,
    'wallet.create_action.build_signable_transaction',
    parent,
    () => buildSignableTransaction(dcr, vargs, wallet)
  )
  logger?.log('built signable transaction')

  const prior: PendingSignAction = { reference, dcr, args: vargs, amount, tx, pdi }

  return prior
}

/**
 * Serialize the result BEEF, re-applying `options.knownTxids` on the way out.
 *
 * THE INVARIANT THIS PROTECTS: a declared ancestor may be omitted, but it must never be carried
 * in full with its own ancestry missing. A recipient can skip an absent or txid-only ancestor and
 * restore it from its own records; it can verify one carried complete. It can do neither with a
 * transaction that is present, unproven, and whose input sources are gone -- that is neither
 * provable nor marked as omitted.
 *
 * That third shape is reachable because the result BEEF is rebuilt after storage has already
 * trimmed it: `result.mergeBeef(inputBeef)` then `result.mergeTransaction(prior.tx)`.
 * `Beef.mergeTransactionGraph` merges every node it walks as a FULL entry, so wherever an input's
 * `sourceTransaction` is populated, a trimmed ancestor is re-materialized whole -- and the walk
 * then stops, because that source transaction does not carry its own sources.
 *
 * `verifyReturnedTxidOnlyAtomicBEEF` does not catch it: it asserts that every txid-only entry WAS
 * declared, not that every declared entry IS omitted.
 *
 * Trimming a CLONE is deliberate. `Wallet.createAction` merges the result BEEF into the wallet's
 * own retained BEEF (`this.beef.mergeBeefFromParty(...)`), which must keep the full ancestry for
 * later actions. `Beef.clone` is shallow, but `makeTxidOnly` replaces the array slot rather than
 * mutating the shared `BeefTx`, so the original is unaffected.
 *
 * Parameters:
 *  - `beef`: assembled result BEEF; left untouched
 *  - `txid`: subject transaction, the atomic root
 *  - `knownTxids`: ancestors the recipient has said it already holds
 *
 * Returns: AtomicBEEF with each declared ancestor reduced to a txid-only entry.
 */
export function serializeResultBeef(beef: Beef, txid: TXIDHexString, knownTxids?: string[]): AtomicBEEF {
  const known = knownTxids ?? []
  if (known.length === 0) return beef.toBinaryAtomic(txid)

  const trimmed = beef.clone()
  trimmed.atomicTxid = beef.atomicTxid
  for (const knownTxid of known) {
    // Never the subject: it is the transaction the recipient is being asked to verify.
    if (knownTxid === txid) continue
    if (trimmed.findTxid(knownTxid) != null) trimmed.makeTxidOnly(knownTxid)
  }
  return trimmed.toBinaryAtomic(txid)
}

function makeSignableTransactionResult(
  prior: PendingSignAction,
  wallet: Wallet,
  args: ValidCreateActionArgs
): CreateActionResult {
  if (prior.dcr.inputBeef == null) throw new WERR_INTERNAL('prior.dcr.inputBeef must be valid')

  const txid = prior.tx.id('hex')
  // A wallet-funded deferred payment may need to fit a recipient's transport
  // before signing. Quote the same proof chain signAction already has in
  // storage. Keep the compact signing view for explicit inputs, batches and
  // callers that have declared their own ancestors.
  const quoteProofs =
    !args.isNoSend && !args.isSendWith && args.inputs.length === 0 && args.options.knownTxids.length === 0

  const r: CreateActionResult = {
    noSendChange: args.isNoSend ? prior.dcr.noSendChangeOutputVouts?.map(vout => `${txid}.${vout}`) : undefined,
    signableTransaction: {
      reference: prior.dcr.reference,
      tx: makeSignableTransactionBeef(prior.tx, quoteProofs ? prior.dcr.inputBeef : undefined)
    }
  }
  setExactActionSpend(r, prior.amount)
  // buildSignableTransaction has independently validated the requested outputs,
  // bounded commission and client-derived change. Carry that local decision to
  // completion without treating remotely serialized metadata as authority.
  setActionOutputAuthorizations(
    r,
    prior.dcr.outputs.slice(args.outputs.length).map(output => ({
      outputIndex: output.vout,
      lockingScript: prior.tx.outputs[output.vout].lockingScript.toHex(),
      satoshis: prior.tx.outputs[output.vout].satoshis!
    }))
  )

  wallet.pendingSignActions[r.signableTransaction!.reference] = prior

  return r
}

function makeSignableTransactionBeef(tx: Transaction, inputBeef?: number[] | Uint8Array): number[] {
  const beef = inputBeef == null ? new Beef() : Beef.fromBinaryStrict(inputBeef)
  for (const input of tx.inputs) {
    if (input.sourceTransaction == null) {
      throw new WERR_INTERNAL('Every signableTransaction input must have a sourceTransaction')
    }
    if (inputBeef == null || beef.findTxid(input.sourceTransaction.id('hex'))?.isTxidOnly !== false) {
      beef.mergeRawTx(input.sourceTransaction.toUint8Array())
    }
  }
  beef.mergeRawTx(tx.toUint8Array())
  // BRC-100 historically returns number[] here. Keep that observable shape;
  // Wallet Wire converts it to compact bytes only inside negotiated substrates.
  return beef.toBinaryAtomic(tx.id('hex'))
}

function removeUnlockScripts(args: ValidCreateActionArgs) {
  let storageArgs = args
  if (!storageArgs.inputs.every(i => i.unlockingScript === undefined)) {
    // Never send unlocking scripts to storage, all it needs is the script length.
    storageArgs = { ...args, inputs: [] }
    for (const i of args.inputs) {
      const di: ValidCreateActionInput = {
        ...i,
        // unlockingScript is a hex string; storage sizes and prices the input in bytes.
        unlockingScriptLength: i.unlockingScript !== undefined ? i.unlockingScript.length / 2 : i.unlockingScriptLength
      }
      delete di.unlockingScript
      storageArgs.inputs.push(di)
    }
  }
  return storageArgs
}

export async function processAction(
  prior: PendingSignAction | undefined,
  wallet: Wallet,
  auth: AuthId,
  vargs: ValidProcessActionArgs
): Promise<StorageProcessActionResults> {
  const batchResult = await wallet.actionBatch.process(prior, vargs)
  if (batchResult != null) return batchResult
  const args: StorageProcessActionArgs = {
    isNewTx: vargs.isNewTx,
    isSendWith: vargs.isSendWith,
    isNoSend: vargs.isNoSend,
    isDelayed: vargs.isDelayed,
    reference: prior != null ? prior.reference : undefined,
    txid: prior != null ? prior.tx.id('hex') : undefined,
    rawTx: prior != null ? prior.tx.toUint8Array() : undefined,
    sendWith: vargs.isSendWith ? vargs.options.sendWith : [],
    logger: vargs.logger
  }
  const r: StorageProcessActionResults = await wallet.storage.processAction(args)

  return r
}
