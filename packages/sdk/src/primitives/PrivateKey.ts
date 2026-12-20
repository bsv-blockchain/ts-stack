import BigNumber from './BigNumber.js'
import Signature from './Signature.js'
import PublicKey from './PublicKey.js'
import Point from './Point.js'
import Curve from './Curve.js'
import { sign, verify } from './ECDSA.js'
import { sha256, sha256hmac, sha512hmac } from './Hash.js'
import { SyncCryptoInvalidOutput, syncCrypto, syncCryptoBytes, syncCryptoPoint } from './SyncCryptoBackend.js'
import {
  decodeSec1Point,
  isScalarInRange,
  isWellFormedString,
  multiplyPointNative,
  toCompressedBytes,
  toScalarBytes,
  tweakPrivateKeyNative
} from './SyncCryptoSecp.js'
import Random from './Random.js'
import { fromBase58Check, toArray, toBase58Check, toHex } from './utils.js'
import Polynomial, { MAX_SHAMIR_SHARES, PointInFiniteField } from './Polynomial.js'

const MAX_BACKUP_SHARE_LENGTH = 256
const BACKUP_SHARE_FIELD = /^[1-9A-HJ-NP-Za-km-z]{1,64}$/
const BACKUP_SHARE_THRESHOLD = /^(?:[2-9]|[1-9]\d|1\d\d|2[0-4]\d|25[0-5])$/
const BACKUP_SHARE_INTEGRITY = /^[0-9a-f]{8}$/

function assertKeyShareCollection(points: PointInFiniteField[], threshold: number, integrity: string): void {
  if (!Array.isArray(points) || points.length === 0 || points.length > MAX_SHAMIR_SHARES) {
    throw new TypeError(`shares must contain from 1 to ${MAX_SHAMIR_SHARES} entries`)
  }
  if (!Number.isSafeInteger(threshold) || threshold < 2 || threshold > MAX_SHAMIR_SHARES) {
    throw new TypeError(`threshold must be a safe integer from 2 to ${MAX_SHAMIR_SHARES}`)
  }
  if (typeof integrity !== 'string' || !BACKUP_SHARE_INTEGRITY.test(integrity)) {
    throw new TypeError('integrity must be an 8-character lowercase hexadecimal string')
  }
}

/**
 * @class KeyShares
 *
 * This class is used to store the shares of a private key.
 *
 * @param shares - An array of shares
 * @param threshold - The number of shares required to recombine the private key
 *
 * @returns KeyShares
 *
 * @example
 * const key = PrivateKey.fromShares(shares)
 *
 */

export class KeyShares {
  points: PointInFiniteField[]
  threshold: number
  integrity: string

  constructor(points: PointInFiniteField[], threshold: number, integrity: string) {
    this.points = points
    this.threshold = threshold
    this.integrity = integrity
  }

  /**
   * Parse one or more canonical bounded backup shares. Each share uses
   * `x.y.threshold.integrity`, where the threshold is from 2 through 255.
   */
  static fromBackupFormat(shares: string[]): KeyShares {
    if (!Array.isArray(shares) || shares.length === 0 || shares.length > MAX_SHAMIR_SHARES) {
      throw new TypeError(`shares must contain from 1 to ${MAX_SHAMIR_SHARES} entries`)
    }
    let threshold = 0
    let integrity = ''
    const points: PointInFiniteField[] = []
    for (let idx = 0; idx < shares.length; idx++) {
      if (!Object.prototype.hasOwnProperty.call(shares, idx)) throw new TypeError('shares must be a dense array')
      const share = shares[idx]
      if (typeof share !== 'string' || share.length > MAX_BACKUP_SHARE_LENGTH) {
        throw new TypeError(`Invalid share format in share ${idx.toString()}`)
      }
      const shareParts = share.split('.')
      if (shareParts.length !== 4) {
        throw new Error(`Invalid share format in share ${idx.toString()}. Expected format: "x.y.t.i"`)
      }
      const [x, y, t, i] = shareParts
      if (
        x === undefined ||
        y === undefined ||
        t === undefined ||
        i === undefined ||
        !BACKUP_SHARE_FIELD.test(x) ||
        !BACKUP_SHARE_FIELD.test(y) ||
        !BACKUP_SHARE_THRESHOLD.test(t) ||
        !BACKUP_SHARE_INTEGRITY.test(i)
      ) {
        throw new TypeError(`Invalid canonical share data in share ${idx.toString()}`)
      }
      const tInt = Number(t)
      if (idx !== 0 && threshold !== tInt) {
        throw new Error('Threshold mismatch in share ' + idx.toString())
      }
      if (idx !== 0 && integrity !== i) {
        throw new Error('Integrity mismatch in share ' + idx.toString())
      }
      threshold = tInt
      integrity = i
      points.push(PointInFiniteField.fromString(`${x}.${y}`))
    }
    assertKeyShareCollection(points, threshold, integrity)
    return new KeyShares(points, threshold, integrity)
  }

  toBackupFormat(): string[] {
    assertKeyShareCollection(this.points, this.threshold, this.integrity)
    const result: string[] = []
    for (let index = 0; index < this.points.length; index++) {
      if (!Object.prototype.hasOwnProperty.call(this.points, index)) throw new TypeError('shares must be a dense array')
      const point = this.points[index]
      if (!(point instanceof PointInFiniteField)) throw new TypeError('shares must contain finite-field points')
      const serialized = point.toString()
      if (PointInFiniteField.fromString(serialized).toString() !== serialized) {
        throw new TypeError('shares must contain canonical finite-field points')
      }
      result.push(`${serialized}.${this.threshold.toString()}.${this.integrity}`)
    }
    return result
  }
}

/**
 * Represents a Private Key, which is a secret that can be used to generate signatures in a cryptographic system.
 *
 * The `PrivateKey` class extends from the `BigNumber` class. It offers methods to create signatures, verify them,
 * create a corresponding public key and derive a shared secret from a public key.
 *
 * @extends {BigNumber}
 * @see {@link BigNumber} for more information on BigNumber.
 */
// Public key per PrivateKey instance, with a SHA-256 fingerprint of the scalar
// it was derived from, so the cache never holds a copy of the secret. A
// WeakMap keeps it off the BigNumber instance and frees it with the key.
// x and y are null when mulCT returned the point at infinity for this scalar.
const PUBLIC_KEY_CACHE = new WeakMap<
  PrivateKey,
  { fingerprint: string, x: BigNumber | null, y: BigNumber | null }
>()

// Every bit of the value: its magnitude at full width (never fewer than 32
// bytes, so normal keys hash a fixed-length input) and its sign, which
// toArray drops but mulCT honours.
const scalarFingerprint = (key: PrivateKey): string => {
  const bytes = key.toArray('be', Math.max(32, key.byteLength()))
  bytes.push(key.isNeg() ? 1 : 0)
  return toHex(sha256(bytes))
}

export default class PrivateKey extends BigNumber {
  /**
   * Generates a private key randomly.
   *
   * @method fromRandom
   * @static
   * @returns The newly generated Private Key.
   *
   * @example
   * const privateKey = PrivateKey.fromRandom();
   */
  static fromRandom(): PrivateKey {
    return new PrivateKey(Random(32))
  }

  /**
   * Generates a private key from a string.
   *
   * @method fromString
   * @static
   * @param str - The string to generate the private key from.
   * @param base - The base of the string.
   * @returns The generated Private Key.
   * @throws Will throw an error if the string is not valid.
   **/
  static override fromString(str: string, base: number | 'hex' = 'hex'): PrivateKey {
    return new PrivateKey(super.fromString(str, base).toArray())
  }

  /**
   * Generates a private key from a hexadecimal string.
   *
   * @method fromHex
   * @static
   * @param {string} str - The hexadecimal string representing the private key. The string must represent a valid private key in big-endian format.
   * @returns {PrivateKey} The generated Private Key instance.
   * @throws {Error} If the string is not a valid hexadecimal or represents an invalid private key.
   **/
  static override fromHex(str: string): PrivateKey {
    return new PrivateKey(super.fromHex(str, 'big'))
  }

  /**
   * Generates a private key from a WIF (Wallet Import Format) string.
   *
   * @method fromWif
   * @static
   * @param wif - The WIF string to generate the private key from.
   * @param base - The base of the string.
   * @returns The generated Private Key.
   * @throws Will throw an error if the string is not a valid WIF.
   **/
  static fromWif(wif: string, prefixLength: number = 1): PrivateKey {
    const decoded = fromBase58Check(wif, undefined, prefixLength)
    if (decoded.data.length !== 33) {
      throw new Error('Invalid WIF length')
    }
    if (decoded.data[32] !== 1) {
      throw new Error('Invalid WIF padding')
    }
    return new PrivateKey(decoded.data.slice(0, 32))
  }

  /**
   * @constructor
   *
   * @param number - The number (various types accepted) to construct a BigNumber from. Default is 0.
   *
   * @param base - The base of number provided. By default is 10. Ignored if number is BigNumber.
   *
   * @param endian - The endianness provided. By default is 'big endian'. Ignored if number is BigNumber.
   *
   * @param modN - Optional. Default 'apply. If 'apply', apply modN to input to guarantee a valid PrivateKey. If 'error', if input is out of field throw new Error('Input is out of field'). If 'nocheck', assumes input is in field.
   *
   * @example
   * import PrivateKey from './PrivateKey';
   * import BigNumber from './BigNumber';
   * const privKey = new PrivateKey(new BigNumber('123456', 10, 'be'));
   */
  constructor(
    number: BigNumber | number | string | number[] = 0,
    base: number | 'be' | 'le' | 'hex' = 10,
    endian: 'be' | 'le' = 'be',
    modN: 'apply' | 'nocheck' | 'error' = 'apply'
  ) {
    if (number instanceof BigNumber) {
      super()
      number.copy(this)
    } else {
      super(number, base, endian)
    }

    if (modN !== 'nocheck') {
      const check = this.checkInField()
      if (!check.inField) {
        if (modN === 'error') {
          throw new Error('Input is out of field')
        }
        // Force the PrivateKey BigNumber value to lie in the field limited by curve.n
        BigNumber.move(this, check.modN)
      }
    }
  }

  /**
   * A utility function to check that the value of this PrivateKey lies in the field limited by curve.n
   * @returns { inField, modN } where modN is this PrivateKey's current BigNumber value mod curve.n, and inField is true only if modN equals current BigNumber value.
   */
  checkInField(): { inField: boolean; modN: BigNumber } {
    const curve = new Curve()
    const modN = this.mod(curve.n)
    const inField = this.cmp(modN) === 0
    return { inField, modN }
  }

  /**
   * @returns true if the PrivateKey's current BigNumber value lies in the field limited by curve.n
   */
  isValid(): boolean {
    return this.checkInField().inField
  }

  /**
   * Signs a message using the private key.
   *
   * @method sign
   * @param msg - The message (array of numbers or string) to be signed.
   * @param enc - If 'hex' the string will be treated as hex, utf8 otherwise.
   * @param forceLowS - If true (the default), the signature will be forced to have a low S value.
   * @param customK — If provided, uses a custom K-value for the signature. Provie a function that returns a BigNumber, or the BigNumber itself.
   * @returns A digital signature generated from the hash of the message and the private key.
   *
   * @example
   * const privateKey = PrivateKey.fromRandom();
   * const signature = privateKey.sign('Hello, World!');
   */
  sign(
    msg: number[] | string,
    enc?: 'hex' | 'utf8',
    forceLowS: boolean = true,
    customK?: ((iter: number) => BigNumber) | BigNumber
  ): Signature {
    const msgHash = new BigNumber(sha256(msg, enc), 16)
    return sign(msgHash, this, forceLowS, customK)
  }

  /**
   * Verifies a message's signature using the public key associated with this private key.
   *
   * @method verify
   * @param msg - The original message which has been signed.
   * @param sig - The signature to be verified.
   * @param enc - The data encoding method.
   * @returns Whether or not the signature is valid.
   *
   * @example
   * const privateKey = PrivateKey.fromRandom();
   * const signature = privateKey.sign('Hello, World!');
   * const isSignatureValid = privateKey.verify('Hello, World!', signature);
   */
  verify(msg: number[] | string, sig: Signature, enc?: 'hex'): boolean {
    const msgHash = new BigNumber(sha256(msg, enc), 16)
    return verify(msgHash, sig, this.toPublicKey())
  }


  /**
   * Converts the private key to its corresponding public key.
   *
   * The public key is generated by multiplying the base point G of the curve and the private key.
   *
   * @method toPublicKey
   * @returns The generated PublicKey.
   *
   * @example
   * const privateKey = PrivateKey.fromRandom();
   * const publicKey = privateKey.toPublicKey();
   */
  toPublicKey(): PublicKey {
    const fingerprint = scalarFingerprint(this)
    let cached = PUBLIC_KEY_CACHE.get(this)
    if (cached?.fingerprint !== fingerprint) {
      const p = publicPointFromBackend(this) ?? new Curve().g.mulCT(this)
      cached = { fingerprint, x: p.x, y: p.y }
      PUBLIC_KEY_CACHE.set(this, cached)
    }
    return new PublicKey(cached.x?.clone() ?? null, cached.y?.clone() ?? null)
  }

  /**
   * Converts the private key to a Wallet Import Format (WIF) string.
   *
   * Base58Check encoding is used for encoding the private key.
   * The prefix
   *
   * @method toWif
   * @returns The WIF string.
   *
   * @param prefix defaults to [0x80] for mainnet, set it to [0xef] for testnet.
   *
   * @throws Error('Value is out of field') if current BigNumber value is out of field limited by curve.n
   *
   * @example
   * const privateKey = PrivateKey.fromRandom();
   * const wif = privateKey.toWif();
   * const testnetWif = privateKey.toWif([0xef]);
   */
  toWif(prefix: number[] = [0x80]): string {
    if (!this.isValid()) {
      throw new Error('Value is out of field')
    }
    return toBase58Check([...this.toArray('be', 32), 1], prefix)
  }

  /**
   * Base58Check encodes the hash of the public key associated with this private key with a prefix to indicate locking script type.
   * Defaults to P2PKH for mainnet, otherwise known as a "Bitcoin Address".
   *
   * @param prefix defaults to [0x00] for mainnet, set to [0x6f] for testnet or use the strings 'testnet' or 'mainnet'
   *
   * @returns Returns the address encoding associated with the hash of the public key associated with this private key.
   *
   * @example
   * const address = privkey.toAddress()
   * const address = privkey.toAddress('mainnet')
   * const testnetAddress = privkey.toAddress([0x6f])
   * const testnetAddress = privkey.toAddress('testnet')
   */
  toAddress(prefix: number[] | string = [0x00]): string {
    return this.toPublicKey().toAddress(prefix)
  }

  /**
   * Converts this PrivateKey to a hexadecimal string.
   *
   * @method toHex
   * @param length - The minimum length of the hex string
   * @returns Returns a string representing the hexadecimal value of this BigNumber.
   *
   * @example
   * const bigNumber = new BigNumber(255);
   * const hex = bigNumber.toHex();
   */
  override toHex(): string {
    return super.toHex(32)
  }

  /**
   * Converts this PrivateKey to a string representation.
   *
   * @method toString
   * @param {number | 'hex'} [base='hex'] - The base for representing the number. Default is hexadecimal ('hex').
   * @param {number} [padding=64] - The minimum number of digits for the output string. Default is 64, ensuring a 256-bit representation in hexadecimal.
   * @returns {string} A string representation of the PrivateKey in the specified base, padded to the specified length.
   *
   **/
  override toString(base: number | 'hex' = 'hex', padding: number = 64): string {
    return super.toString(base, padding)
  }

  /**
   * Derives a shared secret from the public key.
   *
   * @method deriveSharedSecret
   * @param key - The public key to derive the shared secret from.
   * @returns The derived shared secret (a point on the curve).
   * @throws Will throw an error if the public key is not valid.
   *
   * @example
   * const privateKey = PrivateKey.fromRandom();
   * const publicKey = privateKey.toPublicKey();
   * const sharedSecret = privateKey.deriveSharedSecret(publicKey);
   */
  deriveSharedSecret(key: PublicKey): Point {
    if (!key.validate()) {
      throw new Error('Public key not valid for ECDH secret derivation')
    }
    return multiplyPointNative(key, this) ?? key.mulCT(this)
  }

  /**
   * SECURITY NOTE – DETERMINISTIC CHILD KEY DERIVATION
   *
   * This method derives child private keys deterministically from the caller’s
   * long-term private key, the counterparty’s public key, and a caller-supplied
   * invoice number using HMAC over an ECDH shared secret (BRC-42 style derivation).
   *
   * This construction does NOT implement a formally authenticated key exchange
   * (AKE) and does NOT provide the following security properties:
   *
   *  - Forward secrecy: Compromise of a long-term private key compromises all
   *    past and future child keys derived from it.
   *  - Replay protection: Child keys are deterministic for a given invoice
   *    number and key pair; previously observed messages can be replayed.
   *  - Explicit authentication / identity binding: Possession of a public key
   *    alone does not guarantee the intended peer identity, enabling potential
   *    identity misbinding attacks if higher-level identity verification is absent.
   *
   * This derivation is intended for lightweight, deterministic key hierarchies
   * where both parties already possess and trust each other’s long-term public
   * keys. It SHOULD NOT be used as a drop-in replacement for a standard
   * authenticated key exchange (e.g. X3DH, Noise, or SIGMA) in high-security or
   * high-value contexts.
   *
   * Any future protocol providing forward secrecy, replay protection, or strong
   * peer authentication will require a versioned, breaking change.
   */
  /**
   * Derives a child key with BRC-42.
   * @param publicKey The public key of the other party
   * @param invoiceNumber The invoice number used to derive the child key
   * @param cacheSharedSecret Optional function to cache shared secrets
   * @param retrieveCachedSharedSecret Optional function to retrieve shared secrets from the cache
   * @returns The derived child key.
   */
  deriveChild(
    publicKey: PublicKey,
    invoiceNumber: string,
    cacheSharedSecret?: (priv: PrivateKey, pub: Point, point: Point) => void,
    retrieveCachedSharedSecret?: (priv: PrivateKey, pub: Point) => Point | undefined
  ): PrivateKey {
    if (typeof cacheSharedSecret !== 'function' && typeof retrieveCachedSharedSecret !== 'function') {
      const composite = deriveChildFromBackend(this, publicKey, invoiceNumber)
      if (composite !== undefined) return composite
    }
    let sharedSecret: Point
    if (typeof retrieveCachedSharedSecret === 'function') {
      const retrieved = retrieveCachedSharedSecret(this, publicKey)
      if (retrieved === undefined) {
        sharedSecret = this.deriveSharedSecret(publicKey)
        if (typeof cacheSharedSecret === 'function') {
          cacheSharedSecret(this, publicKey, sharedSecret)
        }
      } else {
        sharedSecret = retrieved
      }
    } else {
      sharedSecret = this.deriveSharedSecret(publicKey)
    }
    const invoiceNumberBin = toArray(invoiceNumber, 'utf8')
    const hmac = sha256hmac(sharedSecret.encode(true), invoiceNumberBin)
    const tweaked = tweakPrivateKeyNative(this, hmac)
    if (tweaked !== undefined) return new PrivateKey(tweaked.toArray())
    const curve = new Curve()
    return new PrivateKey(this.add(new BigNumber(hmac)).mod(curve.n).toArray())
  }


  /**
   * Splits the private key into shares using Shamir's Secret Sharing Scheme.
   *
   * @param threshold The minimum number of shares required to reconstruct the private key.
   * @param totalShares The total number of shares to generate.
   * Both values must be safe integers from 2 through 255.
   * @param prime The prime number to be used in Shamir's Secret Sharing Scheme.
   * @returns An array of shares.
   *
   * @example
   * const key = PrivateKey.fromRandom()
   * const shares = key.toKeyShares(2, 5)
   */
  toKeyShares(threshold: number, totalShares: number): KeyShares {
    if (typeof threshold !== 'number' || typeof totalShares !== 'number') {
      throw new TypeError('threshold and totalShares must be numbers')
    }
    if (!Number.isSafeInteger(threshold) || !Number.isSafeInteger(totalShares)) {
      throw new TypeError('threshold and totalShares must be safe integers')
    }
    if (threshold < 2) throw new Error('threshold must be at least 2')
    if (totalShares < 2) throw new Error('totalShares must be at least 2')
    if (threshold > totalShares) {
      throw new Error('threshold should be less than or equal to totalShares')
    }
    if (threshold > MAX_SHAMIR_SHARES || totalShares > MAX_SHAMIR_SHARES) {
      throw new RangeError(`threshold and totalShares cannot exceed ${MAX_SHAMIR_SHARES}`)
    }

    const poly = Polynomial.fromPrivateKey(this, threshold)

    const points: PointInFiniteField[] = []
    const usedXCoordinates = new Set<string>()
    const curve = new Curve()

    /**
     * Cryptographically secure x-coordinate generation for Shamir's Secret Sharing (toKeyShares)
     *
     * - Each x-coordinate is derived using a master seed (Random(64)) as the HMAC key and a per-attempt counter array as the message.
     * - The counter array includes the share index, the attempt number (to handle rare collisions), and 32 bytes of fresh randomness for each attempt.
     * - This ensures:
     *   1. **Non-determinism**: Each split is unique, even for the same key and parameters, due to the per-attempt randomness.
     *   2. **Uniqueness**: x-coordinates are checked for zero and duplication; retry logic ensures no repeats or invalid values.
     *   3. **Cryptographic strength**: HMAC-SHA-512 is robust, and combining deterministic and random values protects against RNG compromise or bias.
     *   4. **Defensive programming**: Attempts are capped (5 per share) to prevent infinite loops in pathological cases.
     *
     * This approach is robust against all practical attacks and is suitable for high-security environments where deterministic splits are not desired.
     */
    const seed = Random(64)
    for (let i = 0; i < totalShares; i++) {
      let x: BigNumber
      let attempts = 0
      do {
        // To ensure no two points are ever the same, even if the system RNG is compromised,
        // we'll use a different counter value for each point and use SHA-512 HMAC.
        const counter = [i, attempts, ...Random(32)]
        const h = sha512hmac(seed, counter)
        x = new BigNumber(h).umod(curve.p)
        // repeat generation if x is zero or has already been used (insanely unlikely)
        attempts++
        if (attempts > 5) {
          throw new Error('Failed to generate unique x coordinate after 5 attempts')
        }
      } while (x.isZero() || usedXCoordinates.has(x.toString()))

      usedXCoordinates.add(x.toString())
      const y = poly.valueAt(x)
      points.push(new PointInFiniteField(x, y))
    }

    const integrity = (this.toPublicKey().toHash('hex') as string).slice(0, 8)

    return new KeyShares(points, threshold, integrity)
  }

  /**
   * @method toBackupShares
   *
   * Creates a backup of the private key by splitting it into shares.
   *
   *
   * @param threshold The number of shares which will be required to reconstruct the private key.
   * @param totalShares The number of shares to generate for distribution.
   * Both values must be safe integers from 2 through 255.
   * @returns
   */
  toBackupShares(threshold: number, totalShares: number): string[] {
    return this.toKeyShares(threshold, totalShares).toBackupFormat()
  }

  /**
   *
   * @method fromBackupShares
   *
   * Creates a private key from backup shares.
   *
   * @param shares
   * @returns PrivateKey
   *
   * @example
   *
   * const share1 = '3znuzt7DZp8HzZTfTh5MF9YQKNX3oSxTbSYmSRGrH2ev.2Nm17qoocmoAhBTCs8TEBxNXCskV9N41rB2PckcgYeqV.2.35449bb9'
   * const share2 = 'Cm5fuUc39X5xgdedao8Pr1kvCSm8Gk7Cfenc7xUKcfLX.2juyK9BxCWn2DiY5JUAgj9NsQ77cc9bWksFyW45haXZm.2.35449bb9'
   *
   * const recoveredKey = PrivateKey.fromBackupShares([share1, share2])
   */
  static fromBackupShares(shares: string[]): PrivateKey {
    return PrivateKey.fromKeyShares(KeyShares.fromBackupFormat(shares))
  }

  /**
   * Combines shares to reconstruct the private key.
   *
   * @param shares An array of points (shares) to be used to reconstruct the private key.
   * @param threshold The minimum number of shares required to reconstruct the private key.
   *
   * @returns The reconstructed private key.
   *
   **/
  static fromKeyShares(keyShares: KeyShares): PrivateKey {
    if (keyShares === null || typeof keyShares !== 'object') throw new TypeError('keyShares must be an object')
    const points = keyShares.points
    const threshold = keyShares.threshold
    const integrity = keyShares.integrity
    assertKeyShareCollection(points, threshold, integrity)
    if (points.length < threshold) {
      throw new Error(`At least ${threshold} shares are required to reconstruct the private key`)
    }

    const ownedPoints: PointInFiniteField[] = []
    const P = new Curve().p
    for (let index = 0; index < threshold; index++) {
      if (!Object.prototype.hasOwnProperty.call(points, index)) throw new TypeError('shares must be a dense array')
      const point = points[index]
      if (!(point instanceof PointInFiniteField) || !(point.x instanceof BigNumber) || !(point.y instanceof BigNumber)) {
        throw new TypeError('shares must contain finite-field points')
      }
      if (point.x.isNeg() || point.y.isNeg() || point.x.gte(P) || point.y.gte(P)) {
        throw new TypeError('share coordinates must be canonical field elements')
      }
      ownedPoints.push(new PointInFiniteField(new BigNumber(point.x.toArray()), new BigNumber(point.y.toArray())))
    }
    // check to see if two points have the same x value
    for (let i = 0; i < threshold; i++) {
      for (let j = i + 1; j < threshold; j++) {
        if (ownedPoints[i].x.eq(ownedPoints[j].x)) {
          throw new Error('Duplicate share detected, each must be unique.')
        }
      }
    }
    const poly = new Polynomial(ownedPoints, threshold)
    const privateKey = new PrivateKey(poly.valueAt(new BigNumber(0)).toArray())
    const integrityHash = privateKey.toPublicKey().toHash('hex').slice(0, 8)
    if (integrityHash !== integrity) {
      throw new Error('Integrity hash mismatch')
    }

    return privateKey
  }
}

function publicPointFromBackend (key: PrivateKey): { x: BigNumber, y: BigNumber } | undefined {
  const sync = syncCrypto('publicKeyFromPrivate')
  if (sync === undefined) return undefined
  if (!isScalarInRange(key)) {
    sync.ineligible('key out of range')
    return undefined
  }
  return sync.call(
    backend => backend.publicKeyFromPrivate?.(toScalarBytes(key)),
    raw => decodeSec1Point(syncCryptoPoint('publicKeyFromPrivate', raw))
  )
}

function deriveChildFromBackend (
  key: PrivateKey,
  publicKey: PublicKey,
  invoiceNumber: string
): PrivateKey | undefined {
  const sync = syncCrypto('deriveChildPrivateKey')
  if (sync === undefined) return undefined
  const counterparty =
    isScalarInRange(key) && isWellFormedString(invoiceNumber) ? toCompressedBytes(publicKey) : undefined
  if (counterparty === undefined) {
    sync.ineligible('key, point or invoice not eligible')
    return undefined
  }
  return sync.call(
    backend =>
      backend.deriveChildPrivateKey?.(
        toScalarBytes(key),
        counterparty,
        Uint8Array.from(toArray(invoiceNumber, 'utf8'))
      ),
    raw => {
      const child = new BigNumber(Array.from(syncCryptoBytes('deriveChildPrivateKey', raw, 32)))
      if (!isScalarInRange(child)) {
        throw new SyncCryptoInvalidOutput('deriveChildPrivateKey returned an out-of-range key')
      }
      return new PrivateKey(child.toArray())
    }
  )
}
