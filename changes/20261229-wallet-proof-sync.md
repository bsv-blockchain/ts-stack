---
release:
  '@bsv/wallet-toolbox': patch
---

Keeps completed wallet actions visible as completed when a newer copy of the same transaction lacks the local proof. When older actions share a transaction ID, sync uses the matching original reference and rejects ambiguous records or conflicting outputs before advancing the page. An unavailable backup can be retried without disconnecting a working primary.

## Migration

No consumer migration is required.
