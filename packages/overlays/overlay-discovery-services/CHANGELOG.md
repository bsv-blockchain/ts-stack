# CHANGELOG for `@bsv/overlay-discovery-services`

## 2.2.7 (unreleased)

- Refresh packed first-party dependency ranges for the next wallet interoperability release; no independent API migration.

All notable changes to this project will be documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Table of Contents

- [Unreleased](#unreleased)
- [1.6.1 - 2026-02-05](#161---2026-02-05)

## [Unreleased]

- Prepare `2.2.10`: Refreshes packed Apache-2.0 license, notice, patent and incorporated-material attribution files. No API, wire or data migration is required. Redistributors must retain the included license and notice files.


- Prepare `2.2.9` with an SDK4 peer floor of `^4.0.1`; preserve all existing SDK2/3 alternatives and lower bounds. No wire or data migration.

- Prepare `2.2.8` as a dependency-manifest patch candidate; retain existing APIs, peer ranges, defaults and migration requirements.

- Advance the packed Overlay dependency for opt-in retained admission history; this package does not enable retention or change existing defaults.
- `isValidTopicOrServiceName`, SHIP/SLAP admission, `WalletAdvertiser` and the
  SHIP/SLAP lookup filters accept topic and service names with digits, up to
  256 bytes, matching the `@bsv/sdk` overlay name grammar and the BRC-207
  per-asset names (`tm_color_<txid>_<vout>`, `ls_color_<txid>_<vout>`). Names
  accepted before are still accepted; no migration is required.

- Order equal creation timestamps by unique MongoDB _id for stable discovery pagination.

- Updates the packed workspace dependency candidate for the additive overlay persistence contract. Runtime behavior and defaults are unchanged; no consumer migration is required.
- Advances the packed overlay dependency candidate for BASM validation hardening.
  Package runtime behavior is unchanged; no consumer migration is required.

### Added

- Support `ttn` WalletAdvertiser instances with chain-isolated TerraTestNet
  lookup routing and TTN wallet services.

### Changed

- Preserve the historical plain `Error` contract for malformed lookup queries
  while validating every optional topics-array element.
- Share SHIP/SLAP admittance logging without changing emitted messages.
- Clarify that `WalletAdvertiser.findAllAdvertisements()` reconciles only the
  current wallet identity's authenticated advertisements, while SHIP/SLAP
  lookup services discover other identities.
- Mark the retained public `WalletAdvertiser.privateKey` property as a
  compatibility-only root secret that must never cross a trust boundary.

### Deprecated

- (List features that are in the process of being phased out or replaced.)

### Removed

- (Indicate features or capabilities that were taken out of the project.)

### Fixed

- Make a zero lookup limit return zero rows instead of MongoDB's special
  unbounded result, and document the 1,000-row result ceiling.

### Security

- Reject punycode host labels explicitly instead of relying on Node's evolving
  URL parser validation for advertisable transport endpoints.
- Authenticate lookup-returned and revoked advertisements against their exact
  canonical script, owner identity, metadata, one-satoshi output, transaction,
  and outpoint before wallet signing. Bind requested action inputs and outputs
  through the final wallet-signed transaction.
- Require canonical bounded PushDrop advertisements and revalidate lookup
  admission callbacks before indexing them.
- Require accessor-free allowlisted lookup queries, bounded strings and arrays,
  real compressed public keys, exact booleans and sort order, integer
  pagination, and a maximum of 1,000 returned records.
- Reject credentialed, fragmented, oversized, or ambiguous transport and JS8
  advertisement URIs.

---

## [2.2.13] - 2026-12-31

- Clarifies that TypeScript SDK discovery uses exactly one satoshi per SHIP and SLAP advertisement output. Shows how to submit publication and withdrawal transactions and account for cached routes.

  Migration: No consumer migration is required. Admission, routing and stored advertisements are unchanged.

## [2.2.12] - 2026-12-20

- Fix npm installs with Wallet Toolbox Client 3.x. The React components and permission modules also retain their existing 2.x peer ranges. Amountinator, Wallet Helper, Overlay Discovery Services and Overlay Express now pack the 3.x client as a runtime dependency.

  Migration: Existing 2.x hosts can keep their client. Before upgrading a wallet to 3.x, check its storage URL against the Wallet Toolbox migration guidance for its chain.

## [2.2.11] - 2026-12-10

- Use MongoDB Node.js driver 7.9.1 in the workspace and MongoDB Memory Server 12 for integration tests. This removes driver versions affected by the published SRV validation, operation timeout, and credential handling advisories while preserving the existing MongoDB peer range for consumers.

  Migration: No application migration is required. Deployments should rebuild from the updated lockfile to receive the patched driver; the public API and storage format are unchanged.

## [1.6.1] - 2026-02-05

### Changed

- Updated dependencies

---
