import {
  Beef,
  SHIPBroadcaster,
  Transaction,
  Utils,
  type LookupQuestion,
  type LookupResolver,
  type OverlayBroadcastFacilitator
} from '@bsv/sdk'
import { readRegistration } from '../core/index.js'
import { validatePublicRegistration } from '../profiles/index.js'

export const EPIC_TOPIC = 'tm_epic'
export const EPIC_LOOKUP = 'ls_epic'
export type EpicMarkerParser = (tx: Transaction) => { digest: string; intrinsic: boolean }

export const parseEpicMarker: EpicMarkerParser = tx => {
  const record = readRegistration(tx)
  const { intrinsic } = validatePublicRegistration(tx, record)
  return { digest: Utils.toHex(Array.from(record.digest)), intrinsic }
}

export function epicLookupQuestion(hash: string): LookupQuestion {
  if (!/^[0-9a-f]{40}$/.test(hash)) throw new TypeError('Expected an expanded EPIC digest')
  return { service: EPIC_LOOKUP, query: { hash } }
}

export function readEpicQuestion(question: LookupQuestion): string {
  const q = question?.query
  if (
    question?.service !== EPIC_LOOKUP ||
    Object.keys(question).some(k => k !== 'service' && k !== 'query') ||
    q === null ||
    typeof q !== 'object' ||
    Array.isArray(q) ||
    Object.keys(q).length !== 1 ||
    !('hash' in q) ||
    !Object.hasOwn(q, 'hash') ||
    typeof q.hash !== 'string' ||
    !/^[0-9a-f]{40}$/.test(q.hash)
  )
    throw new TypeError('Invalid EPIC lookup')
  return q.hash
}

/** Bind the subject using strict framing before any profile or archival interpretation. */
export function epicSubject(beef: Uint8Array | number[]): Transaction {
  if (beef.length === 0 || beef.length > 32_000_000) throw new Error('Invalid EPIC evidence size')
  const bundle = Beef.fromBinaryStrict(beef)
  if (bundle.txs.length > 4096 || new Set(bundle.txs.map(t => t.txid)).size !== bundle.txs.length)
    throw new Error('Invalid EPIC evidence graph')
  const id = bundle.atomicTxid ?? bundle.txs.at(-1)?.txid
  const tx = id && bundle.findAtomicTransaction(id)
  if (!tx || tx.id('hex') !== id) throw new Error('Missing EPIC evidence subject')
  return tx
}

/** Publish original issuance and every later spend through the configured chain-scoped SHIP resolver. */
export function epicBroadcaster(
  resolver: LookupResolver,
  facilitator?: OverlayBroadcastFacilitator
) {
  if (!resolver) throw new TypeError('A chain-scoped SHIP resolver is required')
  return new SHIPBroadcaster([EPIC_TOPIC], {
    resolver,
    facilitator,
    requireAcknowledgmentFromAnyHostForTopics: [EPIC_TOPIC]
  })
}
