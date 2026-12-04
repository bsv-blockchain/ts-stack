import { check, encodeCanonical, type EpicScheme } from '../core/index.js'
import { bytes } from '../profiles/terms.js'
import { digest, hex } from '../protocol/invoices.js'
import { type EpicMap } from '../core/index.js'
/** All reads and writes in the callback must commit together or roll back. */
export interface AttemptTransaction {
  getBytes(key: string): Uint8Array | undefined
  putBytes(key: string, value: Uint8Array): void
  get(key: string): EpicMap | undefined
  put(key: string, value: EpicMap): void
}
export interface AttemptStore {
  /** The callback is synchronous and retryable. Keep network, wallet and other external effects outside it. */
  transaction<T>(fn: (tx: AttemptTransaction) => T): Promise<T> | T
}

/** A local branch identity never changes the wire transcript or overlay query. */
export function checkoutNamespace(scheme: EpicScheme, chain: Uint8Array, branch?: string) {
  const prefix = scheme + '/' + hex(bytes(chain, 32))
  if (branch === undefined) {
    check(
      scheme === 'epic-unsafe',
      'a certified service requires an independently verified branch identity'
    )
    return prefix
  }
  check(
    typeof branch === 'string' && branch.length > 0 && branch.length <= 512,
    'invalid branch identity'
  )
  return prefix + '/' + hex(digest(encodeCanonical(branch)))
}
