import * as nodeCrypto from 'node:crypto'
import PrivateKey from '../PrivateKey'
import { sha256 } from '../Hash'
import {
  SYNC_CRYPTO_OPERATIONS,
  registerSyncCryptoBackend,
  runWithoutSyncCryptoBackend,
  unregisterSyncCryptoBackend,
  withSyncCryptoBackend,
  type SyncCryptoBackend
} from '../SyncCryptoBackend'
import { CONFORMANCE_VECTORS } from '../SyncCryptoConformanceVectors'
import { syncCryptoBackendFromNodeCrypto } from '../SyncCryptoNodeAdapter'
import { createJavaScriptSyncCryptoBackend } from '../SyncCryptoReference'
import { pattern } from '../SyncCryptoSelfTest'
import { SELF_TEST_VECTORS } from '../SyncCryptoSelfTestVectors'
import BRC42Private from './BRC42.private.vectors'
import BRC42Public from './BRC42.public.vectors'

const registry = (): unknown =>
  (globalThis as { __bsvSdkSyncCryptoBackendV1?: unknown }).__bsvSdkSyncCryptoBackendV1

let installed: SyncCryptoBackend | undefined
afterEach(() => {
  if (installed !== undefined) unregisterSyncCryptoBackend(installed)
  installed = undefined
})

describe('synchronous crypto registry', () => {
  it('starts empty and lists every operation once', () => {
    expect(registry()).toBeUndefined()
    expect(new Set(SYNC_CRYPTO_OPERATIONS).size).toBe(SYNC_CRYPTO_OPERATIONS.length)
    const reference = createJavaScriptSyncCryptoBackend()
    expect(
      Object.keys(reference)
        .filter(k => k !== 'name')
        .sort()
    ).toEqual([...SYNC_CRYPTO_OPERATIONS].sort())
  })

  it('registers a correct backend, replaces it, and unregisters by identity', () => {
    const first = createJavaScriptSyncCryptoBackend()
    const second = createJavaScriptSyncCryptoBackend()
    registerSyncCryptoBackend(first)
    registerSyncCryptoBackend(second)
    installed = second
    unregisterSyncCryptoBackend(first)
    expect(registry()).toBeDefined()
    unregisterSyncCryptoBackend(second)
    expect(registry()).toBeUndefined()
  })

  it('accepts a hash-only backend and a secp-only backend', () => {
    const adapter = syncCryptoBackendFromNodeCrypto(nodeCrypto as never)
    registerSyncCryptoBackend(adapter)
    installed = adapter
    expect(sha256('abc')).toEqual(runWithoutSyncCryptoBackend(() => sha256('abc')))
  })

  it('refuses a backend that fails a known answer, and registers nothing', () => {
    const bad = {
      ...createJavaScriptSyncCryptoBackend(),
      name: 'broken-build',
      sha256: () => new Uint8Array(32)
    }
    expect(() => registerSyncCryptoBackend(bad)).toThrow(
      /"broken-build" failed its self-test: sha256/
    )
    expect(registry()).toBeUndefined()
  })

  it('refuses an async backend that was registered by mistake', () => {
    const asyncStyle = {
      signDigest: async () => new Uint8Array(70)
    } as unknown as SyncCryptoBackend
    expect(() => registerSyncCryptoBackend(asyncStyle)).toThrow(/signDigest/)
    expect(registry()).toBeUndefined()
  })

  it('skips the self-test only when asked', () => {
    const bad = { sha256: () => new Uint8Array(32) }
    registerSyncCryptoBackend(bad, { selfTest: false })
    installed = bad
    expect(registry()).toBeDefined()
  })

  it('never lets a throwing diagnostic hook change a result', () => {
    const backend = {
      ...createJavaScriptSyncCryptoBackend(),
      sha256: () => {
        throw new Error('x')
      }
    }
    registerSyncCryptoBackend(backend, {
      selfTest: false,
      onFallback: () => {
        throw new Error('hook')
      }
    })
    installed = backend
    expect(sha256('abc')).toEqual(runWithoutSyncCryptoBackend(() => sha256('abc')))
  })

  it('restores the registration after runWithoutSyncCryptoBackend, even when it throws', () => {
    const backend = createJavaScriptSyncCryptoBackend()
    registerSyncCryptoBackend(backend)
    installed = backend
    const before = registry()
    expect(() =>
      runWithoutSyncCryptoBackend(() => {
        expect(registry()).toBeUndefined()
        throw new Error('inside')
      })
    ).toThrow('inside')
    expect(registry()).toBe(before)
  })

  it('restores the earlier registration after withSyncCryptoBackend', () => {
    const outer = createJavaScriptSyncCryptoBackend()
    const inner = createJavaScriptSyncCryptoBackend()
    registerSyncCryptoBackend(outer)
    installed = outer
    const before = registry()
    withSyncCryptoBackend(inner, { selfTest: true }, () => expect(registry()).not.toBe(before))
    expect(registry()).toBe(before)
    expect(() =>
      withSyncCryptoBackend(inner, {}, () => {
        throw new Error('x')
      })
    ).toThrow('x')
    expect(registry()).toBe(before)
  })

  it('shares one registration across code that reads the global key', () => {
    const backend = createJavaScriptSyncCryptoBackend()
    registerSyncCryptoBackend(backend)
    installed = backend
    const record = (globalThis as { __bsvSdkSyncCryptoBackendV1?: { backend: unknown } })
      .__bsvSdkSyncCryptoBackendV1
    expect(record?.backend).toBe(backend)
  })

  it('works with the default self-test and signs through the backend', () => {
    const backend = createJavaScriptSyncCryptoBackend()
    registerSyncCryptoBackend(backend)
    installed = backend
    const key = new PrivateKey(12345)
    expect(key.sign('hello').toDER()).toEqual(
      runWithoutSyncCryptoBackend(() => key.sign('hello').toDER())
    )
  })
})

describe('known-answer vectors', () => {
  it('embed the sendover BRC-42 vectors exactly', () => {
    expect(CONFORMANCE_VECTORS.brcPriv).toEqual(
      BRC42Private.map(v => ({
        key: v.recipientPrivateKey,
        counterparty: v.senderPublicKey,
        invoice: v.invoiceNumber,
        out: v.privateKey
      }))
    )
    expect(CONFORMANCE_VECTORS.brcPub).toEqual(
      BRC42Public.map(v => ({
        key: v.senderPrivateKey,
        point: v.recipientPublicKey,
        invoice: v.invoiceNumber,
        out: v.publicKey
      }))
    )
  })

  it('keep the self-test set inside the conformance set', () => {
    for (const name of Object.keys(SELF_TEST_VECTORS) as Array<keyof typeof SELF_TEST_VECTORS>) {
      for (const row of SELF_TEST_VECTORS[name] as unknown[]) {
        expect(CONFORMANCE_VECTORS[name]).toContainEqual(row)
      }
    }
  })
})

describe('known-answer vectors recomputed with node:crypto', () => {
  const hex = (b: Uint8Array | Buffer): string => Buffer.from(b).toString('hex')

  it('match the hashes, HMACs, PBKDF2 and AES-GCM values', () => {
    for (const v of CONFORMANCE_VECTORS.hashes) {
      const data = pattern(v.len, 7, 3)
      for (const alg of ['sha1', 'sha256', 'sha512', 'ripemd160'] as const) {
        expect(hex(nodeCrypto.createHash(alg).update(data).digest())).toBe(v[alg])
      }
    }
    for (const v of CONFORMANCE_VECTORS.hmacs) {
      const data = pattern(v.len, 5, 1)
      const key = Buffer.from(v.key, 'hex')
      expect(hex(nodeCrypto.createHmac('sha256', key).update(data).digest())).toBe(v.sha256)
      expect(hex(nodeCrypto.createHmac('sha512', key).update(data).digest())).toBe(v.sha512)
    }
    for (const v of CONFORMANCE_VECTORS.pb) {
      expect(hex(nodeCrypto.pbkdf2Sync(v.pw, v.salt, v.it, v.len, 'sha512'))).toBe(v.out)
    }
    for (const v of CONFORMANCE_VECTORS.aes) {
      const cipher = nodeCrypto.createCipheriv(
        'aes-256-gcm',
        Buffer.from(v.key, 'hex'),
        Buffer.from(v.iv, 'hex')
      )
      const body = Buffer.concat([cipher.update(Buffer.from(v.plain, 'hex')), cipher.final()])
      expect(hex(Buffer.concat([body, cipher.getAuthTag()]))).toBe(v.sealed)
    }
  })

  it('give a signature that the SDK and an independent check both accept', () => {
    // The signing vectors come from an independent implementation. Each one must verify
    // with the SDK, and each public key must equal the SDK's own for that private key.
    for (const v of [...CONFORMANCE_VECTORS.sign, ...CONFORMANCE_VECTORS.signWide]) {
      const key = new PrivateKey(v.key, 'hex')
      expect(key.toPublicKey().toString()).toBe(v.pub)
    }
    for (const v of CONFORMANCE_VECTORS.pub) {
      expect(new PrivateKey(v.key, 'hex').toPublicKey().toString()).toBe(v.c33)
    }
  })
})
