import BigNumber from '../BigNumber'
import Curve from '../Curve'
import { sign, verify } from '../ECDSA'
import PrivateKey from '../PrivateKey'
import PublicKey from '../PublicKey'
import Signature from '../Signature'
import {
  registerSyncCryptoBackend,
  runWithoutSyncCryptoBackend,
  unregisterSyncCryptoBackend,
  type SyncCryptoBackend,
  type SyncCryptoFallbackEvent
} from '../SyncCryptoBackend'
import { createJavaScriptSyncCryptoBackend } from '../SyncCryptoReference'
import {
  decodeSec1Point,
  isWellFormedString,
  multiplyPointNative,
  tweakPrivateKeyNative,
  tweakPublicKeyNative
} from '../SyncCryptoSecp'
import BRC42Private from './BRC42.private.vectors'
import BRC42Public from './BRC42.public.vectors'

const n = new Curve().n

interface Spy {
  backend: SyncCryptoBackend
  calls: string[]
  args: Record<string, unknown[][]>
  events: SyncCryptoFallbackEvent[]
}

function install (override: Partial<SyncCryptoBackend> = {}, keep: string[] = []): Spy {
  const base = createJavaScriptSyncCryptoBackend() as Record<string, unknown>
  const calls: string[] = []
  const args: Record<string, unknown[][]> = {}
  const events: SyncCryptoFallbackEvent[] = []
  const backend: Record<string, unknown> = { name: 'spy' }
  for (const [name, fn] of Object.entries(base)) {
    if (typeof fn !== 'function' || NON_SECP.has(name)) continue
    backend[name] = (...a: unknown[]) => {
      calls.push(name)
      ;(args[name] ??= []).push(a)
      return (fn as (...x: unknown[]) => unknown)(...a)
    }
  }
  Object.assign(backend, override)
  for (const name of keep) delete backend[name]
  registerSyncCryptoBackend(backend as SyncCryptoBackend, {
    selfTest: false,
    onFallback: event => events.push(event)
  })
  active = backend as SyncCryptoBackend
  return { backend: active, calls, args, events }
}

let active: SyncCryptoBackend | undefined

// These tests watch the secp256k1 operations only. Hash and AES have their own tests.
const NON_SECP = new Set([
  'sha1', 'sha256', 'sha512', 'ripemd160', 'hmacSha256', 'hmacSha512', 'pbkdf2Sha512',
  'createHash', 'createHmac', 'aes256GcmEncrypt', 'aes256GcmDecrypt'
])

afterEach(() => {
  if (active !== undefined) unregisterSyncCryptoBackend(active)
  active = undefined
})

const js = runWithoutSyncCryptoBackend
const key = new PrivateKey('1e5edd45de6d22deebef4596b80444ffcc29143839c1dce18db470e25b4be7b5', 'hex')
const other = new PrivateKey(Array.from({ length: 32 }, (_, i) => i + 1)).toPublicKey()

describe('synchronous backend: ECDSA signing', () => {
  it('routes a low-S RFC 6979 signature and returns the JavaScript bytes', () => {
    const expected = js(() => key.sign('hello').toDER())
    const spy = install()
    expect(key.sign('hello').toDER()).toEqual(expected)
    expect(spy.calls).toEqual(['signDigest'])
  })

  it('keeps customK, as a number or a function, on JavaScript', () => {
    const msg = new BigNumber(12345)
    const k = new BigNumber(99)
    const expected = js(() => sign(msg, key, true, k).toDER())
    const spy = install()
    expect(sign(msg, key, true, k).toDER()).toEqual(expected)
    expect(sign(msg, key, true, () => new BigNumber(99)).toDER()).toEqual(expected)
    expect(spy.calls).toEqual([])
    expect(spy.events.map(e => e.detail)).toEqual(['customK', 'customK'])
  })

  it('keeps forceLowS=false on JavaScript', () => {
    const msg = new BigNumber(777)
    const expected = js(() => sign(msg, key, false).toDER())
    const spy = install()
    expect(sign(msg, key, false).toDER()).toEqual(expected)
    expect(spy.calls).toEqual([])
    expect(spy.events[0]).toMatchObject({ operation: 'signDigest', reason: 'ineligible' })
  })

  it.each([
    ['zero', new BigNumber(0)],
    ['negative', new BigNumber(-5)],
    ['equal to n', n.clone()],
    ['above n', n.addn(3)]
  ])('does not send a %s private key to the backend', (_name, bad) => {
    const msg = new BigNumber(4242)
    let expected: string | undefined
    try {
      expected = js(() => JSON.stringify(sign(msg, bad, true).toDER()))
    } catch {
      expected = undefined
    }
    const spy = install()
    let actual: string | undefined
    try {
      actual = JSON.stringify(sign(msg, bad, true).toDER())
    } catch {
      actual = undefined
    }
    expect(actual).toEqual(expected)
    expect(spy.calls).toEqual([])
  })

  it('reduces a digest at or above n before the call, so the nonce matches JavaScript', () => {
    for (const digest of [n.clone(), n.addn(1), new BigNumber('f'.repeat(64), 16)]) {
      const expected = js(() => sign(digest, key, true).toDER())
      const spy = install()
      expect(sign(digest, key, true).toDER()).toEqual(expected)
      const sent = spy.args.signDigest[0][1] as Uint8Array
      expect(new BigNumber(Array.from(sent)).cmp(n)).toBeLessThan(0)
      unregisterSyncCryptoBackend(active as SyncCryptoBackend)
    }
  })

  it('uses JavaScript when the backend throws', () => {
    const expected = js(() => key.sign('boom').toDER())
    const spy = install({ signDigest: () => { throw new Error('native failure') } })
    expect(key.sign('boom').toDER()).toEqual(expected)
    expect(spy.events).toMatchObject([{ operation: 'signDigest', reason: 'threw' }])
  })

  it.each([
    ['a wrong length', () => new Uint8Array(3)],
    ['a non-byte value', () => 'nope' as unknown as Uint8Array],
    ['a Promise', () => Promise.resolve(new Uint8Array(70)) as unknown as Uint8Array]
  ])('uses JavaScript when the backend returns %s', (_name, bad) => {
    const expected = js(() => key.sign('bad').toDER())
    const spy = install({ signDigest: bad })
    expect(key.sign('bad').toDER()).toEqual(expected)
    expect(spy.events).toMatchObject([{ operation: 'signDigest', reason: 'invalid-output' }])
  })

  it('rejects a high-S signature from the backend', () => {
    const expected = js(() => key.sign('high').toDER())
    const high = (digest: Uint8Array, k: Uint8Array): Uint8Array => {
      const good = js(() => sign(new BigNumber(Array.from(digest)), new BigNumber(Array.from(k)), true))
      return Uint8Array.from(new Signature(good.r, n.sub(good.s)).toDER() as number[])
    }
    const spy = install({ signDigest: (k, d) => high(d, k) })
    expect(key.sign('high').toDER()).toEqual(expected)
    expect(spy.events).toMatchObject([{ operation: 'signDigest', reason: 'invalid-output' }])
  })

  it('falls back when the operation is absent', () => {
    const expected = js(() => key.sign('absent').toDER())
    const spy = install({}, ['signDigest'])
    expect(key.sign('absent').toDER()).toEqual(expected)
    expect(spy.calls).toEqual([])
    expect(spy.events).toEqual([])
  })
})

describe('synchronous backend: ECDSA verification', () => {
  it('routes verification and accepts a high-S signature as JavaScript does', () => {
    const msg = new BigNumber(Array.from({ length: 32 }, (_, i) => i * 3 + 1))
    const sig = js(() => sign(msg, key, true))
    const high = new Signature(sig.r, n.sub(sig.s))
    const publicKey = js(() => key.toPublicKey())
    const spy = install()
    expect(verify(msg, sig, publicKey)).toBe(true)
    expect(verify(msg, high, publicKey)).toBe(true)
    expect(verify(msg.addn(1), sig, publicKey)).toBe(false)
    expect(spy.calls).toEqual(['verifyDigest', 'verifyDigest', 'verifyDigest'])
  })

  it('keeps out-of-range r or s, and an off-curve key, on JavaScript', () => {
    const msg = new BigNumber(1234)
    const publicKey = js(() => key.toPublicKey())
    const spy = install()
    expect(verify(msg, new Signature(new BigNumber(0), new BigNumber(1)), publicKey)).toBe(false)
    expect(verify(msg, new Signature(n.clone(), new BigNumber(1)), publicKey)).toBe(false)
    const offCurve = new PublicKey(new BigNumber(1), new BigNumber(2))
    const expected = js(() => verify(msg, new Signature(new BigNumber(5), new BigNumber(6)), offCurve))
    expect(verify(msg, new Signature(new BigNumber(5), new BigNumber(6)), offCurve)).toBe(expected)
    expect(spy.calls).toEqual([])
  })

  it('uses JavaScript when verification throws or returns a non-boolean', () => {
    const msg = new BigNumber(Array.from({ length: 32 }, (_, i) => 255 - i))
    const sig = js(() => sign(msg, key, true))
    const publicKey = js(() => key.toPublicKey())
    let spy = install({ verifyDigest: () => { throw new Error('x') } })
    expect(verify(msg, sig, publicKey)).toBe(true)
    expect(spy.events[0].reason).toBe('threw')
    unregisterSyncCryptoBackend(active as SyncCryptoBackend)
    spy = install({ verifyDigest: () => 1 as unknown as boolean })
    expect(verify(msg, sig, publicKey)).toBe(true)
    expect(spy.events[0].reason).toBe('invalid-output')
  })
})

describe('synchronous backend: keys and ECDH', () => {
  it('computes a public key through the backend once, then serves the cache', () => {
    const expected = js(() => key.toPublicKey().toString())
    const fresh = new PrivateKey(key.toArray())
    const spy = install()
    expect(fresh.toPublicKey().toString()).toEqual(expected)
    expect(fresh.toPublicKey().toString()).toEqual(expected)
    expect(spy.calls).toEqual(['publicKeyFromPrivate'])
  })

  it('accepts a compressed point from the backend', () => {
    const expected = js(() => key.toPublicKey().toString())
    install({
      publicKeyFromPrivate: k =>
        Uint8Array.from(js(() => new PrivateKey(Array.from(k)).toPublicKey().encode(true)) as number[])
    })
    expect(new PrivateKey(key.toArray()).toPublicKey().toString()).toEqual(expected)
  })

  it('does not send an out-of-range private key for the public key', () => {
    const zero = new PrivateKey(0)
    const expected = js(() => new PrivateKey(0).toPublicKey().x)
    const spy = install()
    expect(zero.toPublicKey().x).toEqual(expected)
    expect(spy.calls).toEqual([])
  })

  it('derives the shared point through the backend in both directions', () => {
    const expected = js(() => key.deriveSharedSecret(other).toString())
    const spy = install()
    expect(key.deriveSharedSecret(other).toString()).toEqual(expected)
    expect(other.deriveSharedSecret(key).toString()).toEqual(expected)
    expect(spy.calls).toEqual(['multiplyPublicKey', 'multiplyPublicKey'])
  })

  it('keeps an invalid public key on the JavaScript error path', () => {
    const offCurve = new PublicKey(new BigNumber(1), new BigNumber(2))
    const spy = install()
    expect(() => key.deriveSharedSecret(offCurve)).toThrow('Public key not valid')
    expect(spy.calls).toEqual([])
  })
})

describe('synchronous backend: BRC-42', () => {
  it('derives the sendover private-key vectors with the composite operation', () => {
    const spy = install()
    for (const v of BRC42Private) {
      const child = new PrivateKey(v.recipientPrivateKey, 'hex').deriveChild(
        PublicKey.fromString(v.senderPublicKey),
        v.invoiceNumber
      )
      expect(child.toHex()).toEqual(v.privateKey)
    }
    expect(new Set(spy.calls)).toEqual(new Set(['deriveChildPrivateKey']))
  })

  it('derives the sendover public-key vectors with the composite operation', () => {
    const spy = install()
    for (const v of BRC42Public) {
      const child = PublicKey.fromString(v.recipientPublicKey).deriveChild(
        new PrivateKey(v.senderPrivateKey, 'hex'),
        v.invoiceNumber
      )
      expect(child.toString()).toEqual(v.publicKey)
    }
    expect(new Set(spy.calls)).toEqual(new Set(['deriveChildPublicKey']))
  })

  it('composes primitives when a cache callback is supplied, in the JavaScript order', () => {
    const v = BRC42Private[0]
    const priv = new PrivateKey(v.recipientPrivateKey, 'hex')
    const pub = PublicKey.fromString(v.senderPublicKey)
    const order: string[] = []
    const cache = new Map<string, unknown>()
    const spy = install()
    const run = (): string =>
      priv
        .deriveChild(
          pub,
          v.invoiceNumber,
          (a, b, point) => { order.push('cache'); cache.set('p', point) },
          () => { order.push('retrieve'); return cache.get('p') as never }
        )
        .toHex()
    expect(run()).toEqual(v.privateKey)
    expect(order).toEqual(['retrieve', 'cache'])
    expect(spy.calls).toEqual(['multiplyPublicKey', 'tweakPrivateKeyAdd'])
    spy.calls.length = 0
    order.length = 0
    expect(run()).toEqual(v.privateKey)
    expect(order).toEqual(['retrieve'])
    expect(spy.calls).toEqual(['tweakPrivateKeyAdd'])
  })

  it('composes primitives for public-key derivation with a callback', () => {
    const v = BRC42Public[0]
    const priv = new PrivateKey(v.senderPrivateKey, 'hex')
    const pub = PublicKey.fromString(v.recipientPublicKey)
    const spy = install()
    const child = pub.deriveChild(priv, v.invoiceNumber, () => {}, () => undefined)
    expect(child.toString()).toEqual(v.publicKey)
    expect(spy.calls).toEqual(['multiplyPublicKey', 'tweakPublicKeyAdd'])
  })

  it('keeps an invoice with a lone surrogate off the composite and equal to JavaScript', () => {
    const v = BRC42Private[0]
    const invoice = 'bad\ud800invoice'
    const priv = new PrivateKey(v.recipientPrivateKey, 'hex')
    const pub = PublicKey.fromString(v.senderPublicKey)
    const expected = js(() => priv.deriveChild(pub, invoice).toHex())
    const spy = install()
    expect(priv.deriveChild(pub, invoice).toHex()).toEqual(expected)
    expect(spy.calls).not.toContain('deriveChildPrivateKey')
  })

  it('uses JavaScript when the composite throws', () => {
    const v = BRC42Private[1]
    const spy = install({ deriveChildPrivateKey: () => { throw new Error('hmac >= n') } })
    const child = new PrivateKey(v.recipientPrivateKey, 'hex').deriveChild(
      PublicKey.fromString(v.senderPublicKey),
      v.invoiceNumber
    )
    expect(child.toHex()).toEqual(v.privateKey)
    expect(spy.events[0]).toMatchObject({ operation: 'deriveChildPrivateKey', reason: 'threw' })
  })
})

describe('synchronous backend: signature recovery', () => {
  it('recovers through the backend for ids 0 and 1 and matches JavaScript', () => {
    const digest = new BigNumber(Array.from({ length: 32 }, (_, i) => (i * 13 + 5) & 0xff))
    const publicKey = js(() => key.toPublicKey())
    const sig = js(() => sign(digest, key, true))
    const id = js(() => sig.CalculateRecoveryFactor(publicKey, digest))
    const expected = js(() => sig.RecoverPublicKey(id, digest).toString())
    const spy = install()
    if (id <= 1) {
      expect(sig.RecoverPublicKey(id, digest).toString()).toEqual(expected)
      expect(spy.calls).toContain('recoverPublicKey')
      expect(sig.CalculateRecoveryFactor(publicKey, digest)).toEqual(id)
    }
  })

  it('keeps recovery ids 2 and 3 on JavaScript', () => {
    const digest = new BigNumber(99)
    const sig = new Signature(new BigNumber(5), new BigNumber(6))
    const spy = install()
    for (const id of [2, 3]) {
      let expected: string
      try { expected = js(() => sig.RecoverPublicKey(id, digest).toString()) } catch (e) { expected = String(e) }
      let actual: string
      try { actual = sig.RecoverPublicKey(id, digest).toString() } catch (e) { actual = String(e) }
      expect(actual).toEqual(expected)
    }
    expect(spy.calls).toEqual([])
  })
})

describe('synchronous backend: guards of the shared helpers', () => {
  const tweak = (value: BigNumber): number[] => value.toArray('be', 32)

  it('keeps an out-of-range scalar or tweak on JavaScript', () => {
    const spy = install()
    expect(multiplyPointNative(other, new BigNumber(0))).toBeUndefined()
    expect(tweakPrivateKeyNative(new BigNumber(0), tweak(new BigNumber(1)))).toBeUndefined()
    expect(tweakPrivateKeyNative(new BigNumber(5), tweak(n.clone()))).toBeUndefined()
    expect(tweakPrivateKeyNative(new BigNumber(5), [1, 2, 3])).toBeUndefined()
    expect(tweakPublicKeyNative(other, tweak(n.addn(1)))).toBeUndefined()
    expect(tweakPublicKeyNative(other, [1])).toBeUndefined()
    expect(spy.calls).toEqual([])
    expect(spy.events).toHaveLength(6)
  })

  it('rejects a tweaked private key that is zero or out of range', () => {
    const spy = install({ tweakPrivateKeyAdd: () => new Uint8Array(32) })
    expect(tweakPrivateKeyNative(new BigNumber(5), tweak(new BigNumber(1)))).toBeUndefined()
    expect(spy.events).toMatchObject([{ operation: 'tweakPrivateKeyAdd', reason: 'invalid-output' }])
  })

  it('rejects a point at infinity from a compressed result', () => {
    expect(() => decodeSec1Point(new Uint8Array(33))).toThrow()
  })

  it('knows a well-formed string from one with a lone surrogate', () => {
    expect(isWellFormedString('plain')).toBe(true)
    expect(isWellFormedString('pair \ud83d\ude00 ok')).toBe(true)
    expect(isWellFormedString('lone high \ud83d')).toBe(false)
    expect(isWellFormedString('high then letter \ud83dx')).toBe(false)
    expect(isWellFormedString('lone low \ude00')).toBe(false)
  })
})
