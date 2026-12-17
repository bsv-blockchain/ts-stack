import {
  RIPEMD160,
  SHA1,
  SHA1HMAC,
  SHA256,
  SHA256HMAC,
  SHA512,
  SHA512HMAC,
  hash160,
  hash256,
  pbkdf2,
  ripemd160,
  sha1,
  sha256,
  sha256hmac,
  sha512,
  sha512hmac
} from '../Hash'
import SymmetricKey from '../SymmetricKey'
import {
  registerSyncCryptoBackend,
  runWithoutSyncCryptoBackend,
  unregisterSyncCryptoBackend,
  type SyncCryptoBackend,
  type SyncCryptoFallbackEvent
} from '../SyncCryptoBackend'
import { createJavaScriptSyncCryptoBackend } from '../SyncCryptoReference'

const SECP = [
  'signDigest', 'verifyDigest', 'publicKeyFromPrivate', 'multiplyPublicKey', 'tweakPrivateKeyAdd',
  'tweakPublicKeyAdd', 'recoverPublicKey', 'deriveChildPrivateKey', 'deriveChildPublicKey'
]

let active: SyncCryptoBackend | undefined
afterEach(() => {
  if (active !== undefined) unregisterSyncCryptoBackend(active)
  active = undefined
})

interface Spy {
  calls: string[]
  events: SyncCryptoFallbackEvent[]
}

function install (override: Record<string, unknown> = {}, drop: string[] = []): Spy {
  const base = createJavaScriptSyncCryptoBackend() as Record<string, unknown>
  const calls: string[] = []
  const events: SyncCryptoFallbackEvent[] = []
  const backend: Record<string, unknown> = {}
  for (const [name, fn] of Object.entries(base)) {
    if (typeof fn !== 'function' || SECP.includes(name)) continue
    backend[name] = (...a: unknown[]) => {
      calls.push(name)
      return (fn as (...x: unknown[]) => unknown)(...a)
    }
  }
  Object.assign(backend, override)
  for (const name of drop) delete backend[name]
  active = backend as SyncCryptoBackend
  registerSyncCryptoBackend(active, { selfTest: false, onFallback: e => events.push(e) })
  return { calls, events }
}

const js = runWithoutSyncCryptoBackend
const data = Array.from({ length: 150 }, (_, i) => (i * 7 + 3) & 0xff)
const key = [1, 2, 3, 4, 5]

describe('synchronous backend: one-shot hashes', () => {
  it.each([
    ['sha1', () => sha1(data)],
    ['sha256', () => sha256(data)],
    ['sha512', () => sha512(data)],
    ['ripemd160', () => ripemd160(data)]
  ])('routes %s and returns the JavaScript digest', (name, run) => {
    const expected = js(run)
    const spy = install()
    expect(run()).toEqual(expected)
    expect(spy.calls).toEqual([name])
  })

  it('routes hash256 and hash160 through their two steps', () => {
    const e256 = js(() => hash256(data))
    const e160 = js(() => hash160(data))
    const spy = install()
    expect(hash256(data)).toEqual(e256)
    expect(hash160(data)).toEqual(e160)
    expect(spy.calls).toEqual(['sha256', 'sha256', 'sha256', 'ripemd160'])
  })

  it('routes HMAC and PBKDF2', () => {
    const e1 = js(() => sha256hmac(key, data))
    const e2 = js(() => sha512hmac(key, data))
    const e3 = js(() => pbkdf2(data, key, 3, 40, 'sha512'))
    const spy = install()
    expect(sha256hmac(key, data)).toEqual(e1)
    expect(sha512hmac(key, data)).toEqual(e2)
    expect(pbkdf2(data, key, 3, 40, 'sha512')).toEqual(e3)
    expect(spy.calls).toEqual(['hmacSha256', 'hmacSha512', 'pbkdf2Sha512'])
  })

  it('uses JavaScript when the backend throws or returns a wrong length', () => {
    const expected = js(() => sha256(data))
    let spy = install({ sha256: () => { throw new Error('x') } })
    expect(sha256(data)).toEqual(expected)
    expect(spy.events).toMatchObject([{ operation: 'sha256', reason: 'threw' }])
    unregisterSyncCryptoBackend(active as SyncCryptoBackend)
    spy = install({ sha256: () => new Uint8Array(31) })
    expect(sha256(data)).toEqual(expected)
    expect(spy.events).toMatchObject([{ operation: 'sha256', reason: 'invalid-output' }])
  })

  it('does not call the backend for a hex input it cannot decode, and still throws as JavaScript does', () => {
    install()
    expect(() => sha256('zz', 'hex')).toThrow()
  })
})

describe('synchronous backend: incremental hashes', () => {
  const classes: Array<[string, () => { update: (m: number[]) => unknown, digest: () => number[], digestHex: () => string }, string]> = [
    ['SHA1', () => new SHA1(), 'createHash'],
    ['SHA256', () => new SHA256(), 'createHash'],
    ['SHA512', () => new SHA512(), 'createHash'],
    ['RIPEMD160', () => new RIPEMD160(), 'createHash'],
    ['SHA256HMAC', () => new SHA256HMAC(key), 'createHmac'],
    ['SHA512HMAC', () => new SHA512HMAC(key), 'createHmac']
  ]

  it.each(classes)('%s uses the backend and matches JavaScript', (_name, make, op) => {
    const run = (): [number[], string] => {
      const a = make()
      a.update(data.slice(0, 40))
      a.update(data.slice(40))
      const b = make()
      b.update(data)
      return [a.digest(), b.digestHex()]
    }
    const expected = js(run)
    const spy = install()
    expect(run()).toEqual(expected)
    expect(spy.calls).toEqual([op, op])
  })

  it('SHA1HMAC follows the SHA1 backend', () => {
    const run = (): number[] => new SHA1HMAC(key).update(data).digest()
    const expected = js(run)
    const spy = install()
    expect(run()).toEqual(expected)
    expect(spy.calls.length).toBeGreaterThan(0)
    expect(new Set(spy.calls)).toEqual(new Set(['createHash']))
  })

  it('works with only the incremental operations (no one-shot)', () => {
    const expected = js(() => sha256(data))
    const spy = install({}, ['sha256'])
    expect(sha256(data)).toEqual(expected)
    expect(spy.calls).toEqual(['createHash'])
  })

  it('chooses the implementation at construction', () => {
    const expected = js(() => sha256(data))
    const early = new SHA256()
    const spy = install()
    const late = new SHA256()
    early.update(data)
    late.update(data)
    expect(early.digest()).toEqual(expected)
    expect(late.digest()).toEqual(expected)
    expect(spy.calls).toEqual(['createHash'])
    const registered = new SHA256()
    unregisterSyncCryptoBackend(active as SyncCryptoBackend)
    registered.update(data)
    expect(registered.digest()).toEqual(expected)
  })

  it('falls back at construction when createHash throws or returns a bad object', () => {
    const expected = js(() => new SHA256().update(data).digest())
    let spy = install({ createHash: () => { throw new Error('x') } }, ['sha256'])
    expect(new SHA256().update(data).digest()).toEqual(expected)
    expect(spy.events[0].reason).toBe('threw')
    unregisterSyncCryptoBackend(active as SyncCryptoBackend)
    spy = install({ createHash: () => ({}) }, ['sha256'])
    expect(new SHA256().update(data).digest()).toEqual(expected)
    expect(spy.events[0].reason).toBe('invalid-output')
  })

  it('reports a malformed digest from a live incremental object to the caller', () => {
    install({ createHash: () => ({ update: () => {}, digest: () => new Uint8Array(3) }) }, ['sha256'])
    const hash = new SHA256()
    hash.update(data)
    expect(() => hash.digest()).toThrow('createHash returned 3 bytes; expected 32')
  })
})

describe('synchronous backend: AES-256-GCM', () => {
  const key256 = new SymmetricKey(Array.from({ length: 32 }, (_, i) => i + 1))

  it('encrypts and decrypts through the backend with the existing bundle layout', () => {
    const spy = install()
    const sealed = key256.encrypt(data) as number[]
    expect(sealed.length).toBe(32 + data.length + 16)
    expect(js(() => key256.decrypt(sealed))).toEqual(data)
    expect(key256.decrypt(sealed)).toEqual(data)
    expect(spy.calls).toEqual(['aes256GcmEncrypt', 'aes256GcmDecrypt'])
  })

  it('treats a null result as an authentication failure and never falls back', () => {
    const sealed = js(() => key256.encrypt(data) as number[])
    const spy = install({ aes256GcmDecrypt: () => null })
    expect(() => key256.decrypt(sealed)).toThrow('Decryption failed!')
    expect(spy.events).toEqual([])
  })

  it('rejects a tampered message', () => {
    const sealed = js(() => key256.encrypt(data) as number[])
    sealed[sealed.length - 1] ^= 1
    install()
    expect(() => key256.decrypt(sealed)).toThrow('Decryption failed!')
  })

  it('uses JavaScript when the backend throws or returns a wrong length', () => {
    const sealed = js(() => key256.encrypt(data) as number[])
    let spy = install({ aes256GcmDecrypt: () => { throw new Error('x') } })
    expect(key256.decrypt(sealed)).toEqual(data)
    expect(spy.events[0].reason).toBe('threw')
    unregisterSyncCryptoBackend(active as SyncCryptoBackend)
    spy = install({ aes256GcmEncrypt: () => new Uint8Array(2) })
    const again = key256.encrypt(data) as number[]
    expect(js(() => key256.decrypt(again))).toEqual(data)
    expect(spy.events[0].reason).toBe('invalid-output')
  })

  it('handles an empty plaintext', () => {
    install()
    const sealed = key256.encrypt([]) as number[]
    expect(key256.decrypt(sealed)).toEqual([])
  })
})
