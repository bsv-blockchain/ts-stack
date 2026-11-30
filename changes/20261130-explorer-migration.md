---
release:
  '@bsv/sdk': minor
  '@bsv/wallet-toolbox': minor
  '@bsv/overlay-express': patch
  '@bsv/fund-wallet': patch
  'create-bsv-app': patch
---

Use BSVA ChainTracks and Broadcaster for default verification, fees, and broadcast. Wallet Toolbox adds exact-outpoint reconciliation and repairs stale wallet proofs during spending, listing, and recovery. Overlay and funding tools use configured evidence and transaction receipts.

## Migration

Retain input transactions or BEEF for broadcast and funding. Configure an outpoint operator for spend reconciliation and recovery, and an explicit historical coverage source where needed. Existing explorer and legacy ARC adapters remain available through deprecated configuration. See the explorer migration guide for provider coverage and fallback behavior.
