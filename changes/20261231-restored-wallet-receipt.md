---
release:
  '@bsv/wallet-toolbox': patch
---

Recognizes a repeated wallet payment after an exact restore retains multiple history references to one proven deposit. Matching an existing receipt preserves the original outputs and adds no new credit. Existing owned outpoints prevent another credit even when the restored transaction has no transaction ID.

## Migration

No consumer migration is required. Keep the original receipt when reconciling an ambiguous payment.
