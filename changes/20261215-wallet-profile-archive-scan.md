---
release:
  '@bsv/wallet-toolbox': patch
---

Wallet Storage now scopes large shared proof and request scans to the profile being archived. Unrelated profiles no longer consume the page budget for a new journal backup.

## Migration

No database or protocol migration is required. Upgrade the wallet storage provider. Existing archives and receipts retain their original limits.
