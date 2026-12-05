import { createHmac, createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { check } from '../core/index.js'

export interface JournalKeyring {
  /** A stable HMAC key, held separately from the AES keys. */
  indexKey: Uint8Array
  /** Fresh 32-byte AES keys for positive versions. Version zero is reserved for legacy rows. */
  dataKeys: ReadonlyMap<number, Uint8Array>
  /** Initial version for a new journal. Existing journals use their authenticated write fence. */
  initialVersion: number
  /** Required when first opening a journal whose version-zero sentinel predates its index witness. */
  legacySecret?: Uint8Array
}

export function deriveLegacyJournalKeys(secret: Uint8Array) {
  key32(secret)
  const derive = (usage: string) =>
    Buffer.from(hkdfSync('sha256', secret, 'EPIC server storage v1', usage, 32))
  return { indexKey: derive('index'), legacyDataKey: derive('data') }
}

const magic = Buffer.from('EPICROW2')
const headerSize = magic.length + 4
const validVersion = (v: number) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff
function key32(key: unknown): asserts key is Uint8Array {
  check(key instanceof Uint8Array && key.length === 32, 'journal requires 32-byte keys')
}

/** Node-only journal cipher. Each row is authenticated against its opaque key and envelope version. */
export class JournalCipher {
  readonly #keys = new Map<number, Buffer>()
  readonly #index: Buffer
  readonly initialVersion: number
  readonly legacyIndexProven: boolean
  constructor(key: Uint8Array | JournalKeyring) {
    if (key instanceof Uint8Array) {
      const derived = deriveLegacyJournalKeys(key)
      this.#index = derived.indexKey
      this.#keys.set(0, derived.legacyDataKey)
      this.initialVersion = 0
      this.legacyIndexProven = true
      return
    }
    key32(key.indexKey)
    this.#index = Buffer.from(key.indexKey)
    for (const [version, data] of key.dataKeys) {
      key32(data)
      check(
        validVersion(version) &&
          !this.#index.equals(data) &&
          ![...this.#keys.values()].some(key => key.equals(data)),
        'journal key versions require distinct key material'
      )
      this.#keys.set(version, Buffer.from(data))
    }
    check(this.#keys.has(key.initialVersion), 'missing journal write key')
    this.initialVersion = key.initialVersion
    this.legacyIndexProven = key.legacySecret !== undefined
    if (key.legacySecret !== undefined) {
      const legacy = deriveLegacyJournalKeys(key.legacySecret)
      try {
        check(
          legacy.indexKey.equals(this.#index) &&
            legacy.legacyDataKey.equals(this.#keys.get(0) ?? Buffer.alloc(0)),
          'legacy secret does not match journal keyring'
        )
      } finally {
        legacy.indexKey.fill(0)
        legacy.legacyDataKey.fill(0)
      }
    }
  }

  id(key: string) {
    return createHmac('sha256', this.#index).update(key).digest()
  }

  open(id: Uint8Array, blob: Uint8Array) {
    return this.inspect(id, blob).plaintext
  }

  inspect(id: Uint8Array, blob: Uint8Array) {
    check(blob instanceof Uint8Array && blob.length >= 28, 'invalid encrypted journal row')
    const row = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength)
    if (row.length >= headerSize + 28 && row.subarray(0, magic.length).equals(magic)) {
      const header = row.subarray(0, headerSize)
      const version = header.readUInt32BE(magic.length)
      if (version > 0 && this.#keys.has(version)) {
        try {
          return {
            plaintext: this.decrypt(Buffer.concat([id, header]), row.subarray(headerSize), version),
            version
          }
        } catch (error) {
          // A legacy random IV can have the marker prefix. Only an authenticated legacy row qualifies.
          if (!this.#keys.has(0)) throw error
        }
      }
    }
    return { plaintext: this.decrypt(id, row, 0), version: 0 }
  }

  private decrypt(aad: Uint8Array, row: Buffer, version: number) {
    const key = this.#keys.get(version)
    check(key, 'missing journal data key')
    const decipher = createDecipheriv('aes-256-gcm', key, row.subarray(0, 12))
    decipher.setAAD(aad)
    decipher.setAuthTag(row.subarray(12, 28))
    return Buffer.concat([decipher.update(row.subarray(28)), decipher.final()])
  }

  seal(id: Uint8Array, v: Uint8Array, version = this.initialVersion) {
    const key = this.#keys.get(version)
    check(key, 'missing journal write key')
    const header = version === 0 ? Buffer.alloc(0) : Buffer.alloc(headerSize)
    if (version > 0) {
      magic.copy(header)
      header.writeUInt32BE(version, magic.length)
    }
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.concat([id, header]))
    const body = Buffer.concat([cipher.update(v), cipher.final()])
    return Buffer.concat([header, iv, cipher.getAuthTag(), body])
  }

  close() {
    for (const key of this.#keys.values()) key.fill(0)
    this.#keys.clear()
    this.#index.fill(0)
  }
}

export function rotationPage(limit: number, after?: Uint8Array) {
  check(
    Number.isInteger(limit) && limit > 0 && limit <= 64,
    'invalid journal key rotation batch size'
  )
  if (after !== undefined) key32(after)
  return after && Buffer.from(after)
}
