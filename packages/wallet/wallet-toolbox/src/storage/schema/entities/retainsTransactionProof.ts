import type { Beef } from '@bsv/sdk'
import { WERR_INVALID_OPERATION, WERR_INVALID_PARAMETER } from '../../../sdk/WERR_errors'
import type { TrxToken } from '../../../sdk/WalletStorage.interfaces'
import type { TableOutput } from '../tables/TableOutput'
import type { TableTransaction } from '../tables/TableTransaction'
import type { EntityStorage } from './EntityBase'

// Internal hook for bounded SQL adapters. Other providers retain their
// existing primary-key reader. No wallet or remote API changes are needed.
export const linkedProofTxid = Symbol('linkedProofTxid')

type ProofLink = Pick<TableTransaction, 'status' | 'txid' | 'provenTxId' | 'updated_at'>

/** Only case may differ. Do not normalize malformed or opaque identifiers. */
export function isHexTxid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value)
}

export function sameProofTxid(left: unknown, right: unknown): boolean {
  return isHexTxid(left) && isHexTxid(right) && left.toLowerCase() === right.toLowerCase()
}

/** Legacy opaque IDs must remain exact. */
export function sameOutputTxid(left: unknown, right: unknown): boolean {
  return left === right || sameProofTxid(left, right)
}

/** Only after resolving the local parent. Check both observed spellings on
 * binary indexes without changing a stored key or widening reference lookup. */
export function outputTxidKeys(txid: string, parent: string | undefined): string[] {
  return parent && parent !== txid && sameProofTxid(parent, txid) ? [txid, parent] : [txid]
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

type ProofReader = Pick<EntityStorage, 'findProvenTxById'> & {
  [linkedProofTxid]?: (id: number, trx?: TrxToken) => Promise<string | undefined>
}

async function readProofTxid(storage: ProofReader, id: number, trx?: TrxToken): Promise<string | undefined> {
  return storage[linkedProofTxid]
    ? await storage[linkedProofTxid](id, trx)
    : (await storage.findProvenTxById(id, trx))?.txid
}

async function outputProofKey(
  storage: EntityStorage,
  output: TableOutput,
  trx?: TrxToken
): Promise<string | undefined> {
  const parent = await storage.findTransactionById(output.transactionId, trx, true)
  if (
    !parent ||
    parent.userId !== output.userId ||
    parent.status !== 'completed' ||
    parent.provenTxId == null ||
    !Number.isSafeInteger(parent.provenTxId) ||
    parent.provenTxId <= 0 ||
    !sameProofTxid(parent.txid, output.txid)
  )
    return undefined
  const id = await readProofTxid(storage, parent.provenTxId, trx)
  return id !== output.txid && sameProofTxid(id, output.txid) ? id : undefined
}

/** A binary index may miss the proof after a mixed-case import. Follow only
 * this output's completed local parent and its verified proof, never a scan. */
export async function includeOutputTransaction(
  storage: EntityStorage,
  output: TableOutput,
  beef: Beef,
  knownTxids?: string[],
  trx?: TrxToken
): Promise<void> {
  const { txid } = output
  if (txid == null || beef.findTxid(txid) != null) return
  if ((await storage.getValidBeefForTxid(txid, beef, undefined, knownTxids, trx)) != null) return
  const key = await outputProofKey(storage, output, trx)
  if (!key) throw new WERR_INVALID_PARAMETER('txid', `known to storage. ${txid} is not known.`)
  await storage.getValidBeefForKnownTxid(key, beef, undefined, knownTxids, trx)
}

/** Check the exact local link inside the caller's transaction. */
export async function checkRetainedTransactionProof(
  storage: ProofReader,
  current: ProofLink,
  incoming: ProofLink,
  trx?: TrxToken
): Promise<void> {
  if (!retainsTransactionProof(current, incoming)) return
  const { provenTxId, txid } = current
  const linked = await readProofTxid(storage, provenTxId, trx)
  if (!sameProofTxid(linked, txid)) {
    throw new WERR_INVALID_OPERATION('The stored proof does not match the completed transaction.')
  }
}
