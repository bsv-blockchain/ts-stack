import { hash160, hash256, sha256 } from '@bsv/sdk/primitives/Hash'
import type PrivateKey from '@bsv/sdk/primitives/PrivateKey'
import { fromBase58Check, toBase58Check, toHex } from '@bsv/sdk/primitives/utils'
import { UnlockingScript } from '@bsv/sdk/script'
import type { LockingScript } from '@bsv/sdk/script'
import type Script from '@bsv/sdk/script/Script'
import type ScriptTemplate from '@bsv/sdk/script/ScriptTemplate'
import type Transaction from '@bsv/sdk/transaction/Transaction'
import {
  WOTS_RFC8391_ECDSA_SLOT_OFFSET,
  WOTS_RFC8391_TEMPLATE_BASE64,
  WOTS_RFC8391_TEMPLATE_BYTE_LENGTH,
  WOTS_RFC8391_TEMPLATE_HASH,
  WOTS_RFC8391_TEMPLATE_SHA256,
  WOTS_RFC8391_WOTS_SLOT_OFFSET
} from './WotsPlusRfc8391.artifact.js'
import {
  HASH_LENGTH,
  SIGHASH_ALL_FORKID,
  bakeTwoSlots,
  bakedScriptLength,
  canonicalChecksigSignature,
  compressedPublicKey,
  equalBytes,
  readTwoSlots,
  requireAllForkidPreimage,
  requireAllForkidSignature,
  templateLoader,
  toBytes,
  validateTwoSlotScript
} from './hybrid-ecdsa-lock.js'
import type { PrecompiledTwoSlotLock } from './hybrid-ecdsa-lock.js'
import { boundPreimage, resolveBoundSource } from './signing-context.js'
import {
  WOTS_PLUS_HASH_LENGTH,
  WOTS_PLUS_PUBLIC_KEY_LENGTH,
  WOTS_PLUS_SIGNATURE_LENGTH,
  wotsPlusVerify
} from './Rfc8391WotsPlus.js'
import type { WotsPlusBytes } from './Rfc8391WotsPlus.js'

export {
  WOTS_PLUS_ADDRESS_LENGTH,
  WOTS_PLUS_CHAIN_COUNT,
  WOTS_PLUS_HASH_LENGTH,
  WOTS_PLUS_PUBLIC_KEY_LENGTH,
  WOTS_PLUS_SIGNATURE_LENGTH,
  wotsPlusAddresses,
  wotsPlusChainEnds,
  wotsPlusKeygen,
  wotsPlusSign,
  wotsPlusVerify
} from './Rfc8391WotsPlus.js'
export type { WotsPlusBytes, WotsPlusKey, WotsPlusPosition } from './Rfc8391WotsPlus.js'

export type WotsPlusRfc8391Bytes = WotsPlusBytes

/**
 * Signs an already-hashed 32-byte transaction digest (HASH256 of the BIP-143
 * preimage) with the secp256k1 key whose HASH160 the output commits to.
 * Returns a DER signature without a sighash byte. A BRC-100 wallet can pass the
 * digest to `createSignature({ hashToDirectlySign })`.
 *
 * The signer must be deterministic. The same digest must always return the same
 * DER encoding. A fresh nonce is a different ECDSA signature and therefore a
 * second WOTS+ message, which uses up the one-time key even when the
 * transaction has not changed.
 */
export type WotsPlusRfc8391EcdsaSigner = (
  digest: Uint8Array
) => Promise<WotsPlusRfc8391Bytes> | WotsPlusRfc8391Bytes

/**
 * Signs the 32-byte `message` with the one-time WOTS+ key and returns the
 * 2,144-byte signature. `message` is SHA-256 of the exact OP_CHECKSIG
 * signature bytes (DER and sighash byte), as SPEC section 3 check 4 requires.
 */
export type WotsPlusRfc8391WotsSigner = (
  message: Uint8Array
) => Promise<WotsPlusRfc8391Bytes> | WotsPlusRfc8391Bytes

interface WotsPlusRfc8391UnlockBase {
  /** 104-byte WOTS+ public key, pubSeed || otsAddress || ltreeAddress || leaf. */
  wotsPublicKey: WotsPlusRfc8391Bytes
  signWots: WotsPlusRfc8391WotsSigner
  sourceSatoshis?: number
  lockingScript?: Script
}

export interface WotsPlusRfc8391KeyUnlockParams extends WotsPlusRfc8391UnlockBase {
  ecdsaPrivateKey: PrivateKey
}

export interface WotsPlusRfc8391SignerUnlockParams extends WotsPlusRfc8391UnlockBase {
  /** 33-byte compressed secp256k1 public key. */
  ecdsaPublicKey: WotsPlusRfc8391Bytes
  /**
   * Deterministic digest signer. The same 32-byte digest must always return
   * the same DER bytes; a fresh nonce is a second WOTS+ message. See
   * `WotsPlusRfc8391EcdsaSigner`.
   */
  signEcdsaDigest: WotsPlusRfc8391EcdsaSigner
}

export type WotsPlusRfc8391UnlockParams =
  WotsPlusRfc8391KeyUnlockParams | WotsPlusRfc8391SignerUnlockParams

export interface WotsPlusRfc8391UnlockingParts {
  /** OP_CHECKSIG signature: low-S DER followed by the sighash byte. */
  ecdsaSignature: WotsPlusRfc8391Bytes
  /** 33-byte compressed secp256k1 public key. */
  ecdsaPublicKey: WotsPlusRfc8391Bytes
  /** 2,144-byte WOTS+ signature over SHA-256 of `ecdsaSignature`. */
  wotsSignature: WotsPlusRfc8391Bytes
  /** 104-byte WOTS+ public key. */
  wotsPublicKey: WotsPlusRfc8391Bytes
}

// PUSHDATA2 + 2,144 | PUSHDATA1 + 104 | push <= 73 (72-byte low-S DER + flag) | push 33
const MAX_UNLOCKING_SCRIPT_LENGTH =
  3 + WOTS_PLUS_SIGNATURE_LENGTH + 2 + WOTS_PLUS_PUBLIC_KEY_LENGTH + 1 + 73 + 1 + 33
const LOCK: PrecompiledTwoSlotLock = {
  name: 'WotsPlusRfc8391',
  base64: WOTS_RFC8391_TEMPLATE_BASE64,
  byteLength: WOTS_RFC8391_TEMPLATE_BYTE_LENGTH,
  sha256: WOTS_RFC8391_TEMPLATE_SHA256,
  firstSlotOffset: WOTS_RFC8391_ECDSA_SLOT_OFFSET,
  secondSlotOffset: WOTS_RFC8391_WOTS_SLOT_OFFSET,
  firstSlotLength: HASH_LENGTH,
  secondSlotLength: WOTS_PLUS_HASH_LENGTH
}
const BAKED_SCRIPT_BYTE_LENGTH = bakedScriptLength(LOCK)
const loadTemplateBytes = templateLoader(LOCK)

/** BRC-269 V address: two-byte prefix 0x0c07, then type 0x02. */
const ADDRESS_PREFIX = [0x0c, 0x07, 0x02]
const ADDRESS_DATA_LENGTH = HASH_LENGTH + WOTS_PLUS_HASH_LENGTH

/**
 * The canonical `wots-plus-rfc8391` script template: a hybrid ECDSA + RFC 8391
 * WOTS+ (WOTSP-SHA2_256) lock, as defined in
 * https://github.com/bsv-blockchain/script-templates (templates/wots-plus-rfc8391).
 *
 * The locking script (39,619 bytes) commits to HASH160 of a compressed
 * secp256k1 public key and SHA-256 of a 104-byte WOTS+ public key. A spend
 * needs an ECDSA signature over the transaction (SIGHASH_ALL | FORKID) and a
 * WOTS+ signature over SHA-256 of that exact ECDSA signature. The script is the
 * precompiled template with the two values substituted, so no compiler runs at
 * use time.
 *
 * SPEC section 7: each output must use its own WOTS+ key, a key must never sign
 * a second message (even if the first transaction never reached the chain),
 * and the ECDSA signer must be deterministic.
 */
export class WotsPlusRfc8391 implements ScriptTemplate {
  /** Identifier of the script template in script-templates. */
  static readonly templateId = 'wots-plus-rfc8391'
  static readonly compiledTemplateByteLength = WOTS_RFC8391_TEMPLATE_BYTE_LENGTH
  /** SHA-256 of the template bytes (template.hex). */
  static readonly templateSha256 = WOTS_RFC8391_TEMPLATE_SHA256
  /** HASH256 of a locking script with both values removed (SPEC section 2.3). */
  static readonly templateHash = WOTS_RFC8391_TEMPLATE_HASH
  static readonly lockingScriptByteLength = BAKED_SCRIPT_BYTE_LENGTH
  static readonly maxUnlockingScriptLength = MAX_UNLOCKING_SCRIPT_LENGTH
  static readonly sighashType = SIGHASH_ALL_FORKID

  /** SHA-256 of a 104-byte WOTS+ public key: the `wotsHash` that `lock` takes. */
  static wotsPublicKeyHash(wotsPublicKey: WotsPlusRfc8391Bytes): number[] {
    return sha256(toBytes(wotsPublicKey, 'WOTS+ public key', WOTS_PLUS_PUBLIC_KEY_LENGTH))
  }

  /**
   * The 32-byte message that the WOTS+ key signs: SHA-256 of the exact
   * OP_CHECKSIG signature bytes (DER and sighash byte).
   */
  static wotsMessage(ecdsaSignature: WotsPlusRfc8391Bytes): number[] {
    return sha256(toBytes(ecdsaSignature, 'ECDSA signature'))
  }

  /**
   * Builds the locking script synchronously (SPEC section 2.2).
   *
   * @param ecdsaPublicKeyHash HASH160 of the 33-byte compressed secp256k1 public key (20 bytes).
   * @param wotsPublicKeyHash SHA-256 of the 104-byte WOTS+ public key (32 bytes).
   */
  lock(
    ecdsaPublicKeyHash: WotsPlusRfc8391Bytes,
    wotsPublicKeyHash: WotsPlusRfc8391Bytes
  ): LockingScript {
    const ecdsaHash = toBytes(ecdsaPublicKeyHash, 'ECDSA public key hash', HASH_LENGTH)
    const wotsHash = toBytes(wotsPublicKeyHash, 'WOTS+ public key hash', WOTS_PLUS_HASH_LENGTH)
    return bakeTwoSlots(LOCK, loadTemplateBytes(), ecdsaHash, wotsHash)
  }

  /** The BRC-269 V address (type 0x02) of the two commitments. */
  static toAddress(
    ecdsaPublicKeyHash: WotsPlusRfc8391Bytes,
    wotsPublicKeyHash: WotsPlusRfc8391Bytes
  ): string {
    const ecdsaHash = toBytes(ecdsaPublicKeyHash, 'ECDSA public key hash', HASH_LENGTH)
    const wotsHash = toBytes(wotsPublicKeyHash, 'WOTS+ public key hash', WOTS_PLUS_HASH_LENGTH)
    return toBase58Check([...ecdsaHash, ...wotsHash], ADDRESS_PREFIX)
  }

  /** Reads the two commitments from a BRC-269 V address of type 0x02. Throws otherwise. */
  static fromAddress(address: string): {
    ecdsaPublicKeyHash: number[]
    wotsPublicKeyHash: number[]
  } {
    const { prefix, data } = fromBase58Check(address, undefined, ADDRESS_PREFIX.length) as {
      prefix: number[]
      data: number[]
    }
    if (!equalBytes(prefix, ADDRESS_PREFIX) || data.length !== ADDRESS_DATA_LENGTH) {
      throw new Error('Not a BRC-269 address of type 0x02')
    }
    return {
      ecdsaPublicKeyHash: data.slice(0, HASH_LENGTH),
      wotsPublicKeyHash: data.slice(HASH_LENGTH)
    }
  }

  /**
   * Reads the two commitments from a locking script of this template.
   * Throws if the script is not this template.
   */
  static decode(lockingScript: Script): {
    ecdsaPublicKeyHash: number[]
    wotsPublicKeyHash: number[]
  } {
    const [ecdsaPublicKeyHash, wotsPublicKeyHash] = readTwoSlots(
      LOCK,
      validateLockingScript(lockingScript)
    )
    return { ecdsaPublicKeyHash, wotsPublicKeyHash }
  }

  /** True if `lockingScript` is this template with any two commitments. */
  static isWotsPlusRfc8391(lockingScript: Script): boolean {
    try {
      validateLockingScript(lockingScript)
      return true
    } catch {
      return false
    }
  }

  /**
   * Assembles the unlocking script from finished signatures (SPEC section 5).
   * It checks every length, requires the ECDSA signature's last byte to be 0x41
   * (SIGHASH_ALL | FORKID), checks the WOTS+ signature over SHA-256 of
   * `ecdsaSignature`, and pushes the same bytes that the WOTS+ check used.
   */
  static unlockingScript(parts: WotsPlusRfc8391UnlockingParts): UnlockingScript {
    const ecdsaSignature = toBytes(parts.ecdsaSignature, 'ECDSA signature')
    if (ecdsaSignature.length < 9 || ecdsaSignature.length > 73) {
      throw new Error('ECDSA signature must be 9 to 73 bytes with its sighash byte')
    }
    requireAllForkidSignature(ecdsaSignature)
    const ecdsaPublicKey = compressedPublicKey(parts.ecdsaPublicKey)
    const wotsPublicKey = toBytes(
      parts.wotsPublicKey,
      'WOTS+ public key',
      WOTS_PLUS_PUBLIC_KEY_LENGTH
    )
    const wotsSignature = toBytes(
      parts.wotsSignature,
      'WOTS+ signature',
      WOTS_PLUS_SIGNATURE_LENGTH
    )
    if (!wotsPlusVerify(sha256(ecdsaSignature), wotsSignature, wotsPublicKey)) {
      throw new Error('WOTS+ signature does not verify over SHA-256 of the ECDSA signature')
    }
    return new UnlockingScript()
      .writeBin(wotsSignature)
      .writeBin(wotsPublicKey)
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
   * unlocking script must push, and whose SHA-256 the WOTS+ key must sign:
   * low-S DER followed by the SIGHASH_ALL | FORKID byte. Throws if the signature does not verify
   * for `ecdsaPublicKey`, so a bad signer result never reaches the WOTS+ key.
   */
  static ecdsaChecksigSignature(
    derSignature: WotsPlusRfc8391Bytes,
    preimage: WotsPlusRfc8391Bytes,
    ecdsaPublicKey: WotsPlusRfc8391Bytes
  ): number[] {
    const preimageBytes = toBytes(preimage, 'sighash preimage')
    requireAllForkidPreimage(preimageBytes)
    return canonicalChecksigSignature(
      toBytes(derSignature, 'ECDSA signature'),
      hash256(preimageBytes),
      compressedPublicKey(ecdsaPublicKey)
    )
  }

  /**
   * Returns an unlocker for one input.
   *
   * `sign` verifies the ECDSA signature before it calls `signWots`, so a
   * signer fault cannot spend the one-time key on bad bytes. One unlocker calls
   * `signWots` for one transaction digest only: a repeat call for the same
   * digest returns the first result, and a call for a different digest throws.
   * Persist the WOTS+ message before you broadcast; this guard lasts only for
   * the life of the unlocker.
   */
  unlock(params: WotsPlusRfc8391UnlockParams): {
    sign: (tx: Transaction, inputIndex: number) => Promise<UnlockingScript>
    estimateLength: () => Promise<number>
  } {
    const wotsPublicKey = toBytes(
      params.wotsPublicKey,
      'WOTS+ public key',
      WOTS_PLUS_PUBLIC_KEY_LENGTH
    )
    if ('ecdsaPrivateKey' in params) {
      const privateKey = params.ecdsaPrivateKey
      const ecdsaPublicKey = privateKey.toPublicKey().encode(true) as number[]
      // PrivateKey.sign applies SHA-256 once more, so SHA-256(preimage) in
      // gives the HASH256(preimage) digest that OP_CHECKSIG uses.
      return this.unlockWith(
        params,
        wotsPublicKey,
        ecdsaPublicKey,
        async preimage => privateKey.sign(sha256(preimage)).toDER() as number[]
      )
    }
    const signDigest = params.signEcdsaDigest
    return this.unlockWith(
      params,
      wotsPublicKey,
      compressedPublicKey(params.ecdsaPublicKey),
      async preimage => await signDigest(Uint8Array.from(hash256(preimage)))
    )
  }

  private unlockWith(
    params: WotsPlusRfc8391UnlockBase,
    wotsPublicKey: number[],
    ecdsaPublicKey: number[],
    signPreimage: (preimage: number[]) => Promise<WotsPlusRfc8391Bytes>
  ): {
    sign: (tx: Transaction, inputIndex: number) => Promise<UnlockingScript>
    estimateLength: () => Promise<number>
  } {
    let boundDigest: string | undefined
    let result: Promise<UnlockingScript> | undefined
    let wotsInvoked = false

    const build = async (digest: number[], preimage: number[]): Promise<UnlockingScript> => {
      const der = toBytes(await signPreimage(preimage), 'ECDSA signature')
      const ecdsaSignature = canonicalChecksigSignature(der, digest, ecdsaPublicKey)
      // From here on the one-time key is possibly used, so the binding stays.
      wotsInvoked = true
      const wotsSignature = await params.signWots(
        Uint8Array.from(WotsPlusRfc8391.wotsMessage(ecdsaSignature))
      )
      return WotsPlusRfc8391.unlockingScript({
        ecdsaSignature,
        ecdsaPublicKey,
        wotsSignature,
        wotsPublicKey
      })
    }

    return {
      sign: async (tx: Transaction, inputIndex: number) => {
        const source = resolveBoundSource(
          tx,
          inputIndex,
          params.sourceSatoshis,
          params.lockingScript
        )
        const { ecdsaPublicKeyHash, wotsPublicKeyHash } = WotsPlusRfc8391.decode(
          source.lockingScript
        )
        if (!equalBytes(hash160(ecdsaPublicKey), ecdsaPublicKeyHash)) {
          throw new Error('ECDSA public key does not match the locking script commitment')
        }
        if (!equalBytes(sha256(wotsPublicKey), wotsPublicKeyHash)) {
          throw new Error('WOTS+ public key does not match the locking script commitment')
        }
        const preimage = boundPreimage(tx, inputIndex, source, SIGHASH_ALL_FORKID)
        const digest = hash256(preimage)
        const digestHex = toHex(digest)
        if (boundDigest !== undefined && boundDigest !== digestHex) {
          throw new Error(
            'This WOTS+ key is already bound to a different transaction; a second signature would break one-time security'
          )
        }
        if (result === undefined) {
          boundDigest = digestHex
          const attempt = build(digest, preimage)
          result = attempt
          // A failure before the WOTS+ signer ran leaves the key unused, so
          // the unlocker may try again, also for a different transaction.
          attempt.catch(() => {
            if (!wotsInvoked && result === attempt) {
              boundDigest = undefined
              result = undefined
            }
          })
        }
        return await result
      },
      estimateLength: async () => MAX_UNLOCKING_SCRIPT_LENGTH
    }
  }
}

function validateLockingScript(lockingScript: Script): Uint8Array {
  return validateTwoSlotScript(LOCK, loadTemplateBytes(), lockingScript)
}
