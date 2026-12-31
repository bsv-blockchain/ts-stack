import { WERR_BAD_REQUEST } from '../../../sdk/WERR_errors'
import { StorageProvidedBy, TrxToken } from '../../../sdk/WalletStorage.interfaces'
import { optionalArraysEqual, verifyId, verifyOneOrNone } from '../../../utility/utilityHelpers'
import { TableOutput } from '../tables/TableOutput'
import { EntityBase, EntityStorage, SyncMap } from './EntityBase'
import { outputTxidKeys, sameOutputTxid } from './retainsTransactionProof'
import { otherOutputSpellings } from './outputSpelling'
import { otherTransactionSpellings } from './transactionSpelling'

/** A missing foreign basket is an incoherent sync chunk, not an unbasketed output. */
function mappedBasketId(basketId: number | undefined, syncMap: SyncMap): number | undefined {
  return basketId == null ? undefined : verifyId(syncMap.outputBasket.idMap[verifyId(basketId)])
}

/** Payload may be an original array or descriptor DATA. This policy selects
 * fields without parsing or authenticating them. Its caller must enforce the
 * actual unresolved-reclaim quarantine before persisting a spendable output. */
export type OutputMergeRow<Binary, Text = string> = Omit<
  TableOutput,
  | 'lockingScript'
  | 'outputDescription'
  | 'spendingDescription'
  | 'customInstructions'
  | 'derivationPrefix'
  | 'derivationSuffix'
  | 'type'
  | 'purpose'
> & {
  lockingScript?: Binary
  outputDescription: Text
  spendingDescription?: Text
  customInstructions?: Text
  derivationPrefix?: Text
  derivationSuffix?: Text
  type: Text
  purpose: Text
}
export function planOutputMerge<Binary, Text = string>(
  current: OutputMergeRow<Binary, Text>,
  incoming: OutputMergeRow<Binary, Text>,
  syncMap: SyncMap,
  mappedParents?: Readonly<{ basketId?: number; spentBy?: number }>
): OutputMergeRow<Binary, Text> | undefined {
  if (!(incoming.updated_at > current.updated_at)) return undefined
  if (
    mappedParents !== undefined &&
    ((incoming.basketId != null) !== (mappedParents.basketId !== undefined) ||
      (incoming.spentBy != null) !== (mappedParents.spentBy !== undefined))
  )
    throw new Error('Archive output parents require complete mapped destination IDs')
  return {
    ...current,
    // A private archive can carry signed/zero original IDs. Its separate
    // producer supplies freshly checked positive destination parent DATA.
    // Ordinary legacy callers retain their established mapping contract.
    basketId:
      mappedParents === undefined
        ? mappedBasketId(incoming.basketId, syncMap)
        : mappedParents.basketId === undefined
          ? undefined
          : verifyId(mappedParents.basketId),
    spentBy:
      mappedParents === undefined
        ? incoming.spentBy
          ? syncMap.transaction.idMap[incoming.spentBy]
          : undefined
        : mappedParents.spentBy === undefined
          ? undefined
          : verifyId(mappedParents.spentBy),
    spendable: incoming.spendable,
    change: incoming.change,
    type: incoming.type,
    providedBy: incoming.providedBy,
    purpose: incoming.purpose,
    outputDescription: incoming.outputDescription,
    spendingDescription: incoming.spendingDescription,
    senderIdentityKey: incoming.senderIdentityKey,
    customInstructions: incoming.customInstructions,
    scriptLength: incoming.scriptLength,
    scriptOffset: incoming.scriptOffset,
    lockingScript: incoming.lockingScript,
    updated_at: new Date(Math.max(incoming.updated_at.getTime(), current.updated_at.getTime()))
  }
}

const siblingPageSize = 32

function outpointConflict(): WERR_BAD_REQUEST {
  return new WERR_BAD_REQUEST('The wallet outpoint belongs to another transaction record.')
}

function assertOutputOwner(actual: TableOutput | undefined, transactionId: number): void {
  if (actual && actual.transactionId !== transactionId) throw outpointConflict()
}

async function checkSiblingOutputs(
  transactionId: number,
  first: ReadonlyArray<{ transactionId: number }>,
  next: (offset: number) => Promise<ReadonlyArray<{ transactionId: number }>>,
  find: (id: number) => Promise<TableOutput | undefined>
): Promise<void> {
  let siblings = first
  for (let offset = siblingPageSize; ; offset += siblingPageSize) {
    for (const sibling of siblings) {
      if (sibling.transactionId !== transactionId && (await find(sibling.transactionId)) != null)
        throw outpointConflict()
    }
    if (siblings.length < siblingPageSize) return
    siblings = await next(offset)
  }
}

/** SQL guarantees one vout per transaction row, not per txid. A historical
 * sibling can already own this outpoint, even when its output omitted txid. */
async function findOutputForMerge(
  storage: EntityStorage,
  userId: number,
  transactionId: number,
  incoming: TableOutput,
  trx?: TrxToken
): Promise<TableOutput | undefined> {
  const page = (txid: string, offset: number) =>
    storage.findTransactions({
      partial: { userId, txid },
      noRawTx: true,
      paged: { limit: siblingPageSize, offset },
      trx
    })
  // A single indexed read normally establishes both parent and siblings.
  // A missing txid, a later page or a reclaim requires the mapped parent too.
  const first = incoming.txid ? await page(incoming.txid, 0) : undefined
  const parent =
    first?.find(row => row.transactionId === transactionId && row.userId === userId) ??
    verifyOneOrNone(await storage.findTransactions({ partial: { userId, transactionId }, noRawTx: true, trx }))
  if (parent == null) throw new WERR_BAD_REQUEST('The wallet output has no matching parent transaction.')
  const { vout } = incoming
  const txid = incoming.txid || parent.txid
  const find = async (id: number) =>
    verifyOneOrNone(
      await storage.findOutputs({ partial: { userId, transactionId: id, vout }, noScript: id !== transactionId, trx })
    )
  if (!txid) return await find(transactionId)
  if (parent.txid && !sameOutputTxid(parent.txid, txid) && parent.noSendExpiryReclaimTxid !== txid)
    throw outpointConflict()
  const spellings = await otherTransactionSpellings(storage, userId, txid, trx)
  // The probe returns at most two distinct alternatives. Two means there
  // may be further aliases, so absence from those keys cannot prove ownership.
  if (spellings.length > 1) throw outpointConflict()
  const outputKeys = await otherOutputSpellings(storage, userId, txid, vout, trx)
  if (outputKeys.length > 1) throw outpointConflict()
  const keys = new Set([...outputTxidKeys(txid, parent.txid), ...spellings, ...outputKeys])
  let stored: TableOutput | undefined
  for (const key of keys) {
    const actual = verifyOneOrNone(
      await storage.findOutputs({ partial: { userId, txid: key, vout }, paged: { limit: 2 }, trx })
    )
    assertOutputOwner(actual, transactionId)
    stored ??= actual
    await checkSiblingOutputs(
      transactionId,
      key === incoming.txid && first ? first : await page(key, 0),
      offset => page(key, offset),
      find
    )
  }
  stored ??= await find(transactionId)
  if (incoming.txid && stored?.txid && !sameOutputTxid(incoming.txid, stored.txid)) throw outpointConflict()
  return stored
}

async function quarantineUnresolvedBrc177Reclaim(
  output: EntityOutput,
  storage: EntityStorage,
  trx?: TrxToken
): Promise<void> {
  if (!output.spendable || output.txid == null) return
  const target = verifyOneOrNone(
    await storage.findTransactions({
      partial: { userId: output.userId, noSendExpiryReclaimTxid: output.txid },
      trx
    })
  )
  if (target != null && target.noSendExpiryState !== 'reclaimed') {
    output.spendable = false
  }
}

export class EntityOutput extends EntityBase<TableOutput> {
  constructor(api?: TableOutput) {
    const now = new Date()
    super(
      api || {
        outputId: 0,
        created_at: now,
        updated_at: now,
        userId: 0,
        transactionId: 0,
        spendable: false,
        change: false,
        satoshis: 0,
        outputDescription: '',
        vout: 0,
        type: '',
        providedBy: 'you',
        purpose: '',

        txid: undefined,
        basketId: undefined,
        spentBy: undefined,
        derivationPrefix: undefined,
        derivationSuffix: undefined,
        senderIdentityKey: undefined,
        customInstructions: undefined,
        spendingDescription: undefined,
        scriptLength: undefined,
        scriptOffset: undefined,
        lockingScript: undefined
      }
    )
  }

  override updateApi(): void {
    /* nothing needed yet... */
  }

  get outputId() {
    return this.api.outputId
  }

  set outputId(v: number) {
    this.api.outputId = v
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

  get userId() {
    return this.api.userId
  }

  set userId(v: number) {
    this.api.userId = v
  }

  get transactionId() {
    return this.api.transactionId
  }

  set transactionId(v: number) {
    this.api.transactionId = v
  }

  get basketId() {
    return this.api.basketId
  }

  set basketId(v: number | undefined) {
    this.api.basketId = v
  }

  get spentBy() {
    return this.api.spentBy
  }

  set spentBy(v: number | undefined) {
    this.api.spentBy = v
  }

  get vout() {
    return this.api.vout
  }

  set vout(v: number) {
    this.api.vout = v
  }

  get satoshis() {
    return this.api.satoshis
  }

  set satoshis(v: number) {
    this.api.satoshis = v
  }

  get outputDescription() {
    return this.api.outputDescription
  }

  set outputDescription(v: string) {
    this.api.outputDescription = v
  }

  get spendable() {
    return this.api.spendable
  }

  set spendable(v: boolean) {
    this.api.spendable = v
  }

  get change() {
    return this.api.change
  }

  set change(v: boolean) {
    this.api.change = v
  }

  get txid() {
    return this.api.txid
  }

  set txid(v: string | undefined) {
    this.api.txid = v
  }

  get type() {
    return this.api.type
  }

  set type(v: string) {
    this.api.type = v
  }

  get providedBy() {
    return this.api.providedBy
  }

  set providedBy(v: StorageProvidedBy) {
    this.api.providedBy = v
  }

  get purpose() {
    return this.api.purpose
  }

  set purpose(v: string) {
    this.api.purpose = v
  }

  get spendingDescription() {
    return this.api.spendingDescription
  }

  set spendingDescription(v: string | undefined) {
    this.api.spendingDescription = v
  }

  get derivationPrefix() {
    return this.api.derivationPrefix
  }

  set derivationPrefix(v: string | undefined) {
    this.api.derivationPrefix = v
  }

  get derivationSuffix() {
    return this.api.derivationSuffix
  }

  set derivationSuffix(v: string | undefined) {
    this.api.derivationSuffix = v
  }

  get senderIdentityKey() {
    return this.api.senderIdentityKey
  }

  set senderIdentityKey(v: string | undefined) {
    this.api.senderIdentityKey = v
  }

  get customInstructions() {
    return this.api.customInstructions
  }

  set customInstructions(v: string | undefined) {
    this.api.customInstructions = v
  }

  get lockingScript() {
    return this.api.lockingScript
  }

  set lockingScript(v: number[] | undefined) {
    this.api.lockingScript = v
  }

  get scriptLength() {
    return this.api.scriptLength
  }

  set scriptLength(v: number | undefined) {
    this.api.scriptLength = v
  }

  get scriptOffset() {
    return this.api.scriptOffset
  }

  set scriptOffset(v: number | undefined) {
    this.api.scriptOffset = v
  }

  override get id(): number {
    return this.api.outputId
  }

  override set id(v: number) {
    this.api.outputId = v
  }

  override get entityName(): string {
    return 'output'
  }

  override get entityTable(): string {
    return 'outputs'
  }

  override equals(ei: TableOutput, syncMap?: SyncMap | undefined): boolean {
    return (
      this.transactionId === (syncMap != null ? syncMap.transaction.idMap[ei.transactionId] : ei.transactionId) &&
      this.basketId === (syncMap != null && ei.basketId ? syncMap.outputBasket.idMap[ei.basketId] : ei.basketId) &&
      this.spentBy === (syncMap != null && ei.spentBy ? syncMap.transaction.idMap[ei.spentBy] : ei.spentBy) &&
      this.vout === ei.vout &&
      this.satoshis === ei.satoshis &&
      this.spendable === ei.spendable &&
      this.change === ei.change &&
      this.txid === ei.txid &&
      this.type === ei.type &&
      this.providedBy === ei.providedBy &&
      this.purpose === ei.purpose &&
      this.outputDescription === ei.outputDescription &&
      this.spendingDescription === ei.spendingDescription &&
      this.derivationPrefix === ei.derivationPrefix &&
      this.derivationSuffix === ei.derivationSuffix &&
      this.senderIdentityKey === ei.senderIdentityKey &&
      this.customInstructions === ei.customInstructions &&
      optionalArraysEqual(this.lockingScript, ei.lockingScript) &&
      this.scriptLength === ei.scriptLength &&
      this.scriptOffset === ei.scriptOffset
    )
  }

  static async mergeFind(
    storage: EntityStorage,
    userId: number,
    ei: TableOutput,
    syncMap: SyncMap,
    trx?: TrxToken
  ): Promise<{ found: boolean; eo: EntityOutput; eiId: number }> {
    const transactionId = verifyId(syncMap.transaction.idMap[verifyId(ei.transactionId)])
    const ef = await findOutputForMerge(storage, userId, transactionId, ei, trx)
    return {
      found: ef != null,
      eo: new EntityOutput(ef || { ...ei }),
      eiId: verifyId(ei.outputId)
    }
  }

  override async mergeNew(storage: EntityStorage, userId: number, syncMap: SyncMap, trx?: TrxToken): Promise<void> {
    // Validate before mutating the entity so a rejected chunk can be retried.
    const basketId = mappedBasketId(this.basketId, syncMap)
    this.userId = userId
    this.basketId = basketId
    this.transactionId = syncMap.transaction.idMap[this.transactionId]
    this.spentBy = this.spentBy ? syncMap.transaction.idMap[this.spentBy] : undefined
    await quarantineUnresolvedBrc177Reclaim(this, storage, trx)
    this.outputId = 0
    this.outputId = await storage.insertOutput(this.toApi(), trx)
  }

  override async mergeExisting(
    storage: EntityStorage,
    since: Date | undefined,
    ei: TableOutput,
    syncMap: SyncMap,
    trx?: TrxToken
  ): Promise<boolean> {
    const planned = planOutputMerge(this.api, ei, syncMap)
    if (planned === undefined) return false
    const previousUpdatedAt = this.updated_at
    Object.assign(this.api, planned, { updated_at: previousUpdatedAt })
    await quarantineUnresolvedBrc177Reclaim(this, storage, trx)
    this.updated_at = planned.updated_at
    await storage.updateOutput(this.id, this.toApi(), trx)
    return true
  }
}
