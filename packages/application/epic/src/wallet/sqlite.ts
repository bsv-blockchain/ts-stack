import { DatabaseSync } from 'node:sqlite'
import { checkPage, type EpicEventStore } from './storage.js'

/** Node backend. Give applications separate database files or independently bound streams. */
export class SqliteEpicStore implements EpicEventStore {
  private readonly db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS epic_wallet_events (
        stream TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision >= 1),
        sealed BLOB NOT NULL, attempt TEXT, PRIMARY KEY(stream, revision)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS epic_wallet_attempts ON epic_wallet_events (stream,attempt,revision);
    `)
  }

  close(): void {
    this.db.close()
  }

  async read(stream: string, after: number, limit: number): Promise<Uint8Array[]> {
    checkPage(after, limit)
    return this.db
      .prepare(
        'SELECT sealed FROM epic_wallet_events WHERE stream=? AND revision>? ORDER BY revision LIMIT ?'
      )
      .all(stream, after, limit)
      .map(row => row.sealed as Uint8Array)
  }

  async revisions(
    stream: string,
    attempt: string,
    after: number,
    limit: number
  ): Promise<number[]> {
    checkPage(after, limit)
    return this.db
      .prepare(
        'SELECT revision FROM epic_wallet_events WHERE stream=? AND attempt=? AND revision>? ORDER BY revision LIMIT ?'
      )
      .all(stream, attempt, after, limit)
      .map(row => Number(row.revision))
  }
  async tail(stream: string, attempt?: string): Promise<number> {
    const row =
      attempt === undefined
        ? this.db
            .prepare('SELECT MAX(revision) AS revision FROM epic_wallet_events WHERE stream=?')
            .get(stream)
        : this.db
            .prepare(
              'SELECT MAX(revision) AS revision FROM epic_wallet_events WHERE stream=? AND attempt=?'
            )
            .get(stream, attempt)
    return Number(row?.revision ?? 0)
  }
  async append(
    stream: string,
    previous: number,
    ciphertext: Uint8Array,
    attempt?: string
  ): Promise<boolean> {
    checkPage(previous, 1)
    return (
      this.db
        .prepare(
          `
      INSERT INTO epic_wallet_events (stream,revision,sealed,attempt)
      SELECT ?, ?, ?, ? WHERE (SELECT COALESCE(MAX(revision),0) FROM epic_wallet_events WHERE stream=?)=?
    `
        )
        .run(stream, previous + 1, ciphertext, attempt ?? null, stream, previous).changes === 1
    )
  }
}
