import { createPublicHTTPSFetch, isPublicNetworkAddress } from '@bsv/sdk'
import { check } from '../core/index.js'
import { endpointUrl } from '../profiles/terms.js'

const qualified = new WeakSet<typeof fetch>()
const dnsLimit = 32

function requestUrl(input: RequestInfo | URL): URL {
  check(
    typeof input === 'string' || input instanceof URL,
    'EPIC socket transport requires a URL and explicit request options'
  )
  return new URL(endpointUrl(typeof input === 'string' ? input : input.href))
}

function restrict(transport: typeof fetch): typeof fetch {
  const fetcher: typeof fetch = async (input, init) => {
    const url = requestUrl(input)
    const response = await transport(url, { ...init, credentials: 'omit', redirect: 'error' })
    check(
      !response.redirected && (response.status < 300 || response.status >= 400),
      'EPIC transport refused a redirect'
    )
    return response
  }
  qualified.add(fetcher)
  return fetcher
}

/** Node TLS, using the SDK's address-checked DNS resolver and pinned connection lookup. */
export function createNodeEpicFetch(): typeof fetch {
  check(
    typeof process !== 'undefined' &&
      typeof process.getBuiltinModule === 'function' &&
      typeof process.getBuiltinModule('node:https')?.request === 'function',
    'Node socket transport unavailable'
  )
  return restrict(createPublicHTTPSFetch())
}

export interface EpicPlatformSocket {
  /** Resolve A/AAAA on each request. Return all usable answers, without DNS search suffixes. */
  resolve(hostname: string, signal?: AbortSignal | null): Promise<readonly string[]>
  /**
   * Connect to one of the supplied addresses with no second DNS lookup and no redirect.
   * Authenticate TLS against url.hostname, using that host for SNI and HTTP authority.
   * Return the actual observed remote address. The bridge is part of the assessed host artifact.
   */
  connect(
    url: URL,
    addresses: readonly string[],
    init: RequestInit
  ): Promise<{ address: string; response: Response }>
}

/** Bridge for native apps and sandboxed clients with a trusted socket-capable host. */
export function createPlatformEpicFetch(socket: EpicPlatformSocket): typeof fetch {
  return restrict(async (input, init = {}) => {
    const url = requestUrl(input)
    init.signal?.throwIfAborted()
    const addresses = [...(await socket.resolve(url.hostname, init.signal))]
    init.signal?.throwIfAborted()
    check(
      addresses.length > 0 &&
        addresses.length <= dnsLimit &&
        addresses.every(isPublicNetworkAddress),
      'EPIC endpoint has a non-public DNS answer'
    )
    const { address, response } = await socket.connect(url, Object.freeze(addresses), init)
    check(addresses.includes(address), 'EPIC connection address was not approved')
    return response
  })
}

/** Reject plain fetch for production, including browser fetch and unchecked native redirects. */
export function requireEpicPublicTransport(fetcher: typeof fetch): void {
  check(qualified.has(fetcher), 'EPIC production requires a public-only socket transport')
}
