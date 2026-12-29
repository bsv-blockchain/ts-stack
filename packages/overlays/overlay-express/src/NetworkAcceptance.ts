import type { BroadcastFailure, Broadcaster } from '@bsv/sdk'
import { isTerminalBroadcastFailure } from './ProviderChainBroadcaster.js'

// Keep this set aligned with Wallet Toolbox's isNetworkAcceptance. An intake
// receipt or local store entry does not establish propagation.
const networkStates = new Set([
  'ACCEPTED_BY_NETWORK',
  'SEEN_ON_NETWORK',
  'SEEN_MULTIPLE_NODES',
  'MINED',
  'IMMUTABLE'
])

export function hasNetworkAcceptance(
  txStatus: unknown,
  status: unknown,
  competingTxs?: string[]
): boolean {
  return (
    typeof txStatus === 'string' &&
    networkStates.has(txStatus) &&
    (status === undefined ||
      (typeof status === 'number' &&
        Number.isSafeInteger(status) &&
        status >= 200 &&
        status < 300)) &&
    !competingTxs?.length
  )
}

export function pendingAcceptance(txid: string, txStatus?: string): BroadcastFailure {
  return {
    status: 'error',
    code: 'ERR_NETWORK_ACCEPTANCE_PENDING',
    description:
      'Network acceptance is unconfirmed. Check the original transaction before retrying.',
    txid,
    more: { terminal: false, txStatus }
  }
}

function validCompetitors(value: unknown, txid: string): boolean {
  if (value == null) return true
  if (!Array.isArray(value) || value.length > 100) return false
  const seen = new Set([txid.toLowerCase()])
  for (const id of value) {
    if (typeof id !== 'string' || !/^[0-9a-f]{64}$/i.test(id) || seen.has(id.toLowerCase()))
      return false
    seen.add(id.toLowerCase())
  }
  return true
}

function inconclusiveDetail(info: unknown): boolean {
  if (info === undefined) return false
  if (typeof info !== 'string') return true
  const detail = info.trim().toLowerCase()
  return (
    detail.startsWith('no network verdict') ||
    detail.startsWith('parent rejected') ||
    detail.includes('not final') ||
    detail.includes('non-final')
  )
}

// A service can label a timeout as REJECTED. Match the durable verdicts
// accepted by Wallet Toolbox, including conflicting input and policy evidence.
export function definitiveRejection(event: {
  txid?: string
  txStatus?: string
  extraInfo?: string
  status?: unknown
  competingTxs?: unknown
}): boolean {
  const { txid, txStatus, status, competingTxs, extraInfo } = event
  if (typeof txid !== 'string' || !/^[0-9a-f]{64}$/i.test(txid)) return false
  if (
    status !== undefined &&
    (typeof status !== 'number' || !Number.isSafeInteger(status) || status < 100 || status > 599)
  )
    return false
  if (!validCompetitors(competingTxs, txid)) return false
  if (txStatus === 'DOUBLE_SPEND_ATTEMPTED' || txStatus === 'SEEN_IN_ORPHAN_MEMPOOL') return true
  if (txStatus !== 'INVALID' && txStatus !== 'MALFORMED' && txStatus !== 'REJECTED') return false
  if (status === 476 || inconclusiveDetail(extraInfo)) return false
  return (
    txStatus !== 'REJECTED' ||
    status === 466 ||
    status === 471 ||
    (Array.isArray(competingTxs) && competingTxs.length > 0)
  )
}

// The engine forwards only failure.more. Carry a code selected here, never
// provider detail, across that boundary to the public submit handler.
export function classifyBroadcastFailures(provider: Broadcaster): Broadcaster {
  return {
    async broadcast(tx) {
      const result = await provider.broadcast(tx)
      if (result.status === 'success') return result
      const more = typeof result.more === 'object' && result.more !== null ? result.more : {}
      const refused = isTerminalBroadcastFailure(result)
      const submitCode = refused ? 'broadcast-refused' : 'broadcast-unavailable'
      return { ...result, more: { ...more, submitCode } }
    }
  }
}
