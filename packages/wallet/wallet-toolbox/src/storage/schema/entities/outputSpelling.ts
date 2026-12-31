import { WERR_BAD_REQUEST } from '../../../sdk/WERR_errors'
import type { TrxToken } from '../../../sdk/WalletStorage.interfaces'
import type { EntityStorage } from './EntityBase'
import type { TableOutput } from '../tables/TableOutput'
import { isHexTxid, sameProofTxid } from './retainsTransactionProof'

/** A local provider hook. Reclaim outpoints can have an ID absent from the
 * owning action's transaction ID index. Exact keys are checked separately. */
export const outputSpelling = Symbol('outputSpelling')
type Reader = {
  findOutputSpellings?: (userId: number, txid: string, vout: number, trx?: TrxToken) => Promise<string[]>
  [outputSpelling]?: (userId: number, txid: string, vout: number, trx?: TrxToken) => Promise<string[]>
}
const invalid = (): never => {
  throw new WERR_BAD_REQUEST('Cannot verify the stored output identity.')
}

export async function otherOutputSpellings(
  storage: EntityStorage & Reader,
  userId: number,
  txid: string,
  vout: number,
  trx?: TrxToken
): Promise<string[]> {
  if (!isHexTxid(txid) || !/[a-f]/i.test(txid)) return []
  if (!Number.isSafeInteger(userId) || userId < 1 || !Number.isSafeInteger(vout) || vout < 0) invalid()
  const read = storage[outputSpelling] ?? storage.findOutputSpellings
  const keys = read
    ? await read.call(storage, userId, txid, vout, trx)
    : await legacySpellings(storage, userId, txid, vout, trx)
  if (!Array.isArray(keys) || keys.length > 2 || keys.some(k => k === txid || !sameProofTxid(k, txid))) invalid()
  return keys
}

/** Existing third-party adapters retain their paged API. A complete, stable
 * output count is mandatory when no indexed hook is available. */
async function legacySpellings(
  storage: EntityStorage,
  userId: number,
  txid: string,
  vout: number,
  trx?: TrxToken
): Promise<string[]> {
  const args = { partial: { userId, vout }, noScript: true, trx }
  const count = await storage.countOutputs(args)
  if (!Number.isSafeInteger(count) || count < 0) invalid()
  const seen = new Set<number>(),
    keys = new Set<string>()
  while (seen.size < count) {
    const limit = Math.min(128, count - seen.size)
    const rows = await storage.findOutputs({ ...args, paged: { offset: seen.size, limit } })
    if (rows.length !== limit) invalid()
    if (collect(rows, userId, vout, txid, seen, keys)) return [...keys]
  }
  const overflow = await storage.findOutputs({ ...args, paged: { offset: count, limit: 1 } })
  if (overflow.length || (await storage.countOutputs(args)) !== count) invalid()
  return [...keys]
}
function collect(
  rows: TableOutput[],
  userId: number,
  vout: number,
  txid: string,
  seen: Set<number>,
  keys: Set<string>
): boolean {
  for (const row of rows) {
    if (
      !Number.isSafeInteger(row.outputId) ||
      row.outputId < 1 ||
      seen.has(row.outputId) ||
      row.userId !== userId ||
      row.vout !== vout
    )
      invalid()
    seen.add(row.outputId)
    if (row.txid && row.txid !== txid && sameProofTxid(row.txid, txid)) keys.add(row.txid)
    if (keys.size === 2) return true
  }
  return false
}
