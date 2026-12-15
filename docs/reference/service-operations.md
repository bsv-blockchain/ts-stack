---
id: service-operations
title: 'Service Operations Contract'
kind: reference
version: '2.0.0'
last_updated: '2026-09-21'
last_verified: '2026-09-21'
review_cadence_days: 30
status: stable
tags: [reference, infrastructure, operations, observability, slo, recovery]
---

# Service Operations Contract

This page is generated from `governance/service-operations.json`. CI verifies
all eight released services against their configuration, secret, telemetry,
container, health, lifecycle, recovery, and checked-in workload contracts.

## Public service boundary

These are public protocol services used by deployed applications, wallets,
webviews, mobile devices, opaque origins, and callers that are not known ahead
of time. Credential-free wildcard CORS is therefore the default. Exact-origin
allowlists are opt-in, cookie credentials are not enabled with wildcard origins,
and CSP remains an independent document/UI policy rather than API authorization.

## Runtime endpoints and lifecycle

| Service                    | Port contract                                            | Liveness   | Readiness       | Lifecycle   | Operations                                                                                                     |
| -------------------------- | -------------------------------------------------------- | ---------- | --------------- | ----------- | -------------------------------------------------------------------------------------------------------------- |
| `chaintracks-server`       | PORT (default 3011; CDN is port + 1)                     | `/healthz` | `/readyz`       | implemented | [guide](../infrastructure/chaintracks-server.md)                                                               |
| `message-box-server`       | PORT, then HTTP_PORT (default 8080)                      | `/healthz` | `/ready`        | implemented | [guide](https://github.com/bsv-blockchain/ts-stack/blob/main/infra/message-box-server/DEPLOYING.md)            |
| `overlay-server`           | 8080                                                     | `/healthz` | `/health/ready` | implemented | [guide](https://github.com/bsv-blockchain/ts-stack/blob/main/infra/overlay-server/deploy/README.md)            |
| `uhrp-server-basic`        | HTTP_PORT (default 8080)                                 | `/healthz` | `/ready`        | implemented | [guide](../infrastructure/uhrp-server-basic.md)                                                                |
| `uhrp-server-cloud-bucket` | HTTP_PORT (default 8080)                                 | `/healthz` | `/ready`        | implemented | [guide](../infrastructure/uhrp-server-cloud-bucket.md)                                                         |
| `wab`                      | PORT (default 8080)                                      | `/healthz` | `/info`         | implemented | [guide](https://github.com/bsv-blockchain/ts-stack/blob/main/infra/wab/deploy/README.md)                       |
| `wallet-infra`             | HTTP_PORT (default 8081; samples set 8080 without nginx) | `/healthz` | `/`             | implemented | [guide](https://github.com/bsv-blockchain/ts-stack/blob/main/infra/wallet-infra/guides/kube_samples/README.md) |
| `webrtpay-relay`           | PORT (default 8787)                                      | `/health`  | `/ready`        | implemented | [guide](../infrastructure/webrtpay-relay.md)                                                                   |

Health endpoints are public and non-sensitive. They do not replace protocol
authentication, administrative authorization, rate limits, or dependency-aware
critical-journey monitoring.

## Observability contract

Each standalone service retains a self-contained bootstrap because infrastructure build contexts cannot safely depend on an unpublished shared runtime package. CI enforces one behavioral and dependency contract across those bootstraps. Without a collector endpoint, telemetry is disabled by default; OTEL_CONSOLE_EXPORTERS=true explicitly enables local diagnostics. Application logging remains active, and console calls are bridged only in OTLP mode.

Every service preloads telemetry before application imports and supports
traces, metrics, logs, runtime-metrics. Structured logs use
`service`, `env`, `operation`, `outcome`, `duration_ms`, `err` and correlate through
`trace_id`, `span_id`. Every environment
example documents `DEPLOY_ENV`, `LOG_LEVEL`, `OTEL_CONSOLE_EXPORTERS`, `OTEL_DIAG`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_METRIC_EXPORT_INTERVAL`, `OTEL_RESOURCE_ATTRIBUTES`, `OTEL_SERVICE_NAME`;
`OTEL_EXPORTER_OTLP_HEADERS` is secret-bearing.

| Dependency                                    | Aligned direct range |
| --------------------------------------------- | -------------------- |
| `@opentelemetry/api`                          | `^1.9.1`             |
| `@opentelemetry/api-logs`                     | `^0.222.0`           |
| `@opentelemetry/auto-instrumentations-node`   | `^0.80.0`            |
| `@opentelemetry/exporter-logs-otlp-http`      | `^0.222.0`           |
| `@opentelemetry/exporter-metrics-otlp-http`   | `^0.222.0`           |
| `@opentelemetry/exporter-trace-otlp-http`     | `^0.222.0`           |
| `@opentelemetry/instrumentation-runtime-node` | `^0.35.0`            |
| `@opentelemetry/resources`                    | `^2.11.0`            |
| `@opentelemetry/sdk-logs`                     | `^0.222.0`           |
| `@opentelemetry/sdk-metrics`                  | `^2.11.0`            |
| `@opentelemetry/sdk-node`                     | `^0.222.0`           |
| `@opentelemetry/sdk-trace-base`               | `^2.10.0`            |
| `@opentelemetry/semantic-conventions`         | `^1.43.0`            |
| `pino`                                        | `^10.3.1`            |

ESM services intentionally avoid the `import-in-the-middle` loader hook because
it can remove named exports from CommonJS dependencies imported as ESM. HTTP,
Express, database, and pino instrumentation remain patched through their
CommonJS dependency chains. This is a documented compatibility boundary, not an
untracked version fork.

## Reliability, dashboards, and incidents

Operator starting points, not claims about an undeployed environment. Every production deployment must adopt them or record a measured, reviewed override.

- Availability: Start at 99.9% successful readiness-eligible protocol requests per rolling 30 days, excluding approved maintenance.
- Error budget: Page when server-side failures or failed critical journeys consume 10% of the monthly error budget in one hour or 5% in six hours.
- Latency: Define route- and payload-class p95/p99 objectives from production baselines; never combine small JSON calls with uploads, downloads, sync, or batch traffic.
- Required dashboard panels:
- request rate, status class, and duration by route and payload class
- readiness and dependency-check state
- event-loop delay, heap, garbage collection, CPU, and memory
- database pool saturation, query latency, and migration state
- rate-limit, concurrency-limit, timeout, and body-limit rejections
- trace-linked structured errors by operation and deployment version
- backup age, restore-test age, replica health, and storage capacity

Incident handling follows this evidence-preserving sequence:

1. Detect from readiness, error-budget, latency, saturation, security, and backup alerts.
2. Triage with deployment version, correlated trace and log fields, dependency health, and recent migration evidence.
3. Contain by stopping rollout, removing readiness, restricting administrative paths, or reverting only when persistence compatibility is known.
4. Recover from a verified image and backup or reproducible source; never improvise schema rollback on live state.
5. Verify protocol critical journeys, dependency health, telemetry delivery, and data integrity before resolving.
6. Record impact, timeline, cause, corrective actions, evidence, and tracker follow-ups without secrets.

## Service configuration, critical journeys, and recovery

### chaintracks-server

- Configuration: required `CHAIN`; optional
  `BULK_HEADERS_PATH`, `CDN_HOST_URL`, `CHAINTRACKS_BULK_FILE_CACHE`, `CHAINTRACKS_DISABLE_WHATSONCHAIN`, `CHAINTRACKS_HISTORICAL_MAX_CONCURRENT_REQUESTS`, `CHAINTRACKS_HISTORICAL_RATE_LIMIT_MAX`, `CHAINTRACKS_HISTORICAL_RATE_LIMIT_WINDOW_MS`, `CHAINTRACKS_UPSTREAM_API_PREFIX`, `CHAINTRACKS_UPSTREAM_DOWNLOAD_MAX_BYTES_PER_HOUR`, `CHAINTRACKS_UPSTREAM_MAX_HEADERS`, `CHAINTRACKS_UPSTREAM_URL`, `CHAINTRACKS_VALIDATION_QUEUE_MAX`, `CHAINTRACKS_VALIDATION_WORKERS`, `ENABLE_BULK_HEADERS_CDN`, `PORT`, `ROUTING_PREFIX`, `SOURCE_CDN_URL`, `STN_ARCADE_URL`, `STN_CHAINTRACKS_URL`, `TSTN_ARCADE_URL`, `TSTN_CHAINTRACKS_URL`, `TRUST_PROXY_HOPS`, `WHATSONCHAIN_API_KEY`; secret-bearing
  `OTEL_EXPORTER_OTLP_HEADERS`, `WHATSONCHAIN_API_KEY`.
- Telemetry: CJS bootstrap
  `src/telemetry.ts`, logger
  `src/logger.ts`, preload
  `--require ./dist/telemetry.js`.
- Critical journeys:
- return current chain information
- serve a bounded bulk-header object
- ingest and persist a verified header
- Alerts:
- header tip age or height stops advancing
- all configured bulk/live sources are degraded or upstream retrieval repeatedly fails
- persistent bulk-cache quarantine, validation-worker saturation, or upstream download-budget exhaustion occurs
- historical-route rate or concurrency limiting remains saturated
- event-loop delay remains above the operator alert threshold
- API or CDN saturation exceeds its independent concurrency budget
- State: Content-addressed verified bulk-header objects, quarantined rejects, atomic CDN generations, a durable per-attempt download-budget ledger, and locally retained live headers under BULK_HEADERS_PATH; upstream headers are reproducible.
- Migration/startup: No database schema migration. Preserve BULK_HEADERS_PATH, deploy the matching resilient @bsv/wallet-toolbox release before the server lockfile reconciliation, allow validated legacy flat files to promote into the content-addressed cache, and confirm worker, quarantine, event-loop, cache-hit, and durable download-budget counters before rollout.
- Backup/restore: Snapshot BULK_HEADERS_PATH, including cache objects, current CDN generation, quarantine evidence, and state/download-budget.json; immutable headers can otherwise be repopulated from a verified source CDN without resetting the active budget window.
- RPO starting point: 24 hours when reproducible upstreams are healthy; otherwise match the operator's header-retention risk.
- RTO starting point: 4 hours from a verified snapshot or reproducible upstream.
- Restore validation: Verify header-chain continuity, tip agreement, content-addressed object hashes, the atomic CDN current pointer, durable budget continuity, worker health, and both HTTP listeners.
- Lifecycle status: **implemented** — SIGTERM/SIGINT stop ingestion and export timers, drain API and CDN listeners, destroy Chaintracks state, and flush telemetry.
- Scaling: Prefer one ingest leader; CDN readers may scale only against shared immutable storage.
- Disruption: Preserve the ingest leader or use an explicit handoff during voluntary disruption.
- Topology: Separate replicated CDN readers from the ingest leader when availability requires it.
- Operator guide:
  [docs/infrastructure/chaintracks-server.md](../infrastructure/chaintracks-server.md)

### message-box-server

- Configuration: required `SERVER_PRIVATE_KEY`, `WALLET_STORAGE_URL`; optional
  `BSV_NETWORK`, `ENABLE_FIREBASE`, `ENABLE_WEBSOCKETS`, `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `FIREBASE_SERVICE_ACCOUNT_PATH`, `HOSTING_DOMAIN`, `MESSAGE_BOX_DB_DEADLOCK_RETRIES`, `MESSAGE_BOX_DB_DEADLOCK_RETRY_BASE_MS`, `MESSAGE_BOX_DB_DEADLOCK_RETRY_MAX_MS`, `PORT`, `ROUTING_PREFIX`; secret-bearing
  `FIREBASE_SERVICE_ACCOUNT_JSON`, `OTEL_EXPORTER_OTLP_HEADERS`, `SERVER_PRIVATE_KEY`.
- Telemetry: ESM bootstrap
  `src/telemetry.ts`, logger
  `src/utils/logger.ts`, preload
  `--import ./out/src/telemetry.js`.
- Critical journeys:
- authenticate a peer and list messages
- persist and deliver a message once
- acknowledge a delivered message
- establish and use an authenticated WebSocket
- Alerts:
- message persistence succeeds but delivery or acknowledgement repeatedly fails
- authenticated WebSocket handshakes or delivery failures spike
- database serialization retries are sustained or exhaust their bounded retry budget
- wallet storage, database, or Firebase dependency failures consume error budget
- State: Knex database including message, permission, replay-claim, resource-lock, and exact-request payment-intent state, plus optional Firebase device registrations.
- Migration/startup: Migrations complete before listen; back up and verify the target schema first. The 2026-09-21 payment-intent migration changes the paid-send recovery contract and must be present before the new code accepts legacy server-delivery payments. Do not run mixed-version replicas or perform an image-only rollback after paid-send traffic; prefer roll-forward. Payment-intent rows are durable idempotency and recovery evidence and must not be pruned independently of the corresponding payment replay and message retention records.
- Backup/restore: Use consistent database snapshots plus continuous point-in-time/binlog retention and independently retained wallet transaction and audit evidence spanning each snapshot through the present. A snapshot alone is insufficient once a paid-send wallet mutation may have occurred.
- RPO starting point: 15 minutes for ordinary messages, permissions, and optional device registrations. Paid-send replay claims and payment intents require zero silent loss: reconstruct every post-snapshot row from point-in-time database logs and independent wallet/audit evidence, or keep paid sends disabled while the unresolved recovery window is reconciled.
- RTO starting point: 4 hours from verified database and wallet evidence, after paid-send reconciliation is complete or paid sends remain disabled.
- Restore validation: Before enabling paid sends, reconstruct and reconcile every post-snapshot wallet action, replay claim, and prepared, wallet_accepted, or completed intent; prove exact-request recovery without repeat wallet mutation. Then verify migration state, authenticated list/send/acknowledge, duplicate handling, and optional push delivery.
- Lifecycle status: **implemented** — SIGTERM/SIGINT disconnect authenticated WebSockets, drain HTTP, close Knex, and flush telemetry. The standalone compatibility adapter uses only the published AuthSocket public socket surface and automatically delegates to AuthSocketServer.close() when that API is available.
- Scaling: Multiple replicas require shared BRC-103 sessions, database-backed rate limits, and a verified WebSocket routing strategy.
- Disruption: Preserve at least one ready replica only after shared session and WebSocket behavior is proven.
- Topology: Spread replicas after shared-state requirements are met; otherwise operate as an explicit singleton.
- Operator guide:
  [infra/message-box-server/DEPLOYING.md](https://github.com/bsv-blockchain/ts-stack/blob/main/infra/message-box-server/DEPLOYING.md)

### overlay-server

- Configuration: required `ARC_CALLBACK_TOKEN`, `HOSTING_URL`, `KNEX_URL`, `MONGO_URL`, `NETWORK`, `NODE_NAME`, `SERVER_PRIVATE_KEY`, `WALLET_STORAGE_URL`; optional
  `ADMIN_TOKEN`, `ARCADE_API_KEY`, `ARCADE_DEPLOYMENT_ID`, `ARCADE_URL`, `ARC_API_KEY`, `CHAINTRACKS_URL`, `OVERLAY_LEGACY_PROVIDERS_ENABLED`, `OVERLAY_PROOF_FALLBACK_URL`, `GASP_ENABLED`, `DISCOVERY_ROOT`; secret-bearing
  `ADMIN_TOKEN`, `ARCADE_API_KEY`, `ARC_API_KEY`, `ARC_CALLBACK_TOKEN`, `KNEX_URL`, `MONGO_URL`, `OTEL_EXPORTER_OTLP_HEADERS`, `SERVER_PRIVATE_KEY`.
- Telemetry: ESM bootstrap
  `src/telemetry.ts`, logger
  `src/logger.ts`, preload
  `--import ./dist/telemetry.js`.
- Critical journeys:
- submit and propagate a transaction without creating local-only state
- query each enabled lookup service
- ingest and classify provider callbacks
- reconcile GASP/BASM state across a reorganization
- discover SHIP/SLAP services through default SDK network presets when operating as a discovery root
- Alerts:
- readiness dependency checks fail or provider callback processing errors repeat
- unproven rows age beyond policy or maintenance repeatedly fails
- BASM tip, reorg stream, or GASP synchronization becomes stale
- State: Knex transaction state and MongoDB lookup-service state.
- Migration/startup: Stop writes and complete every Overlay migration before listen. Before the 2026-09-17 topical-uniqueness migration, preflight exact duplicate output keys (txid, outputIndex, topic) and applied-transaction keys (txid, topic); reconcile each duplicate from transaction, topic, and lookup evidence rather than auto-deleting security state. Apply that migration before the additive 2026-09-20 spentBy migration, then verify the constraints and column before restoring writes. Preserve both stores and the spent/spentBy relationship as one release boundary. Prefer roll-forward: an old image does not know these migration names, so a bare prior-digest rollback can fail migration-list validation. To restore an old image, stop writes and either use the new migration source to reverse spentBy and topical uniqueness in reverse order after exporting and reconciling all spend evidence, or restore coordinated pre-migration MySQL and MongoDB backups.
- Backup/restore: Take a coordinated, restorable MySQL and MongoDB backup before schema or image changes, with point-in-time logs or equivalent evidence spanning the maintenance window. Retain output spent and spentBy values together so recovery or rollback cannot erase which transaction consumed an output.
- RPO starting point: 15 minutes across a coordinated SQL and MongoDB backup boundary, provided output spent/spentBy evidence remains mutually consistent; keep writes disabled while any recovery gap is reconciled.
- RTO starting point: 4 hours from mutually consistent backups and verified provider configuration.
- Restore validation: Verify schema versions, the topical unique constraints, absence of exact duplicate output and applied-transaction keys, and consistent spent/spentBy evidence before enabling writes. Then verify topic and lookup counts, submit/lookup, provider callbacks, GASP/BASM anchors, and readiness.
- Lifecycle status: **implemented** — SIGTERM/SIGINT idempotently stop synchronization and maintenance work, drain HTTP, close Knex and MongoDB, and flush telemetry. The standalone compatibility adapter delegates to OverlayExpress.close() when available without requiring an unpublished dependency.
- Scaling: Background GASP/BASM/maintenance ownership and BRC-103 sessions must be coordinated before adding replicas.
- Disruption: Operate as a singleton unless leader election and shared sessions are proven; record a maintenance window for voluntary disruption.
- Topology: After coordination is implemented, spread ready replicas and database replicas across independent failure domains.
- Operator guide:
  [infra/overlay-server/deploy/README.md](https://github.com/bsv-blockchain/ts-stack/blob/main/infra/overlay-server/deploy/README.md)

### uhrp-server-basic

- Configuration: required `BSV_NETWORK`, `SERVER_PRIVATE_KEY`, `WALLET_STORAGE_URL`; optional
  `CHIRP_COMMIT_CACHE_OBJECTS`, `CHIRP_COMMIT_CACHE_ROOTS`, `CHIRP_COMMIT_CACHE_SECONDS`, `CHIRP_DATA_DIR`, `CHIRP_GC_INTERVAL_MS`, `CHIRP_GC_MAX_ENTRIES`, `CHIRP_MAX_LOGICAL_BYTES`, `CHIRP_MAX_OBJECTS`, `CHIRP_MAX_RETENTION_SECONDS`, `CHIRP_OBJECT_MAX_BODY_BYTES`, `CHIRP_STAGING_SECONDS`, `HOSTING_DOMAIN`, `HTTP_PORT`, `MIN_HOSTING_MINUTES`, `PRICE_PER_GB_MO`; secret-bearing
  `OTEL_EXPORTER_OTLP_HEADERS`, `SERVER_PRIVATE_KEY`.
- Telemetry: CJS bootstrap
  `src/telemetry.ts`, logger
  `src/logger.ts`, preload
  `--require ./out/src/telemetry.js`.
- Critical journeys:
- quote and authenticate an upload
- persist and retrieve content without hash drift
- renew retained content
- stage, validate, advertise, retrieve, and renew a complete CHIRP closure
- Alerts:
- content write, hash verification, retrieval, or renewal failures repeat
- filesystem capacity or inode headroom crosses operator thresholds
- wallet storage authentication or payment failures consume error budget
- State: Local UHRP files plus CHIRP objects, sessions, and root records under the configured persistent storage directories.
- Migration/startup: No destructive schema migration; provision persistent CHIRP_DATA_DIR capacity and preserve existing file and metadata consistency.
- Backup/restore: Snapshot the complete storage directory and verify hashes before restore.
- RPO starting point: 1 hour or the accepted paid-content durability window, whichever is stricter.
- RTO starting point: 4 hours from a verified filesystem snapshot and wallet configuration.
- Restore validation: Verify legacy upload/download/renew, a complete CHIRP closure and root advertisement, sample object hashes and metadata, wallet authentication, and capacity.
- Lifecycle status: **implemented** — SIGTERM/SIGINT remove readiness, drain HTTP, destroy the cached wallet client, and flush telemetry.
- Scaling: Use one writer unless content and metadata live on a concurrency-safe shared filesystem and rate limits are shared.
- Disruption: Protect the writer or schedule a maintenance window; never overlap independent local filesystems behind one hostname.
- Topology: Replicate only with a storage design that preserves hash-addressed consistency.
- Operator guide:
  [docs/infrastructure/uhrp-server-basic.md](../infrastructure/uhrp-server-basic.md)

### uhrp-server-cloud-bucket

- Configuration: required `BSV_NETWORK`, `GCP_BUCKET_NAME`, `GOOGLE_PROJECT_ID`, `SERVER_PRIVATE_KEY`, `WALLET_STORAGE_URL`; optional
  `CHIRP_COMMIT_CACHE_OBJECTS`, `CHIRP_COMMIT_CACHE_ROOTS`, `CHIRP_COMMIT_CACHE_SECONDS`, `CHIRP_GC_INTERVAL_MS`, `CHIRP_GC_MAX_ENTRIES`, `CHIRP_MAX_LOGICAL_BYTES`, `CHIRP_MAX_OBJECTS`, `CHIRP_MAX_RETENTION_SECONDS`, `CHIRP_OBJECT_MAX_BODY_BYTES`, `CHIRP_STAGING_SECONDS`, `GCP_STORAGE_CREDS`, `HOSTING_DOMAIN`, `HTTP_PORT`, `MIN_HOSTING_MINUTES`, `PRICE_PER_GB_MO`; secret-bearing
  `GCP_STORAGE_CREDS`, `OTEL_EXPORTER_OTLP_HEADERS`, `SERVER_PRIVATE_KEY`.
- Telemetry: CJS bootstrap
  `src/telemetry.ts`, logger
  `src/logger.ts`, preload
  `--require ./out/src/telemetry.js`.
- Critical journeys:
- quote and authenticate a cloud upload
- persist and retrieve an object without hash drift
- renew retained content
- stage, validate, advertise, retrieve, and renew a complete CHIRP closure
- Alerts:
- bucket authorization, write, read, metadata, or retention failures repeat
- provider quota, throttling, versioning, or replication health degrades
- wallet storage authentication or payment failures consume error budget
- State: Cloud bucket UHRP objects plus CHIRP objects, sessions, and root records in the additive chirp/v1 namespace.
- Migration/startup: No destructive schema migration; grant the runtime identity access to the additive chirp/v1 namespace and validate provider configuration before listen.
- Backup/restore: Use provider versioning/replication and verify object hashes and retention policy.
- RPO starting point: 1 hour or the configured provider replication objective, whichever is stricter.
- RTO starting point: 4 hours from provider replicas/versioning and verified wallet configuration.
- Restore validation: Verify legacy upload/download/renew, a complete CHIRP closure and root advertisement, object hashes, metadata, retention, and provider IAM boundaries.
- Lifecycle status: **implemented** — SIGTERM/SIGINT remove readiness, drain HTTP, destroy the cached wallet client, and flush telemetry.
- Scaling: Multiple replicas require shared rate limits and a cloud provider configuration safe for concurrent writers.
- Disruption: Preserve at least one ready replica after shared rate-limit behavior is verified.
- Topology: Spread replicas independently from the bucket's own regional durability boundary.
- Operator guide:
  [docs/infrastructure/uhrp-server-cloud-bucket.md](../infrastructure/uhrp-server-cloud-bucket.md)

### wab

- Configuration: required `BSV_NETWORK`, `DB_HOST`, `DB_NAME`, `DB_PASS`, `DB_PORT`, `DB_USER`, `SERVER_PRIVATE_KEY`, `SHARE_ENCRYPTION_KEY`, `STORAGE_URL`; optional
  `COMMISSION_FEE`, `DB_CLIENT`, `PORT`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID`, `WAB_ADMIN_RATE_LIMIT_MAX`, `WAB_ADMIN_RATE_LIMIT_WINDOW_MS`, `WAB_ADMIN_TOKEN`, `WAB_PRESENTATION_KEY_ENCRYPTION_KEY`, `WAB_PRESENTATION_KEY_ENCRYPTION_MODE`, `WAB_DEMO_AUTH_SECRET`; secret-bearing
  `DB_PASS`, `OTEL_EXPORTER_OTLP_HEADERS`, `SERVER_PRIVATE_KEY`, `SHARE_ENCRYPTION_KEY`, `TWILIO_AUTH_TOKEN`, `WAB_ADMIN_TOKEN`, `WAB_PRESENTATION_KEY_ENCRYPTION_KEY`, `WAB_DEMO_AUTH_SECRET`.
- Telemetry: CJS bootstrap
  `src/telemetry.ts`, logger
  `src/logger.ts`, preload
  `--require ./dist/telemetry.js`.
- Critical journeys:
- start and complete an authentication challenge
- resume and finalize an interrupted WAB-to-UMP account registration
- pin a verified legacy UMP outpoint and clear the pin after recovery
- verify, commit, and if necessary restore a phone-number association change
- reconcile presentation-key ciphertext and keyed lookups before listen
- store, retrieve, update, and delete encrypted shares
- link, unlink, and delete an identity safely
- Alerts:
- SMS challenge, completion, replay, or abuse-control failures spike
- share encryption, retrieval, or deletion failures repeat
- database migration or pool failures consume error budget
- State: Authentication, identity-link, pending-registration, UMP-pin, phone-change authorization/history, share, deletion-intent, and faucet database tables.
- Migration/startup: Migrations complete before listen. The pending-registration column and presentation-key vault columns are additive. Roll out the new registration routes before relying on interrupted-signup recovery; use legacy then dual-write vault mode and perform an explicit encrypted cutover only after old replicas are drained and reconciliation succeeds. The faucet-claim backfill is not mixed-version compatible: block traffic, drain and stop every old replica, take a restorable backup, apply the migration with one new replica, then deploy only the new image before restoring traffic. Never run an old image against the migrated database; roll forward or restore the old image and pre-migration database together while stopped.
- Backup/restore: Take an encrypted database snapshot, retain the presentation-key vault key separately, and retain point-in-time database logs plus wallet/audit evidence sufficient to reconstruct every faucet claim and payment after the snapshot without logging secrets.
- RPO starting point: 15 minutes for authentication and encrypted share state; zero silent loss for faucet claims and payments, because every post-snapshot wallet action must be replayed from point-in-time logs or reconciled before faucet traffic resumes.
- RTO starting point: 4 hours from a verified encrypted backup and independently retained encryption keys.
- Restore validation: Keep faucet traffic disabled while verifying migration and vault reconciliation state. Correlate every wallet action after the restored snapshot with its payment row and authentication identities, reconstruct the payment and receivedFaucet markers, or conservatively mark every plausible identity before re-enabling the faucet. Then verify legacy-client authentication completion, interrupted registration resumption/finalization, UMP pin fallback, phone takeover/restore, share round-trip, identity links, deletion, rate limits, and audit-safe logs.
- Lifecycle status: **implemented** — SIGTERM/SIGINT drain HTTP, close Knex, and flush telemetry.
- Scaling: Multiple replicas require shared rate limits and any authentication challenge/session state to remain database-backed.
- Disruption: Preserve at least one ready replica after shared abuse-control state is verified.
- Topology: Spread ready replicas and use a highly available managed or operator-owned database.
- Operator guide:
  [infra/wab/deploy/README.md](https://github.com/bsv-blockchain/ts-stack/blob/main/infra/wab/deploy/README.md)

### wallet-infra

- Configuration: required `BSV_NETWORK`, `KNEX_DB_CONNECTION`, `SERVER_PRIVATE_KEY`; optional
  `COMMISSION_FEE`, `COMMISSION_PUBLIC_KEY`, `ENABLE_NGINX`, `FEE_MODEL`, `HTTP_PORT`, `TAAL_API_KEY`, `WALLET_STORAGE_BIND_HOST`, `WALLET_STORAGE_CHAINTRACKS_URL`, `WALLET_STORAGE_GORILLAPOOL_ARC_ENABLED`, `WALLET_STORAGE_LEGACY_PROVIDERS_ENABLED`, `WALLET_STORAGE_OUTPOINT_CONNECTIONS`, `WALLET_STORAGE_RECOVER_INPUT_PROOFS`, `WALLET_STORAGE_MONITOR_START_TASKS`, `WALLET_STORAGE_MONITOR_STARTUP_TASK_MODE`, `WALLET_STORAGE_MONITOR_ADMIN_ENABLED`, `WALLET_STORAGE_MONITOR_ADMIN_HOST`, `WALLET_STORAGE_MONITOR_ADMIN_PORT`, `WALLET_STORAGE_MONITOR_ADMIN_ALLOWED_ORIGINS`, `WALLET_STORAGE_MONITOR_ADMIN_PRIVATE_KEY`, `WALLET_STORAGE_ADMIN_IDENTITY_KEYS`, `WALLET_STORAGE_MANAGED_CHANGE_MAX_OUTPUTS_PER_ACTION`, `WALLET_STORAGE_MANAGED_CHANGE_MIGRATION_INPUTS_PER_ACTION`, `WALLET_STORAGE_MANAGED_CHANGE_PENDING_COMPARISON_INPUTS`, `WALLET_STORAGE_TRUST_PROXY_HOPS`; secret-bearing
  `KNEX_DB_CONNECTION`, `OTEL_EXPORTER_OTLP_HEADERS`, `SERVER_PRIVATE_KEY`, `TAAL_API_KEY`, `WALLET_STORAGE_OUTPOINT_CONNECTIONS`, `WALLET_STORAGE_MONITOR_ADMIN_PRIVATE_KEY`.
- Telemetry: ESM bootstrap
  `src/telemetry.ts`, logger
  `src/logger.ts`, preload
  `--import ./out/src/telemetry.js`.
- Critical journeys:
- authenticate and execute representative storage RPC
- create and retrieve wallet state without schema drift
- run monitor tasks and advance proof state
- Alerts:
- storage RPC errors, authorization failures, or latency consume error budget
- monitor tasks stop, fail repeatedly, or proof state stops advancing
- database migration, pool saturation, or storage-capacity health degrades
- State: Wallet Storage database, monitor state, transactions, outputs, baskets, and certificates.
- Migration/startup: Storage migration and availability checks complete before the server starts.
- Backup/restore: Take and verify a consistent database backup before every schema or image change.
- RPO starting point: 15 minutes for wallet storage state.
- RTO starting point: 4 hours from a verified backup, identity key, and service-provider configuration.
- Restore validation: Verify schema and storage identity, authenticated RPC, representative wallet state, monitor progress, and provider connectivity.
- Lifecycle status: **implemented** — SIGTERM/SIGINT stop monitor tasks, close the optional monitor admin listener, terminate optional nginx, drain StorageServer, destroy wallet storage, and flush telemetry.
- Scaling: Operate one monitor leader; API replicas require shared sessions, rate limits, storage, and explicit monitor leadership.
- Disruption: Protect the monitor leader or perform an explicit handoff; preserve ready API capacity only after shared-state behavior is proven.
- Topology: Separate monitor leadership and its private optional admin listener from horizontally safe API capacity when production demand justifies it.
- Operator guide:
  [infra/wallet-infra/guides/kube_samples/README.md](https://github.com/bsv-blockchain/ts-stack/blob/main/infra/wallet-infra/guides/kube_samples/README.md)

### webrtpay-relay

- Configuration: required `PUBLIC_URLS`; optional
  `CLOUDFLARE_TURN_API_TOKEN`, `CLOUDFLARE_TURN_KEY_ID`, `CONNECTIONS_PER_48_PER_MINUTE`, `CONNECTIONS_PER_IP_PER_MINUTE`, `HOST`, `MAX_OVER_RATE_FRAMES`, `MAX_SOCKETS`, `MAX_UNAUTHENTICATED_SOCKETS`, `PORT`, `SIGNALS_PER_PAIR_PER_MINUTE`, `SIGNALS_PER_RECIPIENT_PER_MINUTE`, `SOCKETS_PER_48`, `SOCKETS_PER_IP`, `STUN_URLS`, `TRUSTED_IP_HEADER`, `TURN_PER_48_PER_HOUR`, `TURN_PER_HOUR`, `TURN_PER_IP_PER_HOUR`, `TURN_PROVIDER`, `TURN_SECRET`, `TURN_TTL`, `TURN_URLS`; secret-bearing
  `CLOUDFLARE_TURN_API_TOKEN`, `OTEL_EXPORTER_OTLP_HEADERS`, `TURN_SECRET`.
- Telemetry: ESM bootstrap
  `src/telemetry.ts`, logger
  `src/logger.ts`, preload
  `--import ./dist/telemetry.js`.
- Critical journeys:
- authenticate a socket by BRC-100 identity key against PUBLIC_URLS
- forward an encrypted signalling envelope to every socket of the recipient identity
- issue short-lived TURN credentials within the per-source and global budgets
- Alerts:
- authentication failures rise after a PUBLIC_URLS, proxy, or TLS change
- admission refusals (HTTP 429/503) or rate_limited replies remain saturated
- the TURN provider repeatedly fails or the hourly TURN budget is exhausted
- event-loop delay or open-socket count remains above the operator alert threshold
- State: Stateless. Sockets, authenticated identities, and rate-limit buckets live only in process memory; nothing is written to disk or a database.
- Migration/startup: No schema or data migration. Roll forward or back by replacing the image; clients reconnect and re-authenticate.
- Backup/restore: Nothing to back up. Retain the deployment configuration and the TURN secrets in the secret manager.
- RPO starting point: Not applicable: the relay holds no durable state.
- RTO starting point: Minutes: the time to start a replacement container with the same configuration and public url.
- Restore validation: Verify /health and /ready, a client authenticating against each PUBLIC_URLS entry, a signal delivered between two test identities, and TURN issuance when a provider is configured.
- Lifecycle status: **implemented** — SIGTERM/SIGINT close every WebSocket, stop the listener, and flush telemetry.
- Scaling: Run one replica per public url: two clients meet only on the same replica, and per-source limits are per process. Scale vertically with the limit variables.
- Disruption: A restart drops every socket; clients reconnect and re-authenticate. Schedule replacements when brief signalling interruption is acceptable.
- Topology: Keep the listener reachable only through the TLS-terminating proxy that sets TRUSTED_IP_HEADER.
- Operator guide:
  [docs/infrastructure/webrtpay-relay.md](../infrastructure/webrtpay-relay.md)

## Stateful example boundary

The checked-in database workloads are examples, not production database
architecture. They intentionally retain vendor initialization behavior rather
than receiving unsafe blanket application security settings. Production must
replace them with a managed database or an operator-owned stateful workload with
documented replication, backups, restore tests, upgrades, disruption handling,
capacity alerts, and credential rotation.

| Service          | Manifest                                              | Workload  | Classification         |
| ---------------- | ----------------------------------------------------- | --------- | ---------------------- |
| `overlay-server` | `infra/overlay-server/deploy/mysql-deployment.yaml`   | `mysql`   | example-not-production |
| `overlay-server` | `infra/overlay-server/deploy/mongodb-deployment.yaml` | `mongodb` | example-not-production |
| `wab`            | `infra/wab/deploy/mysql-deployment.yaml`              | `mysql`   | example-not-production |
| `wallet-infra`   | `infra/wallet-infra/guides/kube_samples/mysql.yaml`   | `mysql`   | example-not-production |

Application workloads retain non-root execution, RuntimeDefault seccomp, no
service-account token, dropped capabilities, read-only root filesystems, pinned
image digests, startup/readiness/liveness probes, resources, and the registered
termination grace. Production disruption, topology, and autoscaling choices must
follow the service-specific shared-state and leadership constraints above.

Hosted Linux/amd64 CI builds every governed image and requires non-root and health metadata, closed invalid-configuration behavior, successful startup, liveness, readiness after any startup-owned migration, credential-free wildcard CORS, one minimal public protocol transaction, and clean SIGTERM shutdown. Disposable MySQL, MongoDB, and source-built Wallet Infrastructure dependencies are used where the real service requires them; no image is pushed.

## Release and change procedure

1. Change a service, package, Dockerfile, manifest, configuration example, or
   operator guide.
2. Update `governance/service-operations.json` when configuration, secret,
   signal, SLO, alert, recovery, lifecycle, or deployment behavior changes.
3. Run `pnpm ops:docs`, then `pnpm ops:check`; run affected builds, tests,
   audits, package gates, and the full repository merge gates.
4. Release dependency candidates before consumers. The standalone Overlay and
   Message Box lifecycle adapters remain compatible with the current published
   dependencies and automatically delegate to their package-owned close APIs
   once those independently reviewed packages are available.
5. Deploy only through a separately authorized release. Record exact source and
   image digests, configuration and secret names, probe and critical-journey
   evidence, migration result, telemetry delivery, backup/restore evidence, and
   rollback compatibility.
