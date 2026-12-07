---
release:
  '@bsv/wallet-toolbox': minor
---

Spending authorization no longer counts the action being checked twice. A spend that is still within the monthly limit is allowed, including one larger than half of the remaining authorization. Other actions, including other unsigned actions, still count toward the limit.

## Migration

No consumer migration is required. `ensureSpendingAuthorization` and `querySpentSince` accept an optional action reference or txid to omit one stored action from the monthly sum. Existing calls keep working. During a spending renewal, `querySpentSince(previousToken)` omits the action being authorized when it is the only authorization in progress.
