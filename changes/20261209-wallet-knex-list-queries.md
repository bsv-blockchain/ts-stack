---
release:
  '@bsv/wallet-toolbox': patch
---

Batch Knex wallet action-list associations and proven transaction reads for
output lists, and add an outpoint index for wallet storage lookups. Skip
redundant SQLite foreign-key pragmas inside transactions.

## Migration

No caller migration is required. The wallet storage migration builds an index
on `outputs (txid, vout, userId)`. On large PostgreSQL databases, plan for
writes to `outputs` to pause while Knex creates the index. SQLite index creation and rollback update the snapshot source and journal
bindings atomically; drain live journal captures before migrating. Per-action outputs
now follow output-id order and inputs follow output-id order; PostgreSQL
previously returned an unstable physical row order.
