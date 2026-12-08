import { hash160, hash256, sha256 } from '@bsv/sdk/primitives/Hash'
import {
  BigNumber,
  Curve,
  ECDSA,
  Point,
  Signature,
  TransactionSignature
} from '@bsv/sdk/primitives'
import type PrivateKey from '@bsv/sdk/primitives/PrivateKey'
import { toArray, toHex } from '@bsv/sdk/primitives/utils'
import { LockingScript, UnlockingScript } from '@bsv/sdk/script'
import type Script from '@bsv/sdk/script/Script'
import type ScriptTemplate from '@bsv/sdk/script/ScriptTemplate'
import type Transaction from '@bsv/sdk/transaction/Transaction'
import {
  SPHINCS_WALLET_ECDSA_SLOT_OFFSET,
  SPHINCS_WALLET_SLHDSA_SLOT_OFFSET,
  SPHINCS_WALLET_TEMPLATE_BASE64,
  SPHINCS_WALLET_TEMPLATE_BYTE_LENGTH,
  SPHINCS_WALLET_TEMPLATE_SHA256
} from './SPHINCSWallet.artifact.js'
import { boundPreimage, resolveBoundSource } from './signing-context.js'
import { SLH_SHA2_128s, slhKeygen, slhSign, slhVerify } from './SlhDsa.js'

export type SPHINCSWalletBytes = string | number[] | Uint8Array

/** SLH-DSA-SHA2-128s security parameter n, in bytes. */
export const SLHDSA_N = SLH_SHA2_128s.n
/** SLH-DSA-SHA2-128s public key length: PK.seed (16) || PK.root (16). */
export const SLHDSA_PUBLIC_KEY_LENGTH = 2 * SLHDSA_N
/** SLH-DSA-SHA2-128s secret key length: SK.seed || SK.prf || PK.seed || PK.root. */
export const SLHDSA_SECRET_KEY_LENGTH = 4 * SLHDSA_N
/** SLH-DSA-SHA2-128s signature length in bytes (FIPS 205 Table 2). */
export const SLHDSA_SIGNATURE_LENGTH = 7856

/**
 * Derives an SLH-DSA-SHA2-128s key pair from three secret 16-byte seeds:
 * SK.seed, SK.prf and PK.seed (FIPS 205 Algorithm 18). PK.seed is published
 * as the first half of the public key. This computes the top XMSS tree, so it
 * runs about 290,000 SHA-256 operations.
 */
export function slhDsaKeyPair(
  skSeed: SPHINCSWalletBytes,
  skPrf: SPHINCSWalletBytes,
  pkSeed: SPHINCSWalletBytes
): { secretKey: number[]; publicKey: number[] } {
  const seed = Uint8Array.from([
    ...toBytes(skSeed, 'SK.seed', SLHDSA_N),
    ...toBytes(skPrf, 'SK.prf', SLHDSA_N),
    ...toBytes(pkSeed, 'PK.seed', SLHDSA_N)
  ])
  const { sk, pk } = slhKeygen(SLH_SHA2_128s, seed)
  return { secretKey: Array.from(sk), publicKey: Array.from(pk) }
}

/**
 * Signs `message` with the FIPS 205 internal interface (slh_sign_internal,
 * deterministic: opt_rand = PK.seed). Returns the 7,856-byte signature. The
 * message is signed as given, with no context prefix, because that is what the
 * on-chain verifier checks. One key can sign many messages.
 */
export function slhDsaSign(message: SPHINCSWalletBytes, secretKey: SPHINCSWalletBytes): number[] {
  const sk = toBytes(secretKey, 'SLH-DSA secret key', SLHDSA_SECRET_KEY_LENGTH)
  return Array.from(
    slhSign(SLH_SHA2_128s, Uint8Array.from(toBytes(message, 'message')), Uint8Array.from(sk))
  )
}

/** Verifies an SLH-DSA-SHA2-128s signature with the FIPS 205 internal interface. */
export function slhDsaVerify(
  message: SPHINCSWalletBytes,
  signature: SPHINCSWalletBytes,
  publicKey: SPHINCSWalletBytes
): boolean {
  return slhVerify(
    SLH_SHA2_128s,
    Uint8Array.from(toBytes(message, 'message')),
    Uint8Array.from(toBytes(signature, 'SLH-DSA signature')),
    Uint8Array.from(toBytes(publicKey, 'SLH-DSA public key'))
  )
}

/**
 * Signs an already-hashed 32-byte transaction digest (HASH256 of the BIP-143
 * preimage) with the secp256k1 key whose HASH160 the output commits to.
 * Returns a DER signature without a sighash byte. A BRC-100 wallet can pass the
 * digest to `createSignature({ hashToDirectlySign })`.
 */
export type SPHINCSWalletEcdsaSigner = (
  digest: Uint8Array
) => Promise<SPHINCSWalletBytes> | SPHINCSWalletBytes

/**
 * Signs `message` (the exact OP_CHECKSIG signature bytes, sighash byte
 * included) with the SLH-DSA key. Returns the 7,856-byte signature.
 * `slhDsaSign` is a complete implementation.
 */
export type SPHINCSWalletSlhDsaSigner = (
  message: Uint8Array
) => Promise<SPHINCSWalletBytes> | SPHINCSWalletBytes

interface SPHINCSWalletUnlockBase {
  /** 32-byte SLH-DSA public key, PK.seed || PK.root. */
  slhDsaPublicKey: SPHINCSWalletBytes
  signSlhDsa: SPHINCSWalletSlhDsaSigner
  sourceSatoshis?: number
  lockingScript?: Script
}

export interface SPHINCSWalletKeyUnlockParams extends SPHINCSWalletUnlockBase {
  ecdsaPrivateKey: PrivateKey
}

export interface SPHINCSWalletSignerUnlockParams extends SPHINCSWalletUnlockBase {
  /** 33-byte compressed secp256k1 public key. */
  ecdsaPublicKey: SPHINCSWalletBytes
  signEcdsaDigest: SPHINCSWalletEcdsaSigner
}

export type SPHINCSWalletUnlockParams =
  SPHINCSWalletKeyUnlockParams | SPHINCSWalletSignerUnlockParams

export interface SPHINCSWalletUnlockingParts {
  /** OP_CHECKSIG signature: low-S DER followed by the sighash byte. */
  ecdsaSignature: SPHINCSWalletBytes
  /** 33-byte compressed secp256k1 public key. */
  ecdsaPublicKey: SPHINCSWalletBytes
  /** 7,856-byte SLH-DSA signature over `ecdsaSignature`. */
  slhDsaSignature: SPHINCSWalletBytes
  /** 32-byte SLH-DSA public key. */
  slhDsaPublicKey: SPHINCSWalletBytes
}

const SIGHASH_ALL_FORKID = TransactionSignature.SIGHASH_ALL | TransactionSignature.SIGHASH_FORKID
const HASH_LENGTH = 20
const BAKED_SCRIPT_BYTE_LENGTH = SPHINCS_WALLET_TEMPLATE_BYTE_LENGTH + 2 * HASH_LENGTH
// The first slot grows by 20 bytes, so the second slot moves by the same amount.
const BAKED_SLHDSA_SLOT_OFFSET = SPHINCS_WALLET_SLHDSA_SLOT_OFFSET + HASH_LENGTH
// PUSHDATA2 + 7,856 | push 32 | push <= 73 (72-byte low-S DER + flag) | push 33
const MAX_UNLOCKING_SCRIPT_LENGTH =
  3 + SLHDSA_SIGNATURE_LENGTH + 1 + SLHDSA_PUBLIC_KEY_LENGTH + 1 + 73 + 1 + 33
const CURVE_ORDER = new Curve().n
const HALF_CURVE_ORDER = CURVE_ORDER.ushrn(1)

let templateBytes: Uint8Array | undefined

/**
 * Hybrid ECDSA + SLH-DSA-SHA2-128s output from the Runar SPHINCSWallet contract.
 *
 * The locking script commits to HASH160 of a compressed secp256k1 public key
 * and HASH160 of a 32-byte SLH-DSA public key. A spend needs an ECDSA
 * signature over the transaction and an SLH-DSA signature over that exact
 * ECDSA signature. The script is the precompiled contract with the two hashes
 * substituted, so no compiler runs at use time.
 *
 * SLH-DSA (FIPS 205, formerly SPHINCS+) is stateless: one key can sign many
 * spends. The cost is size: the locking script is 188,631 bytes and the
 * unlocking script is at most 8,000 bytes. The on-chain verifier checks the
 * FIPS 205 internal interface, so signers that add a context prefix do not
 * produce valid signatures for it.
 */
export class SPHINCSWallet implements ScriptTemplate {
  static readonly compiledTemplateByteLength = SPHINCS_WALLET_TEMPLATE_BYTE_LENGTH
  static readonly lockingScriptByteLength = BAKED_SCRIPT_BYTE_LENGTH
  static readonly maxUnlockingScriptLength = MAX_UNLOCKING_SCRIPT_LENGTH
  static readonly sighashType = SIGHASH_ALL_FORKID

  /** HASH160 of a 32-byte SLH-DSA public key, as `lock` takes it. */
  static slhDsaPublicKeyHash(slhDsaPublicKey: SPHINCSWalletBytes): number[] {
    return hash160(toBytes(slhDsaPublicKey, 'SLH-DSA public key', SLHDSA_PUBLIC_KEY_LENGTH))
  }

  /**
   * Builds the locking script synchronously.
   *
   * @param ecdsaPublicKeyHash HASH160 of the 33-byte compressed secp256k1 public key.
   * @param slhDsaPublicKeyHash HASH160 of the 32-byte SLH-DSA public key.
   */
  lock(
    ecdsaPublicKeyHash: SPHINCSWalletBytes,
    slhDsaPublicKeyHash: SPHINCSWalletBytes
  ): LockingScript {
    const ecdsaHash = toBytes(ecdsaPublicKeyHash, 'ECDSA public key hash', HASH_LENGTH)
    const slhHash = toBytes(slhDsaPublicKeyHash, 'SLH-DSA public key hash', HASH_LENGTH)
    const template = loadTemplateBytes()
    const output = new Uint8Array(BAKED_SCRIPT_BYTE_LENGTH)
    let sourceOffset = 0
    let outputOffset = 0
    for (const [slotOffset, value] of [
      [SPHINCS_WALLET_ECDSA_SLOT_OFFSET, ecdsaHash],
      [SPHINCS_WALLET_SLHDSA_SLOT_OFFSET, slhHash]
    ] as const) {
      output.set(template.subarray(sourceOffset, slotOffset), outputOffset)
      outputOffset += slotOffset - sourceOffset
      output[outputOffset++] = HASH_LENGTH
      output.set(value, outputOffset)
      outputOffset += HASH_LENGTH
      sourceOffset = slotOffset + 1
    }
    output.set(template.subarray(sourceOffset), outputOffset)
    return new LockingScript([], output, undefined, false)
  }

  /**
   * Reads the two commitments from a locking script of this template.
   * Throws if the script is not this template.
   */
  static decode(lockingScript: Script): {
    ecdsaPublicKeyHash: number[]
    slhDsaPublicKeyHash: number[]
  } {
    const bytes = validateLockingScript(lockingScript)
    return {
      ecdsaPublicKeyHash: Array.from(
        bytes.subarray(SPHINCS_WALLET_ECDSA_SLOT_OFFSET + 1, SPHINCS_WALLET_ECDSA_SLOT_OFFSET + 21)
      ),
      slhDsaPublicKeyHash: Array.from(
        bytes.subarray(BAKED_SLHDSA_SLOT_OFFSET + 1, BAKED_SLHDSA_SLOT_OFFSET + 21)
      )
    }
  }

  /** True if `lockingScript` is this template with any two commitments. */
  static isSPHINCSWallet(lockingScript: Script): boolean {
    try {
      validateLockingScript(lockingScript)
      return true
    } catch {
      return false
    }
  }

  /**
   * Assembles the unlocking script from finished signatures. It checks every
   * length, checks the SLH-DSA signature over `ecdsaSignature`, and pushes the
   * same bytes that the SLH-DSA check used.
   */
  static unlockingScript(parts: SPHINCSWalletUnlockingParts): UnlockingScript {
    const ecdsaSignature = toBytes(parts.ecdsaSignature, 'ECDSA signature')
    if (ecdsaSignature.length < 9 || ecdsaSignature.length > 73) {
      throw new Error('ECDSA signature must be 9 to 73 bytes with its sighash byte')
    }
    const ecdsaPublicKey = compressedPublicKey(parts.ecdsaPublicKey)
    const slhDsaPublicKey = toBytes(
      parts.slhDsaPublicKey,
      'SLH-DSA public key',
      SLHDSA_PUBLIC_KEY_LENGTH
    )
    const slhDsaSignature = toBytes(
      parts.slhDsaSignature,
      'SLH-DSA signature',
      SLHDSA_SIGNATURE_LENGTH
    )
    if (!slhDsaVerify(ecdsaSignature, slhDsaSignature, slhDsaPublicKey)) {
      throw new Error('SLH-DSA signature does not verify over the ECDSA signature')
    }
    return new UnlockingScript()
      .writeBin(slhDsaSignature)
      .writeBin(slhDsaPublicKey)
      .writeBin(ecdsaSignature)
      .writeBin(ecdsaPublicKey)
  }

  /**
   * The BIP-143 preimage that the ECDSA signature commits to, for callers that
   * sign one input at a time. The scope is SIGHASH_ALL | FORKID and the
   * subscript is the whole locking script. Its HASH256 is the digest to sign.
   */
  static sighashPreimage(
    tx: Transaction,
    inputIndex: number,
    sourceSatoshis?: number,
    lockingScript?: Script
  ): number[] {
    const source = resolveBoundSource(tx, inputIndex, sourceSatoshis, lockingScript)
    validateLockingScript(source.lockingScript)
    return boundPreimage(tx, inputIndex, source, SIGHASH_ALL_FORKID)
  }

  /**
   * Turns a DER signature over HASH256(`preimage`) into the bytes that the
   * SLH-DSA key must sign and the unlocking script must push: low-S DER
   * followed by the SIGHASH_ALL | FORKID byte. Throws if the signature does not
   * verify for `ecdsaPublicKey`.
   */
  static ecdsaChecksigSignature(
    derSignature: SPHINCSWalletBytes,
    preimage: SPHINCSWalletBytes,
    ecdsaPublicKey: SPHINCSWalletBytes
  ): number[] {
    const preimageBytes = toBytes(preimage, 'sighash preimage')
    // The signature carries the SIGHASH_ALL | FORKID byte, so the preimage must
    // commit to the same scope; its last four bytes are the scope, little-endian.
    if (
      preimageBytes.length < 4 ||
      !equalBytes(preimageBytes.slice(-4), [SIGHASH_ALL_FORKID, 0, 0, 0])
    ) {
      throw new Error('Sighash preimage scope must be SIGHASH_ALL | FORKID')
    }
    return canonicalChecksigSignature(
      toBytes(derSignature, 'ECDSA signature'),
      hash256(preimageBytes),
      compressedPublicKey(ecdsaPublicKey)
    )
  }

  /**
   * Returns an unlocker for one input.
   *
   * `sign` checks both public keys against the locking script, verifies the
   * ECDSA signature, and only then calls `signSlhDsa`. SLH-DSA is stateless,
   * so the unlocker may sign again for a different transaction.
   */
  unlock(params: SPHINCSWalletUnlockParams): {
    sign: (tx: Transaction, inputIndex: number) => Promise<UnlockingScript>
    estimateLength: () => Promise<number>
  } {
    const slhDsaPublicKey = toBytes(
      params.slhDsaPublicKey,
      'SLH-DSA public key',
      SLHDSA_PUBLIC_KEY_LENGTH
    )
    let ecdsaPublicKey: number[]
    let signPreimage: (preimage: number[]) => Promise<SPHINCSWalletBytes>
    if ('ecdsaPrivateKey' in params) {
      const privateKey = params.ecdsaPrivateKey
      ecdsaPublicKey = privateKey.toPublicKey().encode(true) as number[]
      // PrivateKey.sign applies SHA-256 once more, so SHA-256(preimage) in
      // gives the HASH256(preimage) digest that OP_CHECKSIG uses.
      signPreimage = async preimage => privateKey.sign(sha256(preimage)).toDER() as number[]
    } else {
      const signDigest = params.signEcdsaDigest
      ecdsaPublicKey = compressedPublicKey(params.ecdsaPublicKey)
      signPreimage = async preimage => await signDigest(Uint8Array.from(hash256(preimage)))
    }

    return {
      sign: async (tx: Transaction, inputIndex: number) => {
        const source = resolveBoundSource(
          tx,
          inputIndex,
          params.sourceSatoshis,
          params.lockingScript
        )
        const commitments = SPHINCSWallet.decode(source.lockingScript)
        if (!equalBytes(hash160(ecdsaPublicKey), commitments.ecdsaPublicKeyHash)) {
          throw new Error('ECDSA public key does not match the locking script commitment')
        }
        if (!equalBytes(hash160(slhDsaPublicKey), commitments.slhDsaPublicKeyHash)) {
          throw new Error('SLH-DSA public key does not match the locking script commitment')
        }
        const preimage = boundPreimage(tx, inputIndex, source, SIGHASH_ALL_FORKID)
        const digest = hash256(preimage)
        const der = toBytes(await signPreimage(preimage), 'ECDSA signature')
        const ecdsaSignature = canonicalChecksigSignature(der, digest, ecdsaPublicKey)
        const slhDsaSignature = await params.signSlhDsa(Uint8Array.from(ecdsaSignature))
        return SPHINCSWallet.unlockingScript({
          ecdsaSignature,
          ecdsaPublicKey,
          slhDsaSignature,
          slhDsaPublicKey
        })
      },
      estimateLength: async () => MAX_UNLOCKING_SCRIPT_LENGTH
    }
  }
}

/**
 * Parses a DER signature, normalizes it to low-S, verifies it against the
 * digest, and returns the OP_CHECKSIG bytes with SIGHASH_ALL | FORKID.
 */
function canonicalChecksigSignature(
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

function toBytes(value: SPHINCSWalletBytes, label: string, length?: number): number[] {
  const bytes = typeof value === 'string' ? toArray(value, 'hex') : Array.from(value)
  if (bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new Error(`${label} must contain only bytes`)
  }
  if (length != null && bytes.length !== length) {
    throw new Error(`${label} must be ${length} bytes`)
  }
  return bytes
}

function compressedPublicKey(value: SPHINCSWalletBytes): number[] {
  const bytes = toBytes(value, 'ECDSA public key', 33)
  if (bytes[0] !== 0x02 && bytes[0] !== 0x03) {
    throw new Error('ECDSA public key must use compressed secp256k1 encoding')
  }
  return bytes
}

function loadTemplateBytes(): Uint8Array {
  if (templateBytes !== undefined) return templateBytes
  const bytes = Uint8Array.from(toArray(SPHINCS_WALLET_TEMPLATE_BASE64, 'base64'))
  if (bytes.length !== SPHINCS_WALLET_TEMPLATE_BYTE_LENGTH) {
    throw new Error(
      `SPHINCSWallet artifact length mismatch: expected ${SPHINCS_WALLET_TEMPLATE_BYTE_LENGTH}`
    )
  }
  if (toHex(sha256(bytes)) !== SPHINCS_WALLET_TEMPLATE_SHA256) {
    throw new Error('SPHINCSWallet artifact checksum mismatch')
  }
  if (
    bytes[SPHINCS_WALLET_ECDSA_SLOT_OFFSET] !== 0 ||
    bytes[SPHINCS_WALLET_SLHDSA_SLOT_OFFSET] !== 0
  ) {
    throw new Error('SPHINCSWallet artifact constructor slots are invalid')
  }
  templateBytes = bytes
  return bytes
}

function validateLockingScript(lockingScript: Script): Uint8Array {
  const bytes = lockingScript.toUint8Array()
  if (bytes.length !== BAKED_SCRIPT_BYTE_LENGTH) {
    throw new Error(`SPHINCSWallet locking script must be ${BAKED_SCRIPT_BYTE_LENGTH} bytes`)
  }
  const template = loadTemplateBytes()
  if (
    bytes[SPHINCS_WALLET_ECDSA_SLOT_OFFSET] !== HASH_LENGTH ||
    bytes[BAKED_SLHDSA_SLOT_OFFSET] !== HASH_LENGTH ||
    !equalBytes(
      bytes.subarray(0, SPHINCS_WALLET_ECDSA_SLOT_OFFSET),
      template.subarray(0, SPHINCS_WALLET_ECDSA_SLOT_OFFSET)
    ) ||
    !equalBytes(
      bytes.subarray(SPHINCS_WALLET_ECDSA_SLOT_OFFSET + 21, BAKED_SLHDSA_SLOT_OFFSET),
      template.subarray(SPHINCS_WALLET_ECDSA_SLOT_OFFSET + 1, SPHINCS_WALLET_SLHDSA_SLOT_OFFSET)
    ) ||
    !equalBytes(
      bytes.subarray(BAKED_SLHDSA_SLOT_OFFSET + 21),
      template.subarray(SPHINCS_WALLET_SLHDSA_SLOT_OFFSET + 1)
    )
  ) {
    throw new Error('SPHINCSWallet locking script structure is invalid')
  }
  return bytes
}

function equalBytes(left: ArrayLike<number>, right: ArrayLike<number>): boolean {
  let difference = Number(left.length !== right.length)
  const sharedLength = Math.min(left.length, right.length)
  for (let index = 0; index < sharedLength; index++) {
    difference |= left[index]! ^ right[index]!
  }
  return difference === 0
}
