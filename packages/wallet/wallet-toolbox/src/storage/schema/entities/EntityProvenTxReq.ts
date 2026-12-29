import { terminalNoteWhen } from '../../../utility/terminalReqNotes'
import { ProvenTxReqStatus, ProvenTxReqTerminalStatus, ReqHistoryNote } from '../../../sdk/types'
import { TrxToken } from '../../../sdk/WalletStorage.interfaces'
import { WERR_INTERNAL, WERR_INVALID_PARAMETER } from '../../../sdk/WERR_errors'
import { arraysEqual, verifyId, verifyOne, verifyOneOrNone } from '../../../utility/utilityHelpers'
import { StorageProvider } from '../../StorageProvider'
import { WalletStorageManager } from '../../WalletStorageManager'
import { TableProvenTxReq, TableProvenTxReqDynamics } from '../tables/TableProvenTxReq'
import { EntityBase, EntityStorage, SyncMap } from './EntityBase'

/** Field selection only. Binary/TEXT may be separately retained descriptor
 * DATA; this neither parses histories nor authenticates a source or pointer.
 * Existing merge retains status/attempts/proof/payload fields and selects only
 * batch plus the maximum timestamp before its separately prepared histories. */
export type ProvenTxReqMergeRow<Binary, Text = string> = Omit<
  TableProvenTxReq,
  'rawTx' | 'inputBEEF' | 'history' | 'notify'
> & {
  rawTx: Binary
  inputBEEF?: Binary
  history: Text
  notify: Text
}
export function planProvenTxReqMergeMetadata<Binary, Text = string>(
  current: ProvenTxReqMergeRow<Binary, Text>,
  incoming: ProvenTxReqMergeRow<Binary, Text>
): ProvenTxReqMergeRow<Binary, Text> {
  let batch = current.batch
  if (!batch && incoming.batch) batch = incoming.batch
  else if (batch && incoming.batch && batch !== incoming.batch)
    throw new WERR_INTERNAL('ProvenTxReq merge batch not equal.')
  return {
    ...current,
    batch,
    updated_at: new Date(Math.max(incoming.updated_at.getTime(), current.updated_at.getTime()))
  }
}

// Existing notes match a more detailed observation, but not the reverse.
function matchesHistoryNote(existing: ReqHistoryNote, observed: ReqHistoryNote): boolean {
  return Object.entries(existing).every(([key, value]) => value === observed[key])
}

function compareHistoryNotes(a: ReqHistoryNote, b: ReqHistoryNote): number {
  const left = `${a.when} ${a.what}`
  const right = `${b.when} ${b.what}`
  if (left === right) return 0
  return left < right ? -1 : 1
}

// A timestamped note can only match the same timestamp. Older notes
// without that field can match any time, so check those separately.
function indexHistoryNotes(notes: ReqHistoryNote[]) {
  const byTime = new Map<string | undefined, ReqHistoryNote[]>()
  const add = (note: ReqHistoryNote): void => {
    const group = byTime.get(note.when)
    if (group) group.push(note)
    else byTime.set(note.when, [note])
  }
  const has = (note: ReqHistoryNote): boolean => {
    const matches = (local: ReqHistoryNote): boolean => matchesHistoryNote(local, note)
    return byTime.get(note.when)?.some(matches) === true || byTime.get(undefined)?.some(matches) === true
  }
  for (const note of notes) add(note)
  return { add, has }
}

export class EntityProvenTxReq extends EntityBase<TableProvenTxReq> {
  static readonly wasBroadcastStatuses: ProvenTxReqStatus[] = ['unmined', 'callback', 'unconfirmed', 'completed']

  static async fromStorageTxid(
    storage: EntityStorage,
    txid: string,
    trx?: TrxToken
  ): Promise<EntityProvenTxReq | undefined> {
    const reqApi = verifyOneOrNone(await storage.findProvenTxReqs({ partial: { txid }, trx }))
    if (reqApi == null) return undefined
    return new EntityProvenTxReq(reqApi)
  }

  static async fromStorageId(storage: EntityStorage, id: number, trx?: TrxToken): Promise<EntityProvenTxReq> {
    const reqApi = verifyOneOrNone(await storage.findProvenTxReqs({ partial: { provenTxReqId: id }, trx }))
    if (reqApi == null) throw new WERR_INTERNAL(`proven_tx_reqs with id ${id} is missing.`)
    return new EntityProvenTxReq(reqApi)
  }

  static fromTxid(txid: string, rawTx: number[] | Uint8Array, inputBEEF?: number[] | Uint8Array): EntityProvenTxReq {
    const now = new Date()
    return new EntityProvenTxReq({
      provenTxReqId: 0,
      created_at: now,
      updated_at: now,
      txid,
      // Storage adapters accept typed byte arrays without boxing. The public
      // table shape remains number[] for backwards-compatible sync payloads.
      inputBEEF: inputBEEF as number[] | undefined,
      rawTx: rawTx as number[],
      status: 'unknown',
      history: '{}',
      notify: '{}',
      attempts: 0,
      notified: false
    })
  }

  history: ProvenTxReqHistory
  notify: ProvenTxReqNotify

  packApiHistory() {
    this.api.history = JSON.stringify(this.history)
  }

  packApiNotify() {
    this.api.notify = JSON.stringify(this.notify)
  }

  unpackApiHistory() {
    this.history = JSON.parse(this.api.history)
  }

  unpackApiNotify() {
    this.notify = JSON.parse(this.api.notify)
  }

  get apiHistory(): string {
    this.packApiHistory()
    return this.api.history
  }

  get apiNotify(): string {
    this.packApiNotify()
    return this.api.notify
  }

  set apiHistory(v: string) {
    this.api.history = v
    this.unpackApiHistory()
  }

  set apiNotify(v: string) {
    this.api.notify = v
    this.unpackApiNotify()
  }

  updateApi(): void {
    this.packApiHistory()
    this.packApiNotify()
  }

  unpackApi(): void {
    this.unpackApiHistory()
    this.unpackApiNotify()
    if (this.notify.transactionIds != null) {
      // Cleanup null values and duplicates.
      const transactionIds: number[] = []
      for (const id of this.notify.transactionIds) {
        if (Number.isInteger(id) && !transactionIds.includes(id)) transactionIds.push(id)
      }
      this.notify.transactionIds = transactionIds
    }
  }

  async refreshFromStorage(storage: EntityStorage | WalletStorageManager, trx?: TrxToken): Promise<void> {
    const newApi = verifyOne(await storage.findProvenTxReqs({ partial: { provenTxReqId: this.id }, trx }))
    this.api = newApi
    this.unpackApi()
  }

  constructor(api?: TableProvenTxReq) {
    const now = new Date()
    super(
      api || {
        provenTxReqId: 0,
        created_at: now,
        updated_at: now,
        txid: '',
        rawTx: [],
        history: '',
        notify: '',
        attempts: 0,
        status: 'unknown',
        notified: false
      }
    )
    this.history = {}
    this.notify = {}
    this.unpackApi()
  }

  /**
   * Returns history to only what followed since date.
   */
  historySince(since: Date): ProvenTxReqHistory {
    const fh: ProvenTxReqHistory = { notes: [] }
    const filter = since.toISOString()
    const notes = this.history.notes
    if (notes != null && fh.notes != null) {
      for (const note of notes) if (note.when && note.when > filter) fh.notes.push(note)
    }
    return fh
  }

  historyPretty(since?: Date, _indent = 0): string {
    const h = since != null ? this.historySince(since) : { ...this.history }
    if (h.notes == null) return ''
    const whenLimit = since != null ? since.toISOString() : undefined
    let log = ''
    for (const note of h.notes) {
      if (whenLimit && note.when && note.when < whenLimit) continue
      log += this.prettyNote(note) + '\n'
    }
    return log
  }

  prettyNote(note: ReqHistoryNote): string {
    let log = `${note.when}: ${note.what}`
    for (const [key, val] of Object.entries(note)) {
      if (key !== 'when' && key !== 'what') {
        if (typeof val === 'string') log += ' ' + key + ':`' + val + '`'
        else log += ' ' + key + ':' + val
      }
    }
    return log
  }

  getHistorySummary(): ProvenTxReqHistorySummaryApi {
    const summary: ProvenTxReqHistorySummaryApi = {
      setToCompleted: false,
      setToUnmined: false,
      setToCallback: false,
      setToDoubleSpend: false,
      setToSending: false,
      setToUnconfirmed: false
    }
    const h = this.history
    if (h.notes != null) {
      for (const note of h.notes) {
        this.parseHistoryNote(note, summary)
      }
    }
    return summary
  }

  parseHistoryNote(note: ReqHistoryNote, summary?: ProvenTxReqHistorySummaryApi): string {
    const c = summary || {
      setToCompleted: false,
      setToUnmined: false,
      setToCallback: false,
      setToDoubleSpend: false,
      setToSending: false,
      setToUnconfirmed: false
    }
    const n = this.prettyNote(note)
    try {
      if (note.what === 'status') {
        const status = note.status_now as ProvenTxReqStatus
        switch (status) {
          case 'completed':
            c.setToCompleted = true
            break
          case 'unmined':
            c.setToUnmined = true
            break
          case 'callback':
            c.setToCallback = true
            break
          case 'doubleSpend':
            c.setToDoubleSpend = true
            break
          case 'sending':
            c.setToSending = true
            break
          case 'unconfirmed':
            c.setToUnconfirmed = true
            break
          default:
            break
        }
      }
    } catch {
      /** */
    }
    return n
  }

  addNotifyTransactionId(id: number) {
    if (!Number.isInteger(id)) throw new WERR_INVALID_PARAMETER('id', 'integer')
    const s = new Set(this.notify.transactionIds || [])
    s.add(id)
    this.notify.transactionIds = [...s].sort((a, b) => {
      if (a > b) return 1
      if (a < b) return -1
      return 0
    })
    this.notified = false
  }

  /**
   * Adds a note to history.
   * Notes with identical property values to an existing note are ignored.
   * @param note Note to add
   * @param noDupes if true, only newest note with same `what` value is retained.
   */
  addHistoryNote(note: ReqHistoryNote, noDupes?: boolean) {
    this.history.notes ??= []
    if (!note.when) note.when = new Date().toISOString()
    if (noDupes) {
      // Remove any existing notes with same 'what' value and either no 'when' or an earlier 'when'
      this.history.notes = this.history.notes.filter(n => n.what !== note.what || (n.when && n.when > note.when!))
    }
    if (this.history.notes.some(n => matchesHistoryNote(n, note))) return
    this.history.notes.push(note)
    this.history.notes.sort(compareHistoryNotes)
  }

  /**
     * Updates database record with current state of this EntityUser

     * @param storage
     * @param trx
     */
  async updateStorage(storage: EntityStorage, trx?: TrxToken) {
    this.updated_at = new Date()
    this.updateApi()
    if (this.id === 0) {
      await storage.insertProvenTxReq(this.api, trx)
    }
    const update: Partial<TableProvenTxReq> = { ...this.api }
    await storage.updateProvenTxReq(this.id, update, trx)
  }

  /**
   * Update storage with changes to non-static properties:
   *   updated_at
   *   provenTxId
   *   status
   *   history
   *   notify
   *   notified
   *   attempts
   *   batch
   *
   * @param storage
   * @param trx
   */
  async updateStorageDynamicProperties(storage: WalletStorageManager | StorageProvider, trx?: TrxToken) {
    await this.updateStorageDynamicPropertiesWithCount(storage, trx)
  }

  /** @internal Keep the affected row count for callers reserving a group under one writer. */
  async updateStorageDynamicPropertiesWithCount(
    storage: WalletStorageManager | StorageProvider,
    trx?: TrxToken
  ): Promise<number> {
    this.updated_at = new Date()
    this.updateApi()
    const update: Partial<TableProvenTxReqDynamics> = {
      updated_at: this.api.updated_at,
      provenTxId: this.api.provenTxId,
      status: this.api.status,
      history: this.api.history,
      notify: this.api.notify,
      notified: this.api.notified,
      attempts: this.api.attempts,
      batch: this.api.batch,
      wasBroadcast: this.wasBroadcast,
      rebroadcastAttempts: this.rebroadcastAttempts
    }
    if (storage.isStorageProvider()) {
      return await (storage as StorageProvider).updateProvenTxReqDynamics(this.id, update, trx)
    }
    const wsm = storage as WalletStorageManager
    return await wsm.runAsStorageProvider(sp => sp.updateProvenTxReqDynamics(this.id, update, trx))
  }

  async insertOrMerge(storage: EntityStorage, trx?: TrxToken): Promise<EntityProvenTxReq> {
    const req = await storage.transaction<EntityProvenTxReq>(async trx => {
      const reqApi0 = this.toApi()
      const { req: reqApi1, isNew } = await storage.findOrInsertProvenTxReq(reqApi0, trx)
      if (isNew) {
        return new EntityProvenTxReq(reqApi1)
      } else {
        const req = new EntityProvenTxReq(reqApi1)
        req.mergeNotifyTransactionIds(reqApi0)
        req.mergeHistory(reqApi0, undefined, true)
        await req.updateStorage(storage, trx)
        return req
      }
    }, trx)
    return req
  }

  /**
   * See `ProvenTxReqStatusApi`
   */
  get status() {
    return this.api.status
  }

  set status(v: ProvenTxReqStatus) {
    if (v !== this.api.status) {
      // Date the note strictly later than every note the request already has.
      // The dispute reader orders a recovery against earlier rejection notes
      // by time, and the notes of one request can come from different clocks.
      this.addHistoryNote({
        when: terminalNoteWhen(this.history.notes),
        what: 'status',
        status_was: this.api.status,
        status_now: v
      })
      this.api.status = v
    }
    if (EntityProvenTxReq.wasBroadcastStatuses.includes(v)) this.wasBroadcast = true
  }

  get provenTxReqId() {
    return this.api.provenTxReqId
  }

  set provenTxReqId(v: number) {
    this.api.provenTxReqId = v
  }

  get created_at() {
    return this.api.created_at
  }

  set created_at(v: Date) {
    this.api.created_at = v
  }

  get updated_at() {
    return this.api.updated_at
  }

  set updated_at(v: Date) {
    this.api.updated_at = v
  }

  get txid() {
    return this.api.txid
  }

  set txid(v: string) {
    this.api.txid = v
  }

  get inputBEEF() {
    return this.api.inputBEEF
  }

  set inputBEEF(v: number[] | undefined) {
    this.api.inputBEEF = v
  }

  get rawTx() {
    return this.api.rawTx
  }

  set rawTx(v: number[]) {
    this.api.rawTx = v
  }

  get attempts() {
    return this.api.attempts
  }

  set attempts(v: number) {
    this.api.attempts = v
  }

  get provenTxId() {
    return this.api.provenTxId
  }

  set provenTxId(v: number | undefined) {
    this.api.provenTxId = v
  }

  get notified() {
    return this.api.notified
  }

  set notified(v: boolean) {
    this.api.notified = v
  }

  get batch() {
    return this.api.batch
  }

  set batch(v: string | undefined) {
    this.api.batch = v
  }

  get wasBroadcast(): boolean {
    const wasBroadcast = this.api.wasBroadcast as boolean | number | undefined
    if (wasBroadcast === true || wasBroadcast === 1) return true
    if (EntityProvenTxReq.wasBroadcastStatuses.includes(this.status)) return true
    const h = this.getHistorySummary()
    return h.setToUnmined || h.setToCallback || h.setToUnconfirmed || h.setToCompleted
  }

  set wasBroadcast(v: boolean) {
    this.api.wasBroadcast = v
  }

  /** A submission could have reached a provider even without an acceptance
   * receipt. This deliberately does not qualify as proof of broadcast. */
  get submissionAttempted(): boolean {
    return (
      this.status === 'sending' ||
      this.history.notes?.some(
        note =>
          note.what === 'submissionStarted' ||
          (note.what === 'status' && (note.status_now === 'sending' || note.status_was === 'sending'))
      ) === true
    )
  }

  /** A retry may be held indefinitely while its original is still mineable. */
  get awaitingRebroadcast(): boolean {
    return this.status === 'unsent' && (this.submissionAttempted || this.wasBroadcast || this.rebroadcastAttempts > 0)
  }

  /** A configured retry ceiling stops transport while proof monitoring continues. */
  holdUnconfirmedSubmission(maxRebroadcastAttempts: number): boolean {
    return (
      !this.wasBroadcast &&
      this.submissionAttempted &&
      maxRebroadcastAttempts > 0 &&
      this.rebroadcastAttempts >= maxRebroadcastAttempts
    )
  }

  get rebroadcastAttempts(): number {
    return this.api.rebroadcastAttempts ?? 0
  }

  set rebroadcastAttempts(v: number) {
    this.api.rebroadcastAttempts = v
  }

  applyProofTimeout(maxRebroadcastAttempts = 0): {
    action: 'invalid' | 'rebroadcast' | 'hold'
    rebroadcastAttempts: number
  } {
    if (this.awaitingRebroadcast || this.holdUnconfirmedSubmission(maxRebroadcastAttempts))
      return { action: 'hold', rebroadcastAttempts: this.rebroadcastAttempts }
    this.notified = false

    if (!this.wasBroadcast && !this.submissionAttempted) {
      this.status = 'invalid'
      return { action: 'invalid', rebroadcastAttempts: this.rebroadcastAttempts }
    }

    if (maxRebroadcastAttempts > 0 && this.rebroadcastAttempts >= maxRebroadcastAttempts) {
      this.status = 'invalid'
      return { action: 'invalid', rebroadcastAttempts: this.rebroadcastAttempts }
    }

    this.rebroadcastAttempts = this.rebroadcastAttempts + 1
    this.status = 'unsent'
    this.attempts = 0
    return { action: 'rebroadcast', rebroadcastAttempts: this.rebroadcastAttempts }
  }

  override get id() {
    return this.api.provenTxReqId
  }

  override set id(v: number) {
    this.api.provenTxReqId = v
  }

  override get entityName(): string {
    return 'provenTxReq'
  }

  override get entityTable(): string {
    return 'proven_tx_reqs'
  }

  /**
   * 'convergent' equality must satisfy (A sync B) equals (B sync A)
   */
  override equals(ei: TableProvenTxReq, syncMap?: SyncMap | undefined): boolean {
    const eo = this.toApi()
    if (
      eo.txid != ei.txid ||
      !arraysEqual(eo.rawTx, ei.rawTx) ||
      (eo.inputBEEF == null && ei.inputBEEF != null) ||
      (eo.inputBEEF != null && ei.inputBEEF == null) ||
      (eo.inputBEEF != null && ei.inputBEEF != null && !arraysEqual(eo.inputBEEF, ei.inputBEEF)) ||
      eo.batch != ei.batch
    ) {
      return false
    }
    if (syncMap != null) {
      if (
        // attempts doesn't matter for convergent equality
        // history doesn't matter for convergent equality
        // only local transactionIds matter, that cared about this txid in sorted order
        eo.provenTxReqId !== syncMap.provenTxReq.idMap[verifyId(ei.provenTxReqId)] ||
        (!eo.provenTxId && ei.provenTxId) ||
        (eo.provenTxId && !ei.provenTxId) ||
        (ei.provenTxId && eo.provenTxId !== syncMap.provenTx.idMap[ei.provenTxId])
        // || eo.created_at !== minDate(ei.created_at, eo.created_at)
        // || eo.updated_at !== maxDate(ei.updated_at, eo.updated_at)
      ) {
        return false
      }
    } else if (
      eo.attempts != ei.attempts ||
      eo.history != ei.history ||
      eo.notify != ei.notify ||
      eo.provenTxReqId !== ei.provenTxReqId ||
      eo.provenTxId !== ei.provenTxId
      // || eo.created_at !== ei.created_at
      // || eo.updated_at !== ei.updated_at
    ) {
      return false
    }
    return true
  }

  static async mergeFind(
    storage: EntityStorage,
    userId: number,
    ei: TableProvenTxReq,
    syncMap: SyncMap,
    trx?: TrxToken
  ): Promise<{ found: boolean; eo: EntityProvenTxReq; eiId: number }> {
    const ef = verifyOneOrNone(await storage.findProvenTxReqs({ partial: { txid: ei.txid }, trx }))
    return {
      found: ef != null,
      eo: new EntityProvenTxReq(ef || { ...ei }),
      eiId: verifyId(ei.provenTxReqId)
    }
  }

  mapNotifyTransactionIds(syncMap: SyncMap): void {
    // Map external notification transaction ids to local ids
    const externalIds = this.notify.transactionIds || []
    this.notify.transactionIds = []
    for (const transactionId of externalIds) {
      const localTxId: number | undefined = syncMap.transaction.idMap[transactionId]
      if (localTxId) {
        this.addNotifyTransactionId(localTxId)
      }
    }
  }

  mergeNotifyTransactionIds(ei: TableProvenTxReq, syncMap?: SyncMap): void {
    // Map external notification transaction ids to local ids and merge them if they exist.
    const eie = new EntityProvenTxReq(ei)
    if (eie.notify.transactionIds != null) {
      this.notify.transactionIds ||= []
      for (const transactionId of eie.notify.transactionIds) {
        const localTxId: number | undefined = syncMap != null ? syncMap.transaction.idMap[transactionId] : transactionId
        if (localTxId) {
          this.addNotifyTransactionId(localTxId)
        }
      }
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  mergeHistory(ei: TableProvenTxReq, syncMap?: SyncMap, noDupes?: boolean): void {
    const incoming = new EntityProvenTxReq(ei).history.notes
    if (incoming == null) return
    if (!Array.isArray(incoming) || incoming.some(note => note == null || typeof note !== 'object')) {
      throw new TypeError('Transaction history notes must be an array of objects')
    }
    if (incoming.length === 0) return

    const notes = (this.history.notes ??= [])
    let index: ReturnType<typeof indexHistoryNotes> | undefined
    const originalLength = notes.length
    for (const [position, note] of incoming.entries()) {
      if (!note.when) note.when = new Date().toISOString()
      // Even many notes sharing a timestamp can usually be replayed in place.
      // Build the lookup only when an observation differs from its snapshot.
      if (position < originalLength && matchesHistoryNote(notes[position], note)) continue
      index ??= indexHistoryNotes(notes)
      if (index.has(note)) continue
      notes.push(note)
      index.add(note)
    }
    // One stable sort keeps insertion order for ties, and a pure replay must
    // leave even unsorted retained histories byte-for-byte unchanged.
    if (notes.length !== originalLength) notes.sort(compareHistoryNotes)
  }

  static isTerminalStatus(status: ProvenTxReqStatus): boolean {
    return ProvenTxReqTerminalStatus.includes(status)
  }

  override async mergeNew(storage: EntityStorage, userId: number, syncMap: SyncMap, trx?: TrxToken): Promise<void> {
    if (this.provenTxId) this.provenTxId = syncMap.provenTx.idMap[this.provenTxId]
    this.mapNotifyTransactionIds(syncMap)
    this.provenTxReqId = 0
    this.provenTxReqId = await storage.insertProvenTxReq(this.toApi(), trx)
  }

  /**
   * When merging `ProvenTxReq`, care is taken to avoid short-cirtuiting notification: `status` must not transition to `completed` without
   * passing through `notifying`. Thus a full convergent merge passes through these sequence steps:
   * 1. Remote storage completes before local storage.
   * 2. The remotely completed req and ProvenTx sync to local storage.
   * 3. The local storage transitions to `notifying`, after merging the remote attempts and history.
   * 4. The local storage notifies, transitioning to `completed`.
   * 5. Having been updated, the local req, but not ProvenTx sync to remote storage, but do not merge because the earlier `completed` wins.
   * 6. Convergent equality is achieved (completing work - history and attempts are equal)
   *
   * On terminal failure: `doubleSpend` trumps `invalid` as it contains more data.
   */
  override async mergeExisting(
    storage: EntityStorage,
    since: Date | undefined,
    ei: TableProvenTxReq,
    syncMap: SyncMap,
    trx?: TrxToken
  ): Promise<boolean> {
    const previousBatch = this.batch
    const previousHistory = this.apiHistory
    const previousNotify = this.apiNotify
    const previousUpdatedAt = this.updated_at.getTime()
    const metadata = planProvenTxReqMergeMetadata(this.api, ei)
    this.batch = metadata.batch

    this.mergeHistory(ei, syncMap, true)
    this.mergeNotifyTransactionIds(ei, syncMap)

    this.updated_at = metadata.updated_at
    if (
      this.batch === previousBatch &&
      this.apiHistory === previousHistory &&
      this.apiNotify === previousNotify &&
      this.updated_at.getTime() === previousUpdatedAt
    )
      return false
    await storage.updateProvenTxReq(this.id, this.toApi(), trx)
    return false
  }
}

export interface ProvenTxReqHistorySummaryApi {
  setToCompleted: boolean
  setToCallback: boolean
  setToUnmined: boolean
  setToDoubleSpend: boolean
  setToSending: boolean
  setToUnconfirmed: boolean
}

export interface ProvenTxReqHistory {
  /**
   * Keys are Date().toISOString()
   * Values are a description of what happened.
   */
  notes?: ReqHistoryNote[]
}

export interface ProvenTxReqNotify {
  transactionIds?: number[]
}
