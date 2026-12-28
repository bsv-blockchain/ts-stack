import { awaitFromSync } from '../../utility/promiseFromSync'
import { WalletError } from '../../sdk/WalletError'
import type { StorageActiveWrite, StorageWriterAdmission } from '../StorageActiveWrite'
import { type ValidCreateActionArgs, validateSatoshis } from '@bsv/sdk/wallet/validationHelpers'
import { Beef, Script } from '@bsv/sdk'
import {
  AbortActionBatchResult,
  ActionBatchCommitAction,
  ActionBatchFundingOutput,
  ActionBatchManifest,
  BeginActionBatchArgs,
  BeginActionBatchResult,
  CommitActionBatchByDigestArgs,
  CommitActionBatchResult,
  ExtendActionBatchArgs,
  ExtendActionBatchResult,
  RenewActionBatchResult,
  ResumeActionBatchArgs,
  ResumeActionBatchResult,
  StorageCapabilities
} from '../../sdk/ActionBatch.interfaces'
import { AuthId, TrxToken } from '../../sdk/WalletStorage.interfaces'
import { ProvenTxReqStatus, TransactionStatus } from '../../sdk/types'
import {
  ActionBatchErrorState,
  WERR_ACTION_BATCH_STATE,
  WERR_INTERNAL,
  WERR_INVALID_OPERATION,
  WERR_INVALID_PARAMETER
} from '../../sdk/WERR_errors'
import { verifyId, verifyOne } from '../../utility/utilityHelpers'
import { verifyActionBatchManifestDigest } from '../../utility/actionBatchDigest'
import { supportedActionBatchPackEncodings } from '../../utility/actionBatchPack'
import { validateStorageFeeModel } from '../StorageProvider'
import type { StorageProvider } from '../StorageProvider'
import { EntityProvenTxReq } from '../schema/entities/EntityProvenTxReq'
import { TableActionBatch } from '../schema/tables/TableActionBatch'
import { TableCommission } from '../schema/tables/TableCommission'
import { TableOutput } from '../schema/tables/TableOutput'
import { TableOutputBasket } from '../schema/tables/TableOutputBasket'
import { TableOutputTag } from '../schema/tables/TableOutputTag'
import { TableTransaction } from '../schema/tables/TableTransaction'
import { TableTxLabel } from '../schema/tables/TableTxLabel'
import { isAutoSpendableChangeOutput } from './managedChange'
import { parseTxScriptOffsets } from '../../utility/parseTxScriptOffsets'
import { shareReqsWithWorld } from './processAction'
import type { GetReqsAndBeefResult } from './processAction'
import { classifyReqStatus } from '../storageProviderHelpers'
import { transactionSize } from './utils'
import { selectCanonicalChange } from './actionPlanning'
import {
  ACTION_BATCH_MAX_BLOB_BYTES,
  ACTION_BATCH_MAX_CONCURRENT_UPLOADS,
  ACTION_BATCH_MAX_INLINE_BYTES,
  ACTION_BATCH_MAX_PACK_BYTES,
  ACTION_BATCH_MAX_PACK_ITEMS,
  validateActionBatchInlinePayload,
  validateCompactManifest
} from './actionBatchBlobs'
import { validateManifestActions } from './actionBatchValidation'
import { restoreOutputScript } from './restoreOutputScript'
import type { ValidatedBatchAction } from './actionBatchValidation'

export const ACTION_BATCH_LEASE_MS = 15 * 60 * 1000
export const ACTION_BATCH_HARD_LIFETIME_MS = 60 * 60 * 1000
const INITIAL_RESERVATION_LIMIT = 8
const INITIAL_EXTRA_OUTPUTS = 3
export const ACTION_BATCH_MAX_RESERVATION_EXTENSION_OUTPUTS = 64
export const ACTION_BATCH_MAX_RESERVED_OUTPUTS = 256

function isValidOutpoint(outpoint: { txid: string; vout: number }): boolean {
  // Storage keys and canonical transaction IDs are lowercase. Rejecting an
  // alternate spelling here is preferable to validating it and then silently
  // missing the case-sensitive lookup below.
  return /^[0-9a-f]{64}$/.test(outpoint.txid) && Number.isSafeInteger(outpoint.vout) && outpoint.vout >= 0
}

export function getActionBatchCapabilities(
  maxReservedOutputs = ACTION_BATCH_MAX_RESERVED_OUTPUTS,
  supportsResume = false
): StorageCapabilities {
  return {
    actionBatch: {
      version: 1,
      maxInlineBytes: ACTION_BATCH_MAX_INLINE_BYTES,
      maxBlobBytes: ACTION_BATCH_MAX_BLOB_BYTES,
      maxConcurrentUploads: ACTION_BATCH_MAX_CONCURRENT_UPLOADS,
      leaseMs: ACTION_BATCH_LEASE_MS,
      hardLifetimeMs: ACTION_BATCH_HARD_LIFETIME_MS,
      resume: supportsResume ? true : undefined,
      maxReservedOutputs,
      compactBegin: true,
      manifestVersion: 2,
      commitByDigest: true,
      packedUploads: {
        version: 1,
        maxPackBytes: ACTION_BATCH_MAX_PACK_BYTES,
        maxItems: ACTION_BATCH_MAX_PACK_ITEMS,
        encodings: supportedActionBatchPackEncodings(),
        // Require a prepared manifest to authorize every persisted digest.
        // Clients still support eager uploads for providers that can enforce
        // an equivalent bounded authorization policy.
        eager: false
      }
    }
  }
}

function activeExpiry(batch: TableActionBatch, now = new Date()): boolean {
  return (
    (batch.status !== 'active' && batch.status !== 'prepared') ||
    batch.expiresAt.getTime() <= now.getTime() ||
    batch.hardExpiresAt.getTime() <= now.getTime()
  )
}

function actionBatchErrorState(
  batch: TableActionBatch | undefined,
  now = new Date()
): ActionBatchErrorState | undefined {
  if (batch == null) return 'missing'
  if (batch.hardExpiresAt.getTime() <= now.getTime()) return 'hard-expired'
  if (batch.status === 'aborted') return 'aborted'
  if (batch.status === 'committed') return 'committed'
  if (batch.status === 'expired' || batch.expiresAt.getTime() <= now.getTime()) return 'expired'
  if (batch.status !== 'active' && batch.status !== 'prepared') return 'inactive'
  return undefined
}

function canExpire(batch: TableActionBatch, now = new Date()): boolean {
  return (
    (batch.status === 'active' || batch.status === 'prepared') &&
    (batch.expiresAt.getTime() <= now.getTime() || batch.hardExpiresAt.getTime() <= now.getTime())
  )
}

async function releaseBatchState(
  storage: StorageProvider,
  batch: TableActionBatch,
  status: 'aborted' | 'committed' | 'expired',
  trx?: TrxToken
): Promise<void> {
  await storage.deleteActionBatchOutputReservations(batch.actionBatchId, trx)
  await storage.deleteActionBatchBlobRecords(batch.actionBatchId, trx)
  await storage.updateActionBatch(
    batch.actionBatchId,
    {
      status,
      manifest: undefined,
      uploadDigests: undefined
    },
    trx
  )
}

export async function cleanupExpiredActionBatches(
  storage: StorageProvider,
  admission?: StorageWriterAdmission
): Promise<number> {
  const now = new Date()
  const expired =
    typeof storage.expiredActionBatchCandidates === 'function'
      ? storage.expiredActionBatchCandidates(now)
      : (async function* () {
          yield* await storage.findExpiredActionBatches(now)
        })()
  const fenced =
    typeof storage.supportsPrimaryWriteFences === 'function' && (await storage.supportsPrimaryWriteFences())
  let released = 0
  for await (const batch of expired) {
    try {
      let write: StorageActiveWrite | undefined
      if (fenced) {
        // Each batch is an independent SQL-only step. Its capture precedes
        // writer admission; no wallet payload or external observation survives.
        const user = verifyOne(await storage.findUsers({ partial: { userId: batch.userId } }))
        write = await storage.activeWriteTransaction(user)
      }
      const release = async (trx: TrxToken): Promise<boolean> => {
        const current = await storage.findActionBatchForUpdate(batch.userId, batch.batchId, trx, true)
        if (current == null || !canExpire(current, now)) return false
        await releaseBatchState(storage, current, 'expired', trx)
        return true
      }
      // Report only committed releases. A profile retirement cannot free its
      // reservations, blobs or manifest through a service-wide cleanup pass.
      const commit = () =>
        awaitFromSync(() => (write == null ? storage.transaction(release) : write.transaction(release)))
      if (await (admission != null && write?.prepareOutsideManager === true ? admission(commit) : commit())) released++
    } catch (error) {
      if (WalletError.fromUnknown(error).code !== 'WERR_NOT_ACTIVE') throw error
    }
  }
  return released
}

function sourceOutputFromBeef(
  beef: Beef,
  outpoint: { txid: string; vout: number }
): { satoshis: number; lockingScript: Script } | undefined {
  const tx = beef.findTxid(outpoint.txid)?.tx
  const output = tx?.outputs[outpoint.vout]
  if (output == null) return undefined
  return {
    satoshis: validateSatoshis(output.satoshis, 'source output satoshis'),
    lockingScript: output.lockingScript
  }
}

async function resolveExplicitOutputs(
  storage: StorageProvider,
  userId: number,
  args: ValidCreateActionArgs,
  allowDeferredProofs: boolean
): Promise<{ outputs: TableOutput[]; inputSatoshis: number }> {
  const byOutpoint = await storage.findOutputsByOutpoints(
    userId,
    args.inputs.map(input => input.outpoint)
  )
  const beef = args.inputBEEF == null ? new Beef() : Beef.fromBinaryStrict(args.inputBEEF)
  const outputs: TableOutput[] = []
  let inputSatoshis = 0
  for (const input of args.inputs) {
    const output = byOutpoint[`${input.outpoint.txid}.${input.outpoint.vout}`]
    if (output != null) {
      await storage.validateOutputScript(output)
      outputs.push(output)
      inputSatoshis += output.satoshis
      continue
    }
    const source = sourceOutputFromBeef(beef, input.outpoint)
    if (source == null) {
      if (allowDeferredProofs) continue
      throw new WERR_INVALID_PARAMETER('inputBEEF', `proof data for ${input.outpoint.txid}.${input.outpoint.vout}`)
    }
    inputSatoshis += source.satoshis
  }
  return { outputs, inputSatoshis }
}

async function resolveNoSendChangeOutputs(
  storage: StorageProvider,
  userId: number,
  args: ValidCreateActionArgs
): Promise<{ outputs: TableOutput[]; inputSatoshis: number }> {
  const outpoints = args.options.noSendChange
  const byOutpoint = await storage.findOutputsByOutpoints(userId, outpoints)
  const outputs: TableOutput[] = []
  let inputSatoshis = 0
  for (const outpoint of outpoints) {
    const key = `${outpoint.txid}.${outpoint.vout}`
    const output = byOutpoint[key]
    if (output == null || !output.spendable || output.spentBy != null || !isAutoSpendableChangeOutput(output)) {
      throw new WERR_INVALID_PARAMETER('noSendChange', `spendable wallet-managed output ${key}`)
    }
    await storage.validateOutputScript(output)
    outputs.push(output)
    inputSatoshis += output.satoshis
  }
  return { outputs, inputSatoshis }
}

function estimateFirstActionTarget(
  storage: StorageProvider,
  args: ValidCreateActionArgs,
  inputSatoshis: number,
  outputScriptLengths?: number[]
): number {
  const outputSatoshis = args.outputs.reduce((sum, output) => sum + output.satoshis, 0) + storage.commissionSatoshis
  const inputLengths = args.inputs.map(input => input.unlockingScriptLength)
  const outputLengths = outputScriptLengths ?? args.outputs.map(output => output.lockingScript.length / 2)
  if (storage.commissionSatoshis > 0) outputLengths.push(25)
  outputLengths.push(25)
  const fee = validateStorageFeeModel(storage.feeModel).value ?? 0
  const minFee = Math.ceil((transactionSize([...inputLengths, 107], outputLengths) * fee) / 1000)
  return Math.max(1, outputSatoshis + minFee - inputSatoshis)
}

type ReservationCandidate = TableOutput & { transactionStatus: TransactionStatus }

function selectReservationChange<T extends ReservationCandidate>(
  candidates: T[],
  targetSatoshis: number
): T | undefined {
  for (const status of ['completed', 'unproven', 'sending'] as const) {
    const selected = selectCanonicalChange(
      candidates.filter(candidate => candidate.transactionStatus === status),
      targetSatoshis
    )
    if (selected != null) return selected
  }
  return undefined
}

function chooseReservationPool<T extends ReservationCandidate>(
  candidates: T[],
  targetSatoshis: number,
  limit: number,
  extras: number,
  fillLimit: boolean,
  planningCosts: {
    firstChangeCost: number
    marginalInputFee: number
  }
): T[] {
  const remaining = candidates.filter(output => output.satoshis > planningCosts.marginalInputFee)
  const chosen: T[] = []
  // A reservation is useful to generateChangeSdk only after it also covers
  // the marginal funding-input fee and leaves an economically viable first
  // change output. Without this buffer, a tiny target repeatedly selects dust
  // that satisfies the nominal deficit but can never close the real plan.
  let deficit = targetSatoshis + planningCosts.firstChangeCost
  while (deficit > 0 && chosen.length < limit) {
    const output = selectReservationChange(remaining, deficit + planningCosts.marginalInputFee)
    if (output == null) break
    chosen.push(output)
    remaining.splice(remaining.indexOf(output), 1)
    deficit -= output.satoshis - planningCosts.marginalInputFee
  }
  const desiredCount = fillLimit ? limit : Math.min(limit, chosen.length + extras)
  while (remaining.length > 0 && chosen.length < desiredCount) {
    const output = selectReservationChange(remaining, targetSatoshis)
    if (output == null) break
    chosen.push(output)
    remaining.splice(remaining.indexOf(output), 1)
  }
  return chosen
}

function reservationOutput(candidate: ReservationCandidate): TableOutput {
  const { transactionStatus: _transactionStatus, ...output } = candidate
  return output
}

function reservationPlanningCosts(
  storage: StorageProvider,
  _basket: TableOutputBasket
): { firstChangeCost: number; marginalInputFee: number } {
  const satsPerKb = validateStorageFeeModel(storage.feeModel).value ?? 0
  const minimumSpendSize = transactionSize([107], [25])
  const minimumSpendFee = Math.ceil((minimumSpendSize * satsPerKb) / 1000)
  const dustFloor = Math.max(1, minimumSpendFee * 2)
  const marginalInputSize = transactionSize([107], []) - transactionSize([], [])
  const marginalOutputSize = transactionSize([], [25]) - transactionSize([], [])
  // Reserving inputs is compulsory-funding work, not pool shaping. Requiring
  // the preferred liquidity value here could consume reservation capacity or
  // reject a batch solely to manufacture optional change.
  const desiredFirstChange = dustFloor
  return {
    firstChangeCost: desiredFirstChange + Math.ceil((marginalOutputSize * satsPerKb) / 1000),
    marginalInputFee: Math.ceil((marginalInputSize * satsPerKb) / 1000)
  }
}

async function reserveOutputs(
  storage: StorageProvider,
  batch: TableActionBatch,
  outputs: TableOutput[],
  trx?: TrxToken
): Promise<void> {
  const now = new Date()
  const unique = [...new Map(outputs.map(output => [output.outputId, output])).values()]
  const reserve = async (transaction: TrxToken): Promise<void> => {
    const outpoints = unique.map(output => {
      if (output.txid == null) throw new WERR_INVALID_OPERATION('action batch output is missing its txid')
      return { txid: output.txid, vout: output.vout }
    })
    const current = await storage.findOutputsByOutpointsForUpdate(batch.userId, outpoints, transaction)
    for (const output of unique) {
      const stored = output.txid == null ? undefined : current[`${output.txid}.${output.vout}`]
      if (stored == null || !stored.spendable || stored.spentBy != null) {
        throw new WERR_INVALID_OPERATION('one or more action batch outputs are no longer spendable')
      }
    }
    const conflicts = await storage.findReservedActionBatchOutputIds(
      unique.map(output => output.outputId),
      transaction
    )
    if (conflicts.length > 0)
      throw new WERR_INVALID_OPERATION('one or more action batch outputs were concurrently reserved')
    await storage.reserveActionBatchOutputs(
      unique.map(output => ({
        actionBatchId: batch.actionBatchId,
        outputId: output.outputId,
        created_at: now,
        updated_at: now
      })),
      transaction
    )
  }
  if (trx != null) await reserve(trx)
  else await storage.transaction(reserve)
}

async function makeFundingResult(
  storage: StorageProvider,
  args: ValidCreateActionArgs,
  outputs: TableOutput[]
): Promise<{ outputs: ActionBatchFundingOutput[]; beef?: Uint8Array }> {
  const beef = new Beef()
  const result: ActionBatchFundingOutput[] = []
  for (const output of outputs) {
    // Funding candidates come from a `noScript` scan. Restore each before
    // copying it, without bursting a remote or single-connection store.
    await restoreOutputScript(storage, output)
    const copy: ActionBatchFundingOutput = { ...output }
    if (args.isSignAction && args.includeAllSourceTransactions) {
      copy.sourceTransaction = await storage.getRawTxOfKnownValidTransaction(output.txid)
    }
    if (output.txid != null && beef.findTxid(output.txid) == null) {
      beef.mergeBeef(
        await storage.getBeefForTransaction(output.txid, {
          knownTxids: args.options.knownTxids,
          ignoreServices: true
        })
      )
    }
    result.push(copy)
  }
  return { outputs: result, beef: beef.toUint8Array() }
}

function newBatch(userId: number, batchId: string): TableActionBatch {
  const now = new Date()
  return {
    actionBatchId: 0,
    userId,
    batchId,
    status: 'active',
    expiresAt: new Date(now.getTime() + ACTION_BATCH_LEASE_MS),
    hardExpiresAt: new Date(now.getTime() + ACTION_BATCH_HARD_LIFETIME_MS),
    created_at: now,
    updated_at: now
  }
}

function refuseBatchExplicitInputs(storage: StorageProvider, inputCount: number): void {
  // The host hook runs inside legacy createAction only after BEEF verification.
  // Accepting the same inputs here would skip that hook. Callers fall back.
  // Joined actions declare BEEF-only inputs on extend so this refusal still
  // runs when the client can resolve those inputs without asking storage.
  if (storage.validateResolvedActionInput != null && inputCount > 0) {
    throw new WERR_INVALID_PARAMETER('resolvedInputHook', 'accepted by legacy createAction after BEEF verification')
  }
}

export async function beginActionBatch(
  storage: StorageProvider,
  auth: AuthId,
  args: BeginActionBatchArgs
): Promise<BeginActionBatchResult> {
  refuseBatchExplicitInputs(storage, args.firstAction.inputs.length)
  const write = await storage.activeWriteTransaction(auth)
  const userId = verifyId(auth.userId)
  if (
    typeof storage.requiresActionBatchReservationCleanup !== 'function' ||
    storage.requiresActionBatchReservationCleanup()
  )
    await cleanupExpiredActionBatches(storage)
  if ((await storage.findActionBatch(userId, args.batchId)) != null) {
    throw new WERR_INVALID_PARAMETER('batchId', 'unique')
  }
  const outputScriptLengths = args.firstActionOutputScriptLengths
  if (
    outputScriptLengths != null &&
    (outputScriptLengths.length !== args.firstAction.outputs.length ||
      outputScriptLengths.some(length => !Number.isSafeInteger(length) || length < 0) ||
      args.firstAction.outputs.some(
        (output, index) =>
          output.lockingScript.length > 0 && output.lockingScript.length / 2 !== outputScriptLengths[index]
      ))
  ) {
    throw new WERR_INVALID_PARAMETER(
      'firstActionOutputScriptLengths',
      'valid byte lengths aligned with firstAction outputs'
    )
  }
  const changeBasket = verifyOne(await storage.findOutputBaskets({ partial: { userId, name: 'default' } }))
  const explicit = await resolveExplicitOutputs(storage, userId, args.firstAction, outputScriptLengths != null)
  const noSendChange = await resolveNoSendChangeOutputs(storage, userId, args.firstAction)
  const fixedOutputIds = new Set([...explicit.outputs, ...noSendChange.outputs].map(output => output.outputId))
  const availableOutputs = (
    await storage.findAvailableManagedChangeInputs(userId, changeBasket.basketId, false)
  ).filter(output => !fixedOutputIds.has(output.outputId))
  const availableStatuses = await storage.findTransactionStatusesByIds(
    userId,
    availableOutputs.map(output => output.transactionId)
  )
  const available: ReservationCandidate[] = availableOutputs.map(output => ({
    ...output,
    // An orphaned/missing status is never promoted ahead of known settled
    // ancestry. Retain it only in the final last-resort reservation tier.
    transactionStatus: availableStatuses.get(output.transactionId) ?? 'sending'
  }))
  const target = estimateFirstActionTarget(
    storage,
    args.firstAction,
    explicit.inputSatoshis + noSendChange.inputSatoshis,
    outputScriptLengths
  )
  const fixedOutputs = [
    ...new Map([...explicit.outputs, ...noSendChange.outputs].map(output => [output.outputId, output])).values()
  ]
  const maxReservedOutputs = storage.actionBatchMaxReservedOutputs
  if (maxReservedOutputs >= 0 && fixedOutputs.length > maxReservedOutputs) {
    throw new WERR_INVALID_PARAMETER('firstAction', `no more than ${maxReservedOutputs} persisted inputs`)
  }
  const initialCapacity =
    maxReservedOutputs < 0 ? INITIAL_RESERVATION_LIMIT : Math.min(INITIAL_RESERVATION_LIMIT, maxReservedOutputs)
  const requiredCapacity = Math.max(0, initialCapacity - fixedOutputs.length)
  const funding = chooseReservationPool(
    available,
    target,
    requiredCapacity,
    INITIAL_EXTRA_OUTPUTS,
    false,
    reservationPlanningCosts(storage, changeBasket)
  )
  const fundingOutputs = funding.map(reservationOutput)
  const batch = newBatch(userId, args.batchId)
  await write.transaction(async trx => {
    await storage.insertActionBatch(batch, trx)
    await reserveOutputs(storage, batch, [...fixedOutputs, ...fundingOutputs], trx)
  })
  let fundingResult: Awaited<ReturnType<typeof makeFundingResult>>
  try {
    fundingResult = await makeFundingResult(storage, args.firstAction, [...fundingOutputs, ...fixedOutputs])
  } catch (error) {
    await write.transaction(trx => awaitFromSync(() => releaseBatchState(storage, batch, 'aborted', trx)))
    throw error
  }
  const explicitIds = new Set(fixedOutputs.map(output => output.outputId))
  return {
    batchId: batch.batchId,
    expiresAt: batch.expiresAt.toISOString(),
    hardExpiresAt: batch.hardExpiresAt.toISOString(),
    changeBasket,
    feeModel: validateStorageFeeModel(storage.feeModel),
    commissionSatoshis: storage.commissionSatoshis,
    commissionPubKeyHex: storage.commissionPubKeyHex,
    availableChangeCount: available.filter(
      output => output.satoshis >= Math.max(1, changeBasket.minimumDesiredUTXOValue)
    ).length,
    managedChangePolicy: {
      maxOutputsPerAction: storage.managedChangePolicy.maxOutputsPerAction,
      migrationInputsPerAction: storage.managedChangePolicy.migrationInputsPerAction
    },
    reservedOutputs: fundingResult.outputs.filter(output =>
      fundingOutputs.some(candidate => candidate.outputId === output.outputId)
    ),
    explicitOutputs: fundingResult.outputs.filter(output => explicitIds.has(output.outputId)),
    inputBeef: fundingResult.beef
  }
}

function requireLiveBatch(batch: TableActionBatch | undefined, batchId?: string): TableActionBatch {
  const state = actionBatchErrorState(batch)
  if (state != null) throw new WERR_ACTION_BATCH_STATE(state, batchId ?? batch?.batchId)
  if (batch == null) throw new WERR_ACTION_BATCH_STATE('missing', batchId)
  return batch
}

export async function extendActionBatch(
  storage: StorageProvider,
  auth: AuthId,
  args: ExtendActionBatchArgs
): Promise<ExtendActionBatchResult> {
  refuseBatchExplicitInputs(storage, args.explicitOutpoints.length)
  const write = await storage.activeWriteTransaction(auth)
  const userId = verifyId(auth.userId)
  if (
    typeof storage.requiresActionBatchReservationCleanup !== 'function' ||
    storage.requiresActionBatchReservationCleanup()
  )
    await cleanupExpiredActionBatches(storage)
  const batch = requireLiveBatch(await storage.findActionBatch(userId, args.batchId), args.batchId)
  const basket = verifyOne(await storage.findOutputBaskets({ partial: { userId, name: 'default' } }))
  const alreadyReserved = await storage.findActionBatchOutputIds(batch.actionBatchId)
  if (!Number.isSafeInteger(args.requestedOutputs) || args.requestedOutputs < 0) {
    throw new WERR_INVALID_PARAMETER('requestedOutputs', 'non-negative safe integer')
  }
  if (!Number.isSafeInteger(args.targetSatoshis) || args.targetSatoshis < 0) {
    throw new WERR_INVALID_PARAMETER('targetSatoshis', 'non-negative safe integer')
  }
  const maxReservedOutputs = storage.actionBatchMaxReservedOutputs
  if (
    (maxReservedOutputs >= 0 && args.explicitOutpoints.length > maxReservedOutputs) ||
    new Set(args.explicitOutpoints.map(outpoint => `${outpoint.txid}.${outpoint.vout}`)).size !==
      args.explicitOutpoints.length ||
    args.explicitOutpoints.some(outpoint => !isValidOutpoint(outpoint))
  ) {
    throw new WERR_INVALID_PARAMETER(
      'explicitOutpoints',
      `at most ${maxReservedOutputs < 0 ? 'the configured request capacity' : maxReservedOutputs} valid outpoints`
    )
  }
  const remainingCapacity =
    maxReservedOutputs < 0 ? Number.MAX_SAFE_INTEGER : maxReservedOutputs - alreadyReserved.length
  // A resolved external input still needs the provider's explicit-input check.
  // Only local outputs count towards reservation capacity (checked below).
  if (remainingCapacity <= 0 && args.requestedOutputs > 0) {
    throw new WERR_INVALID_OPERATION(`action batch already holds the maximum of ${maxReservedOutputs} outputs`)
  }
  const explicitByOutpoint = await storage.findOutputsByOutpoints(userId, args.explicitOutpoints)
  const explicit = [
    ...new Map(
      Object.values(explicitByOutpoint)
        .filter(output => !alreadyReserved.includes(output.outputId))
        .map(output => [output.outputId, output])
    ).values()
  ]
  if (explicit.length > remainingCapacity) {
    throw new WERR_INVALID_PARAMETER(
      'explicitOutpoints',
      `no more than ${remainingCapacity} additional reserved outputs`
    )
  }
  const explicitIds = new Set(explicit.map(output => output.outputId))
  const availableOutputs = (await storage.findAvailableManagedChangeInputs(userId, basket.basketId, false)).filter(
    output => !explicitIds.has(output.outputId)
  )
  const availableStatuses = await storage.findTransactionStatusesByIds(
    userId,
    availableOutputs.map(output => output.transactionId)
  )
  const available: ReservationCandidate[] = availableOutputs.map(output => ({
    ...output,
    transactionStatus: availableStatuses.get(output.transactionId) ?? 'sending'
  }))
  const requestedCount = Math.min(
    args.requestedOutputs,
    ACTION_BATCH_MAX_RESERVATION_EXTENSION_OUTPUTS,
    remainingCapacity - explicit.length
  )
  const funding = chooseReservationPool(
    available,
    Math.max(1, args.targetSatoshis),
    requestedCount,
    0,
    true,
    reservationPlanningCosts(storage, basket)
  )
  const fundingOutputs = funding.map(reservationOutput)
  const fundingShape = argsToFundingShape(args.includeSourceTransactions)
  const fundingResult = await makeFundingResult(storage, fundingShape, [...fundingOutputs, ...explicit])
  const expiresAt = new Date(Math.min(batch.hardExpiresAt.getTime(), Date.now() + ACTION_BATCH_LEASE_MS))
  await write.transaction(async trx => {
    const current = requireLiveBatch(await storage.findActionBatchForUpdate(userId, args.batchId, trx), args.batchId)
    const additions = [...new Map([...fundingOutputs, ...explicit].map(output => [output.outputId, output])).values()]
    const currentReserved = new Set(await storage.findActionBatchOutputIds(current.actionBatchId, trx))
    const newAdditions = additions.filter(output => !currentReserved.has(output.outputId))
    if (maxReservedOutputs >= 0 && currentReserved.size + newAdditions.length > maxReservedOutputs) {
      throw new WERR_INVALID_OPERATION(`action batch cannot reserve more than ${maxReservedOutputs} outputs`)
    }
    await reserveOutputs(storage, current, newAdditions, trx)
    await storage.updateActionBatch(current.actionBatchId, { expiresAt }, trx)
  })
  return {
    expiresAt: expiresAt.toISOString(),
    reservedOutputs: fundingResult.outputs.filter(output =>
      fundingOutputs.some(candidate => candidate.outputId === output.outputId)
    ),
    explicitOutputs: fundingResult.outputs.filter(output =>
      explicit.some(candidate => candidate.outputId === output.outputId)
    ),
    inputBeef: fundingResult.beef
  }
}

function argsToFundingShape(includeSourceTransactions: boolean): ValidCreateActionArgs {
  return {
    inputs: [],
    outputs: [],
    labels: [],
    description: 'action batch extension',
    version: 1,
    lockTime: 0,
    options: {
      acceptDelayedBroadcast: true,
      returnTXIDOnly: false,
      noSend: true,
      sendWith: [],
      signAndProcess: true,
      knownTxids: [],
      noSendChange: [],
      randomizeOutputs: true
    },
    isSendWith: false,
    isNewTx: true,
    isRemixChange: false,
    isNoSend: true,
    isDelayed: true,
    isTestWerrReviewActions: false,
    isSignAction: includeSourceTransactions,
    includeAllSourceTransactions: includeSourceTransactions
  }
}

export async function renewActionBatch(
  storage: StorageProvider,
  auth: AuthId,
  batchId: string
): Promise<RenewActionBatchResult> {
  const write = await storage.activeWriteTransaction(auth)
  const userId = verifyId(auth.userId)
  return await write.transaction(async trx => {
    const batch = requireLiveBatch(await storage.findActionBatchForUpdate(userId, batchId, trx), batchId)
    const expiresAt = new Date(Math.min(batch.hardExpiresAt.getTime(), Date.now() + ACTION_BATCH_LEASE_MS))
    await storage.updateActionBatch(batch.actionBatchId, { expiresAt }, trx)
    return { expiresAt: expiresAt.toISOString() }
  })
}

function validateResumeOutpoints(storage: StorageProvider, args: ResumeActionBatchArgs): void {
  const unique = new Set(args.outpoints.map(outpoint => `${outpoint.txid}.${outpoint.vout}`))
  const maxReservedOutputs = storage.actionBatchMaxReservedOutputs
  if (
    (maxReservedOutputs >= 0 && args.outpoints.length > maxReservedOutputs) ||
    unique.size !== args.outpoints.length ||
    args.outpoints.some(outpoint => !isValidOutpoint(outpoint))
  ) {
    throw new WERR_INVALID_PARAMETER(
      'outpoints',
      `at most ${maxReservedOutputs < 0 ? 'the configured request capacity' : maxReservedOutputs} unique valid outpoints`
    )
  }
}

/**
 * Reacquire exactly the persisted inputs owned by one expired client
 * workspace. This is deliberately explicit: another action may not become a
 * member merely because it happens to use the same Wallet instance.
 */
export async function resumeActionBatch(
  storage: StorageProvider,
  auth: AuthId,
  args: ResumeActionBatchArgs
): Promise<ResumeActionBatchResult> {
  const write = await storage.activeWriteTransaction(auth)
  const userId = verifyId(auth.userId)
  validateResumeOutpoints(storage, args)
  if (
    typeof storage.requiresActionBatchReservationCleanup !== 'function' ||
    storage.requiresActionBatchReservationCleanup()
  )
    await cleanupExpiredActionBatches(storage)
  return await write.transaction(async trx => {
    const batch = await storage.findActionBatchForUpdate(userId, args.batchId, trx)
    const state = actionBatchErrorState(batch)
    if (state != null && state !== 'expired') {
      throw new WERR_ACTION_BATCH_STATE(state, args.batchId)
    }
    if (batch == null) throw new WERR_ACTION_BATCH_STATE('missing', args.batchId)

    const expiresAt = new Date(Math.min(batch.hardExpiresAt.getTime(), Date.now() + ACTION_BATCH_LEASE_MS))
    if (state == null) {
      const reserved = new Set(await storage.findActionBatchOutputIds(batch.actionBatchId, trx))
      const current = await storage.findOutputsByOutpointsForUpdate(userId, args.outpoints, trx)
      if (
        Object.values(current).some(output => !reserved.has(output.outputId)) ||
        Object.keys(current).length !== args.outpoints.length ||
        reserved.size !== args.outpoints.length
      ) {
        throw new WERR_ACTION_BATCH_STATE('conflicted', args.batchId)
      }
      await storage.updateActionBatch(batch.actionBatchId, { expiresAt }, trx)
      return { expiresAt: expiresAt.toISOString() }
    }

    const stored = await storage.findOutputsByOutpointsForUpdate(userId, args.outpoints, trx)
    const outputs = args.outpoints.map(outpoint => stored[`${outpoint.txid}.${outpoint.vout}`])
    if (outputs.some(output => output == null || !output.spendable || output.spentBy != null)) {
      throw new WERR_ACTION_BATCH_STATE('conflicted', args.batchId)
    }
    await storage.deleteActionBatchOutputReservations(batch.actionBatchId, trx)
    const exactOutputs = outputs as TableOutput[]
    const conflicts = await storage.findReservedActionBatchOutputIds(
      exactOutputs.map(output => output.outputId),
      trx
    )
    if (conflicts.length > 0) throw new WERR_ACTION_BATCH_STATE('conflicted', args.batchId)
    const now = new Date()
    await storage.reserveActionBatchOutputs(
      exactOutputs.map(output => ({
        actionBatchId: batch.actionBatchId,
        outputId: output.outputId,
        created_at: now,
        updated_at: now
      })),
      trx
    )
    await storage.updateActionBatch(
      batch.actionBatchId,
      {
        status: 'active',
        expiresAt,
        manifest: undefined,
        manifestDigest: undefined,
        uploadDigests: undefined
      },
      trx
    )
    return { expiresAt: expiresAt.toISOString() }
  })
}

async function reacquireManifestInputs(
  storage: StorageProvider,
  userId: number,
  batch: TableActionBatch,
  validated: { actions: ValidatedBatchAction[] },
  trx: TrxToken
): Promise<void> {
  if (batch.hardExpiresAt.getTime() <= Date.now()) {
    throw new WERR_ACTION_BATCH_STATE('hard-expired', batch.batchId)
  }
  const stagedTxids = new Set(validated.actions.map(({ action }) => action.txid))
  const outpoints = [
    ...new Map(
      validated.actions
        .flatMap(({ action }) => action.plan.inputs)
        .filter(input => !stagedTxids.has(input.sourceTxid))
        .map(input => [
          `${input.sourceTxid}.${input.sourceVout}`,
          {
            txid: input.sourceTxid,
            vout: input.sourceVout,
            providedBy: input.providedBy
          }
        ])
    ).values()
  ]

  const stored = await storage.findOutputsByOutpointsForUpdate(userId, outpoints, trx)
  await storage.deleteActionBatchOutputReservations(batch.actionBatchId, trx)
  const outputs: TableOutput[] = []
  for (const outpoint of outpoints) {
    const key = `${outpoint.txid}.${outpoint.vout}`
    const output = stored[key]
    if (output == null) {
      if (outpoint.providedBy === 'storage' || outpoint.providedBy === 'you-and-storage') {
        throw new WERR_INVALID_OPERATION(`reserved input ${key} is no longer available`)
      }
      continue
    }
    if (!output.spendable || output.spentBy != null) {
      throw new WERR_INVALID_OPERATION(`input ${key} is no longer spendable`)
    }
    outputs.push(output)
  }
  const conflicts = await storage.findReservedActionBatchOutputIds(
    outputs.map(output => output.outputId),
    trx
  )
  if (conflicts.length > 0) {
    throw new WERR_INVALID_OPERATION('one or more expired action batch inputs were reserved elsewhere')
  }
  const now = new Date()
  await storage.reserveActionBatchOutputs(
    outputs.map(output => ({
      actionBatchId: batch.actionBatchId,
      outputId: output.outputId,
      created_at: now,
      updated_at: now
    })),
    trx
  )
  await storage.updateActionBatch(
    batch.actionBatchId,
    {
      status: 'active',
      expiresAt: new Date(Math.min(batch.hardExpiresAt.getTime(), now.getTime() + ACTION_BATCH_LEASE_MS))
    },
    trx
  )
}

function transactionStatuses(
  action: ActionBatchCommitAction,
  holdForGroup: boolean
): { tx: TransactionStatus; req: ProvenTxReqStatus } {
  if (action.metadata.isNoSend || holdForGroup) return { tx: 'nosend', req: 'nosend' }
  if (action.metadata.isDelayed) return { tx: 'unprocessed', req: 'unsent' }
  return { tx: 'unprocessed', req: 'unprocessed' }
}

async function persistLabels(
  storage: StorageProvider,
  transactionId: number,
  labels: string[],
  labelsByName: ReadonlyMap<string, TableTxLabel>,
  trx: TrxToken
): Promise<void> {
  for (const label of new Set(labels)) {
    const row = labelsByName.get(label)
    if (row == null) throw new WERR_INTERNAL(`missing preloaded transaction label ${label}`)
    await storage.findOrInsertTxLabelMap(transactionId, verifyId(row.txLabelId), trx)
  }
}

function outputBasketId(
  isChange: boolean,
  basket: string | undefined,
  baskets: Record<string, TableOutputBasket>
): number | undefined {
  if (isChange) return baskets.default?.basketId
  return basket == null ? undefined : baskets[basket].basketId
}

async function persistOutputTags(
  storage: StorageProvider,
  outputId: number,
  tagNames: string[],
  tags: Record<string, TableOutputTag>,
  trx: TrxToken
): Promise<void> {
  for (const tagName of new Set(tagNames)) {
    const tag = tags[tagName]
    await storage.findOrInsertOutputTagMap(outputId, verifyId(tag.outputTagId), trx)
  }
}

async function persistOutputCommission(
  storage: StorageProvider,
  row: TableOutput,
  action: ActionBatchCommitAction,
  transactionId: number,
  trx: TrxToken
): Promise<void> {
  if (row.lockingScript == null) {
    throw new WERR_INTERNAL('commission locking script must be retained')
  }
  const commission: TableCommission = {
    commissionId: 0,
    userId: row.userId,
    transactionId,
    satoshis: row.satoshis,
    keyOffset: action.commissionKeyOffset ?? '',
    isRedeemed: false,
    lockingScript: row.lockingScript,
    created_at: row.created_at,
    updated_at: row.updated_at
  }
  await storage.insertCommission(commission, trx)
}

async function persistOutputs(
  storage: StorageProvider,
  userId: number,
  transactionId: number,
  validated: ValidatedBatchAction,
  baskets: Record<string, TableOutputBasket>,
  tags: Record<string, TableOutputTag>,
  trx: TrxToken
): Promise<TableOutput[]> {
  const { action, tx, rawTx } = validated
  const offsets = parseTxScriptOffsets(rawTx)
  const rows: TableOutput[] = []
  for (const planned of action.plan.outputs) {
    const output = tx.outputs[planned.vout]
    const isChange = planned.providedBy === 'storage' && planned.purpose === 'change'
    const isCommission =
      planned.providedBy === 'storage' &&
      (planned.purpose === 'storage-commission' || planned.purpose === 'service-charge')
    const offset = offsets.outputs[planned.vout]
    const lockingScript =
      offset.length <= storage.getSettings().maxOutputScript || isCommission
        ? output.lockingScript.toBinary()
        : undefined
    const now = new Date()
    const row: TableOutput = {
      outputId: 0,
      userId,
      transactionId,
      basketId: outputBasketId(isChange, planned.basket, baskets),
      spendable: !isCommission,
      change: isChange,
      outputDescription: planned.outputDescription,
      vout: planned.vout,
      satoshis: planned.satoshis,
      providedBy: planned.providedBy,
      purpose: isCommission ? 'storage-commission' : (planned.purpose ?? ''),
      type: isChange ? 'P2PKH' : 'custom',
      txid: action.txid,
      derivationPrefix: isChange ? action.plan.derivationPrefix : undefined,
      derivationSuffix: isChange ? planned.derivationSuffix : undefined,
      customInstructions: planned.customInstructions,
      scriptLength: offset.length,
      scriptOffset: offset.offset,
      lockingScript,
      created_at: now,
      updated_at: now
    }
    row.outputId = await storage.insertOutput(row, trx)
    await persistOutputTags(storage, row.outputId, planned.tags, tags, trx)
    if (isCommission) await persistOutputCommission(storage, row, action, transactionId, trx)
    rows.push(row)
  }
  return rows
}

async function persistAction(
  ...[
    storage,
    userId,
    validated,
    holdForGroup,
    reservedOutputIds,
    storedByOutpoint,
    stagedByOutpoint,
    labelsByName,
    baskets,
    tags,
    trx
  ]: [
    storage: StorageProvider,
    userId: number,
    validated: ValidatedBatchAction,
    holdForGroup: boolean,
    reservedOutputIds: Set<number>,
    storedByOutpoint: Readonly<Record<string, TableOutput>>,
    stagedByOutpoint: Map<string, TableOutput>,
    labelsByName: ReadonlyMap<string, TableTxLabel>,
    baskets: Record<string, TableOutputBasket>,
    tags: Record<string, TableOutputTag>,
    trx: TrxToken
  ]
): Promise<EntityProvenTxReq> {
  const { action, tx, rawTx } = validated
  const statuses = transactionStatuses(action, holdForGroup)
  const managedInputSatoshis = action.plan.inputs
    .filter(input => input.vin >= action.metadata.inputs.length)
    .reduce((sum, input) => sum + input.sourceSatoshis, 0)
  const changeOutputSatoshis = action.plan.outputs
    .filter(output => output.purpose === 'change')
    .reduce((sum, output) => sum + output.satoshis, 0)
  const now = new Date()
  const transaction: TableTransaction = {
    transactionId: 0,
    userId,
    status: statuses.tx,
    reference: action.reference,
    isOutgoing: true,
    satoshis: changeOutputSatoshis - managedInputSatoshis,
    description: action.metadata.description,
    version: tx.version,
    lockTime: tx.lockTime,
    txid: action.txid,
    created_at: now,
    updated_at: now
  }
  transaction.transactionId = await storage.insertTransaction(transaction, trx)
  await persistLabels(storage, transaction.transactionId, action.metadata.labels, labelsByName, trx)

  for (const input of action.plan.inputs) {
    const outpoint = `${input.sourceTxid}.${input.sourceVout}`
    let output = stagedByOutpoint.get(outpoint)
    output ??= storedByOutpoint[outpoint]
    if (output == null) continue
    if (output.spentBy != null || !output.spendable)
      throw new WERR_INVALID_OPERATION(`input ${outpoint} is no longer spendable`)
    if (!stagedByOutpoint.has(outpoint) && !reservedOutputIds.has(output.outputId)) {
      throw new WERR_INVALID_OPERATION(`input ${outpoint} was not reserved by this action batch`)
    }
    await storage.updateOutput(
      output.outputId,
      {
        spendable: false,
        spentBy: transaction.transactionId,
        spendingDescription: action.metadata.inputs[input.vin]?.inputDescription
      },
      trx
    )
    output.spendable = false
    output.spentBy = transaction.transactionId
  }

  const outputRows = await persistOutputs(storage, userId, transaction.transactionId, validated, baskets, tags, trx)
  for (const output of outputRows) stagedByOutpoint.set(`${action.txid}.${output.vout}`, output)

  const req = EntityProvenTxReq.fromTxid(action.txid, rawTx, validated.externalInputBeef)
  req.status = statuses.req
  req.addNotifyTransactionId(transaction.transactionId)
  return await req.insertOrMerge(storage, trx)
}

// The manifest can survive a restart before enqueue. Until then a newly
// signed member must not become eligible to send independently.
function pendingGroupMembers(manifest: ActionBatchManifest): ReadonlySet<string> {
  if (manifest.sendWith.length < 2) return new Set()
  return new Set(manifest.sendWith)
}

function persistManifestAtomically(
  storage: StorageProvider,
  userId: number,
  batch: TableActionBatch,
  manifest: ActionBatchManifest,
  validated: { actions: ValidatedBatchAction[]; dependencyBeef: Uint8Array; beef: Beef },
  write: StorageActiveWrite
): Promise<{
  batch: TableActionBatch
  alreadyCommitted: boolean
  share?: GetReqsAndBeefResult
}> {
  return awaitFromSync(() => {
    return write.transaction(async trx => {
      const current = await storage.findActionBatchForUpdate(userId, batch.batchId, trx)
      if (current == null) throw new WERR_ACTION_BATCH_STATE('missing', batch.batchId)
      if (current.status === 'committed') {
        if (current.manifestDigest !== manifest.digest) {
          throw new WERR_INVALID_OPERATION('batch committed with another manifest')
        }
        return { batch: current, alreadyCommitted: true }
      }
      if (current.status === 'aborted') throw new WERR_ACTION_BATCH_STATE('aborted', batch.batchId)
      if (current.manifestDigest != null && current.manifestDigest !== manifest.digest) {
        throw new WERR_INVALID_OPERATION('batch prepared with another manifest')
      }
      const needsReacquire = current.status === 'expired' || activeExpiry(current)
      if (needsReacquire) {
        if (current.hardExpiresAt.getTime() <= Date.now()) {
          throw new WERR_ACTION_BATCH_STATE('hard-expired', batch.batchId)
        }
        await reacquireManifestInputs(storage, userId, current, validated, trx)
      } else {
        requireLiveBatch(current, batch.batchId)
      }
      const reservedOutputIds = new Set(await storage.findActionBatchOutputIds(current.actionBatchId, trx))
      const stagedTxids = new Set(validated.actions.map(({ action }) => action.txid))
      const inputOutpoints = [
        ...new Map(
          validated.actions
            .flatMap(({ action }) => action.plan.inputs)
            .filter(input => !stagedTxids.has(input.sourceTxid))
            .map(input => [
              `${input.sourceTxid}.${input.sourceVout}`,
              {
                txid: input.sourceTxid,
                vout: input.sourceVout
              }
            ])
        ).values()
      ]
      const storedByOutpoint = await storage.findOutputsByOutpointsForUpdate(userId, inputOutpoints, trx)
      const allBasketNames = validated.actions.flatMap(({ action }) =>
        action.plan.outputs.flatMap(output => (output.basket == null ? [] : [output.basket]))
      )
      if (validated.actions.some(({ action }) => action.plan.outputs.some(output => output.purpose === 'change')))
        allBasketNames.push('default')
      const baskets = await storage.findOrInsertOutputBasketsBulk(userId, [...new Set(allBasketNames)], trx)
      const tags = await storage.findOrInsertOutputTagsBulk(
        userId,
        [...new Set(validated.actions.flatMap(({ action }) => action.plan.outputs.flatMap(output => output.tags)))],
        trx
      )
      const labelNames = [...new Set(validated.actions.flatMap(({ action }) => action.metadata.labels))]
      const labelsByName = new Map(Object.entries(await storage.findOrInsertTxLabelsBulk(userId, labelNames, trx)))
      const stagedByOutpoint = new Map<string, TableOutput>()
      const reqsByTxid = new Map<string, EntityProvenTxReq>()
      const pendingGroup = pendingGroupMembers(manifest)
      for (const action of validated.actions) {
        const req = await persistAction(
          storage,
          userId,
          action,
          pendingGroup.has(action.action.txid),
          reservedOutputIds,
          storedByOutpoint,
          stagedByOutpoint,
          labelsByName,
          baskets,
          tags,
          trx
        )
        reqsByTxid.set(action.action.txid, req)
      }
      await storage.deleteActionBatchOutputReservations(current.actionBatchId, trx)
      await storage.deleteActionBatchBlobRecords(current.actionBatchId, trx)
      await storage.updateActionBatch(
        current.actionBatchId,
        {
          status: 'committed',
          manifestDigest: manifest.digest
        },
        trx
      )
      current.status = 'committed'
      current.manifestDigest = manifest.digest
      const details = manifest.sendWith.map(txid => {
        const req = reqsByTxid.get(txid)
        if (req == null) return undefined
        const reqApi = req.toApi()
        const detail: GetReqsAndBeefResult['details'][number] = {
          txid,
          req: reqApi,
          status: 'unknown'
        }
        classifyReqStatus(detail, reqApi)
        return detail
      })
      return {
        batch: current,
        alreadyCommitted: false,
        share: details.every(detail => detail != null)
          ? {
              beef: validated.beef,
              details: details.filter((detail): detail is NonNullable<typeof detail> => detail != null),
              verified: true
            }
          : undefined
      }
    })
  })
}

async function completeCommittedBatch(
  storage: StorageProvider,
  userId: number,
  batch: TableActionBatch,
  manifest: ActionBatchManifest,
  alreadyCommitted: boolean,
  write: StorageActiveWrite,
  share?: GetReqsAndBeefResult
): Promise<CommitActionBatchResult> {
  if (batch.result != null) {
    const saved = JSON.parse(batch.result) as CommitActionBatchResult
    return {
      batchId: saved.batchId,
      manifestDigest: saved.manifestDigest,
      committedTxids: saved.committedTxids,
      alreadyCommitted: true,
      sendWithResults: saved.sendWithResults,
      notDelayedResults: saved.notDelayedResults,
      log: saved.log
    }
  }
  await write.assertCurrent()
  const { swr, ndr } = await shareReqsWithWorld(
    storage,
    userId,
    manifest.sendWith,
    manifest.isDelayed,
    share,
    undefined,
    write
  )
  const result: CommitActionBatchResult = {
    batchId: manifest.batchId,
    manifestDigest: manifest.digest,
    committedTxids: manifest.actions.map(action => action.txid),
    alreadyCommitted,
    sendWithResults: swr,
    notDelayedResults: ndr
  }
  await write.transaction(trx =>
    awaitFromSync(() => storage.updateActionBatch(batch.actionBatchId, { result: JSON.stringify(result) }, trx))
  )
  return result
}

async function commitActionBatchOnce(
  storage: StorageProvider,
  userId: number,
  manifest: ActionBatchManifest,
  write: StorageActiveWrite
): Promise<CommitActionBatchResult> {
  const batch = await storage.findActionBatch(userId, manifest.batchId)
  if (batch == null) throw new WERR_ACTION_BATCH_STATE('missing', manifest.batchId)
  if (batch.status === 'committed') {
    if (batch.manifestDigest !== manifest.digest)
      throw new WERR_INVALID_OPERATION('batch committed with another manifest')
    return await completeCommittedBatch(storage, userId, batch, manifest, true, write)
  }
  if (batch.status === 'aborted') throw new WERR_ACTION_BATCH_STATE('aborted', manifest.batchId)
  const needsReacquire = batch.status === 'expired' || activeExpiry(batch)
  if (!needsReacquire) requireLiveBatch(batch, manifest.batchId)
  else if (batch.hardExpiresAt.getTime() <= Date.now()) {
    throw new WERR_ACTION_BATCH_STATE('hard-expired', manifest.batchId)
  }
  if (batch.manifestDigest != null && batch.manifestDigest !== manifest.digest) {
    throw new WERR_INVALID_OPERATION('batch prepared with another manifest')
  }
  const validated = await validateManifestActions(storage, batch, manifest)
  const persisted = await persistManifestAtomically(storage, userId, batch, manifest, validated, write)
  return await completeCommittedBatch(
    storage,
    userId,
    persisted.batch,
    manifest,
    persisted.alreadyCommitted,
    write,
    persisted.share
  )
}

interface ActiveBatchCommit {
  digest: string
  promise: Promise<CommitActionBatchResult>
}

const activeBatchCommits = new WeakMap<StorageProvider, Map<string, ActiveBatchCommit>>()

export async function commitActionBatch(
  storage: StorageProvider,
  auth: AuthId,
  manifest: ActionBatchManifest,
  capturedWrite?: StorageActiveWrite
): Promise<CommitActionBatchResult> {
  const write = capturedWrite ?? (await storage.activeWriteTransaction(auth))
  validateActionBatchInlinePayload(manifest)
  if (!verifyActionBatchManifestDigest(manifest)) throw new WERR_INVALID_PARAMETER('manifest.digest', 'valid')
  validateCompactManifest(manifest)
  const userId = verifyId(auth.userId)
  let commits = activeBatchCommits.get(storage)
  if (commits == null) {
    commits = new Map()
    activeBatchCommits.set(storage, commits)
  }
  const key = `${userId}:${manifest.batchId}`
  const active = commits.get(key)
  if (active != null) {
    if (active.digest !== manifest.digest) {
      throw new WERR_INVALID_OPERATION('action batch commit is active with another manifest')
    }
    const result = await active.promise
    // The owner performs the work once. A joining caller receives a replay
    // result only while its own original actual writer remains current.
    await write.assertCurrent()
    return { ...result, alreadyCommitted: true }
  }
  const promise = commitActionBatchOnce(storage, userId, manifest, write).finally(() => {
    commits?.delete(key)
  })
  commits.set(key, { digest: manifest.digest, promise })
  return await promise
}

export async function commitActionBatchByDigest(
  storage: StorageProvider,
  auth: AuthId,
  args: CommitActionBatchByDigestArgs
): Promise<CommitActionBatchResult> {
  const write = await storage.activeWriteTransaction(auth)
  const userId = verifyId(auth.userId)
  const batch = await storage.findActionBatch(userId, args.batchId)
  if (batch?.manifestDigest !== args.digest || batch?.manifest == null) {
    throw new WERR_INVALID_OPERATION('prepared action batch manifest was not found')
  }
  const manifest = JSON.parse(batch.manifest) as ActionBatchManifest
  if (
    manifest.format !== 2 ||
    manifest.batchId !== args.batchId ||
    manifest.digest !== args.digest ||
    !verifyActionBatchManifestDigest(manifest)
  ) {
    throw new WERR_INVALID_OPERATION('prepared action batch manifest is invalid')
  }
  return await commitActionBatch(storage, auth, manifest, write)
}

export async function abortActionBatch(
  storage: StorageProvider,
  auth: AuthId,
  batchId: string
): Promise<AbortActionBatchResult> {
  const write = await storage.activeWriteTransaction(auth)
  const userId = verifyId(auth.userId)
  return await write.transaction(async trx => {
    const batch = await storage.findActionBatchForUpdate(userId, batchId, trx)
    if (batch == null || batch.status === 'aborted') return { aborted: true }
    if (batch.status === 'committed') return { aborted: false }
    await releaseBatchState(storage, batch, 'aborted', trx)
    return { aborted: true }
  })
}
