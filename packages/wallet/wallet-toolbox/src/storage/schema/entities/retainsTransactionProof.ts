import { WERR_INVALID_OPERATION } from '../../../sdk/WERR_errors'
import type { TrxToken } from '../../../sdk/WalletStorage.interfaces'
import type { TableTransaction } from '../tables/TableTransaction'
import type { EntityStorage } from './EntityBase'

type ProofLink = Pick<TableTransaction, 'status' | 'txid' | 'provenTxId' | 'updated_at'>

/** A newer copy without its own proof cannot invalidate a completed action.
 * Writers must first match the link against their own proof index. */
export function retainsTransactionProof(
  current: ProofLink,
  incoming: ProofLink
): current is ProofLink & { txid: string; provenTxId: number } {
  return (
    incoming.updated_at > current.updated_at &&
    incoming.provenTxId == null &&
    current.status === 'completed' &&
    current.provenTxId != null &&
    Number.isSafeInteger(current.provenTxId) &&
    current.provenTxId > 0 &&
    current.txid !== undefined &&
    /^[0-9a-f]{64}$/i.test(current.txid) &&
    current.txid === incoming.txid
  )
}

// Sync can canonicalize proof identifiers while retaining the original
// spelling on transaction rows.
export function proofIdentifiers(txid: string): string[] {
  const canonical = txid.toLowerCase()
  return txid === canonical ? [txid] : [txid, canonical]
}

/** Check the exact local link inside the caller's transaction. */
export async function checkRetainedTransactionProof(
  storage: Pick<EntityStorage, 'countProvenTxs'>,
  current: ProofLink,
  incoming: ProofLink,
  trx?: TrxToken
): Promise<void> {
  if (!retainsTransactionProof(current, incoming)) return
  const { provenTxId, txid } = current
  const txids = proofIdentifiers(txid)
  if ((await storage.countProvenTxs({ partial: { provenTxId }, txids, trx })) !== 1) {
    throw new WERR_INVALID_OPERATION('The stored proof does not match the completed transaction.')
  }
}
