---
release:
  '@bsv/templates': minor
---

Adds the subpath @bsv/templates/SPHINCSWallet.ts: a hybrid ECDSA + SLH-DSA-SHA2-128s locking script from the Runar SPHINCSWallet contract, stored precompiled so that lock() runs synchronously and no compiler runs at use time. The lock commits to HASH160 of a compressed secp256k1 public key and HASH160 of a 32-byte SLH-DSA public key. A spend needs an ECDSA signature over the transaction (SIGHASH_ALL | FORKID) and an SLH-DSA signature (FIPS 205 internal interface, 7,856 bytes) over those exact signature bytes. SLH-DSA is stateless, so one key can sign many spends. The lock is 188,631 bytes and an unlock is at most 8,000 bytes. unlock() accepts a private key or an external digest signer and verifies the ECDSA signature before the SLH-DSA signer runs. The subpath also exports slhDsaKeyPair, slhDsaSign and slhDsaVerify, ported from the Runar reference implementation onto @bsv/sdk hashes. Locking scripts are byte-identical to the Runar compiler output at the pinned commit. The root entry and every existing export are unchanged; there is no new runtime dependency.

## Migration

No consumer migration is required: additive only. Existing exports, subpaths, peer ranges and wire formats are unchanged. SPHINCSWallet is published on its own subpath (import { SPHINCSWallet } from '@bsv/templates/SPHINCSWallet.ts') so that root-entry consumers do not bundle its 188 KB script.
