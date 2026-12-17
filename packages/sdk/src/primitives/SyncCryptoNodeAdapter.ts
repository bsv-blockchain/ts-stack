import type { IncrementalHash, SyncCryptoBackend, SyncHashAlgorithm } from './SyncCryptoBackend.js'

/**
 * The part of the Node `crypto` API that {@link syncCryptoBackendFromNodeCrypto} uses.
 * Any Node-compatible module fits, such as `node:crypto` or `react-native-quick-crypto`.
 * Every member is optional: the adapter provides only what the object has.
 */
export interface NodeCryptoLike {
  createHash?: (algorithm: string) => any
  createHmac?: (algorithm: string, key: Uint8Array) => any
  pbkdf2Sync?: (
    password: Uint8Array,
    salt: Uint8Array,
    iterations: number,
    length: number,
    digest: string
  ) => Uint8Array
  createCipheriv?: (algorithm: string, key: Uint8Array, iv: Uint8Array) => any
  createDecipheriv?: (algorithm: string, key: Uint8Array, iv: Uint8Array, options?: any) => any
}

function bytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  throw new TypeError('expected a byte array')
}

function joined(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function incremental(object: any): IncrementalHash {
  return {
    update: data => {
      object.update(data)
    },
    digest: () => bytes(object.digest())
  }
}

/**
 * Builds the hash, HMAC, PBKDF2 and AES-256-GCM operations of a
 * {@link SyncCryptoBackend} from a Node-compatible crypto module.
 *
 * Spread the result into a backend object and add your own secp256k1 operations.
 * A backend that implements these operations natively, with one call each, is
 * faster than this adapter, which makes several calls per operation.
 */
export function syncCryptoBackendFromNodeCrypto(nodeCrypto: NodeCryptoLike): SyncCryptoBackend {
  const backend: SyncCryptoBackend = {}
  const { createHash, createHmac, pbkdf2Sync, createCipheriv, createDecipheriv } = nodeCrypto

  if (typeof createHash === 'function') {
    const oneShot =
      (algorithm: SyncHashAlgorithm) =>
      (data: Uint8Array): Uint8Array =>
        bytes(createHash(algorithm).update(data).digest())
    backend.sha1 = oneShot('sha1')
    backend.sha256 = oneShot('sha256')
    backend.sha512 = oneShot('sha512')
    backend.ripemd160 = oneShot('ripemd160')
    backend.createHash = algorithm => incremental(createHash(algorithm))
  }
  if (typeof createHmac === 'function') {
    backend.hmacSha256 = (key, data) => bytes(createHmac('sha256', key).update(data).digest())
    backend.hmacSha512 = (key, data) => bytes(createHmac('sha512', key).update(data).digest())
    backend.createHmac = (algorithm, key) => incremental(createHmac(algorithm, key))
  }
  if (typeof pbkdf2Sync === 'function') {
    backend.pbkdf2Sha512 = (password, salt, iterations, length) =>
      bytes(pbkdf2Sync(password, salt, iterations, length, 'sha512'))
  }
  if (typeof createCipheriv === 'function') {
    backend.aes256GcmEncrypt = (key, iv, plaintext) => {
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const body = joined(bytes(cipher.update(plaintext)), bytes(cipher.final()))
      return joined(body, bytes(cipher.getAuthTag()))
    }
  }
  if (typeof createDecipheriv === 'function') {
    backend.aes256GcmDecrypt = (key, iv, sealed) => {
      const tagStart = sealed.length - 16
      const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
      decipher.setAuthTag(sealed.slice(tagStart))
      const head = bytes(decipher.update(sealed.slice(0, tagStart)))
      // Authentication is checked in final(). An error there is an authentication
      // failure. An error anywhere else means this backend could not run.
      let tail: Uint8Array
      try {
        tail = bytes(decipher.final())
      } catch {
        return null
      }
      return joined(head, tail)
    }
  }
  return backend
}
