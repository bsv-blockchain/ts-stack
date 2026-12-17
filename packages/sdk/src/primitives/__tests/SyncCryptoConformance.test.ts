import * as nodeCrypto from 'node:crypto'
import {
  runSyncCryptoConformance,
  createJavaScriptSyncCryptoBackend
} from '../SyncCryptoConformance'
import { syncCryptoBackendFromNodeCrypto } from '../SyncCryptoNodeAdapter'
import type { SyncCryptoBackend, SyncCryptoOperation } from '../SyncCryptoBackend'
import { SYNC_CRYPTO_OPERATIONS } from '../SyncCryptoBackend'

const reference = createJavaScriptSyncCryptoBackend()

describe('synchronous backend conformance checker', () => {
  it('passes the JavaScript reference backend', () => {
    const report = runSyncCryptoConformance(reference, { cases: 3 })
    expect(report.failures).toEqual([])
    expect(report.passed).toBeGreaterThan(500)
  })

  it('passes the hash and AES operations that a Node crypto module provides', () => {
    const adapter = syncCryptoBackendFromNodeCrypto(nodeCrypto as never)
    const report = runSyncCryptoConformance(adapter, { cases: 4 })
    expect(report.failures).toEqual([])
    expect(report.passed).toBeGreaterThan(200)
  })

  it('is repeatable for one seed', () => {
    const a = runSyncCryptoConformance(reference, { cases: 2, seed: 7, operations: ['signDigest'] })
    const b = runSyncCryptoConformance(reference, { cases: 2, seed: 7, operations: ['signDigest'] })
    expect(a).toEqual(b)
  })

  const mutations: Array<[string, (out: unknown) => unknown]> = [
    ['one flipped byte', out => {
      if (out instanceof Uint8Array) { const c = Uint8Array.from(out); c[c.length - 1] ^= 1; return c }
      if (typeof out === 'boolean') return !out
      return out
    }]
  ]

  // For each operation: a backend that returns one wrong value must be caught.
  const operations = SYNC_CRYPTO_OPERATIONS.filter(
    op => op !== 'createHash' && op !== 'createHmac'
  ) as SyncCryptoOperation[]

  it.each(operations)('detects a wrong result from %s', operation => {
    const wrong = { ...reference } as Record<string, unknown>
    const real = (reference as Record<string, (...a: unknown[]) => unknown>)[operation]
    wrong[operation] = (...args: unknown[]) => mutations[0][1](real(...args))
    const report = runSyncCryptoConformance(wrong as SyncCryptoBackend, { cases: 0, operations: [operation] })
    expect(report.failures.length).toBeGreaterThan(0)
  })

  it.each(operations)('detects a throwing %s', operation => {
    const broken = { ...reference } as Record<string, unknown>
    broken[operation] = () => { throw new Error('native failure') }
    const report = runSyncCryptoConformance(broken as SyncCryptoBackend, { cases: 0, operations: [operation] })
    expect(report.failures.length).toBeGreaterThan(0)
  })

  it('detects a wrong incremental hash and a wrong incremental HMAC', () => {
    for (const operation of ['createHash', 'createHmac'] as const) {
      const real = (reference as Record<string, (...a: unknown[]) => { update: (d: Uint8Array) => void, digest: () => Uint8Array }>)[operation]
      const wrong = {
        ...reference,
        [operation]: (...args: unknown[]) => {
          const inner = real(...args)
          return { update: (d: Uint8Array) => inner.update(d), digest: () => { const o = Uint8Array.from(inner.digest()); o[0] ^= 1; return o } }
        }
      } as SyncCryptoBackend
      const report = runSyncCryptoConformance(wrong, { cases: 0, operations: [operation] })
      expect(report.failures.length).toBeGreaterThan(0)
    }
  })

  it('detects a decrypt that accepts a forged tag', () => {
    const lax = {
      ...reference,
      aes256GcmDecrypt: (key: Uint8Array, iv: Uint8Array, sealed: Uint8Array) => {
        const body = sealed.slice(0, sealed.length - 16)
        return reference.aes256GcmDecrypt?.(key, iv, reference.aes256GcmEncrypt?.(key, iv, new Uint8Array(0)) as Uint8Array) === null ? body : body
      }
    } as SyncCryptoBackend
    const report = runSyncCryptoConformance(lax, { cases: 2, operations: ['aes256GcmDecrypt'] })
    expect(report.failures.length).toBeGreaterThan(0)
  })

  it('detects a backend that signs without reducing a digest at or above n', () => {
    // A backend whose nonce uses the raw digest signs differently for a digest >= n only.
    const raw = {
      ...reference,
      signDigest: (key: Uint8Array, digest: Uint8Array) => {
        const out = reference.signDigest?.(key, digest) as Uint8Array
        const big = digest[0] === 0xff && digest[1] === 0xff && digest[2] === 0xff
        if (!big) return out
        const copy = Uint8Array.from(out)
        copy[copy.length - 1] ^= 1
        return copy
      }
    } as SyncCryptoBackend
    const report = runSyncCryptoConformance(raw, { cases: 2, operations: ['signDigest'] })
    expect(report.failures.length).toBeGreaterThan(0)
  })

  it('restores the earlier registration', () => {
    const registry = globalThis as { __bsvSdkSyncCryptoBackendV1?: unknown }
    expect(registry.__bsvSdkSyncCryptoBackendV1).toBeUndefined()
    runSyncCryptoConformance(reference, { cases: 1, operations: ['sha256'] })
    expect(registry.__bsvSdkSyncCryptoBackendV1).toBeUndefined()
  })
})
