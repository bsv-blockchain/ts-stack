import { createHash } from 'node:crypto'
import { eachInOrder } from '../core/sequence.js'
import { check, decodeLocalCanonical, encodeLocalCanonical, isMap } from '../core/index.js'
import { JournalCipher, rotationPage, type JournalKeyring } from './node-cipher.js'
export { deriveLegacyJournalKeys, type JournalKeyring } from './node-cipher.js'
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
const metadata = Buffer.alloc(32)
const witness = Buffer.from('EPIC shared journal v1')
const schema =
  'CREATE TABLE IF NOT EXISTS ' +
  table +
  ' (k BINARY(32) PRIMARY KEY, ciphertext LONGBLOB NOT NULL) ENGINE=InnoDB'

export class MySqlAttemptStore implements AttemptStore {
  readonly #cipher: JournalCipher
  private constructor(
    readonly pool: EpicMySqlPool,
    key: Uint8Array | JournalKeyring
  ) {
    this.#cipher = new JournalCipher(key)
  }
  /** The setup connection needs CREATE on the application's database. For least privilege,
   * run createSchema once as the migrator, then connect application users with createSchema=false. */
  static async open(pool: EpicMySqlPool, key: Uint8Array | JournalKeyring, createSchema = true) {
    const store = new MySqlAttemptStore(pool, key)
    const db = await pool.getConnection()
    try {
      if (createSchema) await db.execute(schema)
      // The fixed metadata key authenticates both the index and the active encryption version.
      const sealed = store.#cipher.seal(metadata, store.fence())
      await db.execute(
        'INSERT INTO ' + table + ' (k,ciphertext) VALUES (?,?) ON DUPLICATE KEY UPDATE k=k',
        [metadata, sealed]
      )
      await store.readFence(db)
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
      const version = await this.readFence(db, 'FOR SHARE')
      const locked = new Map<string, Buffer | undefined>()
      const applyLocked = async (): Promise<T> => {
        const pending = new Map<string, Uint8Array | undefined>()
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
          deleteBytes: k => pending.set('blob/' + k, undefined),
          get: k => {
            const raw = read('row/' + k)
            if (!raw) return
            const value = decodeLocalCanonical(raw)
            check(isMap(value), 'invalid checkout row')
            return value
          },
          put: (k, v) => pending.set('row/' + k, encodeLocalCanonical(v)),
          delete: k => pending.set('row/' + k, undefined)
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
          const id = this.#cipher.id(name)
          if (value === undefined) {
            await db.execute('DELETE FROM ' + table + ' WHERE k=?', [id])
            return
          }
          const blob = this.#cipher.seal(id, value, version)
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
  private fence() {
    const index = this.#cipher.id('EPIC index witness')
    return Buffer.concat([witness, index])
  }

  private async readFence(db: EpicMySqlConnection, lock = '') {
    const [rows] = await db.execute('SELECT ciphertext FROM ' + table + ' WHERE k=? ' + lock, [
      metadata
    ])
    check(Array.isArray(rows) && rows.length === 1, 'missing journal write fence')
    const { plaintext, version } = this.#cipher.inspect(metadata, rows[0].ciphertext)
    check(
      plaintext.equals(this.fence()) ||
        (version === 0 && this.#cipher.legacyIndexProven && plaintext.equals(witness)),
      'wrong journal index key'
    )
    return version
  }

  /** Activate an installed key on the shared database. All upgraded writers follow this fence. */
  async activateDataKey(version: number): Promise<void> {
    const sealed = this.#cipher.seal(metadata, this.fence(), version)
    const db = await this.pool.getConnection()
    try {
      await db.beginTransaction()
      const current = await this.readFence(db, 'FOR UPDATE')
      check(version > current, 'journal write version must increase')
      await db.execute('UPDATE ' + table + ' SET ciphertext=? WHERE k=?', [sealed, metadata])
      await db.commit()
    } catch (error) {
      await db.rollback().catch(() => {})
      throw error
    } finally {
      db.release()
    }
  }

  /** Authenticate each locked row and replace old ciphertext in place. Resume at the returned opaque cursor. */
  async rekeyPage(
    after?: Uint8Array,
    limit = 16
  ): Promise<{ next?: Uint8Array; checked: number; rewritten: number }> {
    const cursor = rotationPage(limit, after) ?? metadata
    const db = await this.pool.getConnection()
    try {
      await db.execute('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE')
      await db.beginTransaction()
      const active = await this.readFence(db, 'FOR SHARE')
      // The validated limit is an integer in [1,64]. MySQL prepared parameters bind byte keys as binary.
      const [rows] = await db.execute(
        'SELECT k,ciphertext FROM ' +
          table +
          ' WHERE k>? ORDER BY k LIMIT ' +
          limit +
          ' FOR UPDATE',
        [cursor]
      )
      check(Array.isArray(rows), 'invalid journal rotation page')
      let rewritten = 0
      await eachInOrder(rows, async row => {
        const { plaintext, version } = this.#cipher.inspect(row.k, row.ciphertext)
        if (active !== version) {
          await db.execute('UPDATE ' + table + ' SET ciphertext=? WHERE k=?', [
            this.#cipher.seal(row.k, plaintext, active),
            row.k
          ])
          rewritten++
        }
      })
      await db.commit()
      return {
        next: rows.length === limit ? rows.at(-1).k : undefined,
        checked: rows.length,
        rewritten
      }
    } catch (error) {
      await db.rollback().catch(() => {})
      throw error
    } finally {
      db.release()
    }
  }

  /** Verify every row in one consistent snapshot, including the version fence.
   * Compare with a fingerprint retained separately in the authenticated backup inventory. */
  async verifySnapshot(expected?: string): Promise<{ sha256: string; rows: number }> {
    const db = await this.pool.getConnection()
    try {
      await db.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      await db.beginTransaction()
      await this.readFence(db)
      const hash = createHash('sha256').update('EPIC MySQL snapshot v1\0')
      let total = 0,
        cursor: Buffer | undefined
      for (;;) {
        const [rows] = await db.execute(
          'SELECT k,ciphertext FROM ' +
            table +
            (cursor ? ' WHERE k>?' : '') +
            ' ORDER BY k LIMIT 16',
          cursor ? [cursor] : []
        )
        check(Array.isArray(rows), 'invalid journal verification page')
        if (!rows.length) break
        for (const row of rows) {
          this.#cipher.open(row.k, row.ciphertext)
          hash.update(row.k)
          hash.update(createHash('sha256').update(row.ciphertext).digest())
          total++
        }
        cursor = rows.at(-1).k
      }
      const sha256 = hash.digest('hex')
      check(expected === undefined || expected === sha256, 'journal backup fingerprint mismatch')
      await db.commit()
      return { sha256, rows: total }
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
