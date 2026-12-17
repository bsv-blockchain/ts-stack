import { awaitFromSync, mapAwaitFromSync, promiseFromSync } from '../utility/promiseFromSync'
import type { StorageProvider } from './StorageProvider'
import type { StorageActiveWrite, StorageWriterAdmission } from './StorageActiveWrite'
import type { TrxToken } from '../sdk/WalletStorage.interfaces'
import type { TransactionStatus } from '../sdk/types'
import { EntityProvenTxReq } from './schema/entities/EntityProvenTxReq'
import { WalletError } from '../sdk/WalletError'
import { WERR_INVALID_OPERATION, WERR_NOT_ACTIVE, WERR_UNAUTHORIZED } from '../sdk/WERR_errors'
import { randomBytesBase64, verifyOne } from '../utility/utilityHelpers'

// Only this pre-submission owner fence may defer a group without failing the task.
export class NoActiveRequestProfile extends WERR_NOT_ACTIVE {
  constructor() {
    super('No captured participating wallet profile is still active')
  }
}

/** A new sendWith must not detach a pending member from an earlier group.
 * Accepted members need no further submission. Exact retries, in any order,
 * keep their batch ID so the monitor still sees the same set. */
export async function resolveSubmissionBatch(
  storage: StorageProvider,
  reqs: EntityProvenTxReq[],
  trx?: TrxToken
): Promise<string | undefined> {
  // A recipient may independently prove credit by re-posting just the
  // already accepted transaction. Its pending siblings remain untouched.
  if (reqs.length === 1 && reqs[0].status === 'unmined') return reqs[0].batch
  const existing = reqs.find(req => req.batch != null)?.batch
  if (existing == null) return reqs.length > 1 ? randomBytesBase64(16) : undefined

  const members = await storage.findProvenTxReqs({
    partial: { batch: existing },
    status: ['unsent', 'sending', 'unprocessed', 'nosend'],
    paged: { limit: reqs.length + 1, offset: 0 },
    trx
  })
  const ids = new Set(reqs.map(req => req.id))
  if (
    reqs.some(req => req.batch !== existing) ||
    members.length !== ids.size ||
    members.some(member => !ids.has(member.provenTxReqId))
  ) {
    throw new WERR_INVALID_OPERATION('Cannot change a pending broadcast group')
  }
  return existing
}

/** A newly signed transaction has no group. `resolveSubmissionBatch` therefore
 * refuses it whenever a pending member of its sendWith set already has one.
 * Callers apply this same rule before they store the new transaction, so that
 * a refusal does not leave a signed action behind. The later check remains
 * the authority, because the group can change between the two reads. */
export function assertNewMemberCanJoin(pending: Array<{ batch?: string }>): void {
  if (pending.some(req => req.batch != null)) {
    throw new WERR_INVALID_OPERATION('Cannot change a pending broadcast group')
  }
}

/** @internal Captures real participating profiles before asynchronous work.
 * A request is shared cache data; its notification IDs never authorize another
 * user's financial writes. No SQL connection survives any callback here.
 */
export class StorageReqWrite {
  private readonly profiles = new Map<number, StorageActiveWrite | undefined>()
  private readonly transactions = new Map<string, Map<number, number[]>>()

  private constructor(
    private readonly storage: StorageProvider,
    private readonly actor?: { userId: number; write: StorageActiveWrite },
    private readonly admission?: StorageWriterAdmission
  ) {}

  static async capture(
    storage: StorageProvider,
    txids: string[],
    actor?: { userId: number; write: StorageActiveWrite },
    admission?: StorageWriterAdmission
  ): Promise<StorageReqWrite> {
    const captured = new StorageReqWrite(storage, actor, admission)
    for (const txid of new Set(txids)) {
      const users = new Map<number, number[]>()
      const rows = await storage.findTransactions({ partial: { txid }, noRawTx: true })
      for (const row of rows) {
        const ids = users.get(row.userId) ?? []
        ids.push(row.transactionId)
        users.set(row.userId, ids)
        if (captured.profiles.has(row.userId)) continue
        if (row.userId === actor?.userId) {
          captured.profiles.set(row.userId, actor.write)
          continue
        }
        const user = verifyOne(await storage.findUsers({ partial: { userId: row.userId } }))
        try {
          captured.profiles.set(row.userId, await storage.activeWriteTransaction(user))
        } catch (error) {
          if (!isObsolete(error)) throw error
          // Keep the absent capture: an inactive profile cannot become eligible
          // by being freshly captured after an observation or network reply.
          captured.profiles.set(row.userId, undefined)
        }
      }
      captured.transactions.set(txid, users)
    }
    return captured
  }

  /** A predeclared signed transaction may be inserted by this same actual
   * actor after preparation. Refresh only that actor's committed row IDs under
   * its original epoch; never capture a newly appearing peer or a new role. */
  async refreshCommittedActorTransactions(txid: string): Promise<void> {
    const actor = this.actor
    const users = this.transactions.get(txid)
    if (actor == null || users == null || this.profiles.get(actor.userId) !== actor.write)
      throw new WERR_INVALID_OPERATION('Transaction was not declared by this captured actor')
    const ids = await this.admit(
      async () =>
        await actor.write.transaction(trx =>
          mapAwaitFromSync(
            () =>
              this.storage.findTransactions({
                partial: { txid, userId: actor.userId },
                noRawTx: true,
                trx
              }),
            rows => {
              if (rows.length === 0)
                throw new WERR_UNAUTHORIZED('No committed transaction belongs to the original actor')
              return rows.map(row => row.transactionId)
            }
          )
        )
    )
    users.set(actor.userId, ids)
  }

  assertRequests(reqs: EntityProvenTxReq[]): void {
    if (this.actor == null) return
    for (const req of reqs) {
      if (!this.transactions.get(req.txid)?.has(this.actor.userId))
        throw new WERR_UNAUTHORIZED('The proof request does not belong to the authenticated wallet')
    }
  }

  /** Older providers keep their serialized manager contract. Only actual
   * operation captures advertising commit-time epoch checks can prepare outside
   * that queue. This choice never supplies SQL or financial permission. */
  get preparesOutsideManager(): boolean {
    const writes = [...this.profiles.values()].filter((write): write is StorageActiveWrite => write != null)
    return (
      writes.length > 0 &&
      writes.every(write => write.prepareOutsideManager === true) &&
      (this.actor == null || this.actor.write.prepareOutsideManager === true)
    )
  }

  get hasParticipatingProfiles(): boolean {
    return this.profiles.size > 0
  }

  get requiresSerializedPreparation(): boolean {
    return (
      this.profiles.size === 0 ||
      [...this.profiles.values()].some(write => write != null && write.prepareOutsideManager !== true) ||
      (this.actor != null && this.actor.write.prepareOutsideManager !== true)
    )
  }

  async prepare<T>(operation: (storage: StorageProvider) => Promise<T>): Promise<T> {
    if (!this.preparesOutsideManager) throw new WERR_INVALID_OPERATION('Provider requires serialized preparation')
    await this.assertCurrent()
    return await operation(this.storage)
  }

  async assertCurrent(): Promise<void> {
    if (this.actor != null) return await this.actor.write.assertCurrent()
    if (this.profiles.size === 0) return // Cache-only orphan; no financial owner.
    await this.assertActiveOwner(this.profiles.keys())
  }

  /** A live profile on one transaction cannot stand in for another member of a scheduled group. */
  async assertScheduledOwners(): Promise<void> {
    const checked = new Set<number>()
    for (const users of this.transactions.values()) {
      if (users.size === 0 || [...users.keys()].some(id => checked.has(id))) continue
      checked.add(await this.assertActiveOwner(users.keys()))
    }
  }

  private async assertActiveOwner(users: Iterable<number>): Promise<number> {
    for (const userId of users) {
      const write = this.profiles.get(userId)
      if (write == null) continue
      try {
        await write.assertCurrent()
        return userId
      } catch (error) {
        if (!isObsolete(error)) throw error
      }
    }
    throw new NoActiveRequestProfile()
  }

  private async admit<T>(operation: () => Promise<T>): Promise<T> {
    return this.preparesOutsideManager && this.admission != null ? await this.admission(operation) : await operation()
  }

  async forUser(userId: number, apply: (trx: TrxToken) => Promise<void>): Promise<boolean> {
    const write = this.profiles.get(userId)
    if (write == null) return false
    try {
      await this.admit(() => awaitFromSync(() => write.transaction(apply)))
      return true
    } catch (error) {
      if (!isObsolete(error)) throw error
      return false
    }
  }

  /** Only requests declared before observation may receive captured financial writes. */
  hasRequest(txid: string): boolean {
    return this.transactions.has(txid)
  }

  assertProvider(storage: StorageProvider): void {
    if (storage !== this.storage) throw new WERR_INVALID_OPERATION('Request preparation belongs to another provider')
  }

  async forEachUser<T>(apply: (userId: number, trx: TrxToken) => Promise<T>): Promise<T[]> {
    const results: T[] = []
    for (const userId of this.profiles.keys()) {
      let result!: T
      if (
        await this.forUser(userId, async trx => {
          result = await apply(userId, trx)
        })
      )
        results.push(result)
    }
    return results
  }

  /** Commit handoff intent before transport. Capture only the authorized
   * sender's own transaction rows. A stale or failed request cannot post. */
  async beginSubmission(reqs: EntityProvenTxReq[]): Promise<void> {
    this.assertRequests(reqs)
    if (reqs.length === 0) return
    const actor = this.actor
    if (actor == null) {
      // Scheduled groups can span profiles. Each member has its own writer.
      for (const req of reqs) {
        const recorded = await this.request(req, current => promiseFromSync(() => this.markSubmission(req, current)))
        if (!recorded) throw new NoActiveRequestProfile()
      }
      return
    }

    await this.writeActorGroup(reqs, (req, current) => this.markSubmission(req, current))
  }

  /** No member of a delayed sendWith can become monitor-visible until
   * every request and its sender transaction have committed together. */
  async enqueueGroup(reqs: EntityProvenTxReq[]): Promise<void> {
    this.assertRequests(reqs)
    await this.writeActorGroup(reqs, (req, current) => {
      this.assertUnchanged(req, current)
      current.status = 'unsent'
    })
  }

  private async markSenderRows(userId: number, txid: string, trx: TrxToken): Promise<void> {
    const ids = this.transactions.get(txid)?.get(userId)
    if (!ids?.length) throw new WERR_UNAUTHORIZED('Missing sender transaction')
    for (const transactionId of ids) {
      const row = verifyOne(
        await this.storage.findTransactions({ partial: { transactionId, userId, txid }, noRawTx: true, trx })
      )
      if (row.status === 'failed') throw new WERR_INVALID_OPERATION('Cannot submit a failed transaction')
      if (row.isOutgoing && (row.status === 'unprocessed' || row.status === 'nosend')) {
        const changed = await this.storage.updateTransaction(transactionId, { status: 'sending' }, trx)
        if (changed !== 1) throw new WERR_INVALID_OPERATION('Sender transaction changed before submission')
      }
    }
  }

  private async writeActorGroup(
    reqs: EntityProvenTxReq[],
    prepare: (req: EntityProvenTxReq, current: EntityProvenTxReq) => void
  ): Promise<void> {
    const actor = this.actor
    if (!actor) throw new WERR_UNAUTHORIZED('An authenticated wallet is required for this group')
    const committed = await this.admit(
      async () =>
        await actor.write.transaction(async trx => {
          const batch = await resolveSubmissionBatch(this.storage, reqs, trx)
          const rows: EntityProvenTxReq[] = []
          for (const req of reqs) {
            const current = await EntityProvenTxReq.fromStorageId(this.storage, req.id, trx)
            prepare(req, current)
            if (batch != null) current.batch = batch
            await this.markSenderRows(actor.userId, req.txid, trx)
            await current.updateStorageDynamicProperties(this.storage, trx)
            rows.push(current)
          }
          return rows
        })
    )
    for (const [index, req] of reqs.entries()) {
      req.api = committed[index].api
      req.unpackApi()
    }
  }

  /** A prepared request is only a snapshot. A cancellation that won the
   * writer must not be undone by a delayed enqueue or a stale handoff. */
  private assertUnchanged(req: EntityProvenTxReq, current: EntityProvenTxReq): void {
    if (
      current.txid !== req.txid ||
      current.status !== req.status ||
      current.batch !== req.batch ||
      current.provenTxId != null ||
      EntityProvenTxReq.isTerminalStatus(current.status)
    ) {
      throw new WERR_INVALID_OPERATION('Broadcast request changed before submission')
    }
  }

  private markSubmission(req: EntityProvenTxReq, current: EntityProvenTxReq): void {
    this.assertUnchanged(req, current)
    current.addHistoryNote({ what: 'submissionStarted' }, true)
    // A recipient can re-post a shared sender request while proving credit.
    // Preserve existing acceptance so the new reply applies only to this handoff.
    if (current.status !== 'unmined') current.status = 'sending'
  }

  /** Refresh under the actual writable row lock. Late history/notification
   * additions survive; callbacks must mutate this fresh entity, not a snapshot.
   * An authenticated operation can never borrow another profile's authority.
   */
  async request(
    req: EntityProvenTxReq,
    apply: (current: EntityProvenTxReq, trx: TrxToken) => Promise<void | false>
  ): Promise<boolean> {
    this.assertRequests([req])
    let committed: EntityProvenTxReq | undefined
    const run = async (trx: TrxToken) => {
      const current = await EntityProvenTxReq.fromStorageId(this.storage, req.id, trx)
      if (current.txid !== req.txid) throw new WERR_NOT_ACTIVE('The selected proof request changed')
      if ((await apply(current, trx)) !== false) await current.updateStorageDynamicProperties(this.storage, trx)
      committed = current
    }
    const publish = () => {
      if (committed == null) throw new WERR_INVALID_OPERATION('Request writer did not complete')
      req.api = committed.api
      req.unpackApi()
    }
    if (this.actor != null) {
      await this.admit(() => awaitFromSync(() => this.actor!.write.transaction(run)))
      publish()
      return true
    }
    if (this.profiles.size === 0) {
      await this.storage.transaction(run)
      publish()
      return true
    }
    const owners = this.transactions.get(req.txid)
    for (const userId of owners?.size ? owners.keys() : this.profiles.keys())
      if (await this.forUser(userId, run)) {
        publish()
        return true
      }
    return false
  }

  async status<T = never>(
    req: EntityProvenTxReq,
    status: TransactionStatus,
    after?: (userId: number, trx: TrxToken) => Promise<T>
  ): Promise<T[]> {
    const results: T[] = []
    for (const [userId, ids] of this.transactions.get(req.txid) ?? []) {
      let result: T | undefined
      const applied = await this.forUser(userId, async trx => {
        const current = await EntityProvenTxReq.fromStorageId(this.storage, req.id, trx)
        if (current.status === 'completed') return
        const nextStatus = current.status === 'unmined' ? 'unproven' : status
        let eligible = false
        for (const transactionId of ids) {
          const rows = await this.storage.findTransactions({
            partial: { transactionId, userId, txid: req.txid },
            noRawTx: true,
            trx
          })
          if (
            rows.length !== 1 ||
            rows[0].status === 'completed' ||
            rows[0].provenTxId != null ||
            (rows[0].status === 'failed' && nextStatus !== 'failed')
          )
            continue
          eligible = true
          if (rows[0].status !== nextStatus || nextStatus === 'failed')
            await this.storage.updateTransactionStatus(nextStatus, transactionId, undefined, undefined, trx)
        }
        // Failure cleanup and quarantine share this same actual profile writer.
        // Never quarantine after a competing proof/accepted-state advance.
        if (eligible && nextStatus === status && after != null) result = await after(userId, trx)
      })
      if (applied && result !== undefined) results.push(result)
    }
    return results
  }
}

function isObsolete(error: unknown): boolean {
  return WalletError.fromUnknown(error).code === 'WERR_NOT_ACTIVE'
}
