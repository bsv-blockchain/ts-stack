---
release:
  '@bsv/wallet-toolbox': patch
---

Matches a single historical transaction during backup sync even when two copies use different action references and different capitalization of the same hexadecimal transaction ID. Conflicting matches stop the merge before another action or output is inserted.

## Migration

Run the ordinary SQL provider migration to add the covering output identity index. Wallet rows and unique constraints are preserved. IndexedDB needs no schema update. Reconcile existing duplicates before resuming a backup.
