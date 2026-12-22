/** Check the public capability before opening a database or starting tasks.
 * Older images keep their normal startup path when the option is omitted.
 */
export function scheduledPolicy(
  role: 'all' | 'api' | 'monitor',
  enabled: boolean,
  monitor: object
): { requireProvenAncestors?: boolean } {
  if (!enabled || role === 'api') return {}
  if (Reflect.get(monitor, 'supportsProvenAncestorPolicy') !== true) {
    throw new Error(
      'WALLET_STORAGE_MONITOR_REQUIRE_PROVEN_ANCESTORS requires a compatible wallet-toolbox release'
    )
  }
  return { requireProvenAncestors: true }
}
