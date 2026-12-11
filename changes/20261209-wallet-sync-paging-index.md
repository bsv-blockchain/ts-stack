---
release:
  '@bsv/wallet-toolbox': patch
---

Speed up paged Knex wallet sync reads by indexing each user's transaction and
output order. MySQL reads the page keys before loading wide rows, preserving
the existing filters, order, limits, and offsets.

## Migration

No consumer migration is required. The wallet storage migration creates two
indexes. On large Postgres databases, schedule the index build because writes
to the indexed tables pause while Knex creates them. SQLite creation and
rollback update snapshot and journal source bindings atomically; drain live
journal captures before migrating.
