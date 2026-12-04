import type { Services } from '@bsv/wallet-toolbox'

// Standalone images use published packages. Resolve the additive constructor only when
// the operator configures this capability, so an older image can report the missing upgrade.
export type OutpointMode = 'bulk' | 'anchored'
type ProviderConstructor<T extends object> = new (
  name: string,
  url: string,
  transport: typeof fetch,
  mode: OutpointMode
) => T

export function configuredOutpointProviders<T extends object>(
  setting: string | undefined,
  Provider: ProviderConstructor<T> | undefined
): T[] {
  if (!setting) return []
  if (setting.length > 32768)
    throw new Error('Outpoint provider configuration is too large')
  if (!setting.trim()) return []
  if (typeof Provider !== 'function')
    throw new Error(
      'Upgrade Wallet Toolbox before configuring WALLET_STORAGE_OUTPOINT_CONNECTIONS'
    )
  let entries: unknown
  try {
    entries = JSON.parse(setting)
  } catch {
    throw new Error('Expected JSON in WALLET_STORAGE_OUTPOINT_CONNECTIONS')
  }
  if (!Array.isArray(entries) || !entries.length || entries.length > 4)
    throw new Error('Configure one to four named outpoint operators')
  const names = new Set<string>()
  return entries.map((entry: unknown) => {
    if (!entry || Array.isArray(entry) || typeof entry !== 'object')
      throw new Error('Invalid outpoint operator')
    const {
      name,
      url,
      mode = 'bulk',
      bearerToken
    } = entry as Record<string, unknown>
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 128 ||
      names.has(name) ||
      /\p{Cc}/u.test(name) ||
      typeof url !== 'string' ||
      (mode !== 'bulk' && mode !== 'anchored')
    )
      throw new Error(
        'Outpoint operators require distinct names, API roots and a valid mode'
      )
    names.add(name)
    if (
      bearerToken !== undefined &&
      (typeof bearerToken !== 'string' ||
        !bearerToken.length ||
        /[^!-~]/.test(bearerToken))
    )
      throw new Error('Invalid outpoint operator token')
    let root: URL
    try {
      root = new URL(url)
    } catch {
      throw new Error('Invalid outpoint operator API root')
    }
    if (
      root.username ||
      root.password ||
      root.search ||
      root.hash ||
      (root.protocol !== 'https:' &&
        !(
          root.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(root.hostname)
        ))
    )
      throw new Error('Outpoint operators require HTTPS, or HTTP on loopback')
    const origin = root.origin
    const transport: typeof fetch = async (input, init) => {
      const target = new URL(input instanceof Request ? input.url : input)
      if (target.origin !== origin)
        throw new Error('Unexpected outpoint operator origin')
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined)
      )
      if (typeof bearerToken === 'string')
        headers.set('Authorization', 'Bearer ' + bearerToken)
      return await fetch(input, { ...init, headers, redirect: 'error' })
    }
    return new Provider(name, url, transport, mode)
  })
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
  return {
    taalApiKey: env.WALLET_STORAGE_TAAL_API_KEY ?? env.TAAL_API_KEY,
    whatsOnChainApiKey:
      env.WALLET_STORAGE_WHATSONCHAIN_API_KEY ?? env.WHATSONCHAIN_API_KEY,
    bitailsApiKey: env.WALLET_STORAGE_BITAILS_API_KEY ?? env.BITAILS_API_KEY,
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
  TeranodeOutpointProvider?: ProviderConstructor<InstalledOutpointProvider>
}

/** Apply explicit operator configuration to defaults from the installed toolbox. */
export function configureWalletServiceOptions(
  options: SourceOptions,
  toolbox: WalletToolboxProviders,
  env: NodeJS.ProcessEnv,
  providerConfig = readWalletProviderConfig(env)
) {
  const chain = options.chain
  const providers = configuredOutpointProviders(
    env.WALLET_STORAGE_OUTPOINT_CONNECTIONS,
    toolbox.TeranodeOutpointProvider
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
  if (env.WALLET_STORAGE_TAAL_ARC_URL) {
    options.arcUrl = env.WALLET_STORAGE_TAAL_ARC_URL
  }
  const gorillaPoolDefault = readBoolean('GORILLAPOOL_ARC_ENABLED', false, env)
  const gorillaPoolEnabled = readBoolean(
    'WALLET_STORAGE_GORILLAPOOL_ARC_ENABLED',
    gorillaPoolDefault,
    env
  )
  if (!gorillaPoolEnabled) options.arcGorillaPoolUrl = undefined
  else if (chain === 'main')
    options.arcGorillaPoolUrl ??= 'https://arc.gorillapool.io'
  if (env.WALLET_STORAGE_GORILLAPOOL_ARC_URL) {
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
