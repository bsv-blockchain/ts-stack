---
release:
  '@bsv/wallet-toolbox': minor
---

Adds a transaction dispute signal so that a wallet application can warn its user when the network rejects a transaction. The Monitor `onTransactionDisputed` callback fires once, after the durable write, when the monitor records a terminal rejection from an Arcade status event or from its status poll. It carries the reason (`doubleSpend`, `missingInputs`, `invalid`, or `ancestorFailed`), the ARC status code, and the competing transaction ids. `doubleSpend` is reported only when the evidence shows that another transaction spent an input; an orphan or missing input rejection is `missingInputs`. `Wallet.listTransactionDisputes` returns the same data from storage after a restart, newest first. A rejection that the broadcast call itself returns still arrives through `onTransactionBroadcasted` or `WERR_REVIEW_ACTIONS`. Arcade SSE status events now keep `competingTxs`, and the monitor stores them with the rejected request.

A dispute is not final. The double spend review of the monitor, or a later valid proof, can restore the transaction. No callback withdraws a dispute: the transaction leaves `Wallet.listTransactionDisputes`, and `onTransactionProven` fires for its txid when a proof arrives.

## Migration

No consumer migration is required. `onTransactionStatusChanged` keeps its behavior. To warn users of a double spend, pass `onTransactionDisputed` in the Monitor options, and call `Wallet.listTransactionDisputes` at startup. Clear a warning on `onTransactionProven`, or when the query no longer lists the txid.
