import { isHexTxid, sameProofTxid } from './entities/retainsTransactionProof'
import { WERR_BAD_REQUEST } from '../../sdk/WERR_errors'

type KeyCursor = {
  readonly key: unknown
  continue(key: IDBValidKey): Promise<KeyCursor | null>
}
type Index = {
  readonly keyPath: string | string[] | null
  readonly unique: boolean
  readonly multiEntry: boolean
  openKeyCursor(range: IDBKeyRange): Promise<KeyCursor | null>
}

/** Seek directly to the lexicographically next possible spelling. Skip
 * unrelated ranges, duplicate actions and all other profiles in one jump. */
export function nextSpelling(upper: string, lower: string, key: string): string | undefined {
  const branch = (i: number, c: string) => key.slice(0, i) + c + upper.slice(i + 1)
  let pivot = -1
  for (let i = 0; i < upper.length; i++) {
    if (i === key.length || key[i] < upper[i]) return branch(i, upper[i])
    if (key[i] === upper[i]) {
      if (key[i] !== lower[i]) pivot = i
      continue
    }
    if (key[i] < lower[i]) return branch(i, lower[i])
    if (key[i] > lower[i]) break
  }
  return pivot < 0 ? undefined : branch(pivot, lower[pivot])
}

export async function transactionSpellingsIdb(index: Index, userId: number, txid: string): Promise<string[]> {
  if (!isHexTxid(txid) || !/[a-f]/i.test(txid)) return []
  if (index.unique || index.multiEntry || JSON.stringify(index.keyPath) !== '["txid","userId"]')
    throw new WERR_BAD_REQUEST('The transaction index is unavailable.')
  const keys: string[] = []
  const upper = txid.toUpperCase(),
    lower = txid.toLowerCase()
  let cursor = await index.openKeyCursor(IDBKeyRange.bound([upper, userId], [lower, userId]))
  for (let visits = 0; cursor && keys.length < 2 && visits <= 256; visits++) {
    if (visits === 256) throw new WERR_BAD_REQUEST('Cannot verify the stored transaction identity.')
    const [key, id] = spellingCursorKey(cursor.key)
    const matches = isOtherSpelling(key, txid)
    if (matches && id < userId) {
      cursor = await cursor.continue([key, userId])
      continue
    }
    if (matches && id === userId) keys.push(key)
    const next = nextSpelling(upper, lower, key)
    if (!next || keys.length === 2) break
    cursor = await cursor.continue([next, userId])
  }
  return keys
}

function spellingCursorKey(value: unknown): [string, number] {
  if (!Array.isArray(value) || typeof value[0] !== 'string' || typeof value[1] !== 'number')
    throw new WERR_BAD_REQUEST('Cannot verify the stored transaction identity.')
  return [value[0], value[1]]
}

function isOtherSpelling(key: string, txid: string): boolean {
  return key !== txid && sameProofTxid(key, txid)
}
