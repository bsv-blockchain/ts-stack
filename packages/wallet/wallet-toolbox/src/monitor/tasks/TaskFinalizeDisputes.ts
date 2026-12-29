import { Beef, Transaction, TransactionInput } from '@bsv/sdk'
import { promiseFromSync } from '../../utility/promiseFromSync'
import { doubleSha256BE } from '../../utility/utilityHelpers'
import { asString } from '../../utility/utilityHelpers.noBuffer'
import { addDisputeRecord, finalDispute } from '../../utility/transactionDisputeRecord'
import { WalletError } from '../../sdk/WalletError'
import { WERR_NOT_ACTIVE } from '../../sdk/WERR_errors'
import { authenticateMerklePathResult } from '../../services/validateMerklePathResult'
import { StorageReqWrite } from '../../storage/StorageReqWrite'
import { failedReqSnapshot, FailedReqSnapshot } from '../../storage/methods/reconcileFailedTransactionInputs'
import { EntityProvenTxReq } from '../../storage/schema/entities/EntityProvenTxReq'
import { TableProvenTxReq } from '../../storage/schema/tables'
import { Monitor } from '../Monitor'
import {
  MAX_MONITOR_INTERVAL_MSECS,
  MAX_MONITOR_OFFSET,
  MAX_MONITOR_PAGE_SIZE,
  optionalMonitorInteger,
  requireMonitorInteger
} from '../monitorValidation'
import { isInputDispute, isOpenInputDispute } from '../disputeFinality'
import { transactionDisputeFromReq } from '../transactionDispute'
import { TaskUnFail } from './TaskUnFail'
import { WalletMonitorTask, captureMonitorReqWrite } from './WalletMonitorTask'

/**
 * The most discovered transactions that one run examines for one request.
 * A run examines each stored competing transaction; the record holds at most 24.
 */
const CANDIDATE_LIMIT = 8
/** The most inputs of one request for which one run reads the script history. */
const INPUT_LIMIT = 8

/** Limits of the run result, which the monitor stores as an event of at most 8192 characters. */
const MAX_LOGGED_FINALS = 40
const MAX_LOG_TEXT = 4000

interface FinalizeDisputesCheckpoint {
  /** The offset, in the rejected requests, at which the next run starts. */
  resumeOffset: number
  scanned: number
  checked: number
  /** The txids that got a final verdict in the run; at most the first 40. */
  finals: string[]
  log: string
}

/** What a run knows of one disputed transaction while it looks for the transaction that won. */
interface DisputeContext {
  txid: string
  /** The inputs of the disputed transaction, as `txid.vout`. */
  outpoints: ReadonlySet<string>
  /** The height of the chain tip of the wallet's chain tracker. */
  tipHeight: number
}

interface Winner {
  txid: string
  height: number
}

function outpointOf(input: TransactionInput): string {
  return `${String(input.sourceTXID).toLowerCase()}.${input.sourceOutputIndex}`
}

/** Parse transaction bytes if they hash to `txid`. Bytes from storage and from a service are not trusted. */
function parseTxFor(txid: string, rawTx: number[] | undefined): Transaction | undefined {
  try {
    if (rawTx == null || asString(doubleSha256BE(rawTx)) !== txid.toLowerCase()) return undefined
    return Transaction.fromBinary(rawTx)
  } catch {
    return undefined
  }
}

function parseBeef(inputBEEF: number[] | undefined): Beef | undefined {
  try {
    return inputBEEF == null ? undefined : Beef.fromBinary(inputBEEF)
  } catch {
    return undefined
  }
}

/** Run `run` for each input, one call after the other. A promise chain keeps the calls in series without an `await` in a loop. */
async function inSeries<I, O>(inputs: readonly I[], run: (input: I) => Promise<O>): Promise<O[]> {
  const results: O[] = []
  await inputs.reduce<Promise<void>>(async (previous, input) => {
    await previous
    results.push(await run(input))
  }, Promise.resolve())
  return results
}

/** The first defined result of `run`, tried on the inputs in order. No call follows the one that gave it. */
async function firstInSeries<I, O>(
  inputs: readonly I[],
  run: (input: I) => Promise<O | undefined>
): Promise<O | undefined> {
  return await inputs.reduce<Promise<O | undefined>>(
    async (previous, input) => (await previous) ?? (await run(input)),
    Promise.resolve(undefined)
  )
}

/**
 * Give an open dispute over an input its final verdict.
 *
 * A transaction in dispute that is not mined cannot leave the dispute by
 * itself. A valid proof ends the dispute in its favour; that is the work of
 * `TaskReviewDoubleSpends` and `TaskUnFail`. This task ends it the other way:
 * it declares the rejection final when another transaction that spends one of
 * the same inputs is mined at least `Monitor.disputeFinalDepth` blocks deep.
 *
 * The task decides by the inputs, and proves the verdict itself:
 *
 * 1. Candidates are the stored `competingTxs`, then the transactions in the
 *    script history of each input's source output. A candidate is only a hint.
 * 2. The bytes of a candidate must hash to its txid and spend an input of the
 *    disputed transaction.
 * 3. The candidate must have a Merkle proof that the wallet's own chain
 *    tracker authenticates. The depth is `tip height - proof height + 1`, from
 *    that chain tracker. The task does not use a depth that a service reports.
 *
 * A service can hide the winner, and the dispute then stays open. A service
 * cannot make the task declare a verdict.
 *
 * The task writes the verdict as a new dispute record with `final: true` and
 * `winnerTxid`, and reports it once through `onTransactionDisputed`, after
 * the durable write. It does not change the request status, so a valid proof
 * of the wallet's transaction still restores it: the depth is practical
 * finality, not proof.
 *
 * Each run reads one page of rejected requests and examines a bounded number
 * of input disputes. The double spend review only visits `doubleSpend`. For
 * `invalid` disputes, including a final request whose first proof failed,
 * this task retries the wallet's proof when a service reports it mined.
 * The saved offset lets subsequent runs visit all rejected requests.
 */
export class TaskFinalizeDisputes extends WalletMonitorTask {
  static readonly taskName = 'FinalizeDisputes'

  private static checkNowRequested = false
  /** Set to true to trigger running this task. */
  static get checkNow(): boolean {
    return this.checkNowRequested
  }
  static set checkNow(value: boolean) {
    this.checkNowRequested = value
  }

  /**
   * @param triggerMsecs time between runs; 0 runs the task only on `checkNow`
   * @param scanLimit rejected requests read from storage in one run
   * @param checkLimit input disputes examined with the services in one run
   */
  constructor(
    monitor: Monitor,
    public triggerMsecs = Monitor.oneHour,
    public scanLimit = 100,
    public checkLimit = 10
  ) {
    super(monitor, TaskFinalizeDisputes.taskName)
    requireMonitorInteger(triggerMsecs, 'triggerMsecs', 0, MAX_MONITOR_INTERVAL_MSECS)
    requireMonitorInteger(scanLimit, 'scanLimit', 1, MAX_MONITOR_PAGE_SIZE)
    requireMonitorInteger(checkLimit, 'checkLimit', 1, MAX_MONITOR_PAGE_SIZE)
  }

  trigger(nowMsecsSinceEpoch: number): { run: boolean } {
    return {
      run:
        TaskFinalizeDisputes.checkNow ||
        (this.triggerMsecs > 0 && nowMsecsSinceEpoch - this.lastRunMsecsSinceEpoch > this.triggerMsecs)
    }
  }

  async runTask(): Promise<string> {
    TaskFinalizeDisputes.checkNow = false

    const offset = await this.getResumeOffset()
    const rows = await this.storage.findProvenTxReqs({
      partial: {},
      status: ['doubleSpend', 'invalid'],
      paged: { limit: this.scanLimit, offset }
    })
    const { disputes, scanned } = this.selectDisputes(rows)
    // Go on from the first request that this run did not examine. The end of
    // the rejected requests sends the next run back to their start.
    const more = scanned < rows.length || rows.length >= this.scanLimit
    const resumeOffset = more ? offset + scanned : 0
    if (disputes.length === 0 && resumeOffset === offset) return ''

    const results = await this.finalize(disputes)
    return JSON.stringify({
      resumeOffset,
      scanned,
      checked: disputes.length,
      // The monitor stores at most 8192 characters of this text as the event
      // of the task. Keep it under that limit, so that the next run can read
      // the offset.
      finals: results.flatMap(result => (result.final == null ? [] : [result.final])).slice(0, MAX_LOGGED_FINALS),
      log: results
        .map(result => result.log)
        .join('\n')
        .slice(0, MAX_LOG_TEXT)
    } satisfies FinalizeDisputesCheckpoint)
  }

  /** The offset that the last run recorded, or 0. */
  private async getResumeOffset(): Promise<number> {
    let events: Array<{ details?: string }> = []
    await this.storage.runAsStorageProvider(async sp => {
      events = await sp.findMonitorEvents({
        partial: { event: TaskFinalizeDisputes.taskName },
        orderDescending: true,
        paged: { limit: 1 }
      })
    })
    try {
      const parsed = JSON.parse(events[0]?.details ?? '{}') as Partial<FinalizeDisputesCheckpoint>
      return optionalMonitorInteger(parsed.resumeOffset, 0, MAX_MONITOR_OFFSET) ?? 0
    } catch {
      return 0
    }
  }

  /** Open input disputes and invalid requests eligible for proof recovery share one budget. */
  private selectDisputes(rows: TableProvenTxReq[]): { disputes: TableProvenTxReq[]; scanned: number } {
    const disputes: TableProvenTxReq[] = []
    let scanned = 0
    for (const row of rows) {
      if (disputes.length >= this.checkLimit) break
      scanned++
      const dispute = transactionDisputeFromReq(row)
      if (!isInputDispute(dispute)) continue
      if (dispute.final !== true || row.status === 'invalid') disputes.push(row)
    }
    return { disputes, scanned }
  }

  private async finalize(disputes: TableProvenTxReq[]): Promise<Array<{ log: string; final?: string }>> {
    if (disputes.length === 0) return []
    let tipHeight: number
    let ownMined: Set<string>
    try {
      tipHeight = await this.monitor.chaintracks.currentHeight()
      ownMined = await this.minedTxids(disputes.map(row => row.txid))
    } catch (error) {
      return [{ log: `no verdict in this run: ${WalletError.fromUnknown(error).code}` }]
    }
    return await inSeries(disputes, async row => {
      if (ownMined.has(row.txid)) {
        // A status is only a hint. Authenticate the proof under a fresh
        // write fence without moving an invalid request out of dispute.
        if (row.status === 'invalid') return await new TaskUnFail(this.monitor).unfail([row])
        return { log: `${row.txid} is mined; left to the double spend review` }
      }
      if (transactionDisputeFromReq(row)?.final === true) return { log: `${row.txid} remains final` }
      return await this.finalizeOne(row, tipHeight)
    })
  }

  /** The txids that a service reports as mined. Throws when no service answers. */
  private async minedTxids(txids: string[]): Promise<Set<string>> {
    const answer = await this.monitor.services.getStatusForTxids(txids)
    if (answer.status !== 'success') throw answer.error ?? new Error('The transaction status service failed.')
    return new Set(answer.results.filter(result => result.status === 'mined').map(result => result.txid))
  }

  private async finalizeOne(row: TableProvenTxReq, tipHeight: number): Promise<{ log: string; final?: string }> {
    try {
      // Capture before observation, so that a write of this task cannot land
      // on a storage profile that is no longer the primary.
      const writes = await captureMonitorReqWrite(this, [row.txid])
      await writes?.assertCurrent()
      const winner = await this.findWinner(row, tipHeight)
      if (winner == null) return { log: `${row.txid} stays open` }
      const written = await this.writeFinalVerdict(row, winner.txid, writes)
      if (written == null) return { log: `${row.txid} changed before the write; no verdict` }
      // Only the run that wrote this verdict reports it.
      this.monitor.reportDisputedReq(written)
      const depth = tipHeight - winner.height + 1
      return { final: row.txid, log: `${row.txid} final: ${winner.txid} at height ${winner.height}, depth ${depth}` }
    } catch (error) {
      if (WalletError.fromUnknown(error).code !== 'WERR_NOT_ACTIVE') throw error
      return { log: `${row.txid} deferred to its current primary` }
    }
  }

  /**
   * The transaction that spends an input of the disputed transaction and is
   * mined deep enough, or undefined. Service failures give undefined: the
   * dispute stays open and a later run looks again.
   */
  private async findWinner(row: TableProvenTxReq, tipHeight: number): Promise<Winner | undefined> {
    const tx = parseTxFor(row.txid, row.rawTx)
    const dispute = transactionDisputeFromReq(row)
    if (tx == null || dispute == null) return undefined
    const txid = row.txid.toLowerCase()
    const context: DisputeContext = { txid, outpoints: new Set(tx.inputs.map(outpointOf)), tipHeight }

    // A stored competitor is often not mined yet, so ask for its proof first.
    const stored = dispute.competingTxs.filter(candidate => candidate !== txid)
    const listed = await firstInSeries(stored, async candidate => await this.deepSpender(candidate, context, true))
    if (listed != null) return listed

    // The stored list can be empty, and a third transaction can win.
    const discovered = await this.discoverCandidates(row, tx, context, stored)
    return await firstInSeries(discovered, async candidate => await this.deepSpender(candidate, context, false))
  }

  /** `candidate` with its proof height, if it spends an input of the disputed transaction and is mined deep enough. */
  private async deepSpender(
    candidate: string,
    context: DisputeContext,
    proofFirst: boolean
  ): Promise<Winner | undefined> {
    if (proofFirst) {
      const height = await this.deepProofHeight(candidate, context.tipHeight)
      if (height == null || !(await this.spendsDisputedInput(candidate, context))) return undefined
      return { txid: candidate, height }
    }
    if (!(await this.spendsDisputedInput(candidate, context))) return undefined
    const height = await this.deepProofHeight(candidate, context.tipHeight)
    return height == null ? undefined : { txid: candidate, height }
  }

  /**
   * The height of the block that holds `txid`, if a Merkle proof that the
   * wallet's chain tracker authenticates puts it at least
   * `disputeFinalDepth` blocks deep.
   */
  private async deepProofHeight(txid: string, tipHeight: number): Promise<number | undefined> {
    try {
      const result = await this.monitor.services.getMerklePath(txid)
      if (result.merklePath == null || result.header == null) return undefined
      const proof = await authenticateMerklePathResult(txid, result, this.monitor.chaintracks, false, false)
      const height = proof.header.height
      return tipHeight - height + 1 >= this.monitor.disputeFinalDepth ? height : undefined
    } catch {
      return undefined
    }
  }

  /** True when the bytes of `candidate` hash to its txid and spend an input of the disputed transaction. */
  private async spendsDisputedInput(candidate: string, context: DisputeContext): Promise<boolean> {
    const tx = await this.fetchTx(candidate)
    return tx?.inputs.some(input => context.outpoints.has(outpointOf(input))) === true
  }

  private async fetchTx(txid: string): Promise<Transaction | undefined> {
    try {
      return parseTxFor(txid, (await this.monitor.services.getRawTx(txid)).rawTx)
    } catch {
      return undefined
    }
  }

  /**
   * Transactions that can spend an input of the disputed transaction: those
   * in the script history of the source output of each input, in a block deep
   * enough, that this run did not examine yet.
   */
  private async discoverCandidates(
    row: TableProvenTxReq,
    tx: Transaction,
    context: DisputeContext,
    examined: string[]
  ): Promise<string[]> {
    const beef = parseBeef(row.inputBEEF)
    const perInput = await inSeries(
      tx.inputs.slice(0, INPUT_LIMIT),
      async input => await this.inputCandidates(input, beef, context)
    )
    // Take the candidates of the inputs in turn, so that an input with a long history does not use the whole limit.
    const longest = Math.max(0, ...perInput.map(candidates => candidates.length))
    const inTurn = Array.from({ length: longest }, (_, index) => perInput.flatMap(list => list.slice(index, index + 1)))
    const known = new Set([context.txid, ...examined])
    return [...new Set(inTurn.flat())].filter(candidate => !known.has(candidate)).slice(0, CANDIDATE_LIMIT)
  }

  private async inputCandidates(
    input: TransactionInput,
    beef: Beef | undefined,
    context: DisputeContext
  ): Promise<string[]> {
    try {
      const sourceTxid = String(input.sourceTXID).toLowerCase()
      const sourceTx = beef?.findTxid(sourceTxid)?.tx ?? (await this.fetchTx(sourceTxid))
      const script = sourceTx?.outputs[input.sourceOutputIndex]?.lockingScript.toHex()
      if (script == null) return []
      const services = this.monitor.services
      const answer = await services.getScriptHashHistory(services.hashOutputScript(script))
      if (answer.status !== 'success') return []
      // The transaction that spends an output is not in a block below the output.
      const sourceHeight = answer.history.find(entry => entry.txid === sourceTxid)?.height ?? 1
      const deepest = context.tipHeight - this.monitor.disputeFinalDepth + 1
      return answer.history
        .filter(entry => entry.txid !== sourceTxid && entry.txid !== context.txid)
        .flatMap(entry => (entry.height == null ? [] : [{ txid: entry.txid, height: entry.height }]))
        .filter(entry => entry.height >= sourceHeight && entry.height <= deepest)
        .sort((a, b) => a.height - b.height)
        .map(entry => entry.txid)
    } catch {
      return []
    }
  }

  /**
   * Write the final verdict into the request, under the write lock, if its
   * dispute is still open. Returns the written request state, or undefined
   * when the request changed: it recovered, went under review, or another
   * run wrote the verdict.
   */
  private async writeFinalVerdict(
    row: TableProvenTxReq,
    winnerTxid: string,
    writes: StorageReqWrite | undefined
  ): Promise<FailedReqSnapshot | undefined> {
    let written: FailedReqSnapshot | undefined
    /** Add the record if the dispute is still open. Returns false when the request needs no write. */
    const apply = (current: EntityProvenTxReq): boolean => {
      // An attempt for another profile can precede this one and roll back.
      written = undefined
      const dispute = transactionDisputeFromReq(failedReqSnapshot(current))
      if (!isOpenInputDispute(dispute)) return false
      addDisputeRecord(current, finalDispute(dispute, winnerTxid))
      written = failedReqSnapshot(current)
      return true
    }
    if (writes != null) {
      const req = new EntityProvenTxReq(row)
      const committed = await writes.request(
        req,
        async current => await promiseFromSync(() => (apply(current) ? undefined : false))
      )
      if (!committed) throw new WERR_NOT_ACTIVE('Final verdict lost its captured primary profiles')
      return written
    }
    await this.storage.runAsStorageProvider(async sp => {
      await sp.transaction(async trx => {
        const req = new EntityProvenTxReq(row)
        await req.refreshFromStorage(sp, trx)
        if (apply(req)) await req.updateStorageDynamicProperties(sp, trx)
      })
    })
    return written
  }
}
