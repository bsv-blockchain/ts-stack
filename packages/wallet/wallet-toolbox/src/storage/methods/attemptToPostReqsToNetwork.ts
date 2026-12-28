import { promiseFromSync, awaitFromSync } from '../../utility/promiseFromSync'
import { resolveSubmissionBatch, StorageReqWrite } from '../StorageReqWrite'
import { Beef, Transaction, WalletLoggerInterface } from '@bsv/sdk'
import { repairBeefProofs, repairScheduledProofs, ScheduledProofUnavailable } from './repairBeefProofs'
import { StorageProvider } from '../StorageProvider'
import { EntityProvenTxReq } from '../schema/entities'
import type * as sdk from '../../sdk'
import type { ReqHistoryNote } from '../../sdk/types'
import { WalletError } from '../../sdk/WalletError'
import { WERR_INTERNAL } from '../../sdk/WERR_errors'
import { wait } from '../../utility/utilityHelpers'
import { addDisputeRecord, broadcastRejectionDispute } from '../../utility/transactionDisputeRecord'
import { markConfirmedStaleReqInputs } from './reconcileFailedTransactionInputs'
import { normalizeWalletOutpoint, validateUtxoStatusResult } from '../../services/validateUtxoStatusResult'

/**
 * Attempt to post one or more `ProvenTxReq` with status 'unsent'
 * to the bitcoin network.
 *
 * @param reqs
 */
export async function attemptToPostReqsToNetwork(
  storage: StorageProvider,
  reqs: EntityProvenTxReq[],
  trx?: sdk.TrxToken,
  logger?: WalletLoggerInterface,
  capturedWrites?: StorageReqWrite,
  beforeScheduledPost?: (beef: Beef, txids: string[]) => () => void,
  requireProvenAncestors = false
): Promise<PostReqsToNetworkResult> {
  const writes =
    capturedWrites ??
    (trx == null && typeof storage.activeWriteTransaction === 'function'
      ? await StorageReqWrite.capture(
          storage,
          reqs.map(req => req.txid)
        )
      : undefined)
  writes?.assertProvider(storage)
  writes?.assertRequests(reqs)
  if (requireProvenAncestors && (!beforeScheduledPost || !writes)) {
    throw new WERR_INTERNAL('Scheduled proof policy requires a captured writer and a group decision')
  }
  const assertOwners =
    beforeScheduledPost == null
      ? () => writes?.assertCurrent()
      : () => writes?.assertScheduledOwners(requireProvenAncestors)
  await assertOwners()
  // A direct retry must not post a subset or retire it on a local merge
  // failure. The monitor already expands and checks its own selection.
  if (beforeScheduledPost == null && reqs.some(req => req.batch != null)) {
    await resolveSubmissionBatch(storage, reqs, trx)
  }

  const { r, vreqs, txids } = await validateReqsAndMergeBeefs(storage, reqs, trx, writes, requireProvenAncestors)
  logger?.log('validated request and merged beefs')
  // The final BEEF is rebuilt after the foreground sendWith readiness check.
  // A local read failure here must never turn one approval into a partial post.
  if (txids.length !== reqs.length) {
    r.status = 'error'
    for (const detail of vreqs) detail.status = 'serviceError'
    return r
  }
  if (txids.length === 0) return r

  const services = storage.getServices()

  // Rebuilding stored input BEEF may reintroduce an orphaned ancestor even
  // after an earlier foreground check. This is also the monitor's send path.
  r.beef = requireProvenAncestors
    ? await repairScheduledProofs(storage, r.beef, txids, trx)
    : await repairBeefProofs(storage, r.beef, trx)
  await assertOwners()
  const onHandoff = beforeScheduledPost?.(r.beef, txids)
  // An ambiguous reply must leave durable evidence of the original handoff.
  // Unpersisted requests have no storage row to reserve or reconcile.
  if (writes != null) {
    await writes.beginSubmission(
      vreqs.map(detail => detail.req).filter(req => req.id > 0),
      requireProvenAncestors
    )
    await assertOwners()
  }
  onHandoff?.()
  const pbrs = await services.postBeef(r.beef, txids, logger)

  // post beef results (pbrs) is an array by service provider
  // for each service provider, there's an aggregate result and individual results by txid.

  await transferNotesToReqHistories(txids, vreqs, pbrs, storage, trx, writes)

  const apbrs = aggregatePostBeefResultsByTxid(txids, vreqs, pbrs)

  await updateReqsFromAggregateResults(txids, r, apbrs, storage, services, trx, logger, writes)

  return r
}

function invalidateUnsentRequest(req: EntityProvenTxReq, grouped: boolean): void {
  // Retiring just one member would let the monitor post the rest on its next pass.
  if (grouped || req.batch != null) return
  // Legacy immediate sends can lack a history note even after handoff.
  if (req.status !== 'unprocessed' && !req.submissionAttempted && !req.wasBroadcast) req.status = 'invalid'
}

function failedRequestDetail(req: EntityProvenTxReq): PostReqsToNetworkDetails {
  return { txid: req.txid, req, status: req.status === 'invalid' ? 'invalid' : 'serviceError' }
}

function recordMergeFailure(current: EntityProvenTxReq, error: WalletError, grouped: boolean): void {
  const { code, message } = error
  current.addHistoryNote({
    when: new Date().toISOString(),
    what: 'validateReqError',
    txid: current.txid,
    code,
    message
  })
  current.attempts++
  if (current.attempts > 6 || message.startsWith('The txid parameter must be known to storage')) {
    invalidateUnsentRequest(current, grouped)
  }
}

async function validateReqsAndMergeBeefs(
  storage: StorageProvider,
  reqs: EntityProvenTxReq[],
  trx?: sdk.TrxToken,
  writes?: StorageReqWrite,
  preserveScheduledRequest = false
): Promise<{ r: PostReqsToNetworkResult; vreqs: PostReqsToNetworkDetails[]; txids: string[] }> {
  const r: PostReqsToNetworkResult = {
    status: 'success',
    beef: new Beef(),
    details: [],
    log: ''
  }

  const vreqs: PostReqsToNetworkDetails[] = []

  for (const req of reqs) {
    try {
      const noRawTx = !req.rawTx
      const noTxIds = req.notify.transactionIds == null || req.notify.transactionIds.length < 1
      const noInputBEEF = req.inputBEEF == null
      if (noRawTx || noTxIds || noInputBEEF) {
        // This should have happened earlier...
        await mutateRequest(storage, req, trx, writes, current => {
          current.addHistoryNote({
            when: new Date().toISOString(),
            what: 'validateReqFailed',
            noRawTx,
            noTxIds,
            noInputBEEF
          })
          invalidateUnsentRequest(current, reqs.length > 1)
        })
        r.details.push(failedRequestDetail(req))
      } else {
        const vreq: PostReqsToNetworkDetails = { txid: req.txid, req, status: 'unknown' }
        await storage.mergeReqToBeefToShareExternally(req.api, r.beef, [], trx)
        vreqs.push(vreq)
        r.details.push(vreq)
      }
    } catch (error_: unknown) {
      const error = WalletError.fromUnknown(error_)
      if (error.code === 'WERR_NOT_ACTIVE') throw error_
      // Missing ancestry during assembly is not a network attempt. Do not
      // age the signed request into an invalid state before its parent arrives.
      if (preserveScheduledRequest)
        throw new ScheduledProofUnavailable('Unable to assemble the scheduled proof', { cause: error_ })
      await mutateRequest(storage, req, trx, writes, current => recordMergeFailure(current, error, reqs.length > 1))
      r.details.push(failedRequestDetail(req))
    }
  }
  return { r, vreqs, txids: vreqs.map(r => r.txid) }
}

async function transferNotesToReqHistories(
  txids: string[],
  vreqs: PostReqsToNetworkDetails[],
  pbrs: sdk.PostBeefResult[],
  storage: StorageProvider,
  trx?: sdk.TrxToken,
  writes?: StorageReqWrite
): Promise<void> {
  for (const txid of txids) {
    const vreq = vreqs.find(r => r.txid === txid)
    if (vreq == null) throw new WERR_INTERNAL()
    const notes: sdk.ReqHistoryNote[] = []
    for (const pbr of pbrs) {
      notes.push(...(pbr.notes || []))
      const r = pbr.txidResults.find(tr => tr.txid === txid)
      if (r != null) notes.push(...(r.notes || []))
    }
    await mutateRequest(storage, vreq.req, trx, writes, current => {
      for (const note of notes) current.addHistoryNote(note)
    })
  }
}

function tallyTxidResults(ar: AggregatePostBeefTxResult, pbrs: sdk.PostBeefResult[]): void {
  for (const pbr of pbrs) {
    const tr = pbr.txidResults.find(tr => tr.txid === ar.txid)
    if (tr == null) continue
    ar.txidResults.push(tr)
    if (tr.status === 'success') {
      ar.successCount++
    } else if (tr.doubleSpend) {
      ar.doubleSpendCount++
      if (tr.competingTxs != null) ar.competingTxs = [...tr.competingTxs]
    } else if (tr.serviceError) {
      ar.serviceErrorCount++
    } else {
      ar.statusErrorCount++
    }
  }
  if (ar.competingTxs.length > 1) ar.competingTxs = [...new Set(ar.competingTxs)]
}

/**
 * For each txid, decide on the aggregate success or failure of attempting to broadcast it to the bitcoin processing network.
 *
 * Possible results:
 * 1. Success: At least one success, no double spends.
 * 2. DoubleSpend: One or more double spends.
 * 3. InvalidTransaction: No success, no double spend, one or more non-exception errors.
 * 4. Service Failure: No results or all results are exception errors.
 *
 * @param txids
 * @param reqs
 * @param pbrs
 * @param storage
 * @returns
 */
function aggregatePostBeefResultsByTxid(
  txids: string[],
  vreqs: PostReqsToNetworkDetails[],
  pbrs: sdk.PostBeefResult[]
): Record<string, AggregatePostBeefTxResult> {
  const r: Record<string, AggregatePostBeefTxResult> = {}

  for (const txid of txids) {
    const vreq = vreqs.find(r => r.txid === txid)!
    const ar: AggregatePostBeefTxResult = {
      txid,
      vreq,
      txidResults: [],
      status: 'success',
      successCount: 0,
      doubleSpendCount: 0,
      statusErrorCount: 0,
      serviceErrorCount: 0,
      competingTxs: []
    }
    r[txid] = ar
    tallyTxidResults(ar, pbrs)

    if (ar.successCount > 0 && ar.doubleSpendCount === 0) ar.status = 'success'
    else if (ar.doubleSpendCount > 0) ar.status = 'doubleSpend'
    else if (ar.statusErrorCount > 0) ar.status = 'invalidTx'
    else ar.status = 'serviceError'
  }

  return r
}

/**
 * For each txid in submitted `txids`:
 *
 *   Based on its aggregate status, and whether broadcast happening in background (isDelayed) or immediately (!isDelayed),
 *   and iff current req.status is not 'unproven' or 'completed':
 *
 *     'success':
 *       req.status => 'unmined', tx.status => 'unproven'
 *     'doubleSpend':
 *       req.status => 'doubleSpend', tx.status => 'failed'
 *     'invalidTx':
 *       req.status => 'invalid', tx.status => 'failed'
 *     'serviceError':
 *       increment req.attempts
 *
 * @param txids
 * @param apbrs
 * @param storage
 * @param services if valid, doubleSpend results will be verified (but only if not within a trx. e.g. trx must be undefined)
 * @param trx
 */
function applyAggregateStatus(
  req: EntityProvenTxReq,
  status: AggregateStatus
): { newReqStatus: sdk.ProvenTxReqStatus; newTxStatus: sdk.TransactionStatus } {
  switch (status) {
    case 'success':
      // Mark as broadcast so proof-timeout resets to rebroadcast rather than invalid.
      req.wasBroadcast = true
      return { newReqStatus: 'unmined', newTxStatus: 'unproven' }
    case 'doubleSpend':
      return { newReqStatus: 'doubleSpend', newTxStatus: 'failed' }
    case 'invalidTx':
      return { newReqStatus: 'invalid', newTxStatus: 'failed' }
    case 'serviceError':
      req.attempts++
      return { newReqStatus: 'sending', newTxStatus: 'sending' }
    default:
      throw new WERR_INTERNAL(`unimplemented AggregateStatus ${status}`)
  }
}

async function recordStaleInputEvidence(
  ar: AggregatePostBeefTxResult,
  req: EntityProvenTxReq,
  storage: StorageProvider,
  services: sdk.WalletServices | undefined,
  trx: sdk.TrxToken | undefined,
  logger: WalletLoggerInterface | undefined
): Promise<void> {
  if (services == null || trx != null) return

  const stale = await markStaleInputsAsSpent(ar, storage, services, trx, logger)
  if (stale.checked === 0) return

  req.addHistoryNote({
    when: new Date().toISOString(),
    what: 'markStaleInputsAsSpent',
    aggStatus: ar.status,
    checked: stale.checked,
    confirmed: stale.staleConfirmed,
    ...(stale.staleOutpoints.length > 0 ? { outpoints: stale.staleOutpoints.join(',') } : {})
  })
  await req.updateStorageDynamicProperties(storage, trx)
}

/**
 * Write the dispute record of a broadcast that ended with a rejected request
 * status. The record states the rejection from the answers of this attempt
 * and from the wallet's own check of the inputs.
 */
function recordBroadcastDispute(
  req: EntityProvenTxReq,
  ar: AggregatePostBeefTxResult,
  newReqStatus: sdk.ProvenTxReqStatus
): void {
  if (newReqStatus !== 'doubleSpend' && newReqStatus !== 'invalid') return
  const answers = ar.txidResults.flatMap(result => result.notes ?? [])
  addDisputeRecord(
    req,
    broadcastRejectionDispute(req.txid, newReqStatus === 'doubleSpend', answers, ar.inputsSpent ?? 0, ar.competingTxs)
  )
}

export async function updateReqsFromAggregateResults(
  txids: string[],
  r: PostReqsToNetworkResult,
  apbrs: Record<string, AggregatePostBeefTxResult>,
  storage: StorageProvider,
  services?: sdk.WalletServices,
  trx?: sdk.TrxToken,
  logger?: WalletLoggerInterface,
  capturedWrites?: StorageReqWrite
): Promise<void> {
  if (trx == null && typeof storage.activeWriteTransaction === 'function') {
    const writes = capturedWrites ?? (await StorageReqWrite.capture(storage, txids))
    return await updateCapturedResults(txids, r, apbrs, storage, writes, services, logger)
  }
  logger?.group('update storage from aggregate results')
  for (const txid of txids) {
    const ar = apbrs[txid]
    const req = ar.vreq.req
    await req.refreshFromStorage(storage, trx)

    const { successCount, doubleSpendCount, statusErrorCount, serviceErrorCount } = ar
    const note: ReqHistoryNote = {
      when: new Date().toISOString(),
      what: 'aggregateResults',
      reqStatus: req.status,
      aggStatus: ar.status,
      attempts: req.attempts,
      successCount,
      doubleSpendCount,
      statusErrorCount,
      serviceErrorCount
    }

    if (['completed', 'unmined'].includes(req.status)) {
      // Preserve advanced durable state, but still report this broadcast's outcome.
      // Leaving details unknown makes a successful first receipt fail aggregation.
      // Negative provider results must remain negative even for an advanced request.
      const details = r.details.find(d => d.txid === txid)!
      details.status = ar.status
      details.competingTxs = ar.competingTxs
      continue
    }

    if (ar.status === 'doubleSpend' && services != null && trx == null)
      await confirmDoubleSpend(ar, r.beef, storage, services, logger)

    const { newReqStatus, newTxStatus } = applyAggregateStatus(req, ar.status)

    note.newReqStatus = newReqStatus
    note.newTxStatus = newTxStatus
    note.newAttempts = req.attempts

    req.status = newReqStatus

    req.addHistoryNote(note)
    recordBroadcastDispute(req, ar, newReqStatus)
    await req.updateStorageDynamicProperties(storage, trx)

    const ids = req.notify.transactionIds
    if (ids != null) {
      // Also set generated outputs to spendable false and consumed input outputs to spendable true (and clears their spentBy).
      await storage.updateTransactionsStatus(ids, newTxStatus, trx)
    }

    // For ANY failed-broadcast result (doubleSpend, invalidTx,
    // serviceError-resolved-to-failure), override the optimistic
    // "restore inputs spendable" behavior of updateTransactionStatus
    // for inputs that on-chain state confirms are actually spent.
    // Without this, the wallet picks the same stale UTXO on the next
    // createAction — an infinite missing-inputs loop. Apps cannot
    // self-heal because the default basket is admin-only on
    // app-isolated wallets (e.g. metanet-desktop).
    //
    // Why broaden beyond doubleSpend (Codex review 51331f6e035a7ed0):
    // different broadcasters classify the same on-chain reality
    // differently. ARC reports SEEN_IN_ORPHAN_MEMPOOL → doubleSpend.
    // WoC + Bitails report 'Missing inputs' / 'missing-inputs' →
    // invalidTx. Both mean the same root cause (referenced UTXO is
    // gone). The helper is conservatively opt-in on positive
    // isUtxo===false evidence: malformed/fee/script failures whose
    // inputs are still UTXOs are LEFT spendable=true, preserving
    // the existing transient-retry semantics. So broadening is safe.
    //
    // Gate: services available + not in a nested transaction (chain
    // queries are async I/O — same gate as confirmDoubleSpend).
    if (newTxStatus === 'failed') await recordStaleInputEvidence(ar, req, storage, services, trx, logger)

    // Transfer critical results to details going back to the user
    const details = r.details.find(d => d.txid === txid)!
    details.status = ar.status
    details.competingTxs = ar.competingTxs
    logger?.log(`updated ${txid}`)
  }
  logger?.group('update storage from aggregate results')
}

async function mutateRequest(
  storage: StorageProvider,
  req: EntityProvenTxReq,
  trx: sdk.TrxToken | undefined,
  writes: StorageReqWrite | undefined,
  apply: (current: EntityProvenTxReq) => void
): Promise<void> {
  if (writes != null) {
    await writes.request(req, current => promiseFromSync(() => apply(current)))
  } else {
    apply(req)
    await req.updateStorageDynamicProperties(storage, trx)
  }
}

async function updateCapturedResults(
  txids: string[],
  r: PostReqsToNetworkResult,
  apbrs: Record<string, AggregatePostBeefTxResult>,
  storage: StorageProvider,
  writes: StorageReqWrite,
  services?: sdk.WalletServices,
  logger?: WalletLoggerInterface
): Promise<void> {
  for (const txid of txids) {
    const ar = apbrs[txid]
    const req = ar.vreq.req
    const broadcastStatus = ar.status,
      broadcastCompetingTxs = ar.competingTxs
    // Confirmation may perform several external observations. The original
    // profile captures precede all of them; no SQL writer spans these awaits.
    // As in the legacy path, an advanced request preserves this broadcast's
    // actual outcome. Its earlier success cannot turn a negative reply into
    // permission to credit a new recipient.
    if (!['completed', 'unmined'].includes(req.status) && ar.status === 'doubleSpend' && services != null)
      await confirmDoubleSpend(ar, r.beef, storage, services, logger)
    const observed = req.toApi()
    let financialStatus: sdk.TransactionStatus | undefined
    const applied = await writes.request(req, current => {
      return promiseFromSync(() => {
        current.mergeHistory(observed, undefined, true)
        if (current.status === 'completed' || current.status === 'unmined') {
          // The durable state may advance during confirmation as well.
          ar.status = broadcastStatus
          ar.competingTxs = broadcastCompetingTxs
          if (current.status === 'unmined') financialStatus = 'unproven'
          return
        }
        const note: ReqHistoryNote = {
          when: new Date().toISOString(),
          what: 'aggregateResults',
          reqStatus: current.status,
          aggStatus: ar.status,
          attempts: current.attempts,
          successCount: ar.successCount,
          doubleSpendCount: ar.doubleSpendCount,
          statusErrorCount: ar.statusErrorCount,
          serviceErrorCount: ar.serviceErrorCount
        }
        const { newReqStatus, newTxStatus } = applyAggregateStatus(current, ar.status)
        current.status = newReqStatus
        financialStatus = newTxStatus
        current.addHistoryNote({ ...note, newReqStatus, newTxStatus, newAttempts: current.attempts })
        recordBroadcastDispute(current, ar, newReqStatus)
      })
    })
    if (applied && financialStatus != null) {
      await writes.status(req, financialStatus)
      if (financialStatus === 'failed' && services != null) {
        const stale = await markConfirmedStaleReqInputs(req, storage, services, undefined, logger, writes)
        if (stale.checked > 0)
          await writes.request(req, current => {
            return promiseFromSync(() => {
              current.addHistoryNote({
                when: new Date().toISOString(),
                what: 'markStaleInputsAsSpent',
                aggStatus: ar.status,
                checked: stale.checked,
                confirmed: stale.staleConfirmed,
                ...(stale.staleOutpoints.length ? { outpoints: stale.staleOutpoints.join(',') } : {})
              })
            })
          })
      }
    }
    const details = r.details.find(detail => detail.txid === txid)!
    details.status = ar.status
    details.competingTxs = ar.competingTxs
  }
}

async function gatherCompetingTxids(
  ar: AggregatePostBeefTxResult,
  beef: Beef,
  services: sdk.WalletServices,
  note: ReqHistoryNote,
  logger?: WalletLoggerInterface
): Promise<void> {
  const req = ar.vreq.req
  const tx = Transaction.fromBinary(req.rawTx)
  const competingTxids = new Set(ar.competingTxs)
  for (const input of tx.inputs) {
    const sourceTx = beef.findTxid(input.sourceTXID!)?.tx
    if (sourceTx == null) {
      let s = note.missingSourceTx || ''
      s += input.sourceTXID! + ' '
      note.missingSourceTx = s
      continue
    }
    const lockingScript = sourceTx.outputs[input.sourceOutputIndex].lockingScript.toHex()
    const hash = services.hashOutputScript(lockingScript)
    const shhrs = await services.getScriptHashHistory(hash, undefined, logger)
    if (shhrs.status === 'success') {
      for (const h of shhrs.history) {
        // Neither the source of the input nor the current transaction are competition.
        if (h.txid !== input.sourceTXID && h.txid !== ar.txid) competingTxids.add(h.txid)
      }
    }
  }
  ar.competingTxs = [...competingTxids].slice(-24) // keep at most 24, if they were sorted by time, keep newest
  note.competingTxs = ar.competingTxs.join(',')
}

/**
 * Requires ar.status === 'doubleSpend'
 *
 * Parse the rawTx and review each input as a possible double spend.
 *
 * If all inputs appear to be unspent, update aggregate status to 'success' if successCount > 0, otherwise 'serviceError'.
 *
 * @param ar
 * @param storage
 * @param services
 */
async function confirmDoubleSpend(
  ar: AggregatePostBeefTxResult,
  beef: Beef,
  storage: StorageProvider,
  services: sdk.WalletServices,
  logger?: WalletLoggerInterface
): Promise<void> {
  const req = ar.vreq.req
  const note: ReqHistoryNote = { when: new Date().toISOString(), what: 'confirmDoubleSpend' }

  let known = false

  for (let retry = 0; retry < 3; retry++) {
    const gsr = await services.getStatusForTxids([req.txid])
    const errCode = gsr.error != null ? gsr.error.code : ''
    note[`getStatus${retry}`] = `${gsr.status}${errCode},${gsr.results[0]?.status}`
    if (gsr.status !== 'success' || gsr.results[0].status === 'unknown') {
      await wait(1000)
    } else {
      known = true
      break
    }
  }

  if (known) {
    // doubleSpend -> success
    ar.status = 'success'
    note.newStatus = ar.status
  } else {
    const tx = Transaction.fromBinary(req.rawTx)
    const { spent, unspent, unknown } = await classifyBroadcastInputSpendEvidence(tx, beef, services)
    note.inputsSpent = spent
    ar.inputsSpent = spent
    note.inputsUnspent = unspent
    note.inputsUnknown = unknown
    if (spent > 0) {
      // At least one exact input has independent positive spent evidence.
      await gatherCompetingTxids(ar, beef, services, note, logger)
    } else {
      // A broadcaster's rejection plus absence from transaction-status indexes
      // is not proof of a double spend. Preserve another success, otherwise
      // retry as a service failure without failing or quarantining the action.
      ar.status = ar.successCount > 0 ? 'success' : 'serviceError'
      note.newStatus = ar.status
    }
  }
  req.addHistoryNote(note)
}

export async function classifyBroadcastInputSpendEvidence(
  tx: Transaction,
  beef: Beef,
  services: Pick<sdk.WalletServices, 'hashOutputScript' | 'getUtxoStatus'>
): Promise<{ spent: number; unspent: number; unknown: number }> {
  let spent = 0
  let unspent = 0
  let unknown = 0
  for (const input of tx.inputs) {
    try {
      const sourceTxid = input.sourceTXID
      const sourceOutputIndex = input.sourceOutputIndex
      if (sourceTxid == null || !Number.isSafeInteger(sourceOutputIndex) || sourceOutputIndex < 0) {
        throw new Error('invalid input outpoint')
      }
      const sourceTx = beef.findTxid(sourceTxid)?.tx
      const sourceOutput = sourceTx?.outputs[sourceOutputIndex]
      if (sourceOutput == null) throw new Error('missing input source')
      const outpoint = normalizeWalletOutpoint(`${sourceTxid}.${sourceOutputIndex}`)!
      const hash = services.hashOutputScript(sourceOutput.lockingScript.toHex())
      const result = validateUtxoStatusResult(await services.getUtxoStatus(hash, undefined, outpoint), outpoint)
      if (result.status !== 'success') unknown++
      else if (result.isUtxo) unspent++
      else spent++
    } catch {
      unknown++
    }
  }
  return { spent, unspent, unknown }
}

/**
 * After any failed broadcast (doubleSpend, invalidTx, etc.), query each
 * consumed-input outpoint of the failed transaction against on-chain
 * UTXO state. For inputs the chain authoritatively confirms are spent
 * (i.e. NOT a UTXO), update the corresponding wallet basket entry to
 * spendable=false.
 *
 * Background: `updateTransactionStatus(failed)` optimistically restores
 * all consumed-input outputs to spendable=true so the user can retry
 * with the same inputs. For some failures (genuine doubleSpend, or any
 * 'missing-inputs' outcome where the input has been spent on chain by
 * a different transaction), restoration is incorrect — the input is
 * gone and restoring it produces an infinite missing-inputs loop on
 * the next createAction → broadcast cycle. Apps cannot evict from the
 * default basket on app-isolated wallets (admin-only policy), so this
 * self-heal must run inside the wallet.
 *
 * Different broadcasters classify the same on-chain reality differently
 * (ARC → doubleSpend, WhatsOnChain/Bitails → invalidTx via
 * 'missing-inputs'); this helper is broadcaster-agnostic because its
 * decision is based on services.isUtxo, not the aggregate failure
 * classification.
 *
 * Pre-broadcast races where concurrent createActions reach the same
 * UTXO across separate app processes are out of scope; see PR
 * description.
 *
 * Conservatively scoped:
 *   - Only inputs found in the failing user's basket are touched.
 *   - Inputs whose on-chain UTXO status cannot be determined (service
 *     error / inconclusive) are left spendable=true. Eviction is opt-in
 *     based on positive evidence of stale state.
 *   - Inputs the chain confirms are still UTXOs (e.g. a competing tx
 *     itself failed, or a malformed/fee failure where inputs are intact)
 *     are left spendable=true — preserving the existing transient-retry
 *     semantics callers depend on.
 *
 * Returns counts for instrumentation and the set of stale outpoints
 * that were actually evicted (added to history note for diagnostics).
 */
export function markStaleInputsAsSpent(
  ar: AggregatePostBeefTxResult,
  storage: StorageProvider,
  services: sdk.WalletServices,
  trx?: sdk.TrxToken,
  logger?: WalletLoggerInterface
): Promise<{ checked: number; staleConfirmed: number; staleOutpoints: string[] }> {
  return awaitFromSync(() => markConfirmedStaleReqInputs(ar.vreq.req, storage, services, trx, logger))
}

type AggregateStatus = 'success' | 'doubleSpend' | 'invalidTx' | 'serviceError'

export interface AggregatePostBeefTxResult {
  txid: string
  txidResults: sdk.PostTxResultForTxid[]
  status: AggregateStatus
  vreq: PostReqsToNetworkDetails
  successCount: number
  doubleSpendCount: number
  statusErrorCount: number
  serviceErrorCount: number
  /**
   * Any competing double spend txids reported for this txid
   */
  competingTxs: string[]
  /**
   * How many inputs the wallet's own check found spent, when that check ran.
   */
  inputsSpent?: number
}

/**
 * Indicates status of a new Action following a `createAction` or `signAction` in immediate mode:
 * When `acceptDelayedBroadcast` is falses.
 *
 * 'success': The action has been broadcast and accepted by the bitcoin processing network.
 * 'doubleSpend': The action has been confirmed to double spend one or more inputs, and by the "first-seen-rule" is the losing transaction.
 * 'invalidTx': The action was rejected by the processing network as an invalid bitcoin transaction.
 * 'serviceError': The broadcast services are currently unable to reach the bitcoin network. The action is now queued for delayed retries.
 *
 * 'invalid': The action was in an invalid state for processing, this status should never be seen by user code.
 * 'unknown': An internal processing error has occured, this status should never be seen by user code.
 *
 */
export type PostReqsToNetworkDetailsStatus =
  'success' | 'doubleSpend' | 'unknown' | 'invalid' | 'serviceError' | 'invalidTx'

export interface PostReqsToNetworkDetails {
  txid: string
  req: EntityProvenTxReq
  status: PostReqsToNetworkDetailsStatus
  /**
   * Any competing double spend txids reported for this txid
   */
  competingTxs?: string[]
}

export interface PostReqsToNetworkResult {
  status: 'success' | 'error'
  beef: Beef
  details: PostReqsToNetworkDetails[]
  log: string
}
