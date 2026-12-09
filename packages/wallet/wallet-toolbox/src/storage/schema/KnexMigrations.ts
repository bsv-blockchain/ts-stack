import { promiseFromSync } from '../../utility/promiseFromSync'
import { addSnapshotSqliteSourceIndexes, removeSnapshotSqliteSourceIndexes } from './snapshotSqliteIndexGeneration'
import {
  SNAPSHOT_ARCHIVE_PACKET_LABEL_MIGRATION,
  widenSnapshotArchivePacketLabels,
  refuseSnapshotArchivePacketLabelDowngrade
} from './snapshotArchivePacketLabels'
import { addSnapshotJournalMysqlPrimaryControl } from '../snapshot/journal/SnapshotJournalMysqlSourceUpgrade'
import {
  PRIMARY_HANDOFF_MIGRATION,
  addPrimaryHandoffSchema,
  removePrimaryHandoffSchema
} from './primaryHandoffMigration'
import { SNAPSHOT_JOURNAL_FIELD_CACHE_MIGRATION } from './snapshotSqlMigration'
import {
  migrateSnapshotJournalSqliteSourceAddition,
  migrateSnapshotJournalSqliteSignedProvenance
} from '../snapshot/journal/SnapshotJournalSqliteGeneration'
import {
  addSnapshotJournalDataReceiptSchema,
  removeSnapshotJournalDataReceiptSchema,
  SNAPSHOT_JOURNAL_DATA_RECEIPT_MIGRATION
} from './snapshotJournalDataReceiptMigration'
import {
  addSnapshotSyncContentReceiptSchema,
  removeSnapshotSyncContentReceiptSchema,
  SNAPSHOT_SYNC_CONTENT_RECEIPT_MIGRATION
} from './snapshotSyncReceiptMigration'
import { forSnapshotSqlDialect } from './snapshotSqlMigration'
import {
  addSnapshotJournalDestinationSchema,
  SNAPSHOT_JOURNAL_DESTINATION_MIGRATION
} from '../snapshot/journal/SnapshotJournalDestinationSchema'
import {
  migrateSnapshotJournalSource,
  SNAPSHOT_JOURNAL_SOURCE_MIGRATION
} from '../snapshot/journal/SnapshotJournalLifecycle'
import { migrateGeneration, refuseGenerationDowngrade } from './snapshotSqliteIndexMigration'
import { migration as SNAPSHOT_SQLITE_INDEX_MIGRATION } from './snapshotSqliteIndexState'
import {
  addSnapshotGlobalIndexes,
  removeSnapshotGlobalIndexes,
  SNAPSHOT_GLOBAL_INDEX_MIGRATION
} from './snapshotGlobalIndexMigration'
import {
  addSnapshotCertificateIndexes,
  removeSnapshotCertificateIndexes,
  SNAPSHOT_CERTIFICATE_INDEX_MIGRATION
} from './snapshotCertificateIndexMigration'
import {
  addSnapshotRelationIndexes,
  removeSnapshotRelationIndexes,
  SNAPSHOT_RELATION_INDEX_MIGRATION
} from './snapshotRelationIndexMigration'
import {
  addSnapshotProfileIndexes,
  removeSnapshotProfileIndexes,
  SNAPSHOT_PROFILE_INDEX_MIGRATION
} from './snapshotProfileIndexMigration'
import {
  addSnapshotArchiveGuardTable,
  removeSnapshotArchiveGuardTable,
  SNAPSHOT_ARCHIVE_GUARD_MIGRATION
} from './snapshotArchiveGuardMigration'
import {
  addSnapshotArchiveOwnerTable,
  removeSnapshotArchiveOwnerTable,
  SNAPSHOT_ARCHIVE_OWNER_MIGRATION
} from './snapshotArchiveOwnerMigration'
import {
  addSnapshotArchiveRequestTable,
  removeSnapshotArchiveRequestTable,
  SNAPSHOT_ARCHIVE_REQUEST_MIGRATION
} from './snapshotArchiveRequestMigration'
import {
  addSnapshotArchiveTables,
  removeSnapshotArchiveTables,
  SNAPSHOT_ARCHIVE_MIGRATION
} from './snapshotArchiveMigration'
/* eslint-disable @typescript-eslint/no-unused-vars */
import { Knex } from 'knex'
import { addSnapshotSyncTables, removeSnapshotSyncTables, SNAPSHOT_SYNC_MIGRATION } from './snapshotSyncMigration'
import { DBType } from '../StorageReader'
import { Chain } from '../../sdk/types'
import { StorageKnex } from '../StorageKnex'
import { WalletError } from '../../sdk/WalletError'
import { WERR_NOT_IMPLEMENTED } from '../../sdk/WERR_errors'
import {
  DEFAULT_MANAGED_CHANGE_MINIMUM_SATOSHIS,
  DEFAULT_MANAGED_CHANGE_TARGET_UTXOS,
  LEGACY_MANAGED_CHANGE_MINIMUM_SATOSHIS
} from '../methods/managedChangePolicy'

export { SNAPSHOT_GLOBAL_INDEX_MIGRATION } from './snapshotGlobalIndexMigration'
export { migration as SNAPSHOT_SQLITE_INDEX_MIGRATION } from './snapshotSqliteIndexState'
export { SNAPSHOT_CERTIFICATE_INDEX_MIGRATION } from './snapshotCertificateIndexMigration'
export { SNAPSHOT_RELATION_INDEX_MIGRATION } from './snapshotRelationIndexMigration'
export { SNAPSHOT_PROFILE_INDEX_MIGRATION } from './snapshotProfileIndexMigration'
export { SNAPSHOT_ARCHIVE_OWNER_MIGRATION } from './snapshotArchiveOwnerMigration'
export { SNAPSHOT_ARCHIVE_GUARD_MIGRATION } from './snapshotArchiveGuardMigration'
export { SNAPSHOT_ARCHIVE_REQUEST_MIGRATION } from './snapshotArchiveRequestMigration'
export { SNAPSHOT_ARCHIVE_MIGRATION } from './snapshotArchiveMigration'
export { SNAPSHOT_SYNC_MIGRATION } from './snapshotSyncMigration'
export { SNAPSHOT_JOURNAL_DESTINATION_MIGRATION } from '../snapshot/journal/SnapshotJournalDestinationSchema'
export { SNAPSHOT_JOURNAL_SOURCE_MIGRATION } from '../snapshot/journal/SnapshotJournalLifecycle'

export { SNAPSHOT_SYNC_CONTENT_RECEIPT_MIGRATION } from './snapshotSyncReceiptMigration'
export { SNAPSHOT_JOURNAL_DATA_RECEIPT_MIGRATION } from './snapshotJournalDataReceiptMigration'

export const SYNC_TRANSFER_MIGRATION = '2026-09-09-001 add bounded sync transfers'

export const AUTH_SESSION_MIGRATION = '2026-07-14-001 add shared auth sessions'
export const AUTH_MESSAGE_NONCE_MIGRATION = '2026-09-16-001 add auth message replay claims'
export const MONITOR_CREATED_AT_INDEX_MIGRATION = '2026-07-14-002 add monitor created index'
export const CREATE_ACTION_FUNDING_INDEX_MIGRATION = '2026-08-02-001 add createAction funding selection index'
export const PAYMENT_REPLAY_MIGRATION = '2026-08-04-001 add payment replay claims'
export const MANAGED_CHANGE_POLICY_MIGRATION = '2026-08-10-001 upgrade managed change liquidity defaults'
export const PREPARED_BEEF_MIGRATION = '2026-08-31-001 add prepared beef artifacts'
export const BRC177_NO_SEND_EXPIRY_MIGRATION = '2026-08-30-001 add brc177 nosend expiry state'

export const WALLET_SYNC_SOURCE_INDEX_MIGRATION = '2026-08-17-001 add wallet sync source indexes'
export const INTERNALIZE_RECEIPT_MIGRATION = '2026-10-13-001 coordinate wallet receipt ownership'
export const WALLET_SYNC_PAGING_INDEX_MIGRATION = '2026-12-09-001 add wallet sync paging indexes'

const WALLET_SYNC_PAGING_INDEXES = [
  {
    tableName: 'transactions',
    columns: ['userId', 'transactionId'],
    indexName: 'idx_transactions_user_transactionid',
    sql: 'CREATE INDEX idx_transactions_user_transactionid ON transactions (userId, transactionId)'
  },
  {
    tableName: 'outputs',
    columns: ['userId', 'outputId'],
    indexName: 'idx_outputs_user_outputid',
    sql: 'CREATE INDEX idx_outputs_user_outputid ON outputs (userId, outputId)'
  }
]

interface Migration {
  up: (knex: Knex) => Promise<void>
  down?: (knex: Knex) => Promise<void>
  config?: object
}

interface MigrationSource<TMigrationSpec> {
  getMigrations: (loadExtensions: readonly string[]) => Promise<TMigrationSpec[]>
  getMigrationName: (migration: TMigrationSpec) => string
  getMigration: (migration: TMigrationSpec) => Promise<Migration>
}

export class KnexMigrations implements MigrationSource<string> {
  migrations: Record<string, Migration> = {}

  /**
   * @param chain
   * @param storageName human readable name for this storage instance
   * @param maxOutputScriptLength limit for scripts kept in outputs table, longer scripts will be pulled from rawTx
   */
  constructor(
    public chain: Chain,
    public storageName: string,
    public storageIdentityKey: string,
    public maxOutputScriptLength: number
  ) {
    this.migrations = this.setupMigrations(chain, storageName, storageIdentityKey, maxOutputScriptLength)
  }

  async getMigrations(): Promise<string[]> {
    return Object.keys(this.migrations).sort((a, b) => a.localeCompare(b))
  }

  getMigrationName(migration: string) {
    return migration
  }

  async getMigration(migration: string): Promise<Migration> {
    return this.migrations[migration]
  }

  async getLatestMigration(): Promise<string> {
    const ms = await this.getMigrations()
    return ms.at(-1)!
  }

  static async latestMigration(): Promise<string> {
    const km = new KnexMigrations('test', 'dummy', '1'.repeat(64), 100)
    return await km.getLatestMigration()
  }

  setupMigrations(
    chain: string,
    storageName: string,
    storageIdentityKey: string,
    maxOutputScriptLength: number
  ): Record<string, Migration> {
    const migrations: Record<string, Migration> = {}

    migrations[WALLET_SYNC_PAGING_INDEX_MIGRATION] = {
      // MySQL commits index DDL independently. SQLite owns an explicit writer
      // so the snapshot and journal source bindings advance with both indexes.
      config: { transaction: false },
      async up(knex) {
        // Sync readers page each user's rows with
        // `where userId = ? order by <primary key> limit ? offset ?`. Without
        // an index in that order every page sorts all of the user's rows.
        // MySQL commits each CREATE INDEX separately, so retries skip any
        // index already installed by a partial run.
        const dbtype = await determineDBType(knex)
        const present = await Promise.all(
          WALLET_SYNC_PAGING_INDEXES.map(
            async ({ tableName, indexName }) => await hasIndex(knex, dbtype, tableName, indexName)
          )
        )
        const missing = WALLET_SYNC_PAGING_INDEXES.filter((_, i) => !present[i])
        if (missing.length === 0) return
        if (dbtype === 'SQLite') {
          await knex.transaction(
            async trx =>
              await migrateSnapshotJournalSqliteSourceAddition(
                trx,
                async () =>
                  await addSnapshotSqliteSourceIndexes(
                    trx,
                    missing.map(index => index.sql),
                    async () =>
                      await missing.reduce(async (previous, index) => {
                        await previous
                        await trx.raw(index.sql)
                      }, Promise.resolve())
                  ),
                trx.client.config.migrations
              )
          )
        } else {
          await missing.reduce(async (previous, { tableName, columns, indexName }) => {
            await previous
            await knex.schema.alterTable(tableName, table => {
              table.index(columns, indexName)
            })
          }, Promise.resolve())
        }
      },
      async down(knex) {
        // Earlier migrations keep a userId-leading index on both tables, so
        // MySQL still has a foreign-key support index after these are dropped.
        const dbtype = await determineDBType(knex)
        const present = await Promise.all(
          WALLET_SYNC_PAGING_INDEXES.map(
            async ({ tableName, indexName }) => await hasIndex(knex, dbtype, tableName, indexName)
          )
        )
        const installed = WALLET_SYNC_PAGING_INDEXES.filter((_, i) => present[i])
        if (installed.length === 0) return
        if (dbtype === 'SQLite') {
          await knex.transaction(
            async trx =>
              await migrateSnapshotJournalSqliteSourceAddition(
                trx,
                async () =>
                  await removeSnapshotSqliteSourceIndexes(
                    trx,
                    installed.map(index => index.sql),
                    async () =>
                      await installed.reduce(async (previous, index) => {
                        await previous
                        await trx.raw(`DROP INDEX ${index.indexName}`)
                      }, Promise.resolve())
                  ),
                trx.client.config.migrations
              )
          )
        } else {
          await installed.reduce(async (previous, { tableName, columns, indexName }) => {
            await previous
            await knex.schema.alterTable(tableName, table => {
              table.dropIndex(columns, indexName)
            })
          }, Promise.resolve())
        }
      }
    }

    migrations[SNAPSHOT_JOURNAL_DATA_RECEIPT_MIGRATION] = {
      config: { transaction: false },
      up: forSnapshotSqlDialect(addSnapshotJournalDataReceiptSchema),
      down: forSnapshotSqlDialect(removeSnapshotJournalDataReceiptSchema)
    }

    migrations[SNAPSHOT_SYNC_CONTENT_RECEIPT_MIGRATION] = {
      config: { transaction: false },
      up: forSnapshotSqlDialect(addSnapshotSyncContentReceiptSchema),
      down: forSnapshotSqlDialect(removeSnapshotSyncContentReceiptSchema)
    }

    migrations[INTERNALIZE_RECEIPT_MIGRATION] = {
      async up(knex) {
        // Historical wallets can contain duplicate transaction identifiers.
        // The receipt key serializes future internalizeAction calls without
        // modifying or rejecting those existing financial records.
        if (!(await knex.schema.hasTable('internalize_receipts'))) {
          await knex.schema.createTable('internalize_receipts', table => {
            table.integer('userId').unsigned().notNullable().references('userId').inTable('users')
            table.string('txid', 64).notNullable()
            table.string('ownerToken', 64).notNullable()
            table.string('state', 16).notNullable()
            table.bigInteger('leaseUntil').notNullable()
            table.boolean('needsNewReceipt').notNullable().defaultTo(false)
            table.primary(['userId', 'txid'])
          })
        }
      },
      async down(knex) {
        await knex.schema.dropTableIfExists('internalize_receipts')
      }
    }

    const addTimeStamps = (knex: Knex<any, any[]>, table: Knex.CreateTableBuilder, dbtype: DBType) => {
      if (dbtype === 'MySQL') {
        table.timestamp('created_at', { precision: 3 }).defaultTo(knex.fn.now(3)).notNullable()
        table.timestamp('updated_at', { precision: 3 }).defaultTo(knex.fn.now(3)).notNullable()
      } else {
        table.timestamp('created_at', { precision: 3 }).defaultTo(knex.fn.now()).notNullable()
        table.timestamp('updated_at', { precision: 3 }).defaultTo(knex.fn.now()).notNullable()
      }
    }

    // DDL may commit independently on MySQL. Bootstrap pages retain their own
    // durable positions on both backends and resume before journal publication.
    migrations[SNAPSHOT_SQLITE_INDEX_MIGRATION] = {
      config: { transaction: false },
      up: forSnapshotSqlDialect(migrateGeneration),
      down: forSnapshotSqlDialect(refuseGenerationDowngrade)
    }

    migrations[SNAPSHOT_GLOBAL_INDEX_MIGRATION] = {
      config: { transaction: false },
      up: forSnapshotSqlDialect(addSnapshotGlobalIndexes),
      down: forSnapshotSqlDialect(removeSnapshotGlobalIndexes)
    }

    migrations[SNAPSHOT_CERTIFICATE_INDEX_MIGRATION] = {
      config: { transaction: false },
      up: forSnapshotSqlDialect(addSnapshotCertificateIndexes),
      down: forSnapshotSqlDialect(removeSnapshotCertificateIndexes)
    }

    migrations[SNAPSHOT_RELATION_INDEX_MIGRATION] = {
      config: { transaction: false },
      up: forSnapshotSqlDialect(addSnapshotRelationIndexes),
      down: forSnapshotSqlDialect(removeSnapshotRelationIndexes)
    }

    migrations[SNAPSHOT_PROFILE_INDEX_MIGRATION] = {
      config: { transaction: false },
      up: forSnapshotSqlDialect(addSnapshotProfileIndexes),
      down: forSnapshotSqlDialect(removeSnapshotProfileIndexes)
    }

    migrations[SNAPSHOT_ARCHIVE_GUARD_MIGRATION] = {
      config: { transaction: true },
      up: forSnapshotSqlDialect(addSnapshotArchiveGuardTable),
      down: forSnapshotSqlDialect(removeSnapshotArchiveGuardTable)
    }

    migrations[SNAPSHOT_ARCHIVE_OWNER_MIGRATION] = {
      config: { transaction: true },
      up: forSnapshotSqlDialect(addSnapshotArchiveOwnerTable),
      down: forSnapshotSqlDialect(removeSnapshotArchiveOwnerTable)
    }

    migrations[SNAPSHOT_ARCHIVE_REQUEST_MIGRATION] = {
      config: { transaction: true },
      up: forSnapshotSqlDialect(addSnapshotArchiveRequestTable),
      down: forSnapshotSqlDialect(removeSnapshotArchiveRequestTable)
    }

    migrations[SNAPSHOT_ARCHIVE_MIGRATION] = {
      config: { transaction: true },
      up: forSnapshotSqlDialect(addSnapshotArchiveTables),
      down: forSnapshotSqlDialect(removeSnapshotArchiveTables)
    }

    migrations[SNAPSHOT_ARCHIVE_PACKET_LABEL_MIGRATION] = {
      config: { transaction: false },
      up: forSnapshotSqlDialect(widenSnapshotArchivePacketLabels),
      down: forSnapshotSqlDialect(refuseSnapshotArchivePacketLabelDowngrade)
    }

    migrations[SNAPSHOT_SYNC_MIGRATION] = {
      config: { transaction: true },
      up: forSnapshotSqlDialect(addSnapshotSyncTables),
      down: forSnapshotSqlDialect(removeSnapshotSyncTables)
    }

    migrations[PRIMARY_HANDOFF_MIGRATION] = {
      config: { transaction: false },
      up: forSnapshotSqlDialect(async knex => {
        if (String(knex.client.config.client).includes('mysql'))
          await addSnapshotJournalMysqlPrimaryControl(knex, async () => await addPrimaryHandoffSchema(knex))
        else
          await knex.transaction(
            async trx =>
              await migrateSnapshotJournalSqliteSourceAddition(
                trx,
                async () => await addPrimaryHandoffSchema(trx),
                trx.client.config.migrations
              )
          )
      }),
      down: forSnapshotSqlDialect(removePrimaryHandoffSchema)
    }

    migrations[SNAPSHOT_JOURNAL_DESTINATION_MIGRATION] = {
      // MySQL DDL commits implicitly. SQLite still owns one atomic writer below.
      config: { transaction: false },
      up: forSnapshotSqlDialect(async knex => {
        if (String(knex.client.config.client).includes('mysql')) await addSnapshotJournalDestinationSchema(knex)
        else
          await knex.transaction(async trx => {
            await addSnapshotJournalDestinationSchema(trx)
          })
      }),
      down: forSnapshotSqlDialect(() => {
        return promiseFromSync(() => {
          throw new WERR_NOT_IMPLEMENTED(
            'Journal reconciliation schema requires a forward migration; preserve wallet and recovery data'
          )
        })
      })
    }

    migrations[SNAPSHOT_JOURNAL_FIELD_CACHE_MIGRATION] = {
      config: { transaction: false },
      up: forSnapshotSqlDialect(async knex => {
        if (String(knex.client.config.client).includes('mysql')) await addSnapshotJournalDestinationSchema(knex)
        else if (knex.isTransaction) {
          await addSnapshotJournalDestinationSchema(knex)
          await migrateSnapshotJournalSqliteSignedProvenance(knex, knex.client.config.migrations)
        } else
          await knex.transaction(async trx => {
            await addSnapshotJournalDestinationSchema(trx)
            await migrateSnapshotJournalSqliteSignedProvenance(trx, knex.client.config.migrations)
          })
      }),
      down: forSnapshotSqlDialect(() => {
        return promiseFromSync(() => {
          throw new WERR_NOT_IMPLEMENTED('Journal field custody requires forward recovery; preserve provenance bytes')
        })
      })
    }

    migrations[SNAPSHOT_JOURNAL_SOURCE_MIGRATION] = {
      config: { transaction: false },
      up: forSnapshotSqlDialect(migrateSnapshotJournalSource),
      down: forSnapshotSqlDialect(() => {
        return promiseFromSync(() => {
          throw new WERR_NOT_IMPLEMENTED(
            'Native journal downgrade is unsupported; preserve wallet and retained-source data'
          )
        })
      })
    }

    migrations[SYNC_TRANSFER_MIGRATION] = {
      config: { transaction: true },
      async up(knex) {
        const dbtype = await determineDBType(knex)
        // MySQL DDL commits implicitly; table/slot creation also tolerates an interrupted migration.
        if (!(await knex.schema.hasTable('sync_transfers')))
          await knex.schema.createTable('sync_transfers', table => {
            table.integer('slot').primary()
            table.string('transferId', 64).unique().nullable()
            table.string('identityKey', 130).nullable()
            table.string('context', 64).nullable()
            table.string('direction', 8).nullable()
            table.string('digest', 64).nullable()
            table.integer('totalBytes').nullable()
            table.integer('receivedBytes').notNullable().defaultTo(0)
            table.integer('partBytes').nullable()
            table.bigInteger('expiresAt').notNullable().defaultTo(0)
            table.string('state', 16).nullable()
            table.text('result').nullable()
          })
        // Slot zero serializes allocation across replicas; eight slots bound total disk usage.
        await knex('sync_transfers')
          .insert(Array.from({ length: 9 }, (_, slot) => ({ slot })))
          .onConflict('slot')
          .ignore()
        const bytesTypes: Partial<Record<DBType, string>> = { MySQL: 'mediumblob', Postgres: 'bytea' }
        const bytesType = bytesTypes[dbtype] ?? 'blob'
        if (!(await knex.schema.hasTable('sync_transfer_parts')))
          await knex.schema.createTable('sync_transfer_parts', table => {
            table.integer('slot').notNullable().references('slot').inTable('sync_transfers')
            table.integer('offset').notNullable()
            table.specificType('bytes', bytesType).notNullable()
            table.primary(['slot', 'offset'])
          })
      },
      async down(knex) {
        await knex.schema.dropTableIfExists('sync_transfer_parts')
        await knex.schema.dropTableIfExists('sync_transfers')
      }
    }

    migrations[AUTH_SESSION_MIGRATION] = {
      async up(knex) {
        await knex.schema.createTable('auth_sessions', table => {
          table.string('sessionNonce', 64).primary()
          table.string('peerNonce', 64).nullable()
          table.string('peerIdentityKey', 130).nullable()
          table.boolean('isAuthenticated').notNullable()
          table.bigInteger('lastUpdate').notNullable()
          table.boolean('certificatesRequired').nullable()
          table.boolean('certificatesValidated').nullable()
          table.bigInteger('expiresAt').notNullable()
          table.index(['peerIdentityKey', 'lastUpdate'], 'idx_auth_sessions_identity_updated')
          table.index('expiresAt', 'idx_auth_sessions_expires')
        })
      },
      async down(knex) {
        await knex.schema.dropTable('auth_sessions')
      }
    }

    migrations[AUTH_MESSAGE_NONCE_MIGRATION] = {
      async up(knex) {
        await knex.schema.createTable('auth_message_nonces', table => {
          // Session nonces are 64 characters. Initial-request replay scopes
          // use `initial:` plus a 66-character compressed identity key.
          table.string('sessionNonce', 130).notNullable()
          table.string('messageNonce', 64).notNullable()
          table.bigInteger('expiresAt').notNullable()
          table.primary(['sessionNonce', 'messageNonce'])
          table.index('expiresAt', 'idx_auth_message_nonces_expires')
        })
      },
      async down(knex) {
        await knex.schema.dropTable('auth_message_nonces')
      }
    }

    migrations[PAYMENT_REPLAY_MIGRATION] = {
      async up(knex) {
        await knex.schema.createTable('payment_replays', table => {
          table.string('transactionId', 64).primary()
          table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now())
          table.timestamp('expiresAt').nullable()
          table.index('expiresAt', 'idx_payment_replays_expires')
        })
      },
      async down(knex) {
        await knex.schema.dropTable('payment_replays')
      }
    }

    migrations[MONITOR_CREATED_AT_INDEX_MIGRATION] = {
      async up(knex) {
        await knex.schema.alterTable('monitor_events', table => {
          table.index('created_at', 'idx_monitor_events_created_at')
        })
      },
      async down(knex) {
        await knex.schema.alterTable('monitor_events', table => {
          table.dropIndex('created_at', 'idx_monitor_events_created_at')
        })
      }
    }

    migrations[CREATE_ACTION_FUNDING_INDEX_MIGRATION] = {
      async up(knex) {
        await knex.schema.alterTable('outputs', table => {
          table.index(
            ['userId', 'basketId', 'spendable', 'spentBy', 'satoshis', 'outputId'],
            'idx_outputs_funding_selection'
          )
        })
      },
      async down(knex) {
        await knex.schema.alterTable('outputs', table => {
          table.dropIndex(
            ['userId', 'basketId', 'spendable', 'spentBy', 'satoshis', 'outputId'],
            'idx_outputs_funding_selection'
          )
        })
      }
    }

    migrations[MANAGED_CHANGE_POLICY_MIGRATION] = {
      async up(knex) {
        // Only the exact historical defaults identify an untouched basket.
        // Operator-selected non-default values remain authoritative.
        // SQLite sync predicates compare ISO timestamp text, while MySQL uses
        // native timestamp values. Preserve that provider-specific contract so
        // the migrated row remains visible to incremental sync immediately.
        const updatedAt = (await determineDBType(knex)) === 'SQLite' ? new Date().toISOString() : knex.fn.now(3)
        await knex('output_baskets')
          .where({
            name: 'default',
            numberOfDesiredUTXOs: DEFAULT_MANAGED_CHANGE_TARGET_UTXOS,
            minimumDesiredUTXOValue: LEGACY_MANAGED_CHANGE_MINIMUM_SATOSHIS
          })
          .update({
            minimumDesiredUTXOValue: DEFAULT_MANAGED_CHANGE_MINIMUM_SATOSHIS,
            updated_at: updatedAt
          })
      },
      async down() {
        // Intentionally irreversible. Restoring 32-satoshi liquidity units on
        // rollback would actively re-fragment wallets that already migrated.
      }
    }

    migrations[WALLET_SYNC_SOURCE_INDEX_MIGRATION] = {
      async up(knex) {
        await knex.schema.alterTable('transactions', table => {
          table.index(['userId', 'provenTxId'], 'idx_transactions_user_proven_tx')
          table.index(['userId', 'txid'], 'idx_transactions_user_txid')
        })
      },
      async down(knex) {
        // MySQL may discard the automatically-created userId index after one
        // of these wider indexes becomes able to support the foreign key.
        // Restore it before removing both migration-owned indexes.
        if ((await determineDBType(knex)) === 'MySQL') {
          const result = await knex.raw('SHOW INDEX FROM ?? WHERE Key_name = ?', [
            'transactions',
            'transactions_userid_foreign'
          ])
          const indexes = result[0] as unknown[]
          if (indexes.length === 0) {
            await knex.schema.alterTable('transactions', table => {
              table.index(['userId'], 'transactions_userid_foreign')
            })
          }
        }
        await knex.schema.alterTable('transactions', table => {
          table.dropIndex(['userId', 'provenTxId'], 'idx_transactions_user_proven_tx')
          table.dropIndex(['userId', 'txid'], 'idx_transactions_user_txid')
        })
      }
    }

    migrations[BRC177_NO_SEND_EXPIRY_MIGRATION] = {
      async up(knex) {
        await knex.schema.alterTable('transactions', table => {
          table.string('noSendExpiryMode', 16).nullable()
          table.bigInteger('noSendExpiryValue').unsigned().nullable()
          table.bigInteger('noSendExpiryDeadline').unsigned().nullable()
          table.string('noSendExpiryState', 24).nullable()
          table.string('noSendExpiryAnchorTxid', 64).nullable()
          table.integer('noSendExpiryAnchorVout').unsigned().nullable()
          table.bigInteger('noSendExpiryReleasedAt').unsigned().nullable()
          table.bigInteger('noSendExpiryObservedAt').unsigned().nullable()
          table.string('noSendExpiryReclaimTxid', 64).nullable()
          table.binary('noSendExpiryReclaimRawTx').nullable()
          table.string('noSendExpiryReclaimDerivationPrefix', 32).nullable()
          table.string('noSendExpiryReclaimDerivationSuffix', 32).nullable()
          table.bigInteger('noSendExpiryReclaimSatoshis').unsigned().nullable()
          table.index(['noSendExpiryState', 'noSendExpiryDeadline'], 'idx_transactions_nosend_expiry')
          table.index(['userId', 'noSendExpiryReclaimTxid'], 'idx_transactions_nosend_reclaim')
        })
        if ((await determineDBType(knex)) === 'MySQL') {
          await knex.raw('ALTER TABLE transactions MODIFY COLUMN noSendExpiryReclaimRawTx LONGBLOB')
        }
      },
      async down(knex) {
        await knex.schema.alterTable('transactions', table => {
          table.dropIndex(['noSendExpiryState', 'noSendExpiryDeadline'], 'idx_transactions_nosend_expiry')
          table.dropIndex(['userId', 'noSendExpiryReclaimTxid'], 'idx_transactions_nosend_reclaim')
          table.dropColumns(
            'noSendExpiryMode',
            'noSendExpiryValue',
            'noSendExpiryDeadline',
            'noSendExpiryState',
            'noSendExpiryAnchorTxid',
            'noSendExpiryAnchorVout',
            'noSendExpiryReleasedAt',
            'noSendExpiryObservedAt',
            'noSendExpiryReclaimTxid',
            'noSendExpiryReclaimRawTx',
            'noSendExpiryReclaimDerivationPrefix',
            'noSendExpiryReclaimDerivationSuffix',
            'noSendExpiryReclaimSatoshis'
          )
        })
      }
    }

    migrations[PREPARED_BEEF_MIGRATION] = {
      async up(knex) {
        const dbtype = await determineDBType(knex)
        await knex.schema.createTable('prepared_beef_metadata', table => {
          table.integer('preparedBeefMetadataId').unsigned().primary()
          table.integer('proofEpoch').unsigned().notNullable()
        })
        await knex('prepared_beef_metadata').insert({ preparedBeefMetadataId: 1, proofEpoch: 0 })
        await knex.schema.createTable('prepared_beefs', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('preparedBeefId').notNullable()
          table.integer('userId').unsigned().references('userId').inTable('users').notNullable()
          table.string('rootTxid', 64).notNullable()
          table.binary('beef').notNullable()
          table.string('checksum', 64).notNullable()
          table.integer('formatVersion').unsigned().notNullable()
          table.string('state', 16).notNullable()
          table.integer('txCount').unsigned().notNullable()
          table.integer('bumpCount').unsigned().notNullable()
          table.integer('byteLength').unsigned().notNullable()
          table.unique(['userId', 'rootTxid'])
          table.index(['state', 'formatVersion'], 'idx_prepared_beefs_state_version')
        })
        if (dbtype === 'MySQL') {
          await knex.raw('ALTER TABLE prepared_beefs MODIFY COLUMN beef LONGBLOB NOT NULL')
        }
      },
      async down(knex) {
        await knex.schema.dropTable('prepared_beefs')
        await knex.schema.dropTable('prepared_beef_metadata')
      }
    }

    migrations['2026-07-15-001 add action batch reservations and blobs'] = {
      async up(knex) {
        const dbtype = await determineDBType(knex)
        await knex.schema.createTable('action_batches', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('actionBatchId').notNullable()
          table.integer('userId').unsigned().references('userId').inTable('users').notNullable()
          table.string('batchId', 64).notNullable()
          table.string('status', 16).notNullable()
          table.dateTime('expiresAt').notNullable()
          table.dateTime('hardExpiresAt').notNullable()
          table.string('manifestDigest', 64).nullable()
          table.text('uploadDigests', 'longtext').nullable()
          table.text('result', 'longtext').nullable()
          table.unique(['userId', 'batchId'])
          table.index(['userId', 'status'])
          table.index('expiresAt')
        })
        await knex.schema.createTable('action_batch_outputs', table => {
          addTimeStamps(knex, table, dbtype)
          table.integer('actionBatchId').unsigned().references('actionBatchId').inTable('action_batches').notNullable()
          table.integer('outputId').unsigned().references('outputId').inTable('outputs').notNullable().unique()
          table.primary(['actionBatchId', 'outputId'])
          table.index('actionBatchId')
        })
        await knex.schema.createTable('action_batch_blobs', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('actionBatchBlobId').notNullable()
          table.integer('actionBatchId').unsigned().references('actionBatchId').inTable('action_batches').notNullable()
          table.string('digest', 64).notNullable()
          table.binary('bytes').notNullable()
          table.unique(['actionBatchId', 'digest'])
          table.index('actionBatchId')
        })
        if (dbtype === 'MySQL') {
          await knex.raw('ALTER TABLE action_batch_blobs MODIFY COLUMN bytes LONGBLOB')
        }
      },
      async down(knex) {
        await knex.schema.dropTable('action_batch_blobs')
        await knex.schema.dropTable('action_batch_outputs')
        await knex.schema.dropTable('action_batches')
      }
    }

    migrations['2026-07-26-001 retain prepared action batch manifests'] = {
      async up(knex) {
        await knex.schema.alterTable('action_batches', table => {
          table.text('manifest', 'longtext').nullable()
        })
      },
      async down(knex) {
        await knex.schema.alterTable('action_batches', table => {
          table.dropColumn('manifest')
        })
      }
    }

    migrations['2026-04-30-001 add wasBroadcast and rebroadcastAttempts to proven_tx_reqs'] = {
      async up(knex) {
        await knex.schema.alterTable('proven_tx_reqs', table => {
          table.boolean('wasBroadcast').notNullable().defaultTo(false)
          table.integer('rebroadcastAttempts').unsigned().notNullable().defaultTo(0)
        })
        await knex('proven_tx_reqs')
          .whereIn('status', ['unmined', 'callback', 'unconfirmed', 'completed'])
          .update({ wasBroadcast: true })
      },
      async down(knex) {
        await knex.schema.alterTable('proven_tx_reqs', table => {
          table.dropColumn('rebroadcastAttempts')
          table.dropColumn('wasBroadcast')
        })
      }
    }

    migrations['2025-10-13-001 add outputs spendable index'] = {
      async up(knex) {
        await knex.schema.alterTable('outputs', table => {
          table.index('spendable')
        })
      },
      async down(knex) {
        await knex.schema.alterTable('outputs', table => {
          table.dropIndex('spendable')
        })
      }
    }

    migrations['2026-02-27-001 add listOutputs path indexes'] = {
      async up(knex) {
        await knex.schema.alterTable('outputs', table => {
          table.index(['userId', 'spendable', 'outputId'], 'idx_outputs_user_spendable_outputid')
          table.index(['userId', 'basketId', 'spendable', 'outputId'], 'idx_outputs_user_basket_spendable_outputid')
        })
        await knex.schema.alterTable('output_tags_map', table => {
          table.index(['outputId', 'isDeleted', 'outputTagId'], 'idx_output_tags_map_output_deleted_tag')
        })
        await knex.schema.alterTable('tx_labels_map', table => {
          table.index(['transactionId', 'isDeleted'], 'idx_tx_labels_map_tx_deleted')
        })
      },
      async down(knex) {
        // MySQL may discard the automatically-created userId index once one
        // of these wider indexes can support the foreign key. Recreate the
        // original index before removing both wider indexes.
        if ((await determineDBType(knex)) === 'MySQL') {
          const result = await knex.raw('SHOW INDEX FROM ?? WHERE Key_name = ?', ['outputs', 'outputs_userid_foreign'])
          const indexes = result[0] as unknown[]
          if (indexes.length === 0) {
            await knex.schema.alterTable('outputs', table => {
              table.index(['userId'], 'outputs_userid_foreign')
            })
          }
        }
        await knex.schema.alterTable('tx_labels_map', table => {
          table.dropIndex(['transactionId', 'isDeleted'], 'idx_tx_labels_map_tx_deleted')
        })
        await knex.schema.alterTable('output_tags_map', table => {
          table.dropIndex(['outputId', 'isDeleted', 'outputTagId'], 'idx_output_tags_map_output_deleted_tag')
        })
        await knex.schema.alterTable('outputs', table => {
          table.dropIndex(['userId', 'basketId', 'spendable', 'outputId'], 'idx_outputs_user_basket_spendable_outputid')
          table.dropIndex(['userId', 'spendable', 'outputId'], 'idx_outputs_user_spendable_outputid')
        })
      }
    }

    migrations['2026-02-27-002 add createAction path indexes'] = {
      async up(knex) {
        await knex.schema.alterTable('outputs', table => {
          table.index(['userId', 'basketId', 'spendable', 'satoshis'], 'idx_outputs_user_basket_spendable_satoshis')
          table.index(['spentBy'], 'idx_outputs_spentby')
        })
      },
      async down(knex) {
        // MySQL may discard the automatically-created index that supports the
        // spentBy foreign key after this migration adds an equivalent named
        // index. Restore the original support index before removing ours so a
        // complete rollback remains possible.
        if ((await determineDBType(knex)) === 'MySQL') {
          const result = await knex.raw('SHOW INDEX FROM ?? WHERE Key_name = ?', ['outputs', 'outputs_spentby_foreign'])
          const indexes = result[0] as unknown[]
          if (indexes.length === 0) {
            await knex.schema.alterTable('outputs', table => {
              table.index(['spentBy'], 'outputs_spentby_foreign')
            })
          }
        }
        await knex.schema.alterTable('outputs', table => {
          table.dropIndex(['spentBy'], 'idx_outputs_spentby')
          table.dropIndex(['userId', 'basketId', 'spendable', 'satoshis'], 'idx_outputs_user_basket_spendable_satoshis')
        })
      }
    }

    migrations['2025-10-18-002 add proven_tx_reqs txid index'] = {
      async up(knex) {
        await knex.schema.alterTable('proven_tx_reqs', table => {
          table.index('txid')
        })
      },
      async down(knex) {
        await knex.schema.alterTable('proven_tx_reqs', table => {
          table.dropIndex('txid')
        })
      }
    }

    migrations['2025-10-18-001 add transactions txid index'] = {
      async up(knex) {
        await knex.schema.alterTable('transactions', table => {
          table.index('txid')
        })
      },
      async down(knex) {
        await knex.schema.alterTable('transactions', table => {
          table.dropIndex('txid')
        })
      }
    }

    migrations['2025-09-06-001 add proven txs blockHash index'] = {
      async up(knex) {
        await knex.schema.alterTable('proven_txs', table => {
          table.index('blockHash')
        })
      },
      async down(knex) {
        await knex.schema.alterTable('proven_txs', table => {
          table.dropIndex('blockHash')
        })
      }
    }

    migrations['2025-05-13-001 add monitor events event index'] = {
      async up(knex) {
        await knex.schema.alterTable('monitor_events', table => {
          table.index('event')
        })
      },
      async down(knex) {
        await knex.schema.alterTable('monitor_events', table => {
          table.dropIndex('event')
        })
      }
    }

    migrations['2025-03-03-001 descriptions to 2000'] = {
      async up(knex) {
        await knex.schema.alterTable('transactions', table => {
          table.string('description', 2048).alter()
        })
        await knex.schema.alterTable('outputs', table => {
          table.string('outputDescription', 2048).alter()
          table.string('spendingDescription', 2048).alter()
        })
      },
      async down(knex) {}
    }

    migrations['2025-03-01-001 reset req history'] = {
      async up(knex) {
        const storage = new StorageKnex({
          ...StorageKnex.defaultOptions(),
          chain: chain as Chain,
          knex
        })
        await storage.makeAvailable()
        await knex.raw("update proven_tx_reqs set history = '{}'")
      },
      async down(knex) {
        // No way back...
      }
    }

    migrations['2025-02-28-001 derivations to 200'] = {
      async up(knex) {
        await knex.schema.alterTable('outputs', table => {
          table.string('derivationPrefix', 200).alter()
          table.string('derivationSuffix', 200).alter()
        })
      },
      async down(knex) {
        await knex.schema.alterTable('outputs', table => {
          table.string('derivationPrefix', 32).alter()
          table.string('derivationSuffix', 32).alter()
        })
      }
    }

    migrations['2025-02-22-001 nonNULL activeStorage'] = {
      async up(knex) {
        const storage = new StorageKnex({
          ...StorageKnex.defaultOptions(),
          chain: chain as Chain,
          knex
        })
        const settings = await storage.makeAvailable()
        // ?? quotes identifiers: Postgres lowercases unquoted names, so camelCase columns must be quoted.
        await knex.raw('update users set ?? = ? where ?? is NULL', [
          'activeStorage',
          settings.storageIdentityKey,
          'activeStorage'
        ])
        await knex.schema.alterTable('users', table => {
          table.string('activeStorage').notNullable().alter()
        })
      },
      async down(knex) {
        await knex.schema.alterTable('users', table => {
          table.string('activeStorage').nullable().alter()
        })
      }
    }

    migrations['2025-01-21-001 add activeStorage to users'] = {
      async up(knex) {
        await knex.schema.alterTable('users', table => {
          table.string('activeStorage', 130).nullable().defaultTo(null)
        })
      },
      async down(knex) {
        await knex.schema.alterTable('users', table => {
          table.dropColumn('activeStorage')
        })
      }
    }

    migrations['2024-12-26-001 initial migration'] = {
      async up(knex) {
        const dbtype = await determineDBType(knex)

        await knex.schema.createTable('proven_txs', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('provenTxId').notNullable()
          table.string('txid', 64).notNullable().unique()
          table.integer('height').unsigned().notNullable()
          table.integer('index').unsigned().notNullable()
          table.binary('merklePath').notNullable()
          table.binary('rawTx').notNullable()
          table.string('blockHash', 64).notNullable()
          table.string('merkleRoot', 64).notNullable()
        })
        await knex.schema.createTable('proven_tx_reqs', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('provenTxReqId')
          table.integer('provenTxId').unsigned().references('provenTxId').inTable('proven_txs')
          table.string('status', 16).notNullable().defaultTo('unknown')
          table.integer('attempts').unsigned().defaultTo(0).notNullable()
          table.boolean('notified').notNullable().defaultTo(false)
          table.string('txid', 64).notNullable().unique()
          table.string('batch', 64).nullable()
          table.text('history', 'longtext').notNullable().defaultTo('{}')
          table.text('notify', 'longtext').notNullable().defaultTo('{}')
          table.binary('rawTx').notNullable()
          table.binary('inputBEEF')
          table.index('status')
          table.index('batch')
        })
        await knex.schema.createTable('users', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('userId')
          table.string('identityKey', 130).notNullable().unique()
        })
        await knex.schema.createTable('certificates', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('certificateId')
          table.integer('userId').unsigned().references('userId').inTable('users').notNullable()
          table.string('serialNumber', 100).notNullable()
          table.string('type', 100).notNullable()
          table.string('certifier', 100).notNullable()
          table.string('subject', 100).notNullable()
          table.string('verifier', 100).nullable()
          table.string('revocationOutpoint', 100).notNullable()
          table.string('signature', 255).notNullable()
          table.boolean('isDeleted').notNullable().defaultTo(false)
          table.unique(['userId', 'type', 'certifier', 'serialNumber'])
        })
        await knex.schema.createTable('certificate_fields', table => {
          addTimeStamps(knex, table, dbtype)
          table.integer('userId').unsigned().references('userId').inTable('users').notNullable()
          table.integer('certificateId').unsigned().references('certificateId').inTable('certificates').notNullable()
          table.string('fieldName', 100).notNullable()
          table.string('fieldValue').notNullable()
          table.string('masterKey', 255).defaultTo('').notNullable()
          table.unique(['fieldName', 'certificateId'])
        })
        await knex.schema.createTable('output_baskets', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('basketId')
          table.integer('userId').unsigned().references('userId').inTable('users').notNullable()
          table.string('name', 300).notNullable()
          table.integer('numberOfDesiredUTXOs', 6).defaultTo(DEFAULT_MANAGED_CHANGE_TARGET_UTXOS).notNullable()
          table.integer('minimumDesiredUTXOValue', 15).defaultTo(DEFAULT_MANAGED_CHANGE_MINIMUM_SATOSHIS).notNullable()
          table.boolean('isDeleted').notNullable().defaultTo(false)
          table.unique(['name', 'userId'])
        })
        await knex.schema.createTable('transactions', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('transactionId')
          table.integer('userId').unsigned().references('userId').inTable('users').notNullable()
          table.integer('provenTxId').unsigned().references('provenTxId').inTable('proven_txs')
          table.string('status', 64).notNullable()
          table.string('reference', 64).notNullable().unique()
          table.boolean('isOutgoing').notNullable()
          table.bigint('satoshis').defaultTo(0).notNullable()
          table.integer('version').unsigned().nullable()
          table.integer('lockTime').unsigned().nullable()
          table.string('description', 500).notNullable()
          table.string('txid', 64)
          table.binary('inputBEEF')
          table.binary('rawTx')
          table.index('status')
        })
        await knex.schema.createTable('commissions', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('commissionId')
          table.integer('userId').unsigned().references('userId').inTable('users').notNullable()
          table
            .integer('transactionId')
            .unsigned()
            .references('transactionId')
            .inTable('transactions')
            .notNullable()
            .unique()
          table.integer('satoshis', 15).notNullable()
          table.string('keyOffset', 130).notNullable()
          table.boolean('isRedeemed').defaultTo(false).notNullable()
          table.binary('lockingScript').notNullable()
          table.index('transactionId')
        })
        await knex.schema.createTable('outputs', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('outputId')
          table.integer('userId').unsigned().references('userId').inTable('users').notNullable()
          table.integer('transactionId').unsigned().references('transactionId').inTable('transactions').notNullable()
          table.integer('basketId').unsigned().references('basketId').inTable('output_baskets')
          table.boolean('spendable').defaultTo(false).notNullable()
          table.boolean('change').defaultTo(false).notNullable()
          table.integer('vout', 10).notNullable()
          table.bigint('satoshis').notNullable()
          table.string('providedBy', 130).notNullable()
          table.string('purpose', 20).notNullable()
          table.string('type', 50).notNullable()
          table.string('outputDescription', 300) // allow extra room for encryption and imports
          table.string('txid', 64)
          table.string('senderIdentityKey', 130)
          table.string('derivationPrefix', 32)
          table.string('derivationSuffix', 32)
          table.string('customInstructions', 2500)
          table.integer('spentBy').unsigned().references('transactionId').inTable('transactions')
          table.integer('sequenceNumber').unsigned().nullable()
          table.string('spendingDescription')
          table.bigint('scriptLength').unsigned().nullable()
          table.bigint('scriptOffset').unsigned().nullable()
          table.binary('lockingScript')
          table.unique(['transactionId', 'vout', 'userId'])
        })
        await knex.schema.createTable('output_tags', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('outputTagId')
          table.integer('userId').unsigned().references('userId').inTable('users').notNullable()
          table.string('tag', 150).notNullable()
          table.boolean('isDeleted').notNullable().defaultTo(false)
          table.unique(['tag', 'userId'])
        })
        await knex.schema.createTable('output_tags_map', table => {
          addTimeStamps(knex, table, dbtype)
          table.integer('outputTagId').unsigned().references('outputTagId').inTable('output_tags').notNullable()
          table.integer('outputId').unsigned().references('outputId').inTable('outputs').notNullable()
          table.boolean('isDeleted').notNullable().defaultTo(false)
          table.unique(['outputTagId', 'outputId'])
          table.index('outputId')
        })
        await knex.schema.createTable('tx_labels', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('txLabelId')
          table.integer('userId').unsigned().references('userId').inTable('users').notNullable()
          table.string('label', 300).notNullable()
          table.boolean('isDeleted').notNullable().defaultTo(false)
          table.unique(['label', 'userId'])
        })
        await knex.schema.createTable('tx_labels_map', table => {
          addTimeStamps(knex, table, dbtype)
          table.integer('txLabelId').unsigned().references('txLabelId').inTable('tx_labels').notNullable()
          table.integer('transactionId').unsigned().references('transactionId').inTable('transactions').notNullable()
          table.boolean('isDeleted').notNullable().defaultTo(false)
          table.unique(['txLabelId', 'transactionId'])
          table.index('transactionId')
        })
        await knex.schema.createTable('monitor_events', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('id')
          table.string('event', 64).notNullable()
          table.text('details', 'longtext').nullable()
        })
        await knex.schema.createTable('settings', table => {
          addTimeStamps(knex, table, dbtype)
          table.string('storageIdentityKey', 130).notNullable()
          table.string('storageName', 128).notNullable()
          table.string('chain', 10).notNullable()
          table.string('dbtype', 10).notNullable()
          table.integer('maxOutputScript', 15).notNullable()
        })
        await knex.schema.createTable('sync_states', table => {
          addTimeStamps(knex, table, dbtype)
          table.increments('syncStateId')
          table.integer('userId').unsigned().notNullable().references('userId').inTable('users')
          table.string('storageIdentityKey', 130).notNullable().defaultTo('')
          table.string('storageName').notNullable()
          table.string('status').notNullable().defaultTo('unknown')
          table.boolean('init').notNullable().defaultTo(false)
          table.string('refNum', 100).notNullable().unique()
          table.text('syncMap', 'longtext').notNullable()
          table.dateTime('when')
          table.bigint('satoshis')
          table.text('errorLocal', 'longtext')
          table.text('errorOther', 'longtext')
          table.index('status')
          table.index('refNum')
        })

        if (dbtype === 'MySQL') {
          await knex.raw('ALTER TABLE proven_tx_reqs MODIFY COLUMN rawTx LONGBLOB')
          await knex.raw('ALTER TABLE proven_tx_reqs MODIFY COLUMN inputBEEF LONGBLOB')
          await knex.raw('ALTER TABLE proven_txs MODIFY COLUMN rawTx LONGBLOB')
          await knex.raw('ALTER TABLE transactions MODIFY COLUMN rawTx LONGBLOB')
          await knex.raw('ALTER TABLE transactions MODIFY COLUMN inputBEEF LONGBLOB')
          await knex.raw('ALTER TABLE outputs MODIFY COLUMN lockingScript LONGBLOB')
        } else if (dbtype !== 'Postgres') {
          // Postgres bytea is unbounded; there is nothing to widen.
          await knex.schema.alterTable('proven_tx_reqs', table => {
            table.binary('rawTx', 10000000).alter()
            table.binary('beef', 10000000).alter()
          })
          await knex.schema.alterTable('outputs', table => {
            table.binary('lockingScript', 10000000).alter()
          })
          await knex.schema.alterTable('proven_txs', table => {
            table.binary('rawTx', 10000000).alter()
          })
          await knex.schema.alterTable('transactions', table => {
            table.binary('rawTx', 10000000).alter()
            table.binary('beef', 10000000).alter()
          })
        }

        await knex('settings').insert({
          storageIdentityKey,
          storageName,
          chain,
          dbtype,
          maxOutputScript: maxOutputScriptLength
        })
      },
      async down(knex) {
        await knex.schema.dropTable('sync_states')
        await knex.schema.dropTable('settings')
        await knex.schema.dropTable('monitor_events')
        await knex.schema.dropTable('certificate_fields')
        await knex.schema.dropTable('certificates')
        await knex.schema.dropTable('commissions')
        await knex.schema.dropTable('output_tags_map')
        await knex.schema.dropTable('output_tags')
        await knex.schema.dropTable('outputs')
        await knex.schema.dropTable('output_baskets')
        await knex.schema.dropTable('tx_labels_map')
        await knex.schema.dropTable('tx_labels')
        await knex.schema.dropTable('transactions')
        await knex.schema.dropTable('users')
        await knex.schema.dropTable('proven_tx_reqs')
        await knex.schema.dropTable('proven_txs')
      }
    }
    migrations[MONITOR_STATE_MIGRATION] = {
      async up(knex) {
        if (!(await knex.schema.hasTable('monitor_confirmed_spends'))) {
          await knex.schema.createTable('monitor_confirmed_spends', table => {
            table.integer('outputId').unsigned().primary().references('outputId').inTable('outputs').onDelete('CASCADE')
            table.text('details').notNullable()
          })
        }
        // MySQL can commit DDL independently. Publish the checkpoint table
        // last so a partial migration never enables the new spend writer.
        if (!(await knex.schema.hasTable('monitor_checkpoints'))) {
          await knex.schema.createTable('monitor_checkpoints', table => {
            table.string('name', 64).primary()
            table.text('details').notNullable()
            table.bigInteger('updatedAt').notNullable()
          })
        }
      },
      async down(knex) {
        const spendState =
          (await knex.schema.hasTable('monitor_confirmed_spends')) &&
          (await knex('monitor_confirmed_spends').first('outputId')) != null
        const checkpointState =
          (await knex.schema.hasTable('monitor_checkpoints')) &&
          (await knex('monitor_checkpoints').first('name')) != null
        if (spendState || checkpointState)
          throw new Error('Cannot discard durable monitor state. Retain these tables for an application rollback.')
        await dropMonitorStateForDataDeletion(knex)
      }
    }

    return migrations
  }
}

export const MONITOR_STATE_MIGRATION = '2026-11-19-001 durable wallet monitor state'

/** @internal Also removes a partial MySQL migration during explicit full erasure. */
export async function dropMonitorStateForDataDeletion(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('monitor_checkpoints')
  await knex.schema.dropTableIfExists('monitor_confirmed_spends')
}

/**
 * @returns true when `tableName` already has an index named `indexName`.
 */
async function hasIndex(knex: Knex, dbtype: DBType, tableName: string, indexName: string): Promise<boolean> {
  if (dbtype === 'MySQL') {
    const [rows] = (await knex.raw('SHOW INDEX FROM ?? WHERE Key_name = ?', [tableName, indexName])) as [unknown[]]
    return rows.length > 0
  }
  if (dbtype === 'Postgres') {
    const r = await knex.raw(
      'SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND tablename = ? AND indexname = ?',
      [tableName, indexName]
    )
    return (r.rows as unknown[]).length > 0
  }
  const rows = await knex('sqlite_master').where({ type: 'index', tbl_name: tableName, name: indexName })
  return rows.length > 0
}

/**
 * @param knex
 * @returns {DBType} connected database engine variant
 */
export async function determineDBType(knex: Knex<any, any[]>): Promise<DBType> {
  // The MySQL probe below is not valid Postgres SQL, and a failed statement
  // would abort the surrounding migration transaction.
  if (knex.client?.dialect === 'postgresql') return 'Postgres'
  try {
    const q = `SELECT 
  CASE 
      WHEN (SELECT VERSION() LIKE '%MariaDB%') = 1 THEN 'Unknown'
      WHEN (SELECT VERSION()) IS NOT NULL THEN 'MySQL'
      ELSE 'Unknown'
  END AS database_type;`
    let r = await knex.raw(q)
    if (!r[0].database_type) r = r[0]
    if (r.rows) r = r.rows
    const dbtype: 'SQLite' | 'MySQL' | 'Unknown' = r[0].database_type
    if (dbtype === 'Unknown') throw new WERR_NOT_IMPLEMENTED('Attempting to create database on unsuported engine.')
    return dbtype
  } catch (error_: unknown) {
    const e = WalletError.fromUnknown(error_)
    // Check for SQLite errors from both node-sqlite3 (SQLITE_ERROR) and better-sqlite3 (SqliteError)
    if (e.code === 'SQLITE_ERROR' || e.code === 'SqliteError') return 'SQLite'
    throw new WERR_NOT_IMPLEMENTED('Attempting to create database on unsuported engine.')
  }
}
