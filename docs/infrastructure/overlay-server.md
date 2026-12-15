---
id: infra-overlay-server
title: 'Overlay Server'
kind: infra
version: '2.1.44'
last_updated: '2026-09-27'
last_verified: '2026-09-27'
review_cadence_days: 30
status: stable
tags: [overlay, topic-manager, lookup-service, transaction-routing]
---

# Overlay Server

> A reference implementation of an overlay node built on @bsv/overlay-express. Implements topic managers and lookup services to enable distributed applications to organize and query blockchain data efficiently.

## What it does

The Overlay Server bootstraps topic managers and lookup services from @bsv/overlay-express. Topic managers validate which transaction outputs are admissible to the overlay by decoding PushDrop-encoded outputs, verifying signatures and cryptographic proofs, and returning AdmittanceInstructions. Lookup services store admitted outputs in MongoDB and respond to queries via the SLAP protocol. The server coordinates with a WalletAdvertiser for overlay advertising and connects to both MongoDB (lookup storage) and MySQL/Knex (overlay transaction tracking).

Clients submit transaction outputs via HTTP, the server routes valid outputs through registered topic managers, stores admitted outputs, and serves queries from any peer.

## When to deploy this

- Running an overlay node with topic managers and lookup services
- You need to organize and index blockchain outputs by topic
- Require distributed query capability across peers
- Building services on top of overlay (ProtoMap, CertMap, UHRP, etc.)

## Dependencies

| Type              | Requirement                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database          | MongoDB (lookup data), MySQL/Knex (overlay tracking)                                                                                                |
| External services | Wallet Storage (service advertisement), Arcade and/or Arc (transaction propagation), Chaintracks/go-chaintracks-compatible headers and reorg stream |
| ts-stack packages | @bsv/sdk, @bsv/overlay-express, @bsv/auth-express-middleware, @bsv/overlay-topics 1.7.0+ for UMP reservations                                       |

## HTTP endpoints

| Method | Path                         | Purpose                                                                      |
| ------ | ---------------------------- | ---------------------------------------------------------------------------- |
| POST   | /submit                      | Submit a tagged BEEF transaction for topic admission and network propagation |
| POST   | /lookup                      | Query a lookup service                                                       |
| POST   | /arc-ingest                  | Receive Arc/Arcade provider callbacks and Merkle proofs                      |
| GET    | /health/live                 | Process liveness                                                             |
| GET    | /health/ready                | Readiness for critical dependencies                                          |
| GET    | /health                      | Full health report with provider/BASM context                                |
| POST   | /admin/syncAdvertisements    | Refresh SHIP/SLAP advertisements                                             |
| POST   | /admin/startGASPSync         | Run GASP sync                                                                |
| POST   | /admin/startBASMSync         | Run BASM sync                                                                |
| POST   | /admin/refreshUnprovenProofs | Try proof providers for old unproven transactions                            |
| POST   | /admin/evictUnproven         | Evict old unproven transactions without proof refresh                        |
| POST   | /admin/maintainUnproven      | Retry proofs and retain unresolved admissions                                |
| POST   | /admin/evictOutpoint         | Remove an outpoint from lookup service indexes                               |
| POST   | /admin/janitor               | Run SHIP/SLAP host health checks and cleanup                                 |

Additional endpoints exposed by configured topic managers and lookup services (see src/services/ for ProtoMap, CertMap, BasketMap, UHRP, Identity, MessageBox, UMP, etc.).

The UMP manager and lookup service share the Mongo-backed
`ump_identity_reservations` collection. The first current UTXO to claim a
presentation or recovery hash owns that value until a transaction consumes the
outpoint. Back up MongoDB before introducing the collection. Existing ambiguous
UMP rows stay queryable for lineage/WAB-pin recovery; the migration does not
delete them.

The infrastructure source capability-gates this wiring so pull-request image
contracts can still build against the latest published package. A production
image does not enable cross-replica reservations until the protected package
release publishes `@bsv/overlay-topics` 1.7.0 and the generated dependency-sync
PR pins that version in `infra/overlay-server`.

## WebSocket endpoints

None (HTTP-only OverlayExpress endpoints).

## Configuration (env vars)

| Variable                         | Required     | Description                                                                                                                                                 |
| -------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NODE_NAME                        | Yes          | One-word, lowercase overlay service node identifier                                                                                                         |
| SERVER_PRIVATE_KEY               | Yes          | 32-byte hex root private key for server wallet                                                                                                              |
| HOSTING_URL                      | Yes          | Public URL where the node is reachable                                                                                                                      |
| ADMIN_TOKEN                      | Yes          | Independent random secret of at least 32 characters for admin API access                                                                                    |
| WALLET_STORAGE_URL               | Yes          | BSV wallet storage endpoint (e.g., `https://store-us-1.bsvb.tech`)                                                                                          |
| NETWORK                          | Yes          | `main`, `test` or `ttn` (BSV blockchain network)                                                                                                            |
| OVERLAY_LEGACY_PROVIDERS_ENABLED | No           | Enable deprecated ARC explicitly on mainnet or testnet. Defaults to false.                                                                                  |
| ARC_API_KEY                      | No           | Deprecated ARC key. Use only with explicit legacy enablement.                                                                                               |
| ARC_CALLBACK_TOKEN               | Yes          | Independent random secret of at least 32 characters for authenticating callbacks.                                                                           |
| ARCADE_URL                       | No           | BSV Broadcaster override. Defaults to the public origin for the selected network.                                                                           |
| OVERLAY_PROOF_FALLBACK_URL       | No           | Independent Broadcaster-compatible GET /tx/{txid} source without credentials.                                                                               |
| ARCADE_API_KEY                   | No           | Optional credential bound to an explicit ARCADE_URL.                                                                                                        |
| ARCADE_DEPLOYMENT_ID             | No           | Stable Arcade deployment identifier used for callback/proof routing.                                                                                        |
| CHAINTRACKS_URL                  | No           | Explicit go-chaintracks compatible endpoint for headers and reorg SSE. If unset, Arcade can be reused when `USE_ARCADE_CHAINTRACKS=true`.                   |
| CHAINTRACKS_API_PREFIX           | No           | Chaintracks API prefix. Defaults to `/chaintracks/v2` for Arcade-mounted Chaintracks.                                                                       |
| USE_ARCADE_CHAINTRACKS           | No           | Use the configured Broadcaster for headers. False selects public ChainTracks for the network unless CHAINTRACKS_URL is set.                                 |
| THROW_ON_BROADCAST_FAIL          | No           | Reject overlay admission if no broadcast provider accepts the transaction. Defaults to `true`.                                                              |
| MONGO_URL                        | Yes          | MongoDB connection string                                                                                                                                   |
| KNEX_URL                         | Yes          | MySQL connection string for Knex                                                                                                                            |
| GASP_ENABLED                     | No           | `true` or `false` (Graph Aware Sync Protocol for overlay sync)                                                                                              |
| DISCOVERY_ROOT                   | No           | Opt in to public SHIP/SLAP root registration and self-origin advertisement bootstrap. Defaults to `false`; requires a credential-free HTTPS hosting origin. |
| MANDALA_ENABLED                  | No           | Enable the regulated Mandala topic. Defaults to `false`; see the production restriction below.                                                              |
| MANDALA_VERIFIER_PRIVATE_KEY     | When enabled | Dedicated 32-byte linkage-verifier root, distinct from the node and Mandala admin roots.                                                                    |
| MANDALA_ADMIN_PRIVATE_KEY        | When enabled | Dedicated 32-byte administrative root, distinct from the node and verifier roots.                                                                           |
| MANDALA_STATIC_DENYLIST_JSON     | When enabled | Explicit bounded JSON array of compressed identity keys for reference/local screening only.                                                                 |
| BASM_ENABLED                     | No           | Enable BRC-136 BASM synchronization. Defaults to `false`.                                                                                                   |
| BASM_REORG_STREAM_ENABLED        | No           | Subscribe to Chaintracks reorg SSE when Chaintracks is configured. Defaults to `true`.                                                                      |
| BASM_REORG_SCAN_DEPTH            | No           | Local proof review window on restart, reconnect and polling. Defaults to 144 blocks.                                                                        |
| BASM_BLOCK_POLL_INTERVAL_MS      | No           | Interval for BASM anchor/header polling. Set to `0` to disable periodic polling.                                                                            |
| UNPROVEN_EVICTION_BLOCKS         | No           | Age threshold for manual proof maintenance and explicit age-based eviction.                                                                                 |
| UNPROVEN_MAINTENANCE_INTERVAL_MS | No           | Proof retry interval. Defaults to 60000 ms with a supported provider. Zero disables periodic refresh.                                                       |
| LOG_LEVEL                        | No           | pino log level. Defaults to `info`.                                                                                                                         |
| OTEL_*                           | No           | OpenTelemetry exporter/resource configuration. See `infra/OBSERVABILITY.md`.                                                                                |

New deployments use public BSV Broadcaster and ChainTracks endpoints for
`NETWORK`. Generate an independent callback secret before startup. Existing
ARC-only deployments must remove `ARC_API_KEY` and rotate `ARC_CALLBACK_TOKEN`
before switching origins, or explicitly select the deprecated provider. An API
key for a private Broadcaster always requires an explicit `ARCADE_URL`.

The bundled server leaves Mandala disabled because its in-memory screening
adapter is not an authoritative sanctions source. Enabling the reference
adapter requires independent node, verifier, and admin secrets plus an explicit
screening snapshot. A production regulated-token service must instead inject a
continuously maintained authoritative `ScreeningProvider` in application code
and independently custody and rotate the verifier and administrative roots.
An empty static list is not a production screening control.

## Run locally

```bash
# Install dependencies
npm install

# Development with hot-reload (uses tsx)
npm run dev

# Build TypeScript to dist/
npm run build

# Run production build
npm start

# Full stack with Docker Compose (app + MongoDB + MySQL)
docker compose up --build
```

## Deploy to production

```bash
# Multi-stage build: Node builder → production runtime
docker build -t overlay-server:latest .

# Run with environment variables
docker run -d \
  -e NODE_NAME=overlay-node-1 \
  -e SERVER_PRIVATE_KEY=<32-byte-hex> \
  -e HOSTING_URL=https://overlay.example.com \
  -e ADMIN_TOKEN=<secure-token> \
  -e WALLET_STORAGE_URL=https://store-us-1.bsvb.tech \
  -e NETWORK=main \
  -e ARCADE_URL=https://arcade-v2-us-1.bsvblockchain.tech \
  -e ARCADE_DEPLOYMENT_ID=overlay-node-1 \
  -e ARC_CALLBACK_TOKEN=<callback-token> \
  -e USE_ARCADE_CHAINTRACKS=true \
  -e MONGO_URL=mongodb://mongo:27017/overlay \
  -e KNEX_URL=mysql://user:pass@mysql:3306/overlay \
  -p 8080:8080 \
  overlay-server:latest

# Or with Docker Compose (includes MongoDB, MySQL, janitor service)
docker compose up -d
```

Service listens on port 8080 by default. Kubernetes deployment files available in deploy/ (app-deployment.yaml, mongodb, mysql with persistent volumes).

## Migrations

Managed by @bsv/overlay-express and Knex. Auto-run on startup. Tables: outputs, topic_managers, lookup_services, with indexes on identity_key, output_hash, blockchain_height.

## Proof recovery indexes

The `2026-12-12-001-proof-recovery-indexes` Knex migration follows the satoshi
column widening. It adds three indexes on `applied_transactions` for queries
across topics by pending transaction ID, proven height and orphaned block hash.
Take a coordinated backup and plan capacity for index construction before
upgrading. Stop writes and migrate before listening. Verify index presence and
review the query plans against a representative store. To return to a release
without this migration, reverse only this index migration using the current
migration source before starting the older image. No records are removed.

## Provider and maintenance behavior

The deployment wrapper chooses a network-specific BSV Broadcaster and
ChainTracks v2. Set `ARCADE_URL` or `CHAINTRACKS_URL` to override either
origin. A separate `OVERLAY_PROOF_FALLBACK_URL` can cover historical proofs
missing at the primary. Both sources must track the requested transactions.
Verify coverage and retention before deployment. Fallback requests exclude
the primary's credentials and callback settings.

For deprecated ARC-only deployments set `OVERLAY_LEGACY_PROVIDERS_ENABLED=true`
and `ARC_API_KEY`. Explicitly configuring `ARCADE_URL` as well makes ARC
a fallback and authorizes both providers to send authenticated callbacks.
Neither bundled template enables ARC.

`THROW_ON_BROADCAST_FAIL=true` is the production default. With that setting, a
submitted transaction is not committed to overlay state unless a provider accepts
it or reports it already known. Transient provider errors should be retried by the
client or caller; terminal provider errors are not treated as successful overlay
admission.

Provider callbacks posted to `/arc-ingest` are used to attach proofs or mark
terminal outcomes. Double-spend or terminal invalid callbacks evict the
transaction from admitted overlay state and notify lookup services through the
normal eviction path.

On a release with `configureProofRecovery`, the server rechecks local proof
anchors on startup, stream reconnect and periodic polls, independently of
GASP and BASM peer sync. The default recent window covers 144 blocks.
For longer gaps, extend `BASM_REORG_SCAN_DEPTH` to cover the downtime before
restart, bounded by the engine's row and height limits. Reconcile the affected
topics against a qualified peer or coordinated backup for larger gaps.
GASP exchanges topic graphs. BASM peers synchronize block-anchored admissions.
Enable each only where peer and storage support has been verified.

After a missed callback, the default timer retries up to 128 distinct unproven
transaction IDs per minute from Knex, starting after one block. Provider failure,
missing data and invalid proofs retain the admission for another pass. The
authenticated `POST /admin/refreshUnprovenProofs` retries immediately at the
requested age. On the updated engine, `POST /admin/maintainUnproven` also
preserves unresolved rows. Explicit `POST /admin/evictUnproven` is destructive.
Back up both stores and verify retained evidence first.

Upgrade both Overlay and Overlay Express in the pinned service image before
cutover. Older packages can evict admissions during maintenance. The wrapper
leaves their timer off, warns and reports a zero interval. Explicit recovery
configuration requires a supported package. Verify a nonzero interval in
health and demonstrate re-mining after a missed callback with the primary
offline before retiring an old provider.

## Health checks

Use:

- `GET /health/live` for Kubernetes liveness.
- `GET /health/ready` for readiness.
- `GET /health` for operator diagnostics.

The full health response includes provider context showing whether Arc, Arcade,
and Chaintracks are configured, plus BASM and unproven-maintenance settings.
Alert on readiness failures, repeated provider callback errors, repeated
`overlay.unproven_maintenance` failures, and increasing unproven transaction
counts.

## Spec conformance

- **Topic Manager Pattern** – Validates outputs via identifyAdmissibleOutputs() method
- **Lookup Service Pattern** – Stores/queries via outputAdmittedByTopic(), outputSpent(), lookup() methods
- **PushDrop (BRC-48)** – Standard output decoding format
- **GASP** – Graph Aware Sync Protocol for multi-node overlay synchronization (disable for simple local deployments)

## Integration with ts-stack

- Implements topic managers and lookup services from @bsv/sdk Transaction and PushDrop utilities
- Coordinates with WalletAdvertiser for overlay service advertisement
- Uses @bsv/overlay-express server configuration and routing
- Connects wallet operations to blockchain via Arcade, Arc, Chaintracks, and
  Wallet Storage
- Services registered in src/index.ts: tm_protomap, ls_protomap, tm_certmap, ls_certmap, tm_uhrp, ls_uhrp, etc.

## Common pitfalls

- Topic manager IDs must start with `tm_`, lookup service IDs with `ls_`
- Invalid outputs must be silently skipped in topic managers (don't throw errors)
- Lookup services use factory pattern returning instances from MongoDB connection
- GASP sync may cause conflicts if disabled on some nodes; keep consistent across deployment
- Admin API requires a random `ADMIN_TOKEN` of at least 32 characters in the Authorization header; unauthenticated calls are rejected
- `/arc-ingest` is enabled only with a separately generated random `ARC_CALLBACK_TOKEN` of at least 32 characters; do not reuse the admin or provider API credential
- Database indexes critical for performance with large transaction volumes
- Do not run BASM without a production chain tracker. `CHAINTRACKS_URL` or
  `USE_ARCADE_CHAINTRACKS=true` should be configured so anchors use canonical
  block headers and reorg handling.
- Keep `THROW_ON_BROADCAST_FAIL=true` unless the deployment intentionally accepts
  local overlay admission while broadcast providers are unavailable.
- Arcade-mounted Chaintracks uses `/chaintracks/v2`; a standalone go-chaintracks
  deployment may use a different prefix, so set `CHAINTRACKS_API_PREFIX`
  explicitly when needed.

## Source

- [GitHub](https://github.com/bsv-blockchain/ts-stack/tree/main/infra/overlay-server)
- [npm package](https://npmjs.com/package/@bsv/overlay-express)

### Discovery-root bootstrap

Set `DISCOVERY_ROOT=true` only for an operator-designated public root. This keeps
the default discovery topics/services in advertisement synchronization and points
the advertiser's SHIP/SLAP lookups at the node's own HTTPS origin. It allows a root
with no existing `ls_ship` discovery registration to create that registration.
Normal clients keep their network presets, and ordinary deployments keep their
existing defaults. Validate both direct and default SDK SHIP/SLAP discovery,
transaction propagation and signed UHRP admission before completing promotion.
No schema or wire migration is required.
