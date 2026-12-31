---
release:
  '@bsv/wallet-toolbox': patch
---

Matches a single historical transaction during backup sync even when two copies use different action references and different capitalization of the same hexadecimal transaction ID. Conflicting matches stop the merge before another action or output is inserted.

## Migration

SQL and IndexedDB reuse their existing output identity indexes; no new schema migration is needed. Wallet rows, unique constraints and existing snapshot source bindings are preserved. Reconcile existing duplicates before resuming a backup.
