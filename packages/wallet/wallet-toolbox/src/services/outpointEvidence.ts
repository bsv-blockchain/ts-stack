import { MerklePath } from '@bsv/sdk'
import type { BlockHeader, GetMerklePathResult, WalletServices } from '../sdk/WalletServices.interfaces'

/** Local data is a hint. The caller still checks the transaction ID and active-chain inclusion. */
export type RetainedOutpointEvidence = (
  txid: string
) => Promise<{ rawTx: number[]; merklePath: MerklePath } | undefined>

// Private to the provider and query pipeline. This marker survives the
// observation snapshot and is never copied onto a wallet result.
export const restrictedOutpoint = Symbol('restrictedOutpoint')

// Authenticated evidence purchases share one wallet budget. Keep them sequential
// so a denial or an unanswered submission rules out every subsequent payment.
export const serialEvidenceProviders = new WeakSet<object>()

export function outpointOperatorNames(providers: readonly { name: string }[]): string[] {
  if (providers.length > 4) throw new RangeError('At most four outpoint providers may be configured')
  const names = providers.map(provider => provider.name)
  if (
    names.some(name => typeof name !== 'string' || name.length === 0 || name.length > 128 || /\p{Cc}/u.test(name)) ||
    new Set(names).size !== names.length
  )
    throw new TypeError('Outpoint sources require distinct operator names')
  return names
}

interface Evidence {
  name: string
  transaction?: Uint8Array
  path?: Uint8Array
  header?: BlockHeader
}

// Keep a bounded working set per wallet view, never a status or an unspent assertion.
// Serialized copies cannot be changed by a provider or a consumer. A later read must
// still validate the proof against the wallet's current chain.
const evidenceByView = new WeakMap<WalletServices, Map<string, Evidence>>()
const maxBytes = 4 * 1024 * 1024
const size = (entry: Evidence) => (entry.transaction?.length ?? 0) + (entry.path?.length ?? 0)

export function retainEvidence(
  services: WalletServices,
  txid: string,
  rawTx: number[] | undefined,
  proof: GetMerklePathResult | undefined,
  name: string
): void {
  if (rawTx && rawTx.length > maxBytes) return
  const entries = evidenceByView.get(services) ?? new Map<string, Evidence>()
  const retained = entries.get(txid)
  const next: Evidence = {
    name,
    transaction: rawTx ? Uint8Array.from(rawTx) : retained?.transaction,
    path: proof?.merklePath ? Uint8Array.from(proof.merklePath.toBinary()) : retained?.path,
    header: proof ? proof.header && { ...proof.header } : retained?.header
  }
  let bytes = size(next)
  if (bytes > maxBytes) return
  entries.delete(txid)
  for (const entry of entries.values()) bytes += size(entry)
  for (const [key, entry] of entries) {
    if (entries.size < 64 && bytes <= maxBytes) break
    entries.delete(key)
    bytes -= size(entry)
  }
  entries.set(txid, next)
  evidenceByView.set(services, entries)
}

export function retainedTransaction(services: WalletServices, txid: string) {
  const entry = evidenceByView.get(services)?.get(txid)
  return entry?.transaction && { txid, rawTx: Array.from(entry.transaction), name: entry.name }
}

export function retainedProof(services: WalletServices, txid: string): GetMerklePathResult | undefined {
  const entry = evidenceByView.get(services)?.get(txid)
  return (
    entry?.path && {
      name: entry.name,
      merklePath: MerklePath.fromBinary(Array.from(entry.path)),
      header: entry.header && { ...entry.header }
    }
  )
}
