---
release:
  "@bsv/color-permission-module": patch
---
`internalizeAction` accepts a mined receipt. A received transaction whose merkle path the wallet's block header for that height confirms (`getHeaderForHeight`) is judged by its outputs: their assets must be supported and the received output must be admitted and unspent in its overlay, or decided by `admitReceipt`. Its inputs, whose sources a proven subject's Atomic BEEF does not carry, are no longer checked against sources. A merkle path the header does not confirm is refused.

## Migration

No consumer migration is required. When a received transaction carries a merkle path, the module now asks the underlying wallet for that block's header (and, for a coinbase, the chain height); a wallet that cannot answer refuses that receipt.
