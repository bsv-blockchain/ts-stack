import * as nodeCrypto from 'node:crypto'
import {
  runSyncCryptoConformance,
  createJavaScriptSyncCryptoBackend
} from '../SyncCryptoConformance'
import { syncCryptoBackendFromNodeCrypto } from '../SyncCryptoNodeAdapter'
import {
  SYNC_CRYPTO_OPERATIONS,
  registerSyncCryptoBackend,
  runWithoutSyncCryptoBackend,
  unregisterSyncCryptoBackend,
  type SyncCryptoBackend,
  type SyncCryptoOperation
} from '../SyncCryptoBackend'
import { ripemd160 } from '../Hash'
import { SECP256K1_N as N } from '../SyncCryptoSelfTest'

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
    [
      'one flipped byte',
      out => {
        if (out instanceof Uint8Array) {
          const c = Uint8Array.from(out)
          c[c.length - 1] ^= 1
          return c
        }
        if (typeof out === 'boolean') return !out
        return out
      }
    ]
  ]

  // For each operation: a backend that returns one wrong value must be caught.
  const operations = SYNC_CRYPTO_OPERATIONS.filter(
    op => op !== 'createHash' && op !== 'createHmac'
  ) as SyncCryptoOperation[]

  it.each(operations)('detects a wrong result from %s', operation => {
    const wrong = { ...reference } as Record<string, unknown>
    const real = (reference as Record<string, (...a: unknown[]) => unknown>)[operation]
    wrong[operation] = (...args: unknown[]) => mutations[0][1](real(...args))
    const report = runSyncCryptoConformance(wrong as SyncCryptoBackend, {
      cases: 0,
      operations: [operation]
    })
    expect(report.failures.length).toBeGreaterThan(0)
  })

  it.each(operations)('detects a throwing %s', operation => {
    const broken = { ...reference } as Record<string, unknown>
    broken[operation] = () => {
      throw new Error('native failure')
    }
    const report = runSyncCryptoConformance(broken as SyncCryptoBackend, {
      cases: 0,
      operations: [operation]
    })
    expect(report.failures.length).toBeGreaterThan(0)
  })

  it('detects a wrong incremental hash and a wrong incremental HMAC', () => {
    for (const operation of ['createHash', 'createHmac'] as const) {
      const real = (
        reference as Record<
          string,
          (...a: unknown[]) => { update: (d: Uint8Array) => void; digest: () => Uint8Array }
        >
      )[operation]
      const wrong = {
        ...reference,
        [operation]: (...args: unknown[]) => {
          const inner = real(...args)
          return {
            update: (d: Uint8Array) => inner.update(d),
            digest: () => {
              const o = Uint8Array.from(inner.digest())
              o[0] ^= 1
              return o
            }
          }
        }
      } as SyncCryptoBackend
      const report = runSyncCryptoConformance(wrong, { cases: 0, operations: [operation] })
      expect(report.failures.length).toBeGreaterThan(0)
    }
  })

  it('detects a decrypt that accepts a forged tag', () => {
    const lax = {
      ...reference,
      aes256GcmDecrypt: (key: Uint8Array, iv: Uint8Array, sealed: Uint8Array) =>
        sealed.slice(0, sealed.length - 16)
    } as SyncCryptoBackend
    const report = runSyncCryptoConformance(lax, { cases: 0, operations: ['aes256GcmDecrypt'] })
    expect(report.failures.length).toBeGreaterThan(0)
  })

  it('does not require a backend to handle a digest at or above n', () => {
    // The SDK subtracts n first, so a backend never receives such a digest. A backend that
    // differs for one still passes, and the SDK entry points still give the exact result.
    const tooWide = (digest: Uint8Array): boolean =>
      BigInt('0x' + Buffer.from(digest).toString('hex')) >= N
    const raw = {
      ...reference,
      signDigest: (key: Uint8Array, digest: Uint8Array) => {
        const out = Uint8Array.from(reference.signDigest?.(key, digest) as Uint8Array)
        if (tooWide(digest)) out[out.length - 1] ^= 1
        return out
      }
    } as SyncCryptoBackend
    const report = runSyncCryptoConformance(raw, { cases: 2, operations: ['signDigest'] })
    expect(report.failures).toEqual([])
  })

  it('catches an SDK entry point that sends the wrong digest to the backend', () => {
    // A backend that signs a digest at or above n with a different nonce is only exact
    // when the SDK reduces first. Make the backend wrong for every digest above 2^255.
    const wrong = {
      ...reference,
      signDigest: (key: Uint8Array, digest: Uint8Array) => {
        const out = Uint8Array.from(reference.signDigest?.(key, digest) as Uint8Array)
        if (digest[0] >= 0x80) out[out.length - 1] ^= 1
        return out
      }
    } as SyncCryptoBackend
    const report = runSyncCryptoConformance(wrong, { cases: 2, operations: ['signDigest'] })
    expect(report.failures.length).toBeGreaterThan(0)
  })

  it('passes a Node module that lacks an algorithm, and still hashes with it', () => {
    const noRipemd = {
      ...nodeCrypto,
      createHash: (algorithm: string) => {
        if (algorithm === 'ripemd160') throw new Error('unsupported')
        return nodeCrypto.createHash(algorithm)
      }
    }
    const adapter = syncCryptoBackendFromNodeCrypto(noRipemd as never)
    expect(adapter.ripemd160).toBeUndefined()
    expect(adapter.sha256).toBeDefined()
    expect(() => registerSyncCryptoBackend(adapter)).not.toThrow()
    try {
      expect(ripemd160(Array.from({ length: 10 }, (_, i) => i))).toEqual(
        runWithoutSyncCryptoBackend(() => ripemd160(Array.from({ length: 10 }, (_, i) => i)))
      )
    } finally {
      unregisterSyncCryptoBackend(adapter)
    }
    expect(runSyncCryptoConformance(adapter, { cases: 1 }).failures).toEqual([])
  })

  it('restores the earlier registration', () => {
    const registry = globalThis as { __bsvSdkSyncCryptoBackendV1?: unknown }
    expect(registry.__bsvSdkSyncCryptoBackendV1).toBeUndefined()
    runSyncCryptoConformance(reference, { cases: 1, operations: ['sha256'] })
    expect(registry.__bsvSdkSyncCryptoBackendV1).toBeUndefined()
  })
})
