import { Chain } from '../sdk/types'
import { WERR_INVALID_PARAMETER } from '../sdk/WERR_errors'

/** Default remote storage per chain: BSVA's Go wallet storage servers. */
const defaultRemoteStorageUrls: Partial<Record<Chain, string>> = {
  main: 'https://go-wallet-us-1.bsvblockchain.tech',
  test: 'https://go-wallet-testnet-us-1.bsvblockchain.tech',
  ttn: 'https://go-wallet-ttn-us-1.bsvblockchain.tech',
  tstn: 'https://go-wallet-tstn-us-1.bsvblockchain.tech'
}

/**
 * Resolves the remote `StorageClient` endpoint for a wallet on `chain`.
 *
 * @param chain - Chain the wallet runs on.
 * @param parameter - Name of the caller's URL argument, used in the error.
 * @param url - Explicit endpoint URL; wins for every chain when non-empty.
 * @returns `url`, else BSVA's Go wallet storage for 'main', 'test', 'ttn' or 'tstn'.
 * @throws {WERR_INVALID_PARAMETER} When `url` is empty and `chain` has no default remote storage.
 */
export function remoteStorageUrl(chain: Chain, parameter: string, url?: string): string {
  if (url) return url
  const fallback = defaultRemoteStorageUrls[chain]
  if (fallback) return fallback
  throw new WERR_INVALID_PARAMETER(
    parameter,
    `provided for chain '${chain}': there is no default remote storage for this chain ` +
      `(defaults exist for main, test, ttn and tstn). Pass ${parameter} for a storage server on the same chain, ` +
      `or use local storage (Setup.createWalletSQLite, or SetupClient.createWalletIdb in a browser).`
  )
}
