---
release:
  '@bsv/message-box-client': minor
---

PeerPay now recognizes complete legacy BEEF payments, keeps matching relay IDs separate across inboxes and checks that a payment is unchanged before settling or returning it. Revision-capable relays can reject acknowledgements of replaced messages. The new `acknowledgeCreditedPayment` method removes a notice only after an independent wallet read confirms the exact credit. It never imports or sends funds.

## Migration

Typed callers can keep passing the complete `IncomingPayment` returned by the client. Previous guidance allowed JavaScript callers to pass an ID alone, outside the typed contract. This is deliberately rejected because a relay can reuse an ID for another payment. Re-list on the original relay, compare the sender, recipient, amount and exact transaction output with the retained decision, then pass that payment to the same client. Track wallet credits by network, recipient and transaction outpoint. For already credited payments, use `acknowledgeCreditedPayment(payment, network, readCredits)` on a relay supporting conditional acknowledgement.
