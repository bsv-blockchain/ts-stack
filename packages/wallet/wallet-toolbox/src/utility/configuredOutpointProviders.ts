/** Parse named, origin-bound operator connections shared by Wallet Storage and its CLI. */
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
  if (setting.length > 32768) throw new Error('Outpoint provider configuration is too large')
  if (!setting.trim()) return []
  if (typeof Provider !== 'function')
    throw new Error('Upgrade Wallet Toolbox before configuring WALLET_STORAGE_OUTPOINT_CONNECTIONS')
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
    if (!entry || Array.isArray(entry) || typeof entry !== 'object') throw new Error('Invalid outpoint operator')
    const { name, url, mode = 'bulk', bearerToken } = entry as Record<string, unknown>
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 128 ||
      names.has(name) ||
      /\p{Cc}/u.test(name) ||
      typeof url !== 'string' ||
      (mode !== 'bulk' && mode !== 'anchored')
    )
      throw new Error('Outpoint operators require distinct names, API roots and a valid mode')
    names.add(name)
    if (
      bearerToken !== undefined &&
      (typeof bearerToken !== 'string' || !bearerToken.length || /[^!-~]/.test(bearerToken))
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
        !(root.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(root.hostname)))
    )
      throw new Error('Outpoint operators require HTTPS, or HTTP on loopback')
    const origin = root.origin
    const transport: typeof fetch = async (input, init) => {
      const target = new URL(input instanceof Request ? input.url : input)
      if (target.origin !== origin) throw new Error('Unexpected outpoint operator origin')
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
      if (typeof bearerToken === 'string') headers.set('Authorization', 'Bearer ' + bearerToken)
      return await fetch(input, { ...init, headers, redirect: 'error' })
    }
    return new Provider(name, url, transport, mode)
  })
}
