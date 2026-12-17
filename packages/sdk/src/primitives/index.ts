import * as ECDSA from './ECDSA.js'
import * as Hash from './Hash.js'
import * as Utils from './utils.js'

export { default as BigNumber } from './BigNumber.js'
export { default as Curve } from './Curve.js'
export { default as Point } from './Point.js'
export { default as PublicKey } from './PublicKey.js'
export { default as Signature } from './Signature.js'
export { default as PrivateKey, KeyShares } from './PrivateKey.js'
export { default as SymmetricKey } from './SymmetricKey.js'
export { ECDSA, Hash, Utils } // NOSONAR -- direct namespace re-exports fail the Metro consumer gate.
export { default as Random } from './Random.js'
export { default as TransactionSignature, type SignatureHashCache } from './TransactionSignature.js'
export { default as Polynomial, MAX_SHAMIR_SHARES, PointInFiniteField } from './Polynomial.js'
export { default as Schnorr } from './Schnorr.js'
export { default as Secp256r1 } from './Secp256r1.js'
export * from './AsyncCryptoBackend.js'
export {
  SYNC_CRYPTO_OPERATIONS,
  registerSyncCryptoBackend,
  runWithoutSyncCryptoBackend,
  unregisterSyncCryptoBackend,
  withSyncCryptoBackend,
  type IncrementalHash,
  type SyncCryptoBackend,
  type SyncCryptoFallbackEvent,
  type SyncCryptoOperation,
  type SyncCryptoRegistrationOptions,
  type SyncHashAlgorithm
} from './SyncCryptoBackend.js'
export { syncCryptoBackendFromNodeCrypto, type NodeCryptoLike } from './SyncCryptoNodeAdapter.js'
