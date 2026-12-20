---
release:
  '@bsv/sdk': minor
---

Adds an optional synchronous crypto backend. An application registers a native secp256k1, hash, HMAC, PBKDF2 or AES-256-GCM module once with `registerSyncCryptoBackend`, and the SDK uses it for ECDSA signing and verification, key derivation, ECDH, signature recovery and hashing with byte-identical results. A failing backend falls back to the TypeScript code. `@bsv/sdk/primitives/SyncCryptoConformance` checks a backend against known answers and the TypeScript implementation. With no backend registered, behavior is unchanged.

## Migration

No consumer migration is required. Applications that patch the SDK dist files for native cryptography can register a backend instead.
