import type { Knex } from 'knex'
import { WERR_BAD_REQUEST } from '../../sdk/WERR_errors'
import { isHexTxid, sameProofTxid } from './entities/retainsTransactionProof'
import { knexDatabaseSystem } from './knexDatabaseSystem'
import { spellingRanges } from './transactionSpellingsKnex'

/** Reclaim outputs can use a transaction ID that is absent from the parent
 * transaction index. Read only distinct output keys in the same owner and
 * vout, after an indexed range seek and exact hexadecimal comparison. */
export async function outputSpellingsKnex(
  db: Knex,
  userId: number,
  txid: string,
  vout: number,
  indexName?: string
): Promise<string[]> {
  if (!isHexTxid(txid) || !/[a-f]/i.test(txid)) return []
  const system = knexDatabaseSystem(db.client)
  const ranges = spellingRanges(txid)
  const query = db.queryBuilder()
  if (system === 'sqlite') {
    const table = indexName ? db.raw('?? INDEXED BY ??', ['outputs', indexName]) : 'outputs'
    query.union(
      ranges.map(range =>
        db
          .from(table)
          .select(db.raw('txid COLLATE BINARY AS txid'))
          .where({ userId, vout })
          .whereBetween('txid', range)
          .whereRaw(
            "typeof(txid)='text' AND length(CAST(txid AS BLOB))=64 AND lower(txid)=? AND txid COLLATE BINARY<>?",
            [txid.toLowerCase(), txid]
          )
          .distinct()
      )
    )
  } else if (system === 'mysql') {
    query
      .from(indexName ? db.raw('?? FORCE INDEX (??)', ['outputs', indexName]) : 'outputs')
      .where({ userId, vout })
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
      .from('outputs')
      .where({ userId, vout })
      .whereRaw('lower(txid COLLATE "C")=? AND txid COLLATE "C"<>?', [txid.toLowerCase(), txid])
      .distinct('txid')
  } else throw new WERR_BAD_REQUEST('Cannot verify the stored output identity.')
  const rows: Array<{ txid: unknown }> = await query.limit(2)
  return rows.map(row => {
    if (!isHexTxid(row.txid) || !sameProofTxid(row.txid, txid) || row.txid === txid)
      throw new WERR_BAD_REQUEST('Cannot verify the stored output identity.')
    return row.txid
  })
}
