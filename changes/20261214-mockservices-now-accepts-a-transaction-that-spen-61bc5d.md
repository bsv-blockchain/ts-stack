---
release:
  "@bsv/wallet-toolbox": patch
---
MockServices now accepts a transaction that spends two or more outputs of the same unmined parent. Its BEEF hydration built a separate source transaction for each input and filled the ancestors of only the first, so script verification failed for the others with a missing source transaction; inputs that spend the same parent now share one hydrated source.

## Migration

No consumer migration is required.
