import { awaitFromSync, mapAwaitFromSync } from '../../utility/promiseFromSync'
import type { StorageActiveWrite } from '../StorageActiveWrite'
import { assertNewMemberCanJoin, resolveSubmissionBatch, StorageReqWrite } from '../StorageReqWrite'
import { repairBeefProofs } from './repairBeefProofs'
import { recordFundingProofFailure } from './fundingProofReview'
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import {
  Beef,
  Transaction as BsvTransaction,
  SendWithResult,
  SendWithResultStatus,
  WalletLoggerInterface,
  TelemetrySpan
} from '@bsv/sdk'
import { aggregateActionResults } from '../../utility/aggregateResults'
import { StorageProvider } from '../StorageProvider'
import {
  AuthId,
  ReviewActionResult,
  StorageProcessActionArgs,
  StorageProcessActionResults
} from '../../sdk/WalletStorage.interfaces'
import { stampLog } from '../../utility/stampLog'
import { verifyId, verifyInteger, verifyOne, verifyOneOrNone, verifyTruthy } from '../../utility/utilityHelpers'
import { EntityProvenTxReq } from '../schema/entities/EntityProvenTxReq'
import {
  WERR_INTERNAL,
  WERR_INVALID_OPERATION,
  WERR_INVALID_PARAMETER,
  WERR_INVALID_MERKLE_ROOT,
  WERR_NOT_ACTIVE
} from '../../sdk/WERR_errors'
import { TableProvenTxReq } from '../schema/tables/TableProvenTxReq'
import { TableProvenTx } from '../schema/tables/TableProvenTx'
import { ProvenTxReqStatus, TransactionStatus } from '../../sdk/types'
import { parseTxScriptOffsets, TxScriptOffsets } from '../../utility/parseTxScriptOffsets'
import { TableTransaction } from '../schema/tables/TableTransaction'
import { TableOutput } from '../schema/tables/TableOutput'
import { TableCommission } from '../schema/tables/TableCommission'
import { asArray, asString } from '../../utility/utilityHelpers.noBuffer'
import { WalletError } from '../../sdk/WalletError'
import { classifyReqStatus } from '../storageProviderHelpers'
import { isManagedChangeOutput } from './managedChange'
import type { PreparedBeefPreparation } from './preparedBeef'
import { MAX_POST_BEEF_TXIDS, normalizePostTxids } from '../../services/validatePostBeefResult'

interface PreparedBeefWriterExtension {
  preparedBeefWritesEnabled: () => boolean
  enqueuePreparedBeef: (preparation: PreparedBeefPreparation) => boolean
}

function normalizeProcessActionArgs(args: StorageProcessActionArgs): StorageProcessActionArgs {
  for (const property of ['isNewTx', 'isSendWith', 'isNoSend', 'isDelayed'] as const) {
    if (typeof args[property] !== 'boolean') {
      throw new WERR_INVALID_PARAMETER(property, 'a boolean')
    }
  }
  const sendWith = normalizePostTxids(args.sendWith, 'sendWith', true)
  if (args.isSendWith !== sendWith.length > 0) {
    throw new WERR_INVALID_PARAMETER('isSendWith', 'match whether sendWith contains transaction IDs')
  }
  if (args.isNewTx && sendWith.length >= MAX_POST_BEEF_TXIDS) {
    throw new WERR_INVALID_PARAMETER(
      'sendWith',
      `at most ${MAX_POST_BEEF_TXIDS - 1} transaction IDs when the new transaction joins the broadcast set`
    )
  }
  if (args.isNewTx && typeof args.txid === 'string' && sendWith.includes(args.txid.toLowerCase())) {
    throw new WERR_INVALID_PARAMETER('sendWith', 'exclude the new transaction ID that storage appends')
  }
  return { ...args, sendWith }
}

export async function processAction(
  storage: StorageProvider,
  auth: AuthId,
  args: StorageProcessActionArgs
): Promise<StorageProcessActionResults> {
  args = normalizeProcessActionArgs(args)
  const write = await (typeof storage.activeWriteTransaction === 'function'
    ? storage.activeWriteTransaction(auth)
    : StorageProvider.prototype.activeWriteTransaction.call(storage, auth))
  if (!storage.telemetry.enabled) return await processActionCore(storage, auth, args, write)
  return await storage.telemetry.withSpan(
    'wallet.storage.process_action',
    {
      component: 'wallet-storage',
      carrier: args,
      attributes: {
        'action.is_new_transaction': args.isNewTx,
        'action.is_no_send': args.isNoSend,
        'action.is_delayed': args.isDelayed,
        'action.send_with_count': args.sendWith.length
      }
    },
    span =>
      mapAwaitFromSync(
        () => processActionCore(storage, auth, args, write, span),
        result => {
          span.end({ attributes: { 'action.send_result_count': result.sendWithResults?.length ?? 0 } })
          return result
        }
      )
  )
}

async function processActionCore(
  storage: StorageProvider,
  auth: AuthId,
  args: StorageProcessActionArgs,
  write: StorageActiveWrite,
  parent?: TelemetrySpan
): Promise<StorageProcessActionResults> {
  const logger = args.logger
  logger?.group('storage processAction')

  const userId = verifyId(auth.userId)
  const r: StorageProcessActionResults = {
    sendWithResults: undefined
  }

  let req: EntityProvenTxReq | undefined
  let prepareRootTxid: string | undefined
  const txidsOfReqsToShareWithWorld: string[] = [...args.sendWith]

  if (args.isNewTx) {
    const vargs = await traceProcessStep(storage, 'wallet.storage.process_action.validate', parent, () =>
      awaitFromSync(() => validateCommitNewTxToStorageArgs(storage, auth, args))
    )
    logger?.log('validated new tx updates to storage')
    if (args.sendWith.length > 0) {
      await assertSendWithAcceptsNewTx(storage, userId, args.sendWith)
    }
    const committed = await traceProcessStep(storage, 'wallet.storage.process_action.commit', parent, () =>
      awaitFromSync(() => commitNewTxToStorage(storage, userId, vargs, write))
    )
    req = committed.req
    logger?.log('committed new tx updates to storage ')
    if (!req) throw new WERR_INTERNAL()
    const preparedBeef = storage as unknown as Partial<PreparedBeefWriterExtension>
    if (
      typeof preparedBeef.preparedBeefWritesEnabled === 'function' &&
      preparedBeef.preparedBeefWritesEnabled.call(storage) &&
      vargs.outputOutputs.some(isManagedChangeOutput)
    ) {
      prepareRootTxid = req.txid
    }
    // Add the new txid to sendWith unless there are no others to send and the noSend option is set.
    if (args.isNoSend && !args.isSendWith) {
      logger?.log(`noSend txid ${req.txid}`)
    } else {
      txidsOfReqsToShareWithWorld.push(req.txid)
      logger?.log(`sending txid ${req.txid}`)
    }
  }

  const { swr, ndr } = await traceProcessStep(storage, 'wallet.storage.process_action.share', parent, () =>
    awaitFromSync(() =>
      shareReqsWithWorld(storage, userId, txidsOfReqsToShareWithWorld, args.isDelayed, undefined, logger, write)
    )
  )

  r.sendWithResults = swr
  r.notDelayedResults = ndr

  // Prepare proof material for future spends only after all foreground
  // processAction work has completed. The bounded coordinator starts later on
  // the event loop and is never awaited by this request.
  await write.assertCurrent()
  if (prepareRootTxid != null) {
    const extension = storage as unknown as Partial<PreparedBeefWriterExtension>
    if (typeof extension.enqueuePreparedBeef === 'function') {
      extension.enqueuePreparedBeef.call(storage, { userId, rootTxids: [prepareRootTxid] })
    }
  }

  logger?.groupEnd()

  return r
}

/**
 * Refuses a new transaction before it is stored when the later group check
 * would refuse it. It reads the same classification as the share step and
 * throws only where that step reaches `resolveSubmissionBatch`: every member
 * is sent or ready, and this wallet owns each ready member. Every other case
 * keeps its existing result from the share step.
 */
async function assertSendWithAcceptsNewTx(storage: StorageProvider, userId: number, txids: string[]): Promise<void> {
  const { details } = await getReqDetailsForDelayedShare(storage, txids)
  if (!details.every(detail => detail.status === 'alreadySent' || detail.status === 'readyToSend')) return
  const pending: TableProvenTxReq[] = []
  for (const detail of details) {
    if (detail.status !== 'readyToSend' || detail.req == null) continue
    const owned = await storage.findTransactions({ partial: { userId, txid: detail.txid }, noRawTx: true })
    if (owned.length === 0) return
    pending.push(detail.req)
  }
  assertNewMemberCanJoin(pending)
}

async function traceProcessStep<T>(
  storage: StorageProvider,
  name: string,
  parent: TelemetrySpan | undefined,
  callback: () => Promise<T>
): Promise<T> {
  if (parent == null) return await callback()
  return await storage.telemetry.withSpan(name, { component: 'wallet-storage', parent: parent.context }, callback)
}

export interface GetReqsAndBeefDetail {
  txid: string
  req?: TableProvenTxReq
  proven?: TableProvenTx
  status: 'readyToSend' | 'alreadySent' | 'error' | 'unknown'
  error?: string
}

export interface GetReqsAndBeefResult {
  beef: Beef
  details: GetReqsAndBeefDetail[]
  /** Internal fast path: this exact BEEF instance already passed validation. */
  verified?: boolean
}

export interface PostBeefResultForTxidApi {
  txid: string

  /**
   * 'success' - The transaction was accepted for processing
   */
  status: 'success' | 'error'

  /**
   * if true, the transaction was already known to this service. Usually treat as a success.
   *
   * Potentially stop posting to additional transaction processors.
   */
  alreadyKnown?: boolean

  blockHash?: string
  blockHeight?: number
  merklePath?: string
}

/**
 * Verifies that all the txids are known reqs with ready-to-share status.
 * Assigns a batch identifier and updates all the provenTxReqs.
 * If not isDelayed, triggers an initial attempt to broadcast the batch and returns the results.
 *
 * @param storage
 * @param userId
 * @param txids
 * @param isDelayed
 * @param r Optional. Ignores txids and allows ProvenTxReqs and merged beef to be passed in.
 */
function classifyReqDetails(
  details: GetReqsAndBeefDetail[],
  swr: SendWithResult[],
  readyToSendReqs: EntityProvenTxReq[]
): boolean {
  // `alreadySent` members do not need to be resubmitted, but every other
  // member must be ready before any ready subset may be scheduled or posted.
  // Otherwise a transient lookup failure silently partitions one atomic set.
  const complete = details.every(detail => detail.status === 'alreadySent' || detail.status === 'readyToSend')
  for (const getReq of details) {
    let status: SendWithResultStatus = 'failed'
    if (getReq.status === 'alreadySent') {
      status = 'unproven'
    } else if (getReq.status === 'readyToSend' && complete) {
      status = 'sending'
      readyToSendReqs.push(new EntityProvenTxReq(getReq.req))
    }
    swr.push({ txid: getReq.txid, status })
  }
  return complete
}

async function verifyMergedBeef(
  storage: StorageProvider,
  r: GetReqsAndBeefResult,
  readyToSendReqs: EntityProvenTxReq[],
  logger?: WalletLoggerInterface
): Promise<void> {
  if (readyToSendReqs.length === 0 || r.verified === true) return
  r.beef = await repairBeefProofs(storage, r.beef)
  const tracker = await storage.getServices().getChainTracker()
  let lastRootCheck: { height: number; root: string; result: 'pending' | 'accepted' | 'declined' } | undefined
  let beefIsValid: boolean
  try {
    beefIsValid = await r.beef.verify({
      currentHeight: async () => await tracker.currentHeight(),
      isValidRootForHeight: async (root, height) => {
        lastRootCheck = { height, root, result: 'pending' }
        const accepted = await tracker.isValidRootForHeight(root, height)
        lastRootCheck.result = accepted === true ? 'accepted' : 'declined'
        return accepted
      }
    })
  } catch (error) {
    logger?.error(`BEEF verification provider error: ${JSON.stringify(lastRootCheck ?? { stage: 'structure' })}`)
    throw error
  }
  if (!beefIsValid) {
    logger?.error(`BEEF verification declined: ${JSON.stringify(lastRootCheck ?? { stage: 'structure' })}`)
    logger?.error('Merged transaction proof graph failed validation; no broadcast attempted.')
    throw new WERR_INTERNAL('merged Beef failed validation.')
  }
  logger?.log('beef is valid')
}

async function getReqDetailsForDelayedShare(storage: StorageProvider, txids: string[]): Promise<GetReqsAndBeefResult> {
  const r: GetReqsAndBeefResult = {
    beef: new Beef(),
    details: []
  }

  for (const txid of txids) {
    const d: GetReqsAndBeefDetail = {
      txid,
      status: 'unknown'
    }
    r.details.push(d)
    try {
      d.proven = verifyOneOrNone(await storage.findProvenTxs({ partial: { txid } }))
      if (d.proven != null) {
        d.status = 'alreadySent'
        continue
      }

      d.req = verifyOneOrNone(await storage.findProvenTxReqs({ partial: { txid } }))
      if (d.req == null) {
        d.status = 'error'
        d.error = `ERR_UNKNOWN_TXID: ${txid} was not found.`
      } else {
        classifyReqStatus(d, d.req)
      }
    } catch (error_: unknown) {
      const e = WalletError.fromUnknown(error_)
      d.status = 'error'
      d.error = `${e.name}: ${e.message}`
    }
  }

  return r
}

export async function shareReqsWithWorld(
  storage: StorageProvider,
  userId: number,
  txids: string[],
  isDelayed: boolean,
  r?: GetReqsAndBeefResult,
  logger?: WalletLoggerInterface,
  capturedWrite?: StorageActiveWrite
): Promise<{ swr: SendWithResult[]; ndr: ReviewActionResult[] | undefined }> {
  txids = normalizePostTxids(txids, 'txids', true)
  const swr: SendWithResult[] = []
  const ndr: ReviewActionResult[] | undefined = undefined

  if (r == null && txids.length < 1) return { swr, ndr }

  // Older serialized provider adapters have no captured-write entry point.
  // They retain their original scheduling path; a mode check grants nothing.
  let writes: StorageReqWrite | undefined
  if (typeof storage.activeWriteTransaction === 'function') {
    const user = verifyOne(await storage.findUsers({ partial: { userId } }))
    const write = capturedWrite ?? (await storage.activeWriteTransaction(user))
    writes = await StorageReqWrite.capture(storage, txids.length ? txids : r!.details.map(d => d.txid), {
      userId,
      write
    })
    await writes.assertCurrent()
  }

  r ??= isDelayed
    ? await getReqDetailsForDelayedShare(storage, txids)
    : await storage.getReqsAndBeefToShareWithWorld(txids, [])

  normalizePostTxids(
    r.details.map(detail => detail.txid),
    'details',
    true
  )

  const readyToSendReqs: EntityProvenTxReq[] = []
  if (!classifyReqDetails(r.details, swr, readyToSendReqs)) return { swr, ndr }

  writes?.assertRequests(readyToSendReqs)
  const readyToSendReqIds = readyToSendReqs.map(r => r.id)

  if (isDelayed) {
    // Delayed sends rebuild BEEF when the monitor sends the req. Do not fail a committed
    // transaction here because the current aggregate BEEF is only a scheduling artifact.
    if (readyToSendReqIds.length > 0) {
      if (writes == null) {
        await storage.transaction(async trx => {
          const batch = await resolveSubmissionBatch(storage, readyToSendReqs, trx)
          await storage.updateProvenTxReq(readyToSendReqIds, { status: 'unsent', batch }, trx)
          await storage.updateTransaction(
            readyToSendReqs.flatMap(req => req.notify.transactionIds ?? []),
            { status: 'sending' },
            trx
          )
        })
      } else await writes.enqueueGroup(readyToSendReqs)
    }
    return { swr, ndr }
  }

  if (readyToSendReqIds.length < 1) return { swr, ndr }

  try {
    await verifyMergedBeef(storage, r, readyToSendReqs, logger)
  } catch (error) {
    if (error instanceof WERR_INVALID_MERKLE_ROOT && capturedWrite != null) {
      const points = readyToSendReqs.flatMap(req =>
        BsvTransaction.fromBinary(req.rawTx).inputs.flatMap(input =>
          input.sourceTXID == null ? [] : [{ txid: input.sourceTXID, vout: input.sourceOutputIndex }]
        )
      )
      await recordFundingProofFailure(storage, userId, points, r.beef, error, capturedWrite)
    }
    throw error
  }

  // Captured writers assign the group atomically with the submission
  // marker after proof assembly. Older serialized providers write it here.
  if (writes == null) {
    const batch = await resolveSubmissionBatch(storage, readyToSendReqs)
    if (batch) {
      for (const req of readyToSendReqs) req.batch = batch
      await storage.updateProvenTxReq(readyToSendReqIds, { batch })
    }
  }

  const prtn =
    writes == null
      ? await storage.attemptToPostReqsToNetwork(readyToSendReqs, undefined, logger)
      : await storage.attemptToPostReqsToNetwork(readyToSendReqs, undefined, logger, writes)
  const { swr: swrRes, rar } = await aggregateActionResults(storage, swr, prtn)
  return { swr: swrRes, ndr: rar }
}

interface ReqTxStatus {
  req: ProvenTxReqStatus
  tx: TransactionStatus
}

function determineReqTxStatus(params: Pick<StorageProcessActionArgs, 'isNoSend' | 'isSendWith' | 'isDelayed'>): {
  status: ReqTxStatus
  postStatus: ReqTxStatus | undefined
} {
  if (params.isNoSend && !params.isSendWith) return { status: { req: 'nosend', tx: 'nosend' }, postStatus: undefined }
  // A competing writer can claim another member after preflight. Keep the
  // new member cancellable until the whole group is queued or handed off.
  if (!params.isNoSend && params.isSendWith) return { status: { req: 'nosend', tx: 'nosend' }, postStatus: undefined }
  if (!params.isNoSend && params.isDelayed) {
    return { status: { req: 'unsent', tx: 'unprocessed' }, postStatus: undefined }
  }
  if (!params.isNoSend && !params.isDelayed) {
    return {
      status: { req: 'unprocessed', tx: 'unprocessed' },
      postStatus: { req: 'unmined', tx: 'unproven' }
    }
  }
  throw new WERR_INTERNAL('logic error')
}

function buildOutputUpdates(storage: StorageProvider, tx: BsvTransaction, vargs: ValidCommitNewTxToStorageArgs): void {
  for (const o of vargs.outputOutputs) {
    const vout = verifyInteger(o.vout)
    const offset = vargs.txScriptOffsets.outputs[vout]
    const rawTxScript = asString(vargs.rawTx.slice(offset.offset, offset.offset + offset.length))
    if (o.lockingScript != null && rawTxScript !== asString(o.lockingScript)) {
      throw new WERR_INVALID_OPERATION(
        `rawTx output locking script for vout ${vout} not equal to expected output script.`
      )
    }
    if (tx.outputs[vout].lockingScript.toHex() !== rawTxScript) {
      throw new WERR_INVALID_OPERATION(
        `parsed transaction output locking script for vout ${vout} not equal to expected output script.`
      )
    }
    const update: Partial<TableOutput> = {
      txid: vargs.txid,
      spendable: true, // spendability is gated by transaction status. Remains true until the output is spent.
      scriptLength: offset.length,
      scriptOffset: offset.offset
    }
    if (offset.length > storage.getSettings().maxOutputScript)
    // Remove long lockingScript data from outputs table, will be read from rawTx in proven_tx or proven_tx_reqs tables.
    {
      update.lockingScript = undefined
    }
    vargs.outputUpdates.push({ id: o.outputId, update })
  }
}

interface ValidCommitNewTxToStorageArgs {
  // validated input args

  reference: string
  txid: string
  rawTx: number[]
  isNoSend: boolean
  isDelayed: boolean
  isSendWith: boolean
  log?: string

  // validated dependent args

  tx: BsvTransaction
  txScriptOffsets: TxScriptOffsets
  transactionId: number
  transaction: TableTransaction
  outputOutputs: TableOutput[]

  req: EntityProvenTxReq
  outputUpdates: Array<{ id: number; update: Partial<TableOutput> }>
  transactionUpdate: Partial<TableTransaction>
  postStatus?: ReqTxStatus
}

function parseProcessActionTransaction(params: StorageProcessActionArgs): {
  reference: string
  txid: string
  rawTx: number[]
  tx: BsvTransaction
} {
  const { reference, txid } = params
  if (!reference || !txid || params.rawTx == null) {
    throw new WERR_INVALID_OPERATION('One or more expected params are undefined.')
  }
  const rawTx = asArray(params.rawTx)
  let tx: BsvTransaction
  try {
    tx = BsvTransaction.fromBinary(rawTx)
  } catch {
    throw new WERR_INVALID_OPERATION('Parsing serialized transaction failed.')
  }
  if (txid !== tx.id('hex')) {
    throw new WERR_INVALID_OPERATION("Hash of serialized transaction doesn't match expected txid")
  }
  return { reference, txid, rawTx, tx }
}

async function validateNoSendExpiryRelease(
  storage: StorageProvider,
  auth: AuthId,
  params: StorageProcessActionArgs,
  transaction: TableTransaction
): Promise<void> {
  if (transaction.noSendExpiryState == null) return
  if (auth.isActive !== true) throw new WERR_NOT_ACTIVE('BRC-177 requires the active storage provider')
  if (!params.isNoSend || params.isSendWith) {
    throw new WERR_INVALID_OPERATION('BRC-177 protected actions must remain noSend and cannot use sendWith')
  }
  const never = transaction.noSendExpiryMode === 'never'
  if (transaction.noSendExpiryState !== 'unsigned' || (!never && transaction.noSendExpiryReclaimRawTx == null)) {
    throw new WERR_INVALID_OPERATION('BRC-177 protected action is not armed for signature release')
  }
  if (never) return
  const deadline = verifyInteger(transaction.noSendExpiryDeadline)
  const expired =
    transaction.noSendExpiryMode === 'blockheight'
      ? (await storage.getServices().getHeight()) >= deadline
      : Math.floor(Date.now() / 1000) >= deadline
  if (expired) throw new WERR_INVALID_OPERATION('BRC-177 protected action has expired')
}

function validatePlannedTransaction(transaction: TableTransaction): void {
  if (!transaction.isOutgoing) throw new WERR_INVALID_OPERATION('isOutgoing is not true')
  if (transaction.inputBEEF == null) throw new WERR_INVALID_OPERATION()
  if (transaction.status !== 'unsigned' && transaction.status !== 'unprocessed') {
    throw new WERR_INVALID_OPERATION(`invalid transaction status ${transaction.status}`)
  }
}

function validateCommissionOutput(
  storage: StorageProvider,
  tx: BsvTransaction,
  commissionRows: TableCommission[]
): void {
  if (storage.commissionSatoshis <= 0) return
  const commission = verifyOneOrNone(commissionRows)
  if (commission == null) throw new WERR_INTERNAL()
  const commissionValid = tx.outputs.some(
    output =>
      output.satoshis === commission.satoshis && output.lockingScript.toHex() === asString(commission.lockingScript)
  )
  if (!commissionValid) {
    throw new WERR_INVALID_OPERATION('Transaction did not include an output to cover service fee.')
  }
}

async function validateCommitNewTxToStorageArgs(
  storage: StorageProvider,
  auth: AuthId,
  params: StorageProcessActionArgs
): Promise<ValidCommitNewTxToStorageArgs> {
  const userId = verifyId(auth.userId)
  const { reference, txid, rawTx, tx } = parseProcessActionTransaction(params)
  const services = storage.getServices()
  if (!(await services.nLockTimeIsFinal(tx))) {
    throw new WERR_INVALID_OPERATION(`This transaction is not final.
         Ensure that the transaction meets the rules for being a finalized
         which can be found at https://wiki.bitcoinsv.io/index.php/NLocktime_and_nSequence`)
  }
  const txScriptOffsets = parseTxScriptOffsets(rawTx)
  const transaction = verifyOne(
    await storage.findTransactions({
      partial: { userId, reference }
    })
  )
  await validateNoSendExpiryRelease(storage, auth, params, transaction)
  validatePlannedTransaction(transaction)
  const transactionId = verifyId(transaction.transactionId)
  // These reads are independent once the planned transaction is resolved.
  // Running them together removes two network-database round trips from every
  // successful remote-storage commit.
  const [outputOutputs, commissionRows] = await Promise.all([
    storage.findOutputs({ partial: { userId, transactionId } }),
    storage.commissionSatoshis > 0
      ? storage.findCommissions({ partial: { transactionId, userId } })
      : Promise.resolve([])
  ])

  validateCommissionOutput(storage, tx, commissionRows)

  const req = EntityProvenTxReq.fromTxid(txid, rawTx, transaction.inputBEEF)
  req.addNotifyTransactionId(transactionId)

  // "Processing" a transaction is the final step of creating a new one.
  // If it is to be sent to the network directly (prior to return from processAction),
  // then there is status pre-send and post-send.
  // Otherwise there is no post-send status.
  // Note that isSendWith trumps isNoSend, e.g. isNoSend && !isSendWith
  //
  // Determine what status the req and transaction should have pre- at the end of processing.
  //                           Pre-Status (to newReq/newTx)     Post-Status (to all sent reqs/txs)
  //                           req         tx                   req                 tx
  // isNoSend                  noSend      noSend
  // isSendWith                nosend      nosend               promoted together with the group
  // !isNoSend && isDelayed    unsent      unprocessed
  // !isNoSend && !isDelayed   unprocessed unprocessed          sending/unmined     sending/unproven      This is the only case that sends immediately.
  const { status, postStatus } = determineReqTxStatus(params)

  req.status = status.req
  const vargs: ValidCommitNewTxToStorageArgs = {
    reference,
    txid,
    rawTx,
    isSendWith: !!params.sendWith && params.sendWith.length > 0,
    isDelayed: params.isDelayed,
    isNoSend: params.isNoSend,
    // Properties with values added during validation.
    tx,
    txScriptOffsets,
    transactionId,
    transaction,
    outputOutputs,
    req,
    outputUpdates: [],
    // update txid, status in transactions table and drop rawTransaction value
    transactionUpdate: {
      txid,
      rawTx: undefined,
      inputBEEF: undefined,
      status: status.tx
    },
    postStatus
  }
  if (transaction.noSendExpiryState != null) {
    vargs.transactionUpdate.noSendExpiryState = 'signed'
    vargs.transactionUpdate.noSendExpiryReleasedAt = Date.now()
  }

  // update outputs with txid, script offsets and lengths, drop long output scripts from outputs table
  // outputs spendable will be updated for change to true and all others to !!o.tracked when tx has been broadcast
  // MAX_OUTPUTSCRIPT_LENGTH is limit for scripts left in outputs table
  buildOutputUpdates(storage, tx, vargs)

  return vargs
}

export interface CommitNewTxResults {
  req: EntityProvenTxReq
  log?: string
}

async function commitNewTxToStorage(
  storage: StorageProvider,
  userId: number,
  vargs: ValidCommitNewTxToStorageArgs,
  write: StorageActiveWrite
): Promise<CommitNewTxResults> {
  let log = vargs.log

  // The chain tip and the storage transaction cannot share one atomic
  // transaction, particularly for IndexedDB where awaiting network I/O may
  // auto-commit the write transaction. Capture the wallet's canonical height
  // immediately before the write transaction and bind that exact observation
  // to the row revalidated under the lifecycle CAS below.
  const observedBlockheight =
    vargs.transaction.noSendExpiryState != null && vargs.transaction.noSendExpiryMode === 'blockheight'
      ? await storage.getServices().getHeight()
      : undefined
  const blockheightExpired =
    observedBlockheight != null && observedBlockheight >= verifyInteger(vargs.transaction.noSendExpiryDeadline)
  if (blockheightExpired) {
    throw new WERR_INVALID_OPERATION('BRC-177 protected action expired before signature release')
  }

  log = stampLog(log, 'start storage commitNewTxToStorage')

  let req: EntityProvenTxReq | undefined

  await write.transaction(async trx => {
    log = stampLog(log, '... storage commitNewTxToStorage storage transaction start')

    if (vargs.transaction.noSendExpiryState != null) {
      const current = verifyOne(
        await storage.findTransactions({
          partial: { transactionId: vargs.transactionId, userId },
          trx
        })
      )
      if (current.noSendExpiryState !== 'unsigned') {
        throw new WERR_INVALID_OPERATION('BRC-177 protected action changed before signature release')
      }
      if (current.noSendExpiryMode !== 'never') {
        const deadline = verifyInteger(current.noSendExpiryDeadline)
        const expired =
          current.noSendExpiryMode === 'blockheight'
            ? observedBlockheight == null || observedBlockheight >= deadline
            : Math.floor(Date.now() / 1000) >= deadline
        if (expired) throw new WERR_INVALID_OPERATION('BRC-177 protected action expired before signature release')
      }
      if (!(await storage.compareAndSetNoSendExpiryState(current.transactionId, 'unsigned', 'signed', trx))) {
        throw new WERR_INVALID_OPERATION('BRC-177 protected action changed before signature release')
      }
    }

    // Create initial 'nosend' proven_tx_req record to store signed, valid rawTx and input beef
    req = await vargs.req.insertOrMerge(storage, trx)

    log = stampLog(log, '... storage commitNewTxToStorage req inserted')

    for (const ou of vargs.outputUpdates) {
      await storage.updateOutput(ou.id, ou.update, trx)
    }

    log = stampLog(log, '... storage commitNewTxToStorage outputs updated')

    const transactionUpdate = { ...vargs.transactionUpdate }
    delete transactionUpdate.noSendExpiryState
    await storage.updateTransaction(vargs.transactionId, transactionUpdate, trx)

    log = stampLog(log, '... storage commitNewTxToStorage storage transaction end')
  })

  log = stampLog(log, '... storage commitNewTxToStorage storage transaction await done')

  const r: CommitNewTxResults = {
    req: verifyTruthy(req),
    log
  }

  log = stampLog(log, 'end storage commitNewTxToStorage')

  return r
}
