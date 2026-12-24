import { sha256 } from '@bsv/sdk/primitives/Hash'
import {
  BigNumber,
  Curve,
  ECDSA,
  Point,
  Signature,
  TransactionSignature
} from '@bsv/sdk/primitives'
import { toArray, toHex } from '@bsv/sdk/primitives/utils'
import { LockingScript } from '@bsv/sdk/script'
import type Script from '@bsv/sdk/script/Script'

/**
 * Shared internals of the precompiled hybrid ECDSA + hash-signature locks
 * (PostQuantumWallet, SPHINCSWallet). Each lock is a Runar-compiled script with
 * two constructor slots. Each slot is an OP_0 placeholder that becomes a direct
 * push of a fixed-width commitment (20 bytes unless the lock says otherwise).
 * Not a public entry point.
 */

export type HybridLockBytes = string | number[] | Uint8Array

export const SIGHASH_ALL_FORKID =
  TransactionSignature.SIGHASH_ALL | TransactionSignature.SIGHASH_FORKID
export const HASH_LENGTH = 20

const CURVE_ORDER = new Curve().n
const HALF_CURVE_ORDER = CURVE_ORDER.ushrn(1)

/** A precompiled two-slot template: name for messages, payload and its pins. */
export interface PrecompiledTwoSlotLock {
  name: string
  base64: string
  byteLength: number
  sha256: string
  firstSlotOffset: number
  secondSlotOffset: number
  /** Width in bytes of the first commitment. Defaults to 20 (HASH160). */
  firstSlotLength?: number
  /** Width in bytes of the second commitment. Defaults to 20 (HASH160). */
  secondSlotLength?: number
}

function slotLengths(lock: PrecompiledTwoSlotLock): [number, number] {
  return [lock.firstSlotLength ?? HASH_LENGTH, lock.secondSlotLength ?? HASH_LENGTH]
}

/** Length in bytes of a locking script of this template with both slots filled. */
export function bakedScriptLength(lock: PrecompiledTwoSlotLock): number {
  const [firstLength, secondLength] = slotLengths(lock)
  return lock.byteLength + firstLength + secondLength
}

/** Byte offset of the second slot's push opcode after the first slot is baked. */
export function bakedSecondSlotOffset(lock: PrecompiledTwoSlotLock): number {
  // The first slot grows by its value length, so the second slot moves by the same amount.
  return lock.secondSlotOffset + slotLengths(lock)[0]
}

/** Decodes the payload once and checks its length, digest and slots. */
export function templateLoader(lock: PrecompiledTwoSlotLock): () => Uint8Array {
  let cached: Uint8Array | undefined
  return () => {
    if (cached !== undefined) return cached
    const bytes = Uint8Array.from(toArray(lock.base64, 'base64'))
    if (bytes.length !== lock.byteLength) {
      throw new Error(`${lock.name} artifact length mismatch: expected ${lock.byteLength}`)
    }
    if (toHex(sha256(bytes)) !== lock.sha256) {
      throw new Error(`${lock.name} artifact checksum mismatch`)
    }
    if (bytes[lock.firstSlotOffset] !== 0 || bytes[lock.secondSlotOffset] !== 0) {
      throw new Error(`${lock.name} artifact constructor slots are invalid`)
    }
    cached = bytes
    return bytes
  }
}

/** Substitutes the two commitments into the template, each as a direct push. */
export function bakeTwoSlots(
  lock: PrecompiledTwoSlotLock,
  template: Uint8Array,
  first: number[],
  second: number[]
): LockingScript {
  const [firstLength, secondLength] = slotLengths(lock)
  if (first.length !== firstLength || second.length !== secondLength) {
    throw new Error(`${lock.name} commitments must be ${firstLength} and ${secondLength} bytes`)
  }
  const output = new Uint8Array(bakedScriptLength(lock))
  let sourceOffset = 0
  let outputOffset = 0
  for (const [slotOffset, value] of [
    [lock.firstSlotOffset, first],
    [lock.secondSlotOffset, second]
  ] as const) {
    output.set(template.subarray(sourceOffset, slotOffset), outputOffset)
    outputOffset += slotOffset - sourceOffset
    output[outputOffset++] = value.length
    output.set(value, outputOffset)
    outputOffset += value.length
    sourceOffset = slotOffset + 1
  }
  output.set(template.subarray(sourceOffset), outputOffset)
  return new LockingScript([], output, undefined, false)
}

/** Checks that `lockingScript` is the template with its two commitments filled. */
export function validateTwoSlotScript(
  lock: PrecompiledTwoSlotLock,
  template: Uint8Array,
  lockingScript: Script
): Uint8Array {
  const bytes = lockingScript.toUint8Array()
  const bakedLength = bakedScriptLength(lock)
  if (bytes.length !== bakedLength) {
    throw new Error(`${lock.name} locking script must be ${bakedLength} bytes`)
  }
  const [firstLength, secondLength] = slotLengths(lock)
  const first = lock.firstSlotOffset
  const second = lock.secondSlotOffset
  const bakedSecond = bakedSecondSlotOffset(lock)
  if (
    bytes[first] !== firstLength ||
    bytes[bakedSecond] !== secondLength ||
    !equalBytes(bytes.subarray(0, first), template.subarray(0, first)) ||
    !equalBytes(
      bytes.subarray(first + 1 + firstLength, bakedSecond),
      template.subarray(first + 1, second)
    ) ||
    !equalBytes(bytes.subarray(bakedSecond + 1 + secondLength), template.subarray(second + 1))
  ) {
    throw new Error(`${lock.name} locking script structure is invalid`)
  }
  return bytes
}

/** Reads the two commitments from a validated baked script. */
export function readTwoSlots(
  lock: PrecompiledTwoSlotLock,
  bytes: Uint8Array
): [number[], number[]] {
  const [firstLength, secondLength] = slotLengths(lock)
  const first = lock.firstSlotOffset
  const bakedSecond = bakedSecondSlotOffset(lock)
  return [
    Array.from(bytes.subarray(first + 1, first + 1 + firstLength)),
    Array.from(bytes.subarray(bakedSecond + 1, bakedSecond + 1 + secondLength))
  ]
}

/** Throws unless the preimage's last four bytes are SIGHASH_ALL | FORKID. */
export function requireAllForkidPreimage(preimage: number[]): void {
  // The signature carries the SIGHASH_ALL | FORKID byte, so the preimage must
  // commit to the same scope; its last four bytes are the scope, little-endian.
  if (preimage.length < 4 || !equalBytes(preimage.slice(-4), [SIGHASH_ALL_FORKID, 0, 0, 0])) {
    throw new Error('Sighash preimage scope must be SIGHASH_ALL | FORKID')
  }
}

/**
 * Throws unless an OP_CHECKSIG signature's last byte is SIGHASH_ALL | FORKID
 * (0x41). The length check belongs to the caller.
 */
export function requireAllForkidSignature(signature: number[]): void {
  if (signature.at(-1) !== SIGHASH_ALL_FORKID) {
    throw new Error(
      `ECDSA signature sighash byte must be 0x${SIGHASH_ALL_FORKID.toString(16)} (SIGHASH_ALL | FORKID)`
    )
  }
}

/**
 * Parses a DER signature, normalizes it to low-S, verifies it against the
 * digest, and returns the OP_CHECKSIG bytes with SIGHASH_ALL | FORKID.
 */
export function canonicalChecksigSignature(
  der: number[],
  digest: number[],
  publicKey: number[]
): number[] {
  let parsed: Signature
  try {
    parsed = Signature.fromDER(der)
  } catch (error) {
    throw new Error('ECDSA signer must return a DER signature', { cause: error })
  }
  const s = parsed.s.cmp(HALF_CURVE_ORDER) > 0 ? CURVE_ORDER.sub(parsed.s) : parsed.s
  const signature = new TransactionSignature(parsed.r, s, SIGHASH_ALL_FORKID)
  if (!ECDSA.verify(new BigNumber(digest), signature, Point.fromDER(publicKey))) {
    throw new Error('ECDSA signature does not verify for the transaction digest')
  }
  return signature.toChecksigFormat()
}

export function toBytes(value: HybridLockBytes, label: string, length?: number): number[] {
  const bytes = typeof value === 'string' ? toArray(value, 'hex') : Array.from(value)
  if (bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new Error(`${label} must contain only bytes`)
  }
  if (length != null && bytes.length !== length) {
    throw new Error(`${label} must be ${length} bytes`)
  }
  return bytes
}

export function compressedPublicKey(value: HybridLockBytes): number[] {
  const bytes = toBytes(value, 'ECDSA public key', 33)
  if (bytes[0] !== 0x02 && bytes[0] !== 0x03) {
    throw new Error('ECDSA public key must use compressed secp256k1 encoding')
  }
  return bytes
}

/** Compares two byte sequences in time independent of where they differ. */
export function equalBytes(left: ArrayLike<number>, right: ArrayLike<number>): boolean {
  let difference = Number(left.length !== right.length)
  const sharedLength = Math.min(left.length, right.length)
  for (let index = 0; index < sharedLength; index++) {
    difference |= left[index]! ^ right[index]!
  }
  return difference === 0
}
