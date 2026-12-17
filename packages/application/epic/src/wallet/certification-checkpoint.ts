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
    const encoded = new TextEncoder().encode(JSON.stringify(next))
    for (;;) {
      const current = await this.read()
      if (!current) return false
      const { revision, record } = current
      if (record && record.epoch > next.epoch) return false
      if (record?.epoch === next.epoch) {
        // Recheck the revision so another process cannot advance our observed watermark.
        if ((await this.store.tail(stream)) !== revision) continue
        return record.digest === next.digest
      }
      if (await this.store.append(stream, revision, encoded)) return true
    }
  }

  private async read(): Promise<{ revision: number; record?: EpicRegisterCheckpoint } | undefined> {
    const revision = await this.store.tail(stream)
    if (revision === 0) return { revision }
    const [bytes] = await this.store.read(stream, revision - 1, 1)
    if (!bytes) return undefined
    const record = JSON.parse(new TextDecoder().decode(bytes)) as EpicRegisterCheckpoint
    return valid(record) ? { revision, record } : undefined
  }
}
