---
release:
  '@bsv/wallet-toolbox': minor
---

Spending authorization no longer counts the action being checked twice. A spend that is still within the monthly limit is allowed, including one larger than half of the remaining authorization. Other actions, including other unsigned actions, still count toward the limit.

## Migration

No consumer migration is required. `ensureSpendingAuthorization` and `querySpentSince` accept an optional action reference to omit one stored action from the monthly sum. Existing calls keep working. A spending request includes `actionReference` when a stored action is being authorized; pass that reference to `querySpentSince` to omit it. A query that does not pass the reference counts every labeled action.
