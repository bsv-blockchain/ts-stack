---
release:
  "@bsv/wallet-toolbox": patch
---
UTXO review no longer fails as inconclusive when keyless WhatsOnChain rate-limits it. Keyless per-output UTXO lookups now share the public-rate scheduler that ChainTracks uses, WhatsOnChain 429 responses are detected by status code and retried with Retry-After or jittered exponential backoff, and a review retries timed-out or failed lookups once in a second pass before reporting them unknown. Lookups with a WhatsOnChain API key are not paced. Rate limiting never counts as evidence that an output is spent.

## Migration

No consumer migration is required.
