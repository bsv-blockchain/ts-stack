---
release:
  '@bsv/wallet-toolbox': patch
---

Matches a single historical transaction during backup sync even when two copies use different action references and different capitalization of the same hexadecimal transaction ID. Conflicting matches stop the merge before another action or output is inserted.

## Migration

No schema or API migration is required. Reconcile any existing duplicates before resuming a backup.
