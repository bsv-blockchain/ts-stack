---
release:
  '@bsv/message-box-client': minor
  '@bsv/wallet-toolbox': patch
---

PeerPay can check a recipient inbox before funding and exchange payment notices with wallets using either derivation layout. Relay fees, payment reloads and acknowledgements stay on the selected route. Use listIncomingPaymentsPage to read one authenticated relay page without settling payments or authorizing relay spend. Zero-budget sends and quotes block relay payments even on older SDKs. A legacy storage switch repairs a stale backup only if the provider can atomically verify the prior selection.

## Migration

No consumer migration is required. Use preflightPayment before funding and retain its returned host for delivery and recovery. Reopen both stores after an interrupted primary switch. Custom providers need `compareAndSetActive` for automatic repair of a stale selection.
