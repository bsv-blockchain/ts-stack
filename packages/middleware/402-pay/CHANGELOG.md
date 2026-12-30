# Changelog

## [Unreleased]

- Prepare `0.3.6`: Refreshes packed Apache-2.0 license, notice, patent and incorporated-material attribution files. No API, wire or data migration is required. Redistributors must retain the included license and notice files.


- Prepare `0.3.5` with an SDK4 peer floor of `^4.0.1`; preserve all existing SDK2/3 alternatives and lower bounds. No wire or data migration.

- Prepare `0.3.4` as a dependency-manifest patch candidate; retain existing APIs, peer ranges, defaults and migration requirements.

### 0.3.2 candidate — replay-safe Atomic BEEF payments

### Maintenance

- Align the development-only Vitest runner and V8 coverage provider at 4.1.11.
  Consumer APIs and payment protocol behavior are unchanged.

### Security

- Bind route pricing and wallet internalization to the BRC-95 Atomic BEEF
  subject, reduce legacy over-inclusive envelopes to that subject's dependency
  closure, reject trailing bytes and plain BEEF, and require an affirmative
  wallet acceptance before serving paid content.
- Add an independent bounded atomic transaction replay claim so wallets that
  omit the non-public `isMerge` detail cannot authorize duplicate access.
  Multi-process and multi-node deployments must inject the same durable atomic
  `PaymentReplayStore` in every serving process.
- Preserve the actual overpayment in middleware receipts, keep diagnostics
  opt-in and redacted, and return an unchallenged HTTP 503 after ambiguous
  wallet or replay-store failures so a client is not induced to spend twice.

## [0.4.0] - 2026-12-29

- Pass a BRC-100 originator from 402-pay wallet calls, defaulting to the payment URL host and accepting an optional caller originator.

  Migration: No consumer migration is required. Existing callers keep working; wallets now receive the URL host instead of a scheme-prefixed origin. Callers may pass originator to identify the paying application.

## [0.3.7] - 2026-12-20

- The test toolchains use patched Vitest 4.1.12 or 5.1.2 with matching coverage packages. This changes development dependencies only.

  Migration: No application changes are required. Contributors should reinstall the frozen workspace dependencies before running the test suites.

## [0.1.0] - 2026-04-04

### Added

- `create402Fetch` client wrapper — automatically handles 402 responses, constructs BRC-29 payments, and retries with `x-bsv-nonce`/`x-bsv-time` headers
- `createPaymentMiddleware` Express-compatible server middleware — validates payment headers, enforces 30s freshness window, internalizes payment via wallet
- `validatePayment` and `send402` server primitives for framework-agnostic use
- Shared `HEADERS` constants and `DEFAULT_PAYMENT_WINDOW_MS` in `constants.ts`
