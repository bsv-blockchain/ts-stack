import { WERR_INVALID_OPERATION } from '../../sdk/WERR_errors'
import { createSyncMap } from '../schema/entities/EntityBase'
import type { TableSyncState } from '../schema/tables/TableSyncState'

const entities = Object.keys(createSyncMap())
const lowerBound = 'partialSinceMsV1'

// Only recognize the ordinary Toolbox merge map. Imported, opaque metadata
// and maps produced by a different synchronization protocol stay untouched.
function checkpoint(text?: string) {
  if (!text) return
  let map: Record<string, unknown>
  try {
    map = JSON.parse(text)
  } catch {
    return
  }
  if (map == null || typeof map !== 'object' || Array.isArray(map)) return
  if (Object.keys(map).some(key => key !== lowerBound && !entities.includes(key))) return
  let partial = false
  let latest = -Infinity
  for (const key of entities) {
    const entry = map[key] as { entityName?: unknown; count: number; maxUpdated_at?: unknown } | undefined
    if (entry?.entityName !== key || !Number.isSafeInteger(entry.count) || entry.count < 0) return
    if (entry.count > 0) partial = true
    const value = entry.maxUpdated_at
    if (value == null) continue
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return
    latest = Math.max(latest, Date.parse(value))
  }
  return { map, partial, latest }
}

/** Keep the precise prior lower bound in the same atomic write as the page
 * offsets. A partial map's greatest timestamp is *not* its resume position. */
export function encodeMysqlCheckpoint<T extends Partial<TableSyncState>>(row: T): T {
  if (!(row.when instanceof Date) || row.when.getMilliseconds() === 0) return row
  const progress = checkpoint(row.syncMap)
  if (progress?.partial !== true || progress.latest < +row.when) return row
  progress.map[lowerBound] = +row.when
  return { ...row, syncMap: JSON.stringify(progress.map) }
}

/** Whole-second DATETIME can round a completed millisecond checkpoint up.
 * Recover only the immediately adjacent, evidenced boundary. Never move a
 * completed cursor forward or change an unmarked page's offset basis. */
export function decodeMysqlCheckpoint(row: TableSyncState): TableSyncState {
  if (row.when == null) return row
  const stored = +row.when
  const progress = checkpoint(row.syncMap)
  if (progress == null) return row
  const { map, partial, latest } = progress
  if (Object.hasOwn(map, lowerBound)) {
    const since = map[lowerBound]
    delete map[lowerBound]
    row = { ...row, syncMap: JSON.stringify(map) }
    if (partial) {
      if (
        typeof since !== 'number' ||
        !Number.isSafeInteger(since) ||
        since > latest ||
        ![since, Math.round(since / 1000) * 1000, Math.floor(since / 1000) * 1000].includes(stored)
      )
        throw new WERR_INVALID_OPERATION('Inconsistent MySQL sync checkpoint. Resume from a verified checkpoint.')
      return { ...row, when: new Date(since) }
    }
  }
  if (!partial && latest < stored && Math.round(latest / 1000) * 1000 === stored) {
    return { ...row, when: new Date(latest) }
  }
  return row
}
