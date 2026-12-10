---
release:
  '@bsv/wallet-toolbox': minor
---

Adds a transaction dispute signal so that a wallet application can warn its user when the network rejects a transaction. The Monitor `onTransactionDisputed` callback fires once when the monitor records a terminal rejection from an Arcade status event or from its status poll. It carries the reason (`doubleSpend`, `invalid`, or `ancestorFailed`), the ARC status code, and the competing transaction ids. `Wallet.listTransactionDisputes` returns the same data from storage after a restart. A rejection that the broadcast call itself returns still arrives through `onTransactionBroadcasted` or `WERR_REVIEW_ACTIONS`. Arcade SSE status events now keep `competingTxs`, and the monitor stores them with the rejected request.

## Migration

No consumer migration is required. `onTransactionStatusChanged` keeps its behavior. To warn users of a double spend, pass `onTransactionDisputed` in the Monitor options, and call `Wallet.listTransactionDisputes` at startup.
