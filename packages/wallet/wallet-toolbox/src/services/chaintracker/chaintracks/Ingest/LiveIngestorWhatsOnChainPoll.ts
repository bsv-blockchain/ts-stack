import { promiseFromSync, mapAwaitFromSync } from '../../../../utility/promiseFromSync'
import { BlockHeader, Chain } from '../../../../sdk'
import { wait } from '../../../../utility/utilityHelpers'
import { LiveIngestorBase, LiveIngestorBaseOptions } from './LiveIngestorBase'
import {
  WhatsOnChainServicesBackend as WhatsOnChainServices,
  WhatsOnChainServicesOptions,
  WocGetHeadersHeader,
  wocGetHeadersHeaderToBlockHeader
} from './WhatsOnChainServices'
import { ChaintracksFetchError } from '../util/ChaintracksFetch'
import { safeDiagnostic } from '../util/safeDiagnostic'

export interface LiveIngestorWhatsOnChainOptions extends LiveIngestorBaseOptions, WhatsOnChainServicesOptions {
  /**
   * Maximum msces of "normal" time with no ping received from connected WoC service.
   */
  idleWait: number | undefined
  /**
   * Which chain is being tracked: main, test, or stn.
   */
  chain: Chain
  /**
   * WhatsOnChain.com API Key
   * https://docs.taal.com/introduction/get-an-api-key
   * If unknown or empty, maximum request rate is limited.
   * https://developers.whatsonchain.com/#rate-limits
   */
  apiKey?: string
  /**
   * Request timeout for GETs to https://api.whatsonchain.com/v1/bsv
   */
  timeout: number
  /**
   * User-Agent header value for requests to https://api.whatsonchain.com/v1/bsv
   */
  userAgent: string
  /**
   * Enable WhatsOnChain client cache option.
   */
  enableCache: boolean
  /**
   * How long chainInfo is considered still valid before updating (msecs).
   */
  chainInfoMsecs: number
  /**
   * Initial delay before retrying a failed polling request.
   */
  retryWait?: number
  /**
   * Maximum delay before retrying repeated failed polling requests.
   */
  retryWaitMax?: number
  /** Maximum number of validated headers retained for the consumer. Defaults to 4096. */
  maxQueuedHeaders?: number
}

/**
 * Reports new headers by polling periodically.

 */
class LiveIngestorWhatsOnChainPoll extends LiveIngestorBase {
  static createLiveIngestorWhatsOnChainOptions(chain: Chain): LiveIngestorWhatsOnChainOptions {
    const options: LiveIngestorWhatsOnChainOptions = {
      ...WhatsOnChainServices.createWhatsOnChainServicesOptions(chain),
      ...LiveIngestorBase.createLiveIngestorBaseOptions(chain),
      idleWait: 100000,
      retryWait: 5000,
      retryWaitMax: 120000,
      maxQueuedHeaders: 4096
    }
    return options
  }

  idleWait: number
  retryWait: number
  retryWaitMax: number
  maxQueuedHeaders: number
  woc: WhatsOnChainServices
  done: boolean = false

  constructor(options: LiveIngestorWhatsOnChainOptions) {
    super(options)
    this.idleWait = options.idleWait ?? 100000
    this.retryWait = options.retryWait ?? 5000
    this.retryWaitMax = options.retryWaitMax ?? 120000
    this.maxQueuedHeaders = options.maxQueuedHeaders ?? 4096
    this.validatePositiveOption(this.idleWait, 'idleWait', 24 * 60 * 60 * 1000)
    this.validatePositiveOption(this.retryWait, 'retryWait', 60 * 60 * 1000)
    this.validatePositiveOption(this.retryWaitMax, 'retryWaitMax', 24 * 60 * 60 * 1000)
    this.validatePositiveOption(this.maxQueuedHeaders, 'maxQueuedHeaders', 100000)
    this.woc = new WhatsOnChainServices(options)
  }

  getHeaderByHash(hash: string): Promise<BlockHeader | undefined> {
    return mapAwaitFromSync(
      () => this.woc.getHeaderByHash(hash),
      header => {
        return header
      }
    )
  }

  async startListening(liveHeaders: BlockHeader[]): Promise<void> {
    this.done = false
    let lastHeaders: WocGetHeadersHeader[] = []
    let failureCount = 0

    while (!this.done) {
      let headers: WocGetHeadersHeader[]
      try {
        headers = await this.woc.getHeaders()
        failureCount = 0
      } catch (error: unknown) {
        failureCount++
        const retryMsecs = this.getRetryWaitMsecs(error, failureCount)
        this.log(
          `LiveIngestorWhatsOnChainPoll getHeaders failed attempt=${failureCount} retryMsecs=${retryMsecs} error=${this.errorMessage(error)}`
        )
        await this.waitUnlessStopped(retryMsecs)
        continue
      }

      const newHeaders = headers.filter(
        h => !lastHeaders.some(lh => lh.hash === h.hash) && !liveHeaders.some(lh => lh.hash === h.hash)
      )

      for (const h of newHeaders) {
        const bh = wocGetHeadersHeaderToBlockHeader(h)
        if (liveHeaders.length >= this.maxQueuedHeaders) {
          this.log(`LiveIngestorWhatsOnChainPoll queue capacity ${this.maxQueuedHeaders} reached; dropping ${bh.hash}`)
          continue
        }
        liveHeaders.unshift({ ...bh })
      }

      lastHeaders = headers

      await this.waitUnlessStopped(this.idleWait)
    }
    this.log('LiveIngestorWhatsOnChainPoll stopped')
  }

  private getRetryWaitMsecs(error: unknown, failureCount: number): number {
    if (error instanceof ChaintracksFetchError && error.retryAfterMsecs != null) {
      return Math.min(Math.max(error.retryAfterMsecs, 0), this.retryWaitMax)
    }
    const multiplier = Math.min(2 ** (failureCount - 1), 16)
    return Math.min(this.retryWait * multiplier, this.retryWaitMax)
  }

  private validatePositiveOption(value: number, name: string, maximum: number): void {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
      throw new Error(`${name} must be a positive safe integer no greater than ${maximum}`)
    }
  }

  private errorMessage(error: unknown): string {
    const message =
      error instanceof ChaintracksFetchError
        ? `${error.status} ${error.statusText}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error)
    return safeDiagnostic(message)
  }

  private async waitUnlessStopped(msecs: number): Promise<void> {
    let remaining = msecs
    while (remaining > 0 && !this.done) {
      const chunk = Math.min(1000, remaining)
      await wait(chunk)
      remaining -= chunk
    }
  }

  stopListening(): void {
    this.done = true
  }

  override shutdown(): Promise<void> {
    return promiseFromSync(() => {
      this.stopListening()
    })
  }
}

/** @internal Implementation used by the compatibility adapter. */
export { LiveIngestorWhatsOnChainPoll as LiveIngestorWhatsOnChainPollBackend }
export {
  /** @deprecated Configure a ChainTracks bulk or live source. */
  LiveIngestorWhatsOnChainPoll
}
