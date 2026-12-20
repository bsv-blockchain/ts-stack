import { runSyncCryptoSelfTest } from './SyncCryptoSelfTest.js'

/**
 * Hash algorithms that a synchronous backend can provide incrementally.
 */
export type SyncHashAlgorithm = 'sha1' | 'sha256' | 'sha512' | 'ripemd160'

/** An incremental hash or HMAC object created by a synchronous backend. */
export interface IncrementalHash {
  update: (data: Uint8Array) => void
  digest: () => Uint8Array
}

/**
 * Optional synchronous implementation of generic cryptography primitives.
 *
 * Every method is optional. The SDK treats an absent method as unsupported and uses
 * its JavaScript implementation for that operation. All values are bytes. Scalars
 * are 32-byte big-endian. A point input is a 33-byte compressed SEC1 point. A point
 * output is SEC1: 33 bytes compressed, or 65 bytes uncompressed. The uncompressed
 * form is faster for the SDK because it needs no decompression.
 *
 * The SDK checks inputs before it calls a method, so an unusual input (an
 * out-of-range key, a custom nonce, a high-S request) never reaches the backend.
 * A digest that a backend receives is always below the curve order `n`: the SDK
 * subtracts `n` from a larger one first, as `ECDSA.sign` always has, so every
 * RFC 6979 implementation builds the same nonce.
 * A backend that throws, or that returns a malformed value, is ignored for that
 * call and the SDK uses JavaScript. A well-formed result is authoritative.
 *
 * The result of every operation must equal the SDK's JavaScript result byte for
 * byte. Use `runSyncCryptoConformance` from `@bsv/sdk/primitives/SyncCryptoConformance`
 * to prove this for a backend.
 */
export interface SyncCryptoBackend {
  /** A label for diagnostics. */
  readonly name?: string

  /** RFC 6979 low-S ECDSA over a 32-byte digest. Returns a DER signature. */
  signDigest?: (privateKey: Uint8Array, digest: Uint8Array) => Uint8Array
  /** ECDSA verification. Accepts any `s` in `[1, n-1]` (no low-S requirement). */
  verifyDigest?: (publicKey: Uint8Array, digest: Uint8Array, signature: Uint8Array) => boolean
  /** The public key for a private key. */
  publicKeyFromPrivate?: (privateKey: Uint8Array) => Uint8Array
  /** The un-hashed ECDH shared point, `scalar * publicKey`. */
  multiplyPublicKey?: (publicKey: Uint8Array, scalar: Uint8Array) => Uint8Array
  /** `(privateKey + tweak) mod n`. Must throw for a tweak `>= n` or a zero result. */
  tweakPrivateKeyAdd?: (privateKey: Uint8Array, tweak: Uint8Array) => Uint8Array
  /** `publicKey + tweak * G`. Must throw for a tweak `>= n` or an infinity result. */
  tweakPublicKeyAdd?: (publicKey: Uint8Array, tweak: Uint8Array) => Uint8Array
  /** Recovers a public key from a digest, a 64-byte `r || s`, and a recovery id of 0 or 1. */
  recoverPublicKey?: (digest: Uint8Array, signature: Uint8Array, recoveryId: number) => Uint8Array

  /**
   * BRC-42 child private key: ECDH, HMAC-SHA256 with the compressed shared point
   * as key and the UTF-8 invoice as message, then a private-key tweak add. Must
   * throw when the HMAC is `>= n` or the child is zero.
   */
  deriveChildPrivateKey?: (
    privateKey: Uint8Array,
    counterparty: Uint8Array,
    invoice: Uint8Array
  ) => Uint8Array
  /** BRC-42 child public key for the counterparty `publicKey`. */
  deriveChildPublicKey?: (
    privateKey: Uint8Array,
    publicKey: Uint8Array,
    invoice: Uint8Array
  ) => Uint8Array

  sha1?: (data: Uint8Array) => Uint8Array
  sha256?: (data: Uint8Array) => Uint8Array
  sha512?: (data: Uint8Array) => Uint8Array
  ripemd160?: (data: Uint8Array) => Uint8Array
  hmacSha256?: (key: Uint8Array, data: Uint8Array) => Uint8Array
  hmacSha512?: (key: Uint8Array, data: Uint8Array) => Uint8Array
  pbkdf2Sha512?: (
    password: Uint8Array,
    salt: Uint8Array,
    iterations: number,
    length: number
  ) => Uint8Array
  /**
   * Incremental hash for the `SHA1`, `SHA256`, `SHA512` and `RIPEMD160` classes. It may
   * throw for an algorithm it does not support, and the SDK then uses JavaScript for
   * that algorithm. The object must report a failure by throwing: once created it
   * cannot move to JavaScript.
   */
  createHash?: (algorithm: SyncHashAlgorithm) => IncrementalHash
  /** Incremental HMAC for the `SHA256HMAC` and `SHA512HMAC` classes. */
  createHmac?: (algorithm: 'sha256' | 'sha512', key: Uint8Array) => IncrementalHash

  /** AES-256-GCM. Returns `ciphertext || tag` with a 16-byte tag. Must accept a 32-byte IV. */
  aes256GcmEncrypt?: (key: Uint8Array, iv: Uint8Array, plaintext: Uint8Array) => Uint8Array
  /** Returns the plaintext, or `null` when authentication fails. Throws when it cannot run. */
  aes256GcmDecrypt?: (key: Uint8Array, iv: Uint8Array, sealed: Uint8Array) => Uint8Array | null
}

/** The name of a method of {@link SyncCryptoBackend}. */
export type SyncCryptoOperation = Exclude<keyof SyncCryptoBackend, 'name'>

/** Every operation name, in a stable order. */
export const SYNC_CRYPTO_OPERATIONS: readonly SyncCryptoOperation[] = [
  'signDigest',
  'verifyDigest',
  'publicKeyFromPrivate',
  'multiplyPublicKey',
  'tweakPrivateKeyAdd',
  'tweakPublicKeyAdd',
  'recoverPublicKey',
  'deriveChildPrivateKey',
  'deriveChildPublicKey',
  'sha1',
  'sha256',
  'sha512',
  'ripemd160',
  'hmacSha256',
  'hmacSha512',
  'pbkdf2Sha512',
  'createHash',
  'createHmac',
  'aes256GcmEncrypt',
  'aes256GcmDecrypt'
]

/**
 * Describes one call that the SDK did not complete with the backend. It never
 * holds a key, a digest or any other input.
 */
export interface SyncCryptoFallbackEvent {
  operation: SyncCryptoOperation
  /**
   * `ineligible`: the SDK did not send the call to the backend.
   * `threw`: the backend threw.
   * `invalid-output`: the backend returned a malformed value.
   */
  reason: 'ineligible' | 'threw' | 'invalid-output'
  /** A fixed label such as `customK`. */
  detail?: string
  /** The thrown value, for `threw` only. */
  error?: unknown
}

export interface SyncCryptoRegistrationOptions {
  /**
   * Run known-answer checks on the backend before it is registered, and throw if one
   * fails. Default `true`.
   */
  selfTest?: boolean
  /** Called when a call does not complete with the backend. Must not throw. */
  onFallback?: (event: SyncCryptoFallbackEvent) => void
}

interface SyncCryptoRecord {
  backend: SyncCryptoBackend
  onFallback?: (event: SyncCryptoFallbackEvent) => void
}

interface SyncRegistryGlobal {
  __bsvSdkSyncCryptoBackendV1?: SyncCryptoRecord
}

function registry(): typeof globalThis & SyncRegistryGlobal {
  return globalThis as typeof globalThis & SyncRegistryGlobal
}

/** Thrown inside an `accept` function to mark a backend result as malformed. */
export class SyncCryptoInvalidOutput extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SyncCryptoInvalidOutput'
  }
}

/**
 * Installs an optional process-wide synchronous backend.
 *
 * Call it once at startup, before any other code uses the SDK. A later call
 * replaces the earlier backend. By default the call checks the backend against
 * known answers and throws if it fails, so a broken native build fails at startup
 * and not during signing.
 */
export function registerSyncCryptoBackend(
  backend: SyncCryptoBackend,
  options: SyncCryptoRegistrationOptions = {}
): void {
  if (options.selfTest !== false) runSyncCryptoSelfTest(backend)
  registry().__bsvSdkSyncCryptoBackendV1 = { backend, onFallback: options.onFallback }
}

/** Removes `backend` if it is still the active synchronous backend. */
export function unregisterSyncCryptoBackend(backend: SyncCryptoBackend): void {
  const root = registry()
  if (root.__bsvSdkSyncCryptoBackendV1?.backend === backend) {
    delete root.__bsvSdkSyncCryptoBackendV1
  }
}

/**
 * Runs the synchronous function `fn` with no synchronous backend registered, then
 * restores the registration. Use it to get the JavaScript reference result.
 * Do not pass an async function: the registration returns when `fn` returns.
 */
export function runWithoutSyncCryptoBackend<T>(fn: () => T): T {
  const root = registry()
  const saved = root.__bsvSdkSyncCryptoBackendV1
  delete root.__bsvSdkSyncCryptoBackendV1
  try {
    return fn()
  } finally {
    if (saved !== undefined) root.__bsvSdkSyncCryptoBackendV1 = saved
  }
}

/**
 * Runs the synchronous function `fn` with `backend` registered, then restores the
 * earlier registration. The self-test runs only when `options.selfTest` is `true`.
 * Do not pass an async function.
 */
export function withSyncCryptoBackend<T>(
  backend: SyncCryptoBackend,
  options: SyncCryptoRegistrationOptions,
  fn: () => T
): T {
  const root = registry()
  const saved = root.__bsvSdkSyncCryptoBackendV1
  if (options.selfTest === true) runSyncCryptoSelfTest(backend)
  root.__bsvSdkSyncCryptoBackendV1 = { backend, onFallback: options.onFallback }
  try {
    return fn()
  } finally {
    if (saved === undefined) delete root.__bsvSdkSyncCryptoBackendV1
    else root.__bsvSdkSyncCryptoBackendV1 = saved
  }
}

function emit(record: SyncCryptoRecord, event: SyncCryptoFallbackEvent): void {
  if (record.onFallback === undefined) return
  try {
    record.onFallback(event)
  } catch {
    // A diagnostic hook must never change the result of a cryptographic call.
  }
}

/**
 * A handle for one operation on the registered backend. Internal to the SDK.
 */
export class SyncCryptoHandle {
  constructor(
    private readonly record: SyncCryptoRecord,
    readonly operation: SyncCryptoOperation
  ) {}

  /** The backend. Only call a method that `syncCrypto` confirmed to be present. */
  get backend(): SyncCryptoBackend {
    return this.record.backend
  }

  /** Record that the SDK kept this call on JavaScript on purpose. */
  ineligible(detail: string): void {
    emit(this.record, { operation: this.operation, reason: 'ineligible', detail })
  }

  /**
   * Calls the backend and returns the accepted result, or `undefined` when the
   * caller must use JavaScript. `accept` converts the raw value and throws
   * {@link SyncCryptoInvalidOutput} for a malformed one.
   */
  call<T>(
    invoke: (backend: SyncCryptoBackend) => unknown,
    accept: (raw: unknown) => T
  ): T | undefined {
    let raw: unknown
    try {
      raw = invoke(this.record.backend)
    } catch (error) {
      emit(this.record, { operation: this.operation, reason: 'threw', error })
      return undefined
    }
    try {
      return accept(raw)
    } catch (error) {
      emit(this.record, {
        operation: this.operation,
        reason: 'invalid-output',
        detail: error instanceof SyncCryptoInvalidOutput ? error.message : undefined
      })
      return undefined
    }
  }
}

/**
 * Returns a handle when a backend is registered and provides `operation`.
 * Internal to the SDK. With no backend this costs one property read.
 */
export function syncCrypto(operation: SyncCryptoOperation): SyncCryptoHandle | undefined {
  const record = registry().__bsvSdkSyncCryptoBackendV1
  if (record === undefined || typeof record.backend[operation] !== 'function') return undefined
  return new SyncCryptoHandle(record, operation)
}

/** Accepts a `Uint8Array` of exactly `length` bytes. */
export function syncCryptoBytes(
  operation: SyncCryptoOperation,
  value: unknown,
  length?: number
): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new SyncCryptoInvalidOutput(`${operation} returned a non-byte result`)
  }
  if (length !== undefined && value.length !== length) {
    throw new SyncCryptoInvalidOutput(
      `${operation} returned ${value.length} bytes; expected ${length}`
    )
  }
  return value
}

/** Accepts a SEC1 point: 33 bytes with prefix 2 or 3, or 65 bytes with prefix 4. */
export function syncCryptoPoint(operation: SyncCryptoOperation, value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new SyncCryptoInvalidOutput(`${operation} returned a non-byte result`)
  }
  const compressed = value.length === 33 && (value[0] === 2 || value[0] === 3)
  const uncompressed = value.length === 65 && value[0] === 4
  if (!compressed && !uncompressed) {
    throw new SyncCryptoInvalidOutput(`${operation} returned a malformed point`)
  }
  return value
}
