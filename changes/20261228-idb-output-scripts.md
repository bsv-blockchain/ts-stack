---
release:
  '@bsv/wallet-toolbox': patch
---

Fixes IndexedDB output listings that omitted requested locking scripts on received basket outputs. Wallets can read and spend those outputs without importing them again.

## Migration

No consumer migration is required.
