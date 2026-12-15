import { AuthFetch, type WalletInterface } from '@bsv/sdk'
import { paidOutpointProviders, paidSourcesForChain, type OutpointPaymentLimits } from './providers/paidOutpoints'
import { throwIfAborted } from './requestDeadline'
import {
  outpointOperatorNames,
  retainEvidence,
  retainedProof,
  retainedTransaction,
  type RetainedOutpointEvidence
} from './outpointEvidence'
import { queryOutpointStatuses, type OutpointProvider, type KnownOutpoint, type OutpointStatus } from './outpointStatus'
import { awaitFromSync, mapAwaitFromSync } from '../utility/promiseFromSync'
import {
  Transaction as BsvTransaction,
  Beef,
  ChainTracker,
  Telemetry,
  TelemetrySpan,
  WalletLoggerInterface
} from '@bsv/sdk'
import { Writer, toArray, toHex } from '@bsv/sdk/primitives/utils'
import { ServiceCollection, ServiceToCall } from './ServiceCollection'
import {
  legacyTaalUrl,
  legacyGorillaPoolUrl,
  createDefaultWalletServicesOptions
} from './createDefaultWalletServicesOptions'
import { WalletToolboxWhatsOnChainConfig, WhatsOnChainBackend as WhatsOnChain } from './providers/WhatsOnChain'
import { waitForWhatsOnChainPublicRate, waitOrAbort } from './providers/whatsOnChainPublicRate'
import {
  updateBsvMarketRate,
  updateChaintracksFiatExchangeRates,
  updateExchangeratesapi
} from './providers/exchangeRates'
import { ARCBackend as ARC } from './providers/ARC'
import { Arcade } from './providers/Arcade'
import { BitailsBackend as Bitails } from './providers/Bitails'
import { getBeefForTxid } from './providers/getBeefForTxid'
import {
  BaseBlockHeader,
  BlockHeader,
  FiatExchangeRates,
  GetMerklePathResult,
  GetMerklePathService,
  GetRawTxResult,
  GetRawTxService,
  GetScriptHashHistoryResult,
  GetScriptHashHistoryService,
  GetStatusForTxidsResult,
  GetStatusForTxidsService,
  GetUtxoStatusOutputFormat,
  GetUtxoStatusResult,
  GetUtxoStatusService,
  PostBeefResult,
  PostBeefService,
  ServicesCallHistory,
  UpdateFiatExchangeRateService,
  WalletServices,
  WalletServicesOptions
} from '../sdk/WalletServices.interfaces'
import type { ArcConfig } from './providers/arcProviderConfig'
import type { FiatCurrencyCode } from '../sdk/WalletServices.interfaces'
import { Chain } from '../sdk/types'
import { WERR_INTERNAL, WERR_INVALID_OPERATION, WERR_INVALID_PARAMETER } from '../sdk/WERR_errors'
import { deserializeBlockHeader } from './chaintracker/chaintracks/util/blockHeaderUtilities'
import { ChaintracksChainTracker } from './chaintracker/ChaintracksChainTracker'
import { WalletError } from '../sdk/WalletError'
import { doubleSha256BE, sha256Hash } from '../utility/utilityHelpers'
import { TableOutput } from '../storage/schema/tables/TableOutput'
import { asArray, asString } from '../utility/utilityHelpers.noBuffer'
import { classifyOutputUtxo, requireConclusiveUtxo } from './classifyOutputUtxo'
import {
  copyValidatedBlockHeader,
  normalizeTxid,
  snapshotMerklePathResult,
  validateMerklePathResult,
  ValidatedMerklePathResult
} from './validateMerklePathResult'
import { getMedianTimePast } from './getMedianTimePast'
import { validateStatusForTxidsResult } from './validateStatusForTxidsResult'
import { MAX_RAW_TRANSACTION_BYTES, validateRawTxResult } from './validateRawTxResult'
import { normalizeWalletOutpoint, validateUtxoStatusResult } from './validateUtxoStatusResult'
import { validateScriptHashHistoryResult } from './validateScriptHashHistoryResult'
import { makePostBeefServiceError, snapshotPostBeefRequest, validatePostBeefResult } from './validatePostBeefResult'
import {
  isValidFiatRate,
  normalizeFiatCurrencies,
  normalizeFiatCurrency,
  normalizeFiatExchangeRates,
  normalizeFiatRateTimestamps
} from './fiatRateValidation'
import { validateCanonicalMerklePathResult } from './getCanonicalMerklePath'

/** Pull one provider at a time and stop as soon as a candidate succeeds. */
async function firstProviderResult<T>(
  count: number,
  attempt: (index: number) => Promise<T | undefined>
): Promise<T | undefined> {
  async function* candidates() {
    for (let index = 0; index < count; index++) yield attempt(index)
  }
  for await (const candidate of candidates()) if (candidate !== undefined) return candidate
  return undefined
}

function copyFiatExchangeRates(rates: FiatExchangeRates): FiatExchangeRates {
  return {
    timestamp: new Date(rates.timestamp.getTime()),
    base: rates.base,
    rates: { ...rates.rates },
    rateTimestamps:
      rates.rateTimestamps == null
        ? undefined
        : Object.fromEntries(
            Object.entries(rates.rateTimestamps).map(([key, value]) => [key, new Date(value.getTime())])
          )
  }
}

/** Fields used to reconstitute explicitly configured explorer and ARC clients. */
interface CompatibilityProviderOptions {
  legacyExplorers?: { whatsOnChain?: boolean; bitails?: boolean }
  arcUrl: string
  arcConfig: ArcConfig
  arcGorillaPoolUrl?: string
  arcGorillaPoolConfig?: ArcConfig
  bitailsApiKey?: string
  whatsOnChainApiKey?: string
}

interface CompatibilityProviders {
  whatsonchain: WhatsOnChain
  arcTaal: ARC
  arcGorillaPool?: ARC
  bitails?: Bitails
}

/** Network services for a wallet, including compatibility properties from earlier releases. */
export class Services implements WalletServices {
  private get compatibilityProviders(): CompatibilityProviders {
    return this
  }

  private get compatibilityOptions(): CompatibilityProviderOptions {
    return this.options
  }

  private identityChainTracker?: ChaintracksChainTracker
  private identityChainTrackerInit?: Promise<ChaintracksChainTracker>
  static readonly getStatusForTxidsBatchLimit = 20

  static createDefaultOptions(chain: Chain): WalletServicesOptions {
    return createDefaultWalletServicesOptions(chain)
  }

  options: WalletServicesOptions
  /** @deprecated Use the configured service collections. */
  whatsonchain!: WhatsOnChain
  /** @deprecated Use the configured BSV Broadcaster. */
  arcTaal!: ARC
  /** @deprecated Use the configured BSV Broadcaster. */
  arcGorillaPool?: ARC
  /** Primary Arcade (bsv-blockchain/arcade) broadcaster, when `options.arcadeUrl` is set. */
  arcade?: Arcade
  /** @deprecated Use the configured service collections. */
  bitails?: Bitails

  getMerklePathServices!: ServiceCollection<GetMerklePathService>
  getRawTxServices!: ServiceCollection<GetRawTxService>
  postBeefServices!: ServiceCollection<PostBeefService>
  getUtxoStatusServices!: ServiceCollection<GetUtxoStatusService>
  getStatusForTxidsServices!: ServiceCollection<GetStatusForTxidsService>
  getScriptHashHistoryServices!: ServiceCollection<GetScriptHashHistoryService>
  updateFiatExchangeRateServices!: ServiceCollection<UpdateFiatExchangeRateService>

  chain: Chain
  readonly telemetry: Telemetry

  constructor(optionsOrChain: Chain | WalletServicesOptions) {
    const providers = this.compatibilityProviders
    this.chain = typeof optionsOrChain === 'string' ? optionsOrChain : optionsOrChain.chain

    if (this.chain === 'mock') {
      throw new WERR_INVALID_PARAMETER(
        'chain',
        "'main', 'test', 'stn', 'ttn', 'tstn', or 'regtest'. Use MockServices for 'mock' chain."
      )
    }

    this.options = typeof optionsOrChain === 'string' ? Services.createDefaultOptions(this.chain) : optionsOrChain
    this.telemetry = new Telemetry(this.options.telemetry)

    providers.whatsonchain = new WhatsOnChain(this.chain, this.whatsOnChainConfig(), this)

    providers.arcTaal = new ARC(
      this.compatibilityOptions.arcUrl || legacyTaalUrl(this.chain),
      this.compatibilityOptions.arcConfig,
      'arcTaal'
    )
    const { hasBitails, hasWhatsOnChain } = this.configureOptionalProviders()
    this.initializeReadServices(hasBitails, hasWhatsOnChain)
    this.initializePostBeefServices(hasBitails, hasWhatsOnChain)
    this.initializeFiatRateServices()
  }

  /**
   * Keyless WhatsOnChain traffic shares the process-wide public-rate scheduler
   * with ChainTracks, so per-output lookups (UTXO review) stay within the
   * public allowance. A configured API key is not paced.
   */
  private whatsOnChainConfig(): WalletToolboxWhatsOnChainConfig {
    const apiKey = this.compatibilityOptions.whatsOnChainApiKey
    if (typeof apiKey === 'string' && apiKey.trim() !== '') return { apiKey }
    return { apiKey, requestGate: async signal => await waitForWhatsOnChainPublicRate(signal) }
  }

  private configureOptionalProviders(): { hasBitails: boolean; hasWhatsOnChain: boolean } {
    const providers = this.compatibilityProviders
    const poolUrl = this.compatibilityOptions.arcGorillaPoolUrl ?? legacyGorillaPoolUrl(this.chain)
    if (poolUrl) {
      providers.arcGorillaPool = new ARC(poolUrl, this.compatibilityOptions.arcGorillaPoolConfig, 'arcGorillaPool')
    }
    if (this.options.arcadeUrl != null && this.options.arcadeUrl !== '') {
      this.arcade = new Arcade(this.options.arcadeUrl, this.options.arcadeConfig, 'arcade')
    }

    const supportsExplorers = this.chain === 'main' || this.chain === 'test'

    const hasBitails =
      supportsExplorers &&
      (this.compatibilityOptions.legacyExplorers?.bitails ?? Boolean(this.compatibilityOptions.bitailsApiKey))
    const hasWhatsOnChain = this.usesWhatsOnChain

    if (supportsExplorers) {
      providers.bitails = new Bitails(this.chain, { apiKey: this.compatibilityOptions.bitailsApiKey })
    }
    return { hasBitails, hasWhatsOnChain }
  }

  private get usesWhatsOnChain(): boolean {
    return (
      (this.chain === 'main' || this.chain === 'test') &&
      (this.compatibilityOptions.legacyExplorers?.whatsOnChain ?? Boolean(this.compatibilityOptions.whatsOnChainApiKey))
    )
  }

  private initializeReadServices(hasBitails: boolean, hasWhatsOnChain: boolean): void {
    const providers = this.compatibilityProviders
    this.getMerklePathServices = new ServiceCollection<GetMerklePathService>('getMerklePath')
    // Arcade is first when configured: it can return proofs for transactions
    // it broadcast and otherwise allows the collection to fall through.
    if (this.arcade != null) {
      // prettier-ignore
      this.getMerklePathServices.add({ name: 'Arcade', service: this.arcade.getMerklePath.bind(this.arcade) })
    }
    this.getRawTxServices = new ServiceCollection<GetRawTxService>('getRawTx')
    this.addEvidenceReaders(this.options.outpointProviders ?? [])
    if (hasWhatsOnChain) {
      // prettier-ignore
      this.getMerklePathServices
        .add({ name: 'WhatsOnChain', service: providers.whatsonchain.getMerklePath.bind(providers.whatsonchain) })
    }
    if (hasBitails && providers.bitails != null) {
      this.getMerklePathServices.add({
        name: 'Bitails',
        service: providers.bitails.getMerklePath.bind(providers.bitails)
      })
    }

    if (hasWhatsOnChain) {
      // prettier-ignore
      this.getRawTxServices
        .add({ name: 'WhatsOnChain', service: (txid, _chain, signal) => providers.whatsonchain.getRawTxResult(txid, signal) })
    }

    this.getUtxoStatusServices = new ServiceCollection<GetUtxoStatusService>('getUtxoStatus')
    if (hasWhatsOnChain) {
      // prettier-ignore
      this.getUtxoStatusServices
        .add({ name: 'WhatsOnChain', service: providers.whatsonchain.getUtxoStatus.bind(providers.whatsonchain) })
    }

    this.getStatusForTxidsServices = new ServiceCollection<GetStatusForTxidsService>('getStatusForTxids')
    if (this.arcade != null) {
      this.getStatusForTxidsServices.add({
        name: 'Arcade',
        service: this.arcade.getStatusForTxids.bind(this.arcade)
      })
    }

    if (hasWhatsOnChain) {
      // prettier-ignore
      this.getStatusForTxidsServices
        .add({ name: 'WhatsOnChain', service: providers.whatsonchain.getStatusForTxids.bind(providers.whatsonchain) })
    }

    this.getScriptHashHistoryServices = new ServiceCollection<GetScriptHashHistoryService>('getScriptHashHistory')
    if (hasWhatsOnChain) {
      // prettier-ignore
      this.getScriptHashHistoryServices
        .add({ name: 'WhatsOnChain', service: providers.whatsonchain.getScriptHashHistory.bind(providers.whatsonchain) })
    }
  }

  private addEvidenceReaders(providers: readonly OutpointProvider[]): void {
    for (const provider of providers) {
      if (provider.getMerklePath)
        this.getMerklePathServices.add({ name: provider.name, service: provider.getMerklePath.bind(provider) })
      const getRawTx = provider.getRawTx?.bind(provider)
      if (getRawTx)
        this.getRawTxServices.add({ name: provider.name, service: (txid, _chain, signal) => getRawTx(txid, signal) })
    }
  }

  private initializePostBeefServices(hasBitails: boolean, hasWhatsOnChain: boolean): void {
    const providers = this.compatibilityProviders
    this.postBeefServices = new ServiceCollection<PostBeefService>('postBeef')
    // Arcade remains the primary broadcaster. ARC and explorer providers
    // retain their existing fallback order under the default UntilSuccess mode.
    if (this.arcade != null) {
      // prettier-ignore
      const broadcaster = this.arcade
      this.postBeefServices.add({
        name: 'ArcadeBeef',
        service: (beef, txids) =>
          broadcaster.postBeef(beef, txids, this.getRawTxServices.count === 0 ? undefined : txid => this.getRawTx(txid))
      })
    }
    if (
      providers.arcGorillaPool &&
      (this.compatibilityOptions.arcGorillaPoolUrl || this.compatibilityOptions.arcGorillaPoolConfig?.apiKey)
    ) {
      // prettier-ignore
      this.postBeefServices.add({ name: 'GorillaPoolArcBeef', service: providers.arcGorillaPool.postBeef.bind(providers.arcGorillaPool) })
    }
    if (providers.arcTaal.URL && (this.compatibilityOptions.arcUrl || providers.arcTaal.apiKey)) {
      // prettier-ignore
      this.postBeefServices
        .add({ name: 'TaalArcBeef', service: providers.arcTaal.postBeef.bind(providers.arcTaal) })
    }
    if (hasBitails && providers.bitails != null) {
      this.postBeefServices.add({ name: 'Bitails', service: providers.bitails.postBeef.bind(providers.bitails) })
    }
    if (hasWhatsOnChain) {
      // prettier-ignore
      this.postBeefServices
        .add({ name: 'WhatsOnChain', service: providers.whatsonchain.postBeef.bind(providers.whatsonchain) })
    }
  }

  private initializeFiatRateServices(): void {
    // prettier-ignore
    this.updateFiatExchangeRateServices = new ServiceCollection<UpdateFiatExchangeRateService>('updateFiatExchangeRate')
    // A configured paid exchange-rate service is exclusive; otherwise use
    // Chaintracks as the zero-configuration default.
    if (this.options.exchangeratesapiKey != null && this.options.exchangeratesapiKey !== '') {
      this.updateFiatExchangeRateServices.add({ name: 'exchangeratesapi', service: updateExchangeratesapi })
    } else {
      this.updateFiatExchangeRateServices.add({
        name: 'ChaintracksFiatRates',
        service: updateChaintracksFiatExchangeRates
      })
    }
  }

  getServicesCallHistory(reset?: boolean): ServicesCallHistory {
    return {
      version: 2,
      getMerklePath: this.getMerklePathServices.getServiceCallHistory(reset),
      getRawTx: this.getRawTxServices.getServiceCallHistory(reset),
      postBeef: this.postBeefServices.getServiceCallHistory(reset),
      getUtxoStatus: this.getUtxoStatusServices.getServiceCallHistory(reset),
      getStatusForTxids: this.getStatusForTxidsServices.getServiceCallHistory(reset),
      getScriptHashHistory: this.getScriptHashHistoryServices.getServiceCallHistory(reset),
      updateFiatExchangeRates: this.updateFiatExchangeRateServices.getServiceCallHistory(reset)
    }
  }

  async getChainTracker(): Promise<ChainTracker> {
    while (true) {
      if (this.options.chainTracker != null) return this.options.chainTracker
      if (this.options.chaintracks == null) {
        throw new WERR_INVALID_PARAMETER(
          'options.chainTracker or options.chaintracks',
          "valid to enable 'getChainTracker' service."
        )
      }
      const desired = this.options.chaintracks
      if (this.identityChainTracker?.chaintracks === desired) return this.identityChainTracker
      if (this.identityChainTrackerInit != null) {
        await this.identityChainTrackerInit.catch(() => undefined)
        continue
      }
      const previous = this.identityChainTracker
      const created = new ChaintracksChainTracker(this.chain, desired, {
        telemetry: this.options.telemetry
      })
      this.identityChainTracker = created
      const init = Promise.resolve().then(async () => {
        if (previous != null) await previous.dispose()
        return created
      })
      this.identityChainTrackerInit = init
      try {
        await init.catch(() => created)
      } finally {
        if (this.identityChainTrackerInit === init) this.identityChainTrackerInit = undefined
      }
    }
  }

  async getBsvExchangeRate(): Promise<number> {
    const providers = this.compatibilityProviders
    if (this.usesWhatsOnChain) {
      this.options.bsvExchangeRate = await providers.whatsonchain.updateBsvExchangeRate(
        this.options.bsvExchangeRate,
        this.options.bsvUpdateMsecs
      )
    } else {
      this.options.bsvExchangeRate = await updateBsvMarketRate(this.options)
    }
    return this.options.bsvExchangeRate.rate
  }

  async getFiatExchangeRate(currency: FiatCurrencyCode, base?: FiatCurrencyCode): Promise<number> {
    const normalizedCurrency = normalizeFiatCurrency(currency)
    const normalizedBase = normalizeFiatCurrency(base ?? 'USD', 'base')
    if (normalizedCurrency === normalizedBase) return 1

    const required: FiatCurrencyCode[] =
      normalizedBase === 'USD' ? [normalizedCurrency] : [normalizedCurrency, normalizedBase]
    const rates = await this.updateFiatExchangeRates(required, this.options.fiatUpdateMsecs)
    const c = rates.rates?.[normalizedCurrency]
    const b = rates.rates?.[normalizedBase]
    if (!isValidFiatRate(c)) {
      throw new WERR_INVALID_PARAMETER('currency', `valid fiat currency '${normalizedCurrency}' with an exchange rate.`)
    }
    if (!isValidFiatRate(b)) {
      throw new WERR_INVALID_PARAMETER('base', `valid fiat currency '${normalizedBase}' with an exchange rate.`)
    }
    const result = c / b
    if (!isValidFiatRate(result)) {
      throw new WERR_INVALID_PARAMETER('currency', 'a finite and bounded conversion result.')
    }
    return result
  }

  async getFiatExchangeRates(targetCurrencies: FiatCurrencyCode[]): Promise<FiatExchangeRates> {
    const targets = normalizeFiatCurrencies(targetCurrencies)
    const stored = await this.updateFiatExchangeRates(targets, this.options.fiatUpdateMsecs)
    const rates: Record<string, number> = {}
    for (const c of targets) {
      const v = stored.rates?.[c]
      if (isValidFiatRate(v)) {
        rates[c] = v
      }
    }

    return {
      timestamp: new Date(stored.timestamp.getTime()),
      base: 'USD',
      rates,
      rateTimestamps:
        stored.rateTimestamps == null
          ? undefined
          : Object.fromEntries(
              Object.entries(stored.rateTimestamps).map(([key, value]) => [key, new Date(value.getTime())])
            )
    }
  }

  get getProofsCount(): number {
    return this.getMerklePathServices.count
  }

  get getRawTxsCount(): number {
    return this.getRawTxServices.count
  }

  get postBeefServicesCount(): number {
    return this.postBeefServices.count
  }

  get getUtxoStatsCount(): number {
    return this.getUtxoStatusServices.count
  }

  async getStatusForTxids(txids: string[], useNext?: boolean): Promise<GetStatusForTxidsResult> {
    const services = this.getStatusForTxidsServices
    if (useNext === true && services.count > 0) services.next()
    const normalizedTxids = txids.map((txid, index) => normalizeTxid(txid, `txids[${index}]`))

    let fallback: GetStatusForTxidsResult = {
      name: '<noservices>',
      status: 'error',
      error: new WERR_INTERNAL('No services available.'),
      results: []
    }
    const resultsByTxid = new Map<string, GetStatusForTxidsResult['results'][number]>()
    const unresolved = new Set(normalizedTxids)
    const providerNames: string[] = []
    let successfulProvider = false

    const rank = (result: GetStatusForTxidsResult['results'][number]): number => {
      if (result.status === 'mined') return 4
      if (result.status === 'known') return 3
      if (result.terminal === true) return 2
      return 1
    }

    const calls = services.allServicesToCall
    const start = services.index
    for (let tries = 0; tries < calls.length; tries++) {
      const stc = calls[(start + tries) % calls.length]
      try {
        const requestedTxids = [...unresolved]
        if (requestedTxids.length === 0) break
        const r = await this.getStatusForTxidsBatched(stc, requestedTxids)
        if (r.status === 'success') {
          services.addServiceCallSuccess(stc)
          successfulProvider = true
          providerNames.push(stc.providerName)
          for (const result of r.results) {
            const current = resultsByTxid.get(result.txid)
            if (current == null || rank(result) > rank(current)) resultsByTxid.set(result.txid, result)
            if (result.status === 'mined' || result.status === 'known') unresolved.delete(result.txid)
          }
          continue
        }
        fallback = r
        if (r.error != null) services.addServiceCallError(stc, r.error)
        else services.addServiceCallFailure(stc)
      } catch (error_: unknown) {
        const e = WalletError.fromUnknown(error_)
        fallback = { name: stc.providerName, status: 'error', error: e, results: [] }
        services.addServiceCallError(stc, e)
      }
    }

    if (!successfulProvider) return fallback
    return {
      name: [...new Set(providerNames)].join(','),
      status: 'success',
      results: normalizedTxids.map(txid => resultsByTxid.get(txid) ?? { txid, status: 'unknown', depth: undefined })
    }
  }

  private async getStatusForTxidsBatched(
    stc: ServiceToCall<GetStatusForTxidsService>,
    txids: string[]
  ): Promise<GetStatusForTxidsResult> {
    const results: GetStatusForTxidsResult['results'] = []
    let error: GetStatusForTxidsResult['error']

    for (let i = 0; i < txids.length; i += Services.getStatusForTxidsBatchLimit) {
      const batch = txids.slice(i, i + Services.getStatusForTxidsBatchLimit)
      const r = validateStatusForTxidsResult(await stc.service(batch), batch, stc.providerName)
      if (r.status !== 'success') {
        return r
      }
      if (error == null && r.error != null) error = r.error
      results.push(...r.results)
    }

    return {
      name: stc.providerName,
      status: 'success',
      error,
      results
    }
  }

  /**
   * @param script Output script to be hashed for `getUtxoStatus` default `outputFormat`
   * @returns script hash in 'hashLE' format, which is the default.
   */
  hashOutputScript(script: string): string {
    const hash = toHex(sha256Hash(toArray(script, 'hex')))
    return hash
  }

  // Only wallet views have a payer. Never put a paying reader into the shared
  // collections or hand an already spent budget to an independent call.
  private readPaidEvidence?: <T>(
    cancel: AbortSignal | undefined,
    read: (services: Services, signal: AbortSignal) => Promise<T>
  ) => Promise<T | undefined>

  /** Bind a payer to this wallet view. Explicit ordinary sources keep their original priority. */
  withOutpointPayments(wallet: WalletInterface, policy?: OutpointPaymentLimits, signal?: AbortSignal): WalletServices {
    const sources = paidSourcesForChain(this.chain, this.options.paidOutpointSources).map(source => ({ ...source }))
    if (!sources.length || typeof AuthFetch?.withPaymentAuthorization !== 'function') return this
    outpointOperatorNames([...(this.options.outpointProviders ?? []), ...sources])
    const limits = policy && { ...policy }
    let active = false
    const query = async <T>(
      cancel: AbortSignal | undefined,
      run: (providers: OutpointProvider[], stop: AbortSignal) => Promise<T>
    ): Promise<T | undefined> => {
      if (active || signal?.aborted || cancel?.aborted) return undefined
      active = true
      const stop = new AbortController()
      const abort = (): void => stop.abort()
      signal?.addEventListener('abort', abort, { once: true })
      cancel?.addEventListener('abort', abort, { once: true })
      try {
        return await run(paidOutpointProviders(sources, wallet, limits, stop.signal), stop.signal)
      } finally {
        signal?.removeEventListener('abort', abort)
        cancel?.removeEventListener('abort', abort)
        // The answer is final. No outstanding wallet operation may authorize a new payment.
        stop.abort()
        active = false
      }
    }
    // Preserve custom service implementations and mutable collections installed by the host.
    const available = () => (signal?.aborted ? 0 : sources.length)
    const view = Object.create(this, {
      hasOutpointProvider: { get: () => available() > 0 || this.hasOutpointProvider },
      getProofsCount: { get: () => this.getProofsCount + available() },
      getRawTxsCount: { get: () => this.getRawTxsCount + available() }
    }) as Services
    view.getChainTracker = async () => await this.getChainTracker()
    view.getOutpointStatuses = async (points, cancel, retained) => {
      const ordinary = this.options.outpointProviders ?? []
      const result = await query(
        cancel,
        async (paid, stop) => await queryOutpointStatuses(view, [...ordinary, ...paid], points, stop, retained)
      )
      return result ?? (await queryOutpointStatuses(view, ordinary, points, cancel, retained))
    }
    view.readPaidEvidence = async (cancel, read) =>
      await query(cancel, async (paid, stop) => {
        const readers = Object.create(this) as Services
        readers.readPaidEvidence = undefined
        readers.getChainTracker = view.getChainTracker
        readers.getMerklePathServices = new ServiceCollection<GetMerklePathService>('getMerklePath')
        readers.getRawTxServices = new ServiceCollection<GetRawTxService>('getRawTx')
        readers.addEvidenceReaders(paid)
        return await read(readers, stop)
      })
    return view
  }

  get hasOutpointProvider(): boolean {
    return (this.options.outpointProviders?.length ?? 0) > 0
  }

  async getOutpointStatuses(
    points: readonly KnownOutpoint[],
    cancel?: AbortSignal,
    retained?: RetainedOutpointEvidence
  ): Promise<OutpointStatus[]> {
    return await queryOutpointStatuses(this, this.options.outpointProviders ?? [], points, cancel, retained)
  }

  /** @deprecated Use getOutpointStatuses for explicit unknown results and chain context. */
  async isUtxo(output: TableOutput): Promise<boolean> {
    const services = this.hasOutpointProvider
      ? this
      : {
          hashOutputScript: this.hashOutputScript.bind(this),
          getUtxoStatus: this.getUtxoStatus.bind(this)
        }
    return requireConclusiveUtxo(await classifyOutputUtxo(services, output))
  }

  /**
   * @param signal optional cancellation. After it aborts, no further provider,
   * retry round or retry wait starts, and the last result (an error) returns.
   * @deprecated Use known-outpoint reconciliation or an explicitly configured discovery service.
   */
  async getUtxoStatus(
    output: string,
    outputFormat?: GetUtxoStatusOutputFormat,
    outpoint?: string,
    useNext?: boolean,
    logger?: WalletLoggerInterface,
    signal?: AbortSignal
  ): Promise<GetUtxoStatusResult> {
    validateScriptHash(output, outputFormat)
    const normalizedOutput = output.toLowerCase()
    const normalizedOutpoint = normalizeWalletOutpoint(outpoint)
    const services = this.getUtxoStatusServices
    if (useNext === true && services.count > 0) services.next()

    let r0: GetUtxoStatusResult = {
      name: '<noservices>',
      status: 'error',
      error: new WERR_INTERNAL('No services available.'),
      details: []
    }

    if (services.count === 0) return r0
    logger?.group('services getUtxoStatus')
    for (let retry = 0; retry < 2 && signal?.aborted !== true; retry++) {
      r0 =
        (await this.tryUtxoStatusProviders(
          services,
          normalizedOutput,
          outputFormat,
          normalizedOutpoint,
          logger,
          signal
        )) ?? r0
      if (r0.status === 'success') break
      try {
        await waitOrAbort(2000, signal)
      } catch {
        break
      }
    }
    logger?.groupEnd()
    return r0
  }

  private async tryUtxoStatusProviders(
    services: ServiceCollection<GetUtxoStatusService>,
    output: string,
    outputFormat: GetUtxoStatusOutputFormat | undefined,
    outpoint: string | undefined,
    logger?: WalletLoggerInterface,
    signal?: AbortSignal
  ): Promise<GetUtxoStatusResult | undefined> {
    for (let tries = 0; tries < services.count && signal?.aborted !== true; tries++) {
      const stc = services.serviceToCall
      try {
        const r = validateUtxoStatusResult(
          signal === undefined
            ? await stc.service(output, outputFormat, outpoint)
            : await stc.service(output, outputFormat, outpoint, signal),
          outpoint,
          stc.providerName
        )
        logger?.log(`${stc.providerName} status ${r.status}`)
        if (r.status === 'success') {
          services.addServiceCallSuccess(stc)
          return r
        }
        if (r.error != null) services.addServiceCallError(stc, r.error)
        else services.addServiceCallFailure(stc)
      } catch (error_: unknown) {
        services.addServiceCallError(stc, WalletError.fromUnknown(error_))
      }
      services.next()
    }
    return undefined
  }

  /** @deprecated Use known-outpoint reconciliation or an explicitly configured discovery service. */
  async getScriptHashHistory(
    hash: string,
    useNext?: boolean,
    logger?: WalletLoggerInterface
  ): Promise<GetScriptHashHistoryResult> {
    const normalizedHash = normalizeTxid(hash, 'hash')
    const services = this.getScriptHashHistoryServices
    if (useNext === true && services.count > 0) services.next()

    let r0: GetScriptHashHistoryResult = {
      name: '<noservices>',
      status: 'error',
      error: new WERR_INTERNAL('No services available.'),
      history: []
    }

    logger?.group('services getScriptHashHistory')
    for (let tries = 0; tries < services.count; tries++) {
      const stc = services.serviceToCall
      try {
        const r = validateScriptHashHistoryResult(await stc.service(normalizedHash), stc.providerName)
        logger?.log(`${stc.providerName} status ${r.status}`)
        if (r.status === 'success') {
          r0 = r
          services.addServiceCallSuccess(stc)
          break
        }
        if (r.error != null) services.addServiceCallError(stc, r.error)
        else services.addServiceCallFailure(stc)
      } catch (error_: unknown) {
        const e = WalletError.fromUnknown(error_)
        services.addServiceCallError(stc, e)
      }
      services.next()
    }
    logger?.groupEnd()
    return r0
  }

  postBeefMode: 'PromiseAll' | 'UntilSuccess' = 'UntilSuccess'
  /**
   * Soft timeout used for each provider call in `UntilSuccess` mode.
   * This bounds request latency when a provider hangs before failover.
   */
  postBeefUntilSuccessSoftTimeoutMs = 5000
  /**
   * Additional soft-timeout budget (ms) per KiB of serialized Beef payload.
   * Helps avoid false timeout failover on legitimately large submissions.
   */
  postBeefUntilSuccessSoftTimeoutPerKbMs = 50
  /**
   * Upper bound for adaptive soft-timeout in `UntilSuccess` mode.
   */
  postBeefUntilSuccessSoftTimeoutMaxMs = 30000

  /**
   *
   * @param beef
   * @param chain
   * @returns
   */
  async postBeef(beef: Beef, txids: string[], logger?: WalletLoggerInterface): Promise<PostBeefResult[]> {
    const request = snapshotPostBeefRequest(beef, txids)
    if (this.postBeefMode !== 'UntilSuccess' && this.postBeefMode !== 'PromiseAll') {
      throw new WERR_INVALID_PARAMETER('postBeefMode', "'UntilSuccess' or 'PromiseAll'")
    }
    let rs: PostBeefResult[] = []
    const services = this.postBeefServices
    const stcs = services.allServicesToCall
    const softTimeoutMs = this.getPostBeefSoftTimeoutMs(request.beefBytes.length)
    const softTimedOut = new Set<ServiceToCall<PostBeefService>>()
    logger?.group('services postBeef')
    switch (this.postBeefMode) {
      case 'UntilSuccess':
        for (const stc of stcs) {
          const r = await callService(stc, softTimeoutMs)
          logger?.log(`${stc.providerName} status ${r.status}`)
          rs.push(r)
          if (r.status === 'success') break
          if (!softTimedOut.has(stc) && r.txidResults.every(txr => txr.serviceError)) {
            // move this service to the end of the list
            this.postBeefServices.moveServiceToLast(stc)
          }
        }
        break
      case 'PromiseAll':
        rs = await Promise.all(
          stcs.map(stc =>
            mapAwaitFromSync(
              () => callService(stc),
              r => {
                return r
              }
            )
          )
        )
        break
    }
    logger?.groupEnd()
    return rs

    async function callService(stc: ServiceToCall<PostBeefService>, timeoutMs?: number): Promise<PostBeefResult> {
      const callPromise = Promise.resolve()
        .then(() => awaitFromSync(() => stc.service(Beef.fromBinaryStrict(request.beefBytes), [...request.txids])))
        .then(result => validatePostBeefResult(result, request.txids, stc.providerName))
        .catch(() => makePostBeefServiceError(stc.providerName, request.txids, 'postBeefServiceError'))
      let r: PostBeefResult
      if (timeoutMs == null || timeoutMs <= 0) {
        r = await callPromise
      } else {
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined
        const timeoutPromise = new Promise<PostBeefResult>(resolve => {
          timeoutHandle = setTimeout(() => {
            softTimedOut.add(stc)
            resolve(makePostBeefServiceError(stc.providerName, request.txids, 'postBeefServiceTimeout', timeoutMs))
          }, timeoutMs)
        })
        r = await Promise.race([callPromise, timeoutPromise])
        if (timeoutHandle != null) clearTimeout(timeoutHandle)
        // Avoid unhandled rejection after timeout race wins.
        void callPromise.catch(() => undefined)
      }

      if (r.status === 'success') {
        services.addServiceCallSuccess(stc)
      } else if (r.error != null) {
        services.addServiceCallError(stc, r.error)
      } else {
        services.addServiceCallFailure(stc)
      }
      return r
    }
  }

  private getPostBeefSoftTimeoutMs(beefBytes: number): number {
    const maximum = 60 * 60 * 1000
    const valid = (value: unknown, name: string): number => {
      if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > maximum) {
        throw new WERR_INVALID_PARAMETER(name, `an integer from 0 through ${maximum}`)
      }
      return value as number
    }
    const baseMs = valid(this.postBeefUntilSuccessSoftTimeoutMs, 'postBeefUntilSuccessSoftTimeoutMs')
    const perKbMs = valid(this.postBeefUntilSuccessSoftTimeoutPerKbMs, 'postBeefUntilSuccessSoftTimeoutPerKbMs')
    const maxMs = Math.max(
      baseMs,
      valid(this.postBeefUntilSuccessSoftTimeoutMaxMs, 'postBeefUntilSuccessSoftTimeoutMaxMs')
    )
    if (perKbMs <= 0) return Math.min(baseMs, maxMs)

    const extraMs = Math.ceil((beefBytes / 1024) * perKbMs)
    return Math.min(maxMs, baseMs + extraMs)
  }

  async getRawTx(txid: string, useNext?: boolean, signal?: AbortSignal): Promise<GetRawTxResult> {
    const normalizedTxid = normalizeTxid(txid)
    throwIfAborted(signal)
    const retained = !useNext && retainedTransaction(this, normalizedTxid)
    if (retained) return retained
    const services = this.getRawTxServices
    if (useNext === true && services.count > 0) services.next()

    const r0: GetRawTxResult = { txid: normalizedTxid }

    // Concurrent evidence readers must not rotate one another past a recovery provider.
    const calls = services.allServicesToCall
    const start = services.index
    await firstProviderResult(calls.length, async i => {
      throwIfAborted(signal)
      const stc = calls[(start + i) % calls.length]
      try {
        const result = validateRawTxResult(
          await stc.service(normalizedTxid, this.chain, signal),
          normalizedTxid,
          stc.providerName
        )
        const done = this.applyRawTxResult(r0, normalizedTxid, result, services, stc)
        if (done) return true
      } catch (error_: unknown) {
        services.addServiceCallError(stc, WalletError.fromUnknown(error_))
      }
      return undefined
    })
    if (r0.rawTx || !this.readPaidEvidence) return r0
    const paid = await this.readPaidEvidence(
      signal,
      async (readers, stop) => await readers.getRawTx(normalizedTxid, undefined, stop)
    )
    if (paid?.rawTx && paid.name) retainEvidence(this, normalizedTxid, paid.rawTx, undefined, paid.name)
    return paid ?? r0
  }

  private applyRawTxResult(
    r0: GetRawTxResult,
    txid: string,
    r: GetRawTxResult,
    services: ServiceCollection<GetRawTxService>,
    stc: ServiceToCall<GetRawTxService>
  ): boolean {
    if (r.rawTx != null) {
      const hash = asString(doubleSha256BE(r.rawTx))
      if (hash === txid) {
        r0.rawTx = r.rawTx
        r0.name = stc.providerName
        r0.error = undefined
        services.addServiceCallSuccess(stc)
        return true
      }
      r.error = new WERR_INTERNAL(`computed txid ${hash} doesn't match requested value ${txid}`)
      r.rawTx = undefined
    }

    if (r.error != null) services.addServiceCallError(stc, r.error)
    else services.addServiceCallSuccess(stc, 'not found')

    // If we have an error and didn't before, capture it.
    if (r.error != null && r0.error == null && r0.rawTx == null) r0.error = r.error
    return false
  }

  async invokeChaintracksWithRetry<R>(method: () => Promise<R>, operation: string = 'unknown'): Promise<R> {
    if (this.options.chaintracks == null) {
      throw new WERR_INVALID_PARAMETER('options.chaintracks', 'valid for this service operation.')
    }
    if (!this.telemetry.enabled) return await this.invokeChaintracksWithRetryCore(method)
    return await this.telemetry.withSpan(
      'wallet.chaintracks.request',
      {
        component: 'wallet-services',
        kind: 'client',
        attributes: {
          'chaintracks.operation': operation
        }
      },
      span => awaitFromSync(() => this.invokeChaintracksWithRetryCore(method, span))
    )
  }

  private async invokeChaintracksWithRetryCore<R>(method: () => Promise<R>, parent?: TelemetrySpan): Promise<R> {
    for (let retry = 0; retry < 3; retry++) {
      try {
        const r: R =
          parent == null
            ? await method()
            : await this.telemetry.withSpan(
                'wallet.chaintracks.attempt',
                {
                  component: 'wallet-services',
                  kind: 'client',
                  parent: parent.context,
                  attributes: {
                    'retry.attempt': retry + 1
                  }
                },
                method
              )
        return r
      } catch (error_: unknown) {
        const e = WalletError.fromUnknown(error_)
        if (e.code !== 'ECONNRESET') throw error_
      }
    }
    throw new WERR_INVALID_OPERATION('hashToHeader service unavailable')
  }

  getHeaderForHeight(height: number, signal?: AbortSignal): Promise<number[]> {
    return awaitFromSync(() => {
      const method = async (): Promise<number[]> => {
        throwIfAborted(signal)
        const chaintracks = this.options.chaintracks as NonNullable<typeof this.options.chaintracks>
        const header = await chaintracks.findHeaderForHeight(height)
        if (header == null)
          throw new WERR_INVALID_PARAMETER('hash', `valid height '${height}' on mined chain ${this.chain}`)
        return toBinaryBaseBlockHeader(header)
      }
      return this.invokeChaintracksWithRetry(method, 'find_header_for_height')
    })
  }

  async getHeight(signal?: AbortSignal): Promise<number> {
    const providers = this.compatibilityProviders
    const method = (): Promise<number> =>
      awaitFromSync(() => {
        throwIfAborted(signal)
        const chaintracks = this.options.chaintracks as NonNullable<typeof this.options.chaintracks>
        return chaintracks.currentHeight()
      })
    try {
      return await this.invokeChaintracksWithRetry(method, 'current_height')
    } catch (error_: unknown) {
      throwIfAborted(signal)
      if (!this.usesWhatsOnChain) throw error_
      try {
        return (await providers.whatsonchain.getChainInfo()).blocks
      } catch {
        throw error_
      }
    }
  }

  async hashToHeader(hash: string, signal?: AbortSignal): Promise<BlockHeader> {
    const providers = this.compatibilityProviders
    const normalizedHash = normalizeTxid(hash, 'hash')
    const method = async (): Promise<BlockHeader | undefined> => {
      throwIfAborted(signal)
      const chaintracks = this.options.chaintracks as NonNullable<typeof this.options.chaintracks>
      const header = await chaintracks.findHeaderForBlockHash(normalizedHash)
      return header
    }
    let header = await this.invokeChaintracksWithRetry(method, 'find_header_for_hash')
    throwIfAborted(signal)
    if (header == null && this.usesWhatsOnChain && providers.whatsonchain.isAvailable) {
      header = await providers.whatsonchain.getBlockHeaderByHash(normalizedHash)
    }
    if (header == null)
      throw new WERR_INVALID_PARAMETER('hash', `valid blockhash '${normalizedHash}' on mined chain ${this.chain}`)
    const validated = copyValidatedBlockHeader(header, true, true, this.chain)
    if (validated.hash !== normalizedHash) {
      throw new WERR_INVALID_PARAMETER('hash', `the hash of the returned mined header on chain ${this.chain}`)
    }
    return validated
  }

  private async authenticateProviderMerklePath(
    txid: string,
    result: GetMerklePathResult,
    signal?: AbortSignal
  ): Promise<ValidatedMerklePathResult> {
    // First copy and bind the provider's mutable proof/header response. Then
    // resolve that header hash through the wallet's own chain service and bind
    // the proof a second time to that canonical, proof-of-work-valid header.
    // Bind the provider path to the declared height/root before using the
    // declared hash as a lookup key. `hashToHeader` then authenticates that
    // hash and returns the canonical owned header.
    const providerResult = validateMerklePathResult(txid, result, false, false)
    throwIfAborted(signal)
    const canonicalHeader = await this.hashToHeader(providerResult.header.hash, signal)
    // `hashToHeader` already returns an owned, format-checked,
    // proof-of-work-valid header. This second pass only binds the copied path
    // to that canonical header's height and root.
    return validateMerklePathResult(
      txid,
      { merklePath: providerResult.merklePath, header: canonicalHeader },
      false,
      false
    )
  }

  private async tryMerklePathProvider(
    txid: string,
    service: ServiceToCall<GetMerklePathService>,
    aggregate: GetMerklePathResult,
    logger?: WalletLoggerInterface,
    signal?: AbortSignal
  ): Promise<boolean> {
    let result: GetMerklePathResult
    try {
      result = snapshotMerklePathResult(
        await service.service(txid, this, signal),
        true,
        service.providerName
      ) as GetMerklePathResult
    } catch (error_: unknown) {
      const error = WalletError.fromUnknown(error_)
      this.getMerklePathServices.addServiceCallError(service, error)
      aggregate.error ??= error
      return false
    }

    aggregate.notes?.push(...(result.notes ?? []))
    aggregate.name ??= result.name ?? service.providerName
    if (result.merklePath != null) {
      try {
        throwIfAborted(signal)
        await validateCanonicalMerklePathResult(txid, result, await this.getChainTracker(), signal)
        if (result.header != null) {
          const authenticated = await this.authenticateProviderMerklePath(txid, result, signal)
          result.merklePath = authenticated.merklePath
          result.header = authenticated.header
        }
        logger?.log(`${service.providerName} has authenticated canonical merklePath`)
        Object.assign(aggregate, {
          merklePath: result.merklePath,
          header: result.header,
          name: result.name ?? service.providerName,
          error: undefined
        })
        this.getMerklePathServices.addServiceCallSuccess(service)
        return true
      } catch (error_: unknown) {
        logger?.log(`${service.providerName} rejected non-canonical merklePath`)
        result.error = WalletError.fromUnknown(error_)
      }
    } else {
      logger?.log(`${service.providerName} no merklePath`)
    }

    if (result.error != null) this.getMerklePathServices.addServiceCallError(service, result.error)
    else this.getMerklePathServices.addServiceCallFailure(service)
    aggregate.error ??= result.error
    return false
  }

  private async currentRetainedProof(
    txid: string,
    signal?: AbortSignal,
    validate?: (result: GetMerklePathResult) => Promise<void>
  ): Promise<GetMerklePathResult | undefined> {
    const retained = retainedProof(this, txid)
    if (!retained?.merklePath) return undefined
    try {
      await validateCanonicalMerklePathResult(txid, retained, await this.getChainTracker(), signal)
      // SQL evidence carries BUMP and transaction bytes. Resolve its header
      // locally through ChainTracks rather than buying another copy of the proof.
      if (!retained.header) {
        const height = retained.merklePath.blockHeight
        const bytes = await this.getHeaderForHeight(height, signal)
        if (bytes.length !== 80) return undefined
        retained.header = deserializeBlockHeader(bytes, height)
      }
      const proof = await this.authenticateProviderMerklePath(txid, retained, signal)
      const result = { name: retained.name, merklePath: proof.merklePath, header: proof.header }
      throwIfAborted(signal)
      await validate?.(result)
      return result
    } catch {
      // A reorg may have replaced this proof. Ask the configured readers.
      throwIfAborted(signal)
      return undefined
    }
  }

  async getMerklePath(
    txid: string,
    useNext?: boolean,
    logger?: WalletLoggerInterface,
    signal?: AbortSignal
  ): Promise<GetMerklePathResult> {
    const normalizedTxid = normalizeTxid(txid)
    throwIfAborted(signal)
    const retained = !useNext && (await this.currentRetainedProof(normalizedTxid, signal))
    if (retained) return retained
    const services = this.getMerklePathServices
    if (useNext === true && services.count > 0) services.next()

    const result: GetMerklePathResult = { notes: [] }

    logger?.group('services getMerklePath')
    const calls = services.allServicesToCall
    const start = services.index
    await firstProviderResult(calls.length, async i => {
      throwIfAborted(signal)
      const call = calls[(start + i) % calls.length]
      if (await this.tryMerklePathProvider(normalizedTxid, call, result, logger, signal)) return true
      return undefined
    })
    logger?.groupEnd?.()
    if (result.merklePath || !this.readPaidEvidence) return result
    const paid = await this.readPaidEvidence(
      signal,
      async (readers, stop) => await readers.getMerklePath(normalizedTxid, undefined, logger, stop)
    )
    if (paid?.merklePath && paid.name) retainEvidence(this, normalizedTxid, undefined, paid, paid.name)
    return paid ?? result
  }

  async getValidatedMerklePath(
    txid: string,
    validate: (result: GetMerklePathResult) => Promise<void>,
    signal?: AbortSignal
  ): Promise<GetMerklePathResult> {
    const normalizedTxid = normalizeTxid(txid)
    throwIfAborted(signal)
    const retained = await this.currentRetainedProof(normalizedTxid, signal, validate)
    if (retained) return retained
    const services = this.getMerklePathServices
    const calls = services.allServicesToCall
    const start = services.index
    let error: WalletError | undefined
    const accepted = await firstProviderResult(calls.length, async i => {
      throwIfAborted(signal)
      const call = calls[(start + i) % calls.length]
      try {
        const result = snapshotMerklePathResult(
          await call.service(normalizedTxid, this, signal),
          true,
          call.providerName
        ) as GetMerklePathResult
        if (result.merklePath == null) {
          throw result.error ?? new WERR_INVALID_OPERATION('Proof provider returned no Merkle path')
        }
        throwIfAborted(signal)
        await validateCanonicalMerklePathResult(normalizedTxid, result, await this.getChainTracker(), signal)
        // Some legacy/custom proof providers return a path without a header;
        // this method's explicit validator contract exists so its caller can
        // resolve and authenticate that header independently. When a provider
        // does supply a header, apply the standard built-in boundary first.
        let candidate = result
        if (result.header != null) {
          const authenticated = await this.authenticateProviderMerklePath(normalizedTxid, result, signal)
          candidate = {
            name: call.providerName,
            notes: result.notes,
            merklePath: authenticated.merklePath,
            header: authenticated.header
          }
        }
        throwIfAborted(signal)
        await validate(candidate)
        services.addServiceCallSuccess(call)
        return candidate
      } catch (cause) {
        error = WalletError.fromUnknown(cause)
        services.addServiceCallError(call, error)
        return undefined
      }
    })
    if (accepted) return accepted
    const paid = await this.readPaidEvidence?.(
      signal,
      async (readers, stop) => await readers.getValidatedMerklePath(normalizedTxid, validate, stop)
    )
    return paid ?? { error, notes: [] }
  }

  async updateFiatExchangeRates(
    targetCurrencies: FiatCurrencyCode[],
    updateMsecs?: number
  ): Promise<FiatExchangeRates> {
    updateMsecs ??= 1000 * 60 * 60 * 24
    if (!Number.isSafeInteger(updateMsecs) || updateMsecs < 0 || updateMsecs > 10 * 365 * 24 * 60 * 60 * 1000) {
      throw new WERR_INVALID_PARAMETER('updateMsecs', 'a bounded non-negative safe integer.')
    }
    const targets = normalizeFiatCurrencies(targetCurrencies)
    const freshnessDate = new Date(Date.now() - updateMsecs)

    let stored: FiatExchangeRates
    try {
      const normalized = normalizeFiatExchangeRates(this.options.fiatExchangeRates, [])
      stored = {
        ...normalized,
        rateTimestamps: normalizeFiatRateTimestamps(this.options.fiatExchangeRates.rateTimestamps)
      }
    } catch {
      stored = {
        timestamp: new Date(Date.UTC(2000, 0, 1)),
        base: 'USD',
        rates: { USD: 1 }
      }
    }
    const storedRates = stored.rates ?? {}

    const toFetch = this.collectStaleCurrencies(targets, storedRates, stored, freshnessDate)

    if (toFetch.length === 0) {
      this.options.fiatExchangeRates = {
        timestamp: stored.timestamp,
        base: stored.base,
        rates: storedRates,
        rateTimestamps: stored.rateTimestamps
      }
      return copyFiatExchangeRates(this.options.fiatExchangeRates)
    }

    const fetched = await this.fetchFiatRates(toFetch)

    if (fetched == null) {
      if (Object.keys(storedRates).length > 0) return copyFiatExchangeRates(stored)
      throw new WERR_INTERNAL()
    }

    this.options.fiatExchangeRates = this.mergeFiatRates(stored, storedRates, fetched)
    return copyFiatExchangeRates(this.options.fiatExchangeRates)
  }

  private collectStaleCurrencies(
    targetCurrencies: FiatCurrencyCode[],
    storedRates: Record<string, number>,
    stored: FiatExchangeRates,
    freshnessDate: Date
  ): FiatCurrencyCode[] {
    const toFetch: FiatCurrencyCode[] = []
    for (const c of targetCurrencies) {
      if (c === 'USD') {
        if (typeof storedRates.USD !== 'number') storedRates.USD = 1
        continue
      }
      const v = storedRates[c]
      const ts = stored.rateTimestamps?.[c] ?? stored.timestamp
      const tsValue = ts instanceof Date ? ts.getTime() : Number.NaN
      const fresh =
        isValidFiatRate(v) && Number.isFinite(tsValue) && tsValue <= Date.now() + 5 * 60 * 1000 && ts > freshnessDate
      if (!fresh) toFetch.push(c)
    }
    return toFetch
  }

  private async fetchFiatRates(toFetch: FiatCurrencyCode[]): Promise<FiatExchangeRates | undefined> {
    const services = this.updateFiatExchangeRateServices.clone()
    for (let tries = 0; tries < services.count; tries++) {
      const stc = services.serviceToCall
      try {
        const raw = await stc.service(toFetch as string[], this.options)
        const rates = normalizeFiatExchangeRates(raw, toFetch)
        services.addServiceCallSuccess(stc)
        return rates
      } catch (error_: unknown) {
        services.addServiceCallError(stc, WalletError.fromUnknown(error_))
      }
      services.next()
    }
    return undefined
  }

  private mergeFiatRates(
    stored: FiatExchangeRates,
    storedRates: Record<string, number>,
    fetched: FiatExchangeRates
  ): FiatExchangeRates {
    fetched = normalizeFiatExchangeRates(fetched, [])
    const nextRates: Record<string, number> = { ...storedRates }
    const nextTimestamps: Record<string, Date> = { ...stored.rateTimestamps }

    for (const c of fetched.rates != null ? Object.keys(fetched.rates) : []) {
      const v = fetched.rates?.[c]
      if (isValidFiatRate(v)) {
        nextRates[c] = v
        nextTimestamps[c] = fetched.timestamp
      }
    }

    const storedMs =
      stored.timestamp instanceof Date ? stored.timestamp.getTime() : new Date(stored.timestamp).getTime()
    const nextTimestamp = new Date(Math.max(storedMs, fetched.timestamp.getTime()))

    return { timestamp: nextTimestamp, base: stored.base, rates: nextRates, rateTimestamps: nextTimestamps }
  }

  async nLockTimeIsFinal(tx: string | number[] | BsvTransaction | number): Promise<boolean> {
    const MAXINT = 0xffffffff
    const BLOCK_LIMIT = 500000000

    let nLockTime: number

    if (typeof tx === 'number') nLockTime = tx
    else {
      if (typeof tx === 'string') {
        tx = BsvTransaction.fromHex(tx)
      } else if (Array.isArray(tx)) {
        tx = BsvTransaction.fromBinary(tx)
      }

      if (tx instanceof BsvTransaction) {
        if (tx.inputs.every(i => (i.sequence ?? MAXINT) === MAXINT)) {
          return true
        }
        nLockTime = tx.lockTime
      } else {
        throw new WERR_INTERNAL('Should be either @bsv/sdk Transaction or babbage-bsv Transaction')
      }
    }

    if (nLockTime === 0) return true

    if (nLockTime >= BLOCK_LIMIT) {
      // The network compares time locks with median time past, not the wall clock.
      return nLockTime < (await getMedianTimePast(this))
    }

    // The transaction can be mined once nLockTime is below the next block's height.
    const height = await this.getHeight()
    return nLockTime < height + 1
  }

  getBeefForTxid(txid: string): Promise<Beef> {
    return mapAwaitFromSync(
      () => getBeefForTxid(this, txid),
      beef => {
        return beef
      }
    )
  }
}

export function validateScriptHash(output: string, outputFormat?: GetUtxoStatusOutputFormat): string {
  if (
    typeof output !== 'string' ||
    output.length === 0 ||
    output.length % 2 !== 0 ||
    output.length > MAX_RAW_TRANSACTION_BYTES * 2 ||
    !/^[0-9a-fA-F]+$/.test(output)
  ) {
    throw new WERR_INVALID_PARAMETER('output', `nonempty hexadecimal bytes up to ${MAX_RAW_TRANSACTION_BYTES} bytes`)
  }
  let b = asArray(output)
  if (outputFormat == null) {
    if (b.length === 32) outputFormat = 'hashLE'
    else outputFormat = 'script'
  }
  switch (outputFormat) {
    case 'hashBE':
      if (b.length !== 32) throw new WERR_INVALID_PARAMETER('output', 'exactly 32 bytes for hashBE')
      break
    case 'hashLE':
      if (b.length !== 32) throw new WERR_INVALID_PARAMETER('output', 'exactly 32 bytes for hashLE')
      b = b.reverse()
      break
    case 'script':
      b = sha256Hash(b).reverse()
      break
    default:
      throw new WERR_INVALID_PARAMETER('outputFormat', `not be ${String(outputFormat)}`)
  }
  return asString(b)
}

/**
 * Serializes a block header as an 80 byte array.
 * The exact serialized format is defined in the Bitcoin White Paper
 * such that computing a double sha256 hash of the array computes
 * the block hash for the header.
 * @returns 80 byte array
 * @publicbody
 */
export function toBinaryBaseBlockHeader(header: BaseBlockHeader): number[] {
  const writer = new Writer()
  writer.writeUInt32LE(header.version)
  writer.writeReverse(asArray(header.previousHash))
  writer.writeReverse(asArray(header.merkleRoot))
  writer.writeUInt32LE(header.time)
  writer.writeUInt32LE(header.bits)
  writer.writeUInt32LE(header.nonce)
  const r = writer.toArray()
  return r
}
