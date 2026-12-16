---
release:
  '@bsv/402-pay': patch
  '@bsv/epic': patch
  '@bsv/eqc': patch
  '@bsv/fund-wallet': patch
  '@bsv/group-messaging': patch
  '@bsv/wallet-toolbox-client': patch
  '@bsv/wallet-toolbox-mobile': patch
---

The test toolchains use patched Vitest 4.1.12 or 5.1.2 with matching coverage packages. This changes development dependencies only.

## Migration

No application changes are required. Contributors should reinstall the frozen workspace dependencies before running the test suites.
