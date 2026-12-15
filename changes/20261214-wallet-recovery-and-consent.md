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

Existing wire calls remain supported. Hosts and applications can see these stricter results:

- A standing spending authorization has no expiry. A grant with a nonzero `expiry` is rejected, for a single or a grouped spending approval. Omit `expiry` or use a one-time payment approval.
- A permission `requestID` is an opaque, single-use identifier. Do not parse it or reuse it for a later prompt.
- `signAction` through the permissions manager signs only caller inputs that declared an `unlockingScriptLength` in `createAction`. The supplied unlocking script cannot exceed that length.
- A device with a saved UMP checkpoint accepts only a verified successor of that revision. Supply `readPredecessor` when the overlay omits the parent transactions of a mined renewal.
- Recoverable PeerPay needs a wallet that returns the complete source chain up to each proof for a deferred action. A partial preview is refused before signing.
- A new action cannot name a `sendWith` transaction that already waits in another queued broadcast group. If detected before storage, the action stays an unsigned draft. Abort it by reference or let the monitor expire it. If another writer claims the group after this check, the new signed member stays in `nosend` until handoff. Reconcile its status before cancellation. Never issue a replacement while submission is uncertain.

Use a compatible SDK for reviewed actions. Configure durable journals and a read-only authenticated order lookup before enabling HTTP recovery. Enable peer receipts only with participating wallets. Reconcile uncertain submissions before authorizing another action. No schema migration is required.
