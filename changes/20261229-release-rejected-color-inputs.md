---
release:
  '@bsv/color-permission-module': patch
  '@bsv/wallet-toolbox': minor
---

Wallet permission modules can register request-local cleanup for rejected fee funding. A 1Color transfer can use its inputs again after a definite pre-sign funding rejection. Other transfers and uncertain results keep their reservations.

## Migration

No migration is required. Update both packages to use the recovery behavior. Existing modules and older hosts can continue using the previous hooks.
