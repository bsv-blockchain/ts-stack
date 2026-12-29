---
release:
  '@bsv/wallet-toolbox': minor
---

Adds a final verdict to the transaction dispute signal. A dispute over an input (`doubleSpend` or `missingInputs`) now has an end state when the wallet's transaction lost: the monitor declares the rejection final when another transaction that spends one of the same inputs is mined at least 100 blocks deep. The new monitor task `TaskFinalizeDisputes` proves the verdict itself. It takes the stored `competingTxs` and the script history of each input only as candidates. It checks that the bytes of a candidate hash to its txid and spend an input of the disputed transaction. It accepts the block of the candidate only with a Merkle proof that the wallet's own chain tracker authenticates, and computes the depth from the chain tip of that chain tracker. The block that holds the transaction counts as depth 1.

The verdict is a new dispute record with `final: true` and `winnerTxid`. `TransactionDispute` has the matching optional fields, and `winnerTxid` is the first of `competingTxs`. The reason of a final dispute is `doubleSpend`, also for a dispute that began as `missingInputs`, because the wallet then holds proof that another transaction spent an input. `onTransactionDisputed` fires once more with the final dispute, after the durable write, and `Wallet.listTransactionDisputes` returns it. A record without the new fields reads as not final. The request status does not change.

After a final verdict the monitor does not report the rejection again. The double spend review restores a final request only when a service reports its transaction as mined, and `TaskUnFail` then needs a valid proof; a review that finds no proof returns the request to `invalid` without a second report. The bounded dispute scan continues polling invalid input disputes, including final ones. A mined status triggers a fresh proof check without a push event or manual reset. An unavailable or rejected proof leaves the existing verdict in place. The depth is practical finality, not proof: a valid proof of the wallet's own transaction still restores it after a final verdict, and `onTransactionProven` fires for its txid.

`MonitorOptions.disputeFinalDepth` changes the depth. The default is `DEFAULT_DISPUTE_FINAL_DEPTH`, which is 100. The default, multi-user and manual task lists of the Monitor include `TaskFinalizeDisputes`. Each run reads one page of rejected requests and examines at most 10 input disputes, including proof retries.

## Migration

No consumer migration is required. An application that shows a warning for a dispute can read `final` to tell the user that the transaction lost, and `winnerTxid` to name the transaction that won. An application that ignores the new fields sees one more `onTransactionDisputed` call for the txid, with the same txid and the reason `doubleSpend`. An application that builds its own Monitor task list adds `new TaskFinalizeDisputes(monitor)` to get final verdicts.
