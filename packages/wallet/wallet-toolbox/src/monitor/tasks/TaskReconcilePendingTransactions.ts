import { promiseFromSync } from '../../utility/promiseFromSync'
import { StorageReqWrite } from '../../storage/StorageReqWrite'
import { WalletError } from '../../sdk/WalletError'
import { Transaction } from '@bsv/sdk'
import { StatusForTxidResult } from '../../sdk/WalletServices.interfaces'
import { TransactionDispute } from '../../sdk/types'
import { LOCAL_PARENT_FAILED, transactionDisputeFromReq } from '../transactionDispute'
import { RECONCILE_TERMINAL_NOTE, terminalNoteWhen } from '../../utility/terminalReqNotes'
import {
  addDisputeRecord,
  ancestorFailedDispute,
  evidenceOf,
  rejectionDispute
} from '../../utility/transactionDisputeRecord'
import { EntityProvenTxReq } from '../../storage/schema/entities'
import { TableProvenTxReq } from '../../storage/schema/tables'
import {
  applyCapturedTerminalFailure,
  ancestorDisputedNote,
  failPendingDescendants,
  failCapturedPendingDescendants,
  failedReqSnapshot,
  FailedInputReconciliationResult,
  FailedReqSnapshot,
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

const REVIEW_STATUSES = ['callback', 'unmined', 'sending', 'unknown', 'unconfirmed', 'unsent'] as const

function eligibleForReview(req: EntityProvenTxReq): boolean {
  if (req.status === 'unsent') return req.awaitingRebroadcast
  return REVIEW_STATUSES.includes(req.status as (typeof REVIEW_STATUSES)[number])
}

/** The note field that names the failed local parents behind a verdict, if any. */
function verdictParentsNote(
  providerResult: StatusForTxidResult | undefined,
  failedParentTxids: string[]
): { parentTxids?: string } {
  const parents = verdictParents(providerResult, failedParentTxids)
  return parents.length > 0 ? { parentTxids: parents.join(',') } : {}
}

/** What the failed local parents say of a verdict. */
interface VerdictAncestor {
  /** True when the verdict comes from failed local parents and not from a provider. */
  local: boolean
  /** False when the network rejected none of those parents. */
  disputed: boolean
  /** The first parent that the network rejected. */
  ancestorTxid?: string
}

/** The dispute that a terminal verdict means, or undefined for a verdict of the wallet itself. */
function verdictDispute(
  txid: string,
  result: StatusForTxidResult,
  ancestor: VerdictAncestor
): TransactionDispute | undefined {
  if (ancestor.local) {
    return ancestor.disputed ? ancestorFailedDispute(txid, 'reconcile', ancestor.ancestorTxid) : undefined
  }
  const evidence = evidenceOf({
    what: RECONCILE_TERMINAL_NOTE,
    providerStatus: result.providerStatus,
    statusCode: result.statusCode,
    description: result.description,
    competingTxs: result.competingTxs?.join(',')
  })
  return rejectionDispute(txid, 'reconcile', result.inputConflict === true, evidence)
}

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
 * This closes the gap where a BSV Broadcaster rejection event was missed before the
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

  private async captureEligible(eligible: TableProvenTxReq[]) {
    const captures = new Map<number, StorageReqWrite | undefined>()
    for (const req of eligible) {
      try {
        const writes = await captureMonitorReqWrite(this, [req.txid], true)
        await writes?.assertCurrent()
        captures.set(req.provenTxReqId, writes)
      } catch (error) {
        if (WalletError.fromUnknown(error).code !== 'WERR_NOT_ACTIVE') throw error
      }
    }
    const observable = eligible.filter(req => captures.has(req.provenTxReqId))
    return { captures, observable }
  }

  async runTask(): Promise<string> {
    const checkpoint = await this.getCheckpoint()
    // Proof checks and lifecycle events legitimately refresh updated_at while a
    // request remains pending. Use the immutable creation time so that routine
    // monitoring cannot postpone reconciliation forever.
    const createdBefore = new Date(Date.now() - this.minAgeMinutes * 60 * 1000)
    const reqs = await this.findReqsToReview(checkpoint)
    const eligible = reqs.filter(
      req => req.created_at <= createdBefore && eligibleForReview(new EntityProvenTxReq(req))
    )
    const { captures, observable } = await this.captureEligible(eligible)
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
      if (!captures.has(req.provenTxReqId)) {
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
    let written: FailedReqSnapshot | undefined
    const failed: FailedReqSnapshot[] = []
    await this.storage.runAsStorageProvider(async sp => {
      await sp.transaction(async trx => {
        const req = new EntityProvenTxReq(reqApi)
        await req.refreshFromStorage(sp, trx)
        if (!eligibleForReview(req)) return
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

        const ancestor = await this.verdictAncestor(providerResult, failedParentTxids, sp, trx)
        const ancestorDisputed = ancestor.disputed
        req.status = result.inputConflict === true ? 'doubleSpend' : 'invalid'
        req.addHistoryNote({
          when: terminalNoteWhen(req.history.notes),
          what: RECONCILE_TERMINAL_NOTE,
          provider,
          providerStatus: result.providerStatus,
          statusCode: result.statusCode,
          description: result.description,
          inputConflict: result.inputConflict === true,
          competingTxs: result.competingTxs?.join(','),
          ...verdictParentsNote(providerResult, failedParentTxids),
          ...ancestorDisputedNote(ancestorDisputed)
        })
        addDisputeRecord(req, verdictDispute(req.txid, result, ancestor))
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
        written = failedReqSnapshot(req)
        applied = {
          result,
          parents: verdictParents(providerResult, failedParentTxids),
          descendants: await failPendingDescendants([req.txid], sp, trx, { failed, ancestorDisputed })
        }
      })
    })
    // One storage transaction holds all of these writes. Report after it commits.
    if (applied != null && written != null) this.reportVerdict(reqApi.txid, applied.result, written)
    this.monitor.reportFailedDescendants(failed)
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
    let plan:
      | { result: StatusForTxidResult; parents: string[]; written: FailedReqSnapshot; ancestorDisputed: boolean }
      | undefined
    const recorded = await writes.request(req, async (current, trx) => {
      // An attempt for another profile can precede this one and roll back.
      plan = undefined
      if (!eligibleForReview(current) || current.created_at > createdBefore) return false
      const parents = await this.findFailedLocalParentTxids(current, provider, trx)
      const result =
        providerResult?.terminal === true
          ? providerResult
          : providerResult?.status === 'known' || providerResult?.status === 'mined'
            ? undefined
            : this.failedParentVerdict(current.txid, parents)
      if (result == null) return false
      const ancestor = await this.verdictAncestor(providerResult, parents, provider, trx)
      const ancestorDisputed = ancestor.disputed
      current.status = result.inputConflict === true ? 'doubleSpend' : 'invalid'
      current.notified = false
      current.addHistoryNote({
        when: terminalNoteWhen(current.history.notes),
        what: RECONCILE_TERMINAL_NOTE,
        provider: providerResult?.terminal === true ? (providerName ?? 'transaction-status-provider') : 'local-storage',
        providerStatus: result.providerStatus,
        statusCode: result.statusCode,
        description: result.description,
        inputConflict: result.inputConflict === true,
        competingTxs: result.competingTxs?.join(','),
        ...verdictParentsNote(providerResult, parents),
        ...ancestorDisputedNote(ancestorDisputed)
      })
      addDisputeRecord(current, verdictDispute(current.txid, result, ancestor))
      plan = { result, parents, written: failedReqSnapshot(current), ancestorDisputed }
    })
    if (!recorded || plan == null) return undefined
    const { result, parents, written, ancestorDisputed } = plan
    // The verdict is durable now, and no later poll reviews the request:
    // report it even if the next step throws. That step marks the action
    // failed, so in the normal case the wallet query lists the transaction
    // before the application hears of it.
    let quarantined: FailedInputReconciliationResult
    try {
      quarantined = await applyCapturedTerminalFailure(req, provider, writes, result.inputConflict === true, parents, {
        extraInfo: result.description
      })
    } finally {
      this.reportVerdict(reqApi.txid, result, written)
    }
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
    const failed: FailedReqSnapshot[] = []
    let descendants: string[]
    try {
      descendants = await failCapturedPendingDescendants([req.txid], provider, writes, { failed, ancestorDisputed })
    } finally {
      // Each descendant commits on its own; report those that did.
      this.monitor.reportFailedDescendants(failed)
    }
    return { result, parents: verdictParents(providerResult, parents), descendants }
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
   * What the failed local parents say of a verdict.
   *
   * `disputed` is false when the verdict comes only from failed local parents
   * and the network rejected none of them: the wallet itself declared each
   * parent invalid, for example for a proof that never arrived. Such a verdict,
   * and the failures that follow from it, are not disputes.
   *
   * `ancestorTxid` is the first parent that the network rejected.
   */
  private async verdictAncestor(
    providerResult: StatusForTxidResult | undefined,
    failedParentTxids: string[],
    storage: StorageProvider,
    trx: TrxToken
  ): Promise<VerdictAncestor> {
    const parents = verdictParents(providerResult, failedParentTxids)
    if (parents.length === 0) return { local: false, disputed: true }
    const reqs = await Promise.all(
      parents.map(async txid => await storage.findProvenTxReqs({ partial: { txid }, trx }))
    )
    const ancestorTxid = parents.find((_, index) =>
      reqs[index].some(parent => transactionDisputeFromReq(parent) != null)
    )
    return { local: true, disputed: ancestorTxid != null, ...(ancestorTxid == null ? {} : { ancestorTxid }) }
  }

  /** Tell the application that the wallet wrote a terminal verdict for a transaction. */
  private reportVerdict(txid: string, result: StatusForTxidResult, written: FailedReqSnapshot): void {
    this.monitor.callOnTransactionStatusChanged(txid, result.providerStatus ?? 'REJECTED')
    this.monitor.reportDisputedReq(written)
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
