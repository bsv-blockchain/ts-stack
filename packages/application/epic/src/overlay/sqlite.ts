import { DatabaseSync } from 'node:sqlite'
import {
  epicArchiveEntry,
  type EpicArchiveChange,
  type EpicArchiveEntry,
  type EpicArchiveStore
} from './service.js'
import { parseEpicMarker, type EpicMarkerParser } from './registration.js'

const txidPattern = /^[0-9a-f]{64}$/
function positiveBound(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(label)
  return value
}

/** One database per independently identified chain/branch. Raw bytes survive withdrawal and restart. */
export class SQLiteEpicArchive implements EpicArchiveStore {
  private readonly db: DatabaseSync
  private readonly maxRows: number
  private readonly maxBytes: number
  private readonly parse: EpicMarkerParser
  constructor(
    path: string,
    chainId: string,
    options: {
      maxResults?: number
      maxResultBytes?: number
      parseMarker?: EpicMarkerParser
    } = {}
  ) {
    if (!chainId || chainId.length > 256) throw new TypeError('Invalid chain binding')
    this.maxRows = positiveBound(options.maxResults ?? 256, 'Invalid result count')
    this.maxBytes = positiveBound(options.maxResultBytes ?? 32_000_000, 'Invalid result size')
    this.parse = options.parseMarker ?? parseEpicMarker
    this.db = new DatabaseSync(path)
    try {
      this.db.exec(`
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS epic_meta (id INTEGER PRIMARY KEY CHECK(id=1), chain TEXT NOT NULL,
          revision INTEGER NOT NULL, view TEXT);
        CREATE TABLE IF NOT EXISTS epic_reg (txid TEXT PRIMARY KEY, digest TEXT NOT NULL,
          intrinsic INTEGER NOT NULL, active INTEGER NOT NULL, beef BLOB NOT NULL);
        CREATE INDEX IF NOT EXISTS epic_digest ON epic_reg(digest,active);
        CREATE TABLE IF NOT EXISTS epic_spend (txid TEXT NOT NULL, spender TEXT NOT NULL,
          PRIMARY KEY(txid, spender));
      `)
      this.db.prepare('INSERT OR IGNORE INTO epic_meta VALUES(1,?,0,NULL)').run(chainId)
      if (this.db.prepare('SELECT chain FROM epic_meta WHERE id=1').get()?.chain !== chainId) {
        throw new Error('EPIC archive belongs to another chain')
      }
    } catch (err) {
      this.db.close()
      throw err
    }
  }
  close(): void {
    this.db.close()
  }
  revision(): number {
    return Number(this.db.prepare('SELECT revision FROM epic_meta WHERE id=1').get()?.revision)
  }

  private atomic<T>(operation: () => T, write = true): T {
    this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
    try {
      const result = operation()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  private apply(change: EpicArchiveChange): boolean {
    const id = change.kind === 'admit' ? change.entry.txid : change.txid
    if (!txidPattern.test(id)) throw new Error('Invalid registration txid')
    if (change.kind === 'admit') {
      const m = epicArchiveEntry(change.entry.beef, this.parse)
      if (
        m.txid !== id ||
        m.digest !== change.entry.digest ||
        m.intrinsic !== change.entry.intrinsic
      ) {
        throw new Error('EPIC archive record differs from verified transaction')
      }
      if (m.intrinsic && this.db.prepare('SELECT 1 FROM epic_spend WHERE txid=?').get(id))
        throw new Error('Contradictory intrinsic spend history')
      return (
        Number(
          this.db
            .prepare(
              `INSERT INTO epic_reg VALUES(?,?,?,?,?)
        ON CONFLICT(txid) DO UPDATE SET active=1, beef=excluded.beef
        WHERE epic_reg.active=0 OR epic_reg.beef<>excluded.beef`
            )
            .run(id, m.digest, Number(m.intrinsic), 1, m.beef).changes
        ) !== 0
      )
    }
    if (change.kind === 'orphan') {
      return (
        Number(
          this.db.prepare('UPDATE epic_reg SET active=0 WHERE txid=? AND active=1').run(id).changes
        ) !== 0
      )
    }
    if (!('spendingTxid' in change) || !txidPattern.test(change.spendingTxid))
      throw new Error('Invalid spend reference')
    if (change.kind === 'spend') {
      if (this.db.prepare('SELECT 1 FROM epic_reg WHERE txid=? AND intrinsic=1').get(id))
        throw new Error('Intrinsic marker cannot be spent')
      return (
        Number(
          this.db
            .prepare('INSERT OR IGNORE INTO epic_spend VALUES(?,?)')
            .run(id, change.spendingTxid).changes
        ) !== 0
      )
    }
    return (
      Number(
        this.db
          .prepare('DELETE FROM epic_spend WHERE txid=? AND spender=?')
          .run(id, change.spendingTxid).changes
      ) !== 0
    )
  }
  observe(change: EpicArchiveChange): void {
    this.atomic(() => {
      if (this.apply(change))
        this.db.exec('UPDATE epic_meta SET revision=revision+1, view=NULL WHERE id=1')
    })
  }
  synchronize(expectedRevision: number, view: string, changes: readonly EpicArchiveChange[]): void {
    if (typeof view !== 'string' || view.length < 1 || view.length > 512)
      throw new Error('Invalid authoritative view')
    this.atomic(() => {
      if (this.revision() !== expectedRevision) throw new Error('EPIC archive revision changed')
      for (const change of changes) this.apply(change)
      this.db.prepare('UPDATE epic_meta SET revision=revision+1, view=? WHERE id=1').run(view)
    })
  }
  find(digest: string, view: string): EpicArchiveEntry[] {
    if (!/^[0-9a-f]{40}$/.test(digest)) throw new Error('Invalid EPIC digest')
    return this.atomic(() => {
      if (!view || this.db.prepare('SELECT view FROM epic_meta WHERE id=1').get()?.view !== view) {
        throw new Error('EPIC archive synchronization incomplete')
      }
      const matching = `FROM epic_reg r WHERE digest=? AND active=1 AND
        NOT EXISTS(SELECT 1 FROM epic_spend s WHERE s.txid=r.txid)`
      const sizes = this.db
        .prepare(`SELECT length(beef) AS size ${matching} LIMIT ?`)
        .all(digest, this.maxRows + 1)
      if (
        sizes.length > this.maxRows ||
        sizes.reduce((n, r) => n + Number(r.size), 0) > this.maxBytes
      ) {
        throw new Error('EPIC answer exceeds serving capacity')
      }
      return this.db
        .prepare(`SELECT txid, digest, intrinsic, beef ${matching} ORDER BY txid`)
        .all(digest)
        .map(r => ({
          txid: String(r.txid),
          digest: String(r.digest),
          intrinsic: r.intrinsic === 1,
          beef: r.beef as Uint8Array
        }))
    }, false)
  }
}
