# CHANGELOG for `@bsv/overlay-express`

All notable changes to this project will be documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Table of Contents

- [Unreleased](#unreleased)
- [2.4.1](#241-2026-06-27)
- [2.3.0](#230-2026-05-28)
- [0.7.11](#0711-2025-08-13)

## [Unreleased]

- Prepare `2.9.0`: Adds optional script verifier configuration and accepts Arcade SEEN_MULTIPLE_NODES and STUMP_PROCESSING as successful rebroadcast states. Existing deployments retain JavaScript verification. Operators may configure a preloaded verifier; no wire or data migration is required.


- `ArcadeProvider` counts `SEEN_MULTIPLE_NODES` and `STUMP_PROCESSING` as a successful broadcast. Arcade (bsv-blockchain/broadcaster) answers a re-submit of a transaction it already holds with the stored state, so an overlay that receives a transaction after the wallet broadcast it could see these states and report a failure for a propagated or mined transaction. `PENDING_RETRY` and `UNKNOWN` still fall through to the next broadcaster. No migration.
- Add `configureScriptVerifier(verifier)` and `EngineConfig.scriptVerifier` to pass a script backend, such as a preloaded `BdkVerifier` from `@bsv/verifast`, to the engine's SPV verification. Off by default; `@bsv/verifast` is not a dependency. Additive; no migration.

- Prepare `2.8.0` with an SDK4 peer floor of `^4.0.1`; preserve all existing SDK2/3 alternatives and lower bounds. No wire or data migration.

- Added `registerRouter(path, factory)`. Registered routers mount during `start()` after the BRC-103 authentication middleware and before the admin routes and 404 handler, inheriting CORS, body parsing, response limits, and `req.auth`. Additive; no consumer migration is required.

### 2.8.0 candidate — optional durable live lookup

- Add `configureOutputLookup` and `@bsv/overlay-express/output-lookup` for explicitly
  negotiated BRC-193 companions. Authenticate raw requests before strict framing,
  retain capability/profile binding, apply current disclosure checks, and bound
  request/response bytes, long polls and physical work.
- Share host authentication and request capacity, require matching wallet identity,
  and mount private routes before generic parsers and payload logging. Existing
  finite routes and default startup behavior remain unchanged.
- Preserve legacy ESM/CJS root loading and strict consumer declarations with SDK
  2.8.9 by loading the optional adapter lazily. The new feature requires SDK 3.3.0.
- Document SQLite provider composition, explicit recovery, retention and ownership;
  include packed public-interface examples and actual authenticated HTTP tests.

- Advance the packed Overlay dependency for opt-in retained admission history; this package does not enable retention or change existing defaults.

- Page bounded discovery overflow probes in chunks of at most 1000 without silently truncating the engine ceiling.

### 2.7.2 candidate — outbound and deployment hardening

- Serialize GASP route errors through the configured logger as one escaped field; HTTP error responses, public APIs and wire behavior are unchanged.

- Updates the packed workspace dependency candidate for the additive overlay persistence contract. Runtime behavior and defaults are unchanged; no consumer migration is required.
- Validated BASM heights, hashes and txid sets while retaining numeric-string
  heights, public CORS, topic-free raw transactions, configured limits and sync
  defaults. Added explicit unsupported-capability codes and optional trusted
  full-block transaction counts on injected header resolvers. No deployment or
  storage migration is required.

### Added

- Added the `ttn` runtime network, TTN SHIP/SLAP roots, and explicit
  ChainTracks requirements for TerraTestNet nodes using Arcade propagation.
- Added `configureEdgePolicy` for public/allowlisted browser access, bounded
  JSON and binary bodies, concurrency, Node HTTP timeouts, and configurable
  CSP/browser response headers.

### Changed

- Harden provider-chain terminal/fallback failure reporting and preserve the
  public positional and synchronization configuration contracts while
  simplifying their declarations.
- Add direct constructor configuration for the same bounded operational and
  edge policies exposed by the configure methods.
- Public protocol endpoints now allow credential-free cross-origin browser
  calls by default. Operators can opt into exact origins or disable
  Origin-bearing calls.
- Verbose request logging records redacted headers and body size/type metadata
  instead of request bodies.
- Ship the Express declaration dependency required to typecheck the packed
  server API in a clean TypeScript consumer.

### Deprecated

- (List features that are in the process of being phased out or replaced.)

### Removed

- (Indicate features or capabilities that were taken out of the project.)

### Fixed

- Health and route failures no longer return internal exception messages.
- Browser preflights now accept additive well-formed request headers by
  default, while an explicit `OVERLAY_CORS_ALLOWED_HEADERS` value remains a
  strict operator allowlist.

### Security

- Require DNS-pinned public HTTPS, disabled redirects, finite deadlines, and
  bounded response bodies for outbound Arcade, Chaintracks, webhook, and
  monitor traffic; private or plaintext destinations require an explicit
  development policy.
- Require a callback token of at least 32 bytes before `/arc-ingest` is
  enabled, verify canonical reorganization data, and bound health, search,
  monitor, ban, discovery, and janitor work.
- Sanitize the administration UI, apply CSP and no-store controls, and keep
  detailed health information opt-in.

- Added body, concurrency, connection-timeout, parser-error, and browser-header
  baselines to every route.
- Administrative Bearer tokens are compared in constant time.
- Janitor health probes now reject HTTP, redirects, credentials,
  query/fragment components, non-standard ports, and private or special IP
  literals unless the local-development override is explicitly enabled.

---

## [2.10.0] - 2026-12-31

- Adds optional network acceptance checks for Arcade and ARC so overlays can defer admission when a provider only acknowledges intake.

  Migration: No consumer migration is required. To opt in, set `requireNetworkAcceptance` on the engine configuration or Arcade provider and keep broadcast failures enabled.

## [2.9.3] - 2026-12-20

- Fix npm installs with Wallet Toolbox Client 3.x. The React components and permission modules also retain their existing 2.x peer ranges. Amountinator, Wallet Helper, Overlay Discovery Services and Overlay Express now pack the 3.x client as a runtime dependency.

  Migration: Existing 2.x hosts can keep their client. Before upgrading a wallet to 3.x, check its storage URL against the Wallet Toolbox migration guidance for its chain.

## [2.9.2] - 2026-12-10

- Use MongoDB Node.js driver 7.9.1 in the workspace and MongoDB Memory Server 12 for integration tests. This removes driver versions affected by the published SRV validation, operation timeout, and credential handling advisories while preserving the existing MongoDB peer range for consumers.

  Migration: No application migration is required. Deployments should rebuild from the updated lockfile to receive the patched driver; the public API and storage format are unchanged.

## [2.9.1] - 2026-11-26

- /arc-ingest answers 503 instead of 202 to a MINED or IMMUTABLE callback that carries no Merkle path, so Arcade retries it with the stored path instead of treating the callback as delivered and leaving the transaction unproven.

  Migration: No consumer migration is required.

## [2.4.1] - 2026-06-27

### Added

- Added Arcade-first transaction propagation and proof lookup, with standard Arc
  broadcast as fallback when both providers are configured.
- Added go-chaintracks-compatible Chaintracks configuration for header lookup and
  BASM reorg SSE; Arcade-mounted Chaintracks defaults to `/chaintracks/v2`.
- Added active `OverlayMonitor` maintenance actions for BASM sync, unproven
  refresh-before-evict, and janitor runs.
- Added admin endpoints for proof refresh and unproven transaction maintenance.

### Changed

- Provider callbacks now classify terminal invalid and double-spend outcomes so
  rejected transactions can be evicted from admitted overlay state.
- Production overlay-server wiring now defaults to strict broadcast admission
  (`throwOnBroadcastFailure=true`) unless explicitly overridden.

---

## [2.3.0] - 2026-05-28

### Added

- Added `OverlayMonitor`, a reusable worker for probing Overlay Express `/lookup`
  responses and reporting BEEF proof-shape bloat.

### Fixed

- ARC broadcasts now include an explicit `/arc-ingest` callback URL, with optional
  callback-token validation for deployments that configure one.

---

## [0.7.11] - 2025-08-13

### Added

- Healthcheck endpoint

---

### Template for New Releases:

Replace `X.X.X` with the new version number and `YYYY-MM-DD` with the release date:

```
## [X.X.X] - YYYY-MM-DD

### Added
-

### Changed
-

### Deprecated
-

### Removed
-

### Fixed
-

### Security
-
```

Use this template as the starting point for each new version. Always update the "Unreleased" section with changes as they're implemented, and then move them under the new version header when that version is released.
