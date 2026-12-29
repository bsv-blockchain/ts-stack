---
release:
  '@bsv/epic': patch
  '@bsv/color-permission-module': minor
---

Allow admitted 1Color issuance outputs to fund an EPIC payment directly. Expose readColorCustody for wallet hosts to read encrypted or plain token custody. Retain the original issuance key for custody and verify the asset, spendability and payment change independently.

## Migration

No API changes are required. Update the 1Color permission module alongside EPIC when supplying the wallet host.
