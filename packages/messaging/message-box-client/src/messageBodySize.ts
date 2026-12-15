import { stringifyBRC100 } from '@bsv/sdk/wallet/BRC100ByteEncoding'

export const MAX_MESSAGE_BODY_BYTES = 4 * 1024 * 1024

// BRC-2 AES-GCM adds a 32-byte IV and a 16-byte authentication tag.
// Base64 contains only ASCII and has no characters escaped by JSON.
const encryptionBytes = 32 + 16
const envelopeBytes = stringifyBRC100({ encryptedMessage: '' }).length

export function encryptedBodyFits(plaintextBytes: number): boolean {
  const base64Bytes = 4 * Math.ceil((plaintextBytes + encryptionBytes) / 3)
  return envelopeBytes + base64Bytes <= MAX_MESSAGE_BODY_BYTES
}
