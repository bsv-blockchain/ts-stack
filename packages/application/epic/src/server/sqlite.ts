import { randomBytes } from 'node:crypto'
import { JournalCipher } from './node-cipher.js'
import { DatabaseSync } from 'node:sqlite'
import { check, decodeLocalCanonical, encodeLocalCanonical, isMap } from '../core/index.js'
import { type AttemptStore, type AttemptTransaction } from './store.js'

/** Encrypted single-host checkout/inbox journal. Back up the database and its independent secret.
 * HA deployments supply an AttemptStore over a replicated serializable database. */
export class SqliteAttemptStore implements AttemptStore {
  readonly #db: DatabaseSync
  readonly #cipher: JournalCipher
  constructor(path: string, secret?: Uint8Array) {
    const key = secret ?? (path === ':memory:' ? randomBytes(32) : undefined)
    check(
      key instanceof Uint8Array && key.length === 32,
      'durable checkout requires a 32-byte storage key'
    )
    this.#cipher = new JournalCipher(key)
    this.#db = new DatabaseSync(path)
    try {
      this.#db.exec(
        'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS epic_checkout(k BLOB PRIMARY KEY, data BLOB NOT NULL)'
      )
      this.transaction(t => {
        const sentinel = t.get('storage-check')
        if (sentinel) {
          check(sentinel.version === 1, 'invalid journal version')
          return
        }
        const count = this.#db.prepare('SELECT count(*) AS n FROM epic_checkout').get()?.n
        check(count === 0, 'incorrect journal key')
        t.put('storage-check', { version: 1 })
      })
    } catch (error) {
      this.close()
      throw error
    }
  }
  transaction<T>(fn: (tx: AttemptTransaction) => T): T {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const select = this.#db.prepare('SELECT data FROM epic_checkout WHERE k=?'),
        upsert = this.#db.prepare(
          'INSERT INTO epic_checkout VALUES (?,?) ON CONFLICT(k) DO UPDATE SET data=excluded.data'
        )
      const read = (k: string) => {
        const index = this.#cipher.id(k),
          row = select.get(index)
        if (!row) return
        check(row.data instanceof Uint8Array, 'invalid encrypted journal row')
        return this.#cipher.open(index, row.data)
      }
      const write = (k: string, v: Uint8Array) => {
        const index = this.#cipher.id(k)
        upsert.run(index, this.#cipher.seal(index, v))
      }
      const remove = this.#db.prepare('DELETE FROM epic_checkout WHERE k=?')
      const result = fn({
        getBytes: k => {
          const value = read('blob/' + k)
          return value && Uint8Array.from(value)
        },
        putBytes: (k, v) => write('blob/' + k, v),
        deleteBytes: k => {
          remove.run(this.#cipher.id('blob/' + k))
        },
        get: k => {
          const b = read('row/' + k)
          if (!b) return
          const x = decodeLocalCanonical(b)
          check(isMap(x), 'invalid journal record')
          return x
        },
        put: (k, v) => write('row/' + k, encodeLocalCanonical(v)),
        delete: k => {
          remove.run(this.#cipher.id('row/' + k))
        }
      })
      check(!(result instanceof Promise), 'store transactions must be synchronous')
      this.#db.exec('COMMIT')
      return result
    } catch (e) {
      this.#db.exec('ROLLBACK')
      throw e
    }
  }
  close(): void {
    this.#db.close()
    this.#cipher.close()
  }
}
