import { WalletErrorFromJson } from '../../sdk/WalletErrorFromJson'
import { WERR_INVALID_OPERATION, WERR_NETWORK_CHAIN } from '../../sdk/WERR_errors'
import type { RequestSyncChunkArgs, ProcessSyncChunkResult } from '../../sdk/WalletStorage.interfaces'
import type { TableSettings } from '../schema/tables'

const supportedChains = new Set(['main', 'test', 'stn', 'ttn', 'tstn', 'regtest', 'mock'])

/** Operational wallet sync networks; portable archive formats have separate contracts. */
export function isSyncChain(chain: unknown): chain is TableSettings['chain'] {
  return typeof chain === 'string' && supportedChains.has(chain)
}

/** Read-only preflight, before user registration or a destination checkpoint is created. */
export function assertSyncNetwork(reader: TableSettings, writer: TableSettings): void {
  if (!isSyncChain(reader.chain) || !isSyncChain(writer.chain) || reader.chain !== writer.chain) {
    throw new WERR_NETWORK_CHAIN('Live sync requires matching declared network chains on both storage providers.')
  }
}

/**
 * A returned failure has precedence over counters, completion and checkpoint hints.
 * Shipped providers normally throw; external providers may use the public error field.
 */
export function throwSyncResultError(result: ProcessSyncChunkResult): void {
  const error = result?.error
  if (error != null) {
    if (error instanceof Error) throw error
    throw WalletErrorFromJson(error)
  }
  if (
    typeof result?.done !== 'boolean' ||
    !Number.isSafeInteger(result.inserts) ||
    result.inserts < 0 ||
    !Number.isSafeInteger(result.updates) ||
    result.updates < 0
  ) {
    throw new WERR_INVALID_OPERATION(
      'Sync provider returned an invalid acknowledgement. Resume from its durable checkpoint.'
    )
  }
}

/** An unfinished page must advance durable progress, never spin on a provider's empty success. */
export function assertSyncProgress(before: RequestSyncChunkArgs, after: RequestSyncChunkArgs): void {
  const sameSince = before.since?.getTime() === after.since?.getTime()
  if (sameSince && after.offsets.every((entry, index) => entry.offset === before.offsets[index]?.offset)) {
    throw new WERR_INVALID_OPERATION(
      'Sync provider reported an unfinished page without advancing its durable checkpoint.'
    )
  }
}
