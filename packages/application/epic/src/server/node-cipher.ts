import { createHmac, createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { check } from '../core/index.js'

/** Node-only storage cipher shared by local and replicated journals. AAD binds each row to its opaque index. */
export class JournalCipher {
  readonly #data: Buffer
  readonly #index: Buffer
  constructor(key: Uint8Array) {
    check(key instanceof Uint8Array && key.length === 32, 'checkout requires a 32-byte storage key')
    const derive = (usage: string) =>
      Buffer.from(hkdfSync('sha256', key, 'EPIC server storage v1', usage, 32))
    this.#index = derive('index')
    this.#data = derive('data')
  }
  id(key: string) {
    return createHmac('sha256', this.#index).update(key).digest()
  }
  open(id: Uint8Array, blob: Uint8Array) {
    check(blob instanceof Uint8Array && blob.length >= 28, 'invalid encrypted journal row')
    const decipher = createDecipheriv('aes-256-gcm', this.#data, blob.subarray(0, 12))
    decipher.setAAD(id)
    decipher.setAuthTag(blob.subarray(12, 28))
    return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()])
  }
  seal(id: Uint8Array, v: Uint8Array) {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', this.#data, iv)
    cipher.setAAD(id)
    const body = Buffer.concat([cipher.update(v), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body])
  }
  close() {
    this.#data.fill(0)
    this.#index.fill(0)
  }
}
