---
release:
  '@bsv/sdk': patch
---

Apply explicit Spend verification flags consistently when the optional verifier is cold or declines a Script and the SDK evaluates it in TypeScript. Enforce the signature fork ID whenever the flag is enabled, using the node's implied strict encoding. Keep transaction and source-output Script literals unchanged during evaluation.

## Migration

When comparing Script verdicts, provide identical verification flags, including the applicable era flags for the spending block and source output. No API, wire, or stored-data migration is required.
