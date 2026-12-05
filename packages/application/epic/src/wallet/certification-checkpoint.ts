import type { EpicRegisterCheckpoint, EpicRegisterCheckpointStore } from '../core/index.js'
import type { EpicEventStore } from './storage.js'

const stream = 'tpnil-epic-register@1'
const digest = /^[a-f0-9]{64}$/

function valid(value: EpicRegisterCheckpoint): boolean {
  return (
    Number.isSafeInteger(value.epoch) &&
    value.epoch >= 0 &&
    typeof value.digest === 'string' &&
    digest.test(value.digest)
  )
}

/** Global register watermark using the store's durable cross-process revision CAS.
 * Keep this store outside rollback-prone wallet/application backups. */
export class EpicJournalCertificationCheckpoint implements EpicRegisterCheckpointStore {
  constructor(private readonly store: EpicEventStore) {}

  async observe(next: EpicRegisterCheckpoint): Promise<boolean> {
    if (!valid(next)) return false
    for (;;) {
      const revision = await this.store.tail(stream)
      if (revision !== 0) {
        const [bytes] = await this.store.read(stream, revision - 1, 1)
        if (!bytes) return false
        const previous = JSON.parse(new TextDecoder().decode(bytes)) as EpicRegisterCheckpoint
        if (!valid(previous) || previous.epoch > next.epoch) return false
        if (previous.epoch === next.epoch) {
          // Ensure another process did not advance the watermark while we read it.
          if ((await this.store.tail(stream)) !== revision) continue
          return previous.digest === next.digest
        }
      }
      const bytes = new TextEncoder().encode(JSON.stringify(next))
      if (await this.store.append(stream, revision, bytes)) return true
    }
  }
}
