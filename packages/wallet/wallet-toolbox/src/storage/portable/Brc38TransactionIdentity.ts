import { outputSpellingsKnex } from '../schema/outputSpellingsKnex'
import { transactionSpellingsKnex } from '../schema/transactionSpellingsKnex'
import type { Knex } from 'knex'
import { isHexTxid, outputTxidKeys, sameOutputTxid } from '../schema/entities/retainsTransactionProof'
import { brc38ImportTargetIndexName } from './Brc38ImportTargetIndexes'

/** Only for a missed transaction key during merge. Preserve the real key
 * for the next indexed read. An exact archive restore never takes this path. */
export async function alternateTransactionTarget(
  trx: Knex,
  userId: number,
  txid: string,
  reference: string,
  invalid: () => never,
  foldedHit?: string
): Promise<{ txid: string; localId: number } | undefined> {
  if (!trx.isTransaction) invalid()
  const index = brc38ImportTargetIndexName('transactions', trx)
  const aliases = foldedHit ? [foldedHit] : await transactionSpellingsKnex(trx, userId, txid, index)
  if (!aliases.length) return undefined
  if (aliases.length !== 1 || !isHexTxid(txid) || !sameOutputTxid(aliases[0], txid) || aliases[0] === txid) invalid()
  const stored = aliases[0]
  const remote = ['mysql', 'mysql2'].includes(String(trx.client.config.client))
  const read = async (name: string, partial: { txid: string } | { reference: string }) => {
    const q = trx
      .from(trx.raw(remote ? '?? FORCE INDEX (??)' : '?? INDEXED BY ??', ['transactions', name]))
      .where({ userId, ...partial })
      .select(
        trx.raw(
          remote
            ? 'CASE WHEN CAST(txid AS BINARY)=CAST(? AS BINARY) THEN transactionId END AS id'
            : "CASE WHEN typeof(transactionId)='integer' AND txid COLLATE BINARY=? THEN transactionId END AS id",
          [stored]
        )
      )
      .limit(2)
    if (remote) q.forUpdate().noWait()
    const rows: Array<{ id: unknown }> = await q
    if (!rows.length) return undefined
    if (rows.length !== 1 || typeof rows[0].id !== 'number' || !Number.isSafeInteger(rows[0].id)) invalid()
    return rows[0].id
  }
  const localId = await read(index, { txid: stored })
  if (localId === undefined) invalid()
  if (reference) {
    const claimed = await read(brc38ImportTargetIndexName('transactionReference', trx), { reference })
    if (claimed !== undefined && claimed !== localId) invalid()
  }
  return { txid: stored, localId }
}

/** A repeated transaction ID does not identify a destination. Resolve the
 * reference independently under the same pinned reader and user. Check both
 * strings byte-for-byte in SQLite and never return the underlying payload. */
export async function exactTransactionId(
  trx: Knex.Transaction,
  userId: number,
  txid: string,
  reference: string
): Promise<number | undefined> {
  if (!reference || !txid) return undefined
  const rows: Array<{ id: unknown }> = await trx
    .from(trx.raw('?? INDEXED BY ??', ['transactions', brc38ImportTargetIndexName('transactionReference', trx)]))
    .where({ userId, reference })
    .select(
      trx.raw(
        "CASE WHEN typeof(transactionId)='integer' AND typeof(txid)='text' AND typeof(reference)='text' AND txid COLLATE BINARY=? AND reference COLLATE BINARY=? THEN transactionId END AS id",
        [txid, reference]
      )
    )
    .limit(2)
  const id = rows[0]?.id
  return rows.length === 1 && typeof id === 'number' && Number.isSafeInteger(id) ? id : undefined
}

/** A draft can omit the output txid even after its destination parent has
 * learned it. Bound the scalar lookup before any SQL value crosses into JS. */
export async function parentTransactionTxid(
  trx: Knex.Transaction,
  userId: number,
  transactionId: number
): Promise<string | undefined> {
  const rows: Array<{ value: unknown }> = await trx('transactions')
    .where({ userId, transactionId })
    .select(
      trx.raw(
        "CASE WHEN txid IS NULL THEN '' WHEN typeof(txid)='text' AND length(CAST(txid AS BLOB))<=4096 THEN txid END AS value"
      )
    )
    .limit(2)
  if (rows.length !== 1 || typeof rows[0].value !== 'string') throw new Error('Output parent identity differs')
  return rows[0].value || undefined
}

/** Native output uniqueness is per local parent. A second parent for the
 * same known outpoint must not create another wallet credit. */
export async function conflictingOutpoint(
  trx: Knex.Transaction,
  userId: number,
  txid: string | undefined | null,
  vout: number,
  transactionId: number
): Promise<boolean> {
  const parent = await parentTransactionTxid(trx, userId, transactionId)
  if (parent && txid && !sameOutputTxid(parent, txid)) {
    // BRC-177 reclaim outputs belong to the target transaction while the
    // actual outpoint is on the separately identified reclaim transaction.
    const reclaim = await trx('transactions')
      .where({ userId, transactionId, noSendExpiryReclaimTxid: txid })
      .select('transactionId')
      .first()
    if (reclaim === undefined) return true
  }
  const known = txid || parent
  if (!known) return false
  if (txid) {
    // A target and its reclaim may legitimately have different outpoints,
    // but an existing row cannot switch between them during a metadata merge.
    const occupied: Array<{ mismatch: unknown }> = await trx
      .from(trx.raw('?? INDEXED BY ??', ['outputs', brc38ImportTargetIndexName('outputs', trx)]))
      .where({ userId, transactionId, vout })
      .select(
        trx.raw(
          "CASE WHEN txid IS NULL OR txid='' OR txid COLLATE BINARY=? THEN 0 WHEN typeof(txid)='text' AND length(CAST(txid AS BLOB))=64 AND lower(txid)=? THEN 0 ELSE 1 END AS mismatch",
          [txid, isHexTxid(txid) ? txid.toLowerCase() : null]
        )
      )
      .limit(2)
    if (occupied.length > 1 || (occupied.length === 1 && occupied[0].mismatch !== 0)) return true
  }
  const spellings = await transactionSpellingsKnex(trx, userId, known, brc38ImportTargetIndexName('transactions', trx))
  // Two additional spellings establish ambiguous historical ownership. A
  // partial scan cannot authorize a second output for the same outpoint.
  if (spellings.length > 1) return true
  const outputSpellings = await outputSpellingsKnex(
    trx,
    userId,
    known,
    vout,
    brc38ImportTargetIndexName('reclaimOutput', trx)
  )
  if (outputSpellings.length > 1) return true
  const keys = [...new Set([...outputTxidKeys(known, parent), ...spellings, ...outputSpellings])]
  const rows: Array<{ id: unknown }> = await trx
    .from(trx.raw('?? INDEXED BY ??', ['outputs', brc38ImportTargetIndexName('reclaimOutput', trx)]))
    .where({ userId, vout })
    .whereIn('txid', keys)
    .select(trx.raw("CASE WHEN typeof(transactionId)='integer' THEN transactionId END AS id"))
    .limit(2)
  if (rows.length > 1 || (rows.length === 1 && rows[0].id !== transactionId)) return true

  // A legacy output may omit its txid even though its parent already has
  // one. Check indexed sibling parents without reading any output payload.
  // One extra row distinguishes exhaustion from an incomplete search.
  const siblings: Array<{ conflict: unknown }> = await trx
    .from(trx.raw('?? INDEXED BY ??', ['transactions', brc38ImportTargetIndexName('transactions', trx)]))
    .where({ userId })
    .whereIn('txid', keys)
    .whereNot({ transactionId })
    .select(
      trx.raw(
        'EXISTS(SELECT 1 FROM outputs INDEXED BY ?? WHERE outputs.userId=? AND outputs.transactionId=transactions.transactionId AND outputs.vout=?) AS conflict',
        [brc38ImportTargetIndexName('outputs', trx), userId, vout]
      )
    )
    .limit(257)
  return siblings.length > 256 || siblings.some(row => row.conflict !== 0)
}
