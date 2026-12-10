---
release:
  "@bsv/templates": minor
---
Adds the subpath @bsv/templates/PostQuantumWallet.ts: a hybrid ECDSA + WOTS+ locking script from the Runar PostQuantumWallet contract, stored precompiled so that lock() runs synchronously and no compiler runs at use time. The lock commits to HASH160 of a compressed secp256k1 public key and HASH160 of a 64-byte WOTS+ public key. A spend needs an ECDSA signature over the transaction (SIGHASH_ALL | FORKID) and a one-time WOTS+ signature (w = 16, n = 32, 2,144 bytes) over those exact signature bytes, so a quantum attacker who recovers the ECDSA key cannot change the transaction. unlock() accepts a private key or an external digest signer, verifies the ECDSA signature before the WOTS+ signer runs, and gives the WOTS+ signer one transaction digest only. sighashPreimage, ecdsaChecksigSignature and unlockingScript build the same spend one input at a time. The subpath also exports wotsPlusPublicKey, wotsPlusSign and wotsPlusVerify. Locking scripts are byte-identical to the Runar compiler output at the pinned commit. The root entry and every existing export are unchanged; there is no new runtime dependency.

## Migration

No consumer migration is required: additive only. Existing exports, subpaths, peer ranges and wire formats are unchanged. PostQuantumWallet is published on its own subpath (import { PostQuantumWallet } from '@bsv/templates/PostQuantumWallet.ts') so that root-entry consumers do not bundle it.
