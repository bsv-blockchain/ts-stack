import { isProofHeldChange } from './methods/managedChange'
import { isSignedPending, isUnclaimedQueueEntry, isUnsubmittedNoSend } from './methods/pendingSubmission'
import { recoverInputProofs } from './methods/recoverInputProofs'
import { promiseFromSync, awaitFromSync, awaitVoidFromSync, mapAwaitFromSync } from '../utility/promiseFromSync'
import type { ValidateResolvedActionInput } from '../utility/adminOriginator'
import type { PrimaryHandoffControl, PrimaryHandoffControlOptions } from './PrimaryHandoffControl'
import type { ReqHistoryNote } from '../sdk/types'
import { StorageReqWrite } from './StorageReqWrite'
import type { SnapshotSyncStorage } from './snapshot/SnapshotSync'
import type { WalletReadSnapshot, WalletReadSnapshotOptions } from './snapshot/WalletReadSnapshot'
import type { RetainedReadSnapshot, RetainedReadSnapshotOptions } from './snapshot/RetainedReadSnapshot'
import { runInSeries } from '../utility/runInSeries'
import { findProofRecords, mapProofWork } from './methods/proofWork'
import { snapshotSyncPage } from './sync/snapshotSyncPage'
import { internalizeBrc197Action } from './methods/internalizeBrc197Action'
import type { Brc197InternalizeActionArgs } from '../sdk/Brc197Internalization'
import {
  type ValidCreateActionArgs,
  type ValidListActionsArgs,
  type ValidListCertificatesArgs,
  type ValidListOutputsArgs,
  parseWalletOutpoint,
  validateRelinquishCertificateArgs,
  validateRelinquishOutputArgs
} from '@bsv/sdk/wallet/validationHelpers'
import {
  AbortActionResult,
  Beef,
  InternalizeActionArgs,
  ListActionsResult,
  ListOutputsResult,
  PubKeyHex,
  ListCertificatesResult,
  TrustSelf,
  RelinquishCertificateArgs,
  RelinquishOutputArgs,
  AbortActionArgs,
  WalletLoggerInterface,
  ChainTracker,
  Transaction
} from '@bsv/sdk'
import type { WalletScriptVerifier } from '../sdk/WalletScriptVerifier'
import {
  classifyReqStatus,
  mergeInputsIntoBeef,
  mergeInputBeefs,
  notifyTransactionsOfProof
} from './storageProviderHelpers'
import { getBeefForTransaction, getBeefForTransactions } from './methods/getBeefForTransaction'
import { GetReqsAndBeefDetail, GetReqsAndBeefResult, processAction } from './methods/processAction'
import { attemptToPostReqsToNetwork, PostReqsToNetworkResult } from './methods/attemptToPostReqsToNetwork'
import { listCertificates } from './methods/listCertificates'
import { createAction } from './methods/createAction'
import { internalizeAction } from './methods/internalizeAction'
import { StorageReaderWriter, StorageReaderWriterOptions } from './StorageReaderWriter'
import { EntityProvenTx, EntityProvenTxReq, EntitySyncState, EntityTransaction } from './schema/entities'
import { ServicesCallHistory, WalletServices } from '../sdk/WalletServices.interfaces'
import {
  AuthId,
  FindCertificatesArgs,
  FindOutputBasketsArgs,
  FindOutputsArgs,
  FindProvenTxReqsArgs,
  FindStaleMerkleRootsArgs,
  ProcessSyncChunkResult,
  ProvenOrRawTx,
  PurgeParams,
  PurgeResults,
  RequestSyncChunkArgs,
  StorageCreateActionResult,
  StorageFeeModel,
  StorageGetBeefOptions,
  StorageInternalizeActionResult,
  StorageProcessActionArgs,
  StorageProcessActionResults,
  StoragePrepareNoSendExpiryResult,
  StorageActivateNoSendExpiryArgs,
  StorageActivateNoSendExpiryResult,
  StorageArmNoSendExpiryArgs,
  StorageProvenOrReq,
  SyncChunk,
  TrxToken,
  UpdateProvenTxReqWithNewProvenTxArgs,
  UpdateProvenTxReqWithNewProvenTxResult,
  WalletStorageProvider
} from '../sdk/WalletStorage.interfaces'
import { Chain, TransactionStatus } from '../sdk/types'
import { TableProvenTxReq, TableProvenTxReqDynamics } from '../../src/storage/schema/tables/TableProvenTxReq'
import { TableOutputBasket } from '../../src/storage/schema/tables/TableOutputBasket'
import { TableTransaction } from '../../src/storage/schema/tables/TableTransaction'
import { TableOutput, TableOutputX } from '../../src/storage/schema/tables/TableOutput'
import { TableOutputTag } from '../../src/storage/schema/tables/TableOutputTag'
import { TableTxLabel } from '../../src/storage/schema/tables/TableTxLabel'
import { TableMonitorEvent } from '../../src/storage/schema/tables/TableMonitorEvent'
import { TableUser } from '../../src/storage/schema/tables/TableUser'
import { TableCertificateX } from './schema/tables/TableCertificate'
import { TableProvenTx } from './schema/tables/TableProvenTx'
import {
  WERR_INTERNAL,
  WERR_INVALID_MERKLE_ROOT,
  WERR_INVALID_OPERATION,
  WERR_INVALID_PARAMETER,
  WERR_MISSING_PARAMETER,
  WERR_NOT_ACTIVE,
  WERR_NOT_IMPLEMENTED,
  WERR_UNAUTHORIZED
} from '../sdk/WERR_errors'
import { verifyId, verifyOne, verifyOneOrNone, verifyTruthy } from '../utility/utilityHelpers'
import { WalletError } from '../sdk/WalletError'
import { asArray } from '../utility/utilityHelpers.noBuffer'
import { brc177NoSendExpiryStateRank, type Brc177ValidCreateActionArgs } from '../utility/brc177NoSendExpiry'
import { TableActionBatch, TableActionBatchBlob, TableActionBatchOutput } from './schema/tables/TableActionBatch'
import { classifyOutputUtxo, requireConclusiveUtxo } from '../services/classifyOutputUtxo'
import { processNoSendExpiryLifecycle } from './methods/noSendExpiryLifecycle'
import {
  canonicalizeSyncProofIdentifiers,
  markSyncProofReconciled,
  markSyncProofInsertOnly,
  sameSyncProof,
  validateSyncProof
} from './methods/validateSyncProof'
import {
  AbortActionBatchResult,
  ActionBatchManifest,
  BeginActionBatchArgs,
  BeginActionBatchResult,
  CommitActionBatchByDigestArgs,
  CommitActionBatchResult,
  ExtendActionBatchArgs,
  ExtendActionBatchResult,
  PrepareActionBatchCommitResult,
  PutActionBatchBlobArgs,
  PutActionBatchPackArgs,
  ResumeActionBatchArgs,
  ResumeActionBatchResult,
  RenewActionBatchResult,
  StorageCapabilities
} from '../sdk/ActionBatch.interfaces'
import {
  abortActionBatch as abortBatch,
  beginActionBatch as beginBatch,
  cleanupExpiredActionBatches,
  commitActionBatch as commitBatch,
  commitActionBatchByDigest as commitBatchByDigest,
  extendActionBatch as extendBatch,
  getActionBatchCapabilities,
  renewActionBatch as renewBatch,
  resumeActionBatch as resumeBatch
} from './methods/actionBatch'
import {
  prepareActionBatchCommit as prepareBatchCommit,
  putActionBatchBlob as putBatchBlob,
  putActionBatchPack as putBatchPack
} from './methods/actionBatchBlobs'
import { availableManagedChange, ManagedChangeInputCandidate } from './methods/availableManagedChange'
import {
  ManagedChangePolicy,
  ManagedChangePolicyOptions,
  defaultManagedChangePolicy,
  validateManagedChangePolicy
} from './methods/managedChangePolicy'
import { activateNoSendExpiry, armNoSendExpiry, prepareNoSendExpiry } from './methods/noSendExpiry'

type AbortActionStorageResult =
  | AbortActionResult
  | { __abortAction: 'brc177-reclaim-requested'; transactionId: number }
  | { __abortAction: 'brc177-reclaim-in-progress' }
  | { __abortAction: 'brc177-cancelled' }
  | { __abortAction: 'brc177-target-protected' }
  | { __abortAction: 'skipped-onchain' }
  | { __abortAction: 'retry-chain-check' }

const MAX_AUTH_PROOF_REQUEST_FALLBACK_ROWS = 10_000
const MAX_AUTH_PROOF_REQUEST_TXIDS = 1_000

import type {
  ConfirmedSpendCursor,
  ConfirmedSpendPage,
  ExternalSpendPage,
  ConfirmedSpendRecoveryPage,
  StorageActiveWrite,
  StorageStatusReviewArgs,
  StorageWriterAdmission
} from './StorageActiveWrite'

export abstract class StorageProvider extends StorageReaderWriter implements WalletStorageProvider {
  isDirty = false
  _services?: WalletServices
  feeModel: StorageFeeModel
  commissionSatoshis: number
  commissionPubKeyHex?: PubKeyHex
  maxRecursionDepth?: number
  readonly actionBatchMaxReservedOutputs: number
  readonly managedChangePolicy: ManagedChangePolicy
  readonly scriptVerifier?: WalletScriptVerifier
  /** See StorageProviderOptions.refuseOfflineNosendAbort. */
  readonly refuseOfflineNosendAbort: boolean
  readonly recoverMissingInputProofs: boolean
  /**
   * Optional host policy for each createAction input, run after the input's
   * source output is resolved. See ValidateResolvedActionInput.
   */
  validateResolvedActionInput?: ValidateResolvedActionInput

  /**
   * Safe lower bound for the proof audit. Built-in providers return the minimum
   * height; custom providers conservatively review from zero when proofs exist.
   * No insertion-order assumption or unbounded proof-blob scan is required.
   */
  async getProvenTxsReviewStartHeight(afterHeight?: number): Promise<number | undefined> {
    const rows = await this.findProvenTxs({ partial: {}, paged: { limit: 1, offset: 0 } })
    return rows.length === 0 ? undefined : (afterHeight ?? -1) + 1
  }

  static defaultOptions(): {
    feeModel: StorageFeeModel
    commissionSatoshis: number
    commissionPubKeyHex: undefined
    actionBatchMaxReservedOutputs: number
    managedChangePolicy: ManagedChangePolicy
  } {
    const opts = {
      feeModel: { model: 'sat/kb' as const, value: 100 },
      commissionSatoshis: 0,
      commissionPubKeyHex: undefined,
      actionBatchMaxReservedOutputs: 256,
      managedChangePolicy: defaultManagedChangePolicy()
    }
    return opts
  }

  static createStorageBaseOptions(chain: Chain): StorageProviderOptions {
    const options: StorageProviderOptions = {
      ...StorageProvider.defaultOptions(),
      chain
    }
    return options
  }

  constructor(options: StorageProviderOptions) {
    super(options)
    this.feeModel = options.feeModel
    this.commissionPubKeyHex = options.commissionPubKeyHex
    this.commissionSatoshis = options.commissionSatoshis
    this.maxRecursionDepth = 12
    const maxReservedOutputs = options.actionBatchMaxReservedOutputs ?? 256
    if (maxReservedOutputs !== -1 && (!Number.isSafeInteger(maxReservedOutputs) || maxReservedOutputs < 1)) {
      throw new WERR_INVALID_PARAMETER('actionBatchMaxReservedOutputs', 'a positive safe integer or -1 for unlimited')
    }
    this.actionBatchMaxReservedOutputs = maxReservedOutputs
    this.managedChangePolicy = validateManagedChangePolicy(options.managedChangePolicy)
    this.scriptVerifier = options.scriptVerifier
    this.refuseOfflineNosendAbort = options.refuseOfflineNosendAbort === true
    this.recoverMissingInputProofs = options.recoverMissingInputProofs === true
  }

  /** @internal Capture once before preparation; supported providers fence each
   * bounded SQL commit against this operation's actual durable primary epoch. */
  activeWriteTransaction(_auth: AuthId): Promise<StorageActiveWrite> {
    return promiseFromSync(() => {
      return {
        transaction: (scope, trx) => awaitFromSync(() => this.transaction(scope, trx)),
        assertCurrent: () => promiseFromSync(() => {})
      }
    })
  }

  /** Internal scheduling only. Legacy providers keep serialized preparation. */
  supportsPreparedWalletWrites(): Promise<boolean> {
    return Promise.resolve(false)
  }
  withPreparedWalletWrite<T>(
    _auth: AuthId,
    _admission: StorageWriterAdmission,
    _operation: () => Promise<T>
  ): Promise<T> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED('Provider requires serialized wallet preparation')
    })
  }

  /** Existing DATA writers retain their original authority. Supported stores
   * additionally serialize them with durable primary retirement. */
  assertFinancialDataWriteAdmission(
    _identityKey: string,
    _sourceStorageIdentityKey: string | undefined,
    _trx: TrxToken
  ): Promise<void> {
    return promiseFromSync(() => {})
  }

  /** DATA may update profile metadata without granting an enrolled primary. */
  activeStorageFromSync(_userId: number, proposed: string, _trx?: TrxToken): Promise<string> {
    return promiseFromSync(() => {
      return proposed
    })
  }

  /** Explicit authenticated primary-control capability, separate from copy DATA. */
  getPrimaryHandoffControl(_options: PrimaryHandoffControlOptions = {}): Promise<PrimaryHandoffControl | undefined> {
    return promiseFromSync(() => {
      return undefined
    })
  }

  /** Scheduling negotiation only; each actual write still captures/checks its role. */
  supportsPrimaryWriteFences(): Promise<boolean> {
    return Promise.resolve(false)
  }

  abstract reviewStatus(args: StorageStatusReviewArgs): Promise<{ log: string }>

  abstract purgeData(params: PurgeParams, trx?: TrxToken): Promise<PurgeResults>

  abstract allocateChangeInput(
    userId: number,
    basketId: number,
    targetSatoshis: number,
    exactSatoshis: number | undefined,
    excludeSending: boolean,
    transactionId: number
  ): Promise<TableOutput | undefined>

  /** Mark a planned set of change inputs spent within the caller's transaction. */
  async markChangeInputsSpent(outputIds: number[], transactionId: number, trx: TrxToken): Promise<number> {
    let updated = 0
    const current = await this.findOutputsByIds(outputIds, trx)
    for (const outputId of outputIds) {
      const output = current[outputId]
      if (output == null || !output.spendable || output.spentBy != null) continue
      updated += await this.updateOutput(outputId, { spendable: false, spentBy: transactionId }, trx)
    }
    return updated
  }

  /**
   * Insert outputs that do not need their generated ids returned to the
   * caller. Engines with a multi-row insert override this common-path helper;
   * the fallback preserves existing storage implementations unchanged.
   */
  async insertOutputs(outputs: TableOutput[], trx?: TrxToken): Promise<void> {
    for (const output of outputs) await this.insertOutput(output, trx)
  }

  /** Return unreserved wallet-managed outputs eligible for automatic funding. */
  findAvailableManagedChangeInputs(
    userId: number,
    basketId: number,
    excludeSending: boolean,
    trx?: TrxToken
  ): Promise<TableOutput[]> {
    return awaitFromSync(() => availableManagedChange(this, userId, basketId, excludeSending, trx))
  }

  /** Read only the fields needed by the in-memory funding planner. */
  async findAvailableManagedChangeInputCandidates(
    userId: number,
    basketId: number,
    excludeSending: boolean,
    trx?: TrxToken
  ): Promise<ManagedChangeInputCandidate[]> {
    const outputs = await this.findAvailableManagedChangeInputs(userId, basketId, excludeSending, trx)
    // Keep prototype-level/custom provider fallbacks working even when a
    // minimal older implementation has not exposed the additive batch status
    // lookup. createAction resolves missing metadata before tier planning.
    const findStatuses = this.findTransactionStatusesByIds?.bind(this)
    const statuses =
      findStatuses == null
        ? new Map<number, TransactionStatus>()
        : await findStatuses(
            userId,
            outputs.map(output => output.transactionId),
            trx
          )
    return outputs.map(({ outputId, transactionId, satoshis, txid, vout }) => ({
      outputId,
      transactionId,
      satoshis,
      txid,
      vout,
      transactionStatus: statuses.get(transactionId)
    }))
  }

  /** Read the current status of a set of source transactions without loading raw transaction bytes. */
  async findTransactionStatusesByIds(
    userId: number,
    transactionIds: number[],
    trx?: TrxToken
  ): Promise<Map<number, TransactionStatus>> {
    const statuses = new Map<number, TransactionStatus>()
    for (const transactionId of new Set(transactionIds)) {
      const transaction = await this.findTransactionById(transactionId, trx, true)
      if (transaction?.userId === userId) statuses.set(transactionId, transaction.status)
    }
    return statuses
  }

  /**
   * Lock and return the selected funding rows whose source transaction and
   * action-batch reservation state still permit allocation.
   */
  async findFundingOutputsForUpdate(
    userId: number,
    outputIds: number[],
    statuses: TransactionStatus[],
    trx: TrxToken
  ): Promise<Record<number, TableOutput>> {
    const rows = await this.findOutputsByIds(outputIds, trx)
    const reserved = new Set(await this.findReservedActionBatchOutputIds(outputIds, trx))
    const transactionIds = [...new Set(Object.values(rows).map(output => output.transactionId))]
    const transactionStatuses = await this.findTransactionStatusesByIds(userId, transactionIds, trx)
    const eligible: Record<number, TableOutput> = {}
    for (const output of Object.values(rows)) {
      if (
        output.userId === userId &&
        !reserved.has(output.outputId) &&
        statuses.includes(transactionStatuses.get(output.transactionId) as TransactionStatus)
      )
        eligible[output.outputId] = output
    }
    return eligible
  }

  abstract getProvenOrRawTx(txid: string, trx?: TrxToken): Promise<ProvenOrRawTx>

  /**
   * Resolve several transaction proofs in one storage operation when the
   * backend supports it. The default preserves compatibility for custom
   * providers; SQL and IndexedDB providers override this hot path.
   */
  async getProvenOrRawTxs(txids: string[], trx?: TrxToken): Promise<Map<string, ProvenOrRawTx>> {
    const results = new Map<string, ProvenOrRawTx>()
    const unique = [...new Set(txids)]
    let cursor = 0
    await Promise.all(
      Array.from({ length: Math.min(8, unique.length) }, async () => {
        while (cursor < unique.length) {
          const txid = unique[cursor++]
          results.set(txid, await this.getProvenOrRawTx(txid, trx))
        }
      })
    )
    return results
  }
  abstract getRawTxOfKnownValidTransaction(
    txid?: string,
    offset?: number,
    length?: number,
    trx?: TrxToken
  ): Promise<number[] | undefined>

  abstract getLabelsForTransactionId(transactionId?: number, trx?: TrxToken): Promise<TableTxLabel[]>
  abstract getTagsForOutputId(outputId: number, trx?: TrxToken): Promise<TableOutputTag[]>

  abstract listActions(auth: AuthId, args: ValidListActionsArgs): Promise<ListActionsResult>
  abstract listOutputs(
    auth: AuthId,
    args: ValidListOutputsArgs,
    admission?: StorageWriterAdmission
  ): Promise<ListOutputsResult>

  abstract countChangeInputs(userId: number, basketId: number, excludeSending: boolean): Promise<number>

  insertActionBatch(_batch: TableActionBatch, _trx?: TrxToken): Promise<number> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED()
    })
  }
  findActionBatch(_userId: number, _batchId: string, _trx?: TrxToken): Promise<TableActionBatch | undefined> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED()
    })
  }
  async findActionBatchForUpdate(
    userId: number,
    batchId: string,
    trx: TrxToken,
    _leaseOnly = false
  ): Promise<TableActionBatch | undefined> {
    return await this.findActionBatch(userId, batchId, trx)
  }

  findExpiredActionBatches(_now: Date, _trx?: TrxToken): Promise<TableActionBatch[]> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED()
    })
  }
  /** Metadata-only expiry candidates where supported. Older providers retain
   * their original scan through this serialized compatibility iterator. */
  async *expiredActionBatchCandidates(now: Date): AsyncIterable<Pick<TableActionBatch, 'userId' | 'batchId'>> {
    for (const row of await this.findExpiredActionBatches(now)) yield { userId: row.userId, batchId: row.batchId }
  }
  updateActionBatch(_actionBatchId: number, _update: Partial<TableActionBatch>, _trx?: TrxToken): Promise<number> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED()
    })
  }
  deleteActionBatch(_actionBatchId: number, _trx?: TrxToken): Promise<void> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED()
    })
  }
  reserveActionBatchOutputs(_reservations: TableActionBatchOutput[], _trx?: TrxToken): Promise<void> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED()
    })
  }

  findActionBatchOutputIds(_actionBatchId: number, _trx?: TrxToken): Promise<number[]> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED()
    })
  }
  findReservedActionBatchOutputIds(_outputIds: number[], _trx?: TrxToken): Promise<number[]> {
    return promiseFromSync(() => {
      return []
    })
  }
  deleteActionBatchOutputReservations(_actionBatchId: number, _trx?: TrxToken): Promise<void> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED()
    })
  }
  putActionBatchBlobRecord(_blob: TableActionBatchBlob, _trx?: TrxToken): Promise<void> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED()
    })
  }
  findActionBatchBlobRecord(
    _actionBatchId: number,
    _digest: string,
    _trx?: TrxToken
  ): Promise<TableActionBatchBlob | undefined> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED()
    })
  }
  async findActionBatchBlobRecords(
    actionBatchId: number,
    digests: string[],
    trx?: TrxToken
  ): Promise<TableActionBatchBlob[]> {
    return (
      await Promise.all(
        digests.map(digest => awaitFromSync(() => this.findActionBatchBlobRecord(actionBatchId, digest, trx)))
      )
    ).filter((blob): blob is TableActionBatchBlob => blob != null)
  }
  async putActionBatchBlobRecords(blobs: TableActionBatchBlob[], trx?: TrxToken): Promise<void> {
    for (const blob of blobs) await this.putActionBatchBlobRecord(blob, trx)
  }

  deleteActionBatchBlobRecords(_actionBatchId: number, _trx?: TrxToken): Promise<void> {
    return promiseFromSync(() => {
      throw new WERR_NOT_IMPLEMENTED()
    })
  }

  getCapabilities(): Promise<StorageCapabilities> {
    return promiseFromSync(() => {
      return {
        ...(this.supportsStorageAccessScheduling()
          ? {
              storageAccess: { version: 1 as const, concurrentReads: true, atomicSyncPages: true }
            }
          : {}),
        ...(this.supportsNoSendExpiryPersistence() ? { brc177NoSendExpiry: { version: 1 as const } } : {}),
        ...(this.supportsActionBatchPersistence()
          ? getActionBatchCapabilities(this.actionBatchMaxReservedOutputs, true)
          : {})
      }
    })
  }

  /**
   * Restrict remotely requested proof work to transactions tracked by the
   * authenticated wallet. ProvenTxReq rows are globally deduplicated, so their
   * own schema has no userId column and must be authorized through transactions.
   */
  async findProvenTxReqsAuth(auth: AuthId, args: FindProvenTxReqsArgs): Promise<TableProvenTxReq[]> {
    const userId = verifyId(auth.userId)
    let requestedTxids: string[]
    if (args.txids?.length) {
      if (args.txids.length > MAX_AUTH_PROOF_REQUEST_TXIDS) {
        throw new WERR_INVALID_PARAMETER('args.txids', `at most ${MAX_AUTH_PROOF_REQUEST_TXIDS} transaction IDs`)
      }
      requestedTxids = []
      for (const txid of args.txids) {
        if ((await this.countTransactions({ partial: { userId, txid }, trx: args.trx })) > 0) {
          requestedTxids.push(txid)
        }
      }
    } else {
      // Built-in providers override this method with a joined/indexed query.
      // Keep third-party implementations safe even when they only implement
      // the older reader surface: bound the compatibility ownership scan and
      // require exact txids for wallets beyond it.
      const owned = await this.getProvenTxReqsForUser({
        userId,
        paged: { limit: MAX_AUTH_PROOF_REQUEST_FALLBACK_ROWS + 1, offset: 0 },
        trx: args.trx
      })
      if (owned.length > MAX_AUTH_PROOF_REQUEST_FALLBACK_ROWS) {
        throw new WERR_INVALID_OPERATION(
          'Authenticated proof-request scans beyond 10,000 rows require a provider-native scoped query or exact txids'
        )
      }
      requestedTxids = owned.map(request => request.txid)
    }
    if (requestedTxids.length === 0) return []
    const rows = await this.findProvenTxReqs({ ...args, txids: requestedTxids })
    return await recoverInputProofs(this, userId, args, rows)
  }

  prepareNoSendExpiry(auth: AuthId, args: ValidCreateActionArgs): Promise<StoragePrepareNoSendExpiryResult> {
    return awaitFromSync(() => {
      if (auth.isActive !== true) throw new WERR_NOT_ACTIVE('BRC-177 requires the active storage provider')
      if (!this.supportsNoSendExpiryPersistence()) {
        throw new WERR_NOT_IMPLEMENTED('BRC-177 atomic lifecycle persistence')
      }
      return prepareNoSendExpiry(this, auth, args)
    })
  }

  activateNoSendExpiry(
    auth: AuthId,
    args: StorageActivateNoSendExpiryArgs
  ): Promise<StorageActivateNoSendExpiryResult> {
    return awaitFromSync(() => {
      if (auth.isActive !== true) throw new WERR_NOT_ACTIVE('BRC-177 requires the active storage provider')
      if (!this.supportsNoSendExpiryPersistence()) {
        throw new WERR_NOT_IMPLEMENTED('BRC-177 atomic lifecycle persistence')
      }
      return activateNoSendExpiry(this, auth, args)
    })
  }

  async armNoSendExpiry(auth: AuthId, args: StorageArmNoSendExpiryArgs): Promise<void> {
    if (auth.isActive !== true) throw new WERR_NOT_ACTIVE('BRC-177 requires the active storage provider')
    if (!this.supportsNoSendExpiryPersistence()) {
      throw new WERR_NOT_IMPLEMENTED('BRC-177 atomic lifecycle persistence')
    }
    await armNoSendExpiry(this, auth, args)
  }

  protected supportsNoSendExpiryPersistence(): boolean {
    return false
  }

  /** Custom providers retain serialized manager access until explicitly supported. */
  protected supportsStorageAccessScheduling(): boolean {
    return false
  }

  /** Local provider contract only; this does not advertise a remote export RPC. */
  supportsReadSnapshot(): boolean {
    return false
  }

  /**
   * Capture related rows from one database read view. The callback must use
   * this token for every query and must not perform network or file I/O.
   * Custom providers must implement their actual isolation guarantee rather
   * than inheriting an ordinary transaction with unknown isolation.
   */
  readSnapshot<T>(_read: (trx: TrxToken) => Promise<T>): Promise<T> {
    return Promise.reject(
      new WERR_NOT_IMPLEMENTED('Coherent wallet source snapshots are not supported by this provider')
    )
  }

  /** Local transaction retention only; no remote/profile export capability is implied. */
  supportsRetainedReadSnapshot(): boolean {
    return false
  }

  /** Older and auto-closing transaction providers must explicitly refuse retention. */
  openReadSnapshot(_options?: RetainedReadSnapshotOptions): Promise<RetainedReadSnapshot> {
    return Promise.reject(new WERR_NOT_IMPLEMENTED('Retained read snapshots are not supported by this provider'))
  }

  /** Local, profile-bound packed keyset pages; never implied by ordinary sync support. */
  supportsWalletReadSnapshot(): boolean {
    return false
  }

  openWalletReadSnapshot(_identityKey: string, _options: WalletReadSnapshotOptions = {}): Promise<WalletReadSnapshot> {
    return Promise.reject(new WERR_NOT_IMPLEMENTED('Wallet read snapshot pages are not supported by this provider'))
  }

  /** Local versioned snapshot merge capability; older providers keep serialized sync. */
  getSnapshotSync(): SnapshotSyncStorage | undefined {
    return undefined
  }

  protected supportsActionBatchPersistence(): boolean {
    return false
  }

  /** @internal Logical-lease providers need no service-wide physical cleanup
   * during a foreground batch operation. Older adapters keep that requirement. */
  requiresActionBatchReservationCleanup(): boolean {
    return this.requiresActionBatchCleanupBeforeCreateAction()
  }

  /** Custom providers may require physical expiry cleanup before reservations are queried. */
  protected requiresActionBatchCleanupBeforeCreateAction(): boolean {
    return true
  }

  beginActionBatch(auth: AuthId, args: BeginActionBatchArgs): Promise<BeginActionBatchResult> {
    return awaitFromSync(() => {
      if (!this.supportsActionBatchPersistence())
        throw new WERR_NOT_IMPLEMENTED('actionBatch capability is not available')
      return beginBatch(this, auth, args)
    })
  }

  extendActionBatch(auth: AuthId, args: ExtendActionBatchArgs): Promise<ExtendActionBatchResult> {
    return awaitFromSync(() => extendBatch(this, auth, args))
  }

  renewActionBatch(auth: AuthId, batchId: string): Promise<RenewActionBatchResult> {
    return awaitFromSync(() => renewBatch(this, auth, batchId))
  }

  resumeActionBatch(auth: AuthId, args: ResumeActionBatchArgs): Promise<ResumeActionBatchResult> {
    return awaitFromSync(() => resumeBatch(this, auth, args))
  }

  prepareActionBatchCommit(auth: AuthId, manifest: ActionBatchManifest): Promise<PrepareActionBatchCommitResult> {
    return awaitFromSync(() => prepareBatchCommit(this, auth, manifest))
  }

  putActionBatchBlob(auth: AuthId, args: PutActionBatchBlobArgs): Promise<void> {
    return awaitFromSync(() => putBatchBlob(this, auth, args))
  }

  putActionBatchPack(auth: AuthId, args: PutActionBatchPackArgs): Promise<void> {
    return awaitFromSync(() => putBatchPack(this, auth, args))
  }

  commitActionBatch(auth: AuthId, manifest: ActionBatchManifest): Promise<CommitActionBatchResult> {
    return awaitFromSync(() => commitBatch(this, auth, manifest))
  }

  commitActionBatchByDigest(auth: AuthId, args: CommitActionBatchByDigestArgs): Promise<CommitActionBatchResult> {
    return awaitFromSync(() => commitBatchByDigest(this, auth, args))
  }

  abortActionBatch(auth: AuthId, batchId: string): Promise<AbortActionBatchResult> {
    return awaitFromSync(() => abortBatch(this, auth, batchId))
  }

  async findOutputsByIds(outputIds: number[], trx?: TrxToken): Promise<Record<number, TableOutput>> {
    const byId: Record<number, TableOutput> = {}
    for (const outputId of outputIds) {
      const o = verifyOneOrNone(await this.findOutputs({ partial: { outputId }, trx }))
      if (o?.outputId !== undefined) byId[o.outputId] = o
    }
    return byId
  }

  async findStaleMerkleRoots(args: FindStaleMerkleRootsArgs): Promise<string[]> {
    let provenTxs = await this.findProvenTxs({ partial: { height: args.height } })
    provenTxs = provenTxs.filter(ptx => ptx.merkleRoot !== args.merkleRoot)
    const roots = Array.from(new Set(provenTxs.map(ptx => ptx.merkleRoot)))
    return roots
  }

  async findOutputsByOutpoints(
    userId: number,
    outpoints: Array<{ txid: string; vout: number }>,
    trx?: TrxToken
  ): Promise<Record<string, TableOutput>> {
    const byOutpoint: Record<string, TableOutput> = {}
    for (const { txid, vout } of outpoints) {
      const o = verifyOneOrNone(await this.findOutputs({ partial: { userId, txid, vout }, trx }))
      if (o?.txid !== undefined && o.vout !== undefined) byOutpoint[`${o.txid}.${o.vout}`] = o
    }
    return byOutpoint
  }

  async findOutputsByOutpointsForUpdate(
    userId: number,
    outpoints: Array<{ txid: string; vout: number }>,
    trx: TrxToken,
    _noScript = false
  ): Promise<Record<string, TableOutput>> {
    // Backends that cannot skip hydration remain correct; optimized backends may
    // use _noScript to keep raw-transaction I/O outside the write lock.
    return await this.findOutputsByOutpoints(userId, outpoints, trx)
  }

  async findOrInsertOutputBasketsBulk(
    userId: number,
    names: string[],
    trx?: TrxToken
  ): Promise<Record<string, TableOutputBasket>> {
    const byName: Record<string, TableOutputBasket> = {}
    for (const name of names) byName[name] = await this.findOrInsertOutputBasket(userId, name, trx)
    return byName
  }

  async findOrInsertOutputTagsBulk(
    userId: number,
    tags: string[],
    trx?: TrxToken
  ): Promise<Record<string, TableOutputTag>> {
    const byTag: Record<string, TableOutputTag> = {}
    for (const tag of tags) byTag[tag] = await this.findOrInsertOutputTag(userId, tag, trx)
    return byTag
  }

  async findOrInsertTxLabelsBulk(
    userId: number,
    labels: string[],
    trx?: TrxToken
  ): Promise<Record<string, TableTxLabel>> {
    const byLabel: Record<string, TableTxLabel> = {}
    for (const label of labels) byLabel[label] ??= await this.findOrInsertTxLabel(userId, label, trx)
    return byLabel
  }

  async sumSpendableSatoshisInBasket(
    userId: number,
    basketId: number,
    excludeSending: boolean,
    trx?: TrxToken
  ): Promise<number> {
    const status: TransactionStatus[] = ['completed', 'unproven']
    if (!excludeSending) status.push('sending')
    const rows = await this.findOutputs({
      partial: { userId, spendable: true, basketId },
      txStatus: status,
      noScript: true,
      trx
    })
    return rows.filter(r => r.spentBy == null).reduce((a, r) => a + (r.satoshis ?? 0), 0)
  }

  abstract findCertificatesAuth(auth: AuthId, args: FindCertificatesArgs): Promise<TableCertificateX[]>
  abstract findOutputBasketsAuth(auth: AuthId, args: FindOutputBasketsArgs): Promise<TableOutputBasket[]>
  abstract findOutputsAuth(auth: AuthId, args: FindOutputsArgs): Promise<TableOutput[]>
  abstract insertCertificateAuth(auth: AuthId, certificate: TableCertificateX): Promise<number>

  abstract adminStats(adminIdentityKey: string): Promise<AdminStatsResult>

  async recentlyActiveUsers(limit = 50, trx?: TrxToken): Promise<TableUser[]> {
    const outputs = await this.findOutputs({
      partial: {},
      noScript: true,
      trx
    })

    const latestByUserId = new Map<number, Date>()
    for (const output of outputs) {
      if (output.userId === undefined) continue
      const createdAt = this.validateDate(output.created_at)
      const prior = latestByUserId.get(output.userId)
      if (prior == null || createdAt > prior) {
        latestByUserId.set(output.userId, createdAt)
      }
    }

    const sortedUserIds = Array.from(latestByUserId.entries())
      .sort((a, b) => b[1].getTime() - a[1].getTime())
      .slice(0, limit)
      .map(([userId]) => userId)

    const users = await Promise.all(sortedUserIds.map(userId => awaitFromSync(() => this.findUserById(userId, trx))))
    return users.filter((user): user is TableUser => user != null)
  }

  override isStorageProvider(): boolean {
    return true
  }

  setServices(v: WalletServices): void {
    this._services = v
  }

  getServices(): WalletServices {
    if (this._services == null) throw new WERR_INVALID_OPERATION('Must setServices first.')
    return this._services
  }

  private async findAbortableTransaction(
    userId: number,
    args: AbortActionArgs,
    trx?: TrxToken
  ): Promise<{ tx: TableTransaction; reference: string | undefined }> {
    let reference: string | undefined = args.reference
    let tx = verifyOneOrNone(
      await this.findTransactions({
        partial: { reference, userId },
        noRawTx: true,
        trx
      })
    )
    if (tx == null && args.reference.length === 64) {
      reference = undefined
      tx = verifyOneOrNone(
        await this.findTransactions({
          partial: { txid: args.reference, userId },
          noRawTx: true,
          trx
        })
      )
    }
    const unAbortableStatus: TransactionStatus[] = ['completed', 'failed', 'sending', 'unproven']
    const brc177TerminalOrRacing =
      tx?.noSendExpiryState != null &&
      ['broadcast', 'reclaiming', 'reclaimed', 'target-won', 'conflicted', 'cancelled'].includes(tx.noSendExpiryState)
    if (tx == null || !tx.isOutgoing || (unAbortableStatus.includes(tx.status) && !brc177TerminalOrRacing)) {
      throw new WERR_INVALID_PARAMETER(
        'reference',
        'an inprocess, outgoing action that has not been signed and shared to the network.'
      )
    }
    return { tx, reference }
  }

  private async observeAbortChainProtection(tx: TableTransaction): Promise<
    | {
        transactionId: number
        txid: string
        chainStatus: 'mined' | 'known' | 'unknown' | undefined
        serviceUnreachable: boolean
      }
    | undefined
  > {
    if (tx.txid == null || tx.txid === '' || tx.status !== 'nosend' || tx.noSendExpiryState != null) {
      return undefined
    }

    let serviceUnreachable = false
    let chainStatus: 'mined' | 'known' | 'unknown' | undefined
    try {
      const result = await this.getServices().getStatusForTxids([tx.txid])
      if (result.status !== 'success') {
        serviceUnreachable = true
      } else {
        chainStatus = result.results.find(item => item.txid === tx.txid)?.status
      }
    } catch {
      serviceUnreachable = true
    }
    return {
      transactionId: tx.transactionId,
      txid: tx.txid,
      chainStatus,
      serviceUnreachable
    }
  }

  private async invalidateAbortedTransaction(
    tx: TableTransaction,
    userId: number,
    reference: string | undefined,
    originalReference: string,
    serviceUnreachable: boolean,
    trx: TrxToken
  ): Promise<AbortActionResult> {
    if (tx.noSendExpiryState === 'preparing' || tx.noSendExpiryState === 'unsigned') {
      if (!(await this.compareAndSetNoSendExpiryState(tx.transactionId, tx.noSendExpiryState, 'cancelled', trx))) {
        throw new WERR_INVALID_OPERATION('BRC-177 action changed while it was being aborted')
      }
    }
    await this.updateTransactionStatus('failed', tx.transactionId, userId, reference, trx)
    if (tx.txid != null && tx.txid !== '') {
      const req = await EntityProvenTxReq.fromStorageTxid(this, tx.txid, trx)
      if (req != null) {
        req.addHistoryNote(
          serviceUnreachable
            ? { what: 'abortAction-offline-fallback', reference: originalReference }
            : { what: 'abortAction', reference: originalReference }
        )
        req.status = 'invalid'
        await req.updateStorageDynamicProperties(this, trx)
      }
    }
    return { aborted: true }
  }

  async abortAction(auth: AuthId, args: AbortActionArgs): Promise<AbortActionResult> {
    if (auth.userId == null) throw new WERR_INVALID_PARAMETER('auth.userId', 'valid')

    // Preserve the established BRC-177 policy error before general role
    // admission. This read grants nothing; actual mutation still uses the
    // captured database epoch and revalidates the row in its SQL writer.
    if (auth.isActive !== true) {
      const initial = await this.findAbortableTransaction(auth.userId, args)
      if (initial.tx.noSendExpiryState != null)
        throw new WERR_NOT_ACTIVE('BRC-177 requires the active storage provider')
    }
    const write = await this.activeWriteTransaction(auth)
    const userId = auth.userId
    let r: AbortActionStorageResult | undefined
    let chainUnanswered = false
    for (let attempt = 0; attempt < 2; attempt++) {
      // IndexedDB write transactions can auto-commit while awaiting non-database
      // promises. Observe the chain before opening the write transaction, then
      // bind the observation to the exact row and txid re-read below.
      const preflight = await this.findAbortableTransaction(userId, args)
      const chainObservation = await this.observeAbortChainProtection(preflight.tx)
      chainUnanswered = this.refuseOfflineNosendAbort && chainObservation?.serviceUnreachable === true
      r = await write.transaction(async trx => {
        const { tx, reference } = await this.findAbortableTransaction(userId, args, trx)
        if (tx.noSendExpiryState != null && auth.isActive !== true) {
          throw new WERR_NOT_ACTIVE('BRC-177 requires the active storage provider')
        }
        if (
          tx.noSendExpiryMode === 'never' &&
          brc177NoSendExpiryStateRank(tx.noSendExpiryState) >= brc177NoSendExpiryStateRank('signed')
        ) {
          throw new WERR_INVALID_OPERATION('A released BRC-177 never action is permanently sent and cannot be aborted')
        }
        if (tx.noSendExpiryState === 'signed') {
          // A released BRC-177 transaction must never be invalidated locally: the
          // recipient may be broadcasting it at this instant. Make it due and let
          // the lifecycle's positive chain/UTXO checks arbitrate the race.
          if (!(await this.compareAndSetNoSendExpiryState(tx.transactionId, 'signed', 'revocation-requested', trx))) {
            throw new WERR_INVALID_OPERATION('BRC-177 action changed while early revocation was requested')
          }
          const req = tx.txid == null ? undefined : await EntityProvenTxReq.fromStorageTxid(this, tx.txid, trx)
          if (req != null) {
            req.addHistoryNote({ what: 'brc177-early-abort-reclaim-requested', reference: args.reference })
            await req.updateStorageDynamicProperties(this, trx)
          }
          return {
            __abortAction: 'brc177-reclaim-requested' as const,
            transactionId: tx.transactionId
          }
        }
        if (tx.noSendExpiryState === 'revocation-requested') {
          return {
            __abortAction: 'brc177-reclaim-requested' as const,
            transactionId: tx.transactionId
          }
        }
        if (tx.noSendExpiryState === 'reclaiming' || tx.noSendExpiryState === 'reclaimed') {
          return { __abortAction: 'brc177-reclaim-in-progress' as const }
        }
        if (tx.noSendExpiryState === 'cancelled') {
          return { __abortAction: 'brc177-cancelled' as const }
        }
        if (
          tx.noSendExpiryState === 'broadcast' ||
          tx.noSendExpiryState === 'target-won' ||
          tx.noSendExpiryState === 'conflicted'
        ) {
          return { __abortAction: 'brc177-target-protected' as const }
        }
        // A missing post reply cannot establish that a signed transaction
        // never left this wallet. Keep its original request and reservations.
        if (isSignedPending(tx)) {
          const request = await EntityProvenTxReq.fromStorageTxid(this, tx.txid!, trx)
          if (!isUnclaimedQueueEntry(tx, request)) return { aborted: false }
        }
        // Chain-status protection for signed nosend txs.
        //
        // Background: a nosend tx (created via createAction({noSend:true}))
        // can be externally broadcast by the caller and reach 'mined' or
        // mempool-'known' status before any internalizeAction or Monitor
        // cycle has retired its 'nosend' status in storage. If abortAction
        // is invoked on it in that window, the destructive transitions
        // below (transactions.status='failed' + proven_tx_reqs.status='invalid')
        // orphan every output the tx produced — including auto-fund change
        // outputs the wallet itself emitted — because listOutputs filters
        // them out of the spendable set on parent-tx 'failed' status.
        //
        // Protection: if the tx has a txid AND status is 'nosend', ask
        // the network whether it already knows about the tx before
        // invalidating. getStatusForTxids returns 'mined' | 'known' |
        // 'unknown' per StatusForTxidResult (WalletServices.interfaces.ts).
        // Refuse the abort for 'mined' OR 'known' — a tx that's broadcast
        // and propagating in mempool returns 'known' (depth===0) and
        // protecting it avoids orphaning during the propagation window.
        //
        // Service-unreachable handling: proceed with abort, unless the host
        // set refuseOfflineNosendAbort, which asks the caller to retry. Refusal is
        // reserved for positive on-chain confirmation. When the network
        // confirmation pathway is itself unavailable (services throw or
        // gracefully return r.status !== 'success'), confirmation is not
        // possible — and per the BRC-100 contract callers retain the
        // ability to abort offline. The fallback writes a forensic
        // history note ('abortAction-offline-fallback') so an operator
        // can grep for aborts that proceeded under uncertainty. This
        // hole can never be 100% closed against externally-broadcast
        // chain-confirmed txs while offline; the audit trail makes it
        // recoverable.
        if (tx.txid != null && tx.txid !== '' && tx.status === 'nosend' && tx.noSendExpiryState == null) {
          if (
            chainObservation == null ||
            chainObservation.transactionId !== tx.transactionId ||
            chainObservation.txid !== tx.txid ||
            (this.refuseOfflineNosendAbort && chainObservation.serviceUnreachable)
          ) {
            return { __abortAction: 'retry-chain-check' as const }
          }
          // A recipient sharing this provider may have claimed and posted
          // the request while the sender's own row still reads nosend.
          const req = await EntityProvenTxReq.fromStorageTxid(this, tx.txid, trx)
          if (!isUnsubmittedNoSend(req)) return { aborted: false }
          if (chainObservation.chainStatus === 'mined' || chainObservation.chainStatus === 'known') {
            if (req != null) {
              req.addHistoryNote({
                what: 'abortAction-skipped-onchain',
                reference: args.reference,
                chainStatus: chainObservation.chainStatus
              })
              await req.updateStorageDynamicProperties(this, trx)
            }
            // Commit the audit note before translating this sentinel to aborted:false.
            return { __abortAction: 'skipped-onchain' as const }
          }
        }
        return await this.invalidateAbortedTransaction(
          tx,
          userId,
          reference,
          args.reference,
          chainObservation?.serviceUnreachable ?? false,
          trx
        )
      })
      if (!('__abortAction' in r) || r.__abortAction !== 'retry-chain-check') break
    }
    if (r == null || ('__abortAction' in r && r.__abortAction === 'retry-chain-check')) {
      if (chainUnanswered) {
        throw new WERR_INVALID_OPERATION(
          'The chain service did not answer, so this signed action may already be on chain; retry abortAction when it answers'
        )
      }
      throw new WERR_INVALID_OPERATION('Action changed while its chain status was being checked; retry abortAction')
    }
    if ('__abortAction' in r) {
      if (r.__abortAction === 'brc177-reclaim-requested') {
        await processNoSendExpiryLifecycle(this).catch(() => undefined)
        const current = verifyOne(
          await this.findTransactions({
            partial: { transactionId: r.transactionId },
            noRawTx: true
          })
        )
        if (
          current.noSendExpiryState === 'broadcast' ||
          current.noSendExpiryState === 'target-won' ||
          current.noSendExpiryState === 'conflicted'
        ) {
          return { aborted: false }
        }
        return { aborted: true }
      }
      if (r.__abortAction === 'brc177-reclaim-in-progress') return { aborted: true }
      if (r.__abortAction === 'brc177-cancelled') return { aborted: true }
      if (r.__abortAction === 'brc177-target-protected') return { aborted: false }
      // Tone Engel review feedback (PR #122 comment 4444566147 item 3):
      // do not throw on chain-confirmed refusal — surface it via the
      // return value so callers can branch on it. Refusal is positive
      // chain confirmation only; service-unreachable proceeds with
      // abort and returns aborted:true with an audit-trail note.
      return { aborted: false }
    }
    return r
  }

  internalizeAction(auth: AuthId, args: InternalizeActionArgs): Promise<StorageInternalizeActionResult> {
    return awaitFromSync(() => internalizeAction(this, auth, args))
  }

  /** Explicit local profile; ordinary provider and remote methods are unchanged. */
  async internalizeBrc197Action(
    auth: AuthId,
    args: Brc197InternalizeActionArgs
  ): Promise<StorageInternalizeActionResult> {
    return await internalizeBrc197Action(this, auth, args)
  }

  /**
   * Given an array of transaction txids with current ProvenTxReq ready-to-share status,
   * lookup their ProvenTxReqApi req records.
   * For the txids with reqs and status still ready to send construct a single merged beef.
   *
   * @param txids
   * @param knownTxids
   * @param trx
   */
  async getReqsAndBeefToShareWithWorld(
    txids: string[],
    knownTxids: string[],
    trx?: TrxToken
  ): Promise<GetReqsAndBeefResult> {
    const r: GetReqsAndBeefResult = {
      beef: new Beef(),
      details: []
    }

    for (const txid of txids) {
      const d: GetReqsAndBeefDetail = {
        txid,
        // status: 'readyToSend' | 'alreadySent' | 'error' | 'unknown'
        status: 'unknown'
        // req?: TableProvenTxReq
        // proven?: TableProvenTx
        // error?: string
      }
      r.details.push(d)
      try {
        d.proven = verifyOneOrNone(await this.findProvenTxs({ partial: { txid }, trx }))
        if (d.proven != null) {
          d.status = 'alreadySent'
          continue
        }

        d.req = verifyOneOrNone(await this.findProvenTxReqs({ partial: { txid }, trx }))
        if (d.req == null) {
          d.status = 'error'
          d.error = `ERR_UNKNOWN_TXID: ${txid} was not found.`
        } else {
          classifyReqStatus(d, d.req)
        }

        if (d.status === 'readyToSend') {
          await this.mergeReqToBeefToShareExternally(d.req as TableProvenTxReq, r.beef, knownTxids, trx)
        }
      } catch (error_: unknown) {
        const e = WalletError.fromUnknown(error_)
        d.status = 'error'
        d.error = `${e.name}: ${e.message}`
      }
    }
    return r
  }

  async mergeReqToBeefToShareExternally(
    req: TableProvenTxReq,
    mergeToBeef: Beef,
    knownTxids: string[],
    trx?: TrxToken
  ): Promise<void> {
    const { rawTx, inputBEEF: beef } = req
    if (rawTx == null || beef == null) throw new WERR_INTERNAL('req rawTx and beef must be valid.')
    mergeToBeef.mergeRawTx(asArray(rawTx))
    mergeToBeef.mergeBeef(asArray(beef))
    await mergeInputsIntoBeef(asArray(rawTx), mergeToBeef, knownTxids, trx, (txid, beef, _trust, knownTxids, trx) =>
      awaitVoidFromSync(() => this.getValidBeefForKnownTxid(txid, beef, undefined, knownTxids, trx))
    )
  }

  /**
   * Checks if txid is a known valid ProvenTx and returns it if found.
   * Next checks if txid is a current ProvenTxReq and returns that if found.
   * If `newReq` is provided and an existing ProvenTxReq isn't found,
   * use `newReq` to create a new ProvenTxReq.
   *
   * This is safe "findOrInsert" operation using retry if unique index constraint
   * is violated by a race condition insert.
   *
   * @param txid
   * @param newReq
   * @param trx
   * @returns
   */
  private async upsertProvenTxReq(
    txid: string,
    newReq: TableProvenTxReq | undefined,
    trx: TrxToken | undefined
  ): Promise<TableProvenTxReq | undefined> {
    const existing = verifyOneOrNone(await this.findProvenTxReqs({ partial: { txid }, trx }))
    if (existing == null && newReq == null) return undefined
    if (existing == null) {
      await this.insertProvenTxReq(newReq as TableProvenTxReq, trx)
      return newReq
    }
    if (newReq != null) {
      const req1 = new EntityProvenTxReq(existing)
      req1.mergeHistory(newReq, undefined, true)
      req1.mergeNotifyTransactionIds(newReq)
      await req1.updateStorageDynamicProperties(this, trx)
    }
    return existing
  }

  async getProvenOrReq(txid: string, newReq?: TableProvenTxReq, trx?: TrxToken): Promise<StorageProvenOrReq> {
    if (newReq != null && txid !== newReq.txid) throw new WERR_INVALID_PARAMETER('newReq', 'same txid')

    const r: StorageProvenOrReq = { proven: undefined, req: undefined }

    r.proven = verifyOneOrNone(await this.findProvenTxs({ partial: { txid }, trx }))
    if (r.proven != null) return r

    for (let retry = 0; ; retry++) {
      try {
        r.req = await this.upsertProvenTxReq(txid, newReq, trx)
        break
      } catch (error_: unknown) {
        if (retry > 0) throw error_
      }
    }

    return r
  }

  async updateTransactionsStatus(transactionIds: number[], status: TransactionStatus, trx?: TrxToken): Promise<void> {
    await this.transaction(async trx => {
      for (const id of transactionIds) {
        await this.updateTransactionStatus(status, id, undefined, undefined, trx)
      }
    }, trx)
  }

  private async releaseInputsAllocatedToFailedTransaction(tx: TableTransaction, trx?: TrxToken): Promise<void> {
    const t = new EntityTransaction(tx)
    const inputs = await t.getInputs(this, trx)
    const reserved = inputs.filter(input => input.spentBy === tx.transactionId)
    await runInSeries(reserved, input =>
      this.updateOutput(verifyId(input.outputId), { spendable: true, spentBy: undefined }, trx)
    )
  }

  /** @internal The caller owns this wallet's active writer for the failed action. */
  async retireAbandonedProofRequest(tx: TableTransaction, trx: TrxToken, existing?: EntityProvenTxReq): Promise<void> {
    if (!tx.txid || !tx.isOutgoing) return
    const req = existing ?? (await EntityProvenTxReq.fromStorageTxid(this, tx.txid, trx))
    if (req?.status !== 'unprocessed' || req.wasBroadcast || req.provenTxId != null) return
    // A lost response can leave the request unprocessed after submission.
    // Historical cleanup requires affirmative evidence of local retirement.
    if (req.submissionAttempted || req.batch != null || req.rebroadcastAttempts > 0) return
    if (tx.status === 'failed' && !req.history.notes?.some(note => note.what === 'failedActionBeforeBroadcast')) return
    const listeners = req.notify.transactionIds ?? []
    // A request is shared by txid across profiles. Only retire a request
    // bound solely to this failed action. A peer's request remains live.
    if (listeners.length !== 1 || listeners[0] !== tx.transactionId) return
    const transactions = await this.findTransactions({
      partial: { txid: tx.txid },
      noRawTx: true,
      paged: { limit: 2 },
      trx
    })
    if (
      transactions.length !== 1 ||
      transactions[0].transactionId !== tx.transactionId ||
      (await this.countProvenTxs({ partial: { txid: tx.txid }, trx })) > 0
    )
      return
    req.status = 'invalid'
    req.addHistoryNote({ what: 'failedActionBeforeBroadcast' })
    await req.updateStorageDynamicProperties(this, trx)
  }

  private async markFailedTransactionOutputsNotSpendable(tx: TableTransaction, trx?: TrxToken): Promise<void> {
    const outputs = await this.findOutputs({
      partial: { transactionId: verifyId(tx.transactionId) },
      trx
    })
    for (const output of outputs) {
      if (!output.spendable && output.spentBy == null) continue
      await this.updateOutput(verifyId(output.outputId), { spendable: false, spentBy: undefined }, trx)
    }
  }

  private async protectNoSendExpiryReclaimInputOnFailure(tx: TableTransaction, trx?: TrxToken): Promise<boolean> {
    if (tx.txid == null) return false
    const target = verifyOneOrNone(
      await this.findTransactions({
        partial: { userId: tx.userId, noSendExpiryReclaimTxid: tx.txid },
        noRawTx: true,
        trx
      })
    )
    if (target == null) return false

    // Generic failed-transaction cleanup releases inputs for reuse. A reclaim
    // is different: the signed target may still be outside the wallet, so its
    // anchor remains quarantined even when a processor rejects this reclaim.
    // Keep the race lifecycle intact because a prior submission can still be
    // proven later; a rejection response is not chain finality.
    return true
  }

  /**
   * For all `status` values besides 'failed', just updates the transaction records status property.
   *
   * For 'status' of 'failed', attempts to make outputs previously allocated as inputs to this transaction usable again
   * and makes outputs generated by this transaction non-spendable.
   *
   * @param status
   * @param transactionId
   * @param userId
   * @param reference
   * @param trx
   */
  async updateTransactionStatus(
    status: TransactionStatus,
    transactionId?: number,
    userId?: number,
    reference?: string,
    trx?: TrxToken
  ): Promise<void> {
    if (transactionId == null && !(userId != null && reference != null && reference !== '')) {
      throw new WERR_MISSING_PARAMETER('either transactionId or userId and reference')
    }

    await this.transaction(async trx => {
      const where: Partial<TableTransaction> = {}
      if (transactionId != null) where.transactionId = transactionId
      if (userId != null) where.userId = userId
      if (reference != null && reference !== '') where.reference = reference

      const tx = verifyOne(await this.findTransactions({ partial: where, noRawTx: true, trx }))

      // if (tx.status === status)
      // no change required. Assume inputs and outputs spendable and spentBy are valid for status.
      // return

      // Once completed, this method cannot be used to "uncomplete" transaction.
      if ((status !== 'completed' && tx.status === 'completed') || tx.provenTxId != null) {
        throw new WERR_INVALID_OPERATION('The status of a "completed" transaction cannot be changed.')
      }
      // It is not possible to un-fail a transaction. Information is lost and not recoverable.
      if (status !== 'failed' && tx.status === 'failed') {
        throw new WERR_INVALID_OPERATION('A "failed" transaction may not be un-failed by this method.')
      }

      switch (status) {
        case 'failed':
          if (!(await this.protectNoSendExpiryReclaimInputOnFailure(tx, trx))) {
            await this.releaseInputsAllocatedToFailedTransaction(tx, trx)
          }
          await this.markFailedTransactionOutputsNotSpendable(tx, trx)
          await this.retireAbandonedProofRequest(tx, trx)
          break
        case 'nosend':
        case 'unsigned':
        case 'unprocessed':
        case 'sending':
        case 'unproven':
        case 'completed':
          break
        default:
          throw new WERR_INVALID_PARAMETER('status', `not be ${status}`)
      }

      await this.updateTransaction(tx.transactionId, { status }, trx)
    }, trx)
  }

  async createAction(auth: AuthId, args: ValidCreateActionArgs): Promise<StorageCreateActionResult> {
    if (auth.userId == null) throw new WERR_UNAUTHORIZED()
    // BRC-177 actions are created only through prepareNoSendExpiry and activateNoSendExpiry.
    if ((args as Brc177ValidCreateActionArgs).brc177 != null) {
      throw new WERR_INVALID_PARAMETER('args', 'without BRC-177 metadata')
    }
    if (this.supportsActionBatchPersistence() && this.requiresActionBatchCleanupBeforeCreateAction()) {
      await cleanupExpiredActionBatches(this)
    }
    return await createAction(this, auth, args)
  }

  processAction(auth: AuthId, args: StorageProcessActionArgs): Promise<StorageProcessActionResults> {
    return awaitFromSync(() => {
      if (auth.userId == null) throw new WERR_UNAUTHORIZED()
      return processAction(this, auth, args)
    })
  }

  /** Custom providers may opt into atomic canonical-proof repair; default is no mutation. */
  compareAndSetProvenTxProof(_expected: TableProvenTx, _replacement: TableProvenTx, _trx?: TrxToken): Promise<boolean> {
    return Promise.resolve(false)
  }

  attemptToPostReqsToNetwork(
    reqs: EntityProvenTxReq[],
    trx?: TrxToken,
    logger?: WalletLoggerInterface,
    capturedWrites?: StorageReqWrite
  ): Promise<PostReqsToNetworkResult> {
    return awaitFromSync(() => attemptToPostReqsToNetwork(this, reqs, trx, logger, capturedWrites))
  }

  listCertificates(auth: AuthId, args: ValidListCertificatesArgs): Promise<ListCertificatesResult> {
    return awaitFromSync(() => listCertificates(this, auth, args))
  }

  async verifyKnownValidTransaction(txid: string, trx?: TrxToken): Promise<boolean> {
    const { proven, rawTx } = await this.getProvenOrRawTx(txid, trx)
    return proven !== undefined || rawTx !== undefined
  }

  /**
   * Pulls data from storage to build a valid beef for a txid.
   *
   * Optionally merges the data into an existing beef.
   * Optionally requires a minimum number of proof levels.
   *
   * @param txid
   * @param mergeToBeef
   * @param trustSelf
   * @param knownTxids
   * @param trx
   * @param requiredLevels
   * @returns
   */
  getValidBeefForKnownTxid(
    txid: string,
    mergeToBeef?: Beef,
    trustSelf?: TrustSelf,
    knownTxids?: string[],
    trx?: TrxToken,
    requiredLevels?: number
  ): Promise<Beef> {
    return mapAwaitFromSync(
      () => this.getValidBeefForTxid(txid, mergeToBeef, trustSelf, knownTxids, trx, requiredLevels),
      beef => {
        if (beef == null) throw new WERR_INVALID_PARAMETER('txid', `known to storage. ${txid} is not known.`)
        return beef
      }
    )
  }

  /**
   * Handles the proven-tx branch of getValidBeefForTxid.
   *
   * Returns the beef if the proof was merged and we can stop, or `undefined` to
   * signal that the caller should fall through to the rawTx path.  May also
   * populate `r.rawTx` so the rawTx path can proceed without re-fetching.
   */
  private async handleProvenTxBranch(
    txid: string,
    r: ProvenOrRawTx,
    beef: Beef,
    trustSelf: TrustSelf | undefined,
    requiredLevels: number | undefined,
    chainTracker: ChainTracker | undefined,
    skipInvalidProofs: boolean | undefined
  ): Promise<Beef | undefined> {
    const proven = r.proven
    if (proven == null) return undefined
    if ((requiredLevels ?? 0) > 0) {
      // Need more levels — caller should proceed via rawTx path
      r.rawTx = proven.rawTx
      return undefined
    }
    if (trustSelf === 'known') {
      beef.mergeTxidOnly(txid)
      return beef
    }
    const mp = new EntityProvenTx(proven).getMerklePath()
    if (chainTracker != null) {
      const root = mp.computeRoot()
      const isValid = await chainTracker.isValidRootForHeight(root, proven.height)
      if (isValid !== true) {
        if (skipInvalidProofs !== true) throw new WERR_INVALID_MERKLE_ROOT(proven.blockHash, proven.height, root, txid)
        // Proof is currently invalid — recurse deeper via rawTx path
        r.rawTx = proven.rawTx
        r.proven = undefined
        return undefined
      }
    }
    // Proof is good — merge and return
    beef.mergeRawTx(proven.rawTx)
    beef.mergeBump(mp)
    return beef
  }

  async getValidBeefForTxid(
    ...[txid, mergeToBeef, trustSelf, knownTxids, trx, requiredLevels, chainTracker, skipInvalidProofs]: [
      txid: string,
      mergeToBeef?: Beef,
      trustSelf?: TrustSelf,
      knownTxids?: string[],
      trx?: TrxToken,
      requiredLevels?: number,
      chainTracker?: ChainTracker,
      skipInvalidProofs?: boolean
    ]
  ): Promise<Beef | undefined> {
    const beef = mergeToBeef ?? new Beef()
    const r = await this.getProvenOrRawTx(txid, trx)

    // --- proven-tx path ---
    if (r.proven != null) {
      const result = await this.handleProvenTxBranch(
        txid,
        r,
        beef,
        trustSelf,
        requiredLevels,
        chainTracker,
        skipInvalidProofs
      )
      if (result != null || r.rawTx == null) return result
    }

    // --- rawTx path ---
    if (r.rawTx == null) return undefined

    if (trustSelf === 'known') {
      beef.mergeTxidOnly(txid)
    } else {
      beef.mergeRawTx(r.rawTx)
      if (r.inputBEEF != null) beef.mergeBeef(r.inputBEEF)
      if ((requiredLevels ?? 0) > 0) requiredLevels = (requiredLevels as number) - 1
      await mergeInputBeefs(
        r.rawTx,
        beef,
        trustSelf,
        knownTxids,
        trx,
        requiredLevels,
        (sourceTXID, beef, trustSelf, knownTxids, trx, requiredLevels) =>
          awaitVoidFromSync(() =>
            this.getValidBeefForKnownTxid(sourceTXID, beef, trustSelf, knownTxids, trx, requiredLevels)
          )
      )
    }
    return beef
  }

  getBeefForTransaction(txid: string, options: StorageGetBeefOptions): Promise<Beef> {
    return mapAwaitFromSync(
      () => getBeefForTransaction(this, txid, options),
      beef => {
        return beef
      }
    )
  }

  getBeefForTransactions(txids: string[], options: StorageGetBeefOptions): Promise<Beef> {
    return awaitFromSync(() => getBeefForTransactions(this, txids, options))
  }

  async findMonitorEventById(id: number, trx?: TrxToken): Promise<TableMonitorEvent | undefined> {
    return verifyOneOrNone(await this.findMonitorEvents({ partial: { id }, trx }))
  }

  /** @internal Read newest first. Older providers use their existing local monitor records. */
  async loadMonitorCheckpoint(event: string): Promise<string[]> {
    return (await this.findMonitorEvents({ partial: { event }, orderDescending: true, paged: { limit: 5 } })).flatMap(
      row => (row.details == null ? [] : [row.details])
    )
  }

  /** @internal A checkpoint replaces its previous value on every successful commit. */
  async saveMonitorCheckpoint(event: string, details: string): Promise<void> {
    await this.transaction(async trx => {
      const [previous] = await this.findMonitorEvents({
        partial: { event },
        orderDescending: true,
        paged: { limit: 1 },
        trx
      })
      const now = new Date()
      if (previous == null) {
        await this.insertMonitorEvent({ id: 0, event, details, created_at: now, updated_at: now }, trx)
      } else if ((await this.updateMonitorEvent(previous.id, { details, updated_at: now }, trx)) !== 1) {
        throw new WERR_INTERNAL('Monitor checkpoint disappeared before update')
      }
    })
  }

  async relinquishCertificate(auth: AuthId, args: RelinquishCertificateArgs): Promise<number> {
    // Validate an existing reference, including historical types; acquisition remains strict.
    const write =
      typeof this.activeWriteTransaction === 'function' ? await this.activeWriteTransaction(auth) : undefined
    const vargs = validateRelinquishCertificateArgs(args)
    const cert = verifyOne(
      await this.findCertificates({
        partial: {
          userId: auth.userId,
          certifier: vargs.certifier,
          serialNumber: vargs.serialNumber,
          type: vargs.type
        }
      })
    )
    if (write == null) return await this.updateCertificate(cert.certificateId, { isDeleted: true })
    return await write.transaction(trx =>
      awaitFromSync(() =>
        this.updateCertificate(
          cert.certificateId,
          {
            isDeleted: true
          },
          trx
        )
      )
    )
  }

  async relinquishOutput(auth: AuthId, args: RelinquishOutputArgs): Promise<number> {
    const write = await this.activeWriteTransaction(auth)
    const vargs = validateRelinquishOutputArgs(args)
    const { txid, vout } = parseWalletOutpoint(vargs.output)
    return await write.transaction(async trx => {
      // Keep existing "not found" behavior for a missing output.
      const output = verifyOne(await this.findOutputs({ partial: { userId: auth.userId, txid, vout }, trx }))
      // Confirm the output actually belongs to the caller-claimed basket before
      // clearing it. Without this, any caller that names an arbitrary basket it
      // happens to hold basket-removal permission for could relinquish (and
      // thereby free for reuse/spend by whichever app claims the output next)
      // an output belonging to a different basket entirely, by outpoint alone.
      const basket = verifyOneOrNone(
        await this.findOutputBaskets({ partial: { userId: auth.userId, name: vargs.basket }, trx })
      )
      if (basket == null || output.basketId == null || output.basketId !== basket.basketId) {
        throw new WERR_INVALID_PARAMETER('basket', `the basket currently containing output ${vargs.output}`)
      }
      if (isProofHeldChange(output))
        throw new WERR_INVALID_OPERATION('Wallet change awaiting canonical evidence cannot be relinquished.')
      return await this.updateOutput(output.outputId, { basketId: undefined }, trx)
    })
  }

  protected async prepareSyncProofs(chunk: SyncChunk): Promise<Map<string, TableProvenTx>> {
    const expected = new Map<string, TableProvenTx>()
    // Canonicalize before text-key lookup in every sync mode. Direct
    // backup/conflict sync retains its established trust for new proof rows,
    // but may replace an existing global proof only after active-chain
    // validation. RPC validates every proof before reaching this method.
    const incomingProofs = chunk.provenTxs ?? []
    for (const proof of incomingProofs) canonicalizeSyncProofIdentifiers(proof)
    if (incomingProofs.length > 0) {
      const existingProofs = await findProofRecords(
        this,
        incomingProofs.map(proof => proof.txid)
      )
      const existingByTxid = new Map(existingProofs.map(proof => [proof.txid.toLowerCase(), proof]))
      await mapProofWork(incomingProofs, async proof => {
        const existing = existingByTxid.get(proof.txid)
        if (existing == null) markSyncProofInsertOnly(proof)
        else if (!sameSyncProof(existing, proof)) {
          await validateSyncProof(this, proof)
          markSyncProofReconciled(proof)
          expected.set(proof.txid, existing)
        }
      })
    }

    return expected
  }

  /** Local-only preparation: detach and validate proof I/O before taking manager write ownership. */
  async prepareSyncChunk(
    args: RequestSyncChunkArgs,
    chunk: SyncChunk
  ): Promise<(trx?: TrxToken) => Promise<ProcessSyncChunkResult>> {
    const snapshot = snapshotSyncPage(args, chunk)
    const expected = await this.prepareSyncProofs(snapshot.chunk)
    let consumed = false
    return trx =>
      awaitFromSync(() => {
        if (consumed)
          throw new WERR_INVALID_OPERATION('Prepared sync page already consumed; resume from its durable checkpoint.')
        consumed = true
        return this.commitSyncChunk(snapshot.args, snapshot.chunk, expected, trx)
      })
  }

  async processSyncChunk(args: RequestSyncChunkArgs, chunk: SyncChunk): Promise<ProcessSyncChunkResult> {
    return await this.commitSyncChunk(args, chunk, await this.prepareSyncProofs(chunk))
  }

  private commitSyncChunk(
    args: RequestSyncChunkArgs,
    chunk: SyncChunk,
    expected: Map<string, TableProvenTx>,
    transaction?: TrxToken
  ): Promise<ProcessSyncChunkResult> {
    return awaitFromSync(() => {
      // A sync page may contain hundreds of related entities. Keep their lookups,
      // inserts, ID remapping, and sync-state checkpoint in one transaction. This
      // avoids a transaction startup/commit for every record (especially costly
      // in IndexedDB) and makes the page checkpoint atomic with its data changes.
      return this.transaction(async trx => {
        await this.assertFinancialDataWriteAdmission(args.identityKey, args.fromStorageIdentityKey, trx)
        // Serial sorted reads retain deterministic lock ordering on the shared transaction.
        await runInSeries(
          [...expected.values()].sort((left, right) => left.txid.localeCompare(right.txid)),
          async previous => {
            const current = verifyOneOrNone(await this.findProvenTxs({ partial: { txid: previous.txid }, trx }))
            if (current == null || !sameSyncProof(current, previous)) {
              throw new WERR_INVALID_OPERATION(
                'Proof changed during sync preparation; resume from the durable checkpoint.'
              )
            }
          }
        )
        const user = verifyTruthy(
          verifyOneOrNone(await this.findUsers({ partial: { identityKey: args.identityKey }, trx }))
        )
        const ss = new EntitySyncState(
          verifyOne(
            await this.findSyncStates({
              partial:
                args.syncStateId == null
                  ? {
                      storageIdentityKey: args.fromStorageIdentityKey,
                      userId: user.userId
                    }
                  : {
                      syncStateId: args.syncStateId,
                      storageIdentityKey: args.fromStorageIdentityKey,
                      userId: user.userId
                    },
              trx
            })
          )
        )
        if (args.requireMatchingCheckpoint === true) {
          const checkpoint = ss.makeSyncCheckpoint()
          const sameSince =
            (checkpoint.since == null ? undefined : new Date(checkpoint.since).getTime()) ===
            (args.since == null ? undefined : new Date(args.since).getTime())
          if (
            !sameSince ||
            checkpoint.offsets.length !== args.offsets.length ||
            checkpoint.offsets.some(
              (entry, index) => entry.name !== args.offsets[index]?.name || entry.offset !== args.offsets[index]?.offset
            )
          ) {
            throw new WERR_INVALID_OPERATION(
              'Wallet sync checkpoint changed; resume from its durable state before retrying'
            )
          }
        }
        const result = await ss.processSyncChunk(this, args, chunk, trx)
        return args.includeNextCheckpoint === true ? { ...result, nextCheckpoint: ss.makeSyncCheckpoint() } : result
      }, transaction)
    })
  }

  /**
   * Handles storage changes when a valid MerklePath and mined block header are found for a ProvenTxReq txid.
   *
   * Performs the following storage updates (typically):
   * 1. Lookup the exising `ProvenTxReq` record for its rawTx
   * 2. Insert a new ProvenTx record using properties from `args` and rawTx, yielding a new provenTxId
   * 3. Update ProvenTxReq record with status 'completed' and new provenTxId value (and history of status changed)
   * 4. Unpack notify transactionIds from req and update each transaction's status to 'completed', provenTxId value.
   * 5. Update ProvenTxReq history again to record that transactions have been notified.
   * 6. Return results...
   *
   * Alterations of "typically" to handle:
   */
  async updateProvenTxReqWithNewProvenTx(
    args: UpdateProvenTxReqWithNewProvenTxArgs,
    validatedCandidate?: TableProvenTx,
    capturedWrites?: StorageReqWrite
  ): Promise<UpdateProvenTxReqWithNewProvenTxResult> {
    const req = await EntityProvenTxReq.fromStorageId(this, args.provenTxReqId)
    if (req.txid.toLowerCase() !== args.txid.toLowerCase()) {
      throw new WERR_INVALID_PARAMETER('args.txid', 'the transaction id of the selected proof request')
    }
    const writes = capturedWrites ?? (await StorageReqWrite.capture(this, [req.txid]))
    writes.assertProvider(this)
    await writes.assertCurrent()
    let proven: EntityProvenTx | undefined
    const applied = await writes.request(req, async (current, trx) => {
      let api: TableProvenTx
      if (current.provenTxId != null && current.provenTxId > 0) {
        api = verifyOne(await this.findProvenTxs({ partial: { txid: args.txid }, trx }))
      } else {
        const candidate = validatedCandidate ?? {
          created_at: new Date(),
          updated_at: new Date(),
          provenTxId: 0,
          txid: args.txid,
          height: args.height,
          index: args.index,
          merklePath: args.merklePath,
          rawTx: current.rawTx,
          blockHash: args.blockHash,
          merkleRoot: args.merkleRoot
        }
        api = (await this.findOrInsertProvenTx(candidate, trx)).proven
      }
      proven = new EntityProvenTx(api)
      current.status = 'completed'
      current.provenTxId = proven.provenTxId
      // Completion remains pending until all actual financial copies agree.
      current.notified = false
    })
    if (!applied || proven == null) throw new WERR_NOT_ACTIVE('Proof completion lost its captured primary profiles')
    await this.reconcileProvenTxReqTransactions(req, proven, writes)

    const r: UpdateProvenTxReqWithNewProvenTxResult = {
      status: req.status,
      history: req.apiHistory,
      provenTxId: proven.provenTxId,
      notified: req.notified,
      notify: req.apiNotify
    }
    return r
  }

  /** Authorize and validate remote proof completion before mutating shared proof state. */
  async updateProvenTxReqWithNewProvenTxAuth(
    auth: AuthId,
    args: UpdateProvenTxReqWithNewProvenTxArgs
  ): Promise<UpdateProvenTxReqWithNewProvenTxResult> {
    const write =
      typeof this.activeWriteTransaction === 'function' ? await this.activeWriteTransaction(auth) : undefined
    const userId = verifyId(auth.userId)
    const req = await EntityProvenTxReq.fromStorageId(this, args.provenTxReqId)
    if (req.txid.toLowerCase() !== args.txid.toLowerCase()) {
      throw new WERR_INVALID_PARAMETER('args.txid', 'the transaction id of the selected proof request')
    }
    const ownedTransactions = await this.countTransactions({
      partial: { userId, txid: req.txid }
    })
    if (ownedTransactions === 0) {
      throw new WERR_UNAUTHORIZED('The proof request does not belong to the authenticated wallet.')
    }
    const candidate: TableProvenTx = {
      created_at: new Date(),
      updated_at: new Date(),
      provenTxId: 0,
      txid: args.txid,
      height: args.height,
      index: args.index,
      merklePath: args.merklePath,
      rawTx: req.rawTx,
      blockHash: args.blockHash,
      merkleRoot: args.merkleRoot
    }
    const writes = write == null ? undefined : await StorageReqWrite.capture(this, [req.txid], { userId, write })
    await validateSyncProof(this, candidate)
    return await this.updateProvenTxReqWithNewProvenTx(args, candidate, writes)
  }

  /**
   * Reconcile completed proof requests whose transaction fan-out previously
   * failed or whose durable notification state drifted.
   *
   * This is called by TaskReviewStatus so a completed request with
   * `notified = false` is retried and can become eligible for normal purge.
   */
  async reconcileCompletedProvenTxReqs(
    admission?: StorageWriterAdmission,
    page?: { after: number; limit: number; deadline: number }
  ): Promise<{ log: string; after?: number; complete?: boolean }> {
    let log = ''
    let after = page?.after ?? 0
    let processed = 0
    for await (const reqApi of this.completedProofRequests(after)) {
      if (page != null && (processed >= page.limit || (processed > 0 && performance.now() >= page.deadline)))
        return { log, after, complete: false }
      after = reqApi.provenTxReqId
      processed++
      const req = new EntityProvenTxReq(reqApi)
      if (req.provenTxId == null || req.provenTxId <= 0) {
        log += `completed req ${req.id} cannot reconcile without provenTxId\n`
        continue
      }

      const provenApi = verifyOneOrNone(
        await this.findProvenTxs({
          partial: { provenTxId: req.provenTxId }
        })
      )
      if (provenApi == null) {
        log += `completed req ${req.id} cannot reconcile missing provenTx ${req.provenTxId}\n`
        continue
      }

      const writes = await StorageReqWrite.capture(this, [req.txid], undefined, admission)
      await this.reconcileProvenTxReqTransactions(req, new EntityProvenTx(provenApi), writes)
      if (req.notified) log += `completed req ${req.id} transaction notifications reconciled\n`
    }

    return page == null ? { log } : { log, after, complete: true }
  }

  /** Older providers keep their existing serialized scan. SQL providers can
   * override with a metadata keyset, hydrating one bounded request at a time. */
  protected async *completedProofRequests(after = 0): AsyncIterable<TableProvenTxReq> {
    for (const req of await this.findProvenTxReqs({ partial: { status: 'completed', notified: false } }))
      if (req.provenTxReqId > after) yield req
  }

  reviewConfirmedSpendPage(
    _after: number,
    _tipHeight: number,
    _admission?: StorageWriterAdmission,
    _partial?: ConfirmedSpendCursor,
    _limit?: number
  ): Promise<ConfirmedSpendPage | undefined> {
    return Promise.resolve(undefined)
  }

  /** An indexed store can page known wallet outputs for an explicitly configured exact-outpoint source. */
  reviewExternalSpendPage?(after: number, tipHeight: number, admission: StorageWriterAdmission): Promise<number>

  /** Undefined means external reconciliation is unavailable. A zero cursor alone cannot convey that. */
  reviewExternalSpendBatch?(
    after: number,
    tipHeight: number,
    admission: StorageWriterAdmission,
    through?: number
  ): Promise<ExternalSpendPage | undefined>

  reviewConfirmedSpendRecoveries(
    _after: number,
    _admission?: StorageWriterAdmission,
    _legacyAfter?: number | null
  ): Promise<ConfirmedSpendRecoveryPage | undefined> {
    return Promise.resolve(undefined)
  }

  /** Providers with indexed financial scopes can return a bounded repair page. */
  reviewStatusPage(
    _args: StorageStatusReviewArgs,
    _after: number
  ): Promise<{ log: string; after: number; complete: boolean; examined: number; failed: number } | undefined> {
    return Promise.resolve(undefined)
  }

  private async prepareProofRecoveryOutputVerdicts(
    transactions: TableTransaction[]
  ): Promise<Map<number, boolean | undefined>> {
    const verdicts = new Map<number, boolean | undefined>()
    if (transactions.length === 0) return verdicts
    const services = this.getServices()
    for (const transaction of transactions) {
      const outputs = await this.findOutputs({
        partial: {
          userId: transaction.userId,
          transactionId: transaction.transactionId
        }
      })
      for (const output of outputs) {
        const outputId = verifyId(output.outputId)
        await this.validateOutputScript(output)
        if (output.lockingScript == null) {
          verdicts.set(outputId, undefined)
          continue
        }
        const classification = await classifyOutputUtxo(services, output)
        // Proof recovery must not turn provider absence into a spent verdict.
        // Leave the output's current state unchanged when no UTXO service can
        // answer conclusively; the validated proof still repairs transaction
        // and consumed-input state.
        verdicts.set(outputId, classification.verdict === 'unknown' ? undefined : classification.verdict === 'unspent')
      }
    }
    return verdicts
  }

  private async restoreProofRecoveryInputs(
    tx: TableTransaction,
    bsvtx: Transaction,
    indent: number,
    trx: TrxToken
  ): Promise<string> {
    let log = ''
    for (const [vin, input] of bsvtx.inputs.entries()) {
      const sourceTXID = input.sourceTXID
      if (sourceTXID == null) {
        log += ' '.repeat(indent + 2) + `input ${vin} has no source transaction id\n`
        continue
      }
      const outputs = await this.findOutputs({
        partial: {
          userId: tx.userId,
          txid: sourceTXID,
          vout: input.sourceOutputIndex
        },
        trx
      })
      if (outputs.length !== 1) {
        log += ' '.repeat(indent + 2) + `input ${vin} not matched to user's outputs\n`
        continue
      }
      const output = outputs[0]
      log +=
        ' '.repeat(indent + 2) +
        `input ${vin} matched to output ${output.outputId} updated spentBy ${tx.transactionId}\n`
      await this.updateOutput(verifyId(output.outputId), { spendable: false, spentBy: tx.transactionId }, trx)
    }
    return log
  }

  private async restoreProofRecoveryOutputs(
    tx: TableTransaction,
    outputVerdicts: Map<number, boolean | undefined>,
    indent: number,
    trx: TrxToken
  ): Promise<string> {
    let log = ''
    const outputs = await this.findOutputs({
      partial: { userId: tx.userId, transactionId: tx.transactionId },
      trx
    })
    for (const output of outputs) {
      const outputId = verifyId(output.outputId)
      if (!outputVerdicts.has(outputId)) {
        throw new WERR_INTERNAL(`Output ${outputId} changed while preparing proof recovery.`)
      }
      const isUtxo = outputVerdicts.get(outputId)
      if (isUtxo == null) {
        log += ' '.repeat(indent + 2) + `output ${output.outputId} does not have a valid locking script\n`
        continue
      }
      if (isUtxo === output.spendable) {
        log += ' '.repeat(indent + 2) + `output ${output.outputId} unchanged\n`
        continue
      }
      log += ' '.repeat(indent + 2) + `output ${output.outputId} set to ${isUtxo ? 'spendable' : 'spent'}\n`
      await this.updateOutput(outputId, { spendable: isUtxo }, trx)
    }
    return log
  }

  private async restoreTransactionForProof(
    tx: TableTransaction,
    bsvtx: Transaction | undefined,
    preparedTransactionIds: Set<number>,
    outputVerdicts: Map<number, boolean | undefined>,
    indent: number,
    trx: TrxToken
  ): Promise<string> {
    if (bsvtx == null || !preparedTransactionIds.has(tx.transactionId)) {
      throw new WERR_INTERNAL(`Transaction ${tx.transactionId} changed while preparing proof recovery.`)
    }
    await this.updateTransaction(tx.transactionId, { status: 'unproven' }, trx)
    let log = ' '.repeat(indent) + `transaction ${tx.transactionId} status is now 'unproven'\n`
    log += await this.restoreProofRecoveryInputs(tx, bsvtx, indent, trx)
    log += await this.restoreProofRecoveryOutputs(tx, outputVerdicts, indent, trx)
    return log
  }

  /**
   * Restore every failed local copy of a transaction before proof completion.
   * Also heals the request's notification set from the authoritative txid
   * lookup so TaskUnFail cannot omit a local copy after notification drift.
   */
  async unfailTransactionsForProof(
    req: EntityProvenTxReq,
    indent = 0,
    requestUpdate?: Pick<TableProvenTxReqDynamics, 'status' | 'attempts'>,
    capturedWrites?: StorageReqWrite
  ): Promise<string> {
    const writes = capturedWrites ?? (await StorageReqWrite.capture(this, [req.txid]))
    writes.assertProvider(this)
    await writes.assertCurrent()
    const transactions = await this.findTransactions({ partial: { txid: req.txid }, noRawTx: true })
    const transactionsToRepair = transactions.filter(tx => requestUpdate != null || tx.status === 'failed')
    if (transactionsToRepair.length === 0 && requestUpdate == null) return ''
    const preparedTransactionIds = new Set(transactionsToRepair.map(tx => tx.transactionId))
    const bsvtx = transactionsToRepair.length ? Transaction.fromBinary(req.rawTx) : undefined
    const outputVerdicts = await this.prepareProofRecoveryOutputVerdicts(transactionsToRepair)
    const logs = await writes.forEachUser(async (userId, trx) => {
      let committedLog = ''
      const current = await this.findTransactions({ partial: { txid: req.txid, userId }, noRawTx: true, trx })
      for (const tx of current) {
        if (tx.provenTxId != null) continue
        if (requestUpdate == null && tx.status !== 'failed') continue
        committedLog += await this.restoreTransactionForProof(
          tx,
          bsvtx,
          preparedTransactionIds,
          outputVerdicts,
          indent,
          trx
        )
      }
      return committedLog
    })
    const recorded = await writes.request(req, async (current, trx) => {
      if (requestUpdate != null && current.status !== 'completed') {
        current.status = requestUpdate.status
        current.attempts = requestUpdate.attempts
      }
      const rows = await this.findTransactions({ partial: { txid: req.txid }, noRawTx: true, trx })
      for (const tx of rows) current.addNotifyTransactionId(tx.transactionId)
    })
    if (!recorded) throw new WERR_NOT_ACTIVE('Proof recovery lost its captured primary profiles')
    return logs.join('')
  }

  private async reconcileProvenTxReqTransactions(
    req: EntityProvenTxReq,
    proven: EntityProvenTx,
    capturedWrites?: StorageReqWrite
  ): Promise<void> {
    const writes = capturedWrites ?? (await StorageReqWrite.capture(this, [req.txid]))
    writes.assertProvider(this)
    for (let attempt = 0; attempt < 3; attempt++) {
      const committed = await writes.forEachUser(async (userId, trx) => {
        const notes: ReqHistoryNote[] = []
        const current = await EntityProvenTxReq.fromStorageId(this, req.id, trx)
        if (current.provenTxId !== proven.provenTxId) return { needsRepair: false, notes }
        const rows = await this.findTransactions({ partial: { txid: req.txid, userId }, noRawTx: true, trx })
        if (rows.some(tx => tx.status === 'failed')) return { needsRepair: true, notes }
        await notifyTransactionsOfProof(
          rows
            .filter(tx => tx.status !== 'completed' || tx.provenTxId !== proven.provenTxId)
            .map(tx => tx.transactionId),
          proven.provenTxId,
          note => notes.push(note),
          (id, update) => awaitVoidFromSync(() => this.updateTransaction(id, update, trx))
        )
        return { needsRepair: false, notes }
      })
      if (committed.some(value => value.needsRepair)) {
        if (attempt === 2)
          throw new WERR_INTERNAL(`Transactions for ${req.txid} repeatedly changed to failed during proof recovery.`)
        await this.unfailTransactionsForProof(req, 0, undefined, writes)
        continue
      }
      await writes.request(req, (current, trx) =>
        mapAwaitFromSync(
          () => this.findTransactions({ partial: { txid: req.txid }, noRawTx: true, trx }),
          rows => {
            for (const tx of rows) current.addNotifyTransactionId(tx.transactionId)
            for (const note of committed.flatMap(value => value.notes)) current.addHistoryNote(note)
            current.notified =
              current.provenTxId === proven.provenTxId &&
              rows.every(tx => tx.status === 'completed' && tx.provenTxId === proven.provenTxId)
          }
        )
      )
      return
    }
  }

  /**
   * @deprecated Full-store diagnostic. Review a bounded page of known outputs using getOutpointStatuses.
   * For each spendable output in the 'default' basket of each user,
   * verify that the output script, satoshis, vout and txid match that of an output
   * still in the mempool of at least one service provider.
   *
   * @returns object with invalidSpendableOutputs array. A good result is an empty array.
   */
  async confirmSpendableOutputs(): Promise<{
    invalidSpendableOutputs: TableOutput[]
  }> {
    const invalidSpendableOutputs: TableOutput[] = []
    const users = await this.findUsers({ partial: {} })
    const services = this.getServices()

    for (const { userId } of users) {
      const defaultBasket = verifyOne(await this.findOutputBaskets({ partial: { userId, name: 'default' } }))
      const outputs = await this.findOutputs({
        partial: { userId, basketId: defaultBasket.basketId, spendable: true }
      })

      for (const o of outputs) {
        if (!o.spendable) continue
        await this.validateOutputScript(o)
        const isUtxo = requireConclusiveUtxo(await classifyOutputUtxo(services, o))
        if (!isUtxo) invalidSpendableOutputs.push(o)
      }
    }
    return { invalidSpendableOutputs }
  }

  updateProvenTxReqDynamics(id: number, update: Partial<TableProvenTxReqDynamics>, trx?: TrxToken): Promise<number> {
    return awaitFromSync(() => {
      const partial: Partial<TableProvenTxReq> = {}
      if (update.updated_at != null) partial.updated_at = update.updated_at
      if (update.provenTxId != null && update.provenTxId > 0) partial.provenTxId = update.provenTxId
      if (update.status != null) partial.status = update.status
      if (Number.isInteger(update.attempts)) partial.attempts = update.attempts
      if (update.notified !== undefined) partial.notified = update.notified
      if (update.batch != null && update.batch !== '') partial.batch = update.batch
      if (update.history != null && update.history !== '') partial.history = update.history
      if (update.notify != null && update.notify !== '') partial.notify = update.notify
      if (update.wasBroadcast !== undefined) partial.wasBroadcast = update.wasBroadcast ?? false
      if (Number.isInteger(update.rebroadcastAttempts)) partial.rebroadcastAttempts = update.rebroadcastAttempts ?? 0

      return this.updateProvenTxReq(id, partial, trx)
    })
  }

  async extendOutput(
    o: TableOutput,
    includeBasket = false,
    includeTags = false,
    trx?: TrxToken
  ): Promise<TableOutputX> {
    const ox = o as TableOutputX
    if (includeBasket && ox.basketId != null && ox.basketId > 0)
      ox.basket = await this.findOutputBasketById(o.basketId as number, trx)
    if (includeTags) {
      ox.tags = await this.getTagsForOutputId(o.outputId)
    }
    return o
  }

  async validateOutputScript(o: TableOutput, trx?: TrxToken): Promise<void> {
    // without offset and length values return what we have (make no changes)
    if (
      o.scriptLength == null ||
      o.scriptLength === 0 ||
      o.scriptOffset == null ||
      o.scriptOffset === 0 ||
      o.txid == null ||
      o.txid === ''
    )
      return
    // if there is an outputScript and its length is the expected length return what we have.
    if (o.lockingScript?.length === o.scriptLength) return

    // outputScript is missing or has incorrect length...

    const script = await this.getRawTxOfKnownValidTransaction(o.txid, o.scriptOffset, o.scriptLength, trx)
    if (script == null) return
    o.lockingScript = script
  }
}

export interface StorageProviderOptions extends StorageReaderWriterOptions {
  chain: Chain
  feeModel: StorageFeeModel
  /**
   * Transactions created by this Storage can charge a fee per transaction.
   * A value of zero disables commission fees.
   */
  commissionSatoshis: number
  /**
   * If commissionSatoshis is greater than zero, must be a valid public key hex string.
   * The actual locking script for each commission will use a public key derived
   * from this key by information stored in the commissions table.
   */
  commissionPubKeyHex?: PubKeyHex
  /**
   * Optional verifier for server-side action-batch script checks. This Wallet
   * Toolbox extension leaves the BRC-100 wallet interface unchanged.
   */
  scriptVerifier?: WalletScriptVerifier
  /**
   * Maximum persisted outputs one action-batch workspace may reserve.
   * Defaults to 256; -1 disables this cumulative provider limit.
   */
  actionBatchMaxReservedOutputs?: number
  /**
   * Optional wallet-managed liquidity tuning. Values are soft shaping and
   * comparison budgets; none can prevent an otherwise fundable action. Each
   * limit accepts -1 for an explicit operator-selected unlimited mode.
   */
  managedChangePolicy?: ManagedChangePolicyOptions
  /**
   * When true, abortAction refuses to invalidate a signed nosend transaction
   * while the chain service gives no answer, and asks the caller to retry.
   * Default false: the abort proceeds offline and writes an
   * 'abortAction-offline-fallback' history note. A host that holds funds a
   * wrong abort could strand (outputs of a transaction that is in fact on
   * chain) can choose the refusal.
   */
  refuseOfflineNosendAbort?: boolean
  /** For an authenticated single outbound request, return verified locally
   * proven inputs when its stored input BEEF is empty. Disabled by default. */
  recoverMissingInputProofs?: boolean
}

export function validateStorageFeeModel(v?: StorageFeeModel): StorageFeeModel {
  const r: StorageFeeModel = {
    model: 'sat/kb',
    value: 100
  }
  if (typeof v === 'object') {
    if (v.model !== 'sat/kb') throw new WERR_INVALID_PARAMETER('StorageFeeModel.model', '"sat/kb"')
    if (typeof v.value === 'number') {
      r.value = v.value
    }
  }
  return r
}

export interface StorageAdminStats {
  requestedBy: string
  when: string
  usersDay: number
  usersWeek: number
  usersMonth: number
  usersTotal: number
  transactionsDay: number
  transactionsWeek: number
  transactionsMonth: number
  transactionsTotal: number
  txCompletedDay: number
  txCompletedWeek: number
  txCompletedMonth: number
  txCompletedTotal: number
  txFailedDay: number
  txFailedWeek: number
  txFailedMonth: number
  txFailedTotal: number
  txAbandonedDay: number
  txAbandonedWeek: number
  txAbandonedMonth: number
  txAbandonedTotal: number
  txUnprocessedDay: number
  txUnprocessedWeek: number
  txUnprocessedMonth: number
  txUnprocessedTotal: number
  txSendingDay: number
  txSendingWeek: number
  txSendingMonth: number
  txSendingTotal: number
  txUnprovenDay: number
  txUnprovenWeek: number
  txUnprovenMonth: number
  txUnprovenTotal: number
  txUnsignedDay: number
  txUnsignedWeek: number
  txUnsignedMonth: number
  txUnsignedTotal: number
  txNosendDay: number
  txNosendWeek: number
  txNosendMonth: number
  txNosendTotal: number
  txNonfinalDay: number
  txNonfinalWeek: number
  txNonfinalMonth: number
  txNonfinalTotal: number
  txUnfailDay: number
  txUnfailWeek: number
  txUnfailMonth: number
  txUnfailTotal: number
  satoshisDefaultDay: number
  satoshisDefaultWeek: number
  satoshisDefaultMonth: number
  satoshisDefaultTotal: number
  satoshisOtherDay: number
  satoshisOtherWeek: number
  satoshisOtherMonth: number
  satoshisOtherTotal: number
  basketsDay: number
  basketsWeek: number
  basketsMonth: number
  basketsTotal: number
  labelsDay: number
  labelsWeek: number
  labelsMonth: number
  labelsTotal: number
  tagsDay: number
  tagsWeek: number
  tagsMonth: number
  tagsTotal: number
}

export interface AdminStatsResult extends StorageAdminStats {
  servicesStats?: ServicesCallHistory
  monitorStats?: ServicesCallHistory
}
