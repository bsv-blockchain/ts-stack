import type { TableTransaction } from '../schema/tables/TableTransaction'

/** Older immediate sends may have crossed the provider boundary before
 * either the response or a local status update was committed. */
export function isSignedPending(tx: TableTransaction): boolean {
  return tx.isOutgoing && tx.status === 'unprocessed' && !!tx.txid && tx.noSendExpiryState == null
}
