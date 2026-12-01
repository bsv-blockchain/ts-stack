---
release:
  "@bsv/paymail": patch
---

Fixes browser imports of `@bsv/paymail/client`: capability identifiers are now derived with `toHex` from `@bsv/sdk` instead of the Node.js global `Buffer`, so constructing a capability no longer throws `ReferenceError: Buffer is not defined` in browsers. Generated codes are unchanged.

## Migration

No consumer migration is required.
