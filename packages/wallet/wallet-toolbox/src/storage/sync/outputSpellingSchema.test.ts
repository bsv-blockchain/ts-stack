import { StorageKnex } from '../StorageKnex'
import { StorageProvider } from '../StorageProvider'
import { knex, type Knex } from 'knex'
import { StorageClient } from '../remoting/StorageClient'
import { StorageClient as StorageMobile } from '../remoting/StorageMobile'
import { snapshotHttpFixture } from '../../../test/utils/snapshotArchiveHttpFixtures'
import { KnexMigrations, SNAPSHOT_JOURNAL_DESTINATION_MIGRATION } from '../schema/KnexMigrations'
import { previewDestinationFixture } from '../portable/Brc38ImportPreviewFixture'
import { installBrc38ImportTargetIndexes } from '../portable/Brc38ImportTargetIndexes'
import { migrateBeforeSnapshotJournal } from '../../../test/utils/snapshotJournalHistoricalFixture'
import { otherOutputSpellings } from '../schema/entities/outputSpelling'
import { readGenerationIndexState } from '../schema/snapshotSqliteIndexState'
import { readSnapshotJournalSqliteGeneration } from '../snapshot/journal/SnapshotJournalSqliteGeneration'
import { SNAPSHOT_JOURNAL_DEFAULT_POLICY } from '../snapshot/journal/SnapshotJournalLifecycle'
import { recordSnapshotJournalReceipt, readSnapshotJournalReceipt } from '../snapshot/journal/SnapshotJournalReceipt'
import { snapshotJournalRevision } from '../snapshot/journal/SnapshotJournalRevision'

const txid = 'ab12'.repeat(16)
const latestPublishedSchema = '2026-11-19-001 durable wallet monitor state'

async function catalog(k: Knex) {
  return await k('sqlite_master').select('type', 'name', 'tbl_name', 'rootpage', 'sql').orderBy(['type', 'name'])
}

async function addOutput(storage: StorageKnex, identityKey: string) {
  const userId = (await storage.findOrInsertUser(identityKey)).user.userId
  const stamp = new Date('2026-01-01T00:00:00Z')
  const transactionId = await storage.insertTransaction({
    userId,
    transactionId: 0,
    created_at: stamp,
    updated_at: stamp,
    status: 'completed',
    reference: 'existing original',
    isOutgoing: false,
    satoshis: 1,
    description: 'Existing original',
    txid: 'cd'.repeat(32)
  })
  await storage.insertOutput({
    userId,
    transactionId,
    outputId: 0,
    created_at: stamp,
    updated_at: stamp,
    txid: txid.toUpperCase(),
    vout: 0,
    satoshis: 1,
    spendable: true,
    change: false,
    providedBy: 'you',
    type: 'custom',
    purpose: 'test',
    outputDescription: 'Existing output',
    lockingScript: [81]
  })
  return userId
}

test.each([StorageClient, StorageMobile])(
  'fresh snapshot-enabled %p validates its actual source binding and reuses the existing covering output index',
  async Client => {
    const f = await snapshotHttpFixture(true, false)
    try {
      const userId = await addOutput(f.storage, f.identityKey)
      const { url } = await f.serve()
      const client = new Client(f.wallet, url, { serverIdentityKey: f.serverIdentityKey })
      await expect(client.makeAvailable()).resolves.toMatchObject({ chain: 'test' })
      expect(await readGenerationIndexState(f.storage.knex)).toBe('v2')
      expect(await otherOutputSpellings(f.storage, userId, txid, 0)).toEqual([txid.toUpperCase()])
      const queries: Array<{ sql: string; bindings: Knex.RawBinding[] }> = []
      const capture = (query: { sql: string; bindings: Knex.RawBinding[] }) => {
        if (query.sql.includes('brc38_import_target_reclaimOutput')) queries.push(query)
      }
      f.storage.knex.on('query', capture)
      try {
        await otherOutputSpellings(f.storage, userId, txid, 0)
      } finally {
        f.storage.knex.off('query', capture)
      }
      expect(queries).toHaveLength(1)
      const plan: Array<{ detail: string }> = await f.storage.knex.raw(
        'EXPLAIN QUERY PLAN ' + queries[0].sql,
        queries[0].bindings
      )
      const outputReads = plan.filter(row => row.detail.includes('outputs'))
      expect(outputReads.length).toBeGreaterThan(0)
      expect(
        outputReads.every(row =>
          /SEARCH outputs USING COVERING INDEX brc38_import_target_reclaimOutput/.test(row.detail)
        )
      ).toBe(true)
      expect(plan.some(row => /SCAN outputs/.test(row.detail))).toBe(false)
      expect(await f.storage.knex('sqlite_master').where('name', 'idx_outputs_user_txid_vout')).toEqual([])
    } finally {
      await f.close()
    }
  }
)

test('package upgrade, reopen and schema-compatible rollback preserve an existing source and live capture', async () => {
  const f = await snapshotHttpFixture(true, false)
  let reopened: StorageKnex | undefined
  try {
    const userId = await addOutput(f.storage, f.identityKey)
    const k = f.storage.knex
    await k.raw('PRAGMA busy_timeout=0')
    const before = await readSnapshotJournalSqliteGeneration(k, SNAPSHOT_JOURNAL_DEFAULT_POLICY)
    const binding = {
      backend: '2'.repeat(64),
      schema: '3'.repeat(64),
      source: before.source,
      epoch: before.epoch,
      storageIdentity: f.storage.getSettings().storageIdentityKey,
      identityKey: f.identityKey,
      userId,
      chain: 'test' as const
    }
    const request = {
      requestId: 'f'.repeat(64),
      highWater: snapshotJournalRevision(String((await k('snapshot_journal_clock').first('revision')).revision)),
      expiresAt: Date.now() + 60000
    }
    const receipt = await k.transaction(async writer => await recordSnapshotJournalReceipt(writer, binding, request))
    const objects = await catalog(k)
    const indexGeneration = await k('snapshot_index_generation_v2')
    const journalGeneration = await k('snapshot_journal_generation')
    const walletRows = await k('outputs')
    const migrations = await k('knex_migrations').orderBy('id')
    const { url } = await f.serve()
    const client = new StorageClient(f.wallet, url, { serverIdentityKey: f.serverIdentityKey })
    await client.makeAvailable()
    const oldView = await f.storage.getSnapshotSync()!.openSource(f.identityKey)
    expect(oldView).toBeDefined()
    try {
      // This fix changes no previously published migration. An already current
      // database must not execute DDL or rotate a live source/capture binding.
      expect(await f.storage.migrate('HTTP snapshot source', binding.storageIdentity)).toBe(latestPublishedSchema)
      expect(await otherOutputSpellings(f.storage, userId, txid, 0)).toEqual([txid.toUpperCase()])
      expect((await oldView!.readPage('outputs')).rows).toHaveLength(1)
      reopened = new StorageKnex({
        ...StorageProvider.createStorageBaseOptions('test'),
        snapshotSync: true,
        knex: knex({
          ...k.client.config,
          connection: { ...(k.client.config.connection as { filename: string }) },
          pool: { min: 1, max: 1 }
        })
      })
      await reopened.makeAvailable()
      expect(await otherOutputSpellings(reopened, userId, txid, 0)).toEqual([txid.toUpperCase()])
      const compatibleRegistry = new KnexMigrations('test', 'HTTP snapshot source', binding.storageIdentity, 1024)
      expect((await compatibleRegistry.getMigrations()).at(-1)).toBe(latestPublishedSchema)
      // Returning to the prior schema-compatible package is a no-op; no down
      // DDL, receipt deletion, data recreation or source-inventory refresh.
      await k.migrate.latest({ migrationSource: compatibleRegistry, disableTransactions: false })
      expect(await readGenerationIndexState(k)).toBe('v2')
      expect(await readSnapshotJournalSqliteGeneration(k, SNAPSHOT_JOURNAL_DEFAULT_POLICY)).toEqual(before)
      expect(await k.transaction(async writer => await readSnapshotJournalReceipt(writer, binding, request))).toEqual(
        receipt
      )
      expect(await catalog(k)).toEqual(objects)
      expect(await k('snapshot_index_generation_v2')).toEqual(indexGeneration)
      expect(await k('snapshot_journal_generation')).toEqual(journalGeneration)
      expect(await k('outputs')).toEqual(walletRows)
      expect(await k('knex_migrations').orderBy('id')).toEqual(migrations)
      const again = new StorageClient(f.wallet, url, { serverIdentityKey: f.serverIdentityKey })
      await expect(again.makeAvailable()).resolves.toMatchObject({ chain: 'test' })
    } finally {
      await oldView?.close()
    }
  } finally {
    await reopened?.destroy()
    await f.close()
  }
})

test('ordinary migration cannot refresh a stale source binding after unrelated output schema drift', async () => {
  const f = await snapshotHttpFixture(true, false)
  try {
    const k = f.storage.knex
    const before = await k('snapshot_index_generation_v2')
    const { url } = await f.serve()
    await k.raw('CREATE INDEX unrelated_output_change ON outputs (satoshis)')
    try {
      await f.storage.migrate('HTTP snapshot source', f.storage.getSettings().storageIdentityKey)
      const client = new StorageClient(f.wallet, url, { serverIdentityKey: f.serverIdentityKey })
      await expect(client.makeAvailable()).rejects.toThrow('Rebuild source binding mismatch')
      expect(await k('snapshot_index_generation_v2')).toEqual(before)
    } finally {
      await k.raw('DROP INDEX unrelated_output_change')
    }
    const valid = new StorageClient(f.wallet, url, { serverIdentityKey: f.serverIdentityKey })
    await expect(valid.makeAvailable()).resolves.toMatchObject({ chain: 'test' })
  } finally {
    await f.close()
  }
})

test('a historical ordinary provider gains its output lookup through normal migration before use', async () => {
  const k = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
  const storage = new StorageKnex({ ...StorageProvider.createStorageBaseOptions('test'), knex: k, snapshotSync: true })
  try {
    await migrateBeforeSnapshotJournal(storage, 'historical ordinary provider', 'historical-provider')
    expect(await k('sqlite_master').where('name', 'brc38_import_target_reclaimOutput')).toEqual([])
    await storage.migrate('historical ordinary provider', 'historical-provider')
    await storage.makeAvailable()
    const userId = await addOutput(storage, '02' + '11'.repeat(32))
    expect(await otherOutputSpellings(storage, userId, txid, 0)).toEqual([txid.toUpperCase()])
    expect((await k('sqlite_master').where('name', 'brc38_import_target_reclaimOutput').first('sql')).sql).toBe(
      'CREATE INDEX brc38_import_target_reclaimOutput ON outputs (userId, txid, vout)'
    )
    expect(await readGenerationIndexState(k)).toBe('v2')
  } finally {
    await storage.destroy()
  }
})

test('the legacy portable-merge oracle installs output indexes before binding its frozen generation', async () => {
  const f = await previewDestinationFixture(installBrc38ImportTargetIndexes)
  try {
    const k = f.k
    const migrationNames = (await k('knex_migrations').orderBy('name')).map(row => row.name)
    expect(migrationNames.every(name => name < SNAPSHOT_JOURNAL_DESTINATION_MIGRATION)).toBe(true)
    expect(migrationNames).toContain('2026-10-01-999 private import indexes fixture')
    expect((await k('sqlite_master').where('name', 'brc38_import_target_reclaimOutput').first('sql')).sql).toBe(
      'CREATE INDEX brc38_import_target_reclaimOutput ON outputs (userId, txid, vout)'
    )
    const userId = await addOutput(f.storage, '02' + '11'.repeat(32))
    const objects = await catalog(k)
    const generation = await k('snapshot_index_generation_v2')
    const journal = await k('snapshot_journal_generation')
    const rows = await k('outputs')
    expect(await otherOutputSpellings(f.storage, userId, txid, 0)).toEqual([txid.toUpperCase()])
    expect(await catalog(k)).toEqual(objects)
    expect(await k('snapshot_index_generation_v2')).toEqual(generation)
    expect(await k('snapshot_journal_generation')).toEqual(journal)
    expect(await k('outputs')).toEqual(rows)
    expect(await readGenerationIndexState(k)).toBe('v2')
  } finally {
    await f.close()
  }
})
