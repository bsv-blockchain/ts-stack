import { createHash, randomBytes } from 'node:crypto'
import type { Knex } from 'knex'

export function hasDeliveryNonce(row: Record<string, unknown>): boolean {
  return typeof row.delivery_nonce === 'string' && /^[0-9a-f]{64}$/.test(row.delivery_nonce)
}

/**
 * Bind pre-migration rows on demand, in the existing bounded query batches.
 * If two readers race, only the first can populate a given null. Always reread
 * the page afterwards so we never return a locally guessed revision.
 */
export async function bindLegacyDeliveries(
  db: Knex,
  recipient: string,
  messageBoxId: number,
  ids: string[]
): Promise<void> {
  const cases = ids.map(() => 'WHEN ? THEN ?').join(' ')
  const bindings = ids.flatMap(id => [id, randomBytes(32).toString('hex')])
  await db('messages')
    .where({ recipient, messageBoxId })
    .whereIn('messageId', ids)
    .whereNull('delivery_nonce')
    .update({
      delivery_nonce: db.raw(`CASE ?? ${cases} END`, ['messageId', ...bindings])
    })
}

/**
 * An opaque comparison token, not a credential. IDs are unique only while
 * stored. Bind the exact delivery, including its sender and unparsed body.
 */
export function messageAckRevision(
  recipient: string,
  messageBoxId: number,
  row: Record<string, unknown>
): string {
  if (!hasDeliveryNonce(row)) throw new Error('Missing delivery revision')
  return createHash('sha256')
    .update(
      JSON.stringify([
        'message-box-ack-v2',
        row.delivery_nonce,
        recipient,
        messageBoxId,
        row.messageId,
        row.sender,
        row.body,
        row.created_at,
        row.updated_at
      ])
    )
    .digest('hex')
}
