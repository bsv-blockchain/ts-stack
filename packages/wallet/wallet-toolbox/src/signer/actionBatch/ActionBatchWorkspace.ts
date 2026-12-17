import { awaitVoidFromSync, promiseFromSync, awaitFromSync, mapAwaitFromSync } from '../../utility/promiseFromSync'
import {
  type ValidCreateActionArgs,
  type ValidListActionsArgs,
  type ValidListOutputsArgs,
  type ValidProcessActionArgs,
  validateCreateActionOptions
} from '@bsv/sdk/wallet/validationHelpers'
import { Beef, ListActionsResult, ListOutputsResult } from '@bsv/sdk'
import type { PendingSignAction, Wallet } from '../../Wallet'
import {
  ActionBatchCommitAction,
  ActionBatchCommitPlan,
  ActionBatchManifest,
  BeginActionBatchResult,
  CommitActionBatchResult,
  StorageCapabilities
} from '../../sdk/ActionBatch.interfaces'
import { actionBatchBootstrap } from './actionBatchBootstrap'
import { StorageCreateActionResult, StorageProcessActionResults } from '../../sdk/WalletStorage.interfaces'
import { WERR_ACTION_BATCH_STATE, WERR_INSUFFICIENT_FUNDS, WERR_INVALID_OPERATION } from '../../sdk/WERR_errors'
import { isAdminOriginatorAction } from '../../utility/adminOriginator'
import { randomBytesBase64 } from '../../utility/utilityHelpers'
import { asString, asUint8Array } from '../../utility/utilityHelpers.noBuffer'
import {
  isListActionsSpecOp,
  specOpFailedActions,
  specOpNoSendActions,
  specOpWalletBalance,
  specOpWalletManagedUtxos
} from '../../sdk/types'
import { actionBatchBlobDigest, actionBatchManifestDigest } from '../../utility/actionBatchDigest'
import {
  ActionBatchPlannedAction,
  ActionBatchPlannerState,
  addPlannerOutputs,
  mergePlannerBeef,
  planAction,
  plannerInputLockingScript,
  plannerOutputLockingScript,
  stageTransactionOutputs
} from './ActionBatchPlanner'
import { beefForTxids } from '../../utility/beefForTxids'
import { numericTotalOutputs } from '../../utility/numericTotalOutputs'
import { actionBatchPackLength } from '../../utility/actionBatchPack'

export type ActionBatchMode = 'auto' | 'legacy'

interface PendingBatchPlan {
  args: ValidCreateActionArgs
  planned: ActionBatchPlannedAction
}

interface UploadBlob {
  digest: string
  bytes: Uint8Array
}

function mergeUnique(values: string[]): string[] {
  return [...new Set(values)]
}

function isActionBatchStateError(error: unknown): error is WERR_ACTION_BATCH_STATE {
  if (error instanceof WERR_ACTION_BATCH_STATE) return true
  if (error == null || typeof error !== 'object') return false
  const candidate = error as { name?: unknown; code?: unknown; state?: unknown }
  return (
    (candidate.name === 'WERR_ACTION_BATCH_STATE' || candidate.code === 'WERR_ACTION_BATCH_STATE') &&
    typeof candidate.state === 'string'
  )
}

function isActionBatchCapacityError(error: unknown): boolean {
  if (error == null || typeof error !== 'object') return false
  const candidate = error as { name?: unknown; code?: unknown; parameter?: unknown; message?: unknown }
  const code = candidate.name === 'Error' ? candidate.code : (candidate.name ?? candidate.code)
  // `resolvedInputHook` is storage refusing to accept explicit inputs on the
  // batch path while a host hook is configured. The legacy createAction path
  // verifies BEEF and then runs the hook.
  if (
    code === 'WERR_INVALID_PARAMETER' &&
    (candidate.parameter === 'firstAction' || candidate.parameter === 'resolvedInputHook')
  )
    return true
  return (
    code === 'WERR_INVALID_OPERATION' &&
    typeof candidate.message === 'string' &&
    candidate.message.includes('action batch') &&
    (candidate.message.includes('maximum') || candidate.message.includes('reserve'))
  )
}

function isResolvedInputHookFallback(error: unknown): boolean {
  if (error == null || typeof error !== 'object') return false
  const candidate = error as { name?: unknown; code?: unknown; parameter?: unknown }
  const code = candidate.name === 'Error' ? candidate.code : (candidate.name ?? candidate.code)
  return code === 'WERR_INVALID_PARAMETER' && candidate.parameter === 'resolvedInputHook'
}

function activeStorageHasResolvedInputHook(wallet: Wallet): boolean {
  if (!wallet.storage.isAvailable()) return false
  const active = wallet.storage.getActive() as { validateResolvedActionInput?: unknown }
  return typeof active.validateResolvedActionInput === 'function'
}

function leavesBatchForInputPolicy(wallet: Wallet, args: ValidCreateActionArgs): boolean {
  // Admin actions stay on legacy createAction: that path keeps the minimal
  // funding plan and persists a noSend result before a later spend. Explicit
  // inputs also stay there when the host configured validateResolvedActionInput,
  // so the hook still runs only after BEEF verification. A child of an open
  // workspace is settled before it leaves.
  if (isAdminOriginatorAction(args)) return true
  return activeStorageHasResolvedInputHook(wallet) && args.inputs.length > 0
}

function nextGeometricTarget(value: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, value * 2)
}

export function additionalFundingTarget(error: WERR_INSUFFICIENT_FUNDS): number {
  return error.moreSatoshisNeeded
}

export function fundingRunwayExtension(
  runwayTarget: number,
  ewmaConfirmedInputs: number,
  ewmaConfirmedSatoshis: number,
  availableConfirmed: Array<{ satoshis: number }>
): { nextRunwayTarget: number; requestedOutputs: number; targetSatoshis: number } | undefined {
  const availableConfirmedCount = availableConfirmed.length
  const availableConfirmedSatoshis = availableConfirmed.reduce((sum, output) => sum + output.satoshis, 0)
  const predictedByInputs = availableConfirmedCount / Math.max(1, ewmaConfirmedInputs)
  const predictedBySatoshis =
    ewmaConfirmedSatoshis > 0 ? availableConfirmedSatoshis / ewmaConfirmedSatoshis : Number.POSITIVE_INFINITY
  if (Math.min(predictedByInputs, predictedBySatoshis) >= 2) return undefined
  const nextRunwayTarget = nextGeometricTarget(runwayTarget)
  return {
    nextRunwayTarget,
    requestedOutputs: Math.max(1, Math.ceil(nextRunwayTarget * ewmaConfirmedInputs) - availableConfirmedCount),
    targetSatoshis: Math.max(1, nextRunwayTarget * ewmaConfirmedSatoshis - availableConfirmedSatoshis)
  }
}

function makePlannerState(begin: BeginActionBatchResult, firstAction: ValidCreateActionArgs): ActionBatchPlannerState {
  const sharedBeef = new Beef()
  if (begin.inputBeef != null) sharedBeef.mergeBeef(begin.inputBeef)
  if (firstAction.inputBEEF != null) sharedBeef.mergeBeef(firstAction.inputBEEF)
  for (const output of [...begin.reservedOutputs, ...begin.explicitOutputs]) {
    if (output.sourceTransaction != null) sharedBeef.mergeRawTx(output.sourceTransaction)
  }
  const state: ActionBatchPlannerState = {
    begin,
    sharedBeef,
    reserved: new Map(),
    explicit: new Map(),
    staged: new Map(),
    discardedStagedTxids: new Set(),
    consumed: new Set(),
    estimatedChangeCount: begin.availableChangeCount
  }
  addPlannerOutputs(state.reserved, begin.reservedOutputs, begin.changeBasket.name)
  addPlannerOutputs(state.explicit, begin.explicitOutputs)
  return state
}

export class ActionBatchWorkspace {
  readonly batchId: string
  readonly state: ActionBatchPlannerState
  readonly planned = new Map<string, PendingBatchPlan>()
  readonly actions: ActionBatchCommitAction[] = []
  readonly lockingScripts = new Map<string, string>()
  readonly canResume: boolean

  private ewmaConfirmedInputs = 1
  private ewmaConfirmedSatoshis = 0
  private hasConfirmedSample = false
  private runwayTarget = 4
  private extension?: Promise<void>
  private renewal?: Promise<void>
  private expiresAt: number
  private committed = false
  private eagerEnabled = false
  private eagerLogicalBytes = 0
  private readonly eagerPending = new Map<string, Uint8Array>()
  private readonly eagerUploadLanes: Array<Promise<void>>
  private eagerUploadCursor = 0

  constructor(
    private readonly wallet: Wallet,
    begin: BeginActionBatchResult,
    firstAction: ValidCreateActionArgs,
    private readonly capabilities: NonNullable<StorageCapabilities['actionBatch']>
  ) {
    this.batchId = begin.batchId
    this.state = makePlannerState(begin, firstAction)
    this.expiresAt = Date.parse(begin.expiresAt)
    this.canResume = capabilities.resume === true && wallet.storage.resumeActionBatch != null
    this.eagerUploadLanes = Array.from(
      {
        length: capabilities.packedUploads == null ? 1 : Math.max(1, capabilities.maxConcurrentUploads)
      },
      () => promiseFromSync(() => {})
    )
  }

  private get usesCompactManifest(): boolean {
    return this.capabilities.manifestVersion === 2
  }

  private get packedUploads(): NonNullable<typeof this.capabilities.packedUploads> | undefined {
    return this.capabilities.packedUploads?.version === 1 ? this.capabilities.packedUploads : undefined
  }

  ownsReference(reference: string): boolean {
    if (this.planned.has(reference)) return true
    if (this.actions.some(action => action.reference === reference || action.txid === reference)) return true
    return Object.entries(this.wallet.pendingSignActions).some(
      ([pendingReference, pending]) => this.planned.has(pendingReference) && pending.tx.id('hex') === reference
    )
  }

  ownsTransaction(txid: string): boolean {
    return (
      this.actions.some(action => action.txid === txid) ||
      Object.entries(this.wallet.pendingSignActions).some(
        ([reference, pending]) => this.planned.has(reference) && pending.tx.id('hex') === txid
      )
    )
  }

  references(args: ValidCreateActionArgs): boolean {
    const referencesStagedOutput = [...args.inputs.map(input => input.outpoint), ...args.options.noSendChange].some(
      outpoint => this.state.staged.has(`${outpoint.txid}.${outpoint.vout}`)
    )
    return referencesStagedOutput || args.options.sendWith.some(txid => this.ownsTransaction(txid))
  }

  referencesSendWith(txids: string[]): boolean {
    return txids.some(txid => this.ownsTransaction(txid))
  }

  get isEmpty(): boolean {
    return this.planned.size === 0 && this.actions.length === 0
  }

  overlayListActions(persisted: ListActionsResult, args: ValidListActionsArgs): ListActionsResult {
    if (args.labels.includes(specOpFailedActions)) return persisted
    const controlLabels = new Set(args.labels.includes(specOpNoSendActions) ? ['abort'] : [])
    const ordinaryLabels = args.labels.filter(label => !isListActionsSpecOp(label) && !controlLabels.has(label))
    const staged = this.actions
      .filter(action => {
        if (ordinaryLabels.length === 0) return true
        const matches = ordinaryLabels.filter(label => action.metadata.labels.includes(label)).length
        return args.labelQueryMode === 'all' ? matches === ordinaryLabels.length : matches > 0
      })
      .map(action => {
        const tx = this.state.sharedBeef.findTxid(action.txid)?.tx
        if (tx == null) throw new WERR_INVALID_OPERATION(`missing staged transaction ${action.txid}`)
        const managedInputSatoshis = action.plan.inputs
          .filter(input => input.vin >= action.metadata.inputs.length)
          .reduce((sum, input) => sum + input.sourceSatoshis, 0)
        const changeOutputSatoshis = action.plan.outputs
          .filter(output => output.purpose === 'change')
          .reduce((sum, output) => sum + output.satoshis, 0)
        return {
          txid: action.txid,
          satoshis: changeOutputSatoshis - managedInputSatoshis,
          status: 'nosend' as const,
          isOutgoing: true,
          description: action.metadata.description,
          labels: args.includeLabels ? action.metadata.labels : undefined,
          version: tx.version,
          lockTime: tx.lockTime,
          inputs: args.includeInputs
            ? action.plan.inputs.map(input => ({
                sourceOutpoint: `${input.sourceTxid}.${input.sourceVout}`,
                sourceSatoshis: input.sourceSatoshis,
                sourceLockingScript: args.includeInputSourceLockingScripts
                  ? asString(plannerInputLockingScript(this.state, input))
                  : undefined,
                unlockingScript: args.includeInputUnlockingScripts
                  ? tx.inputs[input.vin]?.unlockingScript?.toHex()
                  : undefined,
                inputDescription: input.spendingDescription ?? '',
                sequenceNumber: tx.inputs[input.vin]?.sequence ?? 0
              }))
            : undefined,
          outputs: args.includeOutputs
            ? action.plan.outputs.map(output => ({
                satoshis: output.satoshis,
                lockingScript: args.includeOutputLockingScripts
                  ? tx.outputs[output.vout]?.lockingScript.toHex()
                  : undefined,
                spendable: output.purpose !== 'storage-commission',
                customInstructions: undefined,
                tags: output.tags,
                outputIndex: output.vout,
                outputDescription: output.outputDescription,
                basket: output.basket ?? ''
              }))
            : undefined
        }
      })
    const actions = [...persisted.actions, ...staged]
    return {
      totalActions: persisted.totalActions + staged.length,
      actions: actions.slice(args.offset, args.offset + args.limit)
    }
  }

  overlayListOutputs(persisted: ListOutputsResult, args: ValidListOutputsArgs): ListOutputsResult {
    const isBalance = args.basket === specOpWalletBalance || args.tags.includes(specOpWalletBalance)
    const managedOnly = args.basket === specOpWalletManagedUtxos || isBalance
    const consumed = this.state.consumed
    const stagedLabels = new Map(this.actions.map(action => [action.txid, action.metadata.labels]))
    const staged = [...this.state.staged.entries()]
      .filter(([outpoint, output]) => {
        if (consumed.has(outpoint)) return false
        if (managedOnly) return output.change
        if (output.basketName !== args.basket) return false
        const tags = output.tags ?? []
        if (args.tags.length === 0) return true
        const matches = args.tags.filter(tag => tags.includes(tag)).length
        return args.tagQueryMode === 'all' ? matches === args.tags.length : matches > 0
      })
      .map(([outpoint, output]) => ({
        satoshis: output.satoshis,
        lockingScript: args.includeLockingScripts
          ? asString(plannerOutputLockingScript(this.state, output))
          : undefined,
        spendable: true,
        customInstructions: args.includeCustomInstructions ? output.customInstructions : undefined,
        tags: args.includeTags ? (output.tags ?? []) : undefined,
        outpoint,
        labels: args.includeLabels && output.txid != null ? (stagedLabels.get(output.txid) ?? []) : undefined
      }))

    if (isBalance) {
      const consumedConfirmed = [...this.state.reserved.entries()]
        .filter(([outpoint]) => consumed.has(outpoint))
        .reduce((sum, [, output]) => sum + output.satoshis, 0)
      return {
        totalOutputs:
          numericTotalOutputs(persisted) - consumedConfirmed + staged.reduce((sum, output) => sum + output.satoshis, 0),
        outputs: []
      }
    }

    const persistedUnconsumed = persisted.outputs.filter(output => !consumed.has(output.outpoint))
    const outputs = [...persistedUnconsumed, ...staged]
    const ordered = args.offset < 0 ? [...outputs].reverse() : outputs
    const offset = args.offset < 0 ? Math.max(0, -args.offset - 1) : args.offset
    const result: ListOutputsResult = {
      totalOutputs:
        numericTotalOutputs(persisted) - (persisted.outputs.length - persistedUnconsumed.length) + staged.length,
      outputs: ordered.slice(offset, offset + args.limit)
    }
    if (args.includeTransactions) {
      const beef = new Beef()
      if (persisted.BEEF != null) beef.mergeBeef(persisted.BEEF)
      beef.mergeBeef(this.state.sharedBeef)
      for (const txid of args.knownTxids) if (beef.findTxid(txid) != null) beef.makeTxidOnly(txid)
      result.BEEF = beef.toUint8Array()
    }
    return result
  }

  private mergeExtension(extension: {
    reservedOutputs: BeginActionBatchResult['reservedOutputs']
    explicitOutputs: BeginActionBatchResult['explicitOutputs']
    inputBeef?: number[] | Uint8Array
  }): void {
    for (const output of [...extension.reservedOutputs, ...extension.explicitOutputs]) {
      if (output.sourceTransaction != null) {
        this.state.sharedBeef.mergeRawTx(output.sourceTransaction)
      }
    }
    addPlannerOutputs(this.state.reserved, extension.reservedOutputs, this.state.begin.changeBasket.name)
    addPlannerOutputs(this.state.explicit, extension.explicitOutputs)
    if (extension.inputBeef != null) {
      this.state.sharedBeef.mergeBeef(extension.inputBeef)
    }
  }

  private knownLocalOutpoint(outpoint: { txid: string; vout: number }): boolean {
    const key = `${outpoint.txid}.${outpoint.vout}`
    return this.state.staged.has(key) || this.state.explicit.has(key) || this.state.reserved.has(key)
  }

  private missingExplicitOutpoints(args: ValidCreateActionArgs): Array<{ txid: string; vout: number }> {
    return [...args.inputs.map(input => input.outpoint), ...args.options.noSendChange].filter(outpoint => {
      return (
        !this.knownLocalOutpoint(outpoint) &&
        (this.state.discardedStagedTxids.has(outpoint.txid) ||
          this.state.sharedBeef.findTxid(outpoint.txid)?.tx == null)
      )
    })
  }

  /**
   * Explicit inputs whose source transaction is already in the shared BEEF.
   * They are not missing locally, so they used to skip extendActionBatch.
   * A remote server stores the resolved-input hook and never sees them unless
   * they are declared here. requestedOutputs stays 0: this call is the hook
   * check, not a funding reservation.
   */
  private beefResolvedExplicitOutpoints(args: ValidCreateActionArgs): Array<{ txid: string; vout: number }> {
    return args.inputs
      .map(input => input.outpoint)
      .filter(outpoint => {
        if (this.knownLocalOutpoint(outpoint) || this.state.discardedStagedTxids.has(outpoint.txid)) return false
        return this.state.sharedBeef.findTxid(outpoint.txid)?.tx != null
      })
  }

  private extend(
    targetSatoshis: number,
    requestedOutputs: number,
    explicitOutpoints: Array<{ txid: string; vout: number }>,
    includeSourceTransactions: boolean
  ): Promise<{ outputCount: number; satoshis: number }> {
    return mapAwaitFromSync(
      () =>
        this.wallet.storage.extendActionBatch({
          batchId: this.batchId,
          targetSatoshis: Math.max(1, Math.ceil(targetSatoshis)),
          requestedOutputs: Math.max(1, Math.ceil(requestedOutputs)),
          explicitOutpoints,
          includeSourceTransactions
        }),
      extension => {
        this.mergeExtension(extension)
        this.expiresAt = Date.parse(extension.expiresAt)
        return {
          outputCount: extension.reservedOutputs.length,
          satoshis: extension.reservedOutputs.reduce((sum, output) => sum + output.satoshis, 0)
        }
      }
    )
  }

  async resume(): Promise<void> {
    const outpoints = [
      ...new Map(
        [...this.state.reserved.values(), ...this.state.explicit.values()]
          .filter(output => output.txid != null)
          .map(output => [`${output.txid}.${output.vout}`, { txid: output.txid!, vout: output.vout }])
      ).values()
    ]
    const result = await this.wallet.storage.resumeActionBatch({
      batchId: this.batchId,
      outpoints
    })
    this.expiresAt = Date.parse(result.expiresAt)
  }

  private async renewIfNeeded(): Promise<void> {
    if (Date.now() >= this.expiresAt) {
      if (this.canResume) await this.resume()
      return
    }
    const renewAt = this.expiresAt - this.capabilities.leaseMs * 0.2
    if (Date.now() < renewAt) return
    this.renewal ??= this.wallet.storage
      .renewActionBatch(this.batchId)
      .then(result => {
        this.expiresAt = Date.parse(result.expiresAt)
      })
      .catch(async error => {
        if (isActionBatchStateError(error) && error.state === 'expired') {
          // Providers without the optional resume extension retain the v1
          // commit-time reacquisition path. Let commit reach it instead of
          // converting a renewal race into a permanent client-side wedge.
          if (this.canResume) await this.resume()
          return
        }
        throw error
      })
      .finally(() => {
        this.renewal = undefined
      })
    await this.renewal
  }

  async plan(args: ValidCreateActionArgs): Promise<StorageCreateActionResult> {
    if (this.committed) throw new WERR_INVALID_OPERATION('action batch is already committed')
    await this.renewIfNeeded()
    if (this.extension != null) await this.extension
    if (args.inputBEEF != null) {
      this.state.sharedBeef.mergeBeef(args.inputBEEF)
    }
    const beefResolved = this.beefResolvedExplicitOutpoints(args)
    if (beefResolved.length > 0) {
      const extension = await this.wallet.storage.extendActionBatch({
        batchId: this.batchId,
        targetSatoshis: 0,
        requestedOutputs: 0,
        explicitOutpoints: beefResolved,
        includeSourceTransactions: args.isSignAction
      })
      this.mergeExtension(extension)
      this.expiresAt = Date.parse(extension.expiresAt)
    }
    const missing = this.missingExplicitOutpoints(args)
    if (missing.length > 0) await this.extend(1, 1, missing, args.isSignAction)

    let planned: ActionBatchPlannedAction | undefined
    let requestedOutputs = 8
    for (;;) {
      try {
        planned = await planAction(this.state, args)
        break
      } catch (error) {
        if (!(error instanceof WERR_INSUFFICIENT_FUNDS)) throw error
        // generateChangeSdk has already credited every unconsumed reservation
        // supplied by planFunding. Only the reported shortfall is additional;
        // requesting totalSatoshisNeeded here double-counts the held pool.
        const target = additionalFundingTarget(error)
        const added = await this.extend(target, requestedOutputs, [], args.isSignAction)
        if (added.outputCount === 0 || added.satoshis === 0) throw error
        requestedOutputs = nextGeometricTarget(requestedOutputs)
      }
    }
    if (planned == null) throw new WERR_INVALID_OPERATION('unable to plan action batch transaction')
    this.planned.set(planned.dcr.reference, { args, planned })
    return planned.dcr
  }

  private updateEwma(plan: PendingBatchPlan): void {
    const confirmed = plan.planned.consumedOutpoints
      .map(outpoint => this.state.reserved.get(outpoint))
      .filter((output): output is NonNullable<typeof output> => output != null)
    if (confirmed.length === 0) return
    const satoshis = confirmed.reduce((sum, output) => sum + output.satoshis, 0)
    if (!this.hasConfirmedSample) {
      this.ewmaConfirmedInputs = confirmed.length
      this.ewmaConfirmedSatoshis = satoshis
      this.hasConfirmedSample = true
      return
    }
    this.ewmaConfirmedInputs = 0.5 * confirmed.length + 0.5 * this.ewmaConfirmedInputs
    this.ewmaConfirmedSatoshis = 0.5 * satoshis + 0.5 * this.ewmaConfirmedSatoshis
  }

  stage(prior: PendingSignAction, processArgs: ValidProcessActionArgs): void {
    if (this.actions.some(action => action.reference === prior.reference)) return
    const pending = this.planned.get(prior.reference)
    if (pending == null) throw new WERR_INVALID_OPERATION('signed action does not belong to active action batch')
    const txid = prior.tx.id('hex')
    const rawTx = prior.tx.toUint8Array()
    const rawTxDigest = actionBatchBlobDigest(rawTx)
    const lockingScriptDigests = prior.dcr.outputs.map(output => {
      const lockingScript = prior.tx.outputs[output.vout]?.lockingScript.toHex()
      if (lockingScript == null) {
        throw new WERR_INVALID_OPERATION(`missing staged output script for ${txid}.${String(output.vout)}`)
      }
      if (lockingScript.length === 0 && !this.usesCompactManifest) return undefined
      const digest = actionBatchBlobDigest(asUint8Array(lockingScript))
      if (!this.usesCompactManifest) this.lockingScripts.set(digest, lockingScript)
      return digest
    })
    const compactPlan: ActionBatchCommitPlan = {
      ...prior.dcr,
      inputBeef: undefined,
      inputs: prior.dcr.inputs.map(input => ({
        ...input,
        sourceLockingScript: this.usesCompactManifest ? undefined : input.sourceLockingScript,
        sourceTransaction: undefined
      })),
      outputs: prior.dcr.outputs.map(output => ({ ...output, lockingScript: '' }))
    }
    const action: ActionBatchCommitAction = {
      reference: prior.reference,
      txid,
      rawTxDigest,
      lockingScriptDigests,
      deriveLockingScripts: this.usesCompactManifest || undefined,
      plan: compactPlan,
      metadata: {
        description: pending.args.description,
        labels: pending.args.labels,
        isNoSend: processArgs.isNoSend,
        isDelayed: processArgs.isDelayed,
        inputs: pending.args.inputs,
        outputs: pending.args.outputs.map(output => ({ ...output, lockingScript: '' }))
      },
      commissionKeyOffset: pending.planned.commissionKeyOffset
    }
    this.actions.push(action)
    this.updateEwma(pending)
    stageTransactionOutputs(this.state, prior.tx, prior.dcr)
    mergePlannerBeef(this.state, prior.tx)
    this.queueEagerLogicalBlob(rawTxDigest, rawTx)
    this.planned.delete(prior.reference)
    this.scheduleExtensionIfNeeded()
  }

  private physicalBlobs(logicalDigest: string, bytes: Uint8Array): { chunks?: string[]; blobs: UploadBlob[] } {
    const packed = this.packedUploads
    const maxPhysicalBytes =
      packed == null
        ? this.capabilities.maxBlobBytes
        : Math.min(
            this.capabilities.maxBlobBytes,
            Math.max(
              1,
              packed.maxPackBytes -
                actionBatchPackLength([
                  {
                    digest: logicalDigest,
                    bytes: new Uint8Array()
                  }
                ])
            )
          )
    if (bytes.length <= maxPhysicalBytes) {
      return { blobs: [{ digest: logicalDigest, bytes }] }
    }
    const chunks: string[] = []
    const blobs: UploadBlob[] = []
    for (let offset = 0; offset < bytes.length; offset += maxPhysicalBytes) {
      const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + maxPhysicalBytes))
      const digest = actionBatchBlobDigest(chunk)
      chunks.push(digest)
      blobs.push({ digest, bytes: chunk })
    }
    return { chunks, blobs }
  }

  private queueEagerLogicalBlob(digest: string, bytes: Uint8Array): void {
    const packed = this.packedUploads
    if (packed?.eager !== true || !this.usesCompactManifest) return
    const physical = this.physicalBlobs(digest, bytes)
    for (const blob of physical.blobs) {
      if (this.eagerPending.has(blob.digest)) continue
      this.eagerPending.set(blob.digest, blob.bytes)
      this.eagerLogicalBytes += blob.bytes.length
    }
    if (this.eagerLogicalBytes > this.capabilities.maxInlineBytes) {
      this.eagerEnabled = true
      this.flushEagerPacks(false)
    }
  }

  private takePack(final: boolean): UploadBlob[] {
    const packed = this.packedUploads
    if (packed == null || this.eagerPending.size === 0) return []
    const items: UploadBlob[] = []
    for (const [digest, bytes] of this.eagerPending) {
      const candidate = [...items, { digest, bytes }]
      if (candidate.length > packed.maxItems || actionBatchPackLength(candidate) > packed.maxPackBytes) break
      items.push({ digest, bytes })
    }
    if (items.length === 0) throw new WERR_INVALID_OPERATION('action batch blob cannot fit provider pack')
    const length = actionBatchPackLength(items)
    if (!final && items.length === this.eagerPending.size && length < Math.floor(packed.maxPackBytes * 0.9)) return []
    for (const item of items) this.eagerPending.delete(item.digest)
    return items
  }

  private schedulePackUpload(items: UploadBlob[]): void {
    const packed = this.packedUploads
    if (packed == null || items.length === 0) return
    const lane = this.eagerUploadCursor++ % this.eagerUploadLanes.length
    this.eagerUploadLanes[lane] = this.eagerUploadLanes[lane]
      .then(() =>
        awaitVoidFromSync(() =>
          this.wallet.storage.putActionBatchPack({
            batchId: this.batchId,
            items,
            maxPackBytes: packed.maxPackBytes,
            maxItems: packed.maxItems,
            preferredEncodings: packed.encodings
          })
        )
      )
      .catch(() => {
        // Eager upload is speculative. Prepare remains the source of truth:
        // anything this attempt did not persist is reported missing and
        // retried through the ordinary final upload path.
      })
  }

  private awaitEagerUploads(): Promise<void> {
    return awaitVoidFromSync(() => Promise.all(this.eagerUploadLanes))
  }

  private flushEagerPacks(final: boolean): void {
    if (!this.eagerEnabled) return
    for (;;) {
      const items = this.takePack(final)
      if (items.length === 0) return
      this.schedulePackUpload(items)
    }
  }

  private scheduleExtensionIfNeeded(): void {
    if (this.extension != null) return
    const availableConfirmed = [...this.state.reserved.entries()].filter(
      ([outpoint]) => !this.state.consumed.has(outpoint)
    )
    const request = fundingRunwayExtension(
      this.runwayTarget,
      this.ewmaConfirmedInputs,
      this.ewmaConfirmedSatoshis,
      availableConfirmed.map(([, output]) => output)
    )
    if (request == null) return
    this.extension = this.extend(request.targetSatoshis, request.requestedOutputs, [], false)
      .then(added => {
        // A failed or partial extension must not geometrically inflate the
        // next request against a runway that the wallet never acquired.
        if (added.outputCount >= request.requestedOutputs && added.satoshis >= request.targetSatoshis) {
          this.runwayTarget = request.nextRunwayTarget
        }
      })
      .catch(() => {})
      .finally(() => {
        this.extension = undefined
      })
  }

  private addLockingScriptBlobs(blobs: Map<string, Uint8Array>): void {
    if (this.usesCompactManifest) return
    for (const [digest, script] of this.lockingScripts) {
      if (!blobs.has(digest)) blobs.set(digest, asUint8Array(script))
    }
  }

  private preparePhysicalUploads(blobs: Map<string, Uint8Array>): {
    uploadBlobs: Map<string, Uint8Array>
    blobChunks: Record<string, string[]>
  } {
    const uploadBlobs = new Map<string, Uint8Array>()
    const blobChunks: Record<string, string[]> = {}
    for (const [digest, bytes] of blobs) {
      const physical = this.physicalBlobs(digest, bytes)
      for (const blob of physical.blobs) {
        if (!uploadBlobs.has(blob.digest)) uploadBlobs.set(blob.digest, blob.bytes)
      }
      if (physical.chunks != null) blobChunks[digest] = physical.chunks
    }
    return { uploadBlobs, blobChunks }
  }

  private buildManifest(
    sendWith: string[],
    isDelayed: boolean
  ): { manifest: ActionBatchManifest; uploads: UploadBlob[] } {
    const normalizedSendWith = validateCreateActionOptions({ sendWith: mergeUnique(sendWith) }).sendWith
    const stagedTxids = new Set(this.actions.map(action => action.txid))
    const externalTxids = this.actions
      .flatMap(action => action.plan.inputs)
      .map(input => input.sourceTxid)
      .filter(txid => !stagedTxids.has(txid))
    const dependencyBytes = beefForTxids(this.state.sharedBeef, externalTxids).toUint8Array()
    const rawBytes = this.actions.map(action => {
      const tx = this.state.sharedBeef.findTxid(action.txid)?.tx
      if (tx == null) throw new WERR_INVALID_OPERATION(`missing staged transaction ${action.txid}`)
      return tx.toUint8Array()
    })
    const blobs = new Map<string, Uint8Array>()
    const addBlob = (bytes: Uint8Array): string => {
      const digest = actionBatchBlobDigest(bytes)
      if (!blobs.has(digest)) blobs.set(digest, bytes)
      return digest
    }
    const actions = this.actions.map((action, index) => ({
      ...action,
      rawTx: undefined,
      rawTxDigest: addBlob(rawBytes[index])
    }))
    const dependencyBeefDigest = addBlob(dependencyBytes)
    this.addLockingScriptBlobs(blobs)
    const totalBytes = [...blobs.values()].reduce((sum, bytes) => sum + bytes.length, 0)
    const useUploads = totalBytes > this.capabilities.maxInlineBytes
    if (useUploads) this.queueEagerLogicalBlob(dependencyBeefDigest, dependencyBytes)
    const { uploadBlobs, blobChunks } = useUploads
      ? this.preparePhysicalUploads(blobs)
      : { uploadBlobs: new Map<string, Uint8Array>(), blobChunks: {} }
    const withoutDigest: Omit<ActionBatchManifest, 'digest'> = {
      format: this.usesCompactManifest ? 2 : undefined,
      batchId: this.batchId,
      actions,
      dependencyBeefDigest,
      inlineBlobs: useUploads ? undefined : Object.fromEntries(blobs),
      blobChunks: Object.keys(blobChunks).length === 0 ? undefined : blobChunks,
      sendWith: normalizedSendWith,
      isDelayed
    }
    return {
      manifest: { ...withoutDigest, digest: actionBatchManifestDigest(withoutDigest) },
      uploads: [...uploadBlobs].map(([digest, bytes]) => ({ digest, bytes }))
    }
  }

  private async uploadMissing(manifest: ActionBatchManifest, uploads: UploadBlob[]): Promise<void> {
    this.flushEagerPacks(true)
    await this.awaitEagerUploads()
    const prepared = await this.wallet.storage.prepareActionBatchCommit(manifest)
    const missing = new Set(prepared.missingDigests)
    const pending = uploads.filter(upload => missing.has(upload.digest))
    const packed = this.packedUploads
    if (packed != null && manifest.format === 2) {
      const packs: UploadBlob[][] = []
      let current: UploadBlob[] = []
      for (const upload of pending) {
        const candidate = [...current, upload]
        if (
          current.length > 0 &&
          (candidate.length > packed.maxItems || actionBatchPackLength(candidate) > packed.maxPackBytes)
        ) {
          packs.push(current)
          current = []
        }
        current.push(upload)
      }
      if (current.length > 0) packs.push(current)
      const concurrency = Math.max(
        1,
        Math.min(prepared.maxConcurrentUploads, this.capabilities.maxConcurrentUploads, packs.length)
      )
      let packCursor = 0
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          for (;;) {
            const pack = packs[packCursor++]
            if (pack == null) return
            await this.wallet.storage.putActionBatchPack({
              batchId: this.batchId,
              items: pack,
              maxPackBytes: packed.maxPackBytes,
              maxItems: packed.maxItems,
              preferredEncodings: packed.encodings
            })
          }
        })
      )
      return
    }
    const concurrency = Math.max(
      1,
      Math.min(prepared.maxConcurrentUploads, this.capabilities.maxConcurrentUploads, pending.length)
    )
    let cursor = 0
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        for (;;) {
          const index = cursor++
          if (index >= pending.length) return
          const upload = pending[index]
          if (upload.bytes.length > prepared.maxBlobBytes) {
            throw new WERR_INVALID_OPERATION(`action batch blob ${upload.digest} exceeds provider limit`)
          }
          await this.wallet.storage.putActionBatchBlob({
            batchId: this.batchId,
            digest: upload.digest,
            bytes: upload.bytes
          })
        }
      })
    )
  }

  async commit(sendWith: string[], isDelayed: boolean): Promise<CommitActionBatchResult> {
    if (this.extension != null) await this.extension
    await this.renewIfNeeded()
    if (this.planned.size > 0) {
      throw new WERR_INVALID_OPERATION('all two-step actions must be signed before batch commit')
    }
    const { manifest, uploads } = this.buildManifest(sendWith, isDelayed)
    if (uploads.length > 0) await this.uploadMissing(manifest, uploads)
    const result =
      uploads.length > 0 && manifest.format === 2 && this.capabilities.commitByDigest === true
        ? await this.wallet.storage.commitActionBatchByDigest({
            batchId: manifest.batchId,
            digest: manifest.digest
          })
        : await this.wallet.storage.commitActionBatch(manifest)
    this.committed = true
    return result
  }

  abortAction(referenceOrTxid: string): boolean {
    let pendingReference: string | undefined
    if (this.planned.has(referenceOrTxid)) {
      pendingReference = referenceOrTxid
    } else {
      pendingReference = Object.entries(this.wallet.pendingSignActions).find(
        ([reference, pending]) => this.planned.has(reference) && pending.tx.id('hex') === referenceOrTxid
      )?.[0]
    }
    const actionIndex = this.actions.findIndex(
      action => action.reference === referenceOrTxid || action.txid === referenceOrTxid
    )
    const action = actionIndex < 0 ? undefined : this.actions[actionIndex]
    const targetTxid =
      action?.txid ??
      (pendingReference == null ? undefined : this.wallet.pendingSignActions[pendingReference]?.tx.id('hex'))
    if (targetTxid != null && this.hasDependentAction(targetTxid, action?.reference ?? pendingReference)) {
      throw new WERR_INVALID_OPERATION(
        `cannot abort action ${referenceOrTxid} while another staged action depends on it`
      )
    }
    if (action != null) {
      this.actions.splice(actionIndex, 1)
    } else if (pendingReference != null) {
      this.planned.delete(pendingReference)
      Reflect.deleteProperty(this.wallet.pendingSignActions, pendingReference)
    } else {
      return false
    }
    if (targetTxid != null) this.state.discardedStagedTxids.add(targetTxid)
    this.rebuildStagedState()
    return true
  }

  private hasDependentAction(txid: string, excludedReference: string | undefined): boolean {
    if (
      this.actions.some(
        action => action.reference !== excludedReference && action.plan.inputs.some(input => input.sourceTxid === txid)
      )
    ) {
      return true
    }
    return [...this.planned.entries()].some(
      ([reference, pending]) =>
        reference !== excludedReference && pending.planned.dcr.inputs.some(input => input.sourceTxid === txid)
    )
  }

  private rebuildStagedState(): void {
    this.state.consumed.clear()
    this.state.staged.clear()
    this.state.estimatedChangeCount = this.state.begin.availableChangeCount
    this.lockingScripts.clear()

    for (const action of this.actions) {
      const tx = this.state.sharedBeef.findTxid(action.txid)?.tx
      if (tx == null) throw new WERR_INVALID_OPERATION(`missing staged transaction ${action.txid}`)
      for (const input of action.plan.inputs) {
        this.state.consumed.add(`${input.sourceTxid}.${input.sourceVout}`)
      }
      const managedInputCount = action.plan.inputs.length - action.metadata.inputs.length
      const changeOutputCount = action.plan.outputs.filter(output => output.purpose === 'change').length
      this.state.estimatedChangeCount += changeOutputCount - managedInputCount
      stageTransactionOutputs(this.state, tx, action.plan)
      const lockingScriptDigests = action.lockingScriptDigests ?? []
      lockingScriptDigests.forEach((digest, outputIndex) => {
        if (digest == null) return
        const vout = action.plan.outputs[outputIndex]?.vout
        const script = vout == null ? undefined : tx.outputs[vout]?.lockingScript
        if (script == null) throw new WERR_INVALID_OPERATION(`missing staged output script for ${action.txid}.${vout}`)
        if (!this.usesCompactManifest) this.lockingScripts.set(digest, script.toHex())
      })
    }

    for (const pending of this.planned.values()) {
      for (const outpoint of pending.planned.consumedOutpoints) this.state.consumed.add(outpoint)
      const managedInputCount = pending.planned.dcr.inputs.length - pending.args.inputs.length
      const changeOutputCount = pending.planned.dcr.outputs.filter(output => output.purpose === 'change').length
      this.state.estimatedChangeCount += changeOutputCount - managedInputCount
    }
  }

  async abort(): Promise<void> {
    if (this.committed) return
    // Wallet.destroy closes storage as soon as abort returns. A speculative
    // reservation can still be reading proofs or adding inputs to this batch.
    if (this.extension != null) await this.extension
    await this.awaitEagerUploads()
    await this.wallet.storage.abortActionBatch(this.batchId)
    for (const reference of this.planned.keys()) delete this.wallet.pendingSignActions[reference]
  }
}

export class ActionBatchController {
  private workspace?: ActionBatchWorkspace
  private readonly capabilities = new Map<string, Promise<StorageCapabilities['actionBatch'] | undefined>>()
  private serial: Promise<void> = Promise.resolve()

  constructor(
    private readonly wallet: Wallet,
    readonly mode: ActionBatchMode
  ) {}

  get hasWorkspace(): boolean {
    return this.workspace != null
  }

  overlayListActions(persisted: ListActionsResult, args: ValidListActionsArgs): ListActionsResult {
    return this.workspace?.overlayListActions(persisted, args) ?? persisted
  }

  overlayListOutputs(persisted: ListOutputsResult, args: ValidListOutputsArgs): ListOutputsResult {
    return this.workspace?.overlayListOutputs(persisted, args) ?? persisted
  }

  private runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    return awaitFromSync(() => {
      const run = this.serial.then(operation)
      this.serial = run.then(
        () => {},
        () => {}
      )
      return run
    })
  }

  private async negotiate(): Promise<StorageCapabilities['actionBatch'] | undefined> {
    if (this.mode === 'legacy') return undefined
    const activeStore = this.wallet.storage.getActiveStore()
    let capabilities = this.capabilities.get(activeStore)
    if (capabilities == null) {
      capabilities = this.wallet.storage
        .getCapabilities()
        .then(result => (result.actionBatch?.version === 1 ? result.actionBatch : undefined))
        .catch(() => undefined)
      this.capabilities.set(activeStore, capabilities)
    }
    return await capabilities
  }

  private async begin(args: ValidCreateActionArgs): Promise<ActionBatchWorkspace | undefined> {
    if (args.inputs.length > 8) return undefined
    const capabilities = await this.negotiate()
    if (capabilities == null) return undefined
    const batchId = randomBytesBase64(24)
    const bootstrap = actionBatchBootstrap(args, capabilities)
    const begin = await this.wallet.storage.beginActionBatch({ ...bootstrap, batchId })
    this.workspace = new ActionBatchWorkspace(this.wallet, begin, args, capabilities)
    return this.workspace
  }

  private retire(workspace: ActionBatchWorkspace): Promise<void> {
    return mapAwaitFromSync(
      () => workspace.abort().catch(() => undefined),
      () => {
        if (this.workspace === workspace) this.workspace = undefined
      }
    )
  }

  private async recover(
    workspace: ActionBatchWorkspace,
    input: ValidCreateActionArgs
  ): Promise<StorageCreateActionResult>
  private async recover(
    workspace: ActionBatchWorkspace,
    input: string[],
    isDelayed: boolean,
    resume?: boolean
  ): Promise<StorageProcessActionResults>
  private async recover(
    workspace: ActionBatchWorkspace,
    input: ValidCreateActionArgs | string[],
    isDelayed: boolean,
    resume: boolean
  ): Promise<StorageCreateActionResult | StorageProcessActionResults>
  private async recover(
    workspace: ActionBatchWorkspace,
    input: ValidCreateActionArgs | string[],
    isDelayed = false,
    resume = false
  ): Promise<StorageCreateActionResult | StorageProcessActionResults> {
    try {
      if (resume) await workspace.resume()
      return Array.isArray(input) ? await workspace.commit(input, isDelayed) : await workspace.plan(input)
    } catch (error) {
      if (!resume && isActionBatchStateError(error) && error.state === 'expired' && workspace.canResume) {
        return await this.recover(workspace, input, isDelayed, true)
      }
      // A soft-expired version-1 batch still has a compatible commit-time
      // reacquisition path. Only terminal lifecycle errors retire it here.
      if (isActionBatchStateError(error) && error.state !== 'expired') await this.retire(workspace)
      throw error
    }
  }

  plan(args: ValidCreateActionArgs): Promise<StorageCreateActionResult | undefined> {
    return awaitFromSync(() => this.runExclusive(() => this.planExclusive(args)))
  }

  private async planExclusive(args: ValidCreateActionArgs): Promise<StorageCreateActionResult | undefined> {
    if (!args.isNewTx) return undefined
    const workspace = this.workspace
    if (leavesBatchForInputPolicy(this.wallet, args)) {
      if (workspace?.references(args) === true) await this.settleWorkspace(workspace)
      return undefined
    }
    if (workspace != null) return await this.planJoinedAction(workspace, args)
    return await this.planFirstAction(args)
  }

  /**
   * Persist a fully signed workspace before an action that spends or sends its
   * outputs leaves the batch. Leaving the workspace open lets a later commit
   * insert the parent output as spendable after legacy createAction has
   * already spent it. An unsigned plan stays where it is: aborting it would
   * drop actions the caller already holds, with no error on those results.
   */
  private async settleWorkspace(workspace: ActionBatchWorkspace): Promise<void> {
    if (workspace.planned.size > 0) {
      throw new WERR_INVALID_OPERATION('sign or abort pending actions first')
    }
    if (workspace.actions.length > 0) await this.recover(workspace, [], false)
    else await workspace.abort()
    if (this.workspace === workspace) this.workspace = undefined
  }

  private async planJoinedAction(
    workspace: ActionBatchWorkspace,
    args: ValidCreateActionArgs
  ): Promise<StorageCreateActionResult | undefined> {
    // Workspace membership is an explicit transaction-graph relationship.
    // Time adjacency, a shared Wallet instance, or a shared originator are
    // not sufficient: unrelated work must remain on the legacy path.
    if (!workspace.references(args)) return undefined
    try {
      return await this.recover(workspace, args)
    } catch (error) {
      // A later explicit input cannot be accepted on this batch while the
      // host hook is set. Settle the workspace, then use legacy createAction,
      // which verifies BEEF before the hook.
      if (isResolvedInputHookFallback(error)) {
        await this.settleWorkspace(workspace)
        return undefined
      }
      throw error
    }
  }

  private async planFirstAction(args: ValidCreateActionArgs): Promise<StorageCreateActionResult | undefined> {
    if (!args.isNoSend) return undefined
    let begun: ActionBatchWorkspace | undefined
    try {
      begun = await this.begin(args)
    } catch (error) {
      // The reservation ceiling bounds the optimization, not the public
      // createAction contract. A first action that cannot fit must retain
      // the pre-batch persistence path.
      if (isActionBatchCapacityError(error)) return undefined
      throw error
    }
    if (begun == null) return undefined
    try {
      return await begun.plan(args)
    } catch (error) {
      await this.retire(begun)
      if (isActionBatchCapacityError(error)) return undefined
      throw error
    }
  }

  process(
    prior: PendingSignAction | undefined,
    args: ValidProcessActionArgs
  ): Promise<StorageProcessActionResults | undefined> {
    return awaitFromSync(() => {
      return this.runExclusive(async () => {
        const workspace = this.workspace
        if (workspace == null) return undefined
        if (prior != null && !workspace.ownsReference(prior.reference)) return undefined
        if (prior == null && !workspace.referencesSendWith(args.options.sendWith)) return undefined
        if (prior != null) workspace.stage(prior, args)
        const referencesWorkspace = workspace.referencesSendWith(args.options.sendWith)
        if (prior != null && args.isNoSend && args.isSendWith && !referencesWorkspace) {
          // The new action belongs to the workspace, but its explicit sendWith
          // list does not. Preserve the staged action and fulfill the unrelated
          // broadcast through the ordinary path; returning an empty result here
          // would silently drop an explicit caller request.
          return await this.wallet.storage.processAction({
            isNewTx: false,
            isSendWith: true,
            isNoSend: false,
            isDelayed: args.isDelayed,
            sendWith: [...args.options.sendWith],
            logger: args.logger
          })
        }
        const shouldCommit = referencesWorkspace || (prior != null && !args.isNoSend)
        if (!shouldCommit) return { sendWithResults: [] }
        const sendWith = [...args.options.sendWith]
        if (prior != null && !args.isNoSend && !sendWith.includes(prior.tx.id('hex'))) {
          sendWith.push(prior.tx.id('hex'))
        }
        const result = await this.recover(workspace, sendWith, args.isDelayed)
        this.workspace = undefined
        return result
      })
    })
  }

  ownsReference(reference: string): boolean {
    return this.workspace?.ownsReference(reference) ?? false
  }

  abort(): Promise<boolean> {
    return awaitFromSync(() => {
      return this.runExclusive(async () => {
        if (this.workspace == null) return false
        await this.workspace.abort()
        this.workspace = undefined
        return true
      })
    })
  }

  abortAction(referenceOrTxid: string): Promise<boolean> {
    return awaitFromSync(() => {
      return this.runExclusive(async () => {
        const workspace = this.workspace
        if (workspace == null) return false
        const aborted = workspace.abortAction(referenceOrTxid)
        if (!aborted) return false
        if (workspace.isEmpty) {
          await workspace.abort()
          this.workspace = undefined
        }
        return true
      })
    })
  }
}
