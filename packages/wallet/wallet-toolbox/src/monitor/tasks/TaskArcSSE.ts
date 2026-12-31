import { sha256 } from '@bsv/sdk/primitives/Hash'
import { toArray, toHex } from '@bsv/sdk/primitives/utils'
import { promiseFromSync, awaitFromSync, awaitVoidFromSync } from '../../utility/promiseFromSync'
import { WalletError } from '../../sdk/WalletError'
import { WERR_NOT_ACTIVE } from '../../sdk/WERR_errors'
import { StorageReqWrite } from '../../storage/StorageReqWrite'
import { ProvenTxReqTerminalStatus, ReqHistoryNote, TransactionDispute } from '../../sdk/types'
import { competingTxidsFromRejection } from '../../utility/competingTxids'
import type { StorageProvider } from '../../storage/StorageProvider'
import { ARC_SSE_TERMINAL_NOTE, terminalNoteWhen } from '../../utility/terminalReqNotes'
import { addDisputeRecord, evidenceOf, rejectionDispute } from '../../utility/transactionDisputeRecord'
import { EntityProvenTx } from '../../storage/schema/entities'
import { EntityProvenTxReq } from '../../storage/schema/entities/EntityProvenTxReq'
import { ArcSSEClient, ArcSSEEvent } from '../../services/providers/ArcSSEClient'
import { Monitor } from '../Monitor'
import { WalletMonitorTask, captureMonitorReqWrite } from './WalletMonitorTask'
import { Services } from '../../services/Services'
import {
  quarantineReqInputs,
  applyCapturedTerminalFailure,
  failPendingDescendants,
  failCapturedPendingDescendants,
  failedReqSnapshot,
  FailedInputReconciliationResult,
  FailedReqSnapshot
} from '../../storage/methods/reconcileFailedTransactionInputs'
import { classifyArcadeRejection, type ArcadeRejectionClassification } from '../../services/providers/arcadeStatus'
import { safeDiagnostic } from '../../services/chaintracker/chaintracks/util/safeDiagnostic'
import { getCanonicalMerklePath } from '../../services/getCanonicalMerklePath'

interface ArcadeStatusNote extends ReqHistoryNote {
  when: string
  what: string
  arcStatus: string
  arcTimestamp?: string
  statusCode?: number
  extraInfo?: string
  /** Comma-separated txids of the transactions that spend the same inputs. */
  competingTxs?: string
}

/** The dispute that a terminal rejection event means. */
function sseDispute(
  txid: string,
  note: ArcadeStatusNote,
  classification: ArcadeRejectionClassification
): TransactionDispute {
  return rejectionDispute(txid, 'arcSSE', classification.inputConflict, evidenceOf(note))
}

/**
 * Monitor task that receives transaction status updates from BSV Broadcaster via SSE
 * and processes them — including fetching merkle proofs directly from BSV Broadcaster
 * when transactions are MINED.
 */
export class TaskBsvBroadcasterSSE extends WalletMonitorTask {
  /** Kept as `ArcadeSSE`: task names are stored and used to address tasks, so they do not follow the rename. */
  static readonly taskName = 'ArcadeSSE'

  private cursorEvent: string | undefined
  private reconnectAfter: number | undefined
  private reconnectDelay = Monitor.oneSecond * 5
  sseClient: ArcSSEClient | null = null
  private readonly pendingEvents: Array<{
    event: ArcSSEEvent
    acknowledge: () => void
    reject: (error: Error) => void
  }> = []

  constructor(monitor: Monitor) {
    super(monitor, TaskBsvBroadcasterSSE.taskName)
  }

  override async asyncSetup(): Promise<void> {
    if (this.sseClient != null) return
    const callbackToken = this.monitor.options.callbackToken
    if (callbackToken == null || callbackToken === '') {
      await this.logSetupEvent('no callbackToken configured; SSE disabled')
      return
    }

    const arcadeUrl = (this.monitor.services as Services).options?.arcadeUrl
    if (arcadeUrl == null || arcadeUrl === '') {
      await this.logSetupEvent('no arcadeUrl configured; SSE disabled')
      return
    }

    const EventSourceClass = this.monitor.options.EventSourceClass
    if (EventSourceClass == null) {
      await this.logSetupEvent('no EventSourceClass provided; SSE disabled')
      return
    }

    // A callback token selects a feed. Keep the original key for restart and
    // migration, and never carry an opaque event ID onto a different feed.
    const fingerprint = toHex(sha256(toArray(JSON.stringify([arcadeUrl, callbackToken]), 'utf8'))).slice(0, 40)
    this.cursorEvent = `ArcadeSSECursor.${fingerprint}`
    let lastEventId: string | undefined
    try {
      if (this.monitor.options.loadLastSSEEventId != null) {
        lastEventId = await this.monitor.options.loadLastSSEEventId()
      } else if (this.monitor.options.saveLastSSEEventId == null) {
        const key = this.cursorEvent
        const [details] = await this.storage.runAsStorageProvider(sp => sp.loadMonitorCheckpoint(key))
        const cursor: unknown = JSON.parse(details ?? 'null')
        if (typeof cursor === 'string') lastEventId = cursor
      }
    } catch (e) {
      await this.logSetupEvent(`failed to load lastEventId: ${safeDiagnostic(e)}`)
    }

    const arcadeApiKey = (this.monitor.services as Services).options?.arcadeConfig?.apiKey

    await this.logSetupEvent('setting up configured Arcade SSE endpoint')

    this.sseClient = new ArcSSEClient({
      baseUrl: arcadeUrl,
      callbackToken,
      arcApiKey: arcadeApiKey,
      lastEventId,
      EventSourceClass,
      onEvent: event =>
        awaitFromSync(
          () =>
            new Promise<void>((acknowledge, reject) => {
              // ArcSSEClient waits for this promise before dispatching the next
              // event. Keep an independent one-item bound in case a replacement
              // client violates that contract.
              if (this.pendingEvents.length > 0) {
                reject(new Error('Arcade SSE monitor event capacity was exceeded.'))
                return
              }
              this.pendingEvents.push({ event: { ...event }, acknowledge, reject })
            })
        ),
      onError: err => {
        this.scheduleReconnect()
        void this.logSetupEvent(`SSE error: ${safeDiagnostic(err)}`)
      }
    })

    try {
      this.sseClient.connect()
    } catch {
      this.scheduleReconnect()
      await this.logSetupEvent('SSE initialization failed; retry scheduled')
    }
  }

  private scheduleReconnect(): void {
    this.reconnectAfter = Date.now() + this.reconnectDelay
    this.reconnectDelay = Math.min(Monitor.oneMinute, this.reconnectDelay * 2)
  }

  private async logSetupEvent(details: string): Promise<void> {
    try {
      await this.monitor.logEvent(this.name, details)
    } catch {
      // Setup diagnostics must not become a new monitor startup failure path.
    }
  }

  trigger(now: number): { run: boolean } {
    return { run: this.pendingEvents.length > 0 || (this.reconnectAfter != null && now >= this.reconnectAfter) }
  }

  private async reconnectIfDue(): Promise<void> {
    if (this.reconnectAfter == null || Date.now() < this.reconnectAfter) return
    if (this.sseClient?.isDraining === true) return
    this.reconnectAfter = undefined
    try {
      await this.fetchNow()
    } catch {
      this.scheduleReconnect()
      await this.logSetupEvent('SSE reconnect failed; retry scheduled')
    }
  }

  private async saveCursor(id: string): Promise<void> {
    try {
      if (this.monitor.options.saveLastSSEEventId != null) {
        await this.monitor.options.saveLastSSEEventId(id)
      } else if (this.cursorEvent != null && this.monitor.options.loadLastSSEEventId == null) {
        const key = this.cursorEvent
        await this.storage.runAsStorageProvider(sp => sp.saveMonitorCheckpoint(key, JSON.stringify(id)))
      }
    } catch (error) {
      await this.logSetupEvent('Failed to persist acknowledged Arcade cursor')
      throw error
    }
  }

  async runTask(): Promise<string> {
    // The admission callback holds at most one event in this task. Storage
    // failure leaves it at the head and prevents the cursor from advancing.
    const pending = this.pendingEvents[0]
    if (pending == null) {
      await this.reconnectIfDue()
      return ''
    }
    const log = await this.processStatusEvent(pending.event)
    if (pending.event.eventId != null) await this.saveCursor(pending.event.eventId)
    this.pendingEvents.shift()
    pending.acknowledge()
    this.reconnectDelay = Monitor.oneSecond * 5
    return log
  }

  async fetchNow(): Promise<number> {
    if (this.sseClient == null) return 0
    return await this.sseClient.fetchEvents()
  }

  /** Close the live stream and reject any unacknowledged monitor event. */
  close(): void {
    this.reconnectAfter = undefined
    this.sseClient?.close()
    this.sseClient = null
    const error = new Error('Arcade SSE monitor task closed.')
    for (const pending of this.pendingEvents.splice(0)) pending.reject(error)
  }

  private async processStatusEvent(event: ArcSSEEvent): Promise<string> {
    let log = `SSE: txid=${event.txid} status=${event.txStatus}\n`

    const reqs = await this.storage.findProvenTxReqs({
      partial: { txid: event.txid }
    })

    if (reqs.length === 0) {
      log += '  No matching ProvenTxReq\n'
      return log
    }

    for (const reqApi of reqs) {
      const req = new EntityProvenTxReq(reqApi)
      // A cached in-network label is not stronger than a durable terminal
      // rejection. Only a mined event, followed by validation of its proof,
      // may repair an invalid or double-spend request.
      const canRecoverTerminalRequest = this.canRecoverTerminalRequest(req, event)
      if (ProvenTxReqTerminalStatus.includes(req.status) && !canRecoverTerminalRequest) {
        log += `  req ${req.id} already terminal: ${req.status}\n`
        continue
      }

      const competingTxs = competingTxidsFromRejection(event.competingTxs, event.extraInfo)
      const note: ArcadeStatusNote = {
        when: new Date().toISOString(),
        what: 'arcSSE',
        arcStatus: event.txStatus,
        ...(event.timestamp !== '' ? { arcTimestamp: event.timestamp } : {}),
        ...(event.status != null ? { statusCode: event.status } : {}),
        ...(event.extraInfo != null && event.extraInfo !== '' ? { extraInfo: event.extraInfo.slice(0, 512) } : {}),
        ...(competingTxs.length > 0 ? { competingTxs: competingTxs.join(',') } : {})
      }

      try {
        const writes = await captureMonitorReqWrite(this, [req.txid], true)
        await writes?.assertCurrent()
        log += await this.applyStatusEvent(req, event, note, writes)
      } catch (error) {
        if (WalletError.fromUnknown(error).code !== 'WERR_NOT_ACTIVE') throw error
        // The current primary polls/reconciles durable requests independently.
        // An inactive profile must not block the service-wide SSE stream.
        log += `  req ${req.id} deferred to its current primary; no financial completion acknowledged\n`
      }
    }

    this.monitor.callOnTransactionStatusChanged(event.txid, event.txStatus)

    return log
  }

  private async record(
    req: EntityProvenTxReq,
    writes: StorageReqWrite | undefined,
    apply: (current: EntityProvenTxReq) => void | false
  ): Promise<void> {
    if (writes == null) {
      if (apply(req) !== false) await req.updateStorageDynamicProperties(this.storage)
    } else if (!(await writes.request(req, current => promiseFromSync(() => apply(current))))) {
      throw new WERR_NOT_ACTIVE('SSE observation lost its captured primary profiles')
    }
  }

  private canRecoverTerminalRequest(req: EntityProvenTxReq, event: ArcSSEEvent): boolean {
    const confirmedStatuses = ['MINED', 'IMMUTABLE']
    return (req.status === 'invalid' || req.status === 'doubleSpend') && confirmedStatuses.includes(event.txStatus)
  }

  private async applyStatusEvent(
    req: EntityProvenTxReq,
    event: ArcSSEEvent,
    note: ArcadeStatusNote,
    writes?: StorageReqWrite
  ): Promise<string> {
    switch (event.txStatus) {
      case 'ACCEPTED_BY_NETWORK':
      case 'SEEN_ON_NETWORK':
      case 'SEEN_MULTIPLE_NODES':
        return await this.applyAcceptedStatus(req, note, writes)
      case 'MINED':
      case 'IMMUTABLE':
        return await this.applyMinedStatus(req, note, writes)
      case 'DOUBLE_SPEND_ATTEMPTED':
      case 'SEEN_IN_ORPHAN_MEMPOOL':
        return await this.applyDoubleSpendStatus(req, event, note, writes)
      case 'REJECTED':
        return await this.applyRejectedStatus(req, event, note, writes)
      case 'RECEIVED':
      case 'PENDING_RETRY':
      case 'STUMP_PROCESSING':
      case 'UNKNOWN':
      case 'SENT_TO_NETWORK':
        // Forwarding alone does not establish acceptance under strict BSV Broadcaster policy.
        if (
          event.txStatus === 'SENT_TO_NETWORK' &&
          (this.monitor.services as Services).options?.arcadeConfig?.requireNetworkAcceptance !== true
        )
          return await this.applyAcceptedStatus(req, note, writes)
        await this.record(req, writes, current => {
          current.addHistoryNote(note)
        })
        return `  req ${req.id} ${event.txStatus} recorded; awaiting resolution\n`
      default:
        return `  req ${req.id} unhandled status: ${event.txStatus}\n`
    }
  }

  private async applyAcceptedStatus(
    req: EntityProvenTxReq,
    note: ArcadeStatusNote,
    writes?: StorageReqWrite
  ): Promise<string> {
    if (!['unsent', 'sending', 'callback'].includes(req.status)) return ''

    if (writes != null) {
      let accepted = false
      await this.record(req, writes, current => {
        if (!['unsent', 'sending', 'callback'].includes(current.status)) return false
        current.status = 'unmined'
        current.wasBroadcast = true
        current.notified = false
        current.addHistoryNote(note)
        accepted = true
      })
      if (accepted) await writes.status(req, 'unproven')
      return `  req ${req.id} => ${req.status}\n`
    }

    if (req.notify.transactionIds != null) {
      await this.storage.runAsStorageProvider(sp =>
        awaitVoidFromSync(() => sp.updateTransactionsStatus(req.notify.transactionIds ?? [], 'unproven'))
      )
    }

    req.status = 'unmined'
    req.wasBroadcast = true
    req.addHistoryNote(note)
    await req.updateStorageDynamicProperties(this.storage)
    return `  req ${req.id} => unmined\n`
  }

  private async applyMinedStatus(
    req: EntityProvenTxReq,
    note: ArcadeStatusNote,
    writes?: StorageReqWrite
  ): Promise<string> {
    await this.record(req, writes, current => {
      current.addHistoryNote(note)
    })
    return await this.fetchProofFromServices(req, writes)
  }

  private applyDoubleSpendStatus(
    req: EntityProvenTxReq,
    event: ArcSSEEvent,
    note: ArcadeStatusNote,
    writes?: StorageReqWrite
  ): Promise<string> {
    return awaitFromSync(() => this.applyTerminalFailure(req, note, classifyArcadeRejection(event), writes))
  }

  private classifyRejection(event: ArcSSEEvent): ArcadeRejectionClassification {
    return classifyArcadeRejection(event)
  }

  private async applyRejectedStatus(
    req: EntityProvenTxReq,
    event: ArcSSEEvent,
    note: ArcadeStatusNote,
    writes?: StorageReqWrite
  ): Promise<string> {
    const classification = this.classifyRejection(event)
    if (!classification.terminal) {
      await this.record(req, writes, current => {
        current.addHistoryNote({ ...note, what: 'arcSSERejectionPending', reason: classification.reason })
      })
      return `  req ${req.id} rejection recorded; awaiting resolution\n`
    }
    return await this.applyTerminalFailure(req, note, classification, writes)
  }

  private async applyTerminalFailure(
    req: EntityProvenTxReq,
    note: ArcadeStatusNote,
    classification: ArcadeRejectionClassification,
    writes?: StorageReqWrite
  ): Promise<string> {
    if (writes != null) {
      let written: FailedReqSnapshot | undefined
      await this.record(req, writes, current => {
        // An attempt for another profile can precede this one and roll back.
        written = undefined
        if (current.status === 'completed' || current.provenTxId != null) return false
        current.status = classification.reqStatus
        current.notified = false
        current.addHistoryNote({
          ...note,
          when: terminalNoteWhen(current.history.notes),
          what: ARC_SSE_TERMINAL_NOTE,
          reason: classification.reason,
          inputConflict: classification.inputConflict
        })
        addDisputeRecord(current, sseDispute(current.txid, note, classification))
        written = failedReqSnapshot(current)
      })
      if (written == null) return `  req ${req.id} retained advanced proof state\n`
      // The rejection is durable now, and no later event or poll reports it:
      // report it even if the next step throws. That step marks the action
      // failed, so in the normal case the wallet query lists the transaction
      // before the application hears of it.
      let provider: StorageProvider
      let quarantined: FailedInputReconciliationResult
      try {
        provider = await this.storage.runAsStorageProvider(sp => promiseFromSync(() => sp))
        quarantined = await applyCapturedTerminalFailure(req, provider, writes, classification.inputConflict, [], {
          extraInfo: note.extraInfo
        })
      } finally {
        this.monitor.reportDisputedReq(written)
      }
      if (classification.inputConflict)
        await this.record(req, writes, current => {
          current.addHistoryNote({
            when: new Date().toISOString(),
            what: 'arcSSEInputQuarantine',
            checked: quarantined.checked,
            confirmed: quarantined.staleConfirmed,
            ...(quarantined.staleOutpoints.length ? { outpoints: quarantined.staleOutpoints.join(',') } : {})
          })
        })
      const failed: FailedReqSnapshot[] = []
      try {
        await failCapturedPendingDescendants([req.txid], provider, writes, { failed })
      } finally {
        // Each descendant commits on its own; report those that did.
        this.monitor.reportFailedDescendants(failed)
      }
      return `  req ${req.id} => ${req.status}; quarantined ${quarantined.staleConfirmed} local input copy/copies\n`
    }

    let quarantined = { checked: 0, staleConfirmed: 0, staleOutpoints: [] as string[] }
    let descendants: string[] = []
    let written: FailedReqSnapshot | undefined
    const failed: FailedReqSnapshot[] = []
    await this.storage.runAsStorageProvider(async sp => {
      await sp.transaction(async trx => {
        req.status = classification.reqStatus
        req.addHistoryNote({
          ...note,
          when: terminalNoteWhen(req.history.notes),
          what: ARC_SSE_TERMINAL_NOTE,
          reason: classification.reason,
          inputConflict: classification.inputConflict
        })
        addDisputeRecord(req, sseDispute(req.txid, note, classification))
        await req.updateStorageDynamicProperties(sp, trx)
        const ids = req.notify.transactionIds
        if (ids != null) await sp.updateTransactionsStatus(ids, 'failed', trx)
        if (classification.inputConflict) {
          quarantined = await quarantineReqInputs(req, sp, trx, undefined, { extraInfo: note.extraInfo })
          req.addHistoryNote({
            when: new Date().toISOString(),
            what: 'arcSSEInputQuarantine',
            checked: quarantined.checked,
            confirmed: quarantined.staleConfirmed,
            ...(quarantined.staleOutpoints.length > 0 ? { outpoints: quarantined.staleOutpoints.join(',') } : {})
          })
          await req.updateStorageDynamicProperties(sp, trx)
        }
        written = failedReqSnapshot(req)
        descendants = await failPendingDescendants([req.txid], sp, trx, { failed })
      })
    })
    // One storage transaction holds all of these writes. Report after it commits.
    if (written != null) this.monitor.reportDisputedReq(written)
    this.monitor.reportFailedDescendants(failed)
    return (
      `  req ${req.id} => ${classification.reqStatus}; quarantined ${quarantined.staleConfirmed} local input copy/copies\n` +
      (descendants.length > 0 ? `  failed ${descendants.length} pending descendant(s): ${descendants.join(',')}\n` : '')
    )
  }

  /**
   * Complete a MINED/IMMUTABLE status by using the configured proof providers.
   * BSV Broadcaster is first when configured, but the shared provider path validates the
   * proof against the wallet chaintracker before a ProvenTx is persisted.
   */
  private async fetchProofFromServices(req: EntityProvenTxReq, writes?: StorageReqWrite): Promise<string> {
    const txid = req.txid
    let log = `  req ${req.id} MINED/IMMUTABLE — fetching proof from configured services\n`

    try {
      // The event's original capture spans note persistence and proof lookup.
      await writes?.assertCurrent()
      const proof = await getCanonicalMerklePath(
        this.monitor.services,
        this.monitor.chaintracksWithEvents || this.monitor.chaintracks,
        txid
      )
      const ptx = await EntityProvenTx.fromReq(
        req,
        proof,
        false,
        this.monitor.options.maxRebroadcastAttempts ?? 0,
        this.monitor.chaintracks
      )
      if (ptx == null) {
        log += `    No validated merkle proof available from ${proof.name ?? 'configured services'}\n`
        return log
      }

      if (writes != null) {
        const observation = req.toApi()
        await this.record(req, writes, current => {
          current.mergeHistory(observation, undefined, true)
        })
      } else await req.refreshFromStorage(this.storage)
      const { provenTxReqId, status, attempts, history } = req.toApi()
      const { index, height, blockHash, merklePath, merkleRoot } = ptx.toApi()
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
      const complete = async (sp: import('../../storage/StorageProvider').StorageProvider) =>
        writes == null
          ? await sp.updateProvenTxReqWithNewProvenTx(args)
          : await sp.updateProvenTxReqWithNewProvenTx(args, undefined, writes)
      const r =
        writes?.preparesOutsideManager === true
          ? await writes.prepare(complete)
          : await this.storage.runAsStorageProvider(complete)

      req.status = r.status
      req.apiHistory = r.history
      req.provenTxId = r.provenTxId
      if (r.notify != null) req.apiNotify = r.notify
      req.notified = r.notified ?? true
      if (writes == null) await req.updateStorageDynamicProperties(this.storage)

      this.monitor.callOnProvenTransaction({
        txid,
        txIndex: index,
        blockHeight: height,
        blockHash,
        merklePath,
        merkleRoot
      })

      log += `    proved by ${proof.name ?? 'configured services'} at height ${height}, index ${index} => ${r.status}\n`
    } catch (err: unknown) {
      const msg = safeDiagnostic(err)
      log += `    error fetching proof: ${msg}\n`
      await this.record(req, writes, current => {
        current.addHistoryNote({ when: new Date().toISOString(), what: 'arcProofError', error: msg })
      })
    }

    return log
  }
}

// remove-arcade-alias
/** @deprecated Use TaskBsvBroadcasterSSE. Arcade was renamed to BSV Broadcaster. */
export const TaskArcadeSSE = TaskBsvBroadcasterSSE
/** @deprecated Use TaskBsvBroadcasterSSE. Arcade was renamed to BSV Broadcaster. */
export type TaskArcadeSSE = TaskBsvBroadcasterSSE
