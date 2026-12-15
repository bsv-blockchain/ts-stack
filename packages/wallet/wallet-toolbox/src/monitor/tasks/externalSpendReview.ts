import type { StorageWriterAdmission } from '../../storage/StorageActiveWrite'
import type { StorageProvider } from '../../storage/StorageProvider'
import { optionalMonitorInteger } from '../monitorValidation'

export interface ExternalProgress {
  externalState?: 'disabled' | 'running' | 'degraded' | 'complete'
  externalAfter: number
  externalThrough?: number
  externalStartedAt: number
  externalFinishedAt: number
  externalNextAt: number
  externalExamined: number
  externalUnavailable: number
}

const minute = 60_000
const hour = 60 * minute
const pageBudget = 8
const workMsecs = 1500

export function readExternalProgress(value: Record<string, unknown>): ExternalProgress {
  const integer = (field: string, max = Number.MAX_SAFE_INTEGER) => optionalMonitorInteger(value[field], 0, max) ?? 0
  const now = Date.now()
  const state = value.externalState
  const externalState =
    state === 'disabled' || state === 'running' || state === 'degraded' || state === 'complete' ? state : undefined
  const after = externalState && externalState !== 'complete' ? integer('externalAfter') : 0
  return {
    externalState,
    externalAfter: after,
    externalThrough:
      after > 0 ? optionalMonitorInteger(value.externalThrough, after + 1, Number.MAX_SAFE_INTEGER) : undefined,
    externalStartedAt: integer('externalStartedAt', now),
    // Older cursors used zero both for completion and for absent coverage.
    externalFinishedAt: externalState ? integer('externalFinishedAt', now) : 0,
    externalNextAt: externalState ? integer('externalNextAt', now + hour) : 0,
    externalExamined: integer('externalExamined'),
    externalUnavailable: integer('externalUnavailable')
  }
}

async function readPage(
  provider: StorageProvider,
  progress: ExternalProgress,
  height: number,
  admission: StorageWriterAdmission
) {
  if (provider.reviewExternalSpendBatch)
    return await provider.reviewExternalSpendBatch(progress.externalAfter, height, admission, progress.externalThrough)
  if (!provider.reviewExternalSpendPage) return undefined
  // Compatibility with a custom provider exposing only a numeric cursor.
  const after = await provider.reviewExternalSpendPage(progress.externalAfter, height, admission)
  return { after, through: undefined, examined: 0, unavailable: 1 }
}

function advancePage(progress: ExternalProgress, page: NonNullable<Awaited<ReturnType<typeof readPage>>>): void {
  progress.externalAfter = page.after
  progress.externalThrough = page.through
  progress.externalExamined += page.examined
  progress.externalUnavailable += page.unavailable
  progress.externalState = progress.externalUnavailable > 0 ? 'degraded' : 'running'
  if (page.after !== 0) return
  if (progress.externalUnavailable === 0) {
    progress.externalState = 'complete'
    progress.externalFinishedAt = Date.now()
  }
  progress.externalNextAt = Date.now() + (progress.externalUnavailable > 0 ? 15 * minute : hour)
}

/** Start another batch only while the source is responding and there is time
 * left. Unknown rows remain unchanged and are revisited on the next sweep. */
export async function reviewExternalSpends(
  provider: StorageProvider,
  previous: ExternalProgress,
  height: number,
  admission: StorageWriterAdmission
): Promise<ExternalProgress | undefined> {
  const progress = readExternalProgress({ ...previous })
  if (Date.now() < progress.externalNextAt) return undefined
  const started = performance.now()
  if (progress.externalAfter === 0) {
    progress.externalThrough = undefined
    progress.externalStartedAt = Date.now()
    progress.externalExamined = 0
    progress.externalUnavailable = 0
  }
  progress.externalNextAt = 0
  for (let i = 0; i < pageBudget; i++) {
    let page
    try {
      page = await readPage(provider, progress, height, admission)
    } catch {
      // A failed external read must not discard local proof or recovery cursor
      // progress. The same owner is checked again before saving the checkpoint.
      progress.externalState = 'degraded'
      progress.externalNextAt = Date.now() + minute
      return progress
    }
    if (!page) {
      progress.externalState = 'disabled'
      progress.externalNextAt = Date.now() + 15 * minute
      return progress
    }
    advancePage(progress, page)
    if (page.after === 0) break
    if (page.unavailable >= page.examined || performance.now() - started >= workMsecs) break
  }
  return progress
}

export function externalReviewLog(current: ExternalProgress | undefined, previous: ExternalProgress): string {
  if (!current || (current.externalAfter !== 0 && current.externalState === previous.externalState)) return ''
  return `external=${current.externalState} checked=${current.externalExamined} unresolved=${current.externalUnavailable} elapsedMs=${Date.now() - current.externalStartedAt} lastComplete=${current.externalFinishedAt}`
}
