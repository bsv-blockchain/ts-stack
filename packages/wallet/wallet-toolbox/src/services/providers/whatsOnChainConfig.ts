import type { WhatsOnChainConfig } from '@bsv/sdk'

/** Configuration options of the toolbox WhatsOnChain provider. */
export interface WalletToolboxWhatsOnChainConfig extends WhatsOnChainConfig {
  /**
   * Optional request-start gate, for example the shared keyless public-rate
   * scheduler. A gate that receives an aborted `signal` rejects without a start.
   *
   * By default the header-by-hash and chain-info reads wait on it, and so do
   * UTXO-status reads without an API key. Set `gateEveryRequest` to make every
   * request start wait on it.
   */
  requestGate?: (signal?: AbortSignal) => Promise<void>
  /**
   * Await `requestGate` before every request start, with or without an API
   * key, retries included. Defaults to false. Has no effect without a
   * `requestGate`.
   */
  gateEveryRequest?: boolean
  /** Whole-request deadline applied to every explorer call. Defaults to 30 seconds. */
  requestTimeoutMsecs?: number
  /**
   * API base URL for the chain, including its network path, such as
   * `https://api.whatsonchain.com/v1/bsv/main`. Defaults to the public endpoint
   * for the chain. A configured `apiKey` is sent to this URL in the
   * `Authorization` header, so it must be an endpoint trusted with that key.
   * HTTPS is required except on localhost.
   */
  url?: string
}
