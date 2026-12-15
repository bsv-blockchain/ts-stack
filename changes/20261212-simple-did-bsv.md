---
release:
  '@bsv/simple': minor
---

Browser and server wallets can use `resolveBsvDID` to look up current or historical
`did:bsv` documents through a trusted HTTPS resolver. Results include the current
deactivation status. The resolver must report the expected network (`main` by
default) in `X-DID-BSV-Network`. Existing `did:key` resolution stays synchronous
and offline.

## Migration

No consumer migration is required.
