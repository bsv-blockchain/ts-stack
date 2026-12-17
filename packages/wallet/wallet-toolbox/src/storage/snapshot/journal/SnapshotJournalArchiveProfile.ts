import type { Knex } from 'knex'
import { WERR_INVALID_OPERATION } from '../../../sdk/WERR_errors'
import { snapshotArchiveLimits } from '../archive/SnapshotArchive'
import { SnapshotResourceLimitError } from '../SnapshotResourceLimitError'
import { snapshotJournalArchiveRows } from './SnapshotJournalArchiveBinding'
import { snapshotJournalPhysicalReference } from './SnapshotJournalDeltaPage'
import { driver } from './SnapshotJournalFieldSql'
import {
  compareSnapshotJournalPositions,
  parseSnapshotJournalMetadata,
  readSnapshotJournalMetadataPage,
  snapshotJournalMetadataPage,
  snapshotJournalMetadataQuery,
  type SnapshotJournalInterval,
  type SnapshotJournalMetadata
} from './SnapshotJournalPage'
import { compareSnapshotJournalRevisions, snapshotJournalRevision } from './SnapshotJournalRevision'
import { snapshotJournalRevisionText } from './SnapshotJournalRevisionSql'

const batch = 256

function invalid(): never {
  throw new WERR_INVALID_OPERATION('Inconsistent snapshot journal profile membership')
}

/** Seek one profile by its complete membership prefix. The outer join preserves
 * absent proof references and exposes missing journal metadata for live keys.
 * Include both presence states so a mismatch cannot filter itself out. */
export function archiveProfileQuery(k: Knex, userId: number, tableId: number, after?: number): Knex.QueryBuilder {
  const mysql = driver(k)
  if (!Number.isSafeInteger(userId) || userId < 1 || (tableId !== 8 && tableId !== 9)) invalid()
  if (after !== undefined && (!Number.isSafeInteger(after) || after < 1)) invalid()
  const keys = mysql ? 'snapshot_global_keys' : 'snapshot_global_keys_v2'
  const primary = (table: string, alias: string) =>
    k.raw(
      mysql ? '?? AS ?? FORCE INDEX (PRIMARY)' : '?? AS ?? INDEXED BY ??',
      mysql ? [table, alias] : [table, alias, 'sqlite_autoindex_' + table + '_1']
    )
  // At most one canonical key exists. This prefix seek examines at most that
  // key and the first malformed sibling, including at a batch boundary.
  const malformed = k
    .from(primary('snapshot_journal_physical', 's'))
    .select(k.raw('1'))
    .where('s.tableId', tableId)
    .whereRaw('?? = ??', ['s.id1', 'g.rowId'])
    .where(function () {
      this.where('s.id2', '<>', 0).orWhere('s.exactText', '<>', mysql ? Buffer.alloc(0) : '')
    })
    .limit(1)
  const query = k
    .from(primary(keys, 'g'))
    .leftJoin(primary('snapshot_journal_physical', 'j'), function () {
      this.on('j.tableId', '=', k.raw('?', [tableId]))
        .andOn('j.id1', '=', 'g.rowId')
        .andOn('j.id2', '=', k.raw('0'))
        .andOn('j.exactText', '=', k.raw(mysql ? "CAST('' AS BINARY)" : "''"))
    })
    .where({ 'g.tableId': tableId === 8 ? 1 : 0, 'g.userId': userId })
    .select(
      malformed.as('malformed'),
      'g.rowId',
      'g.refs',
      'g.present as membership',
      'j.tableId as matched',
      'j.present'
    )
    .select({
      revisionText: snapshotJournalRevisionText(k, 'j.revision'),
      generationText: snapshotJournalRevisionText(k, 'j.generation')
    })
    .orderBy('g.rowId')
    .limit(batch)
  if (after !== undefined) query.where('g.rowId', '>', after)
  return query
}

function profileKey(record: Record<string, unknown>, after = 0): number {
  const id = record.rowId
  if (record.malformed !== null || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= after) invalid()
  return id
}

function profileRow(
  record: Record<string, unknown>,
  id: number,
  interval: SnapshotJournalInterval
): SnapshotJournalMetadata | undefined {
  const reference = { refs: record.refs, present: record.membership }
  if (record.matched === null) {
    // A never-created proof or collected tombstone has no physical row.
    snapshotJournalPhysicalReference(reference, false)
    return
  }
  // The join fixes all four physical coordinates. Use the original unsigned
  // membership key so BIGINT driver options cannot change its representation.
  if (record.matched !== interval.tableId) invalid()
  const row = parseSnapshotJournalMetadata({ ...record, id1: id, id2: 0, exactText: '' }, interval)
  return snapshotJournalPhysicalReference(reference, row.present) ? row : undefined
}

function inWindow(row: SnapshotJournalMetadata, interval: SnapshotJournalInterval): boolean {
  return interval.bootstrap ? row.present : compareSnapshotJournalRevisions(row.revision, interval.low) > 0
}

async function profileRows(k: Knex, interval: SnapshotJournalInterval, check: () => Promise<void>) {
  const rows: SnapshotJournalMetadata[] = []
  const all = { ...interval, low: snapshotJournalRevision('0'), bootstrap: undefined }
  let after: number | undefined
  for (;;) {
    const records: Array<Record<string, unknown>> = await archiveProfileQuery(
      k,
      interval.userId,
      interval.tableId,
      after
    )
    if (records.length > batch) invalid()
    for (const record of records) {
      const id = profileKey(record, after)
      after = id
      const row = profileRow(record, id, all)
      if (!row || !inWindow(row, interval)) continue
      // Even without identity or field prefixes, another row cannot fit.
      if (rows.length >= snapshotArchiveLimits.pages * snapshotJournalArchiveRows)
        throw new SnapshotResourceLimitError('Journal profile exceeds the archive packet bound')
      rows.push(row)
    }
    if (records.length < batch) return rows.sort(compareSnapshotJournalPositions)
    await check()
  }
}

/** One physical stream in one retained capture. Keep only detached ordered
 * metadata. Membership, payload, identities and liveness are checked again by
 * the original readers. A narrow incremental window keeps its indexed seek. */
export function archiveProfileMetadata(check: () => Promise<void>): typeof readSnapshotJournalMetadataPage {
  let current: { transaction: Knex; key: string; rows?: SnapshotJournalMetadata[] } | undefined
  return async (k, interval) => {
    if (interval.stream !== 'physical' || interval.low === interval.high)
      return await readSnapshotJournalMetadataPage(k, interval)
    snapshotJournalMetadataQuery(k, interval)
    const key = JSON.stringify([
      interval.userId,
      interval.tableId,
      interval.bootstrap,
      interval.floor,
      interval.low,
      interval.high
    ])
    if (current?.transaction !== k || current.key !== key) {
      current = undefined
      const narrow =
        !interval.bootstrap &&
        (
          await snapshotJournalMetadataQuery(k, { ...interval, after: undefined, limit: batch })
            .clearSelect()
            .select('j.id1')
        ).length < batch
      current = { transaction: k, key, rows: narrow ? undefined : await profileRows(k, interval, check) }
    }
    const rows = current.rows
    if (rows === undefined) return await readSnapshotJournalMetadataPage(k, interval)
    let start = 0
    if (interval.after !== undefined) {
      let end = rows.length
      while (start < end) {
        const middle = Math.floor((start + end) / 2)
        if (compareSnapshotJournalPositions(rows[middle], interval.after) <= 0) start = middle + 1
        else end = middle
      }
    }
    return snapshotJournalMetadataPage(
      rows.slice(start, start + interval.limit).map(row => ({ ...row })),
      interval
    )
  }
}
