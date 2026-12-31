---
id: overlay-discovery
title: '@bsv/overlay-discovery-services'
kind: package
domain: overlays
npm: '@bsv/overlay-discovery-services'
version: '2.2.12'
last_updated: '2026-12-29'
last_verified: '2026-12-29'
review_cadence_days: 30
repo: 'https://github.com/bsv-blockchain/ts-stack/tree/main/packages/overlays/overlay-discovery-services'
status: stable
tags: ['overlay', 'discovery']
---

# @bsv/overlay-discovery-services

This source candidate declares SDK peer `^2.4.0 || ^3.0.0 || ^4.0.1`. SDK3 remains
a coordinated proposal; see the [qualification and migration limits](../../guides/identity-did-vc-migration.md)
before adopting it.

> Implements SHIP and SLAP protocols for peer discovery and service advertisement in overlay networks.

## Install

```bash
npm install @bsv/overlay-discovery-services
```

## Quick start

```typescript
import { Engine, type LookupService, type Storage, type TopicManager } from '@bsv/overlay'
import {
  SHIPLookupService,
  SHIPStorage,
  SHIPTopicManager,
  SLAPLookupService,
  SLAPStorage,
  SLAPTopicManager,
  isAdvertisableURI,
  isValidTopicOrServiceName
} from '@bsv/overlay-discovery-services'
import { WhatsOnChain } from '@bsv/sdk'
import type { Db } from 'mongodb'

declare const managers: Record<string, TopicManager>
declare const lookupServices: Record<string, LookupService>
declare const storage: Storage
declare const db: Db

const shipStorage = new SHIPStorage(db)
const slapStorage = new SLAPStorage(db)
await shipStorage.ensureIndexes()
await slapStorage.ensureIndexes()

const engine = new Engine(
  {
    ...managers,
    tm_ship: new SHIPTopicManager(),
    tm_slap: new SLAPTopicManager()
  },
  {
    ...lookupServices,
    ls_ship: new SHIPLookupService(shipStorage),
    ls_slap: new SLAPLookupService(slapStorage)
  },
  storage,
  new WhatsOnChain('main'),
  'https://mynode.example.com',
  ['https://ship.example.com'], // SHIP trackers
  ['https://slap.example.com'] // SLAP trackers
)

// Query SHIP for topic hosts
const shipResults = await engine.lookup({
  service: 'ls_ship',
  query: {
    topics: ['tm_hello'],
    limit: 25
  }
})

// Query SLAP for lookup services
const slapResults = await engine.lookup({
  service: 'ls_slap',
  query: {
    service: 'ls_hello',
    limit: 25
  }
})
```

## What it provides

- **SHIPTopicManager & SHIPLookupService** — Service Host Interconnect Protocol for discovering topic hosts
- **SLAPTopicManager & SLAPLookupService** — Service Lookup Availability Protocol for discovering lookup services
- **WalletAdvertiser** — Creates and revokes identity-signed advertisement outputs
- **Validation utilities** — `isAdvertisableURI()`, `isValidTopicOrServiceName()`, `isTokenSignatureCorrectlyLinked()`
- **Storage implementations** — MongoDB-backed storage for SHIP and SLAP records
- **Auto-indexing** — Creates indices on topicName and serviceName for efficient discovery

## Common patterns

### Validate URIs and names

```typescript
import { isAdvertisableURI, isValidTopicOrServiceName } from '@bsv/overlay-discovery-services'

const valid = isAdvertisableURI('https://node.example.com')
const validName = isValidTopicOrServiceName('tm_custom_topic')
```

### Use WalletAdvertiser for publishing

```typescript
import { WalletAdvertiser } from '@bsv/overlay-discovery-services'

const advertiser = new WalletAdvertiser(
  'main',
  process.env.SERVER_PRIVATE_KEY!, // dedicated root secret; never expose the instance
  'https://store-us-1.bsvb.tech',
  'https://mynode.example.com'
)
await advertiser.init()

const taggedBEEF = await advertiser.createAdvertisements([
  { protocol: 'SHIP', topicOrServiceName: 'tm_hello' },
  { protocol: 'SLAP', topicOrServiceName: 'ls_hello' }
])

await engine.submit(taggedBEEF)
```

`WalletAdvertiser` funds each SHIP and SLAP output with exactly 1 satoshi.
Use the same amount for custom advertisement outputs. Directory admission
alone does not mean the SDK will use the endpoint. The broadcaster and
lookup resolver skip advertisements of any other value.

### Discover peers via SHIP/SLAP

```typescript
// After Engine is initialized with tracker URLs
const hostDiscovery = await engine.lookup({
  service: 'ls_ship',
  query: {
    topics: ['tm_btms']
  }
})
// The engine returns matching SHIP advertisement outputs in a LookupAnswer.

const serviceDiscovery = await engine.lookup({
  service: 'ls_slap',
  query: {
    service: 'ls_kvstore'
  }
})
// The engine returns matching SLAP advertisement outputs in a LookupAnswer.
```

## Key concepts

- **SHIP (Service Host Interconnect Protocol)** — Peer discovery for topic managers; hosts advertise which topics they support
- **SLAP (Service Lookup Availability Protocol)** — Peer discovery for lookup services; nodes advertise which services they provide
- **Advertisement** — A transaction output containing metadata (URI, public key, topic/service name)
- **Token-based signing** — Each signature covers the advertised fields and must match the claimed identity and derived locking key
- **WalletAdvertiser** — Uses wallet to sign advertisements; verifies signatures are correctly linked to published outputs
- **Topic naming** — Format `tm_*` (e.g., `tm_hello`, `tm_ship`, `tm_btms`)
- **Service naming** — Format `ls_*` (e.g., `ls_hello`, `ls_slap`, `ls_btms`)
- **URI validation** — Use a public HTTPS base URL for SDK discovery

## Security boundaries

- `WalletAdvertiser.findAllAdvertisements()` returns only canonical,
  cryptographically authenticated advertisements owned by its wallet identity.
  Use `ls_ship` or `ls_slap` lookups to discover advertisements from other
  identities.
- `WalletAdvertiser.privateKey` remains public only for compatibility and is a
  root wallet secret. Never serialize, log, return, or share an advertiser
  instance with plugins or untrusted code; use a dedicated key.
- `parseAdvertisement()` is a synchronous structural parser, not a signature
  verdict. Topic admission and the advertiser's create/find/revoke flows perform
  the cryptographic check.
- Lookup queries accept only documented plain-data fields. `limit` is an integer
  from 0 through 1,000, defaults to 1,000, and zero returns no rows. `skip` is
  bounded to 1,000,000. Paginate explicitly.
- Discovered endpoints are untrusted network input even when the advertisement
  signature is valid. Retain public-HTTPS/DNS pinning, redirect and timeout
  controls, and response validation when connecting.

## When to use this

- Running an overlay node that wants to be discoverable by peers
- Need to find overlay hosts or lookup services for a specific topic
- Bootstrapping a peer discovery network
- Publishing service advertisements
- Building federated overlay networks

## When NOT to use this

- For direct peer connections — use point-to-point networking
- For non-overlay services — only works with overlay protocol
- If you don't need peer discovery — overlay services work standalone

## Spec conformance

- **SHIP protocol** — Service Host Interconnect Protocol (BSV overlay spec)
- **SLAP protocol** — Service Lookup Availability Protocol (BSV overlay spec)
- **Identity linking** — Token signatures and locking keys are checked against the advertised identity
- **PushDrop encoding** — Advertisement data stored in PushDrop format

## Common pitfalls

1. **Explicit registration** — A bare Engine needs caller registration of `tm_ship`/`tm_slap` and their lookup services. OverlayExpress has separate host setup; neither implies automatic BRC189 identity-overlay installation.
2. **Topic/service naming** — Must follow `tm_*` or `ls_*` pattern; invalid names rejected by validators
3. **URI format** — Use a public HTTPS base URL. A custom scheme accepted by a topic manager may require a compatible facilitator.
4. **Token signature linkage** — Advertiser verifies signature, identity, metadata, one-satoshi output, transaction, and exact outpoint before signing; mismatches fail
5. **Storage isolation** — SHIP and SLAP have separate storage; each lookup service rejects a query for the other service
6. **Withdrawal** — Submit the revocation, check the index and close the route. Cached clients can still contact a withdrawn host, including during a lookup refresh.

## Related packages

- [@bsv/overlay](./overlay.md) — Core Engine that integrates SHIP/SLAP
- [@bsv/overlay-express](./overlay-express.md) — HTTP server with automatic SHIP/SLAP configuration
- [@bsv/gasp](./gasp.md) — Can sync with discovered peers
- [@bsv/overlay-topics](./overlay-topics.md) — Topic managers that can be advertised via SHIP/SLAP

## Reference

- [API reference (TypeDoc)](https://bsv-blockchain.github.io/ts-stack/api/overlay-discovery-services/)
- [Source on GitHub](https://github.com/bsv-blockchain/ts-stack/tree/main/packages/overlays/overlay-discovery-services)
- [npm](https://www.npmjs.com/package/@bsv/overlay-discovery-services)

The SDK4 peer alternative now requires `@bsv/sdk ^4.0.1` for the numeric wallet
result and legacy wire hotfix. Existing SDK2/3 alternatives and lower bounds
remain unchanged. No wire or data migration is required.
