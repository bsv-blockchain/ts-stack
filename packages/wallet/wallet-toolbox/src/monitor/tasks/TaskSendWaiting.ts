import { MAXIMUM_SEND_WITH_TRANSACTIONS } from '@bsv/sdk/wallet/validationHelpers'
import { SendWithResult } from '@bsv/sdk'
import { ScheduledProofUnavailable } from '../../storage/methods/repairBeefProofs'
import { NoActiveRequestProfile, NoCommonScheduledOwner, ScheduledRequestChanged } from '../../storage/StorageReqWrite'
import { allowScheduledGroup, validScheduledRequests } from './scheduledBroadcast'
import { Monitor } from '../Monitor'
import { WalletMonitorTask, captureMonitorReqWrite } from './WalletMonitorTask'
import { attemptToPostReqsToNetwork } from '../../storage/methods/attemptToPostReqsToNetwork'
import { aggregateActionResults } from '../../utility/aggregateResults'
import { ProvenTxReqStatus } from '../../sdk/types'
import { verifyTruthy } from '../../utility/utilityHelpers'
import { TableProvenTxReq } from '../../storage/schema/tables/TableProvenTxReq'
import { EntityProvenTxReq } from '../../storage/schema/entities/EntityProvenTxReq'
import {
  MAX_MONITOR_INTERVAL_MSECS,
  MAX_MONITOR_OFFSET,
  MAX_MONITOR_PAGE_SIZE,
  requireMonitorInteger
} from '../monitorValidation'
import { WERR_INVALID_PARAMETER } from '../../sdk/WERR_errors'

class DeferredBroadcast extends Error {}

/** Only preparation can defer a group. A failure after handoff may hide a submission. */
function preparationError(error: unknown): unknown {
  if (error instanceof ScheduledProofUnavailable) return new DeferredBroadcast('parent proof unavailable')
  if (error instanceof ScheduledRequestChanged) return new DeferredBroadcast('scheduled request changed')
  if (error instanceof NoCommonScheduledOwner)
    return new DeferredBroadcast('no shared active owner for atomic broadcast')
  if (error instanceof NoActiveRequestProfile) return new DeferredBroadcast('no active wallet profile')
  return error
}

const MAX_ATOMIC_BROADCAST_TXIDS = MAXIMUM_SEND_WITH_TRANSACTIONS

interface ExpandedWaitingRequests {
  reqs: TableProvenTxReq[]
  oversizedBatches: number
  deferredGroups: number
}

export class TaskSendWaiting extends WalletMonitorTask {
  static readonly taskName = 'SendWaiting'

  private readonly offsets = { both: 0, unsent: 0 }
  private deferred = false
  lastSendingRunMsecsSinceEpoch: number | undefined
  includeSending: boolean = true
  triggerNextMsecs: number

  /**
   * @param monitor Wallet monitor owning this task.
   * @param triggerMsecs Normal interval between SendWaiting runs when no backlog remains.
   * @param agedMsecs Minimum age a request must reach before this task will attempt to send it.
   * @param sendingMsecs Minimum interval before stale `sending` requests are included again.
   * @param triggerQuickMsecs Follow-up interval used when a full chunk was consumed and more work may remain.
   * @param chunkLimit Maximum number of waiting requests to fetch and inspect in a single run.
   */
  constructor(
    monitor: Monitor,
    public triggerMsecs = Monitor.oneSecond * 8,
    public agedMsecs = Monitor.oneSecond * 7,
    public sendingMsecs = Monitor.oneMinute * 5,
    public triggerQuickMsecs = Monitor.oneSecond * 1,
    public chunkLimit = 100
  ) {
    super(monitor, TaskSendWaiting.taskName)
    requireMonitorInteger(triggerMsecs, 'triggerMsecs', 0, MAX_MONITOR_INTERVAL_MSECS)
    requireMonitorInteger(agedMsecs, 'agedMsecs', 0, MAX_MONITOR_INTERVAL_MSECS)
    requireMonitorInteger(sendingMsecs, 'sendingMsecs', 0, MAX_MONITOR_INTERVAL_MSECS)
    requireMonitorInteger(triggerQuickMsecs, 'triggerQuickMsecs', 0, MAX_MONITOR_INTERVAL_MSECS)
    requireMonitorInteger(chunkLimit, 'chunkLimit', 1, MAX_MONITOR_PAGE_SIZE)
    this.triggerNextMsecs = this.triggerQuickMsecs
  }

  trigger(nowMsecsSinceEpoch: number): { run: boolean } {
    this.includeSending =
      !this.lastSendingRunMsecsSinceEpoch || nowMsecsSinceEpoch > this.lastSendingRunMsecsSinceEpoch + this.sendingMsecs
    const run = nowMsecsSinceEpoch > this.lastRunMsecsSinceEpoch + this.triggerNextMsecs
    if (run && this.includeSending) this.lastSendingRunMsecsSinceEpoch = nowMsecsSinceEpoch
    return { run }
  }

  async runTask(): Promise<string> {
    let log = ''
    const nowMsecsSinceEpoch = Date.now()
    const agedLimit = new Date(nowMsecsSinceEpoch - this.agedMsecs)
    const status: ProvenTxReqStatus[] = this.includeSending ? ['unsent', 'sending'] : ['unsent']
    const mode = this.includeSending ? 'both' : 'unsent'
    const offset = this.offsets[mode]
    const reqs = await this.storage.findProvenTxReqs({
      partial: {},
      status,
      paged: { limit: this.chunkLimit, offset }
    })

    const count = reqs.length
    this.deferred = false
    if (count > 0) {
      log += `${count} reqs with status ${status.join(' or ')}\n`
      const expanded = await this.expandBatches(reqs, status)
      const filteredReqs = expanded.reqs
      if (expanded.oversizedBatches > 0) {
        log += `  Skipped ${expanded.oversizedBatches} oversized atomic broadcast batch(es); operator recovery is required.\n`
      }
      if (expanded.deferredGroups > 0) {
        log += `  Deferred ${expanded.deferredGroups} additional request group(s) to preserve the per-run broadcast bound.\n`
      }
      const agedReqs = this.filterAgedReqs(filteredReqs, agedLimit)
      log += `  Of those reqs, ${agedReqs.length} where last updated before ${agedLimit.toISOString()}.\n`
      log += await this.processUnsent(agedReqs, 2)
      this.deferred ||=
        expanded.oversizedBatches > 0 || expanded.deferredGroups > 0 || agedReqs.length < filteredReqs.length

      this.triggerNextMsecs = this.nextDelay(expanded, count, agedReqs.length, nowMsecsSinceEpoch)
    } else {
      this.triggerNextMsecs = this.triggerMsecs
    }

    // One page per tick. Revisit the front after the tail, including when
    // successful groups disappear and shift earlier rows in the queue.
    const next = offset + count
    this.offsets[mode] = count === this.chunkLimit && this.deferred && next <= MAX_MONITOR_OFFSET ? next : 0
    return log
  }

  private nextDelay(expanded: ExpandedWaitingRequests, count: number, agedCount: number, now: number): number {
    if (expanded.reqs.length === 0 && expanded.oversizedBatches > 0) return this.triggerMsecs
    if (count >= this.chunkLimit || expanded.deferredGroups > 0) return this.triggerQuickMsecs
    if (agedCount === expanded.reqs.length) return this.triggerMsecs
    // A damaged timestamp or a clock ahead of this host must not schedule
    // the next pass at NaN or postpone unrelated work indefinitely.
    if (this.monitor.options?.requireProvenAncestors && expanded.reqs.some(req => this.updatedAt(req) > now)) {
      return this.triggerMsecs
    }
    return Math.max(...expanded.reqs.map(req => verifyTruthy(req.updated_at).getTime() + this.agedMsecs - now), 0)
  }

  private async expandBatches(reqs: TableProvenTxReq[], status: ProvenTxReqStatus[]): Promise<ExpandedWaitingRequests> {
    const expanded: TableProvenTxReq[] = []
    const seenReqIds = new Set<number>()
    const seenBatches = new Set<string>()
    let oversizedBatches = 0
    let deferredGroups = 0

    for (const req of reqs) {
      if (seenReqIds.has(req.provenTxReqId)) continue

      if (!req.batch) {
        seenReqIds.add(req.provenTxReqId)
        if (expanded.length < MAX_ATOMIC_BROADCAST_TXIDS) expanded.push(req)
        else deferredGroups++
        continue
      }
      if (seenBatches.has(req.batch)) {
        continue
      }

      seenBatches.add(req.batch)
      const batchReqs = await this.storage.findProvenTxReqs({
        partial: { batch: req.batch },
        status,
        paged: { limit: MAX_ATOMIC_BROADCAST_TXIDS + 1, offset: 0 }
      })

      for (const batchReq of batchReqs) seenReqIds.add(batchReq.provenTxReqId)
      if (batchReqs.length > MAX_ATOMIC_BROADCAST_TXIDS) {
        oversizedBatches++
        continue
      }

      const newBatchReqs = batchReqs.filter(
        batchReq => !expanded.some(candidate => candidate.provenTxReqId === batchReq.provenTxReqId)
      )
      if (expanded.length + newBatchReqs.length > MAX_ATOMIC_BROADCAST_TXIDS) {
        deferredGroups++
        continue
      }

      expanded.push(...newBatchReqs)
    }

    return { reqs: expanded, oversizedBatches, deferredGroups }
  }

  private updatedAt(req: TableProvenTxReq): number {
    if (!this.monitor.options?.requireProvenAncestors) return verifyTruthy(req.updated_at).getTime()
    const time = req.updated_at instanceof Date ? req.updated_at.getTime() : Number.NaN
    return Number.isSafeInteger(time) && time > 0 ? time : Number.POSITIVE_INFINITY
  }

  private filterAgedReqs(reqs: TableProvenTxReq[], agedLimit: Date): TableProvenTxReq[] {
    const agedReqs: TableProvenTxReq[] = []
    const seenBatches = new Set<string>()

    for (const req of reqs) {
      if (!req.batch) {
        if (this.updatedAt(req) < agedLimit.getTime()) agedReqs.push(req)
        continue
      }

      if (seenBatches.has(req.batch)) continue
      seenBatches.add(req.batch)

      const batchReqs = reqs.filter(candidate => candidate.batch === req.batch)
      const youngestUpdatedAt = Math.max(...batchReqs.map(batchReq => this.updatedAt(batchReq)))
      if (youngestUpdatedAt < agedLimit.getTime()) {
        agedReqs.push(...batchReqs)
      }
    }

    return agedReqs
  }

  /**
   * Process an array of 'unsent' status table.ProvenTxReq
   *
   * Send rawTx to transaction processor(s), requesting proof callbacks when possible.
   *
   * Set status 'invalid' if req is invalid.
   *
   * Set status to 'callback' on successful network submission with callback service.
   *
   * Set status to 'unmined' on successful network submission without callback service.
   *
   * Add mapi responses to database table if received.
   *
   * Increments attempts if sending was attempted.
   *
   * @param reqApis
   */
  async processUnsent(reqApis: TableProvenTxReq[], indent = 0): Promise<string> {
    if (!Array.isArray(reqApis) || reqApis.length > MAX_ATOMIC_BROADCAST_TXIDS) {
      throw new WERR_INVALID_PARAMETER('reqApis', `an array of at most ${MAX_ATOMIC_BROADCAST_TXIDS} requests`)
    }
    const txids = reqApis.map(r => r.txid)
    const logs = this.initializeRequestLogs(reqApis)
    const selected = new Map(reqApis.map(r => [r.provenTxReqId, r]))
    const groupedReqIds = new Set<number>()

    for (const reqApi of reqApis) {
      try {
        await this.processUnsentRequest(reqApi, selected, groupedReqIds, logs)
      } catch (error) {
        if (!(error instanceof DeferredBroadcast)) throw error
        this.deferred = true
        logs[reqApi.txid] += ' deferred: ' + error.message
      }
    }

    let log = ''
    for (const txid of txids) {
      log += `${' '.repeat(indent)}${logs[txid]}\n`
    }
    return log
  }

  private initializeRequestLogs(reqApis: TableProvenTxReq[]): Record<string, string> {
    const logs: Record<string, string> = {}
    for (let i = 0; i < reqApis.length; i++) {
      const req = reqApis[i]
      logs[req.txid] = `${i} reqId=${req.provenTxReqId} attempts=${req.attempts} txid=${req.txid}:`
    }
    return logs
  }

  private async processUnsentRequest(
    reqApi: TableProvenTxReq,
    selected: Map<number, TableProvenTxReq>,
    groupedReqIds: Set<number>,
    logs: Record<string, string>
  ): Promise<void> {
    if (groupedReqIds.has(reqApi.provenTxReqId)) {
      logs[reqApi.txid] += ' processed with batch'
      return
    }
    if (reqApi.status !== 'unsent' && reqApi.status !== 'sending') {
      logs[reqApi.txid] += ` status now ${reqApi.status}`
      return
    }

    const req = new EntityProvenTxReq(reqApi)
    const reqs = await this.expandRequestBatch(req, selected, groupedReqIds, logs)
    // An unsent request still gets its final scheduled cycle. An uncertain
    // reply at the configured ceiling remains eligible only for proof lookup.
    if (
      reqs.some(
        row =>
          row.status === 'sending' && row.holdUnconfirmedSubmission(this.monitor.options?.maxRebroadcastAttempts ?? 0)
      )
    ) {
      throw new DeferredBroadcast('unconfirmed submission at retry limit')
    }
    const result = await this.postGroup(reqs)
    for (const detail of result.details) {
      logs[detail.txid] += ` req.status ${detail.req.status} post.status ${detail.status}`
    }

    if (this.monitor.onTransactionBroadcasted != null) {
      const aggregateResults = await this.storage.runAsStorageProvider(async sp => {
        const actions: SendWithResult[] = [{ txid: req.txid, status: 'sending' }]
        const { rar } = await aggregateActionResults(sp, actions, result)
        return rar
      })
      this.monitor.callOnBroadcastedTransaction(aggregateResults[0])
    }
  }

  private async postGroup(reqs: EntityProvenTxReq[]) {
    const strict = this.monitor.options?.requireProvenAncestors === true
    if (strict && !validScheduledRequests(reqs)) throw new DeferredBroadcast('invalid scheduled request')
    const writes = await captureMonitorReqWrite(
      this,
      reqs.map(req => req.txid)
    )
    if (strict && !writes) throw new DeferredBroadcast('no captured wallet owner')
    let handingOff = false
    const post = async (sp: import('../../storage/StorageProvider').StorageProvider) => {
      writes?.assertProvider(sp)
      return await attemptToPostReqsToNetwork(
        sp,
        reqs,
        undefined,
        undefined,
        writes,
        (beef, txids) => {
          if (!allowScheduledGroup(reqs, beef, txids, this.monitor.options?.allowScheduledBroadcast, strict)) {
            throw new DeferredBroadcast('incomplete or held broadcast group')
          }
          return () => {
            handingOff = true
          }
        },
        strict
      )
    }
    let result
    try {
      result =
        writes?.preparesOutsideManager === true
          ? await writes.prepare(post)
          : await this.storage.runAsStorageProvider(post)
    } catch (error) {
      throw handingOff ? error : preparationError(error)
    }

    if (!handingOff && reqs.length > 1) throw new DeferredBroadcast('incomplete or held broadcast group')
    return result
  }

  private async expandRequestBatch(
    req: EntityProvenTxReq,
    selected: Map<number, TableProvenTxReq>,
    groupedReqIds: Set<number>,
    logs: Record<string, string>
  ): Promise<EntityProvenTxReq[]> {
    if (!req.batch) return [req]

    logs[req.txid] += ` batch ${req.batch}`
    // Process the entire batch together for efficient BEEF generation.
    const batchReqApis = await this.storage.findProvenTxReqs({
      partial: { batch: req.batch },
      status: ['unsent', 'sending', 'unprocessed', 'nosend'],
      paged: { limit: MAX_ATOMIC_BROADCAST_TXIDS + 1, offset: 0 }
    })
    if (batchReqApis.length > MAX_ATOMIC_BROADCAST_TXIDS) {
      throw new WERR_INVALID_PARAMETER(
        'batch',
        `at most ${MAX_ATOMIC_BROADCAST_TXIDS} requests in one atomic broadcast batch`
      )
    }
    const expected = [...selected.values()].filter(row => row.batch === req.batch)
    for (const row of expected) groupedReqIds.add(row.provenTxReqId)
    if (
      expected.length !== batchReqApis.length ||
      batchReqApis.some(row => {
        const prior = selected.get(row.provenTxReqId)
        return (
          prior == null ||
          prior.batch !== req.batch ||
          prior.txid !== row.txid ||
          prior.status !== row.status ||
          +prior.updated_at !== +row.updated_at ||
          (!this.includeSending && row.status === 'sending')
        )
      })
    ) {
      throw new DeferredBroadcast('mixed or changed atomic batch')
    }
    return batchReqApis.map(row => new EntityProvenTxReq(row))
  }
}
