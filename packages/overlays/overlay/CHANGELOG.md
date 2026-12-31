# CHANGELOG for `@bsv/overlay`

All notable changes to this project will be documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Table of Contents

- [Unreleased](#unreleased)
- [2.1.1 - 2026-06-27](#211---2026-06-27)
- [0.6.0 - 2025-12-17](#060---2025-12-17)
- [0.5.4 - 2025-12-16](#054---2025-12-16)
- [0.5.3 - 2025-11-11](#053---2025-11-11)
- [0.5.0 - 2025-10-21](#050---2025-10-21)
- [0.4.8 - 2025-09-29](#048---2025-09-29)
- [0.4.7 - 2025-09-26](#047---2025-09-26)
- [0.4.6 - 2025-07-30](#046---2025-07-30)
- [0.4.5 - 2025-07-24](#111---2025-07-24)
- [0.4.4 - 2025-07-22](#111---2025-07-22)
- [0.4.3 - 2025-07-18](#110---2025-07-18)
- [0.0.1 - YYYY-MM-DD](#100---yyyy-mm-dd)

## [Unreleased]

- Prepare `2.8.0`: Adds an optional script verifier backend for transaction and GASP SPV checks while keeping the JavaScript verifier as the default. Existing constructors keep the default verifier. Operators may pass a preloaded BdkVerifier as the final optional Engine argument.


- Add an optional `scriptVerifier` (last `Engine` constructor argument) used for SPV verification in `submit` and GASP graph anchoring, for example a preloaded `BdkVerifier` from `@bsv/verifast` (about 11x less CPU per input script than the default interpreter). Omitted, scripts are verified by the SDK interpreter exactly as before. Additive; no migration.

- Prepare `2.7.0` with an SDK4 peer floor of `^4.0.1`; preserve all existing SDK2/3 alternatives and lower bounds. No wire or data migration.

- Add an explicit Mongo retained-admission history option and trusted scoped reader. Preserve default receipt bytes, existing public receipt shape, legacy retry behavior and database validators; old receipts without provenance remain unresolved. Bound the complete opt-in record before effects.
- SHIP/SLAP advertisement validation accepts topic and service names with
  digits, up to 256 bytes, matching the `@bsv/sdk` overlay name grammar and the
  BRC-207 per-asset names (`tm_color_<txid>_<vout>`, `ls_color_<txid>_<vout>`).
  Names accepted before are still accepted; no migration is required.

- Normalize unconfirmed SQL NULL output heights to absent metadata; retain strict validation of every non-null height.

- Adds an optional `Engine.onTopicFailed` reporter and the exported
  `TopicFailureReporter` type. `submit` already records a per-topic validation
  failure in `failedTopics` and returns `{ outputsToAdmit: [], coinsToRetain: [] }`
  for that topic, which is the same STEAK as a duplicate or an empty admission;
  the reporter receives the topic, the error, the txid and the submission mode
  so a host can distinguish them. Unset by default, invoked inside a try/catch,
  and no constructor parameter is added. No migration is required.
- Adds optional atomic admission/receipt and recovery contracts with portable identity, exact integer and fencing fixtures. Existing Engine/Knex paths are unchanged; no migration is required.
- Adds `storageHasAdmission` for the optional `Storage.admission` field.
- Adds an opt-in MongoDB schema, payload-publication, reference-guard, and
  payload-GC foundation behind an optional `mongodb` peer. It does not activate
  MongoDB as the overlay default or select a new SQL adapter.
- Adds an opt-in Mongo `AdmissionStorage` adapter and Engine submit path that
  uses `commitAdmission` when `overlay-admission-v1` is advertised, with
  enlisted same-session indexes or a durable projection outbox, majority ACK,
  and SQL/Knex compatibility retained.
- Added bounded BASM JSON peer validation, classified capability/resource errors,
  canonical header and optional full-block-count position checks, and explicit
  position assurance in sync reports. Fixed default forward pages to fit the
  public server's 1,000-anchor limit. Claimed admitted-list indices are bound to
  the compound path even when every remote txid is already local. Inclusion uses
  chain-tracker root/height rather than coinbase maturity, so BASM admission
  submits in the `historical-tx-no-spv` mode and topic managers that branch on
  the submission mode observe it for BASM-admitted transactions; the public
  `historical-tx` mode keeps full SPV verification. Heights where the topic
  admitted nothing (BRC-136 `k = 0`, zero BASM root) are checked without a proof
  request instead of aborting the sync. Historical sync
  refuses an untrusted TAC prefix; durable bootstrap, chunked recovery and topic
  status remain pending. No storage migration or automatic sync activation is
  included.

### Added
- (Include new features or significant user-visible enhancements here.)

### Changed
- (Detail modifications that are non-breaking but relevant to the end-users.)

### Deprecated
- (List features that are in the process of being phased out or replaced.)

### Removed
- (Indicate features or capabilities that were taken out of the project.)

### Fixed
- (Document bugs that were fixed since the last release.)
- Exclude already-applied (dupe) topics from the Mongo admission plan's
  identity, decisions and commit, instead of resubmitting them for admission.
  A dupe topic no longer reaches `commitAdmission`; when every remaining
  topic is a dupe or a failure, `Engine.submit` returns the in-memory STEAK
  without building or committing a plan at all, and on a mixed submission
  only the genuinely new topics are committed while the STEAK still reports
  the dupe as accepted-with-nothing-new. Previously a resubmitted dupe was
  still treated as accepted and given a decision, which
  `MongoAdmissionStorage.assertAppliedAvailable` rejects whenever that topic
  was already applied under a different admission operation — breaking
  historical-then-live resubmits and multi-topic retries with
  `Overlay admission rejected: invalid-plan` or `digest-mismatch`.
- `MongoOverlayStorage` no longer maps an evicted output document to a live
  `Output`. `toOutput` now returns `null` for a `state: 'evicted'` document
  (evictions persist their row for audit/history, they do not delete it),
  and every read path (`findOutput`, `findOutputsForTransaction`,
  `findUTXOsForTopic`) drops a `null` mapping the same way it already
  excludes `evicted` at the query level, so a future read path that forgets
  that query-level filter cannot resurface an evicted UTXO as unspent.
  `findOutput`/`findOutputsForTransaction` also hydrate `outputsConsumed`
  and `consumedBy` from the `consumptionEdges` persisted by the admission
  commit (or by `updateConsumedBy` on the classic path) instead of always
  returning them empty, so Engine history/delete paths can see consumption
  edges written during admission.

### Security
- Authenticate canonical SHIP advertisements, bind their one-satoshi output,
  transaction ID, and requested topic, and reject forged tracker results before
  selecting a GASP synchronization endpoint.

---

## [2.9.0] - 2026-12-31

- GASP completes a graph from the receiver's storage when an unproven output spends an output the receiver already holds. Such an input is not requested from the peer, so it is read from storage when the graph is validated and finalised, instead of failing with "Required input node for unproven parent not found".

  Migration: No consumer migration is required.

- KnexStorage now applies a submission's local writes in one SQL transaction.
  Lookup callbacks run after successful apply. The optional
  `onLookupNotificationFailed` hook identifies the service and output to repair
  without submitting another transaction. Fresh PostgreSQL installations use
  compatible binary columns and bigint output scores are read without rounding.

  Migration: No consumer migration is required. Use the root Knex client for post-commit callbacks. Injected storage can opt into `withSubmissionTransaction`. Existing partial writes require independent reconciliation.

## [2.8.3] - 2026-12-10

- Use MongoDB Node.js driver 7.9.1 in the workspace and MongoDB Memory Server 12 for integration tests. This removes driver versions affected by the published SRV validation, operation timeout, and credential handling advisories while preserving the existing MongoDB peer range for consumers.

  Migration: No application migration is required. Deployments should rebuild from the updated lockfile to receive the patched driver; the public API and storage format are unchanged.

## [2.8.2] - 2026-12-01

- GASP replays each transaction once when a graph contains several of its outputs. Validation and finalisation process each funding transaction before its spenders.

  Migration: No consumer migration is required.

## [2.8.1] - 2026-11-26

- Proof ingest now records a Merkle proof for a transaction a topic applied without storing any of its outputs (for example a spend accepted only for the coin it consumed), so its applied rows become proven and enter BRC-136 anchors instead of handleNewMerkleProof throwing and /arc-ingest answering 400.

  Migration: No consumer migration is required.

- Stores an ancestor's Merkle proof when a descendant output's stored BEEF already ends at a proven transaction that spends the ancestor or a bound descendant of it, skipping that descendant instead of throwing and leaving the ancestor's proof unstored; a BEEF that carries the ancestor is updated as before and other incomplete BEEFs still fail without writing.

  Migration: No consumer migration is required.

- Knex storage widens outputs.satoshis to a 64-bit integer on MySQL and Postgres, so an admitted output above 2,147,483,647 satoshis is stored exactly instead of being clamped (MySQL) or failing to insert after broadcast (Postgres).

  Migration: Run the new satoshis-width migration from KnexStorageMigrations (overlay-express runs them at start). MySQL and Postgres rewrite the outputs table to change the column type, and Postgres blocks reads and writes on it meanwhile. Outputs MySQL already clamped to 2,147,483,647 satoshis are not corrected. No API or wire change.

## [2.1.1] - 2026-06-27

### Added
- Added BASM unproven transaction maintenance helpers that refresh proofs before
  evicting rows that remain unproven past the configured block threshold.
- Added applied-transaction eviction support for provider-confirmed terminal
  invalidation such as double spends.

### Changed
- Reorg and unproven lifecycle documentation now describes refresh-before-evict
  maintenance and provider invalidation behavior.

---

## [0.6.0] - 2025-12-17

### Fixed

- Added a slot based rate limiting mechanism to prevent excessive API calls and excessive database connections and insertions. This improves system stability under high load.


## [0.5.4] - 2025-12-16

### Changed
- Check if transaction is already on-chain before attempting broadcast.

---

## [0.5.4] - 2025-12-12

### Added
- Documentation for developers using the overlay system.

---

## [0.5.3] - 2025-11-11

### Changed
- Moved broadcast before storage engine data updates in-case of broadcast failures.
- DB index to improve performance on UTXO lookups.

---

## [0.5.0] - 2025-10-21

### Changed
- Improved performance of BEEF hydration
- Added check for invalid input index and new deps in history traversal.
- Upgrade ts-sdk deps
- Updated Engine for GASP sync - ensures that includeBeef is set to true when finding an output, since hydrate() requires it.

## [0.4.5] - 2025-07-30

### Added
- Support suppressing ship/slap advertisements.

---

## [0.4.4] - 2025-07-22

### Changed

- score column type changed from float to bigint to handle large timestamp values

---

## [0.4.3] - 2025-07-18

### Changed

- Updated @bsv/sdk and @bsv/gasp-core deps
- Added score to outputs in the storage engine and across all methods which list outputs, to match gasp-core dep.

## [0.0.1] - YYYY-MM-DD

### Added
- Initial release of the BSV Blockchain Overlay Services Engine.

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
