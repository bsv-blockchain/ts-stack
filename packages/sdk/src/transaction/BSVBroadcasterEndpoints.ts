/** Public BSV Association Broadcaster deployments, including their ChainTracks v2 API. */
export function publicBSVBroadcasterUrl(network: 'main' | 'test' | 'ttn' = 'main'): string {
  switch (network) {
    case 'main':
      return 'https://arcade-v2-us-1.bsvblockchain.tech'
    case 'test':
      return 'https://arcade-v2-testnet-us-1.bsvblockchain.tech'
    case 'ttn':
      return 'https://arcade-v2-ttn-us-1.bsvblockchain.tech'
  }
}
