import { promiseFromSync } from '../../utility/promiseFromSync'
import { WalletError } from '../../sdk/WalletError'
import { WERR_NOT_ACTIVE } from '../../sdk/WERR_errors'
import { StorageReqWrite } from '../../storage/StorageReqWrite'
import { GetMerklePathResult } from '../../sdk'
import { EntityProvenTx, EntityProvenTxReq } from '../../storage/schema/entities'
import { TableProvenTxReq } from '../../storage/schema/tables'
import { ProvenTxReqStatus } from '../../sdk/types'
import { doubleSha256BE } from '../../utility/utilityHelpers'
import { asString } from '../../utility/utilityHelpers.noBuffer'
import { getCanonicalMerklePath } from '../../services/getCanonicalMerklePath'
import { Monitor } from '../Monitor'
import { MAX_MONITOR_INTERVAL_MSECS, requireMonitorInteger } from '../monitorValidation'
import { WalletMonitorTask, captureMonitorReqWrite } from './WalletMonitorTask'

/**
 * `TaskCheckForProofs` is a WalletMonitor task that retreives merkle proofs for
 * transactions.
 *
 * It is normally triggered by the Chaintracks new block header event.
 *
 * When a new block is found, cwi-external-services are used to obtain proofs for
 * any transactions that are currently in the 'unmined' or 'unknown' state.
 *
 * If a proof is obtained and validated, a new ProvenTx record is created and
 * the original ProvenTxReq status is advanced to 'notifying'.
 */
export class TaskCheckForProofs extends WalletMonitorTask {
  static readonly taskName = 'CheckForProofs'

  /**
   * An external service such as the chaintracks new block header
   * listener can set this true to cause
   */
  private static checkNowRequested = false
  static get checkNow(): boolean {
    return this.checkNowRequested
  }
  static set checkNow(value: boolean) {
    this.checkNowRequested = value
  }

  constructor(
    monitor: Monitor,
    public triggerMsecs = 0
  ) {
    super(monitor, TaskCheckForProofs.taskName)
    requireMonitorInteger(triggerMsecs, 'triggerMsecs', 0, MAX_MONITOR_INTERVAL_MSECS)
  }

  /**
   * Normally triggered by checkNow getting set by new block header found event from chaintracks
   */
  trigger(_nowMsecsSinceEpoch: number): { run: boolean } {
    return {
      run: TaskCheckForProofs.checkNow
      // Check only when checkNow flag is set.
      // || (this.triggerMsecs > 0 && nowMsecsSinceEpoch - this.lastRunMsecsSinceEpoch > this.triggerMsecs)
    }
  }

  async runTask(): Promise<string> {
    let log = ''
    const countsAsAttempt = TaskCheckForProofs.checkNow
    TaskCheckForProofs.checkNow = false

    const maxAcceptableHeight = this.monitor.lastNewHeader?.height
    if (maxAcceptableHeight === undefined) {
      return log
    }

    const limit = 100
    let offset = 0
    for (;;) {
      const reqs = await this.storage.findProvenTxReqs({
        partial: {},
        status: [...POLLED_STATUSES],
        paged: { limit, offset }
      })
      if (reqs.length === 0) break
      log += `${reqs.length} requests scanned for proofs\n`
      const r = await getProofs(this, reqs, maxAcceptableHeight, 2, countsAsAttempt, false)
      log += `${r.log}\n`
      if (reqs.length < limit) break
      offset += r.processed.filter(req => POLLED_STATUSES.has(req.status)).length
    }
    return log
  }
}

interface ProofRequestResult {
  log: string
  status: ProvenTxReqStatus
  proven?: TableProvenTxReq
  invalid?: TableProvenTxReq
}

const POLLED_STATUSES = new Set<ProvenTxReqStatus>([
  'callback',
  'unmined',
  'sending',
  'unknown',
  'unconfirmed',
  'unsent'
])

function requestIsReadyForProof(req: TableProvenTxReq, ignoreStatus: boolean): boolean {
  if (ignoreStatus || req.status === 'nosend') return true
  if (req.status === 'unsent') return new EntityProvenTxReq(req).awaitingRebroadcast
  return POLLED_STATUSES.has(req.status)
}

function rawTransactionMatchesTxid(req: EntityProvenTxReq): boolean {
  return req.rawTx != null && asString(doubleSha256BE(req.rawTx)) === req.txid
}

/** Merge an observation into the actual locked request. Concurrent attempts,
 * new notifications and advanced durable states survive a slow proof lookup. */
async function persistProofObservation(
  task: WalletMonitorTask,
  req: EntityProvenTxReq,
  before: TableProvenTxReq,
  writes: StorageReqWrite | undefined
): Promise<void> {
  if (writes == null) return await req.updateStorageDynamicProperties(task.storage)
  const observed = { ...req.toApi() }
  if (
    !(await writes.request(req, current => {
      return promiseFromSync(() => {
        current.mergeHistory(observed, undefined, true)
        const sameCycle =
          current.status === before.status && current.rebroadcastAttempts === (before.rebroadcastAttempts ?? 0)
        if (sameCycle) {
          const unchangedAttempts = current.attempts === before.attempts
          const delta = observed.attempts - before.attempts
          if (delta > 0) current.attempts = Math.min(Number.MAX_SAFE_INTEGER, current.attempts + delta)
          if (unchangedAttempts) {
            if (delta < 0) current.attempts = observed.attempts
            current.status = observed.status
            current.rebroadcastAttempts = observed.rebroadcastAttempts ?? 0
          }
        }
        if (observed.wasBroadcast) current.wasBroadcast = true
        if (!observed.notified) current.notified = false
      })
    }))
  )
    throw new WERR_NOT_ACTIVE('Proof observation lost its captured primary profiles')
}

async function completeLinkedRequest(
  task: WalletMonitorTask,
  req: EntityProvenTxReq,
  reqApi: TableProvenTxReq,
  log: string,
  writes: StorageReqWrite | undefined
): Promise<ProofRequestResult> {
  const before = { ...req.toApi() }
  log += `Already linked to provenTxId ${req.provenTxId}.\n`
  req.notified = false
  req.status = 'completed'
  await persistProofObservation(task, req, before, writes)
  return { log, status: req.status, ...(req.status === 'completed' ? { proven: reqApi } : {}) }
}

async function invalidateMalformedRequest(
  task: WalletMonitorTask,
  req: EntityProvenTxReq,
  reqApi: TableProvenTxReq,
  log: string,
  writes: StorageReqWrite | undefined
): Promise<ProofRequestResult> {
  const before = { ...req.toApi() }
  log += " rawTx doesn't hash to txid. status => invalid.\n"
  req.notified = false
  req.status = 'invalid'
  await persistProofObservation(task, req, before, writes)
  return { log, status: req.status, ...(req.status === 'invalid' ? { invalid: reqApi } : {}) }
}

async function applyProofTimeout(
  task: WalletMonitorTask,
  req: EntityProvenTxReq,
  reqApi: TableProvenTxReq,
  ignoreStatus: boolean,
  log: string,
  writes: StorageReqWrite | undefined
): Promise<ProofRequestResult | undefined> {
  const before = { ...req.toApi() }
  const limit =
    task.monitor.chain === 'main'
      ? task.monitor.options.unprovenAttemptsLimitMain
      : task.monitor.options.unprovenAttemptsLimitTest
  if (ignoreStatus || req.attempts <= limit) return undefined

  const maxRebroadcast = task.monitor.options.maxRebroadcastAttempts ?? 0
  const wasBroadcast = req.wasBroadcast
  const timedOutAttempts = req.attempts
  const timeout = req.applyProofTimeout(maxRebroadcast)
  if (timeout.action === 'hold') return undefined
  if (timeout.action === 'rebroadcast') {
    log += ` too many failed attempts ${timedOutAttempts}, resetting to unsent for rebroadcast (cycle ${timeout.rebroadcastAttempts})\n`
    await persistProofObservation(task, req, before, writes)
    return { log, status: req.status }
  }

  log += wasBroadcast
    ? ` too many failed attempts ${timedOutAttempts} and rebroadcast limit ${maxRebroadcast} reached, marking invalid\n`
    : ` too many failed attempts ${timedOutAttempts} and tx was never broadcast, marking invalid\n`
  await persistProofObservation(task, req, before, writes)
  return { log, status: req.status, ...(req.status === 'invalid' ? { invalid: reqApi } : {}) }
}

async function applyProvenTransaction(
  task: WalletMonitorTask,
  req: EntityProvenTxReq,
  provenTx: EntityProvenTx,
  writes: StorageReqWrite | undefined,
  before: TableProvenTxReq
): Promise<void> {
  await persistProofObservation(task, req, before, writes)
  await req.refreshFromStorage(task.storage)
  const { provenTxReqId, status, txid, attempts, history } = req.toApi()
  const { index, height, blockHash, merklePath, merkleRoot } = provenTx.toApi()
  const args = {
    provenTxReqId,
    status,
    txid,
    attempts,
    history,
    index,
    height,
    blockHash,
    merklePath,
    merkleRoot
  }
  const complete = async (provider: import('../../storage/StorageProvider').StorageProvider) =>
    writes == null
      ? await provider.updateProvenTxReqWithNewProvenTx(args)
      : await provider.updateProvenTxReqWithNewProvenTx(args, undefined, writes)
  const result =
    writes?.preparesOutsideManager === true
      ? await writes.prepare(complete)
      : await task.storage.runAsStorageProvider(complete)

  req.status = result.status
  req.apiHistory = result.history
  req.provenTxId = result.provenTxId
  if (result.notify != null) req.apiNotify = result.notify
  req.notified = result.notified ?? true

  task.monitor.callOnProvenTransaction({
    txid,
    txIndex: index,
    blockHeight: height,
    blockHash,
    merklePath,
    merkleRoot
  })
}

async function observeProof(
  task: WalletMonitorTask,
  req: EntityProvenTxReq,
  merklePathResult: GetMerklePathResult,
  countsAsAttempt: boolean
) {
  const attemptsBefore = req.attempts
  const provenTx = await EntityProvenTx.fromReq(
    req,
    merklePathResult,
    countsAsAttempt && req.status !== 'nosend' && req.status !== 'unsent',
    task.monitor.options.maxRebroadcastAttempts ?? 0,
    task.monitor.chaintracks
  )
  if (
    provenTx == null &&
    countsAsAttempt &&
    req.attempts === attemptsBefore &&
    ['callback', 'unmined', 'unknown', 'unconfirmed', 'sending'].includes(req.status)
  ) {
    req.attempts = Math.min(Number.MAX_SAFE_INTEGER, req.attempts + 1)
  }
  return provenTx
}

async function processProofRequest(
  task: WalletMonitorTask,
  reqApi: TableProvenTxReq,
  maxAcceptableHeight: number,
  indent: number,
  countsAsAttempt: boolean,
  ignoreStatus: boolean
): Promise<ProofRequestResult> {
  let log = `${' '.repeat(indent)}reqId ${reqApi.provenTxReqId} txid ${reqApi.txid}: `
  if (!requestIsReadyForProof(reqApi, ignoreStatus)) {
    return { log: `${log}status of '${reqApi.status}' is not ready to be proven.\n`, status: reqApi.status }
  }

  const req = new EntityProvenTxReq(reqApi)
  const writes = await captureMonitorReqWrite(task, [req.txid])
  await writes?.assertCurrent()
  if (req.provenTxId != null && Number.isInteger(req.provenTxId)) {
    return await completeLinkedRequest(task, req, reqApi, log, writes)
  }

  log += '\n'
  if (!rawTransactionMatchesTxid(req)) {
    return await invalidateMalformedRequest(task, req, reqApi, log, writes)
  }

  const timedOut = await applyProofTimeout(task, req, reqApi, ignoreStatus, log, writes)
  if (timedOut != null) return timedOut

  const before = { ...req.toApi() }
  const since = new Date()
  const merklePathResult: GetMerklePathResult = await getCanonicalMerklePath(
    task.monitor.services,
    task.monitor.chaintracksWithEvents || task.monitor.chaintracks,
    req.txid
  )
  if (merklePathResult.header != null && merklePathResult.header.height > maxAcceptableHeight) {
    log += ` ignoring possible proof from very new block at height ${merklePathResult.header.height} ${merklePathResult.header.hash}\n`
    return { log, status: req.status }
  }

  const provenTx = await observeProof(task, req, merklePathResult, countsAsAttempt)
  if (provenTx != null) await applyProvenTransaction(task, req, provenTx, writes, before)
  // An inconclusive poll must not refresh the queue timestamp and thereby
  // defer eligibility for a later authorized retry.
  if (provenTx == null && before.status === 'unsent') return { log, status: req.status }
  if (provenTx == null) await persistProofObservation(task, req, before, writes)
  else if (writes == null) await req.updateStorageDynamicProperties(task.storage)
  await req.refreshFromStorage(task.storage)
  log += req.historyPretty(since, indent + 2) + '\n'
  return {
    log,
    status: req.status,
    ...(req.status === 'completed' ? { proven: req.api } : {}),
    ...(req.status === 'invalid' ? { invalid: req.api } : {})
  }
}

/**
 * Process an array of table.ProvenTxReq (typically with status 'unmined' or 'unknown')
 *
 * If req is invalid, set status 'invalid'
 *
 * Verify the requests are valid, lookup proofs or updated transaction status using the array of getProofServices,
 *
 * When proofs are found, create new ProvenTxApi records and transition the requests' status to 'unconfirmed' or 'notifying',
 * depending on chaintracks succeeding on proof verification.
 *
 * Increments attempts if proofs where requested.
 *
 * @param reqs
 * @returns reqs partitioned by status
 */
export async function getProofs(
  task: WalletMonitorTask,
  reqs: TableProvenTxReq[],
  maxAcceptableHeight: number,
  indent = 0,
  countsAsAttempt = false,
  ignoreStatus = false
): Promise<{
  proven: TableProvenTxReq[]
  invalid: TableProvenTxReq[]
  processed: Array<{ provenTxReqId: number; status: ProvenTxReqStatus }>
  log: string
}> {
  const proven: TableProvenTxReq[] = []
  const invalid: TableProvenTxReq[] = []
  const processed: Array<{ provenTxReqId: number; status: ProvenTxReqStatus }> = []

  let log = ''
  for (const reqApi of reqs) {
    const retainedStatus = reqApi.status
    let result: ProofRequestResult
    try {
      result = await processProofRequest(task, reqApi, maxAcceptableHeight, indent, countsAsAttempt, ignoreStatus)
    } catch (error) {
      if (WalletError.fromUnknown(error).code !== 'WERR_NOT_ACTIVE') throw error
      result = { status: retainedStatus, log: `reqId ${reqApi.provenTxReqId} deferred to its current primary\n` }
    }
    log += result.log
    if (result.proven != null) proven.push(result.proven)
    if (result.invalid != null) invalid.push(result.invalid)
    processed.push({ provenTxReqId: reqApi.provenTxReqId, status: result.status })
  }

  return { proven, invalid, processed, log }
}
