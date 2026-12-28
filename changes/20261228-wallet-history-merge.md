---
release:
  '@bsv/wallet-toolbox': patch
---

Reduces wallet monitor stalls when a proof check replays a long transaction history. Merging a proof observation preserves concurrent notes, duplicate handling and ordering.

## Migration

No consumer migration is required.
