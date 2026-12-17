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

function pattern(length: number, multiplier: number, offset: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) out[i] = (i * multiplier + offset) & 0xff
  return out
}

const GENERATOR = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const DOUBLE_GENERATOR = '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'

type Report = (failure: SyncCryptoCheckFailure) => void

/**
 * Checks every operation that `backend` provides against known answers.
 * Returns the number of checks that passed.
 */
export function checkSyncCryptoVectors(
  backend: SyncCryptoBackend,
  vectors: SyncCryptoVectorSet,
  report: Report,
  include: (operation: SyncCryptoOperation) => boolean = () => true
): number {
  let passed = 0
  const has = (operation: SyncCryptoOperation): boolean =>
    typeof backend[operation] === 'function' && include(operation)
  const check = (
    operation: SyncCryptoOperation,
    vector: string,
    expected: string,
    run: () => unknown,
    toText: (value: unknown) => string | undefined
  ): void => {
    let actual: string
    try {
      const value = run()
      if (isThenable(value)) actual = 'returned a Promise (an async backend?)'
      else actual = toText(value) ?? 'malformed result'
    } catch (error) {
      actual = `threw: ${error instanceof Error ? error.message : String(error)}`
    }
    if (actual === expected) passed++
    else report({ operation, vector, expected, actual })
  }
  const asHex = (value: unknown): string | undefined =>
    value instanceof Uint8Array ? bytesToHex(value) : undefined
  const asPoint =
    (c33: string, u65?: string) =>
    (value: unknown): string | undefined =>
      value instanceof Uint8Array
        ? pointMatches(value, c33, u65)
          ? c33 + (u65 ?? '')
          : bytesToHex(value)
        : undefined
  const pointText = (c33: string, u65?: string): string => c33 + (u65 ?? '')
  const asBool = (value: unknown): string | undefined =>
    typeof value === 'boolean' ? String(value) : undefined

  if (has('signDigest')) {
    vectors.sign.forEach((v, i) =>
      check(
        'signDigest',
        `sign[${i}]`,
        v.der,
        () => backend.signDigest?.(hexToBytes(v.key), hexToBytes(v.digest)),
        asHex
      )
    )
  }
  if (has('verifyDigest')) {
    vectors.sign.forEach((v, i) => {
      const pub = hexToBytes(v.pub)
      const digest = hexToBytes(v.digest)
      const der = hexToBytes(v.der)
      check(
        'verifyDigest',
        `verify[${i}] valid`,
        'true',
        () => backend.verifyDigest?.(pub, digest, der),
        asBool
      )
      const flipped = Uint8Array.from(digest)
      flipped[0] ^= 1
      check(
        'verifyDigest',
        `verify[${i}] wrong digest`,
        'false',
        () => backend.verifyDigest?.(pub, flipped, der),
        asBool
      )
      // A key with the same x coordinate (the negated point) can verify a digest of zero.
      const wrong = hexToBytes(v.pub.slice(2) === GENERATOR.slice(2) ? DOUBLE_GENERATOR : GENERATOR)
      check(
        'verifyDigest',
        `verify[${i}] wrong key`,
        'false',
        () => backend.verifyDigest?.(wrong, digest, der),
        asBool
      )
      const { r, s } = scalarsFromDer(der)
      const high = derFromScalars(r, SECP256K1_N - s)
      check(
        'verifyDigest',
        `verify[${i}] high-S accepted`,
        'true',
        () => backend.verifyDigest?.(pub, digest, high),
        asBool
      )
    })
  }
  if (has('publicKeyFromPrivate')) {
    vectors.pub.forEach((v, i) =>
      check(
        'publicKeyFromPrivate',
        `pub[${i}]`,
        pointText(v.c33, v.u65),
        () => backend.publicKeyFromPrivate?.(hexToBytes(v.key)),
        asPoint(v.c33, v.u65)
      )
    )
  }
  if (has('multiplyPublicKey')) {
    vectors.ecdh.forEach((v, i) =>
      check(
        'multiplyPublicKey',
        `ecdh[${i}]`,
        pointText(v.c33, v.u65),
        () => backend.multiplyPublicKey?.(hexToBytes(v.point), hexToBytes(v.scalar)),
        asPoint(v.c33, v.u65)
      )
    )
  }
  if (has('tweakPrivateKeyAdd')) {
    vectors.tweakPriv.forEach((v, i) =>
      check(
        'tweakPrivateKeyAdd',
        `tweakPriv[${i}]`,
        v.out,
        () => backend.tweakPrivateKeyAdd?.(hexToBytes(v.key), hexToBytes(v.tweak)),
        asHex
      )
    )
  }
  if (has('tweakPublicKeyAdd')) {
    vectors.tweakPub.forEach((v, i) =>
      check(
        'tweakPublicKeyAdd',
        `tweakPub[${i}]`,
        pointText(v.c33, v.u65),
        () => backend.tweakPublicKeyAdd?.(hexToBytes(v.point), hexToBytes(v.tweak)),
        asPoint(v.c33, v.u65)
      )
    )
  }
  if (has('deriveChildPrivateKey')) {
    vectors.brcPriv.forEach((v, i) =>
      check(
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
  if (has('deriveChildPublicKey')) {
    vectors.brcPub.forEach((v, i) =>
      check(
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
  if (has('recoverPublicKey')) {
    vectors.recover.forEach((v, i) =>
      check(
        'recoverPublicKey',
        `recover[${i}]`,
        pointText(v.c33, v.u65),
        () => backend.recoverPublicKey?.(hexToBytes(v.digest), hexToBytes(v.sig), v.id),
        asPoint(v.c33, v.u65)
      )
    )
  }

  const algorithms: SyncHashAlgorithm[] = ['sha1', 'sha256', 'sha512', 'ripemd160']
  for (const v of vectors.hashes) {
    const data = pattern(v.len, 7, 3)
    for (const algorithm of algorithms) {
      const expected = v[algorithm]
      const oneShot = backend[algorithm]
      if (oneShot !== undefined && include(algorithm)) {
        check(
          algorithm,
          `${algorithm}[${v.len}]`,
          expected,
          () => oneShot.call(backend, data),
          asHex
        )
      }
      if (has('createHash')) {
        check(
          'createHash',
          `createHash(${algorithm})[${v.len}]`,
          expected,
          () => {
            const hash = backend.createHash?.(algorithm)
            const half = data.length >> 1
            hash?.update(data.subarray(0, half))
            hash?.update(data.subarray(half))
            return hash?.digest()
          },
          asHex
        )
      }
    }
  }
  for (const v of vectors.hmacs) {
    const key = hexToBytes(v.key)
    const data = pattern(v.len, 5, 1)
    for (const algorithm of ['sha256', 'sha512'] as const) {
      const expected = v[algorithm]
      const oneShot = algorithm === 'sha256' ? backend.hmacSha256 : backend.hmacSha512
      const operation = algorithm === 'sha256' ? 'hmacSha256' : 'hmacSha512'
      if (oneShot !== undefined && include(operation)) {
        check(
          operation,
          `${operation}[${v.key.length / 2},${v.len}]`,
          expected,
          () => oneShot.call(backend, key, data),
          asHex
        )
      }
      if (has('createHmac')) {
        check(
          'createHmac',
          `createHmac(${algorithm})[${v.key.length / 2},${v.len}]`,
          expected,
          () => {
            const hmac = backend.createHmac?.(algorithm, key)
            const half = data.length >> 1
            hmac?.update(data.subarray(0, half))
            hmac?.update(data.subarray(half))
            return hmac?.digest()
          },
          asHex
        )
      }
    }
  }
  if (has('pbkdf2Sha512')) {
    vectors.pb.forEach((v, i) =>
      check(
        'pbkdf2Sha512',
        `pbkdf2[${i}]`,
        v.out,
        () => backend.pbkdf2Sha512?.(utf8Bytes(v.pw), utf8Bytes(v.salt), v.it, v.len),
        asHex
      )
    )
  }
  vectors.aes.forEach((v, i) => {
    const key = hexToBytes(v.key)
    const iv = hexToBytes(v.iv)
    if (has('aes256GcmEncrypt')) {
      check(
        'aes256GcmEncrypt',
        `aes[${i}] encrypt`,
        v.sealed,
        () => backend.aes256GcmEncrypt?.(key, iv, hexToBytes(v.plain)),
        asHex
      )
    }
    if (has('aes256GcmDecrypt')) {
      const sealed = hexToBytes(v.sealed)
      check(
        'aes256GcmDecrypt',
        `aes[${i}] decrypt`,
        v.plain,
        () => backend.aes256GcmDecrypt?.(key, iv, sealed),
        asHex
      )
      const tampered = Uint8Array.from(sealed)
      tampered[tampered.length - 1] ^= 1
      check(
        'aes256GcmDecrypt',
        `aes[${i}] bad tag`,
        'null',
        () => backend.aes256GcmDecrypt?.(key, iv, tampered),
        value => (value === null ? 'null' : asHex(value))
      )
    }
  })
  return passed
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
    throw new Error(
      `Sync crypto backend${backend.name === undefined ? '' : ` "${backend.name}"`} failed its self-test: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}`
    )
  }
}
