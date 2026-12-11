---
release:
  '@bsv/wallet-toolbox': patch
---

Reserve an explicit input stored by the wallet even when its source transaction is already present in the action batch BEEF. External BEEF inputs remain unreserved, and an already spent stored output fails while planning the batch.

## Migration

No migration is required. Existing action batch calls keep their inputs and results; the stored-input case now completes instead of failing at commit.
