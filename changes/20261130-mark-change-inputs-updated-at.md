---
release:
  "@bsv/wallet-toolbox": patch
---
Knex storage now advances `updated_at` when it reserves change inputs, so wallet sync sends the reservation and a backup no longer keeps that coin spendable.

## Migration

No consumer migration is required. Rows already reserved without a new `updated_at` stay unchanged until a later write touches them.
