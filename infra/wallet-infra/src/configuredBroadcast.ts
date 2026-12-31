import { Services } from '@bsv/wallet-toolbox'

type ProviderOptions = Pick<
  ReturnType<typeof Services.createDefaultOptions>,
  'arcConfig' | 'arcadeConfig' | 'arcGorillaPoolConfig'
>

/** Apply one policy to the primary and both fallback providers after URL/key overrides. */
export function configureNetworkAcceptance(
  options: ProviderOptions,
  enabled: boolean
): void {
  if (!enabled) return
  for (const key of [
    'arcConfig',
    'arcadeConfig',
    'arcGorillaPoolConfig'
  ] as const) {
    options[key] = { ...options[key], requireNetworkAcceptance: true }
  }
}

const networkBroadcasters = new Set([
  'ArcadeBeef',
  'GorillaPoolArcBeef',
  'TaalArcBeef'
])

export function createBroadcastServices(
  options: ReturnType<typeof Services.createDefaultOptions>,
  strict: boolean
): Services {
  configureNetworkAcceptance(options, strict)
  const services = new Services(options)
  if (!strict) return services
  // Keep explorer reads, but an intake-only fallback cannot establish propagation.
  const posts = services.postBeefServices
  for (const { name } of posts.services) {
    if (!networkBroadcasters.has(name)) posts.remove(name)
  }
  if (posts.count === 0)
    throw new Error('Network acceptance requires Arcade or ARC')
  return services
}
