import { outputSpelling } from './schema/entities/outputSpelling'
import { outputSpellingsIdb } from './schema/outputSpellingsIdb'
import { transactionSpelling } from './schema/entities/transactionSpelling'
import { transactionSpellingsIdb } from './schema/transactionSpellingsIdb'
import { recoverInputProofs } from './methods/recoverInputProofs'
import {
  parseSnapshotSyncContentPosition,
  parseSnapshotSyncContentRevision,
  type SnapshotSyncContentPosition
} from './snapshot/SnapshotSyncContentRevision'
import { closeSnapshotJournalSource } from './snapshot/journal/closeSnapshotJournalSource'
import { recoveredProofUpdate, sameSyncProof } from './methods/validateSyncProof'
import { type ValidListActionsArgs, type ValidListOutputsArgs } from '@bsv/sdk/wallet/validationHelpers'
import { deleteDB, IDBPDatabase, IDBPObjectStore, IDBPTransaction, openDB } from 'idb'
import {
  matchesCertificateFieldPartial,
  matchesCertificatePartial,
  matchesCommissionPartial,
  matchesMonitorEventPartial,
  matchesOutputBasketPartial,
  matchesOutputPartial,
  matchesOutputTagMapPartial,
  matchesOutputTagPartial,
  matchesProvenTxPartial,
  matchesProvenTxReqPartial,
  matchesSyncStatePartial,
  matchesTransactionPartial,
  matchesTxLabelMapPartial,
  matchesTxLabelPartial,
  upgradeAllStoresV1,
  upgradeActionBatchStoresV2
} from './idbHelpers'
import { ListActionsResult, ListOutputsResult } from '@bsv/sdk'
import {
  TableCertificate,
  TableCertificateField,
  TableCertificateX,
  TableCommission,
  TableMonitorEvent,
  TableOutput,
  TableOutputBasket,
  TableOutputTag,
  TableOutputTagMap,
  TableProvenTx,
  TableProvenTxReq,
  TableSettings,
  TableSyncState,
  TableTransaction,
  TableTxLabel,
  TableTxLabelMap,
  TableUser
} from './schema/tables'
import { TableActionBatch, TableActionBatchBlob, TableActionBatchOutput } from './schema/tables/TableActionBatch'
import { verifyId, verifyOneOrNone } from '../utility/utilityHelpers'
import { StorageAdminStats, StorageProvider, StorageProviderOptions } from './StorageProvider'
import { StorageIdbSchema } from './schema/StorageIdbSchema'
import { DBType } from './StorageReader'
import { listActionsIdb } from './methods/listActionsIdb'
import { listOutputsIdb } from './methods/listOutputsIdb'
import { reviewStatusIdb } from './methods/reviewStatusIdb'
import { purgeDataIdb } from './methods/purgeDataIdb'
import {
  AuthId,
  FindCertificateFieldsArgs,
  FindCertificatesArgs,
  FindCommissionsArgs,
  FindForUserSincePagedArgs,
  FindMonitorEventsArgs,
  FindOutputBasketsArgs,
  FindOutputsArgs,
  FindOutputTagMapsArgs,
  FindOutputTagsArgs,
  FindProvenTxReqsArgs,
  FindProvenTxsArgs,
  FindSyncStatesArgs,
  FindTransactionsArgs,
  FindTxLabelMapsArgs,
  FindTxLabelsArgs,
  FindUsersArgs,
  ProvenOrRawTx,
  PurgeParams,
  PurgeResults,
  TrxToken,
  WalletStorageProvider
} from '../sdk/WalletStorage.interfaces'
import {
  WERR_INTERNAL,
  WERR_INVALID_OPERATION,
  WERR_INVALID_PARAMETER,
  WERR_NETWORK_CHAIN,
  WERR_NOT_IMPLEMENTED,
  WERR_UNAUTHORIZED
} from '../sdk/WERR_errors'
import { EntityTimeStamp, TransactionStatus } from '../sdk/types'
import { isAutoSpendableChangeOutput, managedChangeOutputFields } from './methods/managedChange'
import { selectCanonicalChange } from './methods/actionPlanning'
import { restoreOutputScript } from './methods/restoreOutputScript'
import {
  DEFAULT_MANAGED_CHANGE_MINIMUM_SATOSHIS,
  isLegacyManagedChangeBasketDefault
} from './methods/managedChangePolicy'
import type { Brc177NoSendExpiryState } from '../utility/brc177NoSendExpiry'
import { readIdbPackedPage, type IdbPackedCursor, type IdbPackedPage, type IdbPackedPageOptions } from './idbPackedPage'
import type { WalletSnapshotTable } from './snapshot/WalletReadSnapshot'
import type { WalletReadSnapshotOptions } from './snapshot/WalletReadSnapshot'
import type { SnapshotSyncStorage } from './snapshot/SnapshotSync'
import { openPackedIdbSyncSource } from './snapshot/openPackedIdbSyncSource'
import {
  PackedIdbConnection,
  getPackedIdbConnection,
  requirePackedIdbTransaction,
  capturePackedIdbRetainedFields,
  type PackedIdbRetainedFields
} from './idbPackedConnection'
import {
  packedIdbDateTimestamp,
  upgradePackedIdb,
  type PackedIdbDatabase,
  type PackedIdbTransaction
} from './idbPackedFields'
import {
  collectPackedIdb,
  openPackedIdbSnapshot,
  readCurrentPackedIdbPage,
  type PackedIdbReadSnapshot
} from './idbPackedSnapshot'
import { PackedIdbStagedField, type PackedIdbStageOptions } from './idbPackedStaging'
import { upgradeIdbImportJournal } from './idbImportJournalSchema'
import { IdbSnapshotSyncDestination } from './snapshot/IdbSnapshotSyncDestination'
import { readBrc38IdbProfileSelection, type Brc38IdbProfileSelectionOptions } from './portable/Brc38IdbProfileSelection'

export interface StorageIdbOptions extends StorageProviderOptions {
  /**
   * Optional IndexedDB base name. Defaults to `wallet-toolbox-${chain}net`.
   * Packed storage appends `-packed-v1`. Isolated restore uses its fixed
   * profile namespace and cannot be combined with a custom name. Changing the
   * name for an existing wallet opens an empty database until its data is moved.
   */
  dbName?: string
  /** Explicit new namespace/layout. Existing v6 array wallets are never
   * upgraded in place. Quotas measure retained logical data, not browser disk. */
  packed?: { maximumLogicalBytes?: number; maximumRecords?: number }
  /** Explicit isolated candidate. The caller supplies a fresh 128-bit profile
   * identifier; this never selects or upgrades the default wallet namespace.
   * Creating/opening a provider is not authentication or activation proof. */
  isolatedRestore?: { profileId: string }
}

type WalletUpgradeTransaction = IDBPTransaction<StorageIdbSchema, string[], 'versionchange'>
type WalletLayoutTransaction = WalletUpgradeTransaction | IDBPTransaction<StorageIdbSchema, string[], 'readonly'>
type WalletStoreLayout = [
  keyPath: string | string[],
  autoIncrement: boolean,
  indexes: string[],
  uniqueIndexes?: string[]
]

// Required v7 stores in transaction order. Additional indexes and stores are
// allowed. Compound index names join their key fields with underscores.
const walletLayout: Record<string, WalletStoreLayout> = {
  action_batches: ['actionBatchId', true, ['userId', 'expiresAt'], ['userId_batchId']],
  action_batch_outputs: ['outputId', false, ['actionBatchId']],
  action_batch_blobs: [['actionBatchId', 'digest'], false, ['actionBatchId']],
  certificates: ['certificateId', true, ['userId'], ['userId_type_certifier_serialNumber']],
  certificate_fields: [['certificateId', 'fieldName'], false, ['userId', 'certificateId']],
  commissions: ['commissionId', true, ['userId'], ['transactionId']],
  monitor_events: ['id', true, []],
  outputs: [
    'outputId',
    true,
    ['userId', 'userId_basketId', 'transactionId', 'basketId', 'spentBy'],
    ['transactionId_vout_userId', 'txid_vout_userId']
  ],
  output_baskets: ['basketId', true, ['userId'], ['name_userId']],
  output_tags: ['outputTagId', true, ['userId'], ['tag_userId']],
  output_tags_map: [['outputTagId', 'outputId'], false, ['outputTagId', 'outputId']],
  proven_txs: ['provenTxId', true, ['height'], ['txid']],
  proven_tx_reqs: ['provenTxReqId', true, ['provenTxId', 'status', 'batch'], ['txid']],
  sync_states: ['syncStateId', true, ['userId', 'status'], ['refNum']],
  transactions: [
    'transactionId',
    true,
    ['userId', 'status', 'status_userId', 'provenTxId', 'txid_userId', 'noSendExpiryState', 'noSendExpiryReclaimTxid'],
    ['reference']
  ],
  tx_labels: ['txLabelId', true, ['userId'], ['label_userId']],
  tx_labels_map: [['txLabelId', 'transactionId'], false, ['txLabelId', 'transactionId']],
  users: ['userId', true, [], ['identityKey']],
  settings: ['storageIdentityKey', false, []]
}

function matchesWalletStore(
  tx: WalletLayoutTransaction,
  name: string,
  [keyPath, autoIncrement, indexes, unique = []]: WalletStoreLayout
): boolean {
  if (!tx.objectStoreNames.contains(name)) return false
  const store = tx.objectStore(name)
  if (store.autoIncrement !== autoIncrement || JSON.stringify(store.keyPath) !== JSON.stringify(keyPath)) return false
  for (const indexName of [...indexes, ...unique]) {
    if (!store.indexNames.contains(indexName)) return false
    const index = store.index(indexName)
    const path = indexName.includes('_') ? indexName.split('_') : indexName
    if (
      index.multiEntry ||
      index.unique !== unique.includes(indexName) ||
      JSON.stringify(index.keyPath) !== JSON.stringify(path)
    )
      return false
  }
  return true
}

function walletSettings(rows: TableSettings[], chain: TableSettings['chain']): TableSettings {
  if (rows.length !== 1) throw new WERR_INTERNAL('Wallet storage requires exactly one settings row')
  const row = rows[0]
  if (
    row?.dbtype !== 'IndexedDB' ||
    typeof row.storageIdentityKey !== 'string' ||
    row.storageIdentityKey.length === 0 ||
    typeof row.storageName !== 'string' ||
    row.storageName.length === 0 ||
    !Number.isSafeInteger(row.maxOutputScript) ||
    row.maxOutputScript < 0 ||
    !Number.isFinite(packedIdbDateTimestamp(row.created_at)) ||
    !Number.isFinite(packedIdbDateTimestamp(row.updated_at))
  )
    throw new WERR_INVALID_OPERATION('Unrecognized IndexedDB wallet settings')
  if (row.chain !== chain) throw new WERR_NETWORK_CHAIN()
  return row
}

// A database already at version 7 never enters the upgrade callback. Check
// its actual schema and settings in a readonly view before any default migration.
async function readWalletSettings(
  db: IDBPDatabase<StorageIdbSchema>,
  chain: TableSettings['chain'],
  packed: boolean
): Promise<TableSettings> {
  const names = Object.keys(walletLayout)
  if (names.some(name => !db.objectStoreNames.contains(name)))
    throw new WERR_INVALID_OPERATION('Incomplete IndexedDB wallet layout')
  const tx = db.transaction(names, 'readonly')
  try {
    for (const name of names) {
      if (!matchesWalletStore(tx, name, walletLayout[name]))
        throw new WERR_INVALID_OPERATION('Unrecognized IndexedDB wallet layout')
    }
    if (packed && !matchesWalletStore(tx, 'certificates', ['certificateId', true, ['userId_certifier_serialNumber']]))
      throw new WERR_INVALID_OPERATION('Unrecognized packed IndexedDB wallet layout')
    return walletSettings(await tx.objectStore('settings').getAll(undefined, 2), chain)
  } finally {
    await tx.done
  }
}

/**
 * Shared cursor-scan loop used by all `filterXxx` methods of StorageIdb.
 *
 * Walks `cursor` forward, applying `since`, a caller-supplied `matches`
 * predicate, paging (offset / limit), and an async `accept` callback for
 * records that pass all filters.  Returns the number of accepted records.
 *
 * Implemented as a module-level helper (not a class method) so that
 * profiling/instrumentation that wraps class-prototype methods cannot
 * intercept or mutate its `matches` / `accept` callbacks.
 */
async function scanCursor<T extends { updated_at: Date }>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  cursor: any,
  since: Date | undefined,
  offset: number,
  limit: number | undefined,
  matches: (r: T) => boolean | Promise<boolean>,
  accept: (r: T) => void,
  next?: () => Promise<unknown>
): Promise<number> {
  let skipped = 0
  let count = 0
  for (; cursor != null; cursor = next == null ? await cursor.continue() : await next()) {
    const r: T = cursor.value
    if (since != null && since > r.updated_at) continue
    if (!(await matches(r))) continue
    if (skipped < offset) {
      skipped++
      continue
    }
    accept(r)
    count++
    if ((limit ?? 0) > 0 && count >= (limit as number)) break
  }
  return count
}

/**
 * This class implements the `StorageProvider` interface using IndexedDB,
 * via the promises wrapper package `idb`.
 */
export class StorageIdb extends StorageProvider implements WalletStorageProvider {
  dbName: string
  db?: IDBPDatabase<StorageIdbSchema>
  private managedChangeDefaultsMigrated = false
  private readonly packedOptions?: Readonly<{ maximumLogicalBytes: number; maximumRecords: number }>
  private readonly restoreProfileId?: string

  constructor(options: StorageIdbOptions) {
    super(options)
    const restoreProfileId = options.isolatedRestore?.profileId
    if (
      restoreProfileId !== undefined &&
      (options.packed === undefined || typeof restoreProfileId !== 'string' || !/^[0-9a-f]{32}$/.test(restoreProfileId))
    )
      throw new WERR_INVALID_PARAMETER('isolatedRestore', 'a new packed profile with a 128-bit identifier')
    if (
      options.dbName !== undefined &&
      (typeof options.dbName !== 'string' || options.dbName.trim() === '' || options.dbName !== options.dbName.trim())
    )
      throw new WERR_INVALID_PARAMETER('dbName', 'a non-empty IndexedDB base name without surrounding whitespace')
    if (options.dbName !== undefined && /-(?:packed-v1|restore-v1-[0-9a-f]{32})$/.test(options.dbName))
      throw new WERR_INVALID_PARAMETER('dbName', 'a base name without a reserved packed or restore suffix')
    if (options.dbName !== undefined && restoreProfileId !== undefined)
      throw new WERR_INVALID_PARAMETER('dbName', 'not supported with isolatedRestore')
    this.restoreProfileId = restoreProfileId
    this.packedOptions =
      options.packed === undefined
        ? undefined
        : Object.freeze({
            maximumLogicalBytes: options.packed.maximumLogicalBytes ?? 17179869184,
            maximumRecords: options.packed.maximumRecords ?? 2000000000
          })
    const base = options.dbName ?? `wallet-toolbox-${this.chain}net`
    this.dbName = `${base}${
      restoreProfileId === undefined
        ? this.packedOptions === undefined
          ? ''
          : '-packed-v1'
        : '-restore-v1-' + restoreProfileId
    }`
  }

  protected override supportsActionBatchPersistence(): boolean {
    return true
  }

  protected override supportsStorageAccessScheduling(): boolean {
    return true
  }

  protected override supportsNoSendExpiryPersistence(): boolean {
    return true
  }

  protected override requiresActionBatchCleanupBeforeCreateAction(): boolean {
    return false
  }

  /**
   * This method must be called at least once before any other method accesses the database,
   * and each time the schema may have updated.
   *
   * If the database has already been created in this context, `storageName` and `storageIdentityKey`
   * are ignored.
   *
   * @param storageName
   * @param storageIdentityKey
   * @returns
   */
  async migrate(storageName: string, storageIdentityKey: string): Promise<string> {
    const db = await this.verifyDB(storageName, storageIdentityKey)
    return db.version.toString()
  }

  /** Additive version-one native packed page adapter. Every call freshly binds
   * the actual profile/settings in a readonly transaction; it does not claim a
   * retained immutable snapshot across pages. Legacy find methods keep their
   * number-array declarations and behavior. */
  async readPackedStoragePage<T extends WalletSnapshotTable>(
    identityKey: string,
    table: T,
    cursor?: IdbPackedCursor,
    options?: IdbPackedPageOptions
  ): Promise<IdbPackedPage<T>> {
    const db = await this.verifyDB()
    if (getPackedIdbConnection(db) !== undefined)
      return await readCurrentPackedIdbPage(db, identityKey, this.chain, table, cursor, options)
    return await readIdbPackedPage(db, identityKey, this.chain, table, cursor, options)
  }

  override supportsWalletReadSnapshot(): boolean {
    return this.packedOptions !== undefined
  }

  /** Discoverable retained packed source for manager copy scheduling. Destination
   * support must independently negotiate its actual durable merge schema. */
  override getSnapshotSync(): SnapshotSyncStorage | undefined {
    if (this.packedOptions === undefined) return undefined
    const destination = new IdbSnapshotSyncDestination(this, chunk => this.prepareSyncProofs(chunk))
    return {
      fallbackOnResourceError: false,
      supportsDestination: () => destination.supportsDestination(),
      supportsContentDestination: () => destination.supportsContentDestination(),
      openContentSource: (identityKey, options) => openPackedIdbSyncSource(this, identityKey, options),
      observeContentRevision: (identityKey, since, options) =>
        this.observeSnapshotSyncContentRevision(identityKey, since, options),
      beginContent: (source, activeStorage, revision) => destination.beginContent(source, activeStorage, revision),
      previousContentReceipt: (identityKey, sourceIdentity) =>
        destination.previousContentReceipt(identityKey, sourceIdentity),
      confirmContentReceipt: (identityKey, sourceIdentity, revision) =>
        destination.confirmContentReceipt(identityKey, sourceIdentity, revision),
      openSource: (identityKey, options) => openPackedIdbSyncSource(this, identityKey, options),
      begin: (source, activeStorage) => destination.begin(source, activeStorage),
      checkpoint: (identityKey, sourceIdentity) => destination.checkpoint(identityKey, sourceIdentity),
      prepare: (checkpoint, page) => destination.prepare(checkpoint, page),
      prepareFields: (checkpoint, page, source, signal) => destination.prepareFields(checkpoint, page, source, signal),
      fieldPageLimits: destination.fieldPageLimits
    }
  }

  /** Observe only the actual retained metadata/clock owner; a new full copy
   * still runs the original complete closure validation in its own source. */
  async observeSnapshotSyncContentRevision(
    identityKey: string,
    input?: SnapshotSyncContentPosition,
    options: WalletReadSnapshotOptions = {}
  ) {
    const since = input === undefined ? undefined : parseSnapshotSyncContentPosition(input)
    const source = await this.openWalletReadSnapshot(identityKey, options)
    let failure: { error: unknown } | undefined, result: ReturnType<typeof parseSnapshotSyncContentRevision> | undefined
    try {
      if (source.readContentRevision === undefined)
        throw new WERR_INVALID_OPERATION('Actual packed content revision reader is unavailable')
      result = parseSnapshotSyncContentRevision(await source.readContentRevision(since))
    } catch (error) {
      failure = { error }
    }
    try {
      await closeSnapshotJournalSource(source, options.signal)
    } catch (error) {
      if (failure !== undefined && error !== failure.error)
        throw new AggregateError([failure.error, error], 'Packed content observation and physical cleanup failed', {
          cause: failure.error
        })
      throw error
    }
    if (failure !== undefined) throw failure.error
    return result
  }

  /** Durable MVCC ceiling with short page/extent transactions. The returned
   * genuine snapshot owns its finite lease; cursors are positions only. */
  override async openWalletReadSnapshot(
    identityKey: string,
    options: WalletReadSnapshotOptions = {}
  ): Promise<PackedIdbReadSnapshot> {
    if (this.packedOptions === undefined)
      throw new WERR_NOT_IMPLEMENTED('Wallet read snapshot pages are not supported by this provider')
    return await openPackedIdbSnapshot(await this.verifyDB(), identityKey, this.chain, options)
  }

  async collectPackedStorage(
    maximumVersions = 128,
    maximumChunks = 256
  ): Promise<{ versions: number; chunks: number }> {
    return await collectPackedIdb(await this.verifyDB(), maximumVersions, maximumChunks)
  }

  /** Explicit finite native selection read for this durable restored namespace.
   * It does not authenticate/replay an archive, renew its import admission or
   * qualify current wallet data. PUBLISHED candidates remain inactive. */
  async readRestoredProfileSelection(
    options: Brc38IdbProfileSelectionOptions
  ): Promise<Awaited<ReturnType<typeof readBrc38IdbProfileSelection>>> {
    const captured = Object.freeze({
        workingAllocation: options.workingAllocation,
        expiresAt: options.expiresAt,
        signal: options.signal
      }),
      name = this.dbName,
      profileId = this.restoreProfileId,
      chain = this.chain
    if (profileId === undefined || name !== `wallet-toolbox-${chain}net-restore-v1-${profileId}`)
      throw new WERR_INVALID_OPERATION('Restored profile selection requires its actual isolated namespace')
    const owner = getPackedIdbConnection(await this.verifyDB())
    if (owner === undefined || owner.database.name !== name || this.dbName !== name || this.chain !== chain)
      throw new WERR_INVALID_OPERATION('Restored profile provider changed during selection')
    const current = await readBrc38IdbProfileSelection(owner, captured)
    if (
      current.publication.databaseName !== name ||
      current.publication.chain !== chain ||
      this.dbName !== name ||
      this.chain !== chain
    )
      throw new WERR_INVALID_OPERATION('Restored profile native selection differs from this provider')
    return current
  }

  async beginPackedStorageField(options: PackedIdbStageOptions): Promise<PackedIdbStagedField> {
    const captured = Object.freeze({ ...options })
    const owner = getPackedIdbConnection(await this.verifyDB())
    if (owner === undefined)
      throw new WERR_INVALID_OPERATION('Packed storage fields require the explicit packed IndexedDB layout')
    return await PackedIdbStagedField.open(owner, captured)
  }

  /** Complete replacement metadata plus actual staged fields. Original table
   * indexes/unique constraints still decide native IDs and conflicts. */
  async writeStagedStorageRow(
    store: string,
    fields: Readonly<Record<string, unknown>>,
    staged: Readonly<Record<string, PackedIdbStagedField>>,
    mode: 'put' | 'add' = 'put',
    trx?: TrxToken,
    retained?: PackedIdbRetainedFields
  ): Promise<IDBValidKey> {
    const retainedFields = capturePackedIdbRetainedFields(retained)
    const owner = getPackedIdbConnection(await this.verifyDB())
    if (owner === undefined || !this.allStores.includes(store) || (mode !== 'put' && mode !== 'add'))
      throw new WERR_INVALID_OPERATION(
        'Staged storage row requires the current packed IndexedDB provider and a wallet table'
      )
    if (trx !== undefined)
      return await owner.writeStagedInTransaction(
        trx as PackedIdbTransaction,
        store,
        fields,
        staged,
        mode === 'add',
        retainedFields
      )
    return await owner.writeStaged(store, fields, staged, mode === 'add', retainedFields)
  }

  /**
   * Following initial database initialization, this method verfies that db is ready for use.
   *
   * @throws `WERR_INVALID_OPERATION` if the database has not been initialized by a call to `migrate`.
   *
   * @param storageName
   * @param storageIdentityKey
   *
   * @returns
   */
  async verifyDB(storageName?: string, storageIdentityKey?: string): Promise<IDBPDatabase<StorageIdbSchema>> {
    if (this.db != null) return this.db
    const db = await this.initDB(storageName, storageIdentityKey)
    try {
      const settings = await readWalletSettings(db, this.chain, this.packedOptions !== undefined)
      await this.migrateManagedChangeDefaults(db)
      this._settings = settings
      this.db = db
      this.whenLastAccess = new Date()
      return db
    } catch (error) {
      db.close()
      throw error
    }
  }

  /**
   * Convert the standard optional `TrxToken` parameter into either a direct knex database instance,
   * or a Knex.Transaction as appropriate.
   */
  toDbTrx(
    stores: string[],
    mode: 'readonly' | 'readwrite',
    trx?: TrxToken
  ): IDBPTransaction<StorageIdbSchema, string[], 'readwrite' | 'readonly'> {
    if (trx != null) {
      if (this.db !== undefined && getPackedIdbConnection(this.db) !== undefined)
        requirePackedIdbTransaction(this.db, trx as object)
      const t = trx as IDBPTransaction<StorageIdbSchema, string[], 'readwrite' | 'readonly'>
      return t
    } else {
      if (this.db == null) throw new Error('not initialized')
      const db = this.db
      const trx = db.transaction(stores.length > 0 ? stores : this.allStores, mode)
      this.whenLastAccess = new Date()
      return trx
    }
  }

  /**
   * Called by `makeAvailable` to return storage `TableSettings`.
   * Since this is the first async method that must be called by all clients,
   * it is where async initialization occurs.
   *
   * After initialization, cached settings are returned.
   *
   * @param trx
   */
  async readSettings(trx?: TrxToken): Promise<TableSettings> {
    await this.verifyDB()
    if (trx != null || (this.db !== undefined && getPackedIdbConnection(this.db) !== undefined)) {
      const tx = this.toDbTrx(['settings'], 'readonly', trx),
        rows = await tx.objectStore('settings').getAll()
      if (trx == null) await tx.done
      if (rows.length !== 1) throw new WERR_INTERNAL('Wallet snapshot requires exactly one settings row')
      return this.validateEntity(rows[0])
    }
    return this._settings as TableSettings
  }

  async initDB(storageName?: string, storageIdentityKey?: string): Promise<IDBPDatabase<StorageIdbSchema>> {
    const chain = this.chain
    const maxOutputScript = 1024
    const packed = this.packedOptions
    const restoreProfileId = this.restoreProfileId
    if (restoreProfileId !== undefined && this.dbName !== `wallet-toolbox-${chain}net-restore-v1-${restoreProfileId}`)
      throw new WERR_INVALID_OPERATION('Isolated restore database namespace changed')
    if (
      packed !== undefined &&
      ((storageName !== undefined && (storageName.length < 1 || storageName.length > 4096)) ||
        (storageIdentityKey !== undefined && (storageIdentityKey.length < 1 || storageIdentityKey.length > 256)))
    )
      throw new WERR_INVALID_PARAMETER('storageName/storageIdentityKey', 'bounded packed-profile metadata')
    function applyUpgrade(db: IDBPDatabase<StorageIdbSchema>, transaction: WalletUpgradeTransaction): void {
      upgradeAllStoresV1(db)
      upgradeActionBatchStoresV2(db)
      const proofs = transaction.objectStore('proven_txs')
      if (!proofs.indexNames.contains('height')) proofs.createIndex('height', 'height')
      const transactions = transaction.objectStore('transactions')
      if (!transactions.indexNames.contains('txid_userId')) {
        transactions.createIndex('txid_userId', ['txid', 'userId'])
      }
      if (!transactions.indexNames.contains('noSendExpiryState')) {
        transactions.createIndex('noSendExpiryState', 'noSendExpiryState')
      }
      if (!transactions.indexNames.contains('noSendExpiryReclaimTxid')) {
        transactions.createIndex('noSendExpiryReclaimTxid', 'noSendExpiryReclaimTxid')
      }
      const outputs = transaction.objectStore('outputs')
      if (!outputs.indexNames.contains('userId_basketId')) {
        outputs.createIndex('userId_basketId', ['userId', 'basketId'])
      }
      if (!outputs.indexNames.contains('txid_vout_userId')) {
        outputs.createIndex('txid_vout_userId', ['txid', 'vout', 'userId'], { unique: true })
      }
      if (!db.objectStoreNames.contains('settings')) {
        if (storageName == null || storageName === '' || storageIdentityKey == null || storageIdentityKey === '') {
          throw new WERR_INVALID_OPERATION('migrate must be called before first access')
        }
        const settings = db.createObjectStore('settings', { keyPath: 'storageIdentityKey' })
        const s: TableSettings = {
          created_at: new Date(),
          updated_at: new Date(),
          storageIdentityKey,
          storageName,
          chain,
          dbtype: 'IndexedDB',
          maxOutputScript
        }
        void settings.put(s)
      }
      if (packed !== undefined) {
        // Fresh, unpublished packed namespaces only. Replica certificate
        // identity follows the entity policy and deliberately excludes type.
        transaction
          .objectStore('certificates')
          .createIndex('userId_certifier_serialNumber', ['userId', 'certifier', 'serialNumber'])
        upgradePackedIdb(db as unknown as PackedIdbDatabase, packed.maximumLogicalBytes, packed.maximumRecords)
      }
      if (restoreProfileId !== undefined) upgradeIdbImportJournal(db as unknown as PackedIdbDatabase)
    }

    let upgradeError: unknown
    const db = await openDB<StorageIdbSchema>(this.dbName, 7, {
      async upgrade(db, oldVersion, _newVersion, transaction) {
        // idb waits for the version-change transaction, not the callback's
        // promise. Only await its own requests and explicitly abort on refusal.
        void transaction.done.catch(() => undefined)
        try {
          if (oldVersion !== 0) {
            if (packed !== undefined)
              throw new WERR_INVALID_OPERATION('Packed IndexedDB requires a new database namespace')
            // The supported version 2 layout can contain only this outputs store.
            if (!matchesWalletStore(transaction, 'outputs', ['outputId', true, [], ['transactionId_vout_userId']]))
              throw new WERR_INVALID_OPERATION('Unrecognized IndexedDB wallet layout')
            if (db.objectStoreNames.contains('settings')) {
              if (!matchesWalletStore(transaction, 'settings', walletLayout.settings))
                throw new WERR_INVALID_OPERATION('Unrecognized IndexedDB wallet settings')
              walletSettings(await transaction.objectStore('settings').getAll(undefined, 2), chain)
            }
          }
          applyUpgrade(db, transaction)
        } catch (error) {
          upgradeError = error
          if (transaction.error == null) transaction.abort()
        }
      }
    }).catch((error: unknown) => {
      // An intentional abort otherwise replaces the wallet error with AbortError.
      throw upgradeError ?? error
    })
    return packed === undefined
      ? db
      : PackedIdbConnection.create(
          db as unknown as PackedIdbDatabase,
          packed.maximumLogicalBytes,
          packed.maximumRecords
        ).database
  }

  private async migrateManagedChangeDefaults(db: IDBPDatabase<StorageIdbSchema>): Promise<void> {
    if (this.managedChangeDefaultsMigrated) return
    // Isolated restore preserves historical source policy across process loss
    // and reopen. A later explicit operator/application policy migration is a
    // separate action; merely opening a restore candidate cannot rewrite it.
    if (this.restoreProfileId !== undefined) {
      this.managedChangeDefaultsMigrated = true
      return
    }
    const trx = db.transaction('output_baskets', 'readwrite')
    let cursor = await trx.store.openCursor()
    while (cursor != null) {
      const basket = cursor.value
      if (isLegacyManagedChangeBasketDefault(basket)) {
        await cursor.update({
          ...basket,
          minimumDesiredUTXOValue: DEFAULT_MANAGED_CHANGE_MINIMUM_SATOSHIS,
          updated_at: new Date()
        })
      }
      cursor = await cursor.continue()
    }
    await trx.done
    this.managedChangeDefaultsMigrated = true
  }

  //
  // StorageProvider abstract methods
  //

  async reviewStatus(args: { agedLimit: Date; trx?: TrxToken }): Promise<{ log: string }> {
    return await reviewStatusIdb(this, args)
  }

  async purgeData(params: PurgeParams, trx?: TrxToken): Promise<PurgeResults> {
    return await purgeDataIdb(this, params, trx)
  }

  /**
   * Proceeds in three stages:
   * 1. Find an output that exactly funds the transaction (if exactSatoshis is not undefined).
   * 2. Find an output that overfunds by the least amount (targetSatoshis).
   * 3. Find an output that comes as close to funding as possible (targetSatoshis).
   * 4. Return undefined if no output is found.
   *
   * Outputs must belong to userId and basketId and satisfy the wallet-managed
   * BRC-29 change policy.
   * Their corresponding transaction must have status of 'completed', 'unproven', or 'sending' (if excludeSending is false).
   *
   * @param userId
   * @param basketId
   * @param targetSatoshis
   * @param exactSatoshis
   * @param excludeSending
   * @param transactionId
   * @returns next funding output to add to transaction or undefined if there are none.
   */
  async allocateChangeInput(
    userId: number,
    basketId: number,
    targetSatoshis: number,
    exactSatoshis: number | undefined,
    excludeSending: boolean,
    transactionId: number
  ): Promise<TableOutput | undefined> {
    const dbTrx = this.toDbTrx(
      ['outputs', 'transactions', 'proven_txs', 'proven_tx_reqs', 'action_batch_outputs'],
      'readwrite'
    )
    try {
      const txStatus: TransactionStatus[] = ['completed', 'unproven']
      if (!excludeSending) txStatus.push('sending')
      const args: FindOutputsArgs = {
        partial: { userId, basketId, spendable: true, ...managedChangeOutputFields },
        txStatus,
        // Skip per-output script hydration during the candidate scan — we only need
        // the locking script for the one we actually pick below. Matches Knex's
        // pattern: SELECT candidates cheaply, hydrate the chosen output explicitly.
        noScript: true,
        trx: dbTrx
      }
      const reservationStore = dbTrx.objectStore('action_batch_outputs')
      if (reservationStore.get == null)
        throw new WERR_INTERNAL('IndexedDB action_batch_outputs store does not support get')
      const outputs: TableOutput[] = []
      for (const candidate of (await this.findOutputs(args)).filter(isAutoSpendableChangeOutput)) {
        if ((await reservationStore.get(candidate.outputId)) == null) outputs.push(candidate)
      }
      const output = selectCanonicalChange(outputs, targetSatoshis, exactSatoshis)
      if (output != null) {
        // mark output as spent by transactionId
        await this.updateOutput(output.outputId, { spendable: false, spentBy: transactionId }, dbTrx)
        // The candidate scan cleared every script; restore the chosen one, whether
        // it was offloaded into rawTx storage or stored inline on the row.
        await restoreOutputScript(this, output, dbTrx)
      }
      return output
    } finally {
      await dbTrx.done
    }
  }

  async getProvenOrRawTx(txid: string, trx?: TrxToken): Promise<ProvenOrRawTx> {
    const r: ProvenOrRawTx = {
      proven: undefined,
      rawTx: undefined,
      inputBEEF: undefined
    }

    r.proven = verifyOneOrNone(await this.findProvenTxs({ partial: { txid }, trx }))
    if (r.proven == null) {
      const req = verifyOneOrNone(await this.findProvenTxReqs({ partial: { txid }, trx }))
      if (req != null && ['unsent', 'unmined', 'unconfirmed', 'sending', 'nosend', 'completed'].includes(req.status)) {
        r.rawTx = req.rawTx
        r.inputBEEF = req.inputBEEF
      }
    }

    return r
  }

  override async getProvenOrRawTxs(txids: string[], trx?: TrxToken): Promise<Map<string, ProvenOrRawTx>> {
    const results = new Map<string, ProvenOrRawTx>()
    const unique = [...new Set(txids)]
    if (unique.length === 0) return results

    const dbTrx = this.toDbTrx(['proven_txs', 'proven_tx_reqs'], 'readonly', trx)
    const provenIndex = dbTrx.objectStore('proven_txs').index('txid')
    const requestIndex = dbTrx.objectStore('proven_tx_reqs').index('txid')
    const usableStatuses = new Set(['unsent', 'unmined', 'unconfirmed', 'sending', 'nosend', 'completed'])
    await Promise.all(
      unique.map(async txid => {
        const proven = (await provenIndex.get(txid)) as TableProvenTx | undefined
        if (proven != null) {
          results.set(txid, { proven: this.validateEntity(proven), rawTx: undefined, inputBEEF: undefined })
          return
        }
        const request = (await requestIndex.get(txid)) as TableProvenTxReq | undefined
        if (request != null && usableStatuses.has(request.status)) {
          const validated = this.validateEntity(request)
          results.set(txid, {
            proven: undefined,
            rawTx: Array.from(validated.rawTx),
            inputBEEF: validated.inputBEEF == null ? undefined : Array.from(validated.inputBEEF)
          })
          return
        }
        results.set(txid, { proven: undefined, rawTx: undefined, inputBEEF: undefined })
      })
    )
    if (trx == null) await dbTrx.done
    return results
  }

  async getRawTxOfKnownValidTransaction(
    txid?: string,
    offset?: number,
    length?: number,
    trx?: TrxToken
  ): Promise<number[] | undefined> {
    if (txid == null || txid === '') return undefined
    if (!this.isAvailable()) await this.makeAvailable()

    const sliceRequested =
      offset !== undefined && length !== undefined && Number.isInteger(offset) && Number.isInteger(length)
    // Slice path uses an extended status set that includes 'unfail' — matches Knex
    // canon at StorageKnex.ts:131. The non-slice path continues to delegate to
    // getProvenOrRawTx which uses the narrower set.
    const rawTx = sliceRequested ? await this.getRawTxForSlice(txid, trx) : await this.getRawTxFull(txid, trx)

    if (rawTx != null && sliceRequested) {
      return rawTx.slice(offset, offset + length)
    }
    return rawTx
  }

  private async getRawTxForSlice(txid: string, trx?: TrxToken): Promise<number[] | undefined> {
    const proven = verifyOneOrNone(await this.findProvenTxs({ partial: { txid }, trx }))
    if (proven != null) return proven.rawTx
    const req = verifyOneOrNone(await this.findProvenTxReqs({ partial: { txid }, trx }))
    const validStatuses = ['unsent', 'nosend', 'sending', 'unmined', 'completed', 'unfail']
    if (req != null && validStatuses.includes(req.status)) return req.rawTx
    return undefined
  }

  private async getRawTxFull(txid: string, trx?: TrxToken): Promise<number[] | undefined> {
    const r = await this.getProvenOrRawTx(txid, trx)
    return r.proven != null ? r.proven.rawTx : r.rawTx
  }

  async getLabelsForTransactionId(transactionId?: number, trx?: TrxToken): Promise<TableTxLabel[]> {
    const maps = await this.findTxLabelMaps({ partial: { transactionId, isDeleted: false }, trx })
    const labelIds = maps.map(m => m.txLabelId)
    const labels: TableTxLabel[] = []
    for (const txLabelId of labelIds) {
      // verifyOneOrNone: a map row may reference a label that was later soft-deleted.
      // Knex/Bun drop it via JOIN; match that behavior without leaking row identifiers.
      const label = verifyOneOrNone(await this.findTxLabels({ partial: { txLabelId, isDeleted: false }, trx }))
      if (label != null) labels.push(label)
    }
    return labels
  }

  async getTagsForOutputId(outputId: number, trx?: TrxToken): Promise<TableOutputTag[]> {
    const maps = await this.findOutputTagMaps({ partial: { outputId, isDeleted: false }, trx })
    const tagIds = maps.map(m => m.outputTagId)
    const tags: TableOutputTag[] = []
    for (const outputTagId of tagIds) {
      const tag = verifyOneOrNone(await this.findOutputTags({ partial: { outputTagId, isDeleted: false }, trx }))
      if (tag != null) tags.push(tag)
    }
    return tags
  }

  async listActions(auth: AuthId, vargs: ValidListActionsArgs): Promise<ListActionsResult> {
    if (auth.userId == null) throw new WERR_UNAUTHORIZED()
    return await listActionsIdb(this, auth, vargs)
  }

  async listOutputs(auth: AuthId, vargs: ValidListOutputsArgs): Promise<ListOutputsResult> {
    if (auth.userId == null) throw new WERR_UNAUTHORIZED()
    return await listOutputsIdb(this, auth, vargs)
  }

  async countChangeInputs(userId: number, basketId: number, excludeSending: boolean): Promise<number> {
    const txStatus: TransactionStatus[] = ['completed', 'unproven']
    if (!excludeSending) txStatus.push('sending')
    const args: FindOutputsArgs = {
      partial: { userId, basketId, spendable: true, ...managedChangeOutputFields },
      txStatus,
      noScript: true
    }
    const outputIds: number[] = []
    await this.filterOutputs(args, r => {
      if (isAutoSpendableChangeOutput(r)) outputIds.push(r.outputId)
    })
    const reserved = await this.findReservedActionBatchOutputIds(outputIds)
    return outputIds.length - reserved.length
  }

  override async findTransactionStatusesByIds(
    userId: number,
    transactionIds: number[],
    trx?: TrxToken
  ): Promise<Map<number, TransactionStatus>> {
    const statuses = new Map<number, TransactionStatus>()
    if (transactionIds.length === 0) return statuses
    const dbTrx = this.toDbTrx(['transactions'], 'readonly', trx)
    const store = dbTrx.objectStore('transactions')
    for (const transactionId of new Set(transactionIds)) {
      const transaction = await store.get(transactionId)
      if (transaction?.userId === userId) statuses.set(transactionId, transaction.status)
    }
    if (trx == null) await dbTrx.done
    return statuses
  }

  private async findOutputsByOutpointsInternal(
    userId: number,
    outpoints: Array<{ txid: string; vout: number }>,
    trx?: TrxToken,
    noScript = false
  ): Promise<Record<string, TableOutput>> {
    const byOutpoint: Record<string, TableOutput> = {}
    if (outpoints.length === 0) return byOutpoint
    const dbTrx = this.toDbTrx(noScript ? ['outputs'] : ['outputs', 'proven_txs', 'proven_tx_reqs'], 'readonly', trx)
    const index = dbTrx.objectStore('outputs').index('txid_vout_userId')
    const unique = [...new Map(outpoints.map(outpoint => [`${outpoint.txid}.${outpoint.vout}`, outpoint])).values()]
    const rows = await Promise.all(
      unique.map(async outpoint => await index.get([outpoint.txid, outpoint.vout, userId]))
    )
    for (const row of rows) {
      if (row == null) continue
      if (!noScript) await this.validateOutputScript(row, dbTrx)
      byOutpoint[`${String(row.txid)}.${row.vout}`] = this.validateEntity(row)
    }
    if (trx == null) await dbTrx.done
    return byOutpoint
  }

  override async findOutputsByOutpoints(
    userId: number,
    outpoints: Array<{ txid: string; vout: number }>,
    trx?: TrxToken
  ): Promise<Record<string, TableOutput>> {
    return await this.findOutputsByOutpointsInternal(userId, outpoints, trx)
  }

  override async findOutputsByOutpointsForUpdate(
    userId: number,
    outpoints: Array<{ txid: string; vout: number }>,
    trx: TrxToken,
    noScript = false
  ): Promise<Record<string, TableOutput>> {
    return await this.findOutputsByOutpointsInternal(userId, outpoints, trx, noScript)
  }

  async findCertificatesAuth(auth: AuthId, args: FindCertificatesArgs): Promise<TableCertificateX[]> {
    if (
      auth.userId == null ||
      (args.partial.userId != null && args.partial.userId !== 0 && args.partial.userId !== auth.userId)
    )
      throw new WERR_UNAUTHORIZED()
    args.partial.userId = auth.userId
    return await this.findCertificates(args)
  }

  override async findProvenTxReqsAuth(auth: AuthId, args: FindProvenTxReqsArgs): Promise<TableProvenTxReq[]> {
    const userId = verifyId(auth.userId)
    const results: TableProvenTxReq[] = []
    await this.filterProvenTxReqs(
      args,
      row => {
        results.push(this.validateEntity(row))
      },
      userId
    )
    return await recoverInputProofs(this, userId, args, results)
  }

  async findOutputBasketsAuth(auth: AuthId, args: FindOutputBasketsArgs): Promise<TableOutputBasket[]> {
    if (
      auth.userId == null ||
      (args.partial.userId != null && args.partial.userId !== 0 && args.partial.userId !== auth.userId)
    )
      throw new WERR_UNAUTHORIZED()
    args.partial.userId = auth.userId
    return await this.findOutputBaskets(args)
  }

  async findOutputsAuth(auth: AuthId, args: FindOutputsArgs): Promise<TableOutput[]> {
    if (
      auth.userId == null ||
      (args.partial.userId != null && args.partial.userId !== 0 && args.partial.userId !== auth.userId)
    )
      throw new WERR_UNAUTHORIZED()
    args.partial.userId = auth.userId
    return await this.findOutputs(args)
  }

  async insertCertificateAuth(auth: AuthId, certificate: TableCertificateX): Promise<number> {
    if (
      auth.userId == null ||
      (certificate.userId != null && certificate.userId !== 0 && certificate.userId !== auth.userId)
    )
      throw new WERR_UNAUTHORIZED()
    certificate.userId = auth.userId
    return await this.insertCertificate(certificate)
  }

  //
  // StorageReaderWriter abstract methods
  //

  async dropAllData(): Promise<void> {
    await deleteDB(this.dbName)
  }

  /**
   * Reject undefined values in a `partial` filter argument. Matches
   * Knex behavior (which throws `Undefined binding(s) detected`) so that
   * callers can't pass an unmapped idMap lookup through as a silent
   * match-anything. Omit the key to skip filtering on it; pass null if
   * you need IS NULL semantics (only meaningful for nullable columns).
   */
  private assertNoUndefinedInPartial(partial: Record<string, unknown> | undefined): void {
    if (partial == null) return
    for (const k of Object.keys(partial)) {
      if (partial[k] === undefined) {
        throw new WERR_INVALID_PARAMETER(
          `args.partial.${k}`,
          'not undefined. Passing undefined as a filter value is not supported — omit the key to skip filtering. Matches Knex semantics.'
        )
      }
    }
  }

  async filterOutputTagMaps(
    args: FindOutputTagMapsArgs,
    filtered: (v: TableOutputTagMap) => void,
    userId?: number
  ): Promise<void> {
    this.assertNoUndefinedInPartial(args.partial)
    const dbTrx = this.toDbTrx(['output_tags_map', 'output_tags'], 'readonly', args.trx)
    const store = dbTrx.objectStore('output_tags_map')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cursor: any
    if (typeof args.partial?.outputTagId === 'number' && typeof args.partial?.outputId === 'number') {
      cursor = await store.openCursor([args.partial.outputTagId, args.partial.outputId])
    } else if (args.partial?.outputTagId !== undefined) {
      cursor = await store.index('outputTagId').openCursor(args.partial.outputTagId)
    } else if (args.partial?.outputId !== undefined) {
      cursor = await store.index('outputId').openCursor(args.partial.outputId)
    } else {
      cursor = await store.openCursor()
    }
    await scanCursor<TableOutputTagMap>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      async r => {
        if (args.tagIds != null && args.tagIds.length > 0 && !args.tagIds.includes(r.outputTagId)) return false
        if (!matchesOutputTagMapPartial(r, args.partial)) return false
        if (userId !== undefined) {
          const tagsForUser = await this.countOutputTags({
            partial: { userId, outputTagId: r.outputTagId },
            trx: dbTrx
          })
          if (tagsForUser === 0) return false
        }
        return true
      },
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findOutputTagMaps(args: FindOutputTagMapsArgs): Promise<TableOutputTagMap[]> {
    const results: TableOutputTagMap[] = []
    await this.filterOutputTagMaps(args, r => {
      results.push(this.validateEntity(r))
    })
    return results
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async openProvenTxReqsCursor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    store: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    partial: Partial<any>,
    direction: IDBCursorDirection
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<any> {
    if (partial?.provenTxReqId != null && partial.provenTxReqId !== 0)
      return store.openCursor(partial.provenTxReqId, direction)
    if (partial?.provenTxId !== undefined) return store.index('provenTxId').openCursor(partial.provenTxId, direction)
    if (partial?.txid !== undefined) return store.index('txid').openCursor(partial.txid, direction)
    if (partial?.status !== undefined) return store.index('status').openCursor(partial.status, direction)
    if (partial?.batch !== undefined) return store.index('batch').openCursor(partial.batch, direction)
    return store.openCursor(null, direction)
  }

  async filterProvenTxReqs(
    args: FindProvenTxReqsArgs,
    filtered: (v: TableProvenTxReq) => void,
    userId?: number
  ): Promise<void> {
    this.assertNoUndefinedInPartial(args.partial)
    if (args.partial.rawTx != null) {
      throw new WERR_INVALID_PARAMETER('args.partial.rawTx', 'undefined. ProvenTxReqs may not be found by rawTx value.')
    }
    if (args.partial.inputBEEF != null) {
      throw new WERR_INVALID_PARAMETER(
        'args.partial.inputBEEF',
        'undefined. ProvenTxReqs may not be found by inputBEEF value.'
      )
    }
    const dbTrx = this.toDbTrx(['proven_tx_reqs', 'transactions'], 'readonly', args.trx)
    const direction: IDBCursorDirection = args.orderDescending === true ? 'prev' : 'next'
    const store = dbTrx.objectStore('proven_tx_reqs')
    const cursor = await this.openProvenTxReqsCursor(store, args.partial, direction)
    await scanCursor<TableProvenTxReq>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      async r => {
        if (!matchesProvenTxReqPartial(r, args.partial)) return false
        if (args.status != null && args.status.length > 0 && !args.status.includes(r.status)) return false
        if (args.txids != null && args.txids.length > 0 && !args.txids.includes(r.txid)) return false
        if (userId !== undefined) {
          const txsForUser = await this.countTransactions({ partial: { userId, txid: r.txid }, trx: dbTrx })
          if (txsForUser === 0) return false
        }
        return true
      },
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findProvenTxReqs(args: FindProvenTxReqsArgs): Promise<TableProvenTxReq[]> {
    const results: TableProvenTxReq[] = []
    await this.filterProvenTxReqs(args, r => {
      results.push(this.validateEntity(r))
    })
    return results
  }

  private async openProvenTxsCursor(
    store: IDBPObjectStore<StorageIdbSchema, string[], 'proven_txs', 'readonly' | 'readwrite'>,
    args: FindProvenTxsArgs,
    direction: IDBCursorDirection
  ): Promise<{ cursor: unknown; next?: () => Promise<unknown> }> {
    if (args.partial?.provenTxId != null && args.partial.provenTxId > 0) {
      return { cursor: await store.openCursor(args.partial.provenTxId, direction) }
    }
    if (args.partial?.txid !== undefined) {
      return { cursor: await store.index('txid').openCursor(args.partial.txid, direction) }
    }
    if (args.txids != null && args.txids.length > 0) {
      // Resolve only requested identities, then retain the primary-key ordering
      // used by an unindexed scan. Duplicate or missing txids add no rows.
      const index = store.index('txid')
      const keys = await Promise.all([...new Set(args.txids)].map(async txid => await index.getKey(txid)))
      const ordered = keys.filter((key): key is number => key !== undefined).sort((a, b) => a - b)
      if (direction === 'prev') ordered.reverse()
      const iterator = ordered.values()
      const next = async (): Promise<unknown> => {
        const key = iterator.next()
        return key.done === true ? null : await store.openCursor(key.value, direction)
      }
      return { cursor: await next(), next }
    }
    return { cursor: await store.openCursor(null, direction) }
  }

  async filterProvenTxs(args: FindProvenTxsArgs, filtered: (v: TableProvenTx) => void, userId?: number): Promise<void> {
    this.assertNoUndefinedInPartial(args.partial)
    if (args.partial.rawTx != null) {
      throw new WERR_INVALID_PARAMETER('args.partial.rawTx', 'undefined. ProvenTxs may not be found by rawTx value.')
    }
    if (args.partial.merklePath != null) {
      throw new WERR_INVALID_PARAMETER(
        'args.partial.merklePath',
        'undefined. ProvenTxs may not be found by merklePath value.'
      )
    }
    const dbTrx = this.toDbTrx(['proven_txs', 'transactions'], 'readonly', args.trx)
    const direction: IDBCursorDirection = args.orderDescending === true ? 'prev' : 'next'
    const store = dbTrx.objectStore('proven_txs')
    const { cursor, next } = await this.openProvenTxsCursor(store, args, direction)
    await scanCursor<TableProvenTx>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      async r => {
        if (!matchesProvenTxPartial(r, args.partial)) return false
        if (args.txids != null && args.txids.length > 0 && !args.txids.includes(r.txid)) return false
        if (userId !== undefined) {
          const txCount = await this.countTransactions({ partial: { userId, provenTxId: r.provenTxId }, trx: dbTrx })
          if (txCount === 0) return false
        }
        return true
      },
      filtered,
      next
    )
    if (args.trx == null) await dbTrx.done
  }

  override async getProvenTxsReviewStartHeight(): Promise<number | undefined> {
    const dbTrx = this.toDbTrx(['proven_txs'], 'readonly')
    const cursor = await dbTrx.objectStore('proven_txs').index('height').openKeyCursor()
    const height = cursor === null ? undefined : Number(cursor.key)
    await dbTrx.done
    return height
  }

  async findProvenTxs(args: FindProvenTxsArgs): Promise<TableProvenTx[]> {
    const results: TableProvenTx[] = []
    await this.filterProvenTxs(args, r => {
      results.push(this.validateEntity(r))
    })
    return results
  }

  async filterTxLabelMaps(
    args: FindTxLabelMapsArgs,
    filtered: (v: TableTxLabelMap) => void,
    userId?: number
  ): Promise<void> {
    this.assertNoUndefinedInPartial(args.partial)
    const dbTrx = this.toDbTrx(['tx_labels_map', 'tx_labels'], 'readonly', args.trx)
    const store = dbTrx.objectStore('tx_labels_map')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cursor: any
    if (typeof args.partial?.txLabelId === 'number' && typeof args.partial?.transactionId === 'number') {
      cursor = await store.openCursor([args.partial.txLabelId, args.partial.transactionId])
    } else if (args.partial?.transactionId !== undefined) {
      cursor = await store.index('transactionId').openCursor(args.partial.transactionId)
    } else if (args.partial?.txLabelId !== undefined) {
      cursor = await store.index('txLabelId').openCursor(args.partial.txLabelId)
    } else {
      cursor = await store.openCursor()
    }
    await scanCursor<TableTxLabelMap>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      async r => {
        if (!matchesTxLabelMapPartial(r, args.partial)) return false
        if (userId !== undefined) {
          const labelCount = await this.countTxLabels({ partial: { userId, txLabelId: r.txLabelId }, trx: dbTrx })
          if (labelCount === 0) return false
        }
        return true
      },
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findTxLabelMaps(args: FindTxLabelMapsArgs): Promise<TableTxLabelMap[]> {
    const results: TableTxLabelMap[] = []
    await this.filterTxLabelMaps(args, r => {
      results.push(this.validateEntity(r))
    })
    return results
  }

  async countOutputTagMaps(args: FindOutputTagMapsArgs): Promise<number> {
    let count = 0
    await this.filterOutputTagMaps(args, () => {
      count++
    })
    return count
  }

  async countProvenTxReqs(args: FindProvenTxReqsArgs): Promise<number> {
    let count = 0
    await this.filterProvenTxReqs(args, () => {
      count++
    })
    return count
  }

  async countProvenTxs(args: FindProvenTxsArgs): Promise<number> {
    let count = 0
    await this.filterProvenTxs(args, () => {
      count++
    })
    return count
  }

  async countTxLabelMaps(args: FindTxLabelMapsArgs): Promise<number> {
    let count = 0
    await this.filterTxLabelMaps(args, () => {
      count++
    })
    return count
  }

  async insertCertificate(certificate: TableCertificateX, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(certificate, trx, undefined, ['isDeleted'])
    // Strip non-schema runtime fields before insert. Matches Knex canon.
    if (e.logger != null) delete e.logger
    const fields = e.fields
    if (e.fields != null) delete e.fields
    if (e.certificateId === 0) delete e.certificateId

    const dbTrx = this.toDbTrx(['certificates', 'certificate_fields'], 'readwrite', trx)
    const store = dbTrx.objectStore('certificates')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      certificate.certificateId = id

      if (fields != null) {
        for (const field of fields) {
          field.certificateId = certificate.certificateId
          field.userId = certificate.userId
          await this.insertCertificateField(field, dbTrx)
        }
      }
    } finally {
      if (trx == null) await dbTrx.done
    }
    return certificate.certificateId
  }

  async insertCertificateField(certificateField: TableCertificateField, trx?: TrxToken): Promise<void> {
    const e = await this.validateEntityForInsert(certificateField, trx)
    const dbTrx = this.toDbTrx(['certificate_fields'], 'readwrite', trx)
    const store = dbTrx.objectStore('certificate_fields')
    try {
      await (store.add as (v: unknown) => Promise<IDBValidKey>)(e)
    } finally {
      if (trx == null) await dbTrx.done
    }
  }

  async insertCommission(commission: TableCommission, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(commission, trx)
    if (e.commissionId === 0) delete e.commissionId
    const dbTrx = this.toDbTrx(['commissions'], 'readwrite', trx)
    const store = dbTrx.objectStore('commissions')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      commission.commissionId = id
    } finally {
      if (trx == null) await dbTrx.done
    }
    return commission.commissionId
  }

  async insertMonitorEvent(event: TableMonitorEvent, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(event, trx)
    if (e.id === 0) delete e.id
    const dbTrx = this.toDbTrx(['monitor_events'], 'readwrite', trx)
    const store = dbTrx.objectStore('monitor_events')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      event.id = id
    } finally {
      if (trx == null) await dbTrx.done
    }
    return event.id
  }

  async insertOutput(output: TableOutput, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(output, trx)
    if (e.outputId === 0) delete e.outputId
    const dbTrx = this.toDbTrx(['outputs'], 'readwrite', trx)
    const store = dbTrx.objectStore('outputs')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      output.outputId = id
    } finally {
      if (trx == null) await dbTrx.done
    }
    return output.outputId
  }

  async insertOutputBasket(basket: TableOutputBasket, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(basket, trx, undefined, ['isDeleted'])
    if (e.basketId === 0) delete e.basketId
    const dbTrx = this.toDbTrx(['output_baskets'], 'readwrite', trx)
    const store = dbTrx.objectStore('output_baskets')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      basket.basketId = id
    } finally {
      if (trx == null) await dbTrx.done
    }
    return basket.basketId
  }

  async insertOutputTag(tag: TableOutputTag, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(tag, trx, undefined, ['isDeleted'])
    if (e.outputTagId === 0) delete e.outputTagId
    const dbTrx = this.toDbTrx(['output_tags'], 'readwrite', trx)
    const store = dbTrx.objectStore('output_tags')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      tag.outputTagId = id
    } finally {
      if (trx == null) await dbTrx.done
    }
    return tag.outputTagId
  }

  async insertOutputTagMap(tagMap: TableOutputTagMap, trx?: TrxToken): Promise<void> {
    const e = await this.validateEntityForInsert(tagMap, trx, undefined, ['isDeleted'])
    const dbTrx = this.toDbTrx(['output_tags_map'], 'readwrite', trx)
    const store = dbTrx.objectStore('output_tags_map')
    try {
      await (store.add as (v: unknown) => Promise<IDBValidKey>)(e)
    } finally {
      if (trx == null) await dbTrx.done
    }
  }

  async insertProvenTx(tx: TableProvenTx, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(tx, trx)
    if (e.provenTxId === 0) delete e.provenTxId
    const dbTrx = this.toDbTrx(['proven_txs'], 'readwrite', trx)
    const store = dbTrx.objectStore('proven_txs')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      tx.provenTxId = id
    } finally {
      if (trx == null) await dbTrx.done
    }
    return tx.provenTxId
  }

  async insertProvenTxReq(tx: TableProvenTxReq, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(tx, trx)
    if (e.provenTxReqId === 0) delete e.provenTxReqId
    const dbTrx = this.toDbTrx(['proven_tx_reqs'], 'readwrite', trx)
    const store = dbTrx.objectStore('proven_tx_reqs')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      tx.provenTxReqId = id
    } finally {
      if (trx == null) await dbTrx.done
    }
    return tx.provenTxReqId
  }

  async insertSyncState(syncState: TableSyncState, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(syncState, trx, ['when'], ['init'])
    if (e.syncStateId === 0) delete e.syncStateId
    const dbTrx = this.toDbTrx(['sync_states'], 'readwrite', trx)
    const store = dbTrx.objectStore('sync_states')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      syncState.syncStateId = id
    } finally {
      if (trx == null) await dbTrx.done
    }
    return syncState.syncStateId
  }

  async insertTransaction(tx: TableTransaction, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(tx, trx)
    if (e.transactionId === 0) delete e.transactionId
    const dbTrx = this.toDbTrx(['transactions'], 'readwrite', trx)
    const store = dbTrx.objectStore('transactions')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      tx.transactionId = id
    } finally {
      if (trx == null) await dbTrx.done
    }
    return tx.transactionId
  }

  async insertTxLabel(label: TableTxLabel, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(label, trx, undefined, ['isDeleted'])
    if (e.txLabelId === 0) delete e.txLabelId
    const dbTrx = this.toDbTrx(['tx_labels'], 'readwrite', trx)
    const store = dbTrx.objectStore('tx_labels')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      label.txLabelId = id
    } finally {
      if (trx == null) await dbTrx.done
    }
    return label.txLabelId
  }

  async insertTxLabelMap(labelMap: TableTxLabelMap, trx?: TrxToken): Promise<void> {
    const e = await this.validateEntityForInsert(labelMap, trx, undefined, ['isDeleted'])
    const dbTrx = this.toDbTrx(['tx_labels_map'], 'readwrite', trx)
    const store = dbTrx.objectStore('tx_labels_map')
    try {
      await (store.add as (v: unknown) => Promise<IDBValidKey>)(e)
    } finally {
      if (trx == null) await dbTrx.done
    }
  }

  async insertUser(user: TableUser, trx?: TrxToken): Promise<number> {
    const e = await this.validateEntityForInsert(user, trx)
    if (e.userId === 0) delete e.userId
    const dbTrx = this.toDbTrx(['users'], 'readwrite', trx)
    const store = dbTrx.objectStore('users')
    try {
      const id = Number(await (store.add as (v: unknown) => Promise<IDBValidKey>)(e))
      user.userId = id
    } finally {
      if (trx == null) await dbTrx.done
    }
    return user.userId
  }

  async updateIdb<T>(
    id: number | number[],
    update: Partial<T>,
    keyProp: string,
    storeName: string,
    trx?: TrxToken
  ): Promise<number> {
    const indexedUpdate = update as Partial<T> & Record<string, unknown>
    if (indexedUpdate[keyProp] !== undefined && (Array.isArray(id) || indexedUpdate[keyProp] !== id)) {
      throw new WERR_INVALID_PARAMETER(`update.${keyProp}`, 'undefined')
    }
    const u = this.validatePartialForUpdate(update)
    const dbTrx = this.toDbTrx([storeName], 'readwrite', trx)
    const store = dbTrx.objectStore(storeName)
    const ids = Array.isArray(id) ? id : [id]
    let updated = 0
    try {
      for (const i of ids) {
        const e = await store.get(i)
        // Match Knex/Bun semantics: missing rows produce a 0-row result, not an error.
        // Caller receives the true updated count and can decide how to react.
        if (e == null) continue
        const v: T = {
          ...e,
          ...u
        }
        const uid = await (store.put as (v: unknown) => Promise<IDBValidKey>)(v)
        if (uid !== i) {
          const uidText = typeof uid === 'object' ? JSON.stringify(uid) : String(uid)
          throw new WERR_INTERNAL(`updated id ${uidText} does not match original ${String(id)}`)
        }
        updated++
      }
    } finally {
      if (trx == null) await dbTrx.done
    }
    return updated
  }

  async updateIdbKey<T>(
    key: Array<number | string>,
    update: Partial<T>,
    keyProps: string[],
    storeName: string,
    trx?: TrxToken
  ): Promise<number> {
    const indexedUpdate = update as Partial<T> & Record<string, unknown>
    if (key.length !== keyProps.length) {
      throw new WERR_INTERNAL(`key.length ${key.length} !== keyProps.length ${keyProps.length}`)
    }
    for (let i = 0; i < key.length; i++) {
      if (indexedUpdate[keyProps[i]] !== undefined && indexedUpdate[keyProps[i]] !== key[i]) {
        throw new WERR_INVALID_PARAMETER(`update.${keyProps[i]}`, 'undefined')
      }
    }
    const u = this.validatePartialForUpdate(update)
    const dbTrx = this.toDbTrx([storeName], 'readwrite', trx)
    const store = dbTrx.objectStore(storeName)
    try {
      const e = await store.get(key)
      if (e == null) {
        throw new WERR_INVALID_PARAMETER(
          'key',
          `an existing record to update ${keyProps.join(',')} ${key.join(',')} not found`
        )
      }
      const v: T = {
        ...e,
        ...u
      }
      const uid = await (store.put as (v: unknown) => Promise<IDBValidKey>)(v)
      for (let i = 0; i < key.length; i++) {
        if ((uid as Array<number | string>)[i] !== key[i])
          throw new WERR_INTERNAL(
            `updated key ${String((uid as Array<number | string>)[i])} does not match original ${String(key[i])}`
          )
      }
    } finally {
      if (trx == null) await dbTrx.done
    }

    return 1
  }

  async updateCertificate(id: number, update: Partial<TableCertificate>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'certificateId', 'certificates', trx)
  }

  async updateCertificateField(
    certificateId: number,
    fieldName: string,
    update: Partial<TableCertificateField>,
    trx?: TrxToken
  ): Promise<number> {
    return await this.updateIdbKey(
      [certificateId, fieldName],
      update,
      ['certificateId', 'fieldName'],
      'certificate_fields',
      trx
    )
  }

  async updateCommission(id: number, update: Partial<TableCommission>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'commissionId', 'commissions', trx)
  }

  async updateMonitorEvent(id: number, update: Partial<TableMonitorEvent>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'id', 'monitor_events', trx)
  }

  async updateOutput(id: number, update: Partial<TableOutput>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'outputId', 'outputs', trx)
  }

  async updateOutputBasket(id: number, update: Partial<TableOutputBasket>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'basketId', 'output_baskets', trx)
  }

  async updateOutputTag(id: number, update: Partial<TableOutputTag>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'outputTagId', 'output_tags', trx)
  }

  async updateProvenTx(id: number, update: Partial<TableProvenTx>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'provenTxId', 'proven_txs', trx)
  }

  override async compareAndSetProvenTxProof(
    expected: TableProvenTx,
    replacement: TableProvenTx,
    trx?: TrxToken
  ): Promise<boolean> {
    const update = recoveredProofUpdate(expected, replacement)
    const dbTrx = this.toDbTrx(['proven_txs'], 'readwrite', trx)
    const store = dbTrx.objectStore('proven_txs')
    try {
      const current = await store.get(expected.provenTxId)
      if (current == null || !sameSyncProof(current, expected)) return false
      await (store.put as (value: TableProvenTx) => Promise<IDBValidKey>)({ ...current, ...update })
      this.isDirty = true
      return true
    } finally {
      if (trx == null) await dbTrx.done
    }
  }

  async updateProvenTxReq(id: number | number[], update: Partial<TableProvenTxReq>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'provenTxReqId', 'proven_tx_reqs', trx)
  }

  async updateSyncState(id: number, update: Partial<TableSyncState>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'syncStateId', 'sync_states', trx)
  }

  async updateTransaction(id: number | number[], update: Partial<TableTransaction>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'transactionId', 'transactions', trx)
  }

  override async compareAndSetNoSendExpiryState(
    transactionId: number,
    expected: Brc177NoSendExpiryState,
    next: Brc177NoSendExpiryState,
    trx?: TrxToken
  ): Promise<boolean> {
    const dbTrx = this.toDbTrx(['transactions'], 'readwrite', trx)
    const store = dbTrx.objectStore('transactions')
    try {
      const transaction = await store.get(transactionId)
      if (transaction?.noSendExpiryState !== expected) return false
      await (store.put as (value: TableTransaction) => Promise<IDBValidKey>)({
        ...transaction,
        noSendExpiryState: next,
        updated_at: new Date()
      })
      return true
    } finally {
      if (trx == null) await dbTrx.done
    }
  }

  async updateTxLabel(id: number, update: Partial<TableTxLabel>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'txLabelId', 'tx_labels', trx)
  }

  async compareAndSetActive(auth: AuthId, expected: string, target: string): Promise<boolean> {
    const userId = verifyId(auth.userId)
    const transaction = this.toDbTrx(['users'], 'readwrite')
    const users = transaction.objectStore('users')
    try {
      const user = await users.get(userId)
      if (user?.identityKey !== auth.identityKey || user.activeStorage !== expected) return false
      const update = this.validatePartialForUpdate<TableUser>({ activeStorage: target })
      await (users.put as (value: TableUser) => Promise<IDBValidKey>)({ ...user, ...update })
      return true
    } finally {
      await transaction.done
    }
  }

  async updateUser(id: number, update: Partial<TableUser>, trx?: TrxToken): Promise<number> {
    return await this.updateIdb(id, update, 'userId', 'users', trx)
  }

  async updateOutputTagMap(
    outputId: number,
    tagId: number,
    update: Partial<TableOutputTagMap>,
    trx?: TrxToken
  ): Promise<number> {
    return await this.updateIdbKey([tagId, outputId], update, ['outputTagId', 'outputId'], 'output_tags_map', trx)
  }

  async updateTxLabelMap(
    transactionId: number,
    txLabelId: number,
    update: Partial<TableTxLabelMap>,
    trx?: TrxToken
  ): Promise<number> {
    return await this.updateIdbKey(
      [txLabelId, transactionId],
      update,
      ['txLabelId', 'transactionId'],
      'tx_labels_map',
      trx
    )
  }

  //
  // StorageReader abstract methods
  //

  async destroy(): Promise<void> {
    if (this.db != null) {
      const packed = getPackedIdbConnection(this.db)
      if (packed === undefined) this.db.close()
      else await packed.close()
    }
    this.db = undefined
    this._settings = undefined
    this.managedChangeDefaultsMigrated = false
  }

  allStores: string[] = Object.keys(walletLayout).filter(name => name !== 'settings')

  override async insertActionBatch(batch: TableActionBatch, trx?: TrxToken): Promise<number> {
    const tx = this.toDbTrx(['action_batches'], 'readwrite', trx)
    const { actionBatchId: _actionBatchId, ...withoutId } = batch
    const entity = batch.actionBatchId === 0 ? (withoutId as TableActionBatch) : batch
    const store = tx.objectStore('action_batches')
    if (store.add == null) throw new WERR_INTERNAL('IndexedDB action_batches store does not support add')
    const id = await store.add(entity)
    batch.actionBatchId = Number(id)
    if (trx == null) await tx.done
    return Number(id)
  }

  override async findActionBatch(
    userId: number,
    batchId: string,
    trx?: TrxToken
  ): Promise<TableActionBatch | undefined> {
    const tx = this.toDbTrx(['action_batches'], 'readonly', trx)
    const index = tx.objectStore('action_batches').index('userId_batchId')
    if (index.get == null) throw new WERR_INTERNAL('IndexedDB action_batches userId_batchId index does not support get')
    const batch = await index.get([userId, batchId])
    if (trx == null) await tx.done
    return batch
  }

  override async findExpiredActionBatches(now: Date, trx?: TrxToken): Promise<TableActionBatch[]> {
    const tx = this.toDbTrx(['action_batches'], 'readonly', trx)
    const store = tx.objectStore('action_batches')
    if (store.getAll == null) throw new WERR_INTERNAL('IndexedDB action_batches store does not support getAll')
    const rows = await store.getAll()
    if (trx == null) await tx.done
    return rows.filter(
      r =>
        (r.status === 'active' || r.status === 'prepared') &&
        (r.expiresAt.getTime() <= now.getTime() || r.hardExpiresAt.getTime() <= now.getTime())
    )
  }

  override async updateActionBatch(
    actionBatchId: number,
    update: Partial<TableActionBatch>,
    trx?: TrxToken
  ): Promise<number> {
    const tx = this.toDbTrx(['action_batches'], 'readwrite', trx)
    const store = tx.objectStore('action_batches')
    if (store.get == null || store.put == null) {
      throw new WERR_INTERNAL('IndexedDB action_batches store does not support get and put')
    }
    const batch = await store.get(actionBatchId)
    if (batch == null) {
      if (trx == null) await tx.done
      return 0
    }
    await store.put({ ...batch, ...update, updated_at: new Date() })
    if (trx == null) await tx.done
    return 1
  }

  override async deleteActionBatch(actionBatchId: number, trx?: TrxToken): Promise<void> {
    const tx = this.toDbTrx(['action_batches'], 'readwrite', trx)
    const store = tx.objectStore('action_batches')
    if (store.delete == null) throw new WERR_INTERNAL('IndexedDB action_batches store does not support delete')
    await store.delete(actionBatchId)
    if (trx == null) await tx.done
  }

  override async reserveActionBatchOutputs(reservations: TableActionBatchOutput[], trx?: TrxToken): Promise<void> {
    if (reservations.length === 0) return
    const tx = this.toDbTrx(['action_batch_outputs'], 'readwrite', trx)
    const store = tx.objectStore('action_batch_outputs')
    if (store.add == null) throw new WERR_INTERNAL('IndexedDB action_batch_outputs store does not support add')
    for (const reservation of reservations) await store.add(reservation)
    if (trx == null) await tx.done
  }

  override async findActionBatchOutputIds(actionBatchId: number, trx?: TrxToken): Promise<number[]> {
    const tx = this.toDbTrx(['action_batch_outputs'], 'readonly', trx)
    const index = tx.objectStore('action_batch_outputs').index('actionBatchId')
    if (index.getAll == null) throw new WERR_INTERNAL('IndexedDB action_batch_outputs index does not support getAll')
    const rows = await index.getAll(actionBatchId)
    if (trx == null) await tx.done
    return rows.map(r => r.outputId)
  }

  override async findReservedActionBatchOutputIds(outputIds: number[], trx?: TrxToken): Promise<number[]> {
    const tx = this.toDbTrx(['action_batch_outputs', 'action_batches'], 'readonly', trx)
    const store = tx.objectStore('action_batch_outputs')
    const batchStore = tx.objectStore('action_batches')
    if (store.get == null) throw new WERR_INTERNAL('IndexedDB action_batch_outputs store does not support get')
    const reserved: number[] = []
    const now = Date.now()
    for (const outputId of outputIds) {
      const reservation = await store.get(outputId)
      if (reservation == null) continue
      const batch = await batchStore.get(reservation.actionBatchId)
      if (
        batch != null &&
        (batch.status === 'active' || batch.status === 'prepared') &&
        batch.expiresAt.getTime() > now &&
        batch.hardExpiresAt.getTime() > now
      )
        reserved.push(outputId)
    }
    if (trx == null) await tx.done
    return reserved
  }

  override async deleteActionBatchOutputReservations(actionBatchId: number, trx?: TrxToken): Promise<void> {
    const tx = this.toDbTrx(['action_batch_outputs'], 'readwrite', trx)
    const store = tx.objectStore('action_batch_outputs')
    const index = store.index('actionBatchId')
    if (index.getAllKeys == null || store.delete == null) {
      throw new WERR_INTERNAL('IndexedDB action_batch_outputs store does not support indexed deletion')
    }
    const keys = await index.getAllKeys(actionBatchId)
    for (const key of keys) await store.delete(key)
    if (trx == null) await tx.done
  }

  override async putActionBatchBlobRecord(blob: TableActionBatchBlob, trx?: TrxToken): Promise<void> {
    const tx = this.toDbTrx(['action_batch_blobs'], 'readwrite', trx)
    const store = tx.objectStore('action_batch_blobs')
    if (store.put == null) throw new WERR_INTERNAL('IndexedDB action_batch_blobs store does not support put')
    await store.put({
      ...blob,
      bytes: blob.bytes instanceof Uint8Array ? blob.bytes : Uint8Array.from(blob.bytes)
    })
    if (trx == null) await tx.done
  }

  override async findActionBatchBlobRecord(
    actionBatchId: number,
    digest: string,
    trx?: TrxToken
  ): Promise<TableActionBatchBlob | undefined> {
    const tx = this.toDbTrx(['action_batch_blobs'], 'readonly', trx)
    const store = tx.objectStore('action_batch_blobs')
    if (store.get == null) throw new WERR_INTERNAL('IndexedDB action_batch_blobs store does not support get')
    const blob = await store.get([actionBatchId, digest])
    if (trx == null) await tx.done
    return blob
  }

  override async findActionBatchBlobRecords(
    actionBatchId: number,
    digests: string[],
    trx?: TrxToken
  ): Promise<TableActionBatchBlob[]> {
    const tx = this.toDbTrx(['action_batch_blobs'], 'readonly', trx)
    const store = tx.objectStore('action_batch_blobs')
    if (store.get == null) throw new WERR_INTERNAL('IndexedDB action_batch_blobs store does not support get')
    const blobs: TableActionBatchBlob[] = []
    for (const digest of new Set(digests)) {
      const blob = await store.get([actionBatchId, digest])
      if (blob != null) blobs.push(blob)
    }
    if (trx == null) await tx.done
    return blobs
  }

  override async putActionBatchBlobRecords(blobs: TableActionBatchBlob[], trx?: TrxToken): Promise<void> {
    if (blobs.length === 0) return
    const tx = this.toDbTrx(['action_batch_blobs'], 'readwrite', trx)
    const store = tx.objectStore('action_batch_blobs')
    if (store.put == null) throw new WERR_INTERNAL('IndexedDB action_batch_blobs store does not support put')
    for (const blob of blobs) {
      await store.put({
        ...blob,
        bytes: blob.bytes instanceof Uint8Array ? blob.bytes : Uint8Array.from(blob.bytes)
      })
    }
    if (trx == null) await tx.done
  }

  override async deleteActionBatchBlobRecords(actionBatchId: number, trx?: TrxToken): Promise<void> {
    const tx = this.toDbTrx(['action_batch_blobs'], 'readwrite', trx)
    const store = tx.objectStore('action_batch_blobs')
    const index = store.index('actionBatchId')
    if (index.getAllKeys == null || store.delete == null) {
      throw new WERR_INTERNAL('IndexedDB action_batch_blobs store does not support indexed deletion')
    }
    const keys = await index.getAllKeys(actionBatchId)
    for (const key of keys) await store.delete(key)
    if (trx == null) await tx.done
  }

  override supportsReadSnapshot(): boolean {
    return true
  }

  /** Capture settings and wallet tables in one local readonly view. */
  override async readSnapshot<T>(read: (trx: TrxToken) => Promise<T>): Promise<T> {
    const db = await this.verifyDB()
    // One readonly transaction gives all wallet tables the same view. This
    // permits other reads; IndexedDB serializes overlapping writers until
    // capture ends. No peer I/O or consumer callback belongs in this scope.
    const tx = db.transaction(['settings', ...this.allStores], 'readonly')
    try {
      const result = await read(tx as TrxToken)
      await tx.done
      return result
    } catch (error) {
      try {
        tx.abort()
        await tx.done
      } catch {
        // An already-aborted/finished transaction needs no further cleanup;
        // preserve the original capture error rather than its abort result.
      }
      throw error
    }
  }

  async transaction<T>(scope: (trx: TrxToken) => Promise<T>, trx?: TrxToken): Promise<T> {
    if (trx != null) return await scope(trx)

    const stores = this.allStores

    const db = await this.verifyDB()
    const tx = db.transaction(stores, 'readwrite')

    try {
      const r = await scope(tx as TrxToken)
      await tx.done
      return r
    } catch (err) {
      try {
        tx.abort()
        await tx.done
      } catch {}
      throw err
    }
  }

  async filterCertificateFields(
    args: FindCertificateFieldsArgs,
    filtered: (v: TableCertificateField) => void
  ): Promise<void> {
    this.assertNoUndefinedInPartial(args.partial)
    const dbTrx = this.toDbTrx(['certificate_fields'], 'readonly', args.trx)
    const store = dbTrx.objectStore('certificate_fields')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cursor: any
    if (args.partial?.certificateId !== undefined) {
      cursor = await store.index('certificateId').openCursor(args.partial.certificateId)
    } else if (args.partial?.userId !== undefined) {
      cursor = await store.index('userId').openCursor(args.partial.userId)
    } else {
      cursor = await store.openCursor()
    }
    await scanCursor<TableCertificateField>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      r => matchesCertificateFieldPartial(r, args.partial),
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findCertificateFields(args: FindCertificateFieldsArgs): Promise<TableCertificateField[]> {
    const result: TableCertificateField[] = []
    await this.filterCertificateFields(args, r => {
      result.push(this.validateEntity(r))
    })
    return result
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async openCertificatesCursor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    store: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    partial: Partial<any>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<any> {
    if (partial?.certificateId != null && partial.certificateId !== 0) return store.openCursor(partial.certificateId)
    if (partial?.userId !== undefined) {
      if (partial?.type != null && partial?.certifier != null && partial?.serialNumber != null) {
        return store
          .index('userId_type_certifier_serialNumber')
          .openCursor([partial.userId, partial.type, partial.certifier, partial.serialNumber])
      }
      return store.index('userId').openCursor(partial.userId)
    }
    return store.openCursor()
  }

  async filterCertificates(args: FindCertificatesArgs, filtered: (v: TableCertificateX) => void): Promise<void> {
    this.assertNoUndefinedInPartial(args.partial)
    const dbTrx = this.toDbTrx(['certificates'], 'readonly', args.trx)
    const store = dbTrx.objectStore('certificates')
    const cursor = await this.openCertificatesCursor(store, args.partial)
    await scanCursor<TableCertificateX>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      r => {
        if (args.certifiers != null && args.certifiers.length > 0 && !args.certifiers.includes(r.certifier))
          return false
        if (args.types != null && args.types.length > 0 && !args.types.includes(r.type)) return false
        return matchesCertificatePartial(r, args.partial)
      },
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findCertificates(args: FindCertificatesArgs): Promise<TableCertificateX[]> {
    const result: TableCertificateX[] = []
    await this.filterCertificates(args, r => {
      result.push(this.validateEntity(r))
    })
    if (args.includeFields === true) {
      for (const c of result) {
        const fields = await this.findCertificateFields({
          partial: { certificateId: c.certificateId, userId: c.userId },
          trx: args.trx
        })
        c.fields = fields
      }
    }
    return result
  }

  async filterCommissions(args: FindCommissionsArgs, filtered: (v: TableCommission) => void): Promise<void> {
    this.assertNoUndefinedInPartial(args.partial)
    if (args.partial.lockingScript != null) {
      throw new WERR_INVALID_PARAMETER(
        'partial.lockingScript',
        'undefined. Commissions may not be found by lockingScript value.'
      )
    }
    const dbTrx = this.toDbTrx(['commissions'], 'readonly', args.trx)
    const store = dbTrx.objectStore('commissions')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cursor: any
    if (args.partial?.commissionId != null && args.partial.commissionId !== 0) {
      cursor = await store.openCursor(args.partial.commissionId)
    } else if (args.partial?.transactionId !== undefined) {
      cursor = await store.index('transactionId').openCursor(args.partial.transactionId)
    } else if (args.partial?.userId !== undefined) {
      cursor = await store.index('userId').openCursor(args.partial.userId)
    } else {
      cursor = await store.openCursor()
    }
    await scanCursor<TableCommission>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      r => matchesCommissionPartial(r, args.partial),
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findCommissions(args: FindCommissionsArgs): Promise<TableCommission[]> {
    const result: TableCommission[] = []
    await this.filterCommissions(args, r => {
      result.push(this.validateEntity(r))
    })
    return result
  }

  async filterMonitorEvents(args: FindMonitorEventsArgs, filtered: (v: TableMonitorEvent) => void): Promise<void> {
    this.assertNoUndefinedInPartial(args.partial)
    const dbTrx = this.toDbTrx(['monitor_events'], 'readonly', args.trx)
    const store = dbTrx.objectStore('monitor_events')
    const direction = args.orderDescending ? 'prev' : 'next'
    const query = args.partial?.id != null && args.partial.id !== 0 ? args.partial.id : null
    const cursor = await store.openCursor(query, direction)
    await scanCursor<TableMonitorEvent>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      r => matchesMonitorEventPartial(r, args.partial),
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findMonitorEvents(args: FindMonitorEventsArgs): Promise<TableMonitorEvent[]> {
    const result: TableMonitorEvent[] = []
    await this.filterMonitorEvents(args, r => {
      result.push(this.validateEntity(r))
    })
    return result
  }

  async filterOutputBaskets(args: FindOutputBasketsArgs, filtered: (v: TableOutputBasket) => void): Promise<void> {
    this.assertNoUndefinedInPartial(args.partial)
    const dbTrx = this.toDbTrx(['output_baskets'], 'readonly', args.trx)
    const store = dbTrx.objectStore('output_baskets')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cursor: any
    if (args.partial?.basketId != null && args.partial.basketId !== 0) {
      cursor = await store.openCursor(args.partial.basketId)
    } else if (args.partial?.userId !== undefined && args.partial?.name !== undefined) {
      cursor = await store.index('name_userId').openCursor([args.partial.name, args.partial.userId])
    } else if (args.partial?.userId !== undefined) {
      cursor = await store.index('userId').openCursor(args.partial.userId)
    } else {
      cursor = await store.openCursor()
    }
    await scanCursor<TableOutputBasket>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      r => matchesOutputBasketPartial(r, args.partial),
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findOutputBaskets(args: FindOutputBasketsArgs): Promise<TableOutputBasket[]> {
    const result: TableOutputBasket[] = []
    await this.filterOutputBaskets(args, r => {
      result.push(this.validateEntity(r))
    })
    return result
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async openOutputsCursor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    store: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    partial: Partial<any>,
    direction: IDBCursorDirection
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<any> {
    if (partial?.outputId != null && partial.outputId !== 0) return store.openCursor(partial.outputId, direction)
    if (partial?.userId !== undefined) {
      if (partial?.transactionId != null && partial.transactionId !== 0 && partial?.vout !== undefined) {
        return store
          .index('transactionId_vout_userId')
          .openCursor([partial.transactionId, partial.vout, partial.userId], direction)
      }
      if (partial?.txid != null && partial.txid !== '' && partial?.vout !== undefined) {
        return store.index('txid_vout_userId').openCursor([partial.txid, partial.vout, partial.userId], direction)
      }
      if (partial?.basketId !== undefined) {
        return store.index('userId_basketId').openCursor([partial.userId, partial.basketId], direction)
      }
      return store.index('userId').openCursor(partial.userId, direction)
    }
    if (partial?.transactionId !== undefined)
      return store.index('transactionId').openCursor(partial.transactionId, direction)
    if (partial?.basketId !== undefined) return store.index('basketId').openCursor(partial.basketId, direction)
    if (partial?.spentBy !== undefined) return store.index('spentBy').openCursor(partial.spentBy, direction)
    return store.openCursor(null, direction)
  }

  private async eligibleOutputTransactionIds(
    args: FindOutputsArgs,
    dbTrx: IDBPTransaction<StorageIdbSchema, string[], 'readwrite' | 'readonly'>
  ): Promise<Set<number> | undefined> {
    if (args.txStatus == null) return undefined
    const validTransactionIds = new Set<number>()
    const transactions = dbTrx.objectStore('transactions')
    for (const status of args.txStatus) {
      const index =
        args.partial.userId === undefined ? transactions.index('status') : transactions.index('status_userId')
      const key = args.partial.userId === undefined ? status : [status, args.partial.userId]
      for (const transactionId of await index.getAllKeys(key)) validTransactionIds.add(Number(transactionId))
    }
    return validTransactionIds
  }

  async filterOutputs(
    args: FindOutputsArgs,
    filtered: (v: TableOutput) => void,
    tagIds?: number[],
    isQueryModeAll?: boolean
  ): Promise<void> {
    this.assertNoUndefinedInPartial(args.partial)
    if (args.partial.lockingScript != null) {
      throw new WERR_INVALID_PARAMETER(
        'args.partial.lockingScript',
        'undefined. Outputs may not be found by lockingScript value.'
      )
    }
    const stores = ['outputs']
    if (tagIds != null && tagIds.length > 0) stores.push('output_tags_map')
    if (args.txStatus != null) stores.push('transactions')
    const dbTrx = this.toDbTrx(stores, 'readonly', args.trx)
    const direction: IDBCursorDirection = args.orderDescending === true ? 'prev' : 'next'
    const store = dbTrx.objectStore('outputs')
    const validTransactionIds = await this.eligibleOutputTransactionIds(args, dbTrx)
    const cursor = await this.openOutputsCursor(store, args.partial, direction)
    await scanCursor<TableOutput>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      async r => {
        if (!matchesOutputPartial(r, args.partial)) return false
        if (validTransactionIds != null && !validTransactionIds.has(r.transactionId)) return false
        if (
          tagIds != null &&
          tagIds.length > 0 &&
          !(await this.outputMatchesTags(r.outputId, tagIds, isQueryModeAll, dbTrx))
        )
          return false
        return true
      },
      r => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (args.noScript === true) (r as any).script = undefined
        filtered(r)
      }
    )
    if (args.trx == null) await dbTrx.done
  }

  private async outputMatchesTags(
    outputId: number,
    tagIds: number[],
    isQueryModeAll: boolean | undefined,
    dbTrx: IDBPTransaction<StorageIdbSchema, string[], 'readwrite' | 'readonly'>
  ): Promise<boolean> {
    let ids = [...tagIds]
    await this.filterOutputTagMaps({ partial: { outputId }, trx: dbTrx }, tm => {
      if (ids.length > 0) {
        const i = ids.indexOf(tm.outputTagId)
        if (i >= 0) {
          if (isQueryModeAll === true) {
            ids.splice(i, 1)
          } else {
            ids = []
          }
        }
      }
    })
    return ids.length === 0
  }

  async findOutputs(args: FindOutputsArgs, tagIds?: number[], isQueryModeAll?: boolean): Promise<TableOutput[]> {
    const results: TableOutput[] = []
    await this.filterOutputs(
      args,
      r => {
        results.push(this.validateEntity(r))
      },
      tagIds,
      isQueryModeAll
    )
    for (const o of results) {
      if (args.noScript === true) {
        o.lockingScript = undefined
      } else {
        await this.validateOutputScript(o, args.trx)
      }
    }
    return results
  }

  async filterOutputTags(args: FindOutputTagsArgs, filtered: (v: TableOutputTag) => void): Promise<void> {
    const dbTrx = this.toDbTrx(['output_tags'], 'readonly', args.trx)
    const store = dbTrx.objectStore('output_tags')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cursor: any
    if (args.partial?.outputTagId != null && args.partial.outputTagId !== 0) {
      cursor = await store.openCursor(args.partial.outputTagId)
    } else if (args.partial?.userId !== undefined && args.partial?.tag !== undefined) {
      cursor = await store.index('tag_userId').openCursor([args.partial.tag, args.partial.userId])
    } else if (args.partial?.userId !== undefined) {
      cursor = await store.index('userId').openCursor(args.partial.userId)
    } else {
      cursor = await store.openCursor()
    }
    await scanCursor<TableOutputTag>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      r => matchesOutputTagPartial(r, args.partial),
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findOutputTags(args: FindOutputTagsArgs): Promise<TableOutputTag[]> {
    const result: TableOutputTag[] = []
    await this.filterOutputTags(args, r => {
      result.push(this.validateEntity(r))
    })
    return result
  }

  async filterSyncStates(args: FindSyncStatesArgs, filtered: (v: TableSyncState) => void): Promise<void> {
    if (args.partial.syncMap != null && args.partial.syncMap !== '') {
      throw new WERR_INVALID_PARAMETER(
        'args.partial.syncMap',
        'undefined. SyncStates may not be found by syncMap value.'
      )
    }
    const dbTrx = this.toDbTrx(['sync_states'], 'readonly', args.trx)
    const store = dbTrx.objectStore('sync_states')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cursor: any
    if (args.partial?.syncStateId != null && args.partial.syncStateId !== 0) {
      cursor = await store.openCursor(args.partial.syncStateId)
    } else if (args.partial?.userId !== undefined) {
      cursor = await store.index('userId').openCursor(args.partial.userId)
    } else if (args.partial?.refNum !== undefined) {
      cursor = await store.index('refNum').openCursor(args.partial.refNum)
    } else if (args.partial?.status !== undefined) {
      cursor = await store.index('status').openCursor(args.partial.status)
    } else {
      cursor = await store.openCursor()
    }
    await scanCursor<TableSyncState>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      r => matchesSyncStatePartial(r, args.partial),
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findSyncStates(args: FindSyncStatesArgs): Promise<TableSyncState[]> {
    const result: TableSyncState[] = []
    await this.filterSyncStates(args, r => {
      result.push(this.validateEntity(r))
    })
    return result
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async openTransactionsCursor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    store: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    partial: Partial<any>,
    direction: IDBCursorDirection
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<any> {
    if (partial?.transactionId != null && partial.transactionId !== 0)
      return store.openCursor(partial.transactionId, direction)
    // Sync merges need exact identity lookups; a user-wide cursor makes a
    // growing local restore quadratic and repeatedly decodes stored byte fields.
    if (typeof partial?.reference === 'string') return store.index('reference').openCursor(partial.reference, direction)
    if (typeof partial?.noSendExpiryReclaimTxid === 'string') {
      return store.index('noSendExpiryReclaimTxid').openCursor(partial.noSendExpiryReclaimTxid, direction)
    }
    if (partial?.provenTxId !== undefined) return store.index('provenTxId').openCursor(partial.provenTxId, direction)
    if (partial?.userId !== undefined) {
      if (typeof partial?.txid === 'string') {
        return store.index('txid_userId').openCursor([partial.txid, partial.userId], direction)
      }
      if (partial?.status !== undefined) {
        return store.index('status_userId').openCursor([partial.status, partial.userId], direction)
      }
      return store.index('userId').openCursor(partial.userId, direction)
    }
    if (partial?.status !== undefined) return store.index('status').openCursor(partial.status, direction)
    if (partial?.reference !== undefined) return store.index('reference').openCursor(partial.reference, direction)
    if (partial?.noSendExpiryReclaimTxid !== undefined) {
      return store.index('noSendExpiryReclaimTxid').openCursor(partial.noSendExpiryReclaimTxid, direction)
    }
    if (partial?.noSendExpiryState !== undefined) {
      return store.index('noSendExpiryState').openCursor(partial.noSendExpiryState, direction)
    }
    return store.openCursor(null, direction)
  }

  async filterTransactions(
    args: FindTransactionsArgs,
    filtered: (v: TableTransaction) => void,
    labelIds?: number[],
    isQueryModeAll?: boolean
  ): Promise<void> {
    if (args.partial.rawTx != null) {
      throw new WERR_INVALID_PARAMETER('args.partial.rawTx', 'undefined. Transactions may not be found by rawTx value.')
    }
    if (args.partial.inputBEEF != null) {
      throw new WERR_INVALID_PARAMETER(
        'args.partial.inputBEEF',
        'undefined. Transactions may not be found by inputBEEF value.'
      )
    }
    const stores = ['transactions']
    if (labelIds != null && labelIds.length > 0) stores.push('tx_labels_map')
    const dbTrx = this.toDbTrx(stores, 'readonly', args.trx)
    const direction: IDBCursorDirection = args.orderDescending === true ? 'prev' : 'next'
    const store = dbTrx.objectStore('transactions')
    const cursor = await this.openTransactionsCursor(store, args.partial, direction)
    await scanCursor<TableTransaction>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      async r => {
        if (args.from != null && r.created_at.getTime() < args.from.getTime()) return false
        if (args.to != null && r.created_at.getTime() >= args.to.getTime()) return false
        if (args.status != null && args.status.length > 0 && !args.status.includes(r.status)) return false
        if (!matchesTransactionPartial(r, args.partial)) return false
        if (
          labelIds != null &&
          labelIds.length > 0 &&
          !(await this.transactionMatchesLabels(r.transactionId, labelIds, isQueryModeAll, dbTrx))
        )
          return false
        return true
      },
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  private async transactionMatchesLabels(
    transactionId: number,
    labelIds: number[],
    isQueryModeAll: boolean | undefined,
    dbTrx: IDBPTransaction<StorageIdbSchema, string[], 'readwrite' | 'readonly'>
  ): Promise<boolean> {
    let ids = [...labelIds]
    await this.filterTxLabelMaps({ partial: { transactionId }, trx: dbTrx }, lm => {
      if (ids.length > 0) {
        const i = ids.indexOf(lm.txLabelId)
        if (i >= 0) {
          if (isQueryModeAll === true) {
            ids.splice(i, 1)
          } else {
            ids = []
          }
        }
      }
    })
    return ids.length === 0
  }

  async [outputSpelling](userId: number, txid: string, vout: number, trx?: TrxToken): Promise<string[]> {
    const tx = this.toDbTrx(['outputs'], 'readonly', trx)
    const keys = await outputSpellingsIdb(tx.objectStore('outputs').index('txid_vout_userId'), userId, txid, vout)
    if (trx === undefined) await tx.done
    return keys
  }

  async [transactionSpelling](userId: number, txid: string, trx?: TrxToken): Promise<string[]> {
    const tx = this.toDbTrx(['transactions'], 'readonly', trx)
    const index = tx.objectStore('transactions').index('txid_userId')
    const keys = await transactionSpellingsIdb(index, userId, txid)
    if (trx === undefined) await tx.done
    return keys
  }

  async findTransactions(
    args: FindTransactionsArgs,
    labelIds?: number[],
    isQueryModeAll?: boolean
  ): Promise<TableTransaction[]> {
    const results: TableTransaction[] = []
    await this.filterTransactions(
      args,
      r => {
        results.push(this.validateEntity(r))
      },
      labelIds,
      isQueryModeAll
    )
    for (const t of results) {
      if (args.noRawTx === true) {
        t.rawTx = undefined
        t.inputBEEF = undefined
        t.noSendExpiryReclaimRawTx = undefined
      } else {
        await this.validateRawTransaction(t, args.trx)
      }
    }
    return results
  }

  async filterTxLabels(args: FindTxLabelsArgs, filtered: (v: TableTxLabel) => void): Promise<void> {
    const dbTrx = this.toDbTrx(['tx_labels'], 'readonly', args.trx)
    const store = dbTrx.objectStore('tx_labels')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cursor: any
    if (args.partial?.txLabelId != null && args.partial.txLabelId !== 0) {
      cursor = await store.openCursor(args.partial.txLabelId)
    } else if (args.partial?.userId !== undefined && args.partial?.label !== undefined) {
      cursor = await store.index('label_userId').openCursor([args.partial.label, args.partial.userId])
    } else if (args.partial?.userId !== undefined) {
      cursor = await store.index('userId').openCursor(args.partial.userId)
    } else {
      cursor = await store.openCursor()
    }
    let offset = args.paged?.offset ?? 0
    // A full user-label index scan already enforces its entire predicate. Skip
    // prior pages in IndexedDB rather than cloning and filtering every prior
    // row for every source query. Keep the filtered/since path unchanged.
    const indexedOnly =
      args.since == null &&
      Object.entries(args.partial ?? {}).every(([key, value]) => value === undefined || key === 'userId')
    if (cursor != null && indexedOnly && Number.isSafeInteger(offset) && offset > 0) {
      cursor = await cursor.advance(offset)
      offset = 0
    }
    await scanCursor<TableTxLabel>(
      cursor,
      args.since,
      offset,
      args.paged?.limit,
      r => matchesTxLabelPartial(r, args.partial),
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findTxLabels(args: FindTxLabelsArgs): Promise<TableTxLabel[]> {
    const result: TableTxLabel[] = []
    await this.filterTxLabels(args, r => {
      result.push(this.validateEntity(r))
    })
    return result
  }

  private matchesUserPartial(r: TableUser, partial: FindUsersArgs['partial']): boolean {
    if (partial == null) return true
    if (partial.userId != null && partial.userId !== 0 && r.userId !== partial.userId) return false
    if (partial.created_at != null && r.created_at.getTime() !== partial.created_at.getTime()) return false
    if (partial.updated_at != null && r.updated_at.getTime() !== partial.updated_at.getTime()) return false
    if (partial.identityKey != null && partial.identityKey !== '' && r.identityKey !== partial.identityKey) return false
    if (partial.activeStorage != null && partial.activeStorage !== '' && r.activeStorage !== partial.activeStorage)
      return false
    return true
  }

  async filterUsers(args: FindUsersArgs, filtered: (v: TableUser) => void): Promise<void> {
    const dbTrx = this.toDbTrx(['users'], 'readonly', args.trx)
    const cursor = await dbTrx.objectStore('users').openCursor()
    await scanCursor<TableUser>(
      cursor,
      args.since,
      args.paged?.offset ?? 0,
      args.paged?.limit,
      r => this.matchesUserPartial(r, args.partial),
      filtered
    )
    if (args.trx == null) await dbTrx.done
  }

  async findUsers(args: FindUsersArgs): Promise<TableUser[]> {
    const result: TableUser[] = []
    await this.filterUsers(args, r => {
      result.push(this.validateEntity(r))
    })
    return result
  }

  async countCertificateFields(args: FindCertificateFieldsArgs): Promise<number> {
    let count = 0
    await this.filterCertificateFields(args, () => {
      count++
    })
    return count
  }

  async countCertificates(args: FindCertificatesArgs): Promise<number> {
    let count = 0
    await this.filterCertificates(args, () => {
      count++
    })
    return count
  }

  async countCommissions(args: FindCommissionsArgs): Promise<number> {
    let count = 0
    await this.filterCommissions(args, () => {
      count++
    })
    return count
  }

  async countMonitorEvents(args: FindMonitorEventsArgs): Promise<number> {
    let count = 0
    await this.filterMonitorEvents(args, () => {
      count++
    })
    return count
  }

  async countOutputBaskets(args: FindOutputBasketsArgs): Promise<number> {
    let count = 0
    await this.filterOutputBaskets(args, () => {
      count++
    })
    return count
  }

  async countOutputs(args: FindOutputsArgs, tagIds?: number[], isQueryModeAll?: boolean): Promise<number> {
    let count = 0
    await this.filterOutputs(
      { ...args, noScript: true },
      () => {
        count++
      },
      tagIds,
      isQueryModeAll
    )
    return count
  }

  async countOutputTags(args: FindOutputTagsArgs): Promise<number> {
    let count = 0
    await this.filterOutputTags(args, () => {
      count++
    })
    return count
  }

  async countSyncStates(args: FindSyncStatesArgs): Promise<number> {
    let count = 0
    await this.filterSyncStates(args, () => {
      count++
    })
    return count
  }

  async countTransactions(args: FindTransactionsArgs, labelIds?: number[], isQueryModeAll?: boolean): Promise<number> {
    let count = 0
    await this.filterTransactions(
      { ...args, noRawTx: true },
      () => {
        count++
      },
      labelIds,
      isQueryModeAll
    )
    return count
  }

  async countTxLabels(args: FindTxLabelsArgs): Promise<number> {
    let count = 0
    await this.filterTxLabels(args, () => {
      count++
    })
    return count
  }

  async countUsers(args: FindUsersArgs): Promise<number> {
    let count = 0
    await this.filterUsers(args, () => {
      count++
    })
    return count
  }

  async getProvenTxsForUser(args: FindForUserSincePagedArgs): Promise<TableProvenTx[]> {
    const results: TableProvenTx[] = []
    const fargs: FindProvenTxsArgs = {
      partial: {},
      since: args.since,
      paged: args.paged,
      trx: args.trx
    }
    await this.filterProvenTxs(
      fargs,
      r => {
        results.push(this.validateEntity(r))
      },
      args.userId
    )
    return results
  }

  async getProvenTxReqsForUser(args: FindForUserSincePagedArgs): Promise<TableProvenTxReq[]> {
    const results: TableProvenTxReq[] = []
    const fargs: FindProvenTxReqsArgs = {
      partial: {},
      since: args.since,
      paged: args.paged,
      trx: args.trx
    }
    await this.filterProvenTxReqs(
      fargs,
      r => {
        results.push(this.validateEntity(r))
      },
      args.userId
    )
    return results
  }

  async getTxLabelMapsForUser(args: FindForUserSincePagedArgs): Promise<TableTxLabelMap[]> {
    const results: TableTxLabelMap[] = []
    const fargs: FindTxLabelMapsArgs = {
      partial: {},
      since: args.since,
      paged: args.paged,
      trx: args.trx
    }
    await this.filterTxLabelMaps(
      fargs,
      r => {
        results.push(this.validateEntity(r))
      },
      args.userId
    )
    return results
  }

  async getOutputTagMapsForUser(args: FindForUserSincePagedArgs): Promise<TableOutputTagMap[]> {
    const results: TableOutputTagMap[] = []
    const fargs: FindOutputTagMapsArgs = {
      partial: {},
      since: args.since,
      paged: args.paged,
      trx: args.trx
    }
    await this.filterOutputTagMaps(
      fargs,
      r => {
        results.push(this.validateEntity(r))
      },
      args.userId
    )
    return results
  }

  async verifyReadyForDatabaseAccess(_trx?: TrxToken): Promise<DBType> {
    this._settings ??= await this.readSettings()
    return this._settings.dbtype
  }

  /**
   * Helper to force uniform behavior across database engines.
   * Use to process all individual records with time stamps or number[] retreived from database.
   */
  validateEntity<T extends EntityTimeStamp>(entity: T, dateFields?: string[], booleanFields?: string[]): T {
    entity.created_at = this.validateDate(entity.created_at)
    entity.updated_at = this.validateDate(entity.updated_at)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e = entity as any as Record<string, unknown>
    this.applyDateFields(e, dateFields)
    this.applyBooleanFields(e, booleanFields)
    this.normalizeEntityValues(e)
    return entity
  }

  private applyDateFields(entity: Record<string, unknown>, dateFields?: string[]): void {
    if (dateFields == null) return
    for (const df of dateFields) {
      if (entity[df] != null) entity[df] = this.validateDate(entity[df] as Date)
    }
  }

  private applyBooleanFields(entity: Record<string, unknown>, booleanFields?: string[]): void {
    if (booleanFields == null) return
    for (const df of booleanFields) {
      if (entity[df] !== undefined) entity[df] = entity[df] !== 0 && entity[df] != null && entity[df] !== false
    }
  }

  private normalizeEntityValues(entity: Record<string, unknown>): void {
    for (const key of Object.keys(entity)) {
      const val = entity[key]
      if (val === null) {
        entity[key] = undefined
      } else if (val instanceof Uint8Array) {
        entity[key] = Array.from(val)
      }
    }
  }

  /**
   * Helper to force uniform behavior across database engines.
   * Use to process all arrays of records with time stamps retreived from database.
   * @returns input `entities` array with contained values validated.
   */
  validateEntities<T extends EntityTimeStamp>(entities: T[], dateFields?: string[], booleanFields?: string[]): T[] {
    for (let i = 0; i < entities.length; i++) {
      entities[i] = this.validateEntity(entities[i], dateFields, booleanFields)
    }
    return entities
  }

  /**
   * Helper to force uniform behavior across database engines.
   * Use to process the update template for entities being updated.
   */
  validatePartialForUpdate<T extends EntityTimeStamp>(
    update: Partial<T>,
    dateFields?: string[],
    booleanFields?: string[]
  ): Partial<T> {
    if (this.dbtype == null) throw new WERR_INTERNAL('must call verifyReadyForDatabaseAccess first')
    const v: any = { ...update }
    v.created_at = v.created_at != null ? this.validateEntityDate(v.created_at) : undefined
    if (v.created_at == null) delete v.created_at
    v.updated_at = v.updated_at != null ? this.validateEntityDate(v.updated_at) : this.validateEntityDate(new Date())
    this.applyOptionalDateFields(v, dateFields)
    this.applyIntegerBooleanFields(update, booleanFields)
    this.normalizeForStorage(v)
    this.isDirty = true
    return v
  }

  private applyOptionalDateFields(v: any, dateFields?: string[]): void {
    if (dateFields == null) return
    for (const df of dateFields) {
      if (v[df] != null) v[df] = this.validateOptionalEntityDate(v[df])
    }
  }

  private applyIntegerBooleanFields<T>(update: Partial<T>, booleanFields?: string[]): void {
    if (booleanFields == null) return
    for (const df of booleanFields) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const u = update as any
      if (u[df] !== undefined) u[df] = (u[df] as unknown) != null && (u[df] as unknown) !== false ? 1 : 0
    }
  }

  private normalizeForStorage(v: Record<string, unknown>): void {
    for (const key of Object.keys(v)) {
      const val = v[key]
      if (Array.isArray(val) && (val.length === 0 || Number.isInteger(val[0]))) {
        v[key] = Uint8Array.from(val as number[])
      } else if (val === null) {
        v[key] = undefined
      }
    }
  }

  /**
   * Helper to force uniform behavior across database engines.
   * Use to process new entities being inserted into the database.
   */
  async validateEntityForInsert<T extends EntityTimeStamp>(
    entity: T,
    trx?: TrxToken,
    dateFields?: string[],
    booleanFields?: string[]
  ): Promise<any> {
    await this.verifyReadyForDatabaseAccess(trx)
    const v: any = { ...entity }
    v.created_at = this.validateOptionalEntityDate(v.created_at, true) ?? new Date()
    v.updated_at = this.validateOptionalEntityDate(v.updated_at, true) ?? new Date()
    if (v.created_at == null) delete v.created_at
    if (v.updated_at == null) delete v.updated_at
    this.applyOptionalDateFields(v, dateFields)
    this.applyIntegerBooleanFields(entity, booleanFields)
    this.normalizeForStorage(v)
    this.isDirty = true
    return v
  }

  async validateRawTransaction(t: TableTransaction, trx?: TrxToken): Promise<void> {
    // if there is no txid or there is a rawTransaction return what we have.
    if (t.rawTx != null || t.txid == null || t.txid === '') return

    // rawTransaction is missing, see if we moved it ...

    const rawTx = await this.getRawTxOfKnownValidTransaction(t.txid, undefined, undefined, trx)
    if (rawTx == null) return
    t.rawTx = rawTx
  }

  async adminStats(_adminIdentityKey: string): Promise<StorageAdminStats> {
    throw new Error('Method intentionally not implemented for personal storage.')
  }
}
