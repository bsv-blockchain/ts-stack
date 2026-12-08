---
release:
  '@bsv/ecpm-permission-module': minor
  '@bsv/wallet-toolbox': minor
---

Adds opt-in host-owned ECPM consent checks, bounded in-memory wallet permission
sessions, and separate Action Label apply and list grants. Existing defaults
and BRC-100 request and response shapes remain unchanged.

## Migration

No existing consumer migration is required. Hosts opting into ECPM
`authorizationTTL: 0` must provide a no-prompt `checkAuthorized` callback for
`seekPermission: false` requests. Hosts opting into session grants must keep
privileged-operation differentiation enabled and recreate the manager on a
profile or network change.
