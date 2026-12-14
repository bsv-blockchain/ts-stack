---
release:
  '@bsv/sdk': minor
  '@bsv/wallet-toolbox': minor
  '@bsv/ecpm-permission-module': minor
  '@bsv/message-box-client': minor
  '@bsv/payment-express-middleware': minor
---

Wallet hosts can review exact action costs, journal signing, grant scoped session access and verify account revisions. Storage preserves interrupted submissions and synchronization checkpoints. PeerPay and authenticated HTTP clients can recover original payments with opt-in receipts and order lookup.

## Migration

Existing wire calls remain supported. Use a compatible SDK for reviewed actions. Configure durable journals and a read-only authenticated order lookup before enabling HTTP recovery. Enable peer receipts only with participating wallets. Reconcile uncertain submissions before authorizing another action. No schema migration is required.
