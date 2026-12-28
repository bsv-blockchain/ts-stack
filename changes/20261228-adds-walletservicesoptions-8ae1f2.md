---
release:
  '@bsv/wallet-toolbox': minor
---

Adds WalletServicesOptions.whatsOnChainConfig, so a wallet host can set the API base URL, HTTP client, request timeout and request gate of the WhatsOnChain provider that Services builds, without writing to Services internals. The provider configuration also accepts url, which requires HTTPS except on localhost, and gateEveryRequest, which makes every WhatsOnChain request start, retries included, wait on the request gate with or without an API key. Without these options, endpoints and pacing are unchanged.

## Migration

No consumer migration is required: the options are additive and default to the current behavior. A host that sets properties on services.whatsonchain after construction can pass whatsOnChainConfig instead.
