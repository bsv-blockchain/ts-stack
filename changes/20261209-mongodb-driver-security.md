---
release:
  '@bsv/overlay': patch
  '@bsv/overlay-discovery-services': patch
  '@bsv/overlay-express': patch
  '@bsv/overlay-topics': patch
---

Use MongoDB Node.js driver 7.9.1 in the workspace and MongoDB Memory Server 12 for integration tests. This removes driver versions affected by the published SRV validation, operation timeout, and credential handling advisories while preserving the existing MongoDB peer range for consumers.

## Migration

No application migration is required. Deployments should rebuild from the updated lockfile to receive the patched driver; the public API and storage format are unchanged.
