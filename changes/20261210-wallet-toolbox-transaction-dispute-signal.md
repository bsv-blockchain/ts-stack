---
release:
  '@bsv/wallet-toolbox': minor
---

Adds a transaction dispute signal so that a wallet application can warn its user when the network rejects a transaction. The Monitor `onTransactionDisputed` callback fires, after the durable write, when the monitor records a terminal rejection from an Arcade status event or from its status poll. It carries the reason (`doubleSpend`, `missingInputs`, `invalid`, or `ancestorFailed`), the ARC status code, and the competing transaction ids. `doubleSpend` is reported only when the evidence shows that another transaction spent an input; an orphan or missing input rejection is `missingInputs`. `Wallet.listTransactionDisputes` returns the same data from storage after a restart, in pages of at most 100 failed actions, most recently created first; a `limit` or `offset` out of range is an error. It lists rejections by the network only: a transaction that the wallet itself declared invalid, for example for a proof that never arrived, is not a dispute, and neither is a transaction that failed only because of such a parent. A rejection that the broadcast call itself returns still arrives through `onTransactionBroadcasted` or `WERR_REVIEW_ACTIONS`, and the query lists it with the evidence that the broadcast service returned. Arcade SSE status events now keep `competingTxs`, and the monitor stores them with the rejected request.

The code that decides a terminal verdict writes one dispute record into the request history, in the same write: the Arcade status event, the status poll, the broadcast call, and the cascade to pending descendants. The callback and the query return that record. For a request with no record, which is one that a version without records wrote, the query rebuilds the dispute from the older history notes.

A dispute is not final. The monitor reviews a double spend, and a later valid proof can restore the transaction. No callback withdraws a dispute: the transaction leaves `Wallet.listTransactionDisputes` while the review runs, and `onTransactionProven` fires for its txid when a proof arrives. If the review finds no proof, `onTransactionDisputed` fires again with the original rejection.

## Migration

No consumer migration is required. `onTransactionStatusChanged` keeps its behavior. To warn users of a double spend, pass `onTransactionDisputed` in the Monitor options, and call `Wallet.listTransactionDisputes` at startup for each page up to `totalFailedActions`. Clear a warning on `onTransactionProven`, and show it again if `onTransactionDisputed` fires again for the txid.
