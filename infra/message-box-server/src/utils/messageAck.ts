import { createHash } from 'node:crypto'

/**
 * An opaque comparison token, not a credential. IDs are unique only while
 * stored. Bind the exact delivery, including its sender and unparsed body.
 */
export function messageAckRevision(
  recipient: string,
  messageBoxId: number,
  row: Record<string, unknown>
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'message-box-ack-v1',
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
