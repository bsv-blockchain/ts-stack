---
release:
  '@bsv/message-box-client': minor
  '@bsv/wallet-toolbox': patch
---

PeerPay can check a recipient inbox before funding and exchange payment notices with wallets using either derivation layout. Relay fees, payment reloads and acknowledgements stay on the selected route. Use listIncomingPaymentsPage to read one authenticated relay page without settling payments or authorizing relay spend. Legacy storage switches verify the persisted primary on each provider before reporting success.

## Migration

No consumer migration is required. Use preflightPayment before funding and retain its returned host for delivery and recovery. Reopen both stores after an interrupted primary switch.
