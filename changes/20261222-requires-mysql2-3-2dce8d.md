---
release:
  "@bsv/wallet-toolbox": patch
---
Requires mysql2 3.25.0 or newer, the first release that fixes the SQL injection in GHSA-f763-mv98-7rv9 under the server's NO_BACKSLASH_ESCAPES SQL mode.

## Migration

No API change. If your install selects mysql2 3.26.0 or newer and connects to MySQL 8 without TLS, set serverPublicKey or allowPublicKeyRetrieval on the connection. The earlier range also allowed those releases.
