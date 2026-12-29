---
release:
  '@bsv/wallet-toolbox': patch
---

Keeps completed wallet actions visible as completed when a newer copy of the same transaction lacks the local proof. A mismatched local proof link stops synchronization before the checkpoint advances.

## Migration

No consumer migration is required.
