---
release:
  '@bsv/wallet-toolbox': minor
---

Review exact costs before granting or renewing saved access. Cancel a pending
prompt by ID. Select a named IndexedDB database, reject malformed sync receipts,
check external inputs at the reservation limit and load certificate fields in
batches. Monitors can require validated ancestor proofs for scheduled payments.

## Migration

No consumer migration is required. Keep existing IndexedDB names and storage
endpoints. Use the optional review callbacks together and reconcile a pending
reference before another attempt. Enable requireProvenAncestors only on a
compatible monitor with the waiting-send task active.
