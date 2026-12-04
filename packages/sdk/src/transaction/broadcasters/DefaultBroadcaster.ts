import type Transaction from '../Transaction.js'
import type { BroadcastFailure, BroadcastResponse, Broadcaster } from '../Broadcaster.js'
import { publicBSVBroadcasterUrl } from '../BSVBroadcasterEndpoints.js'
import { defaultHttpClient } from '../http/DefaultHttpClient.js'
import { ARCBackend as ARC, type ArcConfig, submitArcTransaction } from './ARC.js'

// The single-transaction endpoint accepts the ARC JSON envelope and status fields.
class BSVBroadcaster implements Broadcaster {
  readonly #httpClient = defaultHttpClient()
  readonly #url: string

  constructor(network: 'main' | 'test') {
    this.#url = `${publicBSVBroadcasterUrl(network)}/tx`
  }

  async broadcast(tx: Transaction): Promise<BroadcastResponse | BroadcastFailure> {
    if (tx.inputs.some(input => !input.sourceTransaction?.outputs[input.sourceOutputIndex])) {
      return {
        status: 'error',
        code: 'ERR_MISSING_SOURCE_OUTPUT',
        description:
          'BSV Broadcaster requires the parent output for every input. Supply a BEEF or attach the source transactions before broadcasting.'
      }
    }
    return await submitArcTransaction(
      this.#httpClient,
      this.#url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        data: { rawTx: tx.toHexEF() }
      },
      tx,
      false
    )
  }

  private async *submitInOrder(txs: Transaction[]) {
    for (const tx of txs) yield this.broadcast(tx)
  }

  async broadcastMany(txs: Transaction[]): Promise<object[]> {
    // /txs returns aggregate counts and cannot confirm the identity of each accepted tx.
    // Preserve the per-transaction result contract and caller's dependency order.
    const results: object[] = []
    for await (const response of this.submitInOrder(txs)) results.push(response)
    return results
  }
}

export function defaultBroadcaster(isTestnet?: boolean): Broadcaster
/** @deprecated Passing legacy ARC configuration selects the original GorillaPool endpoint. */
export function defaultBroadcaster(isTestnet: boolean | undefined, config?: ArcConfig): Broadcaster
export function defaultBroadcaster(isTestnet = false, config?: ArcConfig): Broadcaster {
  // Never forward a credential, custom transport or callback supplied for the old
  // endpoint to a different operator, even when wrapped in a custom HTTP client.
  if (
    config != null &&
    (typeof config !== 'object' ||
      Object.getPrototypeOf(config) !== Object.prototype ||
      Reflect.ownKeys(config).length > 0)
  ) {
    return new ARC(
      isTestnet ? 'https://testnet.arc.gorillapool.io' : 'https://arc.gorillapool.io',
      config
    )
  }
  return new BSVBroadcaster(isTestnet ? 'test' : 'main')
}
