---
release:
  '@bsv/amountinator': patch
  '@bsv/brc100-ui-react-components': patch
  '@bsv/btms-permission-module': patch
  '@bsv/color-permission-module': patch
  '@bsv/ecpm-permission-module': patch
  '@bsv/overlay-discovery-services': patch
  '@bsv/overlay-express': patch
  '@bsv/sigma-permission-module': patch
  '@bsv/wallet-helper': patch
---

Fix npm installs with Wallet Toolbox Client 3.x. The React components and permission modules also retain their existing 2.x peer ranges. Amountinator, Wallet Helper, Overlay Discovery Services and Overlay Express now pack the 3.x client as a runtime dependency.

## Migration

Existing 2.x hosts can keep their client. Before upgrading a wallet to 3.x, check its storage URL against the Wallet Toolbox migration guidance for its chain.
