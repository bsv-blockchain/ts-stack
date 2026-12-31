import type { Knex } from 'knex'
import { isHexTxid, sameProofTxid } from './entities/retainsTransactionProof'
import { knexDatabaseSystem } from './knexDatabaseSystem'
import { WERR_BAD_REQUEST } from '../../sdk/WERR_errors'

/** Split at three hex letters. Each of the eight intervals includes every
 * spelling of its suffix. Apply the exact filter inside SQL. Limit applies
 * to distinct alternative keys, never unrelated rows in those intervals. */
export function spellingRanges(txid: string): [string, string][] {
  let prefixes = ['']
  let offset = 0
  for (; offset < txid.length && prefixes.length < 8; offset++) {
    const c = txid[offset]
    prefixes = /[a-f]/i.test(c)
      ? prefixes.flatMap(p => [p + c.toUpperCase(), p + c.toLowerCase()])
      : prefixes.map(p => p + c)
  }
  const rest = txid.slice(offset)
  return prefixes.map(p => [p + rest.toUpperCase(), p + rest.toLowerCase()])
}

export async function transactionSpellingsKnex(
  db: Knex,
  userId: number,
  txid: string,
  indexName?: string
): Promise<string[]> {
  if (!isHexTxid(txid) || !/[a-f]/i.test(txid)) return []
  const system = knexDatabaseSystem(db.client)
  const ranges = spellingRanges(txid)
  const query = db.queryBuilder()
  if (system === 'sqlite') {
    const table = indexName ? db.raw('?? INDEXED BY ??', ['transactions', indexName]) : 'transactions'
    // Each arm uses the covering (userId, txid) index. Fold only after the
    // range seek. A binary proof ID remains byte-for-byte unchanged.
    const match = ranges.map(range =>
      db
        .from(table)
        .select(db.raw('txid COLLATE BINARY AS txid'))
        .where({ userId })
        .whereBetween('txid', range)
        .whereRaw(
          "typeof(txid)='text' AND length(CAST(txid AS BLOB))=64 AND lower(txid)=? AND txid COLLATE BINARY<>?",
          [txid.toLowerCase(), txid]
        )
        .distinct()
    )
    query.union(match)
  } else if (system === 'mysql') {
    // A folding collation can make every range overlap. One OR query with
    // binary grouping sees the original spelling exactly once.
    query
      .from(indexName ? db.raw('?? FORCE INDEX (??)', ['transactions', indexName]) : 'transactions')
      .where({ userId })
      .andWhere(builder => {
        for (const range of ranges) builder.orWhereBetween('txid', range)
      })
      .whereRaw(
        'OCTET_LENGTH(txid)=64 AND CAST(LOWER(txid) AS BINARY)=CAST(? AS BINARY) AND CAST(txid AS BINARY)<>CAST(? AS BINARY)',
        [txid.toLowerCase(), txid]
      )
      .groupByRaw('CAST(txid AS BINARY)')
      .min({ txid: 'txid' })
    if (indexName) query.forUpdate().noWait()
  } else if (system === 'postgresql') {
    query
      .from('transactions')
      .where({ userId })
      .whereRaw('lower(txid COLLATE "C")=? AND txid COLLATE "C"<>?', [txid.toLowerCase(), txid])
      .distinct('txid')
  } else throw new WERR_BAD_REQUEST('Cannot verify the stored transaction identity.')
  const keys: Array<{ txid: unknown }> = await query.limit(2)
  return keys.map(row => {
    if (!isHexTxid(row.txid) || !sameProofTxid(row.txid, txid) || row.txid === txid)
      throw new WERR_BAD_REQUEST('Cannot verify the stored transaction identity.')
    return row.txid
  })
}
