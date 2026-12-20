import {
  registerSyncCryptoBackend,
  unregisterSyncCryptoBackend,
  type SyncCryptoBackend,
  type SyncCryptoFallbackEvent
} from '../SyncCryptoBackend'
import { createJavaScriptSyncCryptoBackend } from '../SyncCryptoReference'

const SECP = new Set([
  'signDigest',
  'verifyDigest',
  'publicKeyFromPrivate',
  'multiplyPublicKey',
  'tweakPrivateKeyAdd',
  'tweakPublicKeyAdd',
  'recoverPublicKey',
  'deriveChildPrivateKey',
  'deriveChildPublicKey'
])

export interface Spy {
  backend: SyncCryptoBackend
  calls: string[]
  args: Record<string, unknown[][]>
  events: SyncCryptoFallbackEvent[]
}

let active: SyncCryptoBackend | undefined

/** Removes the backend that the last `installSpy` registered. Call it in `afterEach`. */
export function removeSpy(): void {
  if (active !== undefined) unregisterSyncCryptoBackend(active)
  active = undefined
}

/**
 * Registers a backend that runs the SDK's JavaScript and records each call.
 * `family` chooses which operations it provides, so a test watches only its own.
 * `override` replaces operations and `drop` removes them.
 */
export function installSpy(
  family: 'secp' | 'hash',
  override: Record<string, unknown> = {},
  drop: string[] = []
): Spy {
  removeSpy()
  const base = createJavaScriptSyncCryptoBackend() as unknown as Record<string, unknown>
  const calls: string[] = []
  const args: Record<string, unknown[][]> = {}
  const events: SyncCryptoFallbackEvent[] = []
  const backend: Record<string, unknown> = { name: 'spy' }
  for (const [name, fn] of Object.entries(base)) {
    if (typeof fn !== 'function' || SECP.has(name) !== (family === 'secp')) continue
    backend[name] = (...a: unknown[]) => {
      calls.push(name)
      args[name] ??= []
      args[name].push(a)
      return (fn as (...x: unknown[]) => unknown)(...a)
    }
  }
  Object.assign(backend, override)
  for (const name of drop) delete backend[name]
  active = backend as SyncCryptoBackend
  registerSyncCryptoBackend(active, { selfTest: false, onFallback: event => events.push(event) })
  return { backend: active, calls, args, events }
}
