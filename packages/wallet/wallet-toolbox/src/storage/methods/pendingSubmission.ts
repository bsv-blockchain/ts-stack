import type { EntityProvenTxReq } from '../schema/entities/EntityProvenTxReq'
import type { TableTransaction } from '../schema/tables/TableTransaction'

/** Older immediate sends may have crossed the provider boundary before
 * either the response or a local status update was committed. */
export function isSignedPending(tx: TableTransaction): boolean {
  return tx.isOutgoing && tx.status === 'unprocessed' && !!tx.txid && tx.noSendExpiryState == null
}

/** The delayed path starts at unsent, unlike an immediate send, which
 * starts at unprocessed. Migrated queues may have their history reset.
 * Only an explicit cancellation can retire this single, unclaimed row. */
export function isUnclaimedQueueEntry(tx: TableTransaction, req?: EntityProvenTxReq): boolean {
  if (req?.status !== 'unsent' || req.txid !== tx.txid || req.batch != null || req.provenTxId != null) return false
  const owners = req.notify.transactionIds
  if (owners?.length !== 1 || owners[0] !== tx.transactionId || req.notified) return false
  if (req.attempts !== 0 || req.rebroadcastAttempts !== 0 || req.api.wasBroadcast) return false
  const notes = req.history.notes
  if (notes == null || notes.length === 0) return true
  const initial = notes[0]
  return (
    notes.length === 1 &&
    initial.what === 'status' &&
    initial.status_was === 'unknown' &&
    initial.status_now === 'unsent'
  )
}

/** A sender's no-send row can outlive another profile's claim on the same
 * signed bytes. A local cancellation is safe only before that claim. */
export function isUnsubmittedNoSend(req?: EntityProvenTxReq): boolean {
  return (
    req?.status === 'nosend' &&
    !req.submissionAttempted &&
    !req.wasBroadcast &&
    req.rebroadcastAttempts === 0 &&
    req.provenTxId == null
  )
}
