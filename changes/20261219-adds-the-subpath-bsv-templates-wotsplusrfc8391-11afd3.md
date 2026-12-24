---
release:
  '@bsv/templates': minor
---

Adds the subpath @bsv/templates/WotsPlusRfc8391.ts: WotsPlusRfc8391, the canonical wots-plus-rfc8391 script template from bsv-blockchain/script-templates (hybrid ECDSA + RFC 8391 WOTS+, WOTSP-SHA2_256). The 39,619-byte lock commits to HASH160 of a compressed secp256k1 public key and SHA-256 of a 104-byte WOTS+ public key; a spend needs an ECDSA signature (SIGHASH_ALL | FORKID) and a WOTS+ signature over SHA-256 of that exact ECDSA signature. The bytes equal the template's template.hex (SHA-256 4abc163a…1747), and the package passes every conformance vector of the template, including the interpreter spends and the BRC-269 type 0x02 addresses. The subpath also exports the RFC 8391 WOTS+ key generation, signing and verification. PostQuantumWallet is unchanged and marked deprecated for new outputs.

## Migration

No consumer migration is required: additive only. Existing exports, subpaths and locking scripts, including PostQuantumWallet, are unchanged. New outputs should use WotsPlusRfc8391.
