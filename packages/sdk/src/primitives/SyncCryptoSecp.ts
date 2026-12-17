import BigNumber from './BigNumber.js'
import Curve from './Curve.js'
import Point from './Point.js'
import {
  SyncCryptoInvalidOutput,
  syncCrypto,
  syncCryptoBytes,
  syncCryptoPoint
} from './SyncCryptoBackend.js'

/**
 * Conversion and guard helpers that the synchronous secp256k1 seam shares.
 * Internal to the SDK: `BigNumber` and `Point` become bytes here, and nowhere else.
 */

const curve = new Curve()
const N = curve.n
const HALF_N = curve.n.shrn(1)

/** True for a scalar in `[1, n-1]`, the range of a valid private key or multiplier. */
export function isScalarInRange(value: BigNumber): boolean {
  return !value.isNeg() && value.cmpn(0) > 0 && value.cmp(N) < 0
}

/** True for a non-negative value that is below `n`. */
export function isBelowOrder(value: BigNumber): boolean {
  return !value.isNeg() && value.cmp(N) < 0
}

/** True for a non-negative value of at most 32 bytes. */
export function fitsInDigest(value: BigNumber): boolean {
  return !value.isNeg() && value.byteLength() <= 32
}

/** A big-endian 32-byte copy. The value must be non-negative and below 2^256. */
export function toScalarBytes(value: BigNumber): Uint8Array {
  return Uint8Array.from(value.toArray('be', 32))
}

/** The value reduced modulo `n` once, as `ECDSA.sign` does before it builds its nonce. */
export function reduceDigest(value: BigNumber): BigNumber {
  return value.cmp(N) >= 0 ? value.sub(N) : value
}

/** The 33-byte compressed encoding of a point on the curve, or `undefined`. */
export function toCompressedBytes(point: Point, onCurveChecked = false): Uint8Array | undefined {
  if (point.x == null || point.y == null) return undefined
  if (!onCurveChecked && !point.validate()) return undefined
  return Uint8Array.from(point.encode(true) as number[])
}

/** Decodes a SEC1 point returned by a backend. */
export function decodeSec1Point(bytes: Uint8Array): { x: BigNumber; y: BigNumber } {
  if (bytes.length === 65) {
    const x = new BigNumber(Array.from(bytes.subarray(1, 33)))
    const y = new BigNumber(Array.from(bytes.subarray(33, 65)))
    // A compressed point is checked by `Point.fromDER`. Check this one the same way.
    if (!new Point(x.clone(), y.clone()).validate()) {
      throw new SyncCryptoInvalidOutput('a backend returned a point that is not on the curve')
    }
    return { x, y }
  }
  const point = Point.fromDER(Array.from(bytes))
  if (point.x == null || point.y == null) {
    throw new SyncCryptoInvalidOutput('a backend returned the point at infinity')
  }
  return { x: point.x.fromRed(), y: point.y.fromRed() }
}

/** `scalar * point` through the backend, or `undefined` when JavaScript must run. */
export function multiplyPointNative(point: Point, scalar: BigNumber): Point | undefined {
  const sync = syncCrypto('multiplyPublicKey')
  if (sync === undefined) return undefined
  // The callers have already run `validate()` on the point.
  const compressed = isScalarInRange(scalar) ? toCompressedBytes(point, true) : undefined
  if (compressed === undefined) {
    sync.ineligible('scalar or point out of range')
    return undefined
  }
  return sync.call(
    backend => backend.multiplyPublicKey?.(compressed, toScalarBytes(scalar)),
    raw => {
      const { x, y } = decodeSec1Point(syncCryptoPoint('multiplyPublicKey', raw))
      return new Point(x, y)
    }
  )
}

/** `(key + tweak) mod n` through the backend, or `undefined` when JavaScript must run. */
export function tweakPrivateKeyNative(key: BigNumber, tweak: number[]): BigNumber | undefined {
  const sync = syncCrypto('tweakPrivateKeyAdd')
  if (sync === undefined) return undefined
  const tweakValue = new BigNumber(tweak)
  if (!isScalarInRange(key) || tweak.length !== 32 || !isBelowOrder(tweakValue)) {
    sync.ineligible('key or tweak out of range')
    return undefined
  }
  return sync.call(
    backend => backend.tweakPrivateKeyAdd?.(toScalarBytes(key), Uint8Array.from(tweak)),
    raw => {
      const bytes = syncCryptoBytes('tweakPrivateKeyAdd', raw, 32)
      const child = new BigNumber(Array.from(bytes))
      if (!isScalarInRange(child)) {
        throw new SyncCryptoInvalidOutput('tweakPrivateKeyAdd returned an out-of-range key')
      }
      return child
    }
  )
}

/** `point + tweak * G` through the backend, or `undefined` when JavaScript must run. */
export function tweakPublicKeyNative(
  point: Point,
  tweak: number[]
): { x: BigNumber; y: BigNumber } | undefined {
  const sync = syncCrypto('tweakPublicKeyAdd')
  if (sync === undefined) return undefined
  const compressed =
    tweak.length === 32 && isBelowOrder(new BigNumber(tweak)) ? toCompressedBytes(point) : undefined
  if (compressed === undefined) {
    sync.ineligible('point or tweak out of range')
    return undefined
  }
  return sync.call(
    backend => backend.tweakPublicKeyAdd?.(compressed, Uint8Array.from(tweak)),
    raw => decodeSec1Point(syncCryptoPoint('tweakPublicKeyAdd', raw))
  )
}

/** True when a string has no lone surrogate, so a UTF-8 round trip keeps every byte. */
export function isWellFormedString(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false
    }
  }
  return true
}

/** True when a signature is in the range that `signDigest` promises: `r` in range and low `s`. */
export function isLowSRange(r: BigNumber, s: BigNumber): boolean {
  return isScalarInRange(r) && isScalarInRange(s) && s.cmp(HALF_N) <= 0
}
