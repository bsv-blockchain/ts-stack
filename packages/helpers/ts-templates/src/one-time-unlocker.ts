import { hash160, hash256, sha256 } from '@bsv/sdk/primitives/Hash'
import type PrivateKey from '@bsv/sdk/primitives/PrivateKey'
import { toHex } from '@bsv/sdk/primitives/utils'
import type { UnlockingScript } from '@bsv/sdk/script'
import type Script from '@bsv/sdk/script/Script'
import type Transaction from '@bsv/sdk/transaction/Transaction'
import {
  SIGHASH_ALL_FORKID,
  canonicalChecksigSignature,
  compressedPublicKey,
  equalBytes,
  toBytes
} from './hybrid-ecdsa-lock.js'
import type { HybridLockBytes } from './hybrid-ecdsa-lock.js'
import { boundPreimage, resolveBoundSource } from './signing-context.js'

/**
 * The one-time unlocker shared by the hybrid ECDSA + WOTS+ locks
 * (PostQuantumWallet, WotsPlusRfc8391). Not a public entry point.
 */

/** The ECDSA half of an unlock: a private key, or a public key and a digest signer. */
export type HybridEcdsaParams =
  | { ecdsaPrivateKey: PrivateKey }
  | {
      ecdsaPublicKey: HybridLockBytes
      signEcdsaDigest: (digest: Uint8Array) => Promise<HybridLockBytes> | HybridLockBytes
    }

export interface OneTimeUnlockerSpec {
  sourceSatoshis?: number
  lockingScript?: Script
  /** Largest unlocking script the template can produce. */
  maxUnlockingScriptLength: number
  /** Throws unless the source locking script commits to these keys. */
  checkCommitments: (lockingScript: Script, ecdsaPublicKey: number[]) => void
  /**
   * Signs with the one-time key and assembles the unlocking script. It runs
   * only after the ECDSA signature verified, and from its start the one-time
   * key counts as used.
   */
  finish: (ecdsaSignature: number[], ecdsaPublicKey: number[]) => Promise<UnlockingScript>
}

export interface OneTimeUnlocker {
  sign: (tx: Transaction, inputIndex: number) => Promise<UnlockingScript>
  estimateLength: () => Promise<number>
}

/**
 * Returns an unlocker that signs one transaction digest only. A repeat call
 * for the same digest returns the first result, and a call for a different
 * digest throws. A failure before `finish` runs leaves the key unused, so the
 * unlocker may try again, also for a different transaction.
 */
export function oneTimeUnlocker(
  ecdsa: HybridEcdsaParams,
  spec: OneTimeUnlockerSpec
): OneTimeUnlocker {
  const { ecdsaPublicKey, signPreimage } = ecdsaSigner(ecdsa)
  let boundDigest: string | undefined
  let result: Promise<UnlockingScript> | undefined
  let oneTimeKeyInvoked = false

  const build = async (digest: number[], preimage: number[]): Promise<UnlockingScript> => {
    const der = toBytes(await signPreimage(preimage), 'ECDSA signature')
    const ecdsaSignature = canonicalChecksigSignature(der, digest, ecdsaPublicKey)
    // From here on the one-time key is possibly used, so the binding stays.
    oneTimeKeyInvoked = true
    return await spec.finish(ecdsaSignature, ecdsaPublicKey)
  }

  return {
    sign: async (tx: Transaction, inputIndex: number) => {
      const source = resolveBoundSource(tx, inputIndex, spec.sourceSatoshis, spec.lockingScript)
      spec.checkCommitments(source.lockingScript, ecdsaPublicKey)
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
        attempt.catch(() => {
          if (!oneTimeKeyInvoked && result === attempt) {
            boundDigest = undefined
            result = undefined
          }
        })
      }
      return await result
    },
    estimateLength: async () => spec.maxUnlockingScriptLength
  }
}

function ecdsaSigner(ecdsa: HybridEcdsaParams): {
  ecdsaPublicKey: number[]
  signPreimage: (preimage: number[]) => Promise<HybridLockBytes>
} {
  if ('ecdsaPrivateKey' in ecdsa) {
    const privateKey = ecdsa.ecdsaPrivateKey
    return {
      ecdsaPublicKey: privateKey.toPublicKey().encode(true) as number[],
      // PrivateKey.sign applies SHA-256 once more, so SHA-256(preimage) in
      // gives the HASH256(preimage) digest that OP_CHECKSIG uses.
      signPreimage: async preimage => privateKey.sign(sha256(preimage)).toDER() as number[]
    }
  }
  const signDigest = ecdsa.signEcdsaDigest
  return {
    ecdsaPublicKey: compressedPublicKey(ecdsa.ecdsaPublicKey),
    signPreimage: async preimage => await signDigest(Uint8Array.from(hash256(preimage)))
  }
}

/** What a hybrid ECDSA + WOTS+ template gives `hybridWotsUnlocker`. */
export interface HybridWotsTemplate {
  wotsPublicKeyLength: number
  maxUnlockingScriptLength: number
  decode: (lockingScript: Script) => { ecdsaPublicKeyHash: number[]; wotsPublicKeyHash: number[] }
  /** The commitment `lock` takes for a WOTS+ public key. */
  wotsPublicKeyHash: (wotsPublicKey: number[]) => number[]
  /** The message the WOTS+ key signs for an OP_CHECKSIG signature. */
  wotsMessage: (ecdsaSignature: number[]) => number[]
  unlockingScript: (parts: {
    ecdsaSignature: number[]
    ecdsaPublicKey: number[]
    wotsSignature: HybridLockBytes
    wotsPublicKey: number[]
  }) => UnlockingScript
}

/** The unlock parameters that every hybrid ECDSA + WOTS+ template takes. */
export type HybridWotsUnlockParams = HybridEcdsaParams & {
  wotsPublicKey: HybridLockBytes
  signWots: (message: Uint8Array) => Promise<HybridLockBytes> | HybridLockBytes
  sourceSatoshis?: number
  lockingScript?: Script
}

/**
 * The one-time unlocker of a hybrid ECDSA + WOTS+ template: it checks both
 * commitments, verifies the ECDSA signature, then calls `signWots` once.
 */
export function hybridWotsUnlocker(
  params: HybridWotsUnlockParams,
  template: HybridWotsTemplate
): OneTimeUnlocker {
  const wotsPublicKey = toBytes(
    params.wotsPublicKey,
    'WOTS+ public key',
    template.wotsPublicKeyLength
  )
  return oneTimeUnlocker(params, {
    sourceSatoshis: params.sourceSatoshis,
    lockingScript: params.lockingScript,
    maxUnlockingScriptLength: template.maxUnlockingScriptLength,
    checkCommitments: (lockingScript, ecdsaPublicKey) => {
      const { ecdsaPublicKeyHash, wotsPublicKeyHash } = template.decode(lockingScript)
      if (!equalBytes(hash160(ecdsaPublicKey), ecdsaPublicKeyHash)) {
        throw new Error('ECDSA public key does not match the locking script commitment')
      }
      if (!equalBytes(template.wotsPublicKeyHash(wotsPublicKey), wotsPublicKeyHash)) {
        throw new Error('WOTS+ public key does not match the locking script commitment')
      }
    },
    finish: async (ecdsaSignature, ecdsaPublicKey) => {
      const wotsSignature = await params.signWots(
        Uint8Array.from(template.wotsMessage(ecdsaSignature))
      )
      return template.unlockingScript({
        ecdsaSignature,
        ecdsaPublicKey,
        wotsSignature,
        wotsPublicKey
      })
    }
  })
}
