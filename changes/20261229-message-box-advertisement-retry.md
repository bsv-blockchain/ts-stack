---
release:
  '@bsv/message-box-client': patch
---

Recover a pending Message Box host advertisement from its original wallet output after a lost response. Repeated requests avoid funding a second advertisement while discovery catches up.

## Migration

No consumer migration is required. Use the same wallet and host when checking an interrupted request. Recovery waits for a verified route if the wallet cannot provide the original transaction.
