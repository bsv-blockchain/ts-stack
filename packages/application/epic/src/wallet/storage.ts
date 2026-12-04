/** Local, encrypted event rows. A writer succeeds only if it extends the exact current revision. */
export interface EpicEventStore {
  read(stream: string, after: number, limit: number): Promise<Uint8Array[]>
  append(
    stream: string,
    previous: number,
    ciphertext: Uint8Array,
    attempt?: string
  ): Promise<boolean>
  revisions(stream: string, attempt: string, after: number, limit: number): Promise<number[]>
  tail(stream: string, attempt?: string): Promise<number>
}

export function checkPage(after: number, limit: number): void {
  if (
    !Number.isSafeInteger(after) ||
    after < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 1000
  ) {
    throw new RangeError('Invalid EPIC event page')
  }
}

/** Browser-local store. Other contexts sharing the IndexedDB database contend on the same journal. */
export class IndexedDbEpicStore implements EpicEventStore {
  private constructor(private readonly db: IDBDatabase) {}

  static open(
    name = 'bsv epic',
    factory: IDBFactory = globalThis.indexedDB
  ): Promise<IndexedDbEpicStore> {
    return new Promise((resolve, reject) => {
      const request = factory.open(name, 1)
      request.onupgradeneeded = () => {
        request.result.createObjectStore('events')
        request.result.createObjectStore('attempts')
      }
      request.onerror = () => reject(request.error ?? new Error('Unable to open EPIC database'))
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => db.close()
        resolve(new IndexedDbEpicStore(db))
      }
    })
  }

  close(): void {
    this.db.close()
  }

  async read(stream: string, after: number, limit: number): Promise<Uint8Array[]> {
    checkPage(after, limit)
    return await new Promise((resolve, reject) => {
      const tx = this.db.transaction('events', 'readonly')
      const range = IDBKeyRange.bound([stream, after], [stream, Number.MAX_SAFE_INTEGER], true)
      const request = tx.objectStore('events').getAll(range, limit)
      tx.oncomplete = () => resolve(request.result as Uint8Array[])
      tx.onabort = () => reject(tx.error ?? new Error('EPIC database transaction aborted'))
    })
  }

  async revisions(
    stream: string,
    attempt: string,
    after: number,
    limit: number
  ): Promise<number[]> {
    checkPage(after, limit)
    return await new Promise((resolve, reject) => {
      const tx = this.db.transaction('attempts', 'readonly')
      const range = IDBKeyRange.bound(
        [stream, attempt, after],
        [stream, attempt, Number.MAX_SAFE_INTEGER],
        true
      )
      const request = tx.objectStore('attempts').getAll(range, limit)
      tx.oncomplete = () => resolve(request.result as number[])
      tx.onabort = () => reject(tx.error ?? new Error('EPIC database transaction aborted'))
    })
  }

  async tail(stream: string, attempt?: string): Promise<number> {
    return await new Promise((resolve, reject) => {
      const table = attempt === undefined ? 'events' : 'attempts'
      const key = attempt === undefined ? [stream] : [stream, attempt]
      const tx = this.db.transaction(table, 'readonly')
      const request = tx
        .objectStore(table)
        .openKeyCursor(IDBKeyRange.bound([...key, 0], [...key, Number.MAX_SAFE_INTEGER]), 'prev')
      tx.oncomplete = () =>
        resolve(request.result ? ((request.result.key as (string | number)[]).at(-1) as number) : 0)
      tx.onabort = () => reject(tx.error ?? new Error('EPIC database transaction aborted'))
    })
  }

  async append(
    stream: string,
    previous: number,
    ciphertext: Uint8Array,
    attempt?: string
  ): Promise<boolean> {
    checkPage(previous, 1)
    return await new Promise((resolve, reject) => {
      const tx = this.db.transaction(['events', 'attempts'], 'readwrite', { durability: 'strict' })
      const collection = tx.objectStore('events')
      const range = IDBKeyRange.bound([stream, 0], [stream, Number.MAX_SAFE_INTEGER])
      const last = collection.openKeyCursor(range, 'prev')
      let inserted = false
      last.onsuccess = () => {
        const revision = last.result ? (last.result.key as [string, number])[1] : 0
        if (previous === revision) {
          collection.add(ciphertext, [stream, previous + 1])
          if (attempt !== undefined)
            tx.objectStore('attempts').add(previous + 1, [stream, attempt, previous + 1])
          inserted = true
        }
      }
      tx.onabort = () => reject(tx.error ?? new Error('EPIC database transaction aborted'))
      tx.oncomplete = () => resolve(inserted)
    })
  }
}
