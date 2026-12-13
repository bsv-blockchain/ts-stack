import { PrivateKey, PublicKey } from '@bsv/sdk'

const MAX_STATIC_DENYLIST_ENTRIES = 10_000
const MAX_STATIC_DENYLIST_BYTES = 1024 * 1024

type Environment = Record<string, string | undefined>

export const readBooleanEnv = (
  environment: Environment,
  name: string,
  defaultValue: boolean
): boolean => {
  const value = environment[name]
  if (value === undefined || value === '') return defaultValue
  if (value === 'true' || value === '1' || value === 'yes') return true
  if (value === 'false' || value === '0' || value === 'no') return false
  throw new TypeError(`${name} must be one of true, false, 1, 0, yes, or no`)
}

const broadcasterOrigins = {
  main: 'https://arcade-v2-us-1.bsvblockchain.tech',
  test: 'https://arcade-v2-testnet-us-1.bsvblockchain.tech',
  ttn: 'https://arcade-v2-ttn-us-1.bsvblockchain.tech'
}

export function readPropagationConfig(
  environment: Environment,
  network: keyof typeof broadcasterOrigins
) {
  const explicit = environment.ARCADE_URL || undefined
  const legacy = readBooleanEnv(environment, 'OVERLAY_LEGACY_PROVIDERS_ENABLED', false)
  const arcKey = environment.ARC_API_KEY || undefined
  if (legacy && (!arcKey || network === 'ttn')) {
    throw new TypeError('Deprecated ARC requires ARC_API_KEY and a main or test network')
  }
  if (!explicit && environment.ARCADE_API_KEY) {
    throw new TypeError('Set ARCADE_URL explicitly before supplying ARCADE_API_KEY')
  }
  if (!explicit && arcKey && !legacy) {
    throw new TypeError(
      'Remove ARC_API_KEY and rotate ARC_CALLBACK_TOKEN before using the public Broadcaster, or explicitly enable legacy ARC'
    )
  }
  const origin = broadcasterOrigins[network]
  // An explicit ARC-only installation keeps its callback token on that provider.
  const arcadeUrl = explicit ?? (legacy ? undefined : origin)
  const chaintracksUrl =
    environment.CHAINTRACKS_URL ||
    (readBooleanEnv(environment, 'USE_ARCADE_CHAINTRACKS', true) ? arcadeUrl : undefined) ||
    origin
  return { arcadeUrl, chaintracksUrl, arcApiKey: legacy ? arcKey : undefined }
}

export interface ProofRecoveryHost {
  configureProofRecovery?: (config: { intervalMs: number; fallbackUrl?: string }) => void
}

export function configureProofRecovery(
  host: ProofRecoveryHost,
  hasBroadcaster: boolean,
  intervalMs: number | undefined,
  fallbackUrl: string | undefined,
  warn: (message: string) => void
): number {
  const requested = intervalMs ?? (hasBroadcaster || fallbackUrl ? 60_000 : 0)
  if (typeof host.configureProofRecovery === 'function') {
    if (requested > 0 && !hasBroadcaster && !fallbackUrl)
      throw new TypeError('Proof recovery needs a Broadcaster or fallback URL')
    host.configureProofRecovery({ intervalMs: requested, fallbackUrl })
    return requested
  }
  if (fallbackUrl || (intervalMs !== undefined && intervalMs !== 0)) {
    throw new TypeError('Upgrade @bsv/overlay-express before enabling automatic proof recovery')
  }
  // Earlier releases evict records when refresh fails. Never arm that timer.
  if (requested > 0)
    warn('Automatic proof recovery is unavailable until @bsv/overlay-express is upgraded')
  return 0
}

const requireValue = (environment: Environment, name: string): string => {
  const value = environment[name]
  if (value === undefined || value === '') {
    throw new TypeError(`Missing required environment variable: ${name}`)
  }
  return value
}

const canonicalPrivateKey = (value: string, name: string): string => {
  if (!/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new TypeError(`${name} must be an exact 32-byte hexadecimal private key`)
  }
  try {
    return PrivateKey.fromHex(value).toHex()
  } catch {
    throw new TypeError(`${name} must be a valid secp256k1 private key`)
  }
}

const parseStaticDenylist = (value: string): string[] => {
  if (new TextEncoder().encode(value).byteLength > MAX_STATIC_DENYLIST_BYTES) {
    throw new TypeError('MANDALA_STATIC_DENYLIST_JSON is too large')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new TypeError('MANDALA_STATIC_DENYLIST_JSON must be valid JSON')
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_STATIC_DENYLIST_ENTRIES) {
    throw new TypeError(
      `MANDALA_STATIC_DENYLIST_JSON must be an array of at most ${MAX_STATIC_DENYLIST_ENTRIES} identities`
    )
  }
  const identities = new Set<string>()
  for (const candidate of parsed) {
    if (typeof candidate !== 'string' || !/^(?:02|03)[0-9a-fA-F]{64}$/.test(candidate)) {
      throw new TypeError(
        'MANDALA_STATIC_DENYLIST_JSON entries must be compressed secp256k1 public keys'
      )
    }
    const canonical = candidate.toLowerCase()
    try {
      if (PublicKey.fromString(canonical).toString() !== canonical) throw new Error('noncanonical')
    } catch {
      throw new TypeError(
        'MANDALA_STATIC_DENYLIST_JSON entries must be valid compressed secp256k1 public keys'
      )
    }
    if (identities.has(canonical)) {
      throw new TypeError('MANDALA_STATIC_DENYLIST_JSON entries must be unique')
    }
    identities.add(canonical)
  }
  return [...identities]
}

export type MandalaRuntimeConfiguration =
  | { enabled: false }
  | {
      enabled: true
      verifierPrivateKey: string
      adminPrivateKey: string
      sanctionedIdentityKeys: string[]
    }

/**
 * The bundled server leaves regulated-token processing disabled unless an
 * operator deliberately supplies independent verifier/admin roots and an
 * explicit static screening snapshot. Production deployments should replace
 * the static provider in application code with their authoritative feed.
 */
export const readMandalaRuntimeConfiguration = (
  environment: Environment,
  serverPrivateKey: string
): MandalaRuntimeConfiguration => {
  if (!readBooleanEnv(environment, 'MANDALA_ENABLED', false)) return { enabled: false }

  const serverKey = canonicalPrivateKey(serverPrivateKey, 'SERVER_PRIVATE_KEY')
  const verifierPrivateKey = canonicalPrivateKey(
    requireValue(environment, 'MANDALA_VERIFIER_PRIVATE_KEY'),
    'MANDALA_VERIFIER_PRIVATE_KEY'
  )
  const adminPrivateKey = canonicalPrivateKey(
    requireValue(environment, 'MANDALA_ADMIN_PRIVATE_KEY'),
    'MANDALA_ADMIN_PRIVATE_KEY'
  )
  if (new Set([serverKey, verifierPrivateKey, adminPrivateKey]).size !== 3) {
    throw new TypeError('Mandala server, verifier, and admin private keys must be independent')
  }

  return {
    enabled: true,
    verifierPrivateKey,
    adminPrivateKey,
    sanctionedIdentityKeys: parseStaticDenylist(
      requireValue(environment, 'MANDALA_STATIC_DENYLIST_JSON')
    )
  }
}
