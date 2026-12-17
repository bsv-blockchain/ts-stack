import { _tu } from '../utils/TestUtilsWalletStorage'
import {
  AUTH_SESSION_MIGRATION,
  BRC177_NO_SEND_EXPIRY_MIGRATION,
  CREATE_ACTION_FUNDING_INDEX_MIGRATION,
  KnexMigrations,
  MANAGED_CHANGE_POLICY_MIGRATION,
  MONITOR_CREATED_AT_INDEX_MIGRATION,
  StorageKnex,
  WALLET_SYNC_PAGING_INDEX_MIGRATION,
  WALLET_SYNC_SOURCE_INDEX_MIGRATION,
  wait
} from '../../src/index.all'
import { Knex } from 'knex'

describe('KnexMigrations tests', () => {
  jest.setTimeout(99999999)

  const knexs: Knex[] = []
  const env = _tu.getEnvFlags('test')

  beforeAll(async () => {
    const localSQLiteFile = await _tu.newTmpFile('migratetest.sqlite', true, false, false)
    const knexSQLite = _tu.createLocalSQLite(localSQLiteFile)
    knexs.push(knexSQLite)

    if (env.runMySQL) {
      const knexMySQL = _tu.createLocalMySQL(process.env.MYSQL_MIGRATION_TEST_DATABASE ?? 'migratetest')
      knexs.push(knexMySQL)
    }

    if (env.runPostgres) {
      knexs.push(await _tu.createLocalPostgres('migratetest'))
    }
  })

  afterAll(async () => {
    for (const knex of knexs) {
      await knex.destroy()
    }
  })

  let done0 = false
  const waitFor0 = async () => {
    while (!done0) await wait(100)
  }
  let done1 = false
  const waitFor1 = async () => {
    while (!done1) await wait(100)
  }

  test('0 migragte down', async () => {
    for (const knex of knexs) {
      const config = {
        migrationSource: new KnexMigrations('test', '0 migration test', '1'.repeat(64), 1000)
      }
      const count = Object.keys(config.migrationSource.migrations).length
      for (let i = 0; i < count; i++) {
        if ((await knex.migrate.currentVersion(config)) === 'none') break
        const r = await knex.migrate.down(config)
        expect(r).toBeTruthy()
      }
      expect(await knex.migrate.currentVersion(config)).toBe('none')
    }
    done0 = true
  })

  test('1 migragte to latest', async () => {
    await waitFor0()
    for (const knex of knexs) {
      const config = {
        migrationSource: new KnexMigrations('test', '0 migration test', '1'.repeat(64), 1000)
      }
      const latest = await KnexMigrations.latestMigration()
      await knex.migrate.latest(config)
      const version = await knex.migrate.currentVersion(config)

      expect(version).toBe(latest.split('_')[0])
    }
    done1 = true
  })

  test('2 getSettings', async () => {
    await waitFor1()
    for (const knex of knexs) {
      const storage = new StorageKnex({
        ...StorageKnex.defaultOptions(),
        chain: 'test',
        knex
      })
      await storage.makeAvailable()
      const r = await storage.getSettings()
      expect(r.created_at).toBeInstanceOf(Date)
      expect(r.updated_at).toBeInstanceOf(Date)
      expect(r.chain).toBe('test')
      expect(r.maxOutputScript).toBe(1000)
    }
  })

  test('3 backfills wasBroadcast for live ProvenTxReq statuses', async () => {
    const localSQLiteFile = await _tu.newTmpFile('migratebackfilltest.sqlite', false, false, false)
    const knex = _tu.createLocalSQLite(localSQLiteFile)

    try {
      await knex.schema.createTable('proven_tx_reqs', table => {
        table.increments('provenTxReqId')
        table.string('status', 16).notNullable()
      })
      await knex('proven_tx_reqs').insert([
        { status: 'unmined' },
        { status: 'callback' },
        { status: 'unconfirmed' },
        { status: 'completed' },
        { status: 'sending' },
        { status: 'invalid' }
      ])

      const source = new KnexMigrations('test', 'backfill migration test', '1'.repeat(64), 1000)
      const migration = await source.getMigration(
        '2026-04-30-001 add wasBroadcast and rebroadcastAttempts to proven_tx_reqs'
      )
      await migration.up(knex)

      const rows = await knex('proven_tx_reqs').select('status', 'wasBroadcast', 'rebroadcastAttempts')
      const byStatus = Object.fromEntries(rows.map(row => [row.status, row]))

      for (const status of ['unmined', 'callback', 'unconfirmed', 'completed']) {
        expect(Boolean(byStatus[status].wasBroadcast)).toBe(true)
        expect(byStatus[status].rebroadcastAttempts).toBe(0)
      }
      for (const status of ['sending', 'invalid']) {
        expect(Boolean(byStatus[status].wasBroadcast)).toBe(false)
        expect(byStatus[status].rebroadcastAttempts).toBe(0)
      }
    } finally {
      await knex.destroy()
    }
  })

  test('4 creates shared sessions and the monitor checkpoint index', async () => {
    const localSQLiteFile = await _tu.newTmpFile('migratesessions.sqlite', false, false, false)
    const knex = _tu.createLocalSQLite(localSQLiteFile)

    try {
      await knex.schema.createTable('monitor_events', table => {
        table.increments('id')
        table.string('event', 64).notNullable()
        table.timestamp('created_at').notNullable()
      })

      const source = new KnexMigrations('test', 'session migration test', '1'.repeat(64), 1000)
      const authMigration = await source.getMigration(AUTH_SESSION_MIGRATION)
      const monitorMigration = await source.getMigration(MONITOR_CREATED_AT_INDEX_MIGRATION)
      await authMigration.up(knex)
      await monitorMigration.up(knex)

      await expect(knex.schema.hasTable('auth_sessions')).resolves.toBe(true)
      const indexes = await knex('sqlite_master')
        .where({ type: 'index' })
        .whereIn('name', [
          'idx_auth_sessions_identity_updated',
          'idx_auth_sessions_expires',
          'idx_monitor_events_created_at'
        ])
        .pluck('name')
      expect(indexes.sort()).toEqual([
        'idx_auth_sessions_expires',
        'idx_auth_sessions_identity_updated',
        'idx_monitor_events_created_at'
      ])

      await monitorMigration.down?.(knex)
      await authMigration.down?.(knex)
      await expect(knex.schema.hasTable('auth_sessions')).resolves.toBe(false)
    } finally {
      await knex.destroy()
    }
  })

  test('5 creates and uses the createAction funding selection index', async () => {
    const localSQLiteFile = await _tu.newTmpFile('migratefundingindex.sqlite', false, false, false)
    const knex = _tu.createLocalSQLite(localSQLiteFile)

    try {
      await knex.schema.createTable('outputs', table => {
        table.increments('outputId')
        table.integer('userId').notNullable()
        table.integer('basketId').notNullable()
        table.boolean('spendable').notNullable()
        table.integer('spentBy').nullable()
        table.bigInteger('satoshis').notNullable()
      })
      const source = new KnexMigrations('test', 'funding index test', '1'.repeat(64), 1000)
      const migration = await source.getMigration(CREATE_ACTION_FUNDING_INDEX_MIGRATION)
      await migration.up(knex)

      await expect(
        knex('sqlite_master').where({ type: 'index', name: 'idx_outputs_funding_selection' }).first()
      ).resolves.toBeDefined()
      const plan = (await knex.raw(
        'EXPLAIN QUERY PLAN SELECT outputId FROM outputs ' +
          'WHERE userId = ? AND basketId = ? AND spendable = ? AND spentBy IS NULL',
        [1, 1, true]
      )) as Array<{ detail: string }>
      expect(plan.some(step => step.detail.includes('idx_outputs_funding_selection'))).toBe(true)

      await migration.down?.(knex)
      await expect(
        knex('sqlite_master').where({ type: 'index', name: 'idx_outputs_funding_selection' }).first()
      ).resolves.toBeUndefined()
    } finally {
      await knex.destroy()
    }
  })

  test('5a creates and uses the wallet sync source indexes', async () => {
    const localSQLiteFile = await _tu.newTmpFile('migratesyncindexes.sqlite', false, false, false)
    const knex = _tu.createLocalSQLite(localSQLiteFile)

    try {
      await knex.schema.createTable('proven_txs', table => {
        table.increments('provenTxId')
      })
      await knex.schema.createTable('transactions', table => {
        table.increments('transactionId')
        table.integer('userId').notNullable()
        table.integer('provenTxId').nullable()
        table.string('txid', 64).nullable()
      })
      const source = new KnexMigrations('test', 'wallet sync index test', '1'.repeat(64), 1000)
      const migration = await source.getMigration(WALLET_SYNC_SOURCE_INDEX_MIGRATION)
      await migration.up(knex)

      const indexes = await knex('sqlite_master')
        .where({ type: 'index' })
        .whereIn('name', ['idx_transactions_user_proven_tx', 'idx_transactions_user_txid'])
        .pluck('name')
      expect(indexes.sort()).toEqual(['idx_transactions_user_proven_tx', 'idx_transactions_user_txid'])

      const provenPlan = (await knex.raw(
        'EXPLAIN QUERY PLAN SELECT * FROM proven_txs WHERE EXISTS (' +
          'SELECT * FROM transactions WHERE proven_txs.provenTxId = transactions.provenTxId AND transactions.userId = ?)',
        [1]
      )) as Array<{ detail: string }>
      expect(provenPlan.some(step => step.detail.includes('idx_transactions_user_proven_tx'))).toBe(true)

      const requestPlan = (await knex.raw(
        'EXPLAIN QUERY PLAN SELECT * FROM transactions WHERE userId = ? AND txid = ?',
        [1, '00'.repeat(32)]
      )) as Array<{ detail: string }>
      expect(requestPlan.some(step => step.detail.includes('idx_transactions_user_txid'))).toBe(true)

      await migration.down?.(knex)
      const indexesAfterDown = await knex('sqlite_master')
        .where({ type: 'index' })
        .whereIn('name', ['idx_transactions_user_proven_tx', 'idx_transactions_user_txid'])
        .pluck('name')
      expect(indexesAfterDown).toEqual([])
    } finally {
      await knex.destroy()
    }
  })

  test('5aa MySQL uses the wallet sync source indexes', async () => {
    if (!env.runMySQL) return
    const knex = knexs.find(candidate => candidate.client.config.client === 'mysql2')
    if (knex == null) throw new Error('RUNMYSQL requires a MySQL knex connection')

    const [indexRows] = (await knex.raw(
      "SHOW INDEX FROM transactions WHERE Key_name IN ('idx_transactions_user_proven_tx', 'idx_transactions_user_txid')"
    )) as [Array<{ Key_name: string }>, unknown]
    expect([...new Set(indexRows.map(row => row.Key_name))].sort()).toEqual([
      'idx_transactions_user_proven_tx',
      'idx_transactions_user_txid'
    ])

    const [provenPlan] = (await knex.raw(
      'EXPLAIN SELECT * FROM transactions FORCE INDEX (idx_transactions_user_proven_tx) ' +
        'WHERE userId = ? AND provenTxId = ?',
      [1, 1]
    )) as [Array<{ key: string | null }>, unknown]
    expect(provenPlan.some(step => step.key === 'idx_transactions_user_proven_tx')).toBe(true)

    const [txidPlan] = (await knex.raw(
      'EXPLAIN SELECT * FROM transactions FORCE INDEX (idx_transactions_user_txid) WHERE userId = ? AND txid = ?',
      [1, '00'.repeat(32)]
    )) as [Array<{ key: string | null }>, unknown]
    expect(txidPlan.some(step => step.key === 'idx_transactions_user_txid')).toBe(true)
  })

  test('5ab creates the wallet sync paging indexes, survives a retry, and rolls back', async () => {
    const localSQLiteFile = await _tu.newTmpFile('migratesyncpaging.sqlite', false, false, false)
    const knex = _tu.createLocalSQLite(localSQLiteFile)
    const names = ['idx_outputs_user_outputid', 'idx_transactions_user_transactionid']
    const indexNames = async (): Promise<string[]> =>
      (await knex('sqlite_master').where({ type: 'index' }).whereIn('name', names).pluck('name')).sort()

    try {
      await knex.schema.createTable('transactions', table => {
        table.increments('transactionId')
        table.integer('userId').notNullable()
      })
      await knex.schema.createTable('outputs', table => {
        table.increments('outputId')
        table.integer('userId').notNullable()
      })
      const source = new KnexMigrations('test', 'wallet sync paging test', '1'.repeat(64), 1000)
      const migration = await source.getMigration(WALLET_SYNC_PAGING_INDEX_MIGRATION)

      await migration.up(knex)
      expect(await indexNames()).toEqual(names)
      // MySQL commits each CREATE INDEX separately, so a retry must skip existing indexes.
      await knex.schema.alterTable('outputs', table => {
        table.dropIndex(['userId', 'outputId'], 'idx_outputs_user_outputid')
      })
      await migration.up(knex)
      await migration.up(knex)
      expect(await indexNames()).toEqual(names)

      await migration.down?.(knex)
      expect(await indexNames()).toEqual([])
      // A second rollback is a no-op so a partial down can be retried.
      await migration.down?.(knex)
      expect(await indexNames()).toEqual([])
    } finally {
      await knex.destroy()
    }
  })

  test('5aba retries and rolls back the sync paging indexes on every migrated database', async () => {
    await waitFor1()
    const pagingIndexes = async (knex: Knex): Promise<string[]> => {
      const names = ['idx_outputs_user_outputid', 'idx_transactions_user_transactionid']
      const client = knex.client.config.client
      if (client === 'mysql2') {
        const [rows] = (await knex.raw(
          'SELECT DISTINCT INDEX_NAME AS name FROM information_schema.STATISTICS ' +
            'WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME IN (?, ?)',
          names
        )) as [Array<{ name: string }>, unknown]
        return rows.map(row => row.name).sort()
      }
      if (client === 'pg') {
        const r = await knex.raw(
          'SELECT indexname AS name FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN (?, ?)',
          names
        )
        return (r.rows as Array<{ name: string }>).map(row => row.name).sort()
      }
      return (await knex('sqlite_master').where({ type: 'index' }).whereIn('name', names).pluck('name')).sort()
    }
    const source = new KnexMigrations('test', 'wallet sync paging retry test', '1'.repeat(64), 1000)
    const migration = await source.getMigration(WALLET_SYNC_PAGING_INDEX_MIGRATION)

    for (const knex of knexs) {
      if (!['mysql2', 'pg'].includes(String(knex.client.config.client))) {
        // SQLite owns both indexes and the source bindings in one transaction.
        // A partial raw DDL change after that commit is schema tampering, not a
        // retryable migration state.
        await migration.down?.(knex)
        expect(await pagingIndexes(knex)).toEqual([])
        await migration.up(knex)
        await migration.up(knex)
        expect(await pagingIndexes(knex)).toEqual(['idx_outputs_user_outputid', 'idx_transactions_user_transactionid'])
        continue
      }
      // A partial earlier run: one index committed, the other missing.
      await knex.schema.alterTable('outputs', table => {
        table.dropIndex(['userId', 'outputId'], 'idx_outputs_user_outputid')
      })
      await migration.up(knex)
      expect(await pagingIndexes(knex)).toEqual(['idx_outputs_user_outputid', 'idx_transactions_user_transactionid'])

      // A rollback after only one index was created must also be retryable.
      await knex.schema.alterTable('outputs', table => {
        table.dropIndex(['userId', 'outputId'], 'idx_outputs_user_outputid')
      })
      await migration.down?.(knex)
      expect(await pagingIndexes(knex)).toEqual([])
      await migration.up(knex)
      expect(await pagingIndexes(knex)).toEqual(['idx_outputs_user_outputid', 'idx_transactions_user_transactionid'])

      // The full schema keeps its userId foreign keys, so MySQL must still
      // have a support index for them after both of ours are dropped.
      await migration.down?.(knex)
      expect(await pagingIndexes(knex)).toEqual([])
      await migration.up(knex)
      expect(await pagingIndexes(knex)).toEqual(['idx_outputs_user_outputid', 'idx_transactions_user_transactionid'])
    }
  })

  test('5ac sync reader pages read the paging indexes without sorting the user rows', async () => {
    await waitFor1()
    const knex = knexs[0]
    const storage = new StorageKnex({
      chain: 'test',
      knex,
      commissionSatoshis: 0,
      commissionPubKeyHex: undefined,
      feeModel: { model: 'sat/kb', value: 1 }
    })
    await storage.makeAvailable()
    const since = new Date('2026-01-01T00:00:00.000Z')
    const cases = [
      {
        index: 'idx_transactions_user_transactionid',
        query: storage.findTransactionsQuery({ partial: { userId: 1 }, paged: { limit: 80, offset: 160 } })
      },
      {
        index: 'idx_transactions_user_transactionid',
        query: storage.findTransactionsQuery({
          partial: { userId: 1 },
          since,
          paged: { limit: 80, offset: 160 },
          noRawTx: true
        })
      },
      {
        index: 'idx_outputs_user_outputid',
        query: storage.findOutputsQuery({ partial: { userId: 1 }, paged: { limit: 80, offset: 160 } })
      },
      {
        index: 'idx_outputs_user_outputid',
        query: storage.findOutputsQuery({
          partial: { userId: 1 },
          since,
          paged: { limit: 80, offset: 160 },
          noScript: true
        })
      }
    ]
    for (const { index, query } of cases) {
      const { sql, bindings } = query.toSQL()
      const plan = (await knex.raw(`EXPLAIN QUERY PLAN ${sql}`, bindings)) as Array<{ detail: string }>
      const details = plan.map(step => step.detail).join(' / ')
      expect(details).toContain(index)
      expect(details).not.toContain('TEMP B-TREE')
    }
  })

  test('5b upgrades only exact untouched managed-change defaults', async () => {
    const localSQLiteFile = await _tu.newTmpFile('migratemanagedchange.sqlite', false, false, false)
    const knex = _tu.createLocalSQLite(localSQLiteFile)

    try {
      await knex.schema.createTable('output_baskets', table => {
        table.increments('basketId')
        table.integer('userId').notNullable()
        table.string('name').notNullable()
        table.integer('numberOfDesiredUTXOs').notNullable()
        table.bigInteger('minimumDesiredUTXOValue').notNullable()
        table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now())
      })
      await knex('output_baskets').insert([
        { userId: 1, name: 'default', numberOfDesiredUTXOs: 144, minimumDesiredUTXOValue: 32 },
        { userId: 2, name: 'default', numberOfDesiredUTXOs: 144, minimumDesiredUTXOValue: 64 },
        { userId: 3, name: 'default', numberOfDesiredUTXOs: 100, minimumDesiredUTXOValue: 32 },
        { userId: 4, name: 'application basket', numberOfDesiredUTXOs: 144, minimumDesiredUTXOValue: 32 }
      ])
      const source = new KnexMigrations('test', 'managed change migration test', '1'.repeat(64), 1000)
      const migration = await source.getMigration(MANAGED_CHANGE_POLICY_MIGRATION)
      const incrementalSyncSince = new Date().toISOString()

      await migration.up(knex)

      const rows = await knex('output_baskets').orderBy('userId')
      expect(rows.map(row => Number(row.minimumDesiredUTXOValue))).toEqual([5_000, 64, 32, 32])
      expect(rows[0].updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
      await expect(
        knex('output_baskets').where('updated_at', '>=', incrementalSyncSince).orderBy('userId')
      ).resolves.toMatchObject([{ userId: 1, minimumDesiredUTXOValue: 5_000 }])
      await migration.down?.(knex)
      const afterDown = await knex('output_baskets').orderBy('userId')
      expect(afterDown.map(row => Number(row.minimumDesiredUTXOValue))).toEqual([5_000, 64, 32, 32])
    } finally {
      await knex.destroy()
    }
  })

  test('5b adds and rolls back durable BRC-177 lifecycle columns and index', async () => {
    const localSQLiteFile = await _tu.newTmpFile('migratebrc177.sqlite', false, false, false)
    const knex = _tu.createLocalSQLite(localSQLiteFile)
    try {
      await knex.schema.createTable('transactions', table => {
        table.increments('transactionId')
        table.integer('userId').notNullable()
      })
      const source = new KnexMigrations('test', 'BRC-177 migration test', '1'.repeat(64), 1000)
      const migration = await source.getMigration(BRC177_NO_SEND_EXPIRY_MIGRATION)
      await migration.up(knex)

      for (const column of [
        'noSendExpiryMode',
        'noSendExpiryDeadline',
        'noSendExpiryState',
        'noSendExpiryAnchorTxid',
        'noSendExpiryReclaimRawTx'
      ]) {
        await expect(knex.schema.hasColumn('transactions', column)).resolves.toBe(true)
      }
      await expect(
        knex('sqlite_master').where({ type: 'index', name: 'idx_transactions_nosend_expiry' }).first()
      ).resolves.toBeDefined()
      await expect(
        knex('sqlite_master').where({ type: 'index', name: 'idx_transactions_nosend_reclaim' }).first()
      ).resolves.toBeDefined()

      await migration.down?.(knex)
      await expect(knex.schema.hasColumn('transactions', 'noSendExpiryState')).resolves.toBe(false)
    } finally {
      await knex.destroy()
    }
  })

  test('5ad MySQL sync paging migration creates only the missing index', async () => {
    const index = jest.fn()
    const raw = jest
      .fn()
      .mockResolvedValueOnce([[{ database_type: 'MySQL' }]])
      .mockResolvedValueOnce([[{ Key_name: 'idx_transactions_user_transactionid' }], []])
      .mockResolvedValueOnce([[], []])
    const alterTable = jest.fn(async (tableName: string, callback: (tableBuilder: { index: typeof index }) => void) => {
      callback({ index: (...args: unknown[]) => index(tableName, ...args) })
    })
    const knex = { raw, schema: { alterTable } } as unknown as Knex
    const source = new KnexMigrations('test', 'MySQL sync paging test', '1'.repeat(64), 1000)
    const migration = await source.getMigration(WALLET_SYNC_PAGING_INDEX_MIGRATION)

    await migration.up(knex)

    expect(raw.mock.calls.slice(1)).toEqual([
      ['SHOW INDEX FROM ?? WHERE Key_name = ?', ['transactions', 'idx_transactions_user_transactionid']],
      ['SHOW INDEX FROM ?? WHERE Key_name = ?', ['outputs', 'idx_outputs_user_outputid']]
    ])
    expect(index.mock.calls).toEqual([['outputs', ['userId', 'outputId'], 'idx_outputs_user_outputid']])
  })

  test('5ae MySQL sync paging rollback drops only installed indexes', async () => {
    const dropIndex = jest.fn()
    const raw = jest
      .fn()
      .mockResolvedValueOnce([[{ database_type: 'MySQL' }]])
      .mockResolvedValueOnce([[{ Key_name: 'idx_transactions_user_transactionid' }], []])
      .mockResolvedValueOnce([[], []])
    const alterTable = jest.fn(
      async (tableName: string, callback: (tableBuilder: { dropIndex: typeof dropIndex }) => void) => {
        callback({ dropIndex: (...args: unknown[]) => dropIndex(tableName, ...args) })
      }
    )
    const knex = { raw, schema: { alterTable } } as unknown as Knex
    const source = new KnexMigrations('test', 'MySQL sync paging rollback test', '1'.repeat(64), 1000)
    const migration = await source.getMigration(WALLET_SYNC_PAGING_INDEX_MIGRATION)

    await migration.down?.(knex)

    expect(dropIndex.mock.calls).toEqual([
      ['transactions', ['userId', 'transactionId'], 'idx_transactions_user_transactionid']
    ])

    raw.mockReset()
    raw
      .mockResolvedValueOnce([[{ database_type: 'MySQL' }]])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([[], []])
    alterTable.mockClear()
    await migration.down?.(knex)
    expect(alterTable).not.toHaveBeenCalled()
  })

  test.each([
    {
      migrationName: WALLET_SYNC_SOURCE_INDEX_MIGRATION,
      supportIndex: 'transactions_userid_foreign',
      addedIndexes: ['idx_transactions_user_proven_tx', 'idx_transactions_user_txid']
    },
    {
      migrationName: '2026-02-27-001 add listOutputs path indexes',
      supportIndex: 'outputs_userid_foreign',
      addedIndexes: [
        'idx_tx_labels_map_tx_deleted',
        'idx_output_tags_map_output_deleted_tag',
        'idx_outputs_user_basket_spendable_outputid',
        'idx_outputs_user_spendable_outputid'
      ]
    },
    {
      migrationName: '2026-02-27-002 add createAction path indexes',
      supportIndex: 'outputs_spentby_foreign',
      addedIndexes: ['idx_outputs_spentby', 'idx_outputs_user_basket_spendable_satoshis']
    }
  ])(
    '6 restores the MySQL support index before rolling back $migrationName',
    async ({ migrationName, supportIndex, addedIndexes }) => {
      const index = jest.fn()
      const dropIndex = jest.fn()
      const table = { index, dropIndex }
      const raw = jest
        .fn()
        .mockResolvedValueOnce([[{ database_type: 'MySQL' }]])
        .mockResolvedValueOnce([[]])
      const alterTable = jest.fn(async (_tableName: string, callback: (tableBuilder: typeof table) => void) => {
        callback(table)
      })
      const knex = { raw, schema: { alterTable } } as unknown as Knex
      const source = new KnexMigrations('test', 'MySQL rollback test', '1'.repeat(64), 1000)
      const migration = await source.getMigration(migrationName)

      await migration.down?.(knex)

      expect(index).toHaveBeenCalledWith(expect.any(Array), supportIndex)
      expect(dropIndex.mock.calls.map(call => call[1])).toEqual(addedIndexes)
    }
  )

  test.each([
    WALLET_SYNC_SOURCE_INDEX_MIGRATION,
    '2026-02-27-001 add listOutputs path indexes',
    '2026-02-27-002 add createAction path indexes'
  ])('7 preserves an existing MySQL foreign-key support index while rolling back %s', async migrationName => {
    const index = jest.fn()
    const dropIndex = jest.fn()
    const table = { index, dropIndex }
    const raw = jest
      .fn()
      .mockResolvedValueOnce([[{ database_type: 'MySQL' }]])
      .mockResolvedValueOnce([[{ Key_name: 'existing_support_index' }]])
    const alterTable = jest.fn(async (_tableName: string, callback: (tableBuilder: typeof table) => void) => {
      callback(table)
    })
    const knex = { raw, schema: { alterTable } } as unknown as Knex
    const source = new KnexMigrations('test', 'MySQL rollback test', '1'.repeat(64), 1000)
    const migration = await source.getMigration(migrationName)

    await migration.down?.(knex)

    expect(index).not.toHaveBeenCalled()
    expect(dropIndex).toHaveBeenCalled()
  })

  test.each([
    WALLET_SYNC_SOURCE_INDEX_MIGRATION,
    '2026-02-27-001 add listOutputs path indexes',
    '2026-02-27-002 add createAction path indexes'
  ])('8 rolls back %s without MySQL support-index repair on SQLite', async migrationName => {
    const dropIndex = jest.fn()
    const raw = jest.fn(
      async () =>
        await Promise.reject(Object.assign(new Error('SQLite does not implement VERSION()'), { code: 'SQLITE_ERROR' }))
    )
    const alterTable = jest.fn(
      async (_tableName: string, callback: (tableBuilder: { dropIndex: typeof dropIndex }) => void) => {
        callback({ dropIndex })
      }
    )
    const knex = { raw, schema: { alterTable } } as unknown as Knex
    const source = new KnexMigrations('test', 'SQLite rollback test', '1'.repeat(64), 1000)
    const migration = await source.getMigration(migrationName)

    await migration.down?.(knex)

    expect(dropIndex).toHaveBeenCalled()
  })
})
