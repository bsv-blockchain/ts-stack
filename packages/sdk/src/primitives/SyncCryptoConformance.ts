/**
 * Conformance checker for synchronous crypto backends.
 *
 * Import it from `@bsv/sdk/primitives/SyncCryptoConformance`. It uses no test
 * framework and no Node API, so an application can run it on a device, on Hermes,
 * against its real native module.
 */
import BigNumber from './BigNumber.js'
import { sign } from './ECDSA.js'
import {
  RIPEMD160,
  SHA1,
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
} from './Hash.js'
import PrivateKey from './PrivateKey.js'
import Signature from './Signature.js'
import SymmetricKey from './SymmetricKey.js'
import { utf8Bytes } from './UTF8.js'
import {
  runWithoutSyncCryptoBackend,
  withSyncCryptoBackend,
  type SyncCryptoBackend,
  type SyncCryptoOperation
} from './SyncCryptoBackend.js'
import { CONFORMANCE_VECTORS } from './SyncCryptoConformanceVectors.js'
import { createJavaScriptSyncCryptoBackend } from './SyncCryptoReference.js'
import {
  SECP256K1_N,
  bytesToHex,
  checkSyncCryptoVectors,
  hexToBytes,
  type SyncCryptoCheckFailure
} from './SyncCryptoSelfTest.js'

export { createJavaScriptSyncCryptoBackend } from './SyncCryptoReference.js'
export type { SyncCryptoCheckFailure } from './SyncCryptoSelfTest.js'

export interface SyncCryptoConformanceOptions {
  /** Random cases for each operation, in addition to the fixed edge cases. Default 20. */
  cases?: number
  /** Seed for the case generator. The same seed gives the same cases. Default `1`. */
  seed?: number
  /** Check only these operations. Default: every operation that the backend provides. */
  operations?: SyncCryptoOperation[]
}

export interface SyncCryptoConformanceReport {
  /** The number of checks that matched the reference. */
  passed: number
  failures: SyncCryptoCheckFailure[]
}

const N = SECP256K1_N
const hex32 = (value: bigint): string => value.toString(16).padStart(64, '0')

/** Small repeatable generator for test inputs. It is not a source of secure randomness. */
function makeRandom(seed: number): {
  word: () => number
  bytes: (length: number) => Uint8Array
  scalar: () => bigint
} {
  let a = 0x9e3779b9
  let b = 0x243f6a88
  let c = 0xb7e15162
  let d = seed >>> 0
  const word = (): number => {
    const t = (((a + b) | 0) + d) | 0
    d = (d + 1) | 0
    a = b ^ (b >>> 9)
    b = (c + (c << 3)) | 0
    c = (c << 21) | (c >>> 11)
    c = (c + t) | 0
    return t >>> 0
  }
  for (let i = 0; i < 15; i++) word()
  const bytes = (length: number): Uint8Array => {
    const out = new Uint8Array(length)
    for (let i = 0; i < length; i++) out[i] = word() & 0xff
    return out
  }
  const scalar = (): bigint => (BigInt('0x' + bytesToHex(bytes(32))) % (N - 1n)) + 1n
  return { word, bytes, scalar }
}

type Outcome = { threw: true; text: string } | { threw: false; value: unknown }

function attempt(run: () => unknown): Outcome {
  try {
    return { threw: false, value: run() }
  } catch (error) {
    return { threw: true, text: error instanceof Error ? error.message : String(error) }
  }
}

function compress(point: Uint8Array): string {
  if (point.length === 33) return bytesToHex(point)
  return ((point[64] & 1) === 0 ? '02' : '03') + bytesToHex(point.subarray(1, 33))
}

function show(value: unknown): string {
  if (value instanceof Uint8Array) return bytesToHex(value)
  if (value === null) return 'null'
  return String(value)
}

/**
 * Checks `backend` against known answers and against the SDK's JavaScript code.
 *
 * 1. Known answers that do not depend on the SDK's JavaScript.
 * 2. Differential checks of each operation against the JavaScript reference, with
 *    fixed edge cases and repeatable random cases.
 * 3. The SDK entry points (`PrivateKey.sign`, `deriveChild`, `sha256`, …) with the
 *    backend registered, against the same calls with no backend. This also proves
 *    that the SDK's input guards and fallbacks keep the result exact.
 *
 * The call restores the earlier registration before it returns.
 */
export function runSyncCryptoConformance(
  backend: SyncCryptoBackend,
  options: SyncCryptoConformanceOptions = {}
): SyncCryptoConformanceReport {
  const failures: SyncCryptoCheckFailure[] = []
  let passed = 0
  const wanted = (operation: SyncCryptoOperation): boolean =>
    typeof backend[operation] === 'function' &&
    (options.operations === undefined || options.operations.includes(operation))
  const random = makeRandom(options.seed ?? 1)
  const cases = options.cases ?? 20
  const reference = createJavaScriptSyncCryptoBackend() as Record<string, (...args: any[]) => any>
  const actual = backend as Record<string, (...args: any[]) => any>

  const record = (
    operation: SyncCryptoOperation,
    vector: string,
    expected: string,
    got: string
  ): void => {
    if (expected === got) passed++
    else failures.push({ operation, vector, expected, actual: got })
  }

  // The backend and the reference must agree: equal bytes, or both throw.
  const differential = (
    operation: SyncCryptoOperation,
    vector: string,
    args: unknown[],
    point = false
  ): void => {
    const want = attempt(() => reference[operation](...args))
    const got = attempt(() => actual[operation](...args))
    if (want.threw || got.threw) {
      record(
        operation,
        vector,
        want.threw ? 'throws' : show(want.value),
        got.threw ? 'throws' : show(got.value)
      )
      return
    }
    if (point) {
      const expectedPoint = want.value as Uint8Array
      const value = got.value
      const ok =
        value instanceof Uint8Array &&
        (value.length === 65
          ? bytesToHex(value) === bytesToHex(expectedPoint)
          : compress(value) === compress(expectedPoint))
      record(
        operation,
        vector,
        bytesToHex(expectedPoint),
        ok ? bytesToHex(expectedPoint) : show(value)
      )
      return
    }
    record(operation, vector, show(want.value), show(got.value))
  }

  // ── 1. Known answers ────────────────────────────────────────────────────────
  const filtered = (operation: SyncCryptoOperation): boolean =>
    options.operations === undefined || options.operations.includes(operation)
  passed += checkSyncCryptoVectors(backend, CONFORMANCE_VECTORS, failure => failures.push(failure), filtered)

  // ── 2. Differential checks of each operation ────────────────────────────────
  const keys = [1n, 2n, N - 1n, N - 2n, 0xffn, 1n << 255n]
  for (let i = 0; i < cases; i++) keys.push(random.scalar())
  const digests = [0n, 1n, N - 1n, N, N + 1n, (1n << 256n) - 1n]
  for (let i = 0; i < cases; i++) digests.push(BigInt('0x' + bytesToHex(random.bytes(32))))
  digests.push(BigInt('0x' + bytesToHex(random.bytes(20)))) // a short digest with leading zero bytes
  const kb = (k: bigint): Uint8Array => hexToBytes(hex32(k))
  const publicOf = (k: bigint): Uint8Array => reference.publicKeyFromPrivate(kb(k)) as Uint8Array
  const c33 = (k: bigint): Uint8Array => hexToBytes(compress(publicOf(k)))

  if (wanted('signDigest') || wanted('verifyDigest') || wanted('recoverPublicKey')) {
    keys.forEach((k, ki) =>
      digests.forEach((d, di) => {
        // The cross product of every edge key and digest, and a sample of the random ones.
        if (ki >= 6 + 2 && di >= 6 + 2 && (ki + di) % 5 !== 0) return
        const digest = kb(d)
        const label = `key[${ki}] digest[${di}]`
        if (wanted('signDigest')) differential('signDigest', label, [kb(k), digest])
        if (wanted('verifyDigest') || wanted('recoverPublicKey')) {
          const der = reference.signDigest(kb(k), digest) as Uint8Array
          const pub = c33(k)
          if (wanted('verifyDigest')) {
            const s = Signature.fromDER(Array.from(der))
            const high = Uint8Array.from(
              new Signature(
                s.r,
                new BigNumber(hex32(N - BigInt('0x' + s.s.toString(16))), 16)
              ).toDER() as number[]
            )
            differential('verifyDigest', `${label} valid`, [pub, digest, der])
            differential('verifyDigest', `${label} high-S`, [pub, digest, high])
            const other = Uint8Array.from(digest)
            other[31] ^= 1
            differential('verifyDigest', `${label} other digest`, [pub, other, der])
          }
          if (wanted('recoverPublicKey')) {
            const s = Signature.fromDER(Array.from(der))
            const compact = new Uint8Array(64)
            compact.set(Uint8Array.from(s.r.toArray('be', 32)), 0)
            compact.set(Uint8Array.from(s.s.toArray('be', 32)), 32)
            for (const id of [0, 1])
              differential('recoverPublicKey', `${label} id ${id}`, [digest, compact, id], true)
          }
        }
      })
    )
  }
  if (wanted('publicKeyFromPrivate')) {
    keys.forEach((k, i) => differential('publicKeyFromPrivate', `key[${i}]`, [kb(k)], true))
  }
  if (wanted('multiplyPublicKey')) {
    const scalars = [1n, 2n, N - 1n, ...keys.slice(6)]
    keys
      .slice(0, 6 + Math.min(cases, 5))
      .forEach((k, i) =>
        scalars.forEach((s, j) =>
          differential('multiplyPublicKey', `point[${i}] scalar[${j}]`, [c33(k), kb(s)], true)
        )
      )
  }
  const tweaks = [0n, 1n, N - 1n, N, N + 1n, (1n << 256n) - 1n]
  for (let i = 0; i < cases; i++) tweaks.push(random.scalar())
  if (wanted('tweakPrivateKeyAdd') || wanted('tweakPublicKeyAdd')) {
    keys.slice(0, 6 + Math.min(cases, 5)).forEach((k, ki) => {
      const all = [...tweaks, (N - k) % N, k] // N - k makes the result zero or infinity
      all.forEach((t, ti) => {
        if (wanted('tweakPrivateKeyAdd'))
          differential('tweakPrivateKeyAdd', `key[${ki}] tweak[${ti}]`, [kb(k), kb(t)])
        if (wanted('tweakPublicKeyAdd'))
          differential('tweakPublicKeyAdd', `point[${ki}] tweak[${ti}]`, [c33(k), kb(t)], true)
      })
    })
  }
  const invoices = [
    '',
    'a',
    'f3WCaUmnN9U=',
    '2-wallet payment-' + 'x'.repeat(300),
    'añ€😀 mixed',
    'BRC-42 invoice'
  ]
  if (wanted('deriveChildPrivateKey') || wanted('deriveChildPublicKey')) {
    for (let i = 0; i < Math.max(cases, 4); i++) {
      const own = random.scalar()
      const other = random.scalar()
      invoices.forEach((invoice, j) => {
        const bytes = utf8Bytes(invoice)
        if (wanted('deriveChildPrivateKey'))
          differential('deriveChildPrivateKey', `pair[${i}] invoice[${j}]`, [
            kb(own),
            c33(other),
            bytes
          ])
        if (wanted('deriveChildPublicKey'))
          differential(
            'deriveChildPublicKey',
            `pair[${i}] invoice[${j}]`,
            [kb(own), c33(other), bytes],
            true
          )
      })
    }
  }

  const lengths = [0, 1, 3, 55, 56, 63, 64, 65, 111, 112, 119, 120, 127, 128, 129, 1000, 1 << 20]
  const hashOps = ['sha1', 'sha256', 'sha512', 'ripemd160'] as const
  for (const operation of hashOps) {
    if (!wanted(operation)) continue
    for (const length of lengths) {
      if (length === 1 << 20 && operation !== 'sha256') continue
      differential(operation, `length ${length}`, [random.bytes(length)])
    }
  }
  const keyLengths = [0, 1, 32, 63, 64, 65, 128, 129, 200]
  for (const operation of ['hmacSha256', 'hmacSha512'] as const) {
    if (!wanted(operation)) continue
    for (const keyLength of keyLengths) {
      for (const length of [0, 1, 65, 300]) {
        differential(operation, `key ${keyLength} data ${length}`, [
          random.bytes(keyLength),
          random.bytes(length)
        ])
      }
    }
  }
  if (wanted('pbkdf2Sha512')) {
    for (const [pw, salt, it, len] of [
      [0, 0, 1, 1],
      [8, 16, 2, 64],
      [70, 5, 3, 130],
      [129, 129, 2, 20]
    ]) {
      differential('pbkdf2Sha512', `pw ${pw} salt ${salt} it ${it} len ${len}`, [
        random.bytes(pw),
        random.bytes(salt),
        it,
        len
      ])
    }
  }
  const incrementalCheck = (
    operation: 'createHash' | 'createHmac',
    algorithm: 'sha1' | 'sha256' | 'sha512' | 'ripemd160',
    keyLength: number
  ): void => {
    for (const length of [0, 1, 64, 100, 1000]) {
      const data = random.bytes(length)
      const key = random.bytes(keyLength)
      for (const split of [0, 1, length >> 1, length]) {
        if (split > length) continue
        const run = (impl: Record<string, (...args: any[]) => any>): Uint8Array => {
          const object =
            operation === 'createHash'
              ? impl.createHash(algorithm)
              : impl.createHmac(algorithm, key)
          object.update(data.subarray(0, split))
          object.update(data.subarray(split))
          return object.digest()
        }
        const want = attempt(() => run(reference))
        const got = attempt(() => run(actual))
        record(
          operation,
          `${algorithm} length ${length} split ${split}`,
          want.threw ? 'throws' : show(want.value),
          got.threw ? 'throws' : show(got.value)
        )
      }
    }
  }
  if (wanted('createHash'))
    for (const algorithm of hashOps) incrementalCheck('createHash', algorithm, 0)
  if (wanted('createHmac')) {
    for (const algorithm of ['sha256', 'sha512'] as const) {
      incrementalCheck('createHmac', algorithm, 5)
      incrementalCheck('createHmac', algorithm, 200)
    }
  }
  if (wanted('aes256GcmEncrypt') || wanted('aes256GcmDecrypt')) {
    for (const ivLength of [12, 32]) {
      for (const length of [0, 1, 15, 16, 17, 100]) {
        const key = random.bytes(32)
        const iv = random.bytes(ivLength)
        const plain = random.bytes(length)
        const label = `iv ${ivLength} length ${length}`
        if (wanted('aes256GcmEncrypt')) differential('aes256GcmEncrypt', label, [key, iv, plain])
        if (wanted('aes256GcmDecrypt')) {
          const sealed = reference.aes256GcmEncrypt(key, iv, plain) as Uint8Array
          differential('aes256GcmDecrypt', label, [key, iv, sealed])
          const tampered = Uint8Array.from(sealed)
          tampered[tampered.length - 1] ^= 0x80
          differential('aes256GcmDecrypt', `${label} bad tag`, [key, iv, tampered])
          if (length > 0) {
            const flipped = Uint8Array.from(sealed)
            flipped[0] ^= 1
            differential('aes256GcmDecrypt', `${label} bad body`, [key, iv, flipped])
          }
        }
      }
    }
  }

  // ── 3. SDK entry points with the backend registered ─────────────────────────
  const events: Array<{ operation: SyncCryptoOperation; reason: string }> = []
  const entry = (operation: SyncCryptoOperation, label: string, run: () => unknown): void => {
    if (options.operations !== undefined && !options.operations.includes(operation)) return
    const toText = (value: unknown): string => {
      try {
        return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
      } catch (error) {
        return `unserializable: ${String(error)}`
      }
    }
    const want = attempt(() => runWithoutSyncCryptoBackend(run))
    events.length = 0
    const got = attempt(() =>
      withSyncCryptoBackend(
        backend,
        { onFallback: event => events.push({ operation: event.operation, reason: event.reason }) },
        run
      )
    )
    const expected = want.threw ? 'throws' : toText(want.value)
    const text = got.threw ? 'throws' : toText(got.value)
    record(operation, label, expected, text)
    for (const event of events) {
      if (event.reason !== 'ineligible') {
        failures.push({
          operation: event.operation,
          vector: label,
          expected: 'no fallback',
          actual: event.reason
        })
      }
    }
  }
  const msgText = (i: number): string => `conformance message ${i}`
  // A second repeatable scalar for each case index.
  const random2 = (i: number): bigint => makeRandom((options.seed ?? 1) + 1000 + i).scalar()
  for (let i = 0; i < cases; i++) {
    const k = i < keys.length ? keys[i] : random.scalar()
    const keyHex = hex32(k)
    entry('signDigest', `PrivateKey.sign[${i}]`, () =>
      new PrivateKey(keyHex, 'hex').sign(msgText(i)).toDER()
    )
    entry('verifyDigest', `PrivateKey.verify[${i}]`, () => {
      const priv = new PrivateKey(keyHex, 'hex')
      const sig = priv.sign(msgText(i))
      return [priv.verify(msgText(i), sig), priv.verify(msgText(i + 1), sig)]
    })
    entry('publicKeyFromPrivate', `toPublicKey[${i}]`, () =>
      new PrivateKey(keyHex, 'hex').toPublicKey().toString()
    )
    entry('multiplyPublicKey', `deriveSharedSecret[${i}]`, () => {
      const a = new PrivateKey(keyHex, 'hex')
      const b = new PrivateKey(hex32(random2(i)), 'hex').toPublicKey()
      return [a.deriveSharedSecret(b).toString(), b.deriveSharedSecret(a).toString()]
    })
    entry('deriveChildPrivateKey', `PrivateKey.deriveChild[${i}]`, () => {
      const a = new PrivateKey(keyHex, 'hex')
      const b = new PrivateKey(hex32(random2(i)), 'hex').toPublicKey()
      const cache = new Map<string, unknown>()
      const cached = a.deriveChild(
        b,
        invoices[i % invoices.length],
        (_p, _q, point) => cache.set('p', point),
        () => cache.get('p') as never
      )
      return [a.deriveChild(b, invoices[i % invoices.length]).toHex(), cached.toHex()]
    })
    entry('deriveChildPublicKey', `PublicKey.deriveChild[${i}]`, () => {
      const a = new PrivateKey(keyHex, 'hex')
      const b = new PrivateKey(hex32(random2(i)), 'hex').toPublicKey()
      const cache = new Map<string, unknown>()
      const cached = b.deriveChild(
        a,
        invoices[i % invoices.length],
        (_p, _q, point) => cache.set('p', point),
        () => cache.get('p') as never
      )
      return [b.deriveChild(a, invoices[i % invoices.length]).toString(), cached.toString()]
    })
    entry('recoverPublicKey', `Signature.RecoverPublicKey[${i}]`, () => {
      const priv = new PrivateKey(keyHex, 'hex')
      const digest = new BigNumber(
        Array.from(hexToBytes(hex32(BigInt('0x' + bytesToHex(sha256Bytes(msgText(i)))))))
      )
      const sig = sign(digest, priv, true)
      const id = sig.CalculateRecoveryFactor(priv.toPublicKey(), digest)
      return [id, sig.RecoverPublicKey(id, digest).toString()]
    })
  }
  for (const digest of digests.slice(0, 8)) {
    entry(
      'signDigest',
      `ECDSA.sign digest ${hex32(digest).slice(0, 8)}…${hex32(digest).slice(-4)}`,
      () => sign(new BigNumber(hex32(digest), 16), new BigNumber(hex32(keys[3]), 16), true).toDER()
    )
  }
  entry('signDigest', 'ECDSA.sign customK stays on JavaScript', () =>
    sign(new BigNumber(12345), new BigNumber(hex32(keys[3]), 16), true, new BigNumber(99)).toDER()
  )
  entry('signDigest', 'ECDSA.sign forceLowS=false stays on JavaScript', () =>
    sign(new BigNumber(12345), new BigNumber(hex32(keys[3]), 16), false).toDER()
  )
  const sample = Array.from(random.bytes(300))
  entry('sha1', 'sha1', () => sha1(sample))
  entry('sha256', 'sha256 / hash256 / sha256hmac', () => [
    sha256(sample),
    hash256(sample),
    sha256hmac(sample.slice(0, 40), sample)
  ])
  entry('sha512', 'sha512 / sha512hmac', () => [
    sha512(sample),
    sha512hmac(sample.slice(0, 40), sample)
  ])
  entry('ripemd160', 'ripemd160 / hash160', () => [ripemd160(sample), hash160(sample)])
  entry('pbkdf2Sha512', 'pbkdf2', () =>
    pbkdf2(sample.slice(0, 20), sample.slice(20, 50), 5, 70, 'sha512')
  )
  entry('createHash', 'hash classes', () => {
    const out: unknown[] = []
    for (const make of [
      () => new SHA1(),
      () => new SHA256(),
      () => new SHA512(),
      () => new RIPEMD160()
    ]) {
      const h = make()
      h.update(sample.slice(0, 77))
      h.update(sample.slice(77))
      out.push(h.digest())
    }
    return out
  })
  entry('createHmac', 'HMAC classes', () => {
    const out: unknown[] = []
    for (const make of [
      () => new SHA256HMAC(sample.slice(0, 9)),
      () => new SHA512HMAC(sample.slice(0, 200))
    ]) {
      const h = make()
      h.update(sample.slice(0, 77))
      h.update(sample.slice(77))
      out.push(h.digest())
    }
    return out
  })
  if (wanted('aes256GcmEncrypt') || wanted('aes256GcmDecrypt')) {
    const symmetric = new SymmetricKey(Array.from(random.bytes(32)))
    // The nonce is random, so compare through a round trip in both directions.
    const roundTrip = (run: () => unknown): string => {
      const outcome = attempt(run)
      return outcome.threw ? 'throws' : JSON.stringify(outcome.value)
    }
    const viaBackend = withSyncCryptoBackend(backend, {}, () => symmetric.encrypt(sample) as number[])
    const viaJs = runWithoutSyncCryptoBackend(() => symmetric.encrypt(sample) as number[])
    const expected = JSON.stringify(sample)
    record(
      'aes256GcmEncrypt',
      'SymmetricKey backend → JavaScript',
      expected,
      roundTrip(() => runWithoutSyncCryptoBackend(() => symmetric.decrypt(viaBackend)))
    )
    record(
      'aes256GcmDecrypt',
      'SymmetricKey JavaScript → backend',
      expected,
      roundTrip(() => withSyncCryptoBackend(backend, {}, () => symmetric.decrypt(viaJs)))
    )
    record(
      'aes256GcmDecrypt',
      'SymmetricKey backend → backend',
      expected,
      roundTrip(() => withSyncCryptoBackend(backend, {}, () => symmetric.decrypt(viaBackend)))
    )
    const tampered = Array.from(viaJs)
    tampered[tampered.length - 1] ^= 1
    const rejects = attempt(() =>
      withSyncCryptoBackend(backend, {}, () => symmetric.decrypt(tampered))
    )
    record(
      'aes256GcmDecrypt',
      'SymmetricKey rejects a tampered tag',
      'throws',
      rejects.threw ? 'throws' : 'accepted'
    )
  }

  return { passed, failures }
}

function sha256Bytes(text: string): Uint8Array {
  return Uint8Array.from(runWithoutSyncCryptoBackend(() => sha256(text)))
}
