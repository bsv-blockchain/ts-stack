import { GoChaintracksServiceClient } from '@bsv/wallet-toolbox'

/** Leave the selected network's existing provider unchanged unless explicitly configured. */
export function configuredChaintracks(
  chain: 'main' | 'test' | 'ttn' | 'tstn',
  endpoint?: string
) {
  if (endpoint === undefined) return undefined
  const url = URL.parse(endpoint)
  if (
    chain !== 'main' ||
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith('/v2')
  ) {
    throw new Error(
      'WALLET_STORAGE_CHAINTRACKS_URL requires a mainnet HTTPS v2 endpoint without credentials, query or fragment.'
    )
  }
  return new GoChaintracksServiceClient(chain, url.href)
}
