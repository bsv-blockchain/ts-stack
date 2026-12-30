---
release:
  '@bsv/epic': patch
---

Allows the original EPIC anchor or issuance to resume after a wallet rejects its unsigned draft for insufficient funds. Preserves the original action for reconciliation when signing may already have occurred.

## Migration

No consumer migration is required. Keep the original attempt and issuance plan. Existing uncertain signing records still require reconciliation.
