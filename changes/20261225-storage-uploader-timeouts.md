---
release:
  '@bsv/sdk': minor
---

StorageUploader accepts optional requestTimeoutMs and responseTimeoutMs. requestTimeoutMs bounds DNS resolution and socket inactivity in the default fetch client, which carries the file upload PUT, and is AuthFetch's transport deadline; responseTimeoutMs is AuthFetch's response wait on the authenticated /upload, /find, /list and /renew routes. A host that answers the PUT after more than 30 seconds can now be given longer instead of the upload failing after it was paid for. createPublicNetworkFetch accepts the same requestTimeoutMs option. Both default to 30,000 ms, accept 1 to 2,147,483,647 and throw RangeError at construction when invalid.

## Migration

No consumer migration is required. Omitting the options keeps the 30,000 ms defaults, and createPublicHTTPSFetch is unchanged.
