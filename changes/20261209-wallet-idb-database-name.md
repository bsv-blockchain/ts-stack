---
release:
  '@bsv/wallet-toolbox': minor
---

Allow browser wallets to choose a separate IndexedDB database name while
keeping the existing per-chain default. Custom packed storage retains its
separate layout namespace.

## Migration

No consumer migration is required. To separate an existing wallet, migrate its
IndexedDB data before changing `dbName`; a new name otherwise opens an empty
wallet.
