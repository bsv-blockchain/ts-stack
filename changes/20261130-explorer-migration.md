---
release:
  '@bsv/sdk': minor
  '@bsv/wallet-toolbox': minor
  '@bsv/overlay': minor
  '@bsv/overlay-express': minor
  '@bsv/fund-wallet': patch
  'create-bsv-app': patch
---

Use BSVA ChainTracks and Broadcaster for default verification, fees, and broadcast. Wallet Toolbox adds exact-outpoint reconciliation and repairs stale wallet proofs during spending, listing, and recovery. Overlay and funding tools use configured evidence and transaction receipts. Background review reuses validated evidence and records unresolved spend checks. Overlay proof maintenance retries missing proofs without deleting admission records.

## Migration

Retain input transactions or BEEF for broadcast and funding. Wallets can query participating Teranode operators for the status of known outputs. AuthFetch authenticates the operator and delegates approval of a quoted BRC-105 fee to the client’s BRC-100 wallet. Operators can set independent prices. The paired SDK can retry an authenticated status service failure once with the original payment. Reconcile unanswered submissions before issuing another paid query. Configure a historical coverage source for features that need address discovery. Existing explorer and legacy ARC adapters remain available through deprecated configuration. Use an independent proof source and operator-authorized outpoint connections for unattended work. Apply the reversible Knex indexes for scheduled proof recovery before starting the new overlay service. Set an independent callback token and remove legacy ARC credentials. Explicit eviction remains available to operators. See the explorer migration guide for provider coverage and fallback behavior.
