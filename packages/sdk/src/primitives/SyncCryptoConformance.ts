/**
 * Conformance checker for synchronous crypto backends.
 *
 * Import it from `@bsv/sdk/primitives/SyncCryptoConformance`. It uses no test
 * framework and no Node API, so an application can run it on a device, on Hermes,
 * against its real native module.
 */
import BigNumber from './BigNumber.js'
import { sign, verify } from './ECDSA.js'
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
import PublicKey from './PublicKey.js'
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
  derFromScalars,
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
const kb = (value: bigint): Uint8Array => hexToBytes(hex32(value))

interface Random {
  bytes: (length: number) => Uint8Array
  scalar: () => bigint
}

/** Small repeatable generator for test inputs. It is not a source of secure randomness. */
function makeRandom(seed: number): Random {
  let state = seed >>> 0
  // mulberry32: a small generator whose output depends only on the seed.
  const word = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return (t ^ (t >>> 14)) >>> 0
  }
  const bytes = (length: number): Uint8Array => {
    const out = new Uint8Array(length)
    for (let i = 0; i < length; i++) out[i] = word() & 0xff
    return out
  }
  const scalar = (): bigint => (BigInt('0x' + bytesToHex(bytes(32))) % (N - 1n)) + 1n
  return { bytes, scalar }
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
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value as string | number | boolean | bigint)
}

type Method = (...args: any[]) => any
interface FallbackEvent {
  operation: SyncCryptoOperation
  reason: string
}

/** The state that every check of one conformance run shares. */
class Run {
  passed = 0
  readonly failures: SyncCryptoCheckFailure[] = []
  readonly events: FallbackEvent[] = []
  readonly random: Random
  readonly cases: number
  readonly reference = createJavaScriptSyncCryptoBackend() as unknown as Record<string, Method>
  readonly actual: Record<string, Method>

  constructor(
    readonly backend: SyncCryptoBackend,
    readonly options: SyncCryptoConformanceOptions
  ) {
    this.random = makeRandom(options.seed ?? 1)
    this.cases = options.cases ?? 20
    this.actual = backend as unknown as Record<string, Method>
  }

  /** True when the backend has the operation and the caller did not exclude it. */
  wanted(operation: SyncCryptoOperation): boolean {
    return typeof this.backend[operation] === 'function' && this.filtered(operation)
  }

  filtered(operation: SyncCryptoOperation): boolean {
    return this.options.operations === undefined || this.options.operations.includes(operation)
  }

  record(operation: SyncCryptoOperation, vector: string, expected: string, got: string): void {
    if (expected === got) this.passed++
    else this.failures.push({ operation, vector, expected, actual: got })
  }

  /** The backend and the reference must agree: equal bytes, or both throw. */
  differential(
    operation: SyncCryptoOperation,
    vector: string,
    args: unknown[],
    point = false
  ): void {
    const want = attempt(() => this.reference[operation](...args))
    const got = attempt(() => this.actual[operation](...args))
    if (want.threw || got.threw) {
      this.record(
        operation,
        vector,
        want.threw ? 'throws' : show(want.value),
        got.threw ? 'throws' : show(got.value)
      )
      return
    }
    if (!point) {
      this.record(operation, vector, show(want.value), show(got.value))
      return
    }
    const expected = want.value as Uint8Array
    const value = got.value
    const same =
      value instanceof Uint8Array &&
      (value.length === 65
        ? bytesToHex(value) === bytesToHex(expected)
        : compress(value) === compress(expected))
    this.record(operation, vector, bytesToHex(expected), same ? bytesToHex(expected) : show(value))
  }

  publicOf(key: bigint): Uint8Array {
    return hexToBytes(compress(this.reference.publicKeyFromPrivate(kb(key)) as Uint8Array))
  }

  /** Runs `check` through the SDK entry points, without and with the backend, and compares. */
  entry(operation: SyncCryptoOperation, label: string, check: () => unknown): void {
    if (!this.filtered(operation)) return
    const toText = (value: unknown): string => {
      try {
        return JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v))
      } catch (error) {
        return `unserializable: ${String(error)}`
      }
    }
    const want = attempt(() => runWithoutSyncCryptoBackend(check))
    this.events.length = 0
    const got = attempt(() =>
      withSyncCryptoBackend(
        this.backend,
        {
          onFallback: event =>
            this.events.push({ operation: event.operation, reason: event.reason })
        },
        check
      )
    )
    this.record(
      operation,
      label,
      want.threw ? 'throws' : toText(want.value),
      got.threw ? 'throws' : toText(got.value)
    )
    // A backend that serves valid inputs must not throw or return malformed values.
    for (const event of this.events) {
      if (event.reason === 'ineligible') continue
      // `createHash` may refuse an algorithm when it creates the object. The result
      // above is still compared, so a refusal that changes bytes is caught there.
      if (event.operation === 'createHash' && event.reason === 'threw') continue
      this.failures.push({
        operation: event.operation,
        vector: label,
        expected: 'no fallback',
        actual: event.reason
      })
    }
  }
}

/** The fixed and random inputs of a run. A backend only ever receives a digest below `n`. */
interface Inputs {
  keys: bigint[]
  /** Digests below n. */
  digests: bigint[]
  /** Digests at or above n, for the SDK entry points only. */
  wideDigests: bigint[]
  tweaks: bigint[]
  invoices: string[]
}

const EDGE_KEYS = 6
const EDGE_DIGESTS = 3 // 0, 1, n - 1

function makeInputs(run: Run): Inputs {
  const { random, cases } = run
  const keys = [1n, 2n, N - 1n, N - 2n, 0xffn, 1n << 255n]
  for (let i = 0; i < cases; i++) keys.push(random.scalar())
  const digests = [0n, 1n, N - 1n]
  for (let i = 0; i < cases; i++) digests.push(BigInt('0x' + bytesToHex(random.bytes(32))) % N)
  digests.push(BigInt('0x' + bytesToHex(random.bytes(20)))) // a short digest with leading zero bytes
  const wideDigests = [N, N + 1n, (1n << 256n) - 1n]
  const tweaks = [0n, 1n, N - 1n, N, N + 1n, (1n << 256n) - 1n]
  for (let i = 0; i < cases; i++) tweaks.push(random.scalar())
  const invoices = [
    '',
    'a',
    'f3WCaUmnN9U=',
    '2-wallet payment-' + 'x'.repeat(300),
    'añ€😀 mixed',
    'BRC-42 invoice'
  ]
  return { keys, digests, wideDigests, tweaks, invoices }
}

function diffVerify(
  run: Run,
  label: string,
  pub: Uint8Array,
  digest: Uint8Array,
  der: Uint8Array
): void {
  const s = Signature.fromDER(Array.from(der))
  const high = derFromScalars(BigInt('0x' + s.r.toString(16)), N - BigInt('0x' + s.s.toString(16)))
  run.differential('verifyDigest', `${label} valid`, [pub, digest, der])
  run.differential('verifyDigest', `${label} high-S`, [pub, digest, high])
  const other = Uint8Array.from(digest)
  other[31] ^= 1
  run.differential('verifyDigest', `${label} other digest`, [pub, other, der])
}

function diffRecover(run: Run, label: string, digest: Uint8Array, der: Uint8Array): void {
  const s = Signature.fromDER(Array.from(der))
  const compact = new Uint8Array(64)
  compact.set(Uint8Array.from(s.r.toArray('be', 32)), 0)
  compact.set(Uint8Array.from(s.s.toArray('be', 32)), 32)
  for (const id of [0, 1]) {
    run.differential('recoverPublicKey', `${label} id ${id}`, [digest, compact, id], true)
  }
}

function diffSigning(run: Run, inputs: Inputs): void {
  const needSign = run.wanted('signDigest')
  const needVerify = run.wanted('verifyDigest')
  const needRecover = run.wanted('recoverPublicKey')
  if (!needSign && !needVerify && !needRecover) return
  inputs.keys.forEach((key, ki) =>
    inputs.digests.forEach((d, di) => {
      // Every edge key and digest, and a sample of the random ones.
      const random = ki >= EDGE_KEYS && di >= EDGE_DIGESTS
      if (random && (ki + di) % 5 !== 0) return
      const digest = kb(d)
      const label = `key[${ki}] digest[${di}]`
      if (needSign) run.differential('signDigest', label, [kb(key), digest])
      if (!needVerify && !needRecover) return
      const der = run.reference.signDigest(kb(key), digest) as Uint8Array
      if (needVerify) diffVerify(run, label, run.publicOf(key), digest, der)
      if (needRecover) diffRecover(run, label, digest, der)
    })
  )
}

function diffPoints(run: Run, inputs: Inputs): void {
  const { keys } = inputs
  if (run.wanted('publicKeyFromPrivate')) {
    keys.forEach((k, i) => run.differential('publicKeyFromPrivate', `key[${i}]`, [kb(k)], true))
  }
  if (!run.wanted('multiplyPublicKey')) return
  const scalars = [1n, 2n, N - 1n, ...keys.slice(EDGE_KEYS)]
  keys
    .slice(0, EDGE_KEYS + Math.min(run.cases, 5))
    .forEach((k, i) =>
      scalars.forEach((s, j) =>
        run.differential(
          'multiplyPublicKey',
          `point[${i}] scalar[${j}]`,
          [run.publicOf(k), kb(s)],
          true
        )
      )
    )
}

function diffTweaks(run: Run, inputs: Inputs): void {
  const needPrivate = run.wanted('tweakPrivateKeyAdd')
  const needPublic = run.wanted('tweakPublicKeyAdd')
  if (!needPrivate && !needPublic) return
  inputs.keys.slice(0, EDGE_KEYS + Math.min(run.cases, 5)).forEach((k, ki) => {
    // `N - k` makes the result zero (private) or the point at infinity (public).
    const all = [...inputs.tweaks, (N - k) % N, k]
    all.forEach((t, ti) => {
      if (needPrivate) {
        run.differential('tweakPrivateKeyAdd', `key[${ki}] tweak[${ti}]`, [kb(k), kb(t)])
      }
      if (needPublic) {
        run.differential(
          'tweakPublicKeyAdd',
          `point[${ki}] tweak[${ti}]`,
          [run.publicOf(k), kb(t)],
          true
        )
      }
    })
  })
}

function diffDerivation(run: Run, inputs: Inputs): void {
  const needPrivate = run.wanted('deriveChildPrivateKey')
  const needPublic = run.wanted('deriveChildPublicKey')
  if (!needPrivate && !needPublic) return
  for (let i = 0; i < Math.max(run.cases, 4); i++) {
    const own = run.random.scalar()
    const other = run.random.scalar()
    inputs.invoices.forEach((invoice, j) => {
      const args = [kb(own), run.publicOf(other), utf8Bytes(invoice)]
      const label = `pair[${i}] invoice[${j}]`
      if (needPrivate) run.differential('deriveChildPrivateKey', label, args)
      if (needPublic) run.differential('deriveChildPublicKey', label, args, true)
    })
  }
}

const HASH_OPERATIONS = ['sha1', 'sha256', 'sha512', 'ripemd160'] as const
const HASH_LENGTHS = [0, 1, 3, 55, 56, 63, 64, 65, 111, 112, 119, 120, 127, 128, 129, 1000, 1 << 20]

function diffOneShotHashes(run: Run): void {
  for (const operation of HASH_OPERATIONS) {
    if (!run.wanted(operation)) continue
    for (const length of HASH_LENGTHS) {
      if (length === 1 << 20 && operation !== 'sha256') continue
      run.differential(operation, `length ${length}`, [run.random.bytes(length)])
    }
  }
}

function diffHmacs(run: Run): void {
  for (const operation of ['hmacSha256', 'hmacSha512'] as const) {
    if (!run.wanted(operation)) continue
    for (const keyLength of [0, 1, 32, 63, 64, 65, 128, 129, 200]) {
      for (const length of [0, 1, 65, 300]) {
        run.differential(operation, `key ${keyLength} data ${length}`, [
          run.random.bytes(keyLength),
          run.random.bytes(length)
        ])
      }
    }
  }
}

function diffPbkdf2(run: Run): void {
  if (!run.wanted('pbkdf2Sha512')) return
  const cases = [
    [0, 0, 1, 1],
    [8, 16, 2, 64],
    [70, 5, 3, 130],
    [129, 129, 2, 20]
  ]
  for (const [pw, salt, iterations, length] of cases) {
    run.differential('pbkdf2Sha512', `pw ${pw} salt ${salt} it ${iterations} len ${length}`, [
      run.random.bytes(pw),
      run.random.bytes(salt),
      iterations,
      length
    ])
  }
}

function diffHashes(run: Run): void {
  diffOneShotHashes(run)
  diffHmacs(run)
  diffPbkdf2(run)
}

function incrementalDigest(
  impl: Record<string, Method>,
  operation: 'createHash' | 'createHmac',
  algorithm: string,
  key: Uint8Array,
  data: Uint8Array,
  split: number
): Uint8Array {
  const object =
    operation === 'createHash' ? impl.createHash(algorithm) : impl.createHmac(algorithm, key)
  object.update(data.subarray(0, split))
  object.update(data.subarray(split))
  return object.digest()
}

function diffIncrementalOne(
  run: Run,
  operation: 'createHash' | 'createHmac',
  algorithm: 'sha1' | 'sha256' | 'sha512' | 'ripemd160',
  keyLength: number
): void {
  for (const length of [0, 1, 64, 100, 1000]) {
    const data = run.random.bytes(length)
    const key = run.random.bytes(keyLength)
    for (const split of new Set([0, 1, length >> 1, length])) {
      if (split > length) continue
      const label = `${algorithm} length ${length} split ${split}`
      // A backend may refuse an algorithm when it creates the object. The SDK uses
      // JavaScript for that algorithm, so the result is still exact.
      if (attempt(() => run.actual[operation](algorithm, key)).threw) continue
      const want = attempt(() =>
        incrementalDigest(run.reference, operation, algorithm, key, data, split)
      )
      const got = attempt(() =>
        incrementalDigest(run.actual, operation, algorithm, key, data, split)
      )
      run.record(
        operation,
        label,
        want.threw ? 'throws' : show(want.value),
        got.threw ? 'throws' : show(got.value)
      )
    }
  }
}

function diffIncremental(run: Run): void {
  if (run.wanted('createHash')) {
    for (const algorithm of HASH_OPERATIONS) diffIncrementalOne(run, 'createHash', algorithm, 0)
  }
  if (!run.wanted('createHmac')) return
  for (const algorithm of ['sha256', 'sha512'] as const) {
    diffIncrementalOne(run, 'createHmac', algorithm, 5)
    diffIncrementalOne(run, 'createHmac', algorithm, 200)
  }
}

function diffAes(run: Run): void {
  const needEncrypt = run.wanted('aes256GcmEncrypt')
  const needDecrypt = run.wanted('aes256GcmDecrypt')
  if (!needEncrypt && !needDecrypt) return
  for (const ivLength of [12, 32]) {
    for (const length of [0, 1, 15, 16, 17, 100]) {
      const key = run.random.bytes(32)
      const iv = run.random.bytes(ivLength)
      const plain = run.random.bytes(length)
      const label = `iv ${ivLength} length ${length}`
      if (needEncrypt) run.differential('aes256GcmEncrypt', label, [key, iv, plain])
      if (!needDecrypt) continue
      const sealed = run.reference.aes256GcmEncrypt(key, iv, plain) as Uint8Array
      run.differential('aes256GcmDecrypt', label, [key, iv, sealed])
      const tampered = Uint8Array.from(sealed)
      tampered[tampered.length - 1] ^= 0x80
      run.differential('aes256GcmDecrypt', `${label} bad tag`, [key, iv, tampered])
      if (length === 0) continue
      const flipped = Uint8Array.from(sealed)
      flipped[0] ^= 1
      run.differential('aes256GcmDecrypt', `${label} bad body`, [key, iv, flipped])
    }
  }
}

function entryKeys(run: Run, inputs: Inputs): void {
  const msgText = (i: number): string => `conformance message ${i}`
  const peer = (i: number): bigint => makeRandom((run.options.seed ?? 1) + 1000 + i).scalar()
  for (let i = 0; i < run.cases; i++) {
    const keyHex = hex32(i < inputs.keys.length ? inputs.keys[i] : run.random.scalar())
    const peerHex = hex32(peer(i))
    const invoice = inputs.invoices[i % inputs.invoices.length]
    const priv = (): PrivateKey => new PrivateKey(keyHex, 'hex')
    const counterparty = (): PublicKey => new PrivateKey(peerHex, 'hex').toPublicKey()
    run.entry('signDigest', `PrivateKey.sign[${i}]`, () => priv().sign(msgText(i)).toDER())
    run.entry('verifyDigest', `PrivateKey.verify[${i}]`, () => {
      const sig = priv().sign(msgText(i))
      return [priv().verify(msgText(i), sig), priv().verify(msgText(i + 1), sig)]
    })
    run.entry('publicKeyFromPrivate', `toPublicKey[${i}]`, () => priv().toPublicKey().toString())
    run.entry('multiplyPublicKey', `deriveSharedSecret[${i}]`, () => [
      priv().deriveSharedSecret(counterparty()).toString(),
      counterparty().deriveSharedSecret(priv()).toString()
    ])
    run.entry('deriveChildPrivateKey', `PrivateKey.deriveChild[${i}]`, () => {
      const cache = new Map<string, unknown>()
      const cached = priv().deriveChild(
        counterparty(),
        invoice,
        (_p, _q, point) => cache.set('p', point),
        () => cache.get('p') as never
      )
      return [priv().deriveChild(counterparty(), invoice).toHex(), cached.toHex()]
    })
    run.entry('deriveChildPublicKey', `PublicKey.deriveChild[${i}]`, () => {
      const cache = new Map<string, unknown>()
      const cached = counterparty().deriveChild(
        priv(),
        invoice,
        (_p, _q, point) => cache.set('p', point),
        () => cache.get('p') as never
      )
      return [counterparty().deriveChild(priv(), invoice).toString(), cached.toString()]
    })
    run.entry('recoverPublicKey', `Signature.RecoverPublicKey[${i}]`, () => {
      const digest = new BigNumber(
        Array.from(runWithoutSyncCryptoBackend(() => sha256(msgText(i))))
      )
      const signature = sign(digest, priv(), true)
      const id = signature.CalculateRecoveryFactor(priv().toPublicKey(), digest)
      return [id, signature.RecoverPublicKey(id, digest).toString()]
    })
  }
}

// A digest at or above n reaches a backend only after the SDK reduces it.
function entryWideDigests(run: Run, inputs: Inputs): void {
  const key = new BigNumber(hex32(inputs.keys[3]), 16)
  const pub = new PrivateKey(hex32(inputs.keys[3]), 'hex').toPublicKey()
  for (const wide of [...inputs.wideDigests, inputs.digests[2]]) {
    const digest = new BigNumber(hex32(wide), 16)
    const label = `digest ${hex32(wide).slice(0, 8)}…${hex32(wide).slice(-4)}`
    run.entry('signDigest', `ECDSA.sign ${label}`, () => sign(digest, key, true).toDER())
    run.entry('verifyDigest', `ECDSA.verify ${label}`, () => {
      const signature = sign(digest, key, true)
      return [verify(digest, signature, pub), verify(digest.addn(1), signature, pub)]
    })
    run.entry('recoverPublicKey', `Signature.RecoverPublicKey ${label}`, () =>
      sign(digest, key, true).RecoverPublicKey(0, digest).toString()
    )
  }
  run.entry('signDigest', 'ECDSA.sign customK stays on JavaScript', () =>
    sign(new BigNumber(12345), key, true, new BigNumber(99)).toDER()
  )
  run.entry('signDigest', 'ECDSA.sign forceLowS=false stays on JavaScript', () =>
    sign(new BigNumber(12345), key, false).toDER()
  )
}

// The vectors with a digest at or above n come from an independent implementation.
// They prove that the SDK, with a backend, signs as that implementation does.
function entryWideVectors(run: Run): void {
  if (!run.wanted('signDigest')) return
  CONFORMANCE_VECTORS.signWide.forEach((v, i) => {
    const digest = new BigNumber(v.digest, 16)
    const key = new BigNumber(v.key, 16)
    const signed = attempt(() =>
      withSyncCryptoBackend(run.backend, {}, () =>
        bytesToHex(Uint8Array.from(sign(digest, key, true).toDER() as number[]))
      )
    )
    run.record(
      'signDigest',
      `signWide[${i}] through ECDSA.sign`,
      v.der,
      show(signed.threw ? 'throws' : signed.value)
    )
  })
}

function entryHashes(run: Run): void {
  const sample = Array.from(run.random.bytes(300))
  run.entry('sha1', 'sha1', () => sha1(sample))
  run.entry('sha256', 'sha256 / hash256 / sha256hmac', () => [
    sha256(sample),
    hash256(sample),
    sha256hmac(sample.slice(0, 40), sample)
  ])
  run.entry('sha512', 'sha512 / sha512hmac', () => [
    sha512(sample),
    sha512hmac(sample.slice(0, 40), sample)
  ])
  run.entry('ripemd160', 'ripemd160 / hash160', () => [ripemd160(sample), hash160(sample)])
  run.entry('pbkdf2Sha512', 'pbkdf2', () =>
    pbkdf2(sample.slice(0, 20), sample.slice(20, 50), 5, 70, 'sha512')
  )
  type Streaming = { update: (m: number[]) => unknown; digest: () => number[] }
  const parts = [sample.slice(0, 77), sample.slice(77)]
  const digestOf = (makers: Array<() => Streaming>): unknown[] =>
    makers.map(make => {
      const h = make()
      for (const part of parts) h.update(part)
      return h.digest()
    })
  run.entry('createHash', 'hash classes', () =>
    digestOf([() => new SHA1(), () => new SHA256(), () => new SHA512(), () => new RIPEMD160()])
  )
  run.entry('createHmac', 'HMAC classes', () =>
    digestOf([() => new SHA256HMAC(sample.slice(0, 9)), () => new SHA512HMAC(sample.slice(0, 200))])
  )
}

function entryAes(run: Run): void {
  if (!run.wanted('aes256GcmEncrypt') && !run.wanted('aes256GcmDecrypt')) return
  const sample = Array.from(run.random.bytes(300))
  const symmetric = new SymmetricKey(Array.from(run.random.bytes(32)))
  // The nonce is random, so compare through a round trip in both directions.
  const roundTrip = (check: () => unknown): string => {
    const outcome = attempt(check)
    return outcome.threw ? 'throws' : JSON.stringify(outcome.value)
  }
  const viaBackend = withSyncCryptoBackend(
    run.backend,
    {},
    () => symmetric.encrypt(sample) as number[]
  )
  const viaJs = runWithoutSyncCryptoBackend(() => symmetric.encrypt(sample) as number[])
  const expected = JSON.stringify(sample)
  const withBackend = (decrypt: () => unknown): unknown =>
    withSyncCryptoBackend(run.backend, {}, decrypt)
  run.record(
    'aes256GcmEncrypt',
    'SymmetricKey backend → JavaScript',
    expected,
    roundTrip(() => runWithoutSyncCryptoBackend(() => symmetric.decrypt(viaBackend)))
  )
  run.record(
    'aes256GcmDecrypt',
    'SymmetricKey JavaScript → backend',
    expected,
    roundTrip(() => withBackend(() => symmetric.decrypt(viaJs)))
  )
  run.record(
    'aes256GcmDecrypt',
    'SymmetricKey backend → backend',
    expected,
    roundTrip(() => withBackend(() => symmetric.decrypt(viaBackend)))
  )
  const tampered = Array.from(viaJs)
  tampered[tampered.length - 1] ^= 1
  const rejects = attempt(() => withBackend(() => symmetric.decrypt(tampered)))
  run.record(
    'aes256GcmDecrypt',
    'SymmetricKey rejects a tampered tag',
    'throws',
    rejects.threw ? 'throws' : 'accepted'
  )
}

/**
 * Checks `backend` against known answers and against the SDK's JavaScript code.
 *
 * 1. Known answers that do not depend on the SDK's JavaScript.
 * 2. Differential checks of each operation against the JavaScript reference, with
 *    fixed edge cases and repeatable random cases. A backend only ever receives a
 *    digest below `n`, so these checks send one too.
 * 3. The SDK entry points (`PrivateKey.sign`, `deriveChild`, `sha256`, …) with the
 *    backend registered, against the same calls with no backend. This also proves
 *    that the SDK's input guards and fallbacks keep the result exact, including
 *    for a digest at or above `n`.
 *
 * The call restores the earlier registration before it returns.
 */
export function runSyncCryptoConformance(
  backend: SyncCryptoBackend,
  options: SyncCryptoConformanceOptions = {}
): SyncCryptoConformanceReport {
  const run = new Run(backend, options)
  const inputs = makeInputs(run)

  run.passed += checkSyncCryptoVectors(
    backend,
    CONFORMANCE_VECTORS,
    failure => run.failures.push(failure),
    operation => run.filtered(operation)
  )
  diffSigning(run, inputs)
  diffPoints(run, inputs)
  diffTweaks(run, inputs)
  diffDerivation(run, inputs)
  diffHashes(run)
  diffIncremental(run)
  diffAes(run)
  entryKeys(run, inputs)
  entryWideDigests(run, inputs)
  entryWideVectors(run)
  entryHashes(run)
  entryAes(run)
  return { passed: run.passed, failures: run.failures }
}
