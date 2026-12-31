---
release:
  '@bsv/sdk': patch
---

BRC-103 received auth messages avoid rechecking byte arrays that the snapshot walk just verified, and the global overlay host reputation tracker is initialized on first use. Outbound messages continue to reject accessor-backed or sparse payloads without invoking getters.

## Migration

No consumer migration is required.
