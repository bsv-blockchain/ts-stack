import { WERR_INVALID_OPERATION } from '../../../sdk/WERR_errors'
import type { TrxToken } from '../../../sdk/WalletStorage.interfaces'
import type { TableTransaction } from '../tables/TableTransaction'
import type { EntityStorage } from './EntityBase'

// Internal hook for bounded SQL adapters. Other providers retain their
// existing primary-key reader. No wallet or remote API changes are needed.
export const linkedProofTxid = Symbol('linkedProofTxid')

type ProofLink = Pick<TableTransaction, 'status' | 'txid' | 'provenTxId' | 'updated_at'>

/** Only case may differ. Do not normalize malformed or opaque identifiers. */
export function sameProofTxid(left: unknown, right: unknown): boolean {
  return (
    typeof left === 'string' &&
    typeof right === 'string' &&
    /^[0-9a-f]{64}$/i.test(left) &&
    /^[0-9a-f]{64}$/i.test(right) &&
    left.toLowerCase() === right.toLowerCase()
  )
}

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
    sameProofTxid(current.txid, incoming.txid)
  )
}

/** Check the exact local link inside the caller's transaction. */
export async function checkRetainedTransactionProof(
  storage: Pick<EntityStorage, 'findProvenTxById'> & {
    [linkedProofTxid]?: (id: number, trx?: TrxToken) => Promise<string | undefined>
  },
  current: ProofLink,
  incoming: ProofLink,
  trx?: TrxToken
): Promise<void> {
  if (!retainsTransactionProof(current, incoming)) return
  const { provenTxId, txid } = current
  const linked = storage[linkedProofTxid]
    ? await storage[linkedProofTxid](provenTxId, trx)
    : (await storage.findProvenTxById(provenTxId, trx))?.txid
  if (!sameProofTxid(linked, txid)) {
    throw new WERR_INVALID_OPERATION('The stored proof does not match the completed transaction.')
  }
}
