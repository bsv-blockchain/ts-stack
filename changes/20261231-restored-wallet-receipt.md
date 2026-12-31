---
release:
  '@bsv/wallet-toolbox': patch
---

Recognizes a repeated wallet payment after an exact restore retains multiple history references to one proven deposit. Matching an existing receipt preserves the original outputs and adds no new credit.

## Migration

No consumer migration is required. Keep the original receipt when reconciling an ambiguous payment.
