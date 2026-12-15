import { Chain } from '../../../sdk'
import { ChaintracksOptions } from './Api/ChaintracksApi'
import { Chaintracks } from './Chaintracks'
import { BulkIngestorCDNBabbage } from './Ingest/BulkIngestorCDNBabbage'
import {
  LiveIngestorWhatsOnChainOptions,
  LiveIngestorWhatsOnChainPollBackend as LiveIngestorWhatsOnChainPoll
} from './Ingest/LiveIngestorWhatsOnChainPoll'
import {
  BulkIngestorWhatsOnChainCdnBackend as BulkIngestorWhatsOnChainCdn,
  BulkIngestorWhatsOnChainOptions
} from './Ingest/BulkIngestorWhatsOnChainCdn'
import { ChaintracksFetchApi } from './Api/ChaintracksFetchApi'
import { BulkIngestorCDNOptions } from './Ingest/BulkIngestorCDN'
import { WhatsOnChainServicesOptions } from './Ingest/WhatsOnChainServices'
import { BulkFileDataManager, BulkFileDataManagerOptions } from './util/BulkFileDataManager'
import { ChaintracksFetch } from './util/ChaintracksFetch'
import { ChaintracksClientApi } from './Api/ChaintracksClientApi'
import { BulkIngestorChaintracks } from './Ingest/BulkIngestorChaintracks'
import { LiveIngestorChaintracksSSE } from './Ingest/LiveIngestorChaintracksSSE'
import { GoChaintracksServiceClient } from './GoChaintracksServiceClient'
import { publicArcadeUrl } from '../../networkConfig'
import type { BulkFileDataCacheApi, BulkFileDownloadBudgetApi } from './Api/BulkFileDataCacheApi'
import type { BulkFileDataValidatorApi } from './Api/BulkFileDataValidatorApi'

export interface ChaintracksSourceOptions {
  /** Preferred go-chaintracks or Arcade source. */
  chaintracks?: ChaintracksClientApi
  /** Disable the credential-free public Arcade default. */
  disableChaintracks?: boolean
  /** Maximum number of headers requested from the remote source at once. */
  remoteMaxHeadersPerRequest?: number
  /** Disable the configured CDN source without changing its URL. */
  disableCdn?: boolean
  /** @deprecated Explicit false enables the legacy WoC ingestors on mainnet/testnet. Default is disabled. */
  disableWhatsOnChain?: boolean
  /** Persistent checkpoint/cache storage used before any remote bulk download. */
  bulkFileCache?: BulkFileDataCacheApi
  /** Optional byte budget applied before remote bulk-file downloads. */
  bulkFileDownloadBudget?: BulkFileDownloadBudgetApi
  /** Optional complete-object validator; Node services should use a bounded worker implementation. */
  bulkFileDataValidator?: BulkFileDataValidatorApi
}

export type ChaintracksArgumentsTail = [
  /** @deprecated Configures WoC header ingestion. */
  whatsonchainApiKey?: string,
  maxPerFile?: number,
  maxRetained?: number,
  fetch?: ChaintracksFetchApi,
  cdnUrl?: string,
  liveHeightThreshold?: number,
  reorgHeightThreshold?: number,
  bulkMigrationChunkSize?: number,
  batchInsertLimit?: number,
  addLiveRecursionLimit?: number,
  sources?: ChaintracksSourceOptions
]

export type DefaultChaintracksArguments = [chain: Chain, ...options: ChaintracksArgumentsTail]

/**
 * Shared parameters for configuring Chaintracks ingestors.
 */
export interface ChaintracksIngestorParams {
  chain: Chain
  whatsonchainApiKey: string
  maxPerFile: number
  fetch: ChaintracksFetchApi
  cdnUrl: string
  addLiveRecursionLimit: number
  sources: ChaintracksSourceOptions
}

export interface ResolvedDefaultChaintracksParams extends ChaintracksIngestorParams {
  maxRetained: number
  liveHeightThreshold: number
  reorgHeightThreshold: number
  bulkMigrationChunkSize: number
  batchInsertLimit: number
}

export interface CreatedChaintracks<TStorage extends ChaintracksOptions['storage']> {
  chain: Chain
  maxPerFile: number
  fetch: ChaintracksFetchApi
  storage: TStorage
  chaintracks: Chaintracks
  available: Promise<void>
}

export function resolveDefaultChaintracksArguments(
  args: DefaultChaintracksArguments
): ResolvedDefaultChaintracksParams {
  const [
    chain,
    whatsonchainApiKey = '',
    maxPerFile = 100000,
    maxRetained = 2,
    fetch = new ChaintracksFetch(),
    cdnUrl = chain === 'main' || chain === 'test' ? 'https://cdn.projectbabbage.com/blockheaders/' : '',
    liveHeightThreshold = 2000,
    reorgHeightThreshold = 400,
    bulkMigrationChunkSize = 500,
    batchInsertLimit = 400,
    addLiveRecursionLimit = 36,
    sources = {}
  ] = args

  return {
    chain,
    whatsonchainApiKey,
    maxPerFile,
    maxRetained,
    fetch,
    cdnUrl,
    liveHeightThreshold,
    reorgHeightThreshold,
    bulkMigrationChunkSize,
    batchInsertLimit,
    addLiveRecursionLimit,
    sources
  }
}

export function toDefaultChaintracksArguments(params: ResolvedDefaultChaintracksParams): DefaultChaintracksArguments {
  const args: DefaultChaintracksArguments = [
    params.chain,
    params.whatsonchainApiKey,
    params.maxPerFile,
    params.maxRetained,
    params.fetch,
    params.cdnUrl,
    params.liveHeightThreshold,
    params.reorgHeightThreshold,
    params.bulkMigrationChunkSize,
    params.batchInsertLimit,
    params.addLiveRecursionLimit
  ]
  // Preserve the exact pre-resiliency positional tuple when no source options
  // were supplied. This keeps wrappers that inspect or forward arguments
  // byte-for-byte compatible while allowing the new options to be appended.
  if (Object.keys(params.sources).length > 0) args.push(params.sources)
  return args
}

export function createDefaultBulkFileDataManager(params: ResolvedDefaultChaintracksParams): BulkFileDataManager {
  const options: BulkFileDataManagerOptions = {
    chain: params.chain,
    fetch: params.fetch,
    maxPerFile: params.maxPerFile,
    maxRetained: params.maxRetained,
    fromKnownSourceUrl: params.cdnUrl,
    cache: params.sources.bulkFileCache,
    downloadBudget: params.sources.bulkFileDownloadBudget,
    validator: params.sources.bulkFileDataValidator
  }
  return new BulkFileDataManager(options)
}

export function createDefaultChaintracksStorageOptions(params: ResolvedDefaultChaintracksParams) {
  return {
    chain: params.chain,
    bulkFileDataManager: createDefaultBulkFileDataManager(params),
    liveHeightThreshold: params.liveHeightThreshold,
    reorgHeightThreshold: params.reorgHeightThreshold,
    bulkMigrationChunkSize: params.bulkMigrationChunkSize,
    batchInsertLimit: params.batchInsertLimit
  }
}

export function startChaintracks<TStorage extends ChaintracksOptions['storage']>(
  params: ResolvedDefaultChaintracksParams,
  options: ChaintracksOptions
): CreatedChaintracks<TStorage> {
  const chaintracks = new Chaintracks(options)
  return {
    chain: params.chain,
    fetch: params.fetch,
    maxPerFile: params.maxPerFile,
    storage: options.storage as TStorage,
    chaintracks,
    available: chaintracks.makeAvailable()
  }
}

export function createAndStartDefaultChaintracks<TStorage extends ChaintracksOptions['storage']>(
  args: DefaultChaintracksArguments,
  createOptions: (...args: DefaultChaintracksArguments) => ChaintracksOptions
): CreatedChaintracks<TStorage> {
  const params = resolveDefaultChaintracksArguments(args)
  const options = createOptions(...toDefaultChaintracksArguments(params))
  return startChaintracks<TStorage>(params, options)
}

/**
 * Builds the shared portion of ChaintracksOptions that all storage backends
 * (Knex, Idb, NoDb) have in common: the options shell and bulk/live ingestors.
 *
 * The caller is responsible for providing the storage implementation.
 */
export function buildChaintracksOptionsWithIngestors(
  params: ChaintracksIngestorParams,
  storage: ChaintracksOptions['storage']
): ChaintracksOptions {
  const { chain, whatsonchainApiKey, maxPerFile, fetch, cdnUrl, addLiveRecursionLimit, sources } = params

  const co: ChaintracksOptions = {
    chain,
    storage,
    bulkIngestors: [],
    liveIngestors: [],
    addLiveRecursionLimit,
    readonly: false
  }

  const jsonResource = `${chain}NetBlockHeaders.json`

  if (!sources.disableCdn && cdnUrl !== '') {
    const bulkCdnOptions: BulkIngestorCDNOptions = {
      chain,
      jsonResource,
      fetch,
      cdnUrl,
      maxPerFile
    }
    co.bulkIngestors.push(new BulkIngestorCDNBabbage(bulkCdnOptions))
  }

  const chaintracksSource =
    sources.chaintracks ?? (sources.disableChaintracks ? undefined : createPublicChaintracksSource(chain))
  if (chaintracksSource != null) {
    co.bulkIngestors.push(
      new BulkIngestorChaintracks({
        chain,
        jsonResource,
        chaintracks: chaintracksSource,
        maxHeadersPerRequest: sources.remoteMaxHeadersPerRequest
      })
    )
    co.liveIngestors.push(
      new LiveIngestorChaintracksSSE({
        chain,
        chaintracks: chaintracksSource
      })
    )
  }

  if ((chain === 'main' || chain === 'test') && legacyIngestEnabled(sources, whatsonchainApiKey)) {
    const wocOptions: WhatsOnChainServicesOptions = {
      chain,
      apiKey: whatsonchainApiKey,
      timeout: 30000,
      userAgent: 'BabbageWhatsOnChainServices',
      enableCache: true,
      chainInfoMsecs: 5000
    }

    const bulkOptions: BulkIngestorWhatsOnChainOptions = {
      ...wocOptions,
      jsonResource,
      idleWait: 5000,
      fetch
    }
    co.bulkIngestors.push(new BulkIngestorWhatsOnChainCdn(bulkOptions))

    const liveOptions: LiveIngestorWhatsOnChainOptions = {
      ...wocOptions,
      idleWait: 100000
    }
    co.liveIngestors.push(new LiveIngestorWhatsOnChainPoll(liveOptions))
  }

  if (co.bulkIngestors.length === 0 || co.liveIngestors.length === 0) {
    throw new Error(
      `ChainTracks ${chain} requires at least one bulk and live source. Configure sources.chaintracks for Teranode networks.`
    )
  }

  return co
}

function createPublicChaintracksSource(chain: Chain): ChaintracksClientApi | undefined {
  const serviceUrl = publicArcadeUrl(chain)
  if (serviceUrl == null) return undefined
  return new GoChaintracksServiceClient(chain, serviceUrl, {
    apiPrefix: '/chaintracks/v2'
  })
}

/** Interpret the original tri-state option only at the legacy ingestion boundary. */
function legacyIngestEnabled(options: { disableWhatsOnChain?: boolean }, apiKey: string): boolean {
  return options.disableWhatsOnChain === false || (options.disableWhatsOnChain == null && apiKey !== '')
}
