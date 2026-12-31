import { WERR_BAD_REQUEST } from '../../sdk/WERR_errors'
import { isHexTxid, sameProofTxid } from './entities/retainsTransactionProof'
import { nextSpelling } from './transactionSpellingsIdb'
type Cursor = { readonly key: unknown; continue(key: IDBValidKey): Promise<Cursor | null> }
type Index = {
  readonly keyPath: string | string[] | null
  readonly unique: boolean
  readonly multiEntry: boolean
  openKeyCursor(range: IDBKeyRange): Promise<Cursor | null>
}

/** Seek only key ranges on the existing outpoint index. Other profiles and
 * output numbers are skipped without hydrating output or script payloads. */
export async function outputSpellingsIdb(index: Index, userId: number, txid: string, vout: number): Promise<string[]> {
  if (!isHexTxid(txid) || !/[a-f]/i.test(txid)) return []
  requireIndex(index)
  const upper = txid.toUpperCase(),
    lower = txid.toLowerCase(),
    keys: string[] = []
  let cursor = await index.openKeyCursor(IDBKeyRange.bound([upper, vout, userId], [lower, vout, userId]))
  for (let visits = 0; cursor && keys.length < 2 && visits <= 256; visits++) {
    if (visits === 256) invalid()
    const [key, number, owner] = readKey(cursor.key)
    const selected = selection(key, number, owner, txid, vout, userId)
    if (selected === 'seek') {
      cursor = await cursor.continue([key, vout, userId])
      continue
    }
    if (selected === 'match') keys.push(key)
    const next = nextSpelling(upper, lower, key)
    if (!next || keys.length === 2) break
    cursor = await cursor.continue([next, vout, userId])
  }
  return keys
}
function invalid(): never {
  throw new WERR_BAD_REQUEST('Cannot verify the stored output identity.')
}
function requireIndex(index: Index): void {
  if (!index.unique || index.multiEntry || JSON.stringify(index.keyPath) !== '["txid","vout","userId"]') invalid()
}
function readKey(value: unknown): [string, number, number] {
  if (
    !Array.isArray(value) ||
    typeof value[0] !== 'string' ||
    typeof value[1] !== 'number' ||
    typeof value[2] !== 'number'
  )
    invalid()
  return [value[0], value[1], value[2]]
}

function selection(
  key: string,
  number: number,
  owner: number,
  txid: string,
  vout: number,
  userId: number
): 'match' | 'seek' | 'skip' {
  if (key === txid || !sameProofTxid(key, txid)) return 'skip'
  if (number < vout || (number === vout && owner < userId)) return 'seek'
  return number === vout && owner === userId ? 'match' : 'skip'
}
