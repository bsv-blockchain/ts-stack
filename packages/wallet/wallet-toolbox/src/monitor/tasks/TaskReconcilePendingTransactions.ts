import { promiseFromSync } from '../../utility/promiseFromSync'
import { StorageReqWrite } from '../../storage/StorageReqWrite'
import { WalletError } from '../../sdk/WalletError'
import { Transaction } from '@bsv/sdk'
import { StatusForTxidResult } from '../../sdk/WalletServices.interfaces'
import { TransactionDispute } from '../../sdk/types'
import { competingTxidsFromRejection, LOCAL_PARENT_FAILED } from '../transactionDispute'
import { EntityProvenTxReq } from '../../storage/schema/entities'
import { TableProvenTxReq } from '../../storage/schema/tables'
import {
  applyCapturedTerminalFailure,
  failPendingDescendants,
  failCapturedPendingDescendants,
  quarantineReqInputs,
  quarantineReqInputsFromFailedParents
} from '../../storage/methods/reconcileFailedTransactionInputs'
import { StorageProvider } from '../../storage/StorageProvider'
import { TrxToken } from '../../sdk/WalletStorage.interfaces'
import { Monitor } from '../Monitor'
import {
  MAX_MONITOR_INTERVAL_MSECS,
  MAX_MONITOR_OFFSET,
  MAX_MONITOR_PAGE_SIZE,
  optionalMonitorInteger,
  requireMonitorInteger
} from '../monitorValidation'
import { WalletMonitorTask, captureMonitorReqWrite } from './WalletMonitorTask'

const REVIEW_STATUSES = ['callback', 'unmined', 'sending', 'unknown', 'unconfirmed'] as const

/** The failed local parents behind a verdict. A terminal provider result needs none. */
function verdictParents(providerResult: StatusForTxidResult | undefined, failedParentTxids: string[]): string[] {
  return providerResult?.terminal === true ? [] : failedParentTxids
}

interface ReconcilePendingCheckpoint {
  reviewed: number
  reconciled: number
  inputConflicts: number
  retained: number
  reviewLimit: number
  minAgeMinutes: number
  cycleComplete?: boolean
  resumeOffset?: number
  expectedProvenTxReqId?: number
  reviewLog?: string
}

interface AppliedTerminalVerdict {
  result: StatusForTxidResult
  /** Failed local parents, when the verdict comes from them and not from a provider. */
  parents: string[]
  descendants: string[]
}

/**
 * Poll durable transaction lifecycle state for aged, non-terminal requests.
 * This closes the gap where an Arcade rejection event was missed before the
 * monitor subscribed or while it was offline. Unknown/provider-error results
 * never mutate storage; only a provider's explicit terminal verdict does.
 */
export class TaskReconcilePendingTransactions extends WalletMonitorTask {
  static readonly taskName = 'ReconcilePendingTransactions'

  triggerNextMsecs: number

  constructor(
    monitor: Monitor,
    public triggerMsecs = Monitor.oneMinute * 12,
    public reviewLimit = 100,
    public minAgeMinutes = 60,
    public triggerQuickMsecs = Monitor.oneMinute
  ) {
    super(monitor, TaskReconcilePendingTransactions.taskName)
    requireMonitorInteger(triggerMsecs, 'triggerMsecs', 0, MAX_MONITOR_INTERVAL_MSECS)
    requireMonitorInteger(reviewLimit, 'reviewLimit', 1, MAX_MONITOR_PAGE_SIZE)
    requireMonitorInteger(minAgeMinutes, 'minAgeMinutes', 0, MAX_MONITOR_INTERVAL_MSECS / Monitor.oneMinute)
    requireMonitorInteger(triggerQuickMsecs, 'triggerQuickMsecs', 0, MAX_MONITOR_INTERVAL_MSECS)
    this.triggerNextMsecs = this.triggerQuickMsecs
  }

  trigger(nowMsecsSinceEpoch: number): { run: boolean } {
    return {
      run: this.triggerNextMsecs > 0 && nowMsecsSinceEpoch - this.lastRunMsecsSinceEpoch > this.triggerNextMsecs
    }
  }

  private async getCheckpoint(): Promise<
    | {
        resumeOffset: number
        expectedProvenTxReqId?: number
      }
    | undefined
  > {
    let events: Array<{ details?: string }> = []
    await this.storage.runAsStorageProvider(async sp => {
      events = await sp.findMonitorEvents({
        partial: { event: TaskReconcilePendingTransactions.taskName },
        orderDescending: true,
        paged: { limit: 5 }
      })
    })
    for (const event of events) {
      if (!event.details) continue
      try {
        const parsed = JSON.parse(event.details) as Partial<ReconcilePendingCheckpoint>
        if (parsed.cycleComplete === true) return undefined
        const resumeOffset = optionalMonitorInteger(parsed.resumeOffset, 0, MAX_MONITOR_OFFSET)
        if (resumeOffset !== undefined) {
          return {
            resumeOffset,
            expectedProvenTxReqId: optionalMonitorInteger(parsed.expectedProvenTxReqId, 1, MAX_MONITOR_OFFSET)
          }
        }
      } catch {
        continue
      }
    }
    return undefined
  }

  async runTask(): Promise<string> {
    const checkpoint = await this.getCheckpoint()
    // Proof checks and lifecycle events legitimately refresh updated_at while a
    // request remains pending. Use the immutable creation time so that routine
    // monitoring cannot postpone reconciliation forever.
    const createdBefore = new Date(Date.now() - this.minAgeMinutes * 60 * 1000)
    const reqs = await this.findReqsToReview(checkpoint)
    const eligible = reqs.filter(req => req.created_at <= createdBefore)
    const captures = new Map<number, StorageReqWrite | undefined>()
    const inactive = new Set<number>()
    for (const req of eligible) {
      try {
        const writes = await captureMonitorReqWrite(this, [req.txid], true)
        await writes?.assertCurrent()
        captures.set(req.provenTxReqId, writes)
      } catch (error) {
        if (WalletError.fromUnknown(error).code !== 'WERR_NOT_ACTIVE') throw error
        inactive.add(req.provenTxReqId)
      }
    }
    const observable = eligible.filter(req => !inactive.has(req.provenTxReqId))
    const provider =
      observable.length === 0
        ? undefined
        : await this.monitor.services.getStatusForTxids(observable.map(req => req.txid))
    const results = new Map(provider?.results.map(result => [result.txid, result]) ?? [])

    let reconciled = 0
    let inputConflicts = 0
    let reviewLog = ''
    const retained: TableProvenTxReq[] = []
    for (const req of reqs) {
      const result = results.get(req.txid)
      if (req.created_at > createdBefore || inactive.has(req.provenTxReqId)) {
        retained.push(req)
        continue
      }
      const applied = await this.applyTerminalVerdict(
        req,
        provider?.status === 'success' ? result : undefined,
        provider?.status === 'success' ? provider.name : undefined,
        createdBefore,
        captures.get(req.provenTxReqId)
      )
      if (!applied) {
        retained.push(req)
        continue
      }
      reconciled++
      if (applied.result.inputConflict === true) inputConflicts++
      reviewLog +=
        `reconciled ${req.provenTxReqId} ${req.txid} ${applied.result.providerStatus ?? 'terminal'} ` +
        `=> ${applied.result.inputConflict === true ? 'doubleSpend' : 'invalid'}\n`
    }

    const fullPage = reqs.length >= this.reviewLimit
    this.triggerNextMsecs = fullPage ? this.triggerQuickMsecs : this.triggerMsecs
    let resumeOffset: number | undefined
    let expectedProvenTxReqId: number | undefined
    if (fullPage) {
      if (retained.length === 0) {
        resumeOffset = reqs.sourceOffset ?? 0
      } else {
        resumeOffset = (reqs.sourceOffset ?? 0) + retained.length - 1
        expectedProvenTxReqId = retained.at(-1)?.provenTxReqId
      }
    }

    return JSON.stringify({
      reviewed: eligible.length,
      reconciled,
      inputConflicts,
      retained: retained.length,
      reviewLimit: this.reviewLimit,
      minAgeMinutes: this.minAgeMinutes,
      cycleComplete: !fullPage,
      ...(resumeOffset != null ? { resumeOffset } : {}),
      ...(expectedProvenTxReqId != null ? { expectedProvenTxReqId } : {}),
      reviewLog
    } satisfies ReconcilePendingCheckpoint)
  }

  private async findReqsToReview(
    checkpoint: { resumeOffset: number; expectedProvenTxReqId?: number } | undefined
  ): Promise<TableProvenTxReq[] & { sourceOffset?: number }> {
    let offset = checkpoint?.resumeOffset ?? 0
    if (checkpoint?.expectedProvenTxReqId != null) {
      const verify = await this.storage.findProvenTxReqs({
        partial: {},
        status: [...REVIEW_STATUSES],
        paged: { limit: 1, offset }
      })
      offset = verify[0]?.provenTxReqId === checkpoint.expectedProvenTxReqId ? offset + 1 : 0
    }
    const reqs = (await this.storage.findProvenTxReqs({
      partial: {},
      status: [...REVIEW_STATUSES],
      paged: { limit: this.reviewLimit, offset }
    })) as TableProvenTxReq[] & { sourceOffset?: number }
    reqs.sourceOffset = offset
    return reqs
  }

  private async applyTerminalVerdict(
    reqApi: TableProvenTxReq,
    providerResult: StatusForTxidResult | undefined,
    providerName: string | undefined,
    createdBefore: Date,
    writes?: StorageReqWrite
  ): Promise<AppliedTerminalVerdict | undefined> {
    if (writes != null)
      return await this.applyCapturedTerminalVerdict(reqApi, providerResult, providerName, createdBefore, writes)
    let applied: AppliedTerminalVerdict | undefined
    await this.storage.runAsStorageProvider(async sp => {
      await sp.transaction(async trx => {
        const req = new EntityProvenTxReq(reqApi)
        await req.refreshFromStorage(sp, trx)
        if (!REVIEW_STATUSES.includes(req.status as (typeof REVIEW_STATUSES)[number])) return
        if (req.created_at > createdBefore) return

        const failedParentTxids = await this.findFailedLocalParentTxids(req, sp, trx)
        const result =
          providerResult?.terminal === true
            ? providerResult
            : providerResult?.status === 'known' || providerResult?.status === 'mined'
              ? undefined
              : this.failedParentVerdict(req.txid, failedParentTxids)
        if (result == null) return
        const provider =
          providerResult?.terminal === true ? (providerName ?? 'transaction-status-provider') : 'local-storage'

        req.status = result.inputConflict === true ? 'doubleSpend' : 'invalid'
        req.addHistoryNote({
          when: new Date().toISOString(),
          what: 'proactiveTerminalReconciliation',
          provider,
          providerStatus: result.providerStatus,
          statusCode: result.statusCode,
          description: result.description,
          inputConflict: result.inputConflict === true,
          competingTxs: result.competingTxs?.join(',')
        })
        await req.updateStorageDynamicProperties(sp, trx)
        if (req.notify.transactionIds != null) {
          await sp.updateTransactionsStatus(req.notify.transactionIds, 'failed', trx)
        }
        if (result.inputConflict === true) {
          const quarantined = await quarantineReqInputs(req, sp, trx, undefined, { extraInfo: result.description })
          req.addHistoryNote({
            when: new Date().toISOString(),
            what: 'proactiveInputQuarantine',
            checked: quarantined.checked,
            confirmed: quarantined.staleConfirmed,
            ...(quarantined.staleOutpoints.length > 0 ? { outpoints: quarantined.staleOutpoints.join(',') } : {})
          })
          await req.updateStorageDynamicProperties(sp, trx)
        } else if (failedParentTxids.length > 0) {
          const quarantined = await quarantineReqInputsFromFailedParents(req, failedParentTxids, sp, trx)
          req.addHistoryNote({
            when: new Date().toISOString(),
            what: 'proactiveFailedParentQuarantine',
            checked: quarantined.checked,
            confirmed: quarantined.staleConfirmed,
            parentTxids: failedParentTxids.join(','),
            ...(quarantined.staleOutpoints.length > 0 ? { outpoints: quarantined.staleOutpoints.join(',') } : {})
          })
          await req.updateStorageDynamicProperties(sp, trx)
        }
        applied = {
          result,
          parents: verdictParents(providerResult, failedParentTxids),
          descendants: await failPendingDescendants([req.txid], sp, trx)
        }
      })
    })
    if (applied) {
      this.monitor.callOnTransactionStatusChanged(reqApi.txid, applied.result.providerStatus ?? 'REJECTED')
      this.reportDisputes(reqApi.txid, applied.result, applied.parents, applied.descendants)
    }
    return applied
  }

  private async applyCapturedTerminalVerdict(
    reqApi: TableProvenTxReq,
    providerResult: StatusForTxidResult | undefined,
    providerName: string | undefined,
    createdBefore: Date,
    writes: StorageReqWrite
  ): Promise<AppliedTerminalVerdict | undefined> {
    const provider = await this.storage.runAsStorageProvider(sp => promiseFromSync(() => sp))
    writes.assertProvider(provider)
    const req = new EntityProvenTxReq(reqApi)
    let plan: { result: StatusForTxidResult; parents: string[] } | undefined
    const recorded = await writes.request(req, async (current, trx) => {
      if (
        !REVIEW_STATUSES.includes(current.status as (typeof REVIEW_STATUSES)[number]) ||
        current.created_at > createdBefore
      )
        return false
      const parents = await this.findFailedLocalParentTxids(current, provider, trx)
      const result =
        providerResult?.terminal === true
          ? providerResult
          : providerResult?.status === 'known' || providerResult?.status === 'mined'
            ? undefined
            : this.failedParentVerdict(current.txid, parents)
      if (result == null) return false
      current.status = result.inputConflict === true ? 'doubleSpend' : 'invalid'
      current.notified = false
      current.addHistoryNote({
        when: new Date().toISOString(),
        what: 'proactiveTerminalReconciliation',
        provider: providerResult?.terminal === true ? (providerName ?? 'transaction-status-provider') : 'local-storage',
        providerStatus: result.providerStatus,
        statusCode: result.statusCode,
        description: result.description,
        inputConflict: result.inputConflict === true,
        competingTxs: result.competingTxs?.join(',')
      })
      plan = { result, parents }
    })
    if (!recorded || plan == null) return undefined
    const { result, parents } = plan
    const quarantined = await applyCapturedTerminalFailure(
      req,
      provider,
      writes,
      result.inputConflict === true,
      parents,
      { extraInfo: result.description }
    )
    if (result.inputConflict === true || parents.length)
      await writes.request(req, current => {
        return promiseFromSync(() => {
          current.addHistoryNote({
            when: new Date().toISOString(),
            what: result.inputConflict === true ? 'proactiveInputQuarantine' : 'proactiveFailedParentQuarantine',
            checked: quarantined.checked,
            confirmed: quarantined.staleConfirmed,
            ...(parents.length ? { parentTxids: parents.join(',') } : {}),
            ...(quarantined.staleOutpoints.length ? { outpoints: quarantined.staleOutpoints.join(',') } : {})
          })
        })
      })
    this.monitor.callOnTransactionStatusChanged(reqApi.txid, result.providerStatus ?? 'REJECTED')
    const descendants = await failCapturedPendingDescendants([req.txid], provider, writes)
    const disputeParents = verdictParents(providerResult, parents)
    this.reportDisputes(reqApi.txid, result, disputeParents, descendants)
    return { result, parents: disputeParents, descendants }
  }

  private async findFailedLocalParentTxids(
    req: EntityProvenTxReq,
    storage: StorageProvider,
    trx: TrxToken
  ): Promise<string[]> {
    const parentTxids = [
      ...new Set(
        Transaction.fromBinary(req.rawTx)
          .inputs.map(input => input.sourceTXID)
          .filter((txid): txid is string => txid != null && txid !== '')
      )
    ]
    const failed: string[] = []
    for (const txid of parentTxids) {
      const parentReqs = await storage.findProvenTxReqs({ partial: { txid }, trx })
      if (parentReqs.some(parent => parent.status === 'invalid' || parent.status === 'doubleSpend')) {
        failed.push(txid)
      }
    }
    return failed
  }

  /**
   * Tell the application that a transaction, and each pending transaction that
   * spends it, is terminally rejected.
   */
  private reportDisputes(txid: string, result: StatusForTxidResult, parents: string[], descendants: string[]): void {
    const when = new Date().toISOString()
    const dispute: TransactionDispute =
      parents.length > 0
        ? { txid, reason: 'ancestorFailed', source: 'reconcile', competingTxs: [], ancestorTxid: parents[0], when }
        : {
            txid,
            reason: result.inputConflict === true ? 'doubleSpend' : 'invalid',
            source: 'reconcile',
            ...(result.statusCode == null ? {} : { statusCode: result.statusCode }),
            competingTxs: competingTxidsFromRejection(result.competingTxs, result.description),
            ...(result.description == null || result.description === '' ? {} : { detail: result.description }),
            when
          }
    this.monitor.callOnTransactionDisputed(dispute)
    for (const descendant of descendants) {
      this.monitor.callOnTransactionStatusChanged(descendant, 'REJECTED')
      this.monitor.callOnTransactionDisputed({
        txid: descendant,
        reason: 'ancestorFailed',
        source: 'reconcile',
        competingTxs: [],
        ancestorTxid: txid,
        when
      })
    }
  }

  private failedParentVerdict(txid: string, failedParentTxids: string[]): StatusForTxidResult | undefined {
    if (failedParentTxids.length === 0) return undefined
    return {
      txid,
      status: 'unknown',
      depth: undefined,
      terminal: true,
      inputConflict: false,
      providerStatus: LOCAL_PARENT_FAILED,
      description: `Local parent request is terminal: ${failedParentTxids.join(',')}`.slice(0, 512)
    }
  }
}
