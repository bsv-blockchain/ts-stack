import { WERR_BAD_REQUEST } from '../../../sdk/WERR_errors'
import type { TrxToken } from '../../../sdk/WalletStorage.interfaces'
import type { EntityStorage } from './EntityBase'
import type { TableTransaction } from '../tables/TableTransaction'
import { isHexTxid, sameProofTxid } from './retainsTransactionProof'

/** Private, key-only probe on the caller's transaction. A spelling is not an
 * authorization to merge a payment or replace the stored proof identity. */
export const transactionSpelling = Symbol('transactionSpelling')

type Reader = {
  // Local providers such as Expo can be built outside this bundle.
  findTransactionSpellings?: (userId: number, txid: string, trx?: TrxToken) => Promise<string[]>
  [transactionSpelling]?: (userId: number, txid: string, trx?: TrxToken) => Promise<string[]>
}

export async function otherTransactionSpellings(
  storage: EntityStorage & Reader,
  userId: number,
  txid: string,
  trx?: TrxToken
): Promise<string[]> {
  if (!isHexTxid(txid) || !/[a-f]/i.test(txid)) return []
  const read = storage[transactionSpelling] ?? storage.findTransactionSpellings
  if (!read) return await readLegacySpellings(storage, userId, txid, trx)
  const keys = await read.call(storage, userId, txid, trx)
  if (!Array.isArray(keys) || keys.length > 2 || keys.some(key => key === txid || !sameProofTxid(key, txid)))
    throw new WERR_BAD_REQUEST('Cannot verify the stored transaction identity.')
  return keys
}

/** Preserve the existing local adapter contract. An incomplete page cannot
 * establish absence. Bundled adapters always use the key-only index paths. */
async function readLegacySpellings(
  storage: EntityStorage,
  userId: number,
  txid: string,
  trx?: TrxToken
): Promise<string[]> {
  const args = { partial: { userId }, noRawTx: true, trx }
  const invalid = (): never => {
    throw new WERR_BAD_REQUEST('Cannot verify the stored transaction identity.')
  }
  const total = await storage.countTransactions(args)
  if (!Number.isSafeInteger(total) || total < 0) invalid()
  const seen = new Set<number>()
  const matches = new Set<string>()
  while (seen.size < total) {
    const limit = Math.min(128, total - seen.size)
    const rows = await storage.findTransactions({ ...args, paged: { offset: seen.size, limit } })
    if (rows.length !== limit) invalid()
    if (collectLegacySpellings(rows, userId, txid, seen, matches)) return [...matches]
  }
  const overflow = await storage.findTransactions({ ...args, paged: { offset: total, limit: 1 } })
  if (overflow.length || (await storage.countTransactions(args)) !== total) invalid()
  return [...matches]
}

function collectLegacySpellings(
  rows: readonly TableTransaction[],
  userId: number,
  txid: string,
  seen: Set<number>,
  matches: Set<string>
): boolean {
  for (const row of rows) {
    const id = row.transactionId
    if (!Number.isSafeInteger(id) || id < 1 || seen.has(id) || row.userId !== userId)
      throw new WERR_BAD_REQUEST('Cannot verify the stored transaction identity.')
    seen.add(id)
    if (row.txid && row.txid !== txid && sameProofTxid(row.txid, txid)) matches.add(row.txid)
    if (matches.size === 2) return true
  }
  return false
}
