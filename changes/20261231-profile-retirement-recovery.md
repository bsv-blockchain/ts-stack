---
release:
  '@bsv/wallet-toolbox': patch
---

Resume owned incomplete-profile retirement after a filesystem failure removes only part of its catalog or wallet files. Persist the original physical identity before deletion, retain the inventory charge until cleanup finishes, and keep the owner kernel until all payload files are removed. A fresh process can finish the exact tracked retirement without reopening or recreating the removed catalog.

## Migration

No schema migration is required. The existing bounded inventory receipt gains optional retirement metadata when deletion starts. Normal profile opening and activation stay unchanged. Existing damaged retirements without a durable original receipt remain unavailable for automatic deletion and require independent recovery evidence.
