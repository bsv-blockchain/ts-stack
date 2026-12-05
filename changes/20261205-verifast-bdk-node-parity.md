---
release:
  '@bsv/verifast': patch
---

Upgrade the bundled verifier to BDK 1.4.0 built from Bitcoin SV Node v1.2.3 source. The WebAssembly interpreter returns structured Script errors under native exception handling and keeps the existing payload budget.

## Migration

Use a browser with WebAssembly exception handling. For node-verdict comparisons, pass matching Script flags to both interpreters. No package API, wire, or stored-data migration is required.
