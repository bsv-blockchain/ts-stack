import { publicBSVBroadcasterUrl } from '../BSVBroadcasterEndpoints.js'
import SatoshisPerKilobyte from './SatoshisPerKilobyte.js'
import Transaction from '../Transaction.js'
import { defaultHttpClient } from '../http/DefaultHttpClient.js'
import type { HttpClient } from '../http/HttpClient.js'

/** Where a {@link LivePolicy} reads its fee rate. */
export interface LivePolicyOptions {
  /**
   * An ARC-compatible policy endpoint answering `{ policy: { miningFee: { satoshis, bytes } } }`,
   * such as the `/v1/policy` route of the broadcaster in use. Default: the BSVA mainnet Broadcaster.
   */
  policyUrl?: string
  /**
   * The HTTP client for the policy request. Default: `defaultHttpClient()` at request time.
   * For an ARC deployment that requires authentication on `/v1/policy`, wrap a client to add
   * the header, for example
   * `{ request: async (url, o) => await base.request(url, { ...o, headers: { ...o.headers, Authorization: auth } }) }`.
   */
  httpClient?: HttpClient
}

/**
 * Represents a live fee policy that fetches current rates from an ARC policy endpoint
 * (BSVA mainnet Broadcaster unless configured). Extends SatoshisPerKilobyte to reuse transaction size
 * calculation logic.
 *
 * `LivePolicy.getInstance()`, which `Transaction.fee()` uses by default, always reads
 * the BSVA mainnet policy endpoint. Pass a configured instance to use another network.
 *
 * @example
 * // Fee rate from a testnet ARC instead of mainnet:
 * await tx.fee(new LivePolicy(undefined, { policyUrl: 'https://testnet-arc.example/v1/policy' }))
 */
export default class LivePolicy extends SatoshisPerKilobyte {
  private static readonly ARC_POLICY_URL = `${publicBSVBroadcasterUrl()}/policy`
  private static instance: LivePolicy | null = null
  private cachedRate: number | null = null
  private cacheTimestamp: number = 0
  private readonly cacheValidityMs: number
  private readonly policyUrl: string
  private readonly httpClient?: HttpClient

  /**
   * Constructs an instance of the live policy fee model.
   *
   * @param {number} cacheValidityMs - How long to cache the fee rate in milliseconds (default: 5 minutes)
   * @param {LivePolicyOptions} options - The policy endpoint and HTTP client to use
   */
  constructor(cacheValidityMs: number = 5 * 60 * 1000, options: LivePolicyOptions = {}) {
    super(100) // Initialize with dummy value, will be overridden by fetchFeeRate
    if (!Number.isSafeInteger(cacheValidityMs) || cacheValidityMs < 0) {
      throw new RangeError('cacheValidityMs must be a non-negative safe integer')
    }
    this.cacheValidityMs = cacheValidityMs
    const { policyUrl = LivePolicy.ARC_POLICY_URL, httpClient } = options
    if (typeof policyUrl !== 'string' || !isHttpUrl(policyUrl)) {
      throw new TypeError('policyUrl must be an http(s) URL')
    }
    if (httpClient !== undefined && typeof httpClient?.request !== 'function') {
      throw new TypeError('httpClient must have request()')
    }
    this.policyUrl = policyUrl
    this.httpClient = httpClient
  }

  /**
   * Gets the singleton instance of LivePolicy to ensure cache sharing across the application.
   *
   * @param {number} cacheValidityMs - How long to cache the fee rate in milliseconds (default: 5 minutes)
   * @returns The singleton LivePolicy instance
   */
  static getInstance(cacheValidityMs: number = 5 * 60 * 1000): LivePolicy {
    LivePolicy.instance ??= new LivePolicy(cacheValidityMs)
    return LivePolicy.instance
  }

  /**
   * Fetches the current fee rate from the configured policy endpoint.
   *
   * @returns The current satoshis per kilobyte rate
   */
  private async fetchFeeRate(): Promise<number> {
    const now = Date.now()

    // Return cached rate if still valid
    if (this.cachedRate !== null && now - this.cacheTimestamp < this.cacheValidityMs) {
      return this.cachedRate
    }

    try {
      const response = await (this.httpClient ?? defaultHttpClient()).request<unknown>(
        this.policyUrl,
        {
          method: 'GET',
          headers: { Accept: 'application/json' }
        }
      )
      if (!response.ok) {
        throw new Error('Fee-policy provider request failed')
      }

      const responseData = response.data as {
        policy?: { miningFee?: { satoshis?: unknown; bytes?: unknown } }
      }
      const satoshis = responseData?.policy?.miningFee?.satoshis
      const bytes = responseData?.policy?.miningFee?.bytes

      if (
        !Number.isSafeInteger(satoshis) ||
        (satoshis as number) < 1 ||
        (satoshis as number) > 21e14 ||
        !Number.isSafeInteger(bytes) ||
        (bytes as number) < 1 ||
        (bytes as number) > 1_000_000_000
      ) {
        throw new Error('Invalid policy response format')
      }

      // Convert to satoshis per kilobyte
      const rate = ((satoshis as number) / (bytes as number)) * 1000
      if (!Number.isFinite(rate) || rate <= 0 || rate > 1_000_000_000) {
        throw new Error('Invalid policy fee rate')
      }

      // Cache the result
      this.cachedRate = rate
      this.cacheTimestamp = now

      return rate
    } catch {
      // If we have a cached rate, use it as fallback
      if (this.cachedRate !== null) {
        console.warn('Failed to fetch live fee rate; using cached value.')
        return this.cachedRate
      }

      // Otherwise, use a reasonable default (100 sat/kb)
      console.warn('Failed to fetch live fee rate; using default 100 sat/kb.')
      return 100
    }
  }

  /**
   * Computes the fee for a given transaction using the current live rate.
   * Overrides the parent method to use dynamic rate fetching.
   *
   * @param tx The transaction for which a fee is to be computed.
   * @returns The fee in satoshis for the transaction.
   */
  override async computeFee(tx: Transaction): Promise<number> {
    const rate = await this.fetchFeeRate()
    // Update the value property so parent's computeFee uses the live rate
    this.value = rate
    return super.computeFee(tx)
  }
}

/** True when `value` parses as an absolute http: or https: URL with a host. */
function isHttpUrl(value: string): boolean {
  try {
    const { protocol, hostname } = new URL(value)
    return (protocol === 'http:' || protocol === 'https:') && hostname !== ''
  } catch {
    return false
  }
}
