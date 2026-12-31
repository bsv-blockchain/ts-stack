---
release:
  '@bsv/overlay': minor
---

KnexStorage now applies a submission's local writes in one SQL transaction.
Lookup callbacks run after successful apply. The optional
`onLookupNotificationFailed` hook identifies the service and output to repair
without submitting another transaction. Fresh PostgreSQL installations use
compatible binary columns and bigint output scores are read without rounding.

## Migration

No consumer migration is required. Use the root Knex client for post-commit callbacks.
Injected storage can opt into `withSubmissionTransaction`. Existing partial writes
require independent reconciliation.
