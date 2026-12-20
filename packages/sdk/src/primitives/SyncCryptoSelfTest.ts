import type {
  SyncCryptoBackend,
  SyncCryptoOperation,
  SyncHashAlgorithm
} from './SyncCryptoBackend.js'
import { SELF_TEST_VECTORS, type SyncCryptoVectorSet } from './SyncCryptoSelfTestVectors.js'
import { utf8Bytes } from './UTF8.js'

/** One failed check of a backend. */
export interface SyncCryptoCheckFailure {
  operation: SyncCryptoOperation
  vector: string
  expected: string
  actual: string
}

const HEX = '0123456789abcdef'

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = (HEX.indexOf(hex[2 * i]) << 4) | HEX.indexOf(hex[2 * i + 1])
  }
  return out
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += HEX[byte >> 4] + HEX[byte & 15]
  return out
}

/** The order of the secp256k1 group. */
export const SECP256K1_N = BigInt(
  '0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141'
)

/** A canonical DER ECDSA signature from two non-negative integers below 2^256. */
export function derFromScalars(r: bigint, s: bigint): Uint8Array {
  const integer = (value: bigint): number[] => {
    let hex = value.toString(16)
    if (hex.length % 2 === 1) hex = '0' + hex
    const bytes = Array.from(hexToBytes(hex))
    if (bytes[0] >= 0x80) bytes.unshift(0)
    return [0x02, bytes.length, ...bytes]
  }
  const body = [...integer(r), ...integer(s)]
  return Uint8Array.from([0x30, body.length, ...body])
}

/** Reads `r` and `s` from a DER signature that this module or a backend produced. */
export function scalarsFromDer(der: Uint8Array): { r: bigint; s: bigint } {
  const rLength = der[3]
  const r = BigInt('0x' + bytesToHex(der.subarray(4, 4 + rLength)))
  const sLength = der[5 + rLength]
  const s = BigInt('0x' + bytesToHex(der.subarray(6 + rLength, 6 + rLength + sLength)))
  return { r, s }
}

/** The bytes `(i * multiplier + offset) & 0xff` for `i < length`. The vectors use this pattern. */
export function pattern(length: number, multiplier: number, offset: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) out[i] = (i * multiplier + offset) & 0xff
  return out
}

function pointMatches(actual: Uint8Array, c33: string, u65?: string): boolean {
  if (actual.length === 65) {
    if (u65 !== undefined) return bytesToHex(actual) === u65
    const prefix = (actual[64] & 1) === 0 ? '02' : '03'
    return prefix + bytesToHex(actual.subarray(1, 33)) === c33
  }
  return actual.length === 33 && bytesToHex(actual) === c33
}

function isThenable(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

const GENERATOR = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const DOUBLE_GENERATOR = '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'

type Report = (failure: SyncCryptoCheckFailure) => void

const asHex = (value: unknown): string | undefined =>
  value instanceof Uint8Array ? bytesToHex(value) : undefined
const asBool = (value: unknown): string | undefined =>
  typeof value === 'boolean' ? String(value) : undefined
const asPoint =
  (c33: string, u65?: string) =>
  (value: unknown): string | undefined => {
    if (!(value instanceof Uint8Array)) return undefined
    return pointMatches(value, c33, u65) ? c33 + (u65 ?? '') : bytesToHex(value)
  }
const pointText = (c33: string, u65?: string): string => c33 + (u65 ?? '')

/** Runs known-answer checks and counts the ones that pass. */
class VectorChecker {
  passed = 0

  constructor(
    readonly backend: SyncCryptoBackend,
    private readonly report: Report,
    private readonly include: (operation: SyncCryptoOperation) => boolean
  ) {}

  has(operation: SyncCryptoOperation): boolean {
    return typeof this.backend[operation] === 'function' && this.include(operation)
  }

  check(
    operation: SyncCryptoOperation,
    vector: string,
    expected: string,
    run: () => unknown,
    toText: (value: unknown) => string | undefined
  ): void {
    let actual: string
    try {
      const value = run()
      actual = isThenable(value)
        ? 'returned a Promise (an async backend?)'
        : (toText(value) ?? 'malformed result')
    } catch (error) {
      actual = `threw: ${error instanceof Error ? error.message : String(error)}`
    }
    if (actual === expected) this.passed++
    else this.report({ operation, vector, expected, actual })
  }
}

function checkSigning(c: VectorChecker, vectors: SyncCryptoVectorSet): void {
  const { backend } = c
  if (c.has('signDigest')) {
    vectors.sign.forEach((v, i) =>
      c.check(
        'signDigest',
        `sign[${i}]`,
        v.der,
        () => backend.signDigest?.(hexToBytes(v.key), hexToBytes(v.digest)),
        asHex
      )
    )
  }
  if (!c.has('verifyDigest')) return
  vectors.sign.forEach((v, i) => {
    const pub = hexToBytes(v.pub)
    const digest = hexToBytes(v.digest)
    const der = hexToBytes(v.der)
    const verify = (
      label: string,
      expected: boolean,
      key: Uint8Array,
      d: Uint8Array,
      sig: Uint8Array
    ): void =>
      c.check(
        'verifyDigest',
        `verify[${i}] ${label}`,
        String(expected),
        () => backend.verifyDigest?.(key, d, sig),
        asBool
      )
    verify('valid', true, pub, digest, der)
    const flipped = Uint8Array.from(digest)
    flipped[0] ^= 1
    verify('wrong digest', false, pub, flipped, der)
    // A key with the same x coordinate (the negated point) can verify a digest of zero.
    const wrong = hexToBytes(v.pub.slice(2) === GENERATOR.slice(2) ? DOUBLE_GENERATOR : GENERATOR)
    verify('wrong key', false, wrong, digest, der)
    const { r, s } = scalarsFromDer(der)
    verify('high-S accepted', true, pub, digest, derFromScalars(r, SECP256K1_N - s))
  })
}

function checkPoints(c: VectorChecker, vectors: SyncCryptoVectorSet): void {
  const { backend } = c
  if (c.has('publicKeyFromPrivate')) {
    vectors.pub.forEach((v, i) =>
      c.check(
        'publicKeyFromPrivate',
        `pub[${i}]`,
        pointText(v.c33, v.u65),
        () => backend.publicKeyFromPrivate?.(hexToBytes(v.key)),
        asPoint(v.c33, v.u65)
      )
    )
  }
  if (c.has('multiplyPublicKey')) {
    vectors.ecdh.forEach((v, i) =>
      c.check(
        'multiplyPublicKey',
        `ecdh[${i}]`,
        pointText(v.c33, v.u65),
        () => backend.multiplyPublicKey?.(hexToBytes(v.point), hexToBytes(v.scalar)),
        asPoint(v.c33, v.u65)
      )
    )
  }
  if (c.has('recoverPublicKey')) {
    vectors.recover.forEach((v, i) =>
      c.check(
        'recoverPublicKey',
        `recover[${i}]`,
        pointText(v.c33, v.u65),
        () => backend.recoverPublicKey?.(hexToBytes(v.digest), hexToBytes(v.sig), v.id),
        asPoint(v.c33, v.u65)
      )
    )
  }
}

function checkDerivation(c: VectorChecker, vectors: SyncCryptoVectorSet): void {
  const { backend } = c
  if (c.has('tweakPrivateKeyAdd')) {
    vectors.tweakPriv.forEach((v, i) =>
      c.check(
        'tweakPrivateKeyAdd',
        `tweakPriv[${i}]`,
        v.out,
        () => backend.tweakPrivateKeyAdd?.(hexToBytes(v.key), hexToBytes(v.tweak)),
        asHex
      )
    )
  }
  if (c.has('tweakPublicKeyAdd')) {
    vectors.tweakPub.forEach((v, i) =>
      c.check(
        'tweakPublicKeyAdd',
        `tweakPub[${i}]`,
        pointText(v.c33, v.u65),
        () => backend.tweakPublicKeyAdd?.(hexToBytes(v.point), hexToBytes(v.tweak)),
        asPoint(v.c33, v.u65)
      )
    )
  }
  if (c.has('deriveChildPrivateKey')) {
    vectors.brcPriv.forEach((v, i) =>
      c.check(
        'deriveChildPrivateKey',
        `brcPriv[${i}]`,
        v.out,
        () =>
          backend.deriveChildPrivateKey?.(
            hexToBytes(v.key),
            hexToBytes(v.counterparty),
            utf8Bytes(v.invoice)
          ),
        asHex
      )
    )
  }
  if (c.has('deriveChildPublicKey')) {
    vectors.brcPub.forEach((v, i) =>
      c.check(
        'deriveChildPublicKey',
        `brcPub[${i}]`,
        v.out,
        () =>
          backend.deriveChildPublicKey?.(
            hexToBytes(v.key),
            hexToBytes(v.point),
            utf8Bytes(v.invoice)
          ),
        asPoint(v.out)
      )
    )
  }
}

// A backend may refuse an algorithm by throwing when it creates the object. The SDK
// then uses JavaScript for that algorithm, so the check skips it.
function checkIncremental(
  c: VectorChecker,
  operation: 'createHash' | 'createHmac',
  label: string,
  expected: string,
  data: Uint8Array,
  create: () => { update: (d: Uint8Array) => void; digest: () => Uint8Array } | undefined
): void {
  let object: ReturnType<typeof create>
  try {
    object = create()
  } catch {
    return
  }
  const half = data.length >> 1
  c.check(
    operation,
    label,
    expected,
    () => {
      object?.update(data.subarray(0, half))
      object?.update(data.subarray(half))
      return object?.digest()
    },
    asHex
  )
}

function checkHashes(c: VectorChecker, vectors: SyncCryptoVectorSet): void {
  const { backend } = c
  const algorithms: SyncHashAlgorithm[] = ['sha1', 'sha256', 'sha512', 'ripemd160']
  for (const v of vectors.hashes) {
    const data = pattern(v.len, 7, 3)
    for (const algorithm of algorithms) {
      const oneShot = backend[algorithm]
      if (oneShot !== undefined && c.has(algorithm)) {
        c.check(
          algorithm,
          `${algorithm}[${v.len}]`,
          v[algorithm],
          () => oneShot.call(backend, data),
          asHex
        )
      }
      if (c.has('createHash')) {
        checkIncremental(
          c,
          'createHash',
          `createHash(${algorithm})[${v.len}]`,
          v[algorithm],
          data,
          () => backend.createHash?.(algorithm)
        )
      }
    }
  }
}

function checkHmacs(c: VectorChecker, vectors: SyncCryptoVectorSet): void {
  const { backend } = c
  for (const v of vectors.hmacs) {
    const key = hexToBytes(v.key)
    const data = pattern(v.len, 5, 1)
    const where = `[${v.key.length / 2},${v.len}]`
    const oneShot256 = backend.hmacSha256
    if (oneShot256 !== undefined && c.has('hmacSha256')) {
      c.check(
        'hmacSha256',
        `hmacSha256${where}`,
        v.sha256,
        () => oneShot256.call(backend, key, data),
        asHex
      )
    }
    const oneShot512 = backend.hmacSha512
    if (oneShot512 !== undefined && c.has('hmacSha512')) {
      c.check(
        'hmacSha512',
        `hmacSha512${where}`,
        v.sha512,
        () => oneShot512.call(backend, key, data),
        asHex
      )
    }
    if (!c.has('createHmac')) continue
    for (const algorithm of ['sha256', 'sha512'] as const) {
      checkIncremental(
        c,
        'createHmac',
        `createHmac(${algorithm})${where}`,
        v[algorithm],
        data,
        () => backend.createHmac?.(algorithm, key)
      )
    }
  }
  if (c.has('pbkdf2Sha512')) {
    vectors.pb.forEach((v, i) =>
      c.check(
        'pbkdf2Sha512',
        `pbkdf2[${i}]`,
        v.out,
        () => backend.pbkdf2Sha512?.(utf8Bytes(v.pw), utf8Bytes(v.salt), v.it, v.len),
        asHex
      )
    )
  }
}

function checkAes(c: VectorChecker, vectors: SyncCryptoVectorSet): void {
  const { backend } = c
  vectors.aes.forEach((v, i) => {
    const key = hexToBytes(v.key)
    const iv = hexToBytes(v.iv)
    if (c.has('aes256GcmEncrypt')) {
      c.check(
        'aes256GcmEncrypt',
        `aes[${i}] encrypt`,
        v.sealed,
        () => backend.aes256GcmEncrypt?.(key, iv, hexToBytes(v.plain)),
        asHex
      )
    }
    if (!c.has('aes256GcmDecrypt')) return
    const sealed = hexToBytes(v.sealed)
    c.check(
      'aes256GcmDecrypt',
      `aes[${i}] decrypt`,
      v.plain,
      () => backend.aes256GcmDecrypt?.(key, iv, sealed),
      asHex
    )
    const tampered = Uint8Array.from(sealed)
    tampered[tampered.length - 1] ^= 1
    c.check(
      'aes256GcmDecrypt',
      `aes[${i}] bad tag`,
      'null',
      () => backend.aes256GcmDecrypt?.(key, iv, tampered),
      value => (value === null ? 'null' : asHex(value))
    )
  })
}

/**
 * Checks every operation that `backend` provides against known answers.
 * Returns the number of checks that passed. `include` limits the operations.
 */
export function checkSyncCryptoVectors(
  backend: SyncCryptoBackend,
  vectors: SyncCryptoVectorSet,
  report: Report,
  include: (operation: SyncCryptoOperation) => boolean = () => true
): number {
  const checker = new VectorChecker(backend, report, include)
  checkSigning(checker, vectors)
  checkPoints(checker, vectors)
  checkDerivation(checker, vectors)
  checkHashes(checker, vectors)
  checkHmacs(checker, vectors)
  checkAes(checker, vectors)
  return checker.passed
}

/**
 * Throws if `backend` fails a known answer. The message names the failing
 * operations and never includes a key.
 */
export function runSyncCryptoSelfTest(backend: SyncCryptoBackend): void {
  const failures: SyncCryptoCheckFailure[] = []
  checkSyncCryptoVectors(backend, SELF_TEST_VECTORS, failure => failures.push(failure))
  if (failures.length > 0) {
    const names = Array.from(
      new Set(failures.map(failure => `${failure.operation} (${failure.vector})`))
    )
    const label = backend.name === undefined ? '' : ` "${backend.name}"`
    throw new Error(
      `Sync crypto backend${label} failed its self-test: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}`
    )
  }
}
