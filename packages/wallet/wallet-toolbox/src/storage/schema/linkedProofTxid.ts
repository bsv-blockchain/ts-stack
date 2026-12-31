import type { Knex } from 'knex'
import { knexDatabaseSystem } from './knexDatabaseSystem'

/** Only the identifier may cross from storage. Even a malformed proof cannot
 * make a merge read a transaction body, proof path or unbounded text. */
export async function readLinkedProofTxid(k: Knex, provenTxId: number, lock = false): Promise<string | undefined> {
  if (!Number.isSafeInteger(provenTxId) || provenTxId < 1) return undefined
  const query = k('proven_txs').where({ provenTxId }).limit(2)
  const system = knexDatabaseSystem(k.client)
  if (lock && system === 'mysql') query.forUpdate().noWait()
  const rows: Array<{ txid: unknown }> = await query.select(
    k.raw(
      system === 'sqlite'
        ? "CASE WHEN typeof(txid)='text' AND length(CAST(txid AS BLOB))=64 THEN txid END AS txid"
        : 'CASE WHEN OCTET_LENGTH(txid)=64 THEN txid END AS txid'
    )
  )
  return rows.length === 1 && typeof rows[0].txid === 'string' ? rows[0].txid : undefined
}
