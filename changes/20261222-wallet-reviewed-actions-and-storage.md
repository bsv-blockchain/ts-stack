---
release:
  '@bsv/wallet-toolbox': minor
---

Review exact costs before granting or renewing saved access. Cancel a pending
prompt by ID before saving starts. Temporary grants settle their prompts when
access begins. After submission, ending the app session preserves the host's
save result. Durable spending approvals check the current limit across managers
using the same wallet. IndexedDB checks existing version 7 layouts and upgrades
before writing defaults. Certificate reads split batches
that exceed the packed storage budget. Monitors can require validated ancestor
proofs and a confirmed reservation for every member of a scheduled group.
The wallet also rejects malformed sync receipts and checks external inputs at
the reservation limit.

## Migration

No consumer migration is required. Keep existing IndexedDB names and storage
endpoints. Use the optional review callbacks together and reconcile a pending
reference before another attempt. Enable requireProvenAncestors only on a
monitor with the waiting-send task active and a provider that supports primary
write fences. IndexedDB defers strict scheduled sends.
