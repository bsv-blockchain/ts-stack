---
release:
  '@bsv/message-box-client': minor
---

PeerPay now recognizes complete legacy BEEF payments, keeps matching relay IDs separate across inboxes and checks that a payment is unchanged before settling or returning it. Revision-capable relays can reject acknowledgements of replaced messages. The new `acknowledgeCreditedPayment` method removes a notice only after an independent wallet read confirms the exact credit. It never imports or sends funds. Wallets can now separate import from signed v1 receipt delivery and inbox cleanup.

## Migration

Typed callers can keep passing the complete `IncomingPayment` returned by the client. JavaScript callers can still pass `{ messageId }` for one decision after the same client lists or receives a unique original on the configured relay. This shortcut requires a verifiable wallet output and network, follows the 4 MiB recovery limit and tracks up to 1,000 distinct IDs per client without eviction. A cold ID, a repeated attempt or conflicting relay evidence cannot identify a prior decision because relays can reuse IDs. In these cases, pass the full verified payment. Re-list on the original relay, compare the sender, recipient, amount and exact transaction output with the retained decision, then pass that payment to the same client. Track wallet credits by network, recipient and transaction outpoint. For already credited payments, use `acknowledgeCreditedPayment(payment, network, readCredits)` on a relay supporting conditional acknowledgement.

Use `acceptPaymentWithoutAcknowledgement(payment)` only when a fresh wallet read confirms no prior credit. For a confirmed credit, start with `sendCreditedPaymentReceipt(payment, network, readCredits, receiptJournal)`. These methods require a selection from the same client and authenticated indexed pagination. The receipt method never imports or acknowledges. Reconcile an interrupted response with the original sender before cleanup. Existing acceptance methods remain available.

Receipt delivery requires an authenticated send response with one matching recipient and message ID in `results`. If an older relay omits this evidence, reconcile with the sender before cleanup. For legacy notices carrying a recipient fee, use the full payment returned by `listIncomingPayments` with the same client's `acceptPayment` or `rejectPayment`. Only an unchanged fee accepted by that client permits normal settlement. Read-only indexed and paged listing still skips paid envelopes.
