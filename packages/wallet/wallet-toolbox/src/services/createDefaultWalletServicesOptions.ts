import { Chain } from '../sdk/types'
import { WalletServicesOptions } from '../sdk/WalletServices.interfaces'
import { randomBytesHex } from '../utility/utilityHelpers'
import { ChaintracksClientApi } from './chaintracker/chaintracks/Api/ChaintracksClientApi'
import { ChaintracksServiceClient } from './chaintracker/chaintracks/ChaintracksServiceClient'
import { GoChaintracksServiceClient } from './chaintracker/chaintracks/GoChaintracksServiceClient'
import {
  publicArcadeUrl,
  regtestArcadeUrl,
  regtestChaintracksUrl,
  stnArcadeUrl,
  stnChaintracksUrl,
  tstnArcadeUrl,
  tstnChaintracksUrl
} from './networkConfig'

// Package entry points export this module, not networkConfig: re-export the public regtest helpers.
export { regtestArcadeUrl, regtestChaintracksUrl }

function stripTrailingSlash(value: string): string {
  let end = value.length
  while (end > 0 && value[end - 1] === '/') end--
  return value.slice(0, end)
}

function configuredChaintracksClient(chain: Chain, serviceUrl: string): ChaintracksClientApi {
  let path = ''
  try {
    path = stripTrailingSlash(new URL(serviceUrl).pathname)
  } catch {
    // Preserve the legacy client's existing validation/error behavior for an
    // operator-supplied non-URL value.
  }
  if (path.endsWith('/v2')) return new GoChaintracksServiceClient(chain, serviceUrl)
  return new ChaintracksServiceClient(chain, serviceUrl)
}

/** Uses BSVA ChainTracks v2 on public networks in Node and browser runtimes. */
export function createDefaultChaintracksClient(chain: Exclude<Chain, 'mock'>): ChaintracksClientApi {
  switch (chain) {
    case 'main':
    case 'test':
    case 'ttn':
      return new GoChaintracksServiceClient(chain, arcadeDefaultUrl(chain)!, {
        apiPrefix: '/chaintracks/v2'
      })
    case 'stn':
      return configuredChaintracksClient(chain, stnChaintracksUrl())
    case 'tstn':
      return configuredChaintracksClient(chain, tstnChaintracksUrl())
    case 'regtest':
      return configuredChaintracksClient(chain, regtestChaintracksUrl())
  }
}

export function createDefaultWalletServicesOptions(
  ...[
    chain,
    arcCallbackUrl,
    arcCallbackToken,
    taalArcApiKey,
    gorillaPoolArcApiKey,
    bitailsApiKey,
    deploymentId,
    chaintracks,
    arcadeUrl,
    arcadeApiKey,
    arcadeCallbackToken
  ]: [
    chain: Chain,
    /** @deprecated Legacy ARC webhook destination. */
    arcCallbackUrl?: string,
    /** @deprecated Legacy ARC webhook token. Use arcadeCallbackToken for Broadcaster SSE. */
    arcCallbackToken?: string,
    /** @deprecated Enables the TAAL ARC compatibility adapter. */
    taalArcApiKey?: string,
    /** @deprecated Enables the GorillaPool ARC compatibility adapter. */
    gorillaPoolArcApiKey?: string,
    /** @deprecated Enables the Bitails compatibility adapter. */
    bitailsApiKey?: string,
    deploymentId?: string,
    chaintracks?: ChaintracksClientApi,
    /**
     * BSVA Broadcaster endpoint. Public networks use their public deployment. Private
     * networks use the configured deployment. An explicit empty string disables it.
     */
    arcadeUrl?: string,
    /** Server-level API key (Bearer) for the Arcade endpoint, if it requires auth. */
    arcadeApiKey?: string,
    /**
     * Stable SSE callback token. Must match the Monitor's `callbackToken` so Arcade routes
     * each broadcast transaction's status events to this wallet's `/events` subscription.
     */
    arcadeCallbackToken?: string
  ]
): WalletServicesOptions {
  if (chain === 'mock') {
    throw new Error("createDefaultWalletServicesOptions does not support 'mock' chain. Use MockServices directly.")
  }

  deploymentId ||= `wallet-toolbox-${randomBytesHex(16)}`

  chaintracks ||= createDefaultChaintracksClient(chain)

  const o: WalletServicesOptions = {
    chain,
    taalApiKey: undefined,
    bsvExchangeRate: {
      timestamp: new Date('2025-08-31'),
      base: 'USD',
      rate: 26.17
    },
    bsvUpdateMsecs: 1000 * 60 * 15, // 15 minutes
    fiatExchangeRates: {
      timestamp: new Date('2025-08-31'),
      base: 'USD',
      rates: {
        USD: 1,
        GBP: 0.7528,
        EUR: 0.8558
      },
      rateTimestamps: {
        USD: new Date('2025-08-31'),
        GBP: new Date('2025-08-31'),
        EUR: new Date('2025-08-31')
      }
    },
    chaintracksFiatExchangeRatesUrl: 'https://mainnet-chaintracks.babbage.systems/getFiatExchangeRates',
    fiatUpdateMsecs: 1000 * 60 * 60 * 24, // 24 hours
    disableMapiCallback: true, // MAPI callback's are deprecated. Rely on WalletMonitor by default.
    exchangeratesapiKey: undefined,
    chaintracks,
    // Arcade uses EF at /tx. Legacy ARC uses BEEF at /v1/tx and has no
    // compatible TTN or regtest endpoint, so do not install it as their fallback.
    arcUrl: taalArcApiKey || arcCallbackUrl || arcCallbackToken ? legacyTaalUrl(chain) : '',
    arcConfig: {
      apiKey: taalArcApiKey ?? undefined,
      deploymentId,
      callbackUrl: arcCallbackUrl ?? undefined,
      callbackToken: arcCallbackToken ?? undefined
    },
    arcGorillaPoolUrl:
      gorillaPoolArcApiKey || arcCallbackUrl || arcCallbackToken ? legacyGorillaPoolUrl(chain) : undefined,
    arcGorillaPoolConfig: {
      apiKey: gorillaPoolArcApiKey ?? undefined,
      deploymentId,
      callbackUrl: arcCallbackUrl ?? undefined,
      callbackToken: arcCallbackToken ?? undefined
    },
    bitailsApiKey
  }

  const resolvedArcadeUrl = arcadeUrl ?? arcadeDefaultUrl(chain)
  if (resolvedArcadeUrl != null && resolvedArcadeUrl !== '') {
    o.arcadeUrl = resolvedArcadeUrl
    o.arcadeConfig = {
      apiKey: arcadeApiKey ?? undefined,
      deploymentId,
      // SSE (pull) flow: token scopes the /events subscription; no webhook callbackUrl
      // (Arcade rejects private/loopback URLs). Must match Monitor.options.callbackToken.
      callbackToken:
        arcadeCallbackToken ?? (arcadeUrl || chain === 'ttn' || chain === 'regtest' ? arcCallbackToken : undefined)
    }
  }

  return o
}

/**
 * Default Arcade (bsv-blockchain/arcade) endpoint per chain.
 * Returns undefined when no public default is known for the chain.
 */
export function arcadeDefaultUrl(chain: Chain): string | undefined {
  switch (chain) {
    case 'main':
    case 'test':
    case 'ttn':
      return publicArcadeUrl(chain)
    case 'stn':
      return stnArcadeUrl()
    case 'tstn':
      // Private per-deployment endpoint supplied via TSTN_ARCADE_URL (undefined when unset).
      return tstnArcadeUrl()
    case 'regtest':
      // Private per-deployment endpoint supplied via REGTEST_ARCADE_URL (undefined when unset).
      return regtestArcadeUrl()
    case 'mock':
      return undefined
  }
}

/** @deprecated Legacy ARC service URL, for explicit compatibility use. */
export const arcDefaultUrl = legacyTaalUrl

/** @internal Endpoint used only by explicitly configured legacy clients. */
export function legacyTaalUrl(chain: Chain): string {
  switch (chain) {
    case 'main':
      return 'https://arc.taal.com'
    case 'test':
      return 'https://arc-test.taal.com'
    case 'stn':
      return stnArcadeUrl() ?? ''
    case 'ttn':
      return ''
    case 'tstn':
      // Private per-deployment endpoint supplied via TSTN_ARCADE_URL ('' when unset).
      return tstnArcadeUrl() ?? ''
    case 'regtest':
      // Regtest deployments run Arcade (EF at /tx), not legacy ARC (BEEF at /v1/tx).
      return ''
    case 'mock':
      return ''
  }
}

/** @deprecated Legacy ARC service URL, for explicit compatibility use. */
export const arcGorillaPoolUrl = legacyGorillaPoolUrl

/** @internal Endpoint used only by explicitly configured legacy clients. */
export function legacyGorillaPoolUrl(chain: Chain): string | undefined {
  return chain === 'main' ? 'https://arc.gorillapool.io' : undefined
}
