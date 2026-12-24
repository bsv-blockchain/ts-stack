---
release:
  '@bsv/wallet-toolbox': patch
---

Restore locking scripts on funding outputs read without scripts, whether the script is stored on the output row or in the source transaction. Restore outputs in sequence so remote and single-connection storage keep their previous request pacing.

## Migration

No migration is required. Funding results now include the existing locking script for the selected output.
