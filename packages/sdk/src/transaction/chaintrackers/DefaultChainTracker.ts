import type ChainTracker from '../ChainTracker.js'
import { defaultHttpClient } from '../http/DefaultHttpClient.js'
import { publicBSVBroadcasterUrl } from '../BSVBroadcasterEndpoints.js'

const HASH = /^[0-9a-f]{64}$/i
function validHeight(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 0x7fffffff
  )
}

/** Uses the active-chain header at the requested height from BSVA ChainTracks v2. */
export function defaultChainTracker(): ChainTracker {
  const url = `${publicBSVBroadcasterUrl()}/chaintracks/v2`
  const client = defaultHttpClient()
  return {
    async isValidRootForHeight(root, height, signal) {
      if (typeof root !== 'string' || !HASH.test(root)) {
        throw new TypeError('Merkle root must be a 64-character hexadecimal string.')
      }
      if (!validHeight(height))
        throw new TypeError('Block height must be a nonnegative bounded integer.')
      const response = await client.request<{ height: number; merkleRoot: string }>(
        `${url}/header/height/${height}`,
        { method: 'GET', signal }
      )
      if (response.status === 404) return false
      if (
        !response.ok ||
        response.data?.height !== height ||
        typeof response.data.merkleRoot !== 'string' ||
        !HASH.test(response.data.merkleRoot)
      ) {
        throw new Error(`Failed to verify merkleroot for height ${height}.`)
      }
      return response.data.merkleRoot.toLowerCase() === root.toLowerCase()
    },
    async currentHeight(signal) {
      const response = await client.request<{ height: number }>(`${url}/height`, {
        method: 'GET',
        signal
      })
      if (!response.ok || !validHeight(response.data?.height))
        throw new Error('Failed to get current height from ChainTracks.')
      return response.data.height
    }
  }
}
