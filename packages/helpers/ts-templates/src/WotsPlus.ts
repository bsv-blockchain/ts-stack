import { sha256 } from '@bsv/sdk/primitives/Hash'
import { toArray } from '@bsv/sdk/primitives/utils'

/**
 * WOTS+ (Winternitz One-Time Signature) with the parameters that the Runar
 * `verifyWOTS` builtin checks on chain: w = 16, n = 32 (SHA-256), 64 message
 * chains and 3 checksum chains.
 *
 * The chain function is the RFC 8391 tweakable hash in the simplified Runar
 * form: F(pubSeed, chain, step, X) = SHA-256(pubSeed || byte(chain) || byte(step) || X).
 *
 * A WOTS+ key is safe for ONE message only. Two signatures from the same key
 * over different messages let anyone forge signatures over further messages.
 *
 * `pubSeed` does not separate WOTS+ keys. It is published in the public key and
 * only tweaks the hash chains. Secret chain starts are SHA-256(seed || uint32be(i))
 * and do not include `pubSeed`, so the same `seed` with another `pubSeed` is
 * still that one key. Use a new `seed` for every output.
 */

export type WotsPlusBytes = string | number[] | Uint8Array

const W = 16
const N = 32
const LEN1 = 64
const LEN2 = 3
const LEN = LEN1 + LEN2

/** Number of hash chains (64 message digits and 3 checksum digits). */
export const WOTS_PLUS_CHAIN_COUNT = LEN
/** Signature length in bytes: 67 chains of 32 bytes. */
export const WOTS_PLUS_SIGNATURE_LENGTH = LEN * N
/** Public key length in bytes: pubSeed (32) || pkRoot (32). */
export const WOTS_PLUS_PUBLIC_KEY_LENGTH = 2 * N

/**
 * Returns the 64-byte WOTS+ public key, pubSeed || pkRoot.
 *
 * The 67 secret chain starts are SHA-256(seed || uint32be(i)), as in the Runar
 * reference implementation. `seed` is secret. `pubSeed` is published as the
 * first half of the public key. `pubSeed` does not separate WOTS+ keys: it is
 * not part of those secret starts, so a different public seed does not make a
 * new one-time key.
 */
export function wotsPlusPublicKey(seed: WotsPlusBytes, pubSeed: WotsPlusBytes): number[] {
  const secretSeed = wotsPlusBytes(seed, 'WOTS+ seed', N)
  const publicSeed = wotsPlusBytes(pubSeed, 'WOTS+ public seed', N)
  const endpoints: number[] = []
  for (let i = 0; i < LEN; i++) {
    endpoints.push(...chain(secretElement(secretSeed, i), 0, W - 1, publicSeed, i))
  }
  return [...publicSeed, ...sha256(endpoints)]
}

/**
 * Signs `message` with the WOTS+ key that `seed` and `pubSeed` define.
 * Returns the 2,144-byte signature. The message is hashed with SHA-256 first.
 *
 * Call this once per `seed`. The caller must record the message before it calls
 * this function and must refuse any other message for the same seed. Another
 * `pubSeed` does not make a new key.
 */
export function wotsPlusSign(
  message: WotsPlusBytes,
  seed: WotsPlusBytes,
  pubSeed: WotsPlusBytes
): number[] {
  const secretSeed = wotsPlusBytes(seed, 'WOTS+ seed', N)
  const publicSeed = wotsPlusBytes(pubSeed, 'WOTS+ public seed', N)
  const digits = messageDigits(wotsPlusBytes(message, 'WOTS+ message'))
  const signature: number[] = []
  for (let i = 0; i < LEN; i++) {
    signature.push(...chain(secretElement(secretSeed, i), 0, digits[i]!, publicSeed, i))
  }
  return signature
}

/** Verifies a WOTS+ signature with the same rules as the on-chain check. */
export function wotsPlusVerify(
  message: WotsPlusBytes,
  signature: WotsPlusBytes,
  publicKey: WotsPlusBytes
): boolean {
  const sig = wotsPlusBytes(signature, 'WOTS+ signature')
  const pk = wotsPlusBytes(publicKey, 'WOTS+ public key')
  if (sig.length !== WOTS_PLUS_SIGNATURE_LENGTH || pk.length !== WOTS_PLUS_PUBLIC_KEY_LENGTH) {
    return false
  }
  const publicSeed = pk.slice(0, N)
  const digits = messageDigits(wotsPlusBytes(message, 'WOTS+ message'))
  const endpoints: number[] = []
  for (let i = 0; i < LEN; i++) {
    const element = sig.slice(i * N, (i + 1) * N)
    endpoints.push(...chain(element, digits[i]!, W - 1 - digits[i]!, publicSeed, i))
  }
  const root = sha256(endpoints)
  let difference = 0
  for (let i = 0; i < N; i++) difference |= root[i]! ^ pk[N + i]!
  return difference === 0
}

function wotsPlusBytes(value: WotsPlusBytes, label: string, length?: number): number[] {
  const bytes = typeof value === 'string' ? toArray(value, 'hex') : Array.from(value)
  if (bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new Error(`${label} must contain only bytes`)
  }
  if (length != null && bytes.length !== length) {
    throw new Error(`${label} must be ${length} bytes`)
  }
  return bytes
}

function secretElement(seed: number[], index: number): number[] {
  return sha256([
    ...seed,
    (index >>> 24) & 0xff,
    (index >>> 16) & 0xff,
    (index >>> 8) & 0xff,
    index & 0xff
  ])
}

function chain(
  start: number[],
  startStep: number,
  steps: number,
  pubSeed: number[],
  chainIndex: number
): number[] {
  let current = start
  for (let step = startStep; step < startStep + steps; step++) {
    current = sha256([...pubSeed, chainIndex, step, ...current])
  }
  return current
}

function messageDigits(message: number[]): number[] {
  const hash = sha256(message)
  const digits: number[] = []
  for (const byte of hash) digits.push(byte >> 4, byte & 0x0f)
  let checksum = 0
  for (const digit of digits) checksum += W - 1 - digit
  // 64 * 15 = 960 fits in three base-16 digits, most significant first.
  digits.push((checksum >> 8) & 0x0f, (checksum >> 4) & 0x0f, checksum & 0x0f)
  return digits
}
