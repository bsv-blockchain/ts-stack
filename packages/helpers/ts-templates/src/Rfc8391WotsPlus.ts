import { sha256 } from '@bsv/sdk/primitives/Hash'
import { toArray } from '@bsv/sdk/primitives/utils'

/**
 * RFC 8391 WOTS+ with parameter set WOTSP-SHA2_256 (n = 32, w = 16, len = 67),
 * as the `wots-plus-rfc8391` script template verifies it on chain. This is a
 * port of the template's reference code (Runar `wots-plus.ts`, MIT) onto the
 * `@bsv/sdk` SHA-256, so it runs in browsers and React Native.
 *
 *   PRF(SEED, ADRS) = SHA-256(toByte(3, 32) || SEED || ADRS)
 *   F(KEY, M)       = SHA-256(toByte(0, 32) || KEY || M)
 *   H(KEY, M)       = SHA-256(toByte(1, 32) || KEY || M)
 *
 * The 104-byte public key is pubSeed (32) || otsAddress (20) || ltreeAddress (20)
 * || leaf (32), where leaf is the XMSS L-tree root over the 67 chain ends.
 * Secret chain starts follow xmss-reference and NIST SP 800-208:
 *
 *   sk_i = SHA-256(toByte(4, 32) || skSeed || pubSeed || ADRS with chain address i)
 *
 * so two keys with the same `skSeed` but another `pubSeed` or address differ.
 *
 * A WOTS+ key is safe for ONE message only. Two signatures from the same key
 * over different messages let anyone forge signatures over further messages.
 */

export type WotsPlusBytes = string | number[] | Uint8Array

const N = 32
const W = 16
const LEN1 = 64
const LEN2 = 3
const LEN = LEN1 + LEN2
const ADDRESS_LENGTH = 20

/** Number of hash chains (64 message digits and 3 checksum digits). */
export const WOTS_PLUS_CHAIN_COUNT = LEN
/** Signature length in bytes: 67 chains of 32 bytes. */
export const WOTS_PLUS_SIGNATURE_LENGTH = LEN * N
/** Length in bytes of each of the two address prefixes in the public key. */
export const WOTS_PLUS_ADDRESS_LENGTH = ADDRESS_LENGTH
/** Public key length in bytes: pubSeed || otsAddress || ltreeAddress || leaf. */
export const WOTS_PLUS_PUBLIC_KEY_LENGTH = N + 2 * ADDRESS_LENGTH + N
/** Length in bytes of the message a WOTS+ key signs, of its seeds and of its leaf. */
export const WOTS_PLUS_HASH_LENGTH = N

/** Where a WOTS+ key sits in an XMSS tree. Keys outside a tree use all zeros. */
export interface WotsPlusPosition {
  /** OTS / leaf index, 0 to 2^32 - 1. Default 0. */
  index?: number
  /** XMSS layer, 0 to 2^32 - 1. Default 0. */
  layer?: number
  /** XMSS tree, 0 to 2^64 - 1. Default 0. */
  tree?: bigint | number
}

/** The secret and public parts of one WOTS+ key. */
export interface WotsPlusKey {
  skSeed: number[]
  pubSeed: number[]
  otsAddress: number[]
  ltreeAddress: number[]
  /** The 104-byte public key. */
  publicKey: number[]
}

/**
 * The OTS (type 0) and L-tree (type 1) address prefixes of a key: the first
 * five big-endian 32-bit words of RFC 8391 ADRS (layer, tree as two words,
 * type, index).
 */
export function wotsPlusAddresses(position: WotsPlusPosition = {}): {
  otsAddress: number[]
  ltreeAddress: number[]
} {
  const index = position.index ?? 0
  const layer = position.layer ?? 0
  const tree = BigInt(position.tree ?? 0)
  requireUint32(index, 'index')
  requireUint32(layer, 'layer')
  if (tree < 0n || tree >= 1n << 64n) throw new Error('WOTS+ tree must fit in 64 bits')
  const prefix = (type: number): number[] => [
    ...uint32(layer),
    ...uint32(Number(tree >> 32n)),
    ...uint32(Number(tree & 0xffffffffn)),
    ...uint32(type),
    ...uint32(index)
  ]
  return { otsAddress: prefix(0), ltreeAddress: prefix(1) }
}

/**
 * Derives the WOTS+ key for `skSeed` and `pubSeed` at `position`. Both seeds are
 * 32 bytes. `skSeed` is secret; `pubSeed` is published in the public key.
 * A key that is not from an XMSS tree should keep the default position.
 */
export function wotsPlusKeygen(
  skSeed: WotsPlusBytes,
  pubSeed: WotsPlusBytes,
  position: WotsPlusPosition = {}
): WotsPlusKey {
  const secretSeed = wotsPlusBytes(skSeed, 'WOTS+ skSeed', N)
  const publicSeed = wotsPlusBytes(pubSeed, 'WOTS+ pubSeed', N)
  const { otsAddress, ltreeAddress } = wotsPlusAddresses(position)
  const ends: number[][] = []
  for (let i = 0; i < LEN; i++) {
    const start = secretChainStart(secretSeed, publicSeed, otsAddress, i)
    ends.push(chain(start, 0, W - 1, publicSeed, otsAddress, i))
  }
  const leaf = ltree(ends, publicSeed, ltreeAddress)
  return {
    skSeed: secretSeed,
    pubSeed: publicSeed,
    otsAddress,
    ltreeAddress,
    publicKey: [...publicSeed, ...otsAddress, ...ltreeAddress, ...leaf]
  }
}

/**
 * Signs a 32-byte `digest` with `key`. Returns the 2,144-byte signature.
 *
 * ONE-TIME: call this for one digest per key, ever. The caller must record the
 * digest before it releases the signature and must refuse any other digest for
 * the same key.
 */
export function wotsPlusSign(
  digest: WotsPlusBytes,
  key: Pick<WotsPlusKey, 'skSeed' | 'pubSeed' | 'otsAddress'>
): number[] {
  const secretSeed = wotsPlusBytes(key.skSeed, 'WOTS+ skSeed', N)
  const publicSeed = wotsPlusBytes(key.pubSeed, 'WOTS+ pubSeed', N)
  const otsAddress = wotsPlusBytes(key.otsAddress, 'WOTS+ otsAddress', ADDRESS_LENGTH)
  const digits = messageDigits(wotsPlusBytes(digest, 'WOTS+ digest', N))
  const signature: number[] = []
  for (let i = 0; i < LEN; i++) {
    const start = secretChainStart(secretSeed, publicSeed, otsAddress, i)
    signature.push(...chain(start, 0, digits[i]!, publicSeed, otsAddress, i))
  }
  return signature
}

/**
 * Verifies a WOTS+ signature over a 32-byte digest under a 104-byte public key,
 * with the same rules as the on-chain check (SPEC section 4.4). Returns false
 * for any wrong length.
 */
export function wotsPlusVerify(
  digest: WotsPlusBytes,
  signature: WotsPlusBytes,
  publicKey: WotsPlusBytes
): boolean {
  const message = wotsPlusBytes(digest, 'WOTS+ digest')
  const sig = wotsPlusBytes(signature, 'WOTS+ signature')
  const pk = wotsPlusBytes(publicKey, 'WOTS+ public key')
  if (
    message.length !== N ||
    sig.length !== WOTS_PLUS_SIGNATURE_LENGTH ||
    pk.length !== WOTS_PLUS_PUBLIC_KEY_LENGTH
  ) {
    return false
  }
  const publicSeed = pk.slice(0, N)
  const otsAddress = pk.slice(N, N + ADDRESS_LENGTH)
  const ltreeAddress = pk.slice(N + ADDRESS_LENGTH, N + 2 * ADDRESS_LENGTH)
  const leaf = pk.slice(N + 2 * ADDRESS_LENGTH)
  const digits = messageDigits(message)
  const ends: number[][] = []
  for (let i = 0; i < LEN; i++) {
    const element = sig.slice(i * N, (i + 1) * N)
    ends.push(chain(element, digits[i]!, W - 1 - digits[i]!, publicSeed, otsAddress, i))
  }
  const root = ltree(ends, publicSeed, ltreeAddress)
  let difference = 0
  for (let i = 0; i < N; i++) difference |= root[i]! ^ leaf[i]!
  return difference === 0
}

/** The 67 chain ends (RFC 8391 WOTS_genPK), for conformance checks. */
export function wotsPlusChainEnds(
  key: Pick<WotsPlusKey, 'skSeed' | 'pubSeed' | 'otsAddress'>
): number[] {
  const secretSeed = wotsPlusBytes(key.skSeed, 'WOTS+ skSeed', N)
  const publicSeed = wotsPlusBytes(key.pubSeed, 'WOTS+ pubSeed', N)
  const otsAddress = wotsPlusBytes(key.otsAddress, 'WOTS+ otsAddress', ADDRESS_LENGTH)
  const ends: number[] = []
  for (let i = 0; i < LEN; i++) {
    const start = secretChainStart(secretSeed, publicSeed, otsAddress, i)
    ends.push(...chain(start, 0, W - 1, publicSeed, otsAddress, i))
  }
  return ends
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

function requireUint32(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(`WOTS+ ${label} must be in [0, 2^32)`)
  }
}

function uint32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

/** toByte(x, 32) for the small domain constants 0 to 4. */
function domain(x: number): number[] {
  return [...Array.from({ length: 31 }, () => 0), x]
}

const F_DOMAIN = domain(0)
const H_DOMAIN = domain(1)
const PRF_DOMAIN = domain(3)
const SK_DOMAIN = domain(4)

/** A full 32-byte ADRS: the 20-byte prefix and words 5, 6 and 7. */
function adrs(prefix: number[], word5: number, word6: number, word7: number): number[] {
  return [...prefix, ...uint32(word5), ...uint32(word6), ...uint32(word7)]
}

function prf(seed: number[], address: number[]): number[] {
  return sha256([...PRF_DOMAIN, ...seed, ...address])
}

function secretChainStart(
  skSeed: number[],
  pubSeed: number[],
  otsAddress: number[],
  chainIndex: number
): number[] {
  return sha256([...SK_DOMAIN, ...skSeed, ...pubSeed, ...adrs(otsAddress, chainIndex, 0, 0)])
}

/** RFC 8391 Algorithm 2: `steps` applications of F from step `start`. */
function chain(
  x: number[],
  start: number,
  steps: number,
  pubSeed: number[],
  otsAddress: number[],
  chainIndex: number
): number[] {
  let current = x
  for (let k = start; k < start + steps; k++) {
    const key = prf(pubSeed, adrs(otsAddress, chainIndex, k, 0))
    const mask = prf(pubSeed, adrs(otsAddress, chainIndex, k, 1))
    current = sha256([...F_DOMAIN, ...key, ...xor(current, mask)])
  }
  return current
}

/** RFC 8391 Algorithm 8: the L-tree root over the 67 chain ends. */
function ltree(ends: number[][], pubSeed: number[], ltreeAddress: number[]): number[] {
  let nodes = ends
  let height = 0
  while (nodes.length > 1) {
    const next: number[][] = []
    for (let i = 0; i + 1 < nodes.length; i += 2) {
      const index = i / 2
      const key = prf(pubSeed, adrs(ltreeAddress, height, index, 0))
      const mask1 = prf(pubSeed, adrs(ltreeAddress, height, index, 1))
      const mask2 = prf(pubSeed, adrs(ltreeAddress, height, index, 2))
      next.push(
        sha256([...H_DOMAIN, ...key, ...xor(nodes[i]!, mask1), ...xor(nodes[i + 1]!, mask2)])
      )
    }
    if (nodes.length % 2 === 1) next.push(nodes.at(-1)!)
    nodes = next
    height++
  }
  return nodes[0]!
}

function xor(a: number[], b: number[]): number[] {
  return a.map((byte, i) => byte ^ b[i]!)
}

/** RFC 8391 base_w of the 32-byte message, then the 3-digit checksum. */
function messageDigits(message: number[]): number[] {
  const digits: number[] = []
  for (const byte of message) digits.push(byte >> 4, byte & 0x0f)
  let checksum = 0
  for (const digit of digits) checksum += W - 1 - digit
  // 64 * 15 = 960 fits in three base-16 digits, most significant first.
  digits.push((checksum >> 8) & 0x0f, (checksum >> 4) & 0x0f, checksum & 0x0f)
  return digits
}
