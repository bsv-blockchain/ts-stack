import type { MonitorStartupTaskMode, Services } from '@bsv/wallet-toolbox'

// Standalone images use published packages. Resolve the additive constructor only when
// the operator configures this capability, so an older image can report the missing upgrade.
export type OutpointMode = 'bulk' | 'anchored'
type ProviderConstructor<T extends object> = new (
  name: string,
  url: string,
  transport: typeof fetch,
  mode: OutpointMode
) => T

export function readMonitorStartupTaskMode(
  env: NodeJS.ProcessEnv
): MonitorStartupTaskMode {
  const mode = (
    env.WALLET_STORAGE_MONITOR_STARTUP_TASK_MODE ??
    env.MONITOR_STARTUP_TASK_MODE ??
    'multiuser'
  )
    .trim()
    .toLowerCase()
  if (
    mode === 'none' ||
    mode === 'default' ||
    mode === 'multiuser' ||
    mode === 'alltoother'
  ) {
    return mode
  }
  throw new Error(
    'WALLET_STORAGE_MONITOR_STARTUP_TASK_MODE must be none, default, multiuser, or alltoother'
  )
}

export function readBoolean(
  name: string,
  fallback: boolean,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const raw = env[name]
  if (raw == null || raw.trim() === '') return fallback
  if (raw === 'true') return true
  if (raw === 'false') return false
  throw new Error(`${name} must be true or false`)
}

export function readWalletProviderConfig(env: NodeJS.ProcessEnv) {
  const legacyEnabled = readBoolean(
    'WALLET_STORAGE_LEGACY_PROVIDERS_ENABLED',
    false,
    env
  )
  const taal = env.WALLET_STORAGE_TAAL_API_KEY ?? env.TAAL_API_KEY
  const woc =
    env.WALLET_STORAGE_WHATSONCHAIN_API_KEY ?? env.WHATSONCHAIN_API_KEY
  const bitails = env.WALLET_STORAGE_BITAILS_API_KEY ?? env.BITAILS_API_KEY
  return {
    legacyEnabled,
    hasLegacyKeys: Boolean(taal || woc || bitails),
    taalApiKey: legacyEnabled ? taal : undefined,
    whatsOnChainApiKey: legacyEnabled ? woc : undefined,
    bitailsApiKey: legacyEnabled ? bitails : undefined,
    arcadeUrl: env.WALLET_STORAGE_ARCADE_URL ?? env.ARCADE_URL,
    arcadeApiKey: env.WALLET_STORAGE_ARCADE_API_KEY ?? env.ARCADE_API_KEY,
    arcadeCallbackToken:
      env.WALLET_STORAGE_ARCADE_CALLBACK_TOKEN ?? env.ARCADE_CALLBACK_TOKEN,
    exchangeRatesApiKey:
      env.WALLET_STORAGE_EXCHANGE_RATES_API_KEY ?? env.EXCHANGERATESAPI_KEY
  }
}

type SourceOptions = ReturnType<typeof Services.createDefaultOptions>
// Old declarations omit the optional collection. After the upgrade, retain the package's concrete provider contract.
type InstalledOutpointProvider = NonNullable<
  (SourceOptions & {
    outpointProviders?: readonly object[]
  })['outpointProviders']
>[number]
export interface WalletToolboxProviders {
  StorageKnex?: { prototype: { reviewExternalSpendBatch?: unknown } }
  TeranodeOutpointProvider?: ProviderConstructor<InstalledOutpointProvider>
  configuredOutpointProviders?: (
    setting: string,
    Provider: ProviderConstructor<InstalledOutpointProvider>
  ) => InstalledOutpointProvider[]
}

export function supportsScannerFreeDefaults(
  toolbox: WalletToolboxProviders
): boolean {
  return (
    typeof toolbox.configuredOutpointProviders === 'function' &&
    typeof toolbox.TeranodeOutpointProvider === 'function' &&
    typeof toolbox.StorageKnex?.prototype?.reviewExternalSpendBatch ===
      'function'
  )
}

function readOutpointConnections(
  setting: string | undefined,
  toolbox: WalletToolboxProviders
) {
  if (!setting) return []
  if (setting.length > 32768)
    throw new Error('Outpoint provider configuration is too large')
  if (!setting.trim()) return []
  const { configuredOutpointProviders, TeranodeOutpointProvider } = toolbox
  if (
    !supportsScannerFreeDefaults(toolbox) ||
    !configuredOutpointProviders ||
    !TeranodeOutpointProvider
  )
    throw new Error(
      'Upgrade Wallet Toolbox before configuring WALLET_STORAGE_OUTPOINT_CONNECTIONS'
    )
  return configuredOutpointProviders(setting, TeranodeOutpointProvider)
}

/** Apply explicit operator configuration to defaults from the installed toolbox. */
export function configureWalletServiceOptions(
  options: SourceOptions,
  toolbox: WalletToolboxProviders,
  env: NodeJS.ProcessEnv,
  providerConfig = readWalletProviderConfig(env)
) {
  const chain = options.chain
  // Published images resolve their own lockfile. An explicit scanner-free
  // deployment cannot accidentally start with an older explorer-first Toolbox.
  if (
    env.WALLET_STORAGE_LEGACY_PROVIDERS_ENABLED === 'false' &&
    !supportsScannerFreeDefaults(toolbox)
  ) {
    throw new Error(
      'Upgrade Wallet Toolbox to a release with configuredOutpointProviders, TeranodeOutpointProvider and StorageKnex.reviewExternalSpendBatch before launching with WALLET_STORAGE_LEGACY_PROVIDERS_ENABLED=false'
    )
  }
  const providers = readOutpointConnections(
    env.WALLET_STORAGE_OUTPOINT_CONNECTIONS,
    toolbox
  )
  if (providerConfig.taalApiKey) {
    if (!options.arcUrl && chain === 'main')
      options.arcUrl = 'https://arc.taal.com'
    if (!options.arcUrl && chain === 'test')
      options.arcUrl = 'https://arc-test.taal.com'
    options.arcConfig.apiKey = providerConfig.taalApiKey
    options.taalApiKey = providerConfig.taalApiKey
  }
  if (providerConfig.whatsOnChainApiKey) {
    options.whatsOnChainApiKey = providerConfig.whatsOnChainApiKey
  }
  if (providerConfig.bitailsApiKey)
    options.bitailsApiKey = providerConfig.bitailsApiKey
  if (providerConfig.exchangeRatesApiKey) {
    options.exchangeratesapiKey = providerConfig.exchangeRatesApiKey
  }
  configureBroadcastOverrides(options, env, providerConfig)
  return providers.length
    ? { ...options, outpointProviders: providers }
    : options
}

function configureBroadcastOverrides(
  options: SourceOptions,
  env: NodeJS.ProcessEnv,
  providerConfig: ReturnType<typeof readWalletProviderConfig>
): void {
  const chain = options.chain
  const allowLegacyOverrides =
    env.WALLET_STORAGE_LEGACY_PROVIDERS_ENABLED !== 'false'
  if (allowLegacyOverrides && env.WALLET_STORAGE_TAAL_ARC_URL) {
    options.arcUrl = env.WALLET_STORAGE_TAAL_ARC_URL
  }
  const gorillaPoolDefault = readBoolean('GORILLAPOOL_ARC_ENABLED', false, env)
  const gorillaPoolEnabled = readBoolean(
    'WALLET_STORAGE_GORILLAPOOL_ARC_ENABLED',
    gorillaPoolDefault,
    env
  )
  if (!allowLegacyOverrides || !gorillaPoolEnabled)
    options.arcGorillaPoolUrl = undefined
  else if (chain === 'main')
    options.arcGorillaPoolUrl ??= 'https://arc.gorillapool.io'
  if (allowLegacyOverrides && env.WALLET_STORAGE_GORILLAPOOL_ARC_URL) {
    options.arcGorillaPoolUrl = env.WALLET_STORAGE_GORILLAPOOL_ARC_URL
  }
  if (providerConfig.arcadeUrl) {
    options.arcadeUrl = providerConfig.arcadeUrl
    options.arcadeConfig = {
      apiKey: providerConfig.arcadeApiKey || undefined,
      callbackToken: providerConfig.arcadeCallbackToken || undefined
    }
  }
}
