import { eachInOrder } from '../core/sequence.js'
import { check, decodeLocalCanonical, encodeLocalCanonical, isMap } from '../core/index.js'
import { JournalCipher } from './node-cipher.js'
import type { AttemptStore, AttemptTransaction } from './store.js'

/** Structurally compatible with mysql2/promise. Inject an application-scoped pool.
 * All queries in a transaction must use the same writable InnoDB primary connection. */
export interface EpicMySqlConnection {
  execute(sql: string, values?: (string | Buffer)[]): Promise<[unknown, unknown]>
  beginTransaction(): Promise<void>
  commit(): Promise<void>
  rollback(): Promise<void>
  release(): void
}
export interface EpicMySqlPool {
  getConnection(): Promise<EpicMySqlConnection>
}
class MissingRow {
  constructor(readonly name: string) {}
}
function transient(e: unknown) {
  return (
    e instanceof Error &&
    'code' in e &&
    ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(String(e.code))
  )
}
const table = 'epic_checkout_v1'
const schema =
  'CREATE TABLE IF NOT EXISTS ' +
  table +
  ' (k BINARY(32) PRIMARY KEY, ciphertext LONGBLOB NOT NULL) ENGINE=InnoDB'

export class MySqlAttemptStore implements AttemptStore {
  readonly #cipher: JournalCipher
  private constructor(
    readonly pool: EpicMySqlPool,
    key: Uint8Array
  ) {
    this.#cipher = new JournalCipher(key)
  }
  /** The setup connection needs CREATE on the application's database. For least privilege,
   * run createSchema once as the migrator, then connect application users with createSchema=false. */
  static async open(pool: EpicMySqlPool, key: Uint8Array, createSchema = true) {
    const store = new MySqlAttemptStore(pool, key)
    const db = await pool.getConnection()
    try {
      if (createSchema) await db.execute(schema)
      // Fixed metadata key detects wrong secrets, including an accidental new deployment using an existing journal.
      const id = Buffer.alloc(32),
        sealed = store.#cipher.seal(id, Buffer.from('EPIC shared journal v1'))
      await db.execute(
        'INSERT INTO ' + table + ' (k,ciphertext) VALUES (?,?) ON DUPLICATE KEY UPDATE k=k',
        [id, sealed]
      )
      const [rows] = await db.execute('SELECT ciphertext FROM ' + table + ' WHERE k=?', [id])
      check(
        Array.isArray(rows) &&
          rows.length === 1 &&
          store.#cipher.open(id, rows[0].ciphertext).toString() === 'EPIC shared journal v1',
        'wrong journal key'
      )
      return store
    } catch (error) {
      store.#cipher.close()
      throw error
    } finally {
      db.release()
    }
  }
  async transaction<T>(fn: (tx: AttemptTransaction) => T): Promise<T> {
    const attempt = async (remaining: number): Promise<T> => {
      try {
        return await this.#run(fn)
      } catch (error) {
        // Only the two explicit transient InnoDB errors permit a fresh transaction.
        if (!remaining || !transient(error)) throw error
        return attempt(remaining - 1)
      }
    }
    return attempt(3)
  }
  async #run<T>(fn: (tx: AttemptTransaction) => T): Promise<T> {
    const db = await this.pool.getConnection()
    try {
      await db.execute('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE')
      await db.beginTransaction()
      const locked = new Map<string, Buffer | undefined>()
      const applyLocked = async (): Promise<T> => {
        const pending = new Map<string, Uint8Array>()
        const read = (name: string) => {
          if (pending.has(name)) return pending.get(name)
          if (!locked.has(name)) throw new MissingRow(name)
          return locked.get(name)
        }
        const tx: AttemptTransaction = {
          getBytes: k => {
            const value = read('blob/' + k)
            return value && Uint8Array.from(value)
          },
          putBytes: (k, v) => pending.set('blob/' + k, Uint8Array.from(v)),
          get: k => {
            const raw = read('row/' + k)
            if (!raw) return
            const value = decodeLocalCanonical(raw)
            check(isMap(value), 'invalid checkout row')
            return value
          },
          put: (k, v) => pending.set('row/' + k, encodeLocalCanonical(v))
        }
        let result: T
        try {
          result = fn(tx)
          check(!(result instanceof Promise), 'store callback must be synchronous')
        } catch (error) {
          if (!(error instanceof MissingRow)) throw error
          const id = this.#cipher.id(error.name)
          const [rows] = await db.execute(
            'SELECT ciphertext FROM ' + table + ' WHERE k=? FOR UPDATE',
            [id]
          )
          check(Array.isArray(rows), 'invalid database response')
          locked.set(
            error.name,
            rows.length ? this.#cipher.open(id, rows[0].ciphertext) : undefined
          )
          return applyLocked()
        }
        await eachInOrder([...pending], async ([name, value]) => {
          const id = this.#cipher.id(name),
            blob = this.#cipher.seal(id, value)
          await db.execute(
            'INSERT INTO ' +
              table +
              ' (k,ciphertext) VALUES (?,?) AS next_row ON DUPLICATE KEY UPDATE ciphertext=next_row.ciphertext',
            [id, blob]
          )
        })
        await db.commit()
        return result
      }
      return await applyLocked()
    } catch (error) {
      await db.rollback().catch(() => {})
      throw error
    } finally {
      db.release()
    }
  }
  close() {
    this.#cipher.close()
  }
}
