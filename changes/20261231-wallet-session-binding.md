---
release:
  '@bsv/sdk': minor
---

Adds optional provider-negotiated wallet sessions so applications can keep consequential operations on the profile and network the user reviewed. Sessions capture a concrete profile wallet, retain normal permissions, and refuse stale dispatch without falling back to an unbound wallet. A bounded provider registry and HTTP, direct browser, and React Native transport support are included.

## Migration

No migration is required for ordinary BRC-100 calls or existing wallet implementations. Applications may explicitly request `WalletClient.bindSession` and handle unsupported providers before starting a consequential operation. Wallet providers adopting the extension must bind the captured permission layer through its concrete wallet dispatch.
