---
id: dependency-release-policy
title: 'Dependency and Release Policy'
kind: reference
version: '1.6.0'
last_updated: '2026-12-16'
last_verified: '2026-12-16'
review_cadence_days: 30
status: stable
tags: [reference, dependencies, security, releases]
---

# Dependency and Release Policy

This workspace keeps application code, published npm packages, and infrastructure
images on one reviewed dependency baseline. Dependency release age is advisory
and never delays installation or blocks a merge. Vulnerability audits, provenance
checks, denied dependency lifecycle scripts, and compatibility checks remain required.

## Supported toolchain

- Node.js 24.11 or newer for repository development, CI, and releases
- pnpm 10
- TypeScript 7.0.2 native compiler, with the official TypeScript 6 compatibility API for API-dependent tools
- Oxlint for TypeScript linting

CI, conformance, documentation, and release workflows run on Node.js 24.
Root and package lint are warning-free and use blocking warning denial. A new
warning is a regression, not baseline debt to be accepted or ratcheted later.
The root `.oxlintrc.json` supplies the common correctness policy and
environment-specific overrides; package lint scripts select owned source
paths and inherit that policy. Node built-ins must use the explicit `node:`
protocol. Orphaned ESLint configuration is removed rather than allowed to
suggest a second, unenforced policy.

Every published package declares `engines.node: ">=22"`. Node.js 22 is the
consumer runtime floor; Node.js 24.11 is the stricter contributor and release
toolchain. The repository-health check enforces the exact public-package
contract so new packages cannot silently omit or weaken it. Browser and React
Native entry points retain their declared non-Node runtime targets; the Node
engine field describes supported Node consumers and package tooling, not a
requirement that browsers provide Node APIs.

TypeScript 7.0.2 is the authoritative compiler for every direct `tsc` build and
workspace typecheck. TypeScript 7.0 deliberately ships without a stable
JavaScript compiler API, so the repository follows the TypeScript team's
supported side-by-side migration: `@typescript/native` provides `tsc`, while
the `typescript` dependency aliases `@typescript/typescript6` for `ts-jest`,
`ts-node`, `tsdown`, and other API consumers. The peer range remains valid
without an override, and native TypeScript 7—not the test transformer—owns the
type-correctness gate. The exact contract, removal condition, and verification
commands are documented in
[TypeScript Compiler and Tooling Boundary](./typescript-toolchain.md).

## Automation boundaries

Dependabot proposes one coordinated multi-ecosystem maintenance PR on the 1st
and 15th of each month (`stack-maintenance`, cron `0 6 1,15 * *`
America/Los_Angeles). Patch and minor updates remain automated across the root
workspace, standalone infrastructure lockfiles, deployment images, code
generators, and GitHub Actions. First-party `@bsv/*` versions remain owned by
the release graph.

Automated Dependabot security-update pull requests are disabled for the
repository; Dependabot alerts remain enabled. Advisory fixes that a compatible
release resolves arrive through the grouped PR and its lockfile refresh below,
so they can wait up to one cycle plus the seven-day release-age delay.
Maintainers remediate high and critical alerts manually without waiting for the
cycle, as well as any advisory that an in-range refresh cannot resolve (a fixed
release outside the declared range, or a lockfile whose refresh failed). The
dependency policy check rejects `applies-to: security-updates` groups while
`routineUpdates.securityUpdates.automatedPullRequests` is `false`, because such
groups would have no effect.

Dependabot version updates move direct dependencies only. The
[Dependency lockfile refresh](https://github.com/bsv-blockchain/ts-stack/blob/main/.github/workflows/dependency-refresh.yml)
workflow therefore adds one commit to the open grouped PR that re-resolves the
root `pnpm-lock.yaml` and every `infra/**/package-lock.json` to the newest
releases the committed manifests already allow, so transitive patch and
advisory fixes are reviewed in the same CI run. It runs
`node scripts/dependency-lockfile-refresh.mjs`, which:

- leaves every `package.json` unchanged and fails if anything other than a
  lockfile changes;
- never moves a first-party `@bsv/*` resolution;
- disables lifecycle scripts and runs package managers without a token;
- applies the scheduled npm cutoff with `--before` and keeps pnpm's
  trust-downgrade protection enabled, and
- refreshes each lockfile independently, committing the ones that succeed and
  failing the workflow with a per-lockfile summary for the rest.

The refresh pushes with a GitHub App installation token so the PR's CI runs on
the new head. The App needs only repository Contents read/write; the workflow
reads `vars.DEPENDENCY_REFRESH_APP_CLIENT_ID` and
`secrets.DEPENDENCY_REFRESH_APP_PRIVATE_KEY`. Once the refresh commit lands,
Dependabot stops rebasing that PR, so merge or close it before the next grouped
run. The workflow selects only the PR whose title names the `stack-maintenance`
group, so single-package Dependabot PRs on the same branch prefix (for example
security updates, if they are re-enabled) are never refreshed. To refresh
an already refreshed PR again before merge, run the workflow manually with
`force` enabled.

Standalone infrastructure uses npm `package-lock.json` files outside the pnpm
workspace. Its Dependabot entry excludes only the unrelated ancestor
`pnpm-lock.yaml` and `pnpm-workspace.yaml` support files, avoiding the updater's
sub-workspace misclassification; the root entry continues to own both files.
Use recursive filename globs (`**/pnpm-lock.yaml` and
`**/pnpm-workspace.yaml`): GitHub rejects `..` in exclusion patterns and disables
all configured update jobs when the configuration is invalid. The early
dependency policy check rejects that failure before merge. Every infrastructure
manifest and npm lockfile remains monitored. Remove this
workaround when Dependabot respects standalone npm boundaries beneath a pnpm root.

The Python code generator accepts uv >=0.11.32 so Dependabot can resolve its
locked dependency graph with the uv version supplied by GitHub. The codegen
workflow retains an explicit uv 0.11.32 pin, Python 3.12, `uv run --locked`, and
byte-for-byte generated-output verification. A resolver proposal does not
silently change the CI toolchain or authorize different generated types.

Major changes that alter a runtime, compiler, or persisted-data contract are
held from the routine grouped PR until their focused migration is ready:

- Future TypeScript compiler majors are held in both root and standalone
  infrastructure npm scopes; TypeScript 7 patch and minor maintenance remains
  eligible for the grouped update.
- Node majors are held in the governed container-base manifest so CI, release,
  and every runtime image move together.
- MySQL and MongoDB majors are held until backup/restore, supported upgrade
  paths, application compatibility, live validation, and rollback have been
  exercised.

These holds delay only semver-major updates; compatible maintenance releases
continue to flow. Removing a hold requires updating its supported-version
documentation and completing the relevant migration evidence in the program
tracker. GitHub Actions are pinned to immutable commit SHAs with accurate
release-version comments; a generated action bump is still reviewed for
permissions, runtime changes, and behavior before merge.

Dependabot is a proposal mechanism, not a reviewer or release manager. A
maintainer must establish why each change is needed, inspect changelogs and
runtime/deployment effects, remove obsolete dependencies, and require the same
tests, security analysis, and package checks as human-authored work. Bot noise,
conflicting single-package bumps, and first-party version PRs are consolidated
or closed rather than merged piecemeal. CI recognizes dependency-shaped diffs
and reports advisory evidence for release notes and necessity, runtime/build/peer
compatibility, lockfile deduplication, audit and CodeQL results, package and
consumer tests, bundle/performance impact, and affected public versions. Missing
fields produce a warning; they do not waive any security or merge gate.

The docs-site Mermaid graph selects DOMPurify 3.4.16 instead of 3.4.13 for
[GHSA-p98j-92pf-mc4p](https://github.com/advisories/GHSA-p98j-92pf-mc4p).
The reviewed [3.4.16 release](https://github.com/cure53/DOMPurify/releases/tag/3.4.16)
fits Mermaid 11.16.1's existing `^3.3.3` range and exceeds the seven-day release
age. pnpm regenerates only that package resolution, integrity and existing graph
reference; all importers, manifests and unrelated resolutions remain unchanged.
The governed bundle inventory records the same version, with its license
expression and license-file hash unchanged. This private documentation dependency does not change wallet runtime packages,
public APIs or candidate versions. Frozen installation, root checks, docs tests
and a built-site browser check qualify the ordinary Mermaid consumer. No service
or package is deployed by this source change.

The October 3 independent qualification on the application-runtime branch passed the frozen
installation and high-severity audit with no known vulnerabilities, all seven docs
unit tests, 140 source-page frontmatter/link checks and 145 built-page link checks.
Actual Chrome renders all 14 Mermaid diagrams across the wallet lifecycle and LCH
production guides without page errors. The existing license inventory and root
health checks pass; no public runtime package or version changes with this update.

## October 6 compatible audit remediation

The October 5 advisory database update identified the existing locked
`proxy-addr` 2.0.7 and `source-map-js` 1.2.1 resolutions. The workspace now
selects the upstream patched
[proxy-addr 2.0.8](https://github.com/advisories/GHSA-jqcg-44mw-7w3h) and
[source-map-js 1.2.2](https://github.com/advisories/GHSA-68fv-2mgg-jv7q)
within their parents' existing ranges. The six affected standalone server
locks also select proxy-addr 2.0.8; the Overlay lock already selected it.
Package manifests, public APIs, peers, overrides and unrelated resolutions
remain unchanged. Both patches retain their existing Node runtime floors and
dependency graph; source-map-js still has no runtime dependencies.

The proxy-addr patch was published September 15. The source-map-js patch was
published September 30 and was about 131 hours old at review: older than the
governed 24-hour floor, younger than the automatic seven-day delay for
ordinary updates. Its targeted security resolution used
`pnpm --config.minimumReleaseAge=1440 --recursive update --depth Infinity
--lockfile-only --ignore-scripts --no-save source-map-js`. This is an explicit
security selection, with the ordinary workspace default, provenance policy
and lifecycle denial preserved. No permanent age exclusion, override or
advisory dismissal was added. pnpm generated the workspace lock, and
`npm update proxy-addr --package-lock-only --ignore-scripts --audit=false
--fund=false --workspaces=false` generated each affected standalone lock.

The coherent batch must pass frozen installs, security audits, complete root
checks, affected consumers and the exact-head hosted gate before review.
Lockfile remediation does not publish a package or deploy a service. Protected
publication and normal source-owned availability, provenance and rollback
checks remain separate requirements for any later service rollout.

## Temporary CDP browser tooling repair

VeriFast's private browser qualification uses Chrome DevTools Protocol (CDP).
Puppeteer 25.11.0 dynamically loads its Chromium-BiDi adapter only for WebDriver
BiDi, which this harness does not exercise. Its unused adapter retains Zod 3,
affected by [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).
The available Puppeteer upgrade selects an adapter without the provenance
required by the existing no-downgrade policy.

An exact-parent removal excludes only `puppeteer-core@25.11.0>chromium-bidi`;
the unchanged harness retains Chrome's existing CDP default and its full browser, WASM, worker,
CSP and streaming-fallback assertions. Public package APIs, application-wallet
transports, audit thresholds and provenance protections are unchanged. The
remaining Zod 4 mutation-tooling path has a narrow patched-version floor
(`zod@>=4.0.0 <4.6.6` to 4.6.7), within its upstream API range. This avoids
refreshing unrelated Babel, Inquirer and Node-type dependencies. Its separate
owned exception is `zod4-mutation-protocol-security-floor`. body-parser's compatible patch closes
[GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828).

The owned exception `verifast-cdp-only-browser-tooling` records the evidence,
review deadline and retirement checks. Restore an explicitly supported,
provenance-verified adapter before adding BiDi tests. This removal makes no
claim to qualify BiDi. Retire it once the compatible official dependency graph
passes provenance, the full audit and the unchanged browser contract.

## Retired Metro watcher dependency repair

Metro-file-map 0.87.1 reached the braces package through micromatch, affected by
[GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm). A
temporary exact-version patch, package extension and scoped removal replaced
that path. Metro-file-map 0.87.2 and later match watched files without
micromatch, so Metro 0.87.3 removes the path upstream and the repair is retired.
The mobile platform gate now fails if metro-file-map declares micromatch or
braces again, before its packed Metro/Hermes compilation, source-map and
bundle budget checks.

The exact `metro-file-map@0.87.1` patch key also stopped every Dependabot
update of Metro with `ERR_PNPM_UNUSED_PATCH`, because pnpm rejects a patch key
that no longer matches an installed version. Key a patch by package name in
`patchedDependencies`, and keep `ignorePatchFailures: false`, so that a version
update keeps the patch and a patch that no longer applies fails the install.

## Retired Engine.IO substitution and December 1 audit remediation

The workspace selector `engine.io@<6.6.10` matched the `socket.io` range
`~6.6.0` and replaced it with the exact 6.6.10 release. That release is
affected by [GHSA-v775-f652-7rv6](https://github.com/advisories/GHSA-v775-f652-7rv6),
and the substitution stopped the frozen graph from taking a later patch. Its
removal condition was met, so the selector, its exception and its registry row
are retired together. The unmodified `socket.io` 4.8.3 range now resolves
`engine.io` 6.6.13 in the workspace and the Message Box server. The reviewed
[6.6.11](https://github.com/socketio/socket.io/releases/tag/engine.io%406.6.11),
[6.6.12](https://github.com/socketio/socket.io/releases/tag/engine.io%406.6.12) and
[6.6.13](https://github.com/socketio/socket.io/releases/tag/engine.io%406.6.13)
releases contain fixes only and keep the server API that AuthSocket consumes.
Release 6.6.13 moves its own `ws` dependency to 8.23.1 for
[GHSA-37g9-w4hg-h9qr](https://github.com/websockets/ws/security/advisories/GHSA-37g9-w4hg-h9qr);
other `ws` consumers keep their resolution.

The same change selects two more patched releases within existing ranges.
`cross-spawn` 7.1.2 replaces 7.0.6 for the critical
[GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) in the
workspace and in the Message Box, both UHRP, WAB and WebRTPay relay locks. Its
[changelog](https://github.com/moxystudio/node-cross-spawn/blob/master/CHANGELOG.md)
limits the 7.1 changes to Windows batch-file handling; dependencies and the
Node engine range are the same. `react-router` 8.5.3 replaces 8.4.0 in the
documentation site for
[GHSA-2rq8-3rm6-2w8f](https://github.com/advisories/GHSA-2rq8-3rm6-2w8f) and
[GHSA-qhgm-jj2j-75wj](https://github.com/advisories/GHSA-qhgm-jj2j-75wj), and
the site manifest floor moves to `^8.5.3`. The reviewed
[changelog](https://github.com/remix-run/react-router/blob/main/CHANGELOG.md#v853)
lists router fixes and stricter path and session validation for 8.5.1 to
8.5.3; the site build and its built-link check pass. Its peer and Node
requirements fit the existing toolchain; the two new type peers are optional
and already present. `cross-spawn` 7.1.2 was two days old at review; release age is an
advisory reminder and the provenance policy accepted the install. No public
npm package changes, and this source change does not release packages or
deploy service images.

## December 30 workspace and service lock refresh

[Engine.IO Client 6.6.9](https://github.com/socketio/socket.io/releases/tag/engine.io-client%406.6.9)
accepts the current `ws` 8.x patch. Both the workspace and Message Box now
resolve [8.23.4](https://github.com/websockets/ws/releases/tag/8.23.4)
without an override. Metro stays on the [7.x maintenance line](https://github.com/websockets/ws/releases/tag/7.5.16).
Keep the existing public API ranges and use the updated lockfiles.

The workspace and WAB resolve `js-yaml` 3.15.3 without a selector.
The workspace also takes 4.3.3. The isolated OpenAPI generator still
requires a substitution because Redocly 1.34.17 pins 4.2.0.
Use 4.3.3 there and check the generated types for drift.
The [YAML advisory](https://github.com/advisories/GHSA-2xrw-5p2q-h55j)
and [WebSocket advisory](https://github.com/advisories/GHSA-rx28-c24h-x234)
apply independently to each dependency graph.

## December 2 ws and tar advisory repair

[GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)
affects `ws` releases below 7.5.14 and 8.0.0 to 8.22.2. The workspace lock
selects `ws` 7.5.14 under Metro and 8.23.1 for the WebRTPay, wallet relay and
wallet-toolbox importers, Puppeteer and jsdom, all within their declared
ranges. `socket.io-adapter` 2.5.9 declares `ws` `^8.23.0`, so the workspace
and Message Box take it in place of 2.5.8. Six infrastructure locks select
`ws` 8.23.1. Message Box also takes `websocket-driver` 0.8.3 for the critical
[GHSA-c4gv-fww2-jp3r](https://github.com/advisories/GHSA-c4gv-fww2-jp3r),
[GHSA-v36f-rjg3-3v46](https://github.com/advisories/GHSA-v36f-rjg3-3v46) and
[GHSA-9g4r-f5gq-qjrr](https://github.com/advisories/GHSA-9g4r-f5gq-qjrr).

The Engine.IO client substitution was retired on December 30. The tar
compatibility constraint below still applies.

- `sqlite3` 6.0.1 and `node-gyp` 12 and 13 constrain `tar` to `^7`. The
  [GHSA-mhqm-9wj8-w7r4](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4)
  symlink-escape family and the related PAX parser advisories are fixed only
  in `tar` 8. A parent-scoped `tar` 8.0.2 selector was rehearsed and
  withdrawn: `node-gyp` downloads Node headers through the `tar` 7 stream
  API, which `tar` 8 removes (`TypeError: extract needs input or file`), so
  the WAB `better-sqlite3` build failed. The repair removes `sqlite3`, the
  only package that brought `tar` and `node-gyp` into either graph. The
  private wallet-toolbox examples package listed it as an unused development
  dependency. WAB used it only as the knex client for development and tests;
  those now use `better-sqlite3`, which WAB already installs through
  `@bsv/wallet-toolbox`, and the WAB image rebuilds only that binding. A WAB
  deployment that sets `DB_CLIENT=sqlite3` must set `better-sqlite3`;
  production deployments use `mysql2`.

No public npm package changes.

## December 16 dependency maintenance

The workspace now uses Vite 8.3.8, Vitest 4.1.12 and 5.1.2 with matching
coverage packages. The service locks refresh XML, protobuf and semver
dependencies without advancing any first-party package. The OpenAPI toolchain
uses kin-openapi 0.149.0, Black 26.10.1 and Redocly’s native
minimatch 5.1.9. Run `pnpm codegen:check` to compare all nine generated files.

Several upstream ranges still exclude patched releases. The following
constraints apply only until the removal tests in
`governance/repository-health/exceptions.json` pass.

- Jest, test-exclude, Stryker, Swagger and rimraf use the sync or promise
  APIs of glob 14.0.6 and named exports of minimatch 11.0.10. The standalone
  services apply the matcher substitution directly to test-exclude 7.0.2
  where it is installed. Keep the callable minimatch 3 interface for older
  consumers. For flat-cache 3, select rimraf 6.1.3, whose sync entry point
  still accepts a literal path and `glob: false`. Replacing glob 7 directly
  would break rimraf 3's callback interface.
- The typography plugin pins postcss-selector-parser 6.0.10. Limit the
  substitution to version 0.5.20 of that plugin. Select 6.1.6 for
  [GHSA-67xj-gfww-g738](https://github.com/advisories/GHSA-67xj-gfww-g738)
  and verify a Registrant production build. The qs floor is 6.16.1 for
  [GHSA-6pq8-jhm2-2vcw](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw).
- The workspace lock selects es-toolkit 1.54.0 for Mermaid and Recharts
  to address [GHSA-mc5p-3gj7-h877](https://github.com/advisories/GHSA-mc5p-3gj7-h877).
  Verify the documentation site and BTMS frontend after updates.
- Mermaid 12.4.1 no longer requires the old Chevrotain lodash-es pin.
  Retire the brace-expansion substitutions. The four Jest services now
  use minimatch 11.0.10. The older minimatch 3 and 5 callers require callable
  brace-expansion exports and resolve 1.1.22 and 2.1.8 respectively.

For each matcher update, verify that coverage discovers source files and
excludes tests in both sync and async mode, Swagger expands a wildcard to
the expected paths, and deleting a cache named `literal[1]` preserves its
sibling `literal1`. Repeat service tests and the frozen audits. If an API
contract fails, revert the affected manifest, lock and corresponding policy
entries together. Keep the affected artifact off the release path until a
compatible patch passes these checks. Service image publication and deployment
remain separate operations.

## Standalone service watchers

The basic and cloud UHRP services and WAB delegate local source watching
to `infra/dev-watch.mjs`. It starts the installed tsx CLI, watches the
service's source tree, and requests a restart on changes to `.env`. The
former Nodemon and Chokidar substitutions have been retired.

## Supply-chain controls

`pnpm-workspace.yaml` is the source of truth for installation controls:

- dependency build scripts are denied unless explicitly listed in `allowBuilds`;
- peer dependencies must be declared explicitly instead of being installed
  implicitly (including unused optional tooling peers);
- the routine automation applies its configured cooldown independently of
  installation. Release age alone does not block a reviewed pnpm install,
- first-party `@bsv/*` packages are exempt so coordinated releases can complete;
- registry provenance downgrades are rejected for recent packages; and
- `pnpm audit --audit-level=high` blocks high and critical advisories in CI and
  release jobs.

Parallel test lanes install with lifecycle scripts disabled. The wallet lanes
then rebuild only the explicitly allowlisted `better-sqlite3` binding they need;
the full build lane remains the single place that runs the workspace's approved
installation scripts.

The version-consistency gate rejects public package manifests that place test
runners, test clients, linters, documentation generators, or TypeScript build
tools in `dependencies`. Type packages remain development-only unless the
governed project inventory names one as a declaration dependency because the
published `.d.ts` surface imports that external module. A governed declaration
dependency must be shipped in `dependencies`, its corresponding runtime module
must be a dependency or peer, and clean packed consumers must typecheck it.
This keeps build-only advisory trees out of consumer installs without shipping
unresolvable public declarations.

The September 30 audit refresh also selects compatible transitive releases within
existing ranges: `engine.io` 6.6.10 in the workspace and Message Box server;
`ip-address` 10.7.1 in Message Box, both UHRP servers and WAB; `fast-uri` 3.1.8 in
Message Box; and `undici` 6.28.1 in WAB. The workspace additionally selects
`ip-address` 10.7.2, whose reviewed change since 10.7.1 only accepts the ARPA
suffix case-insensitively and without the root dot. Wallet rate-limit and CHIRP
consumer tests pass with that resolution. These generated lock changes add no
manifest ranges or overrides. All selected versions exceed the seven-day release
age. Upstream releases preserve their module and Node contracts; service suites,
AuthSocket coverage and frozen-install audits qualify the affected consumers.
The relevant upstream releases are [Engine.IO](https://github.com/socketio/socket.io/releases/tag/engine.io%406.6.10),
[ip-address](https://github.com/beaugunderson/ip-address/compare/v10.3.1...v10.7.2),
[fast-uri](https://github.com/fastify/fast-uri/releases/tag/v3.1.8) and
[Undici](https://github.com/nodejs/undici/releases/tag/v6.28.1).
Source reconciliation does not release packages or deploy service images.

The follow-up Axios audit correction selects `axios` 1.20.0 in the five existing
Message Box, UHRP basic, UHRP cloud, notifier and WAB locks. Only Axios resolution
and dependency metadata change; manifests, declared ranges, lock formats and all
other resolved versions are preserved. The already-selected `form-data` 4.0.6
satisfies the raised dependency floor. Review of the
[1.19.0](https://github.com/axios/axios/releases/tag/v1.19.0) and
[1.20.0](https://github.com/axios/axios/releases/tag/v1.20.0) releases includes
configuration hardening, proxy behavior, cancellation and declaration changes.
The services use ordinary own-property request options; their frozen installs,
high/critical audits, builds where applicable and deterministic suites pass on
Node 24. Public workspace manifests and browser/mobile dependency graphs are
unchanged. Infrastructure locks are container/function build inputs, so this
correction needs no public npm version change or consumer migration. Hosted
Linux image and exact-head analysis gates remain required before promotion;
these local results do not establish deployed behavior.

The same five service locks now select Axios 1.23.0 to address
[GHSA-6746-99mh-37fc](https://github.com/advisories/GHSA-6746-99mh-37fc).
The existing ranges allow this version. The new release handles proxy lookup
internally. Check the UHRP notifier, storage clients, Message Box tests and
WAB integrations with fresh installs when updating these locks.

The subsequent gRPC correction selects `@grpc/grpc-js` 1.14.5 in all seven
standalone service locks, addressing two advisories found by the September 30 audit:
[GHSA-m9gg-hp2v-232j](https://github.com/advisories/GHSA-m9gg-hp2v-232j) and
[GHSA-f596-whhp-79r4](https://github.com/advisories/GHSA-f596-whhp-79r4).
The reviewed [1.14.5 release](https://github.com/grpc/grpc-node/releases/tag/%40grpc/grpc-js%401.14.5)
preserves the Node engine and dependency ranges; its fixes also cover stale call
retention, status fields and completed HTTP/2 streams. Chaintracks Server and
Wallet Infra additionally adopt the already-reviewed `ip-address` 10.7.2 within
their existing ranges. Package-manager regeneration changes only these nine
resolved nodes; manifests, lock formats, all other dependencies, the workspace
lock and the earlier Axios correction are unchanged.

All seven frozen installs, allowlisted native rebuilds, builds and lints pass
on Node 24, with 658 service tests and seven zero-finding audits. Wallet Infra
has no standalone test script; its build/lint and the shared dependency checks
are reported separately. Each installed gRPC copy passes an ordinary loopback
unary call and client cancellation; both changed IP consumers pass IPv4/IPv6
parsing and invalid-syntax checks. The gRPC registry's unpacked size grows by
49,814 bytes; no public workspace/browser/mobile graph changes. These are
compatibility checks, not a throughput or memory benchmark. No public npm
version or consumer migration changes; protected Linux image and exact-head
analysis gates still qualify the eventual service artifacts before promotion.

The Overlay Express authenticated root-response test fixture declares
`express-rate-limit` 8.6.1 as a development dependency, reusing the existing
workspace resolution. Its limiter runs before JSON parsing and authentication,
and teardown shuts down its per-fixture memory store. The reviewed
[8.6.1 changelog](https://github.com/express-rate-limit/express-rate-limit/blob/v8.6.1/docs/reference/changelog.mdx)
retains the middleware API used here; Node and Express peer requirements fit the
existing toolchain. Only that importer reference is added to the generated lock.
No package resolution, production route, runtime dependency or wallet graph changes.

The combined workspace and standalone registries carry 31 registered dependency overrides, including:

- Express/body-parser, Superagent and Stryker's typed-rest-client can retain
  older qs releases. The workspace sets the patched 6.16.1 floor so that
  regenerating the lock cannot restore older versions.
- Vite's PostCSS graph can select `nanoid` releases below the current patched
  3.x boundary, so the workspace selects 3.3.18 until that graph resolves it
  natively.

These substitutions are verified through their affected Jest, mutation,
documentation, and build paths and have owners, evidence, review dates, and
upstream removal conditions in the repository-health exception registry.
Standalone service locks also need
temporary `gaxios` substitutions, and Message Box plus UHRP cloud storage need
`uuid`; the Wave 37 review removed every substitution from a service where the
frozen graph stayed clean without it. The machine-readable registry now maps
every remaining selector and exact value to its exception. CI rejects a new,
changed, stale, unowned, or upstream-unlinked override. Elapsed review dates
produce maintenance reminders in source CI and fail the separate weekly
maintenance audit (`node scripts/repository-health.mjs --maintenance`).

The removal review, current count and next rehearsal are recorded in
`governance/dependency-release-policy.json`. Each exception has its own
owner, evidence and removal condition.

The independently locked OpenAPI generator also carries a narrow Redocly
compatibility override. It is isolated from runtime packages, registered with
the same owner/review/removal fields, and must regenerate identical checked-in
output. These exceptions are not permanent policy: their review dates
are removal deadlines unless fresh evidence justifies an explicit extension.

The former AsyncAPI generator override was eliminated by replacing that
dependency with a deterministic
renderer built on the maintained `yaml` parser. This removes the legacy parser,
`brace-expansion`, and `jsonpath-plus` chains instead of masking them with
transitive substitutions.

## Persistent reconciliation

`governance/dependency-release-policy.json` is the machine-readable authority
for cadence, evidence, release ownership, temporary substitutions, and
scheduled verification. On the first day of every month and after successful
npm or infrastructure release workflows, the read-only verification workflow:

- generates a direct-versus-latest inventory and separates compatible updates
  from major migration projects, versions younger than the repository's
  24-hour advisory release-age reminder, supported peer ranges, coordinated runtime/tool
  migrations, the TypeScript compiler-API bridge, and forward vendor builds;
- reconciles all public source manifests, recorded published baselines, and npm
  `latest`, explicitly reporting source candidates held by an operator's
  publication decision;
- installs every exact published package in its own locked consumer context with
  lifecycle scripts disabled, allowing its declared peers to resolve normally,
  and runs npm registry signature/provenance verification in every context;
- pulls every checked-in deployment image by its immutable digest; and
- verifies generated package, support, conformance, coverage-reporting, and
  version facts.

The resulting JSON and frozen install evidence is retained for 90 days. A
registry version ahead of or divergent from source ownership, a missing
integrity/provenance record, an unavailable immutable image, or documentation
drift fails the workflow. A source candidate ahead of the recorded npm
baseline is not silently presented as published; it remains visibly
`first-party-release-held` until an operator authorizes the release.

## Advisory disposition

The verified 2026-07-27 frozen root and infrastructure dependency graphs have
no known vulnerable dependency issues after the registered compatibility substitutions. All
other advisory paths were removed at their causes:

- the unused message-box `webpack-dev-server` dependency and its vulnerable
  `uuid` path were deleted;
- package builds use the maintained `esbuild` release directly instead of
  inheriting the older release pinned by `tsup`;
- the documentation site uses React Router 8 and a repository-owned static
  renderer instead of the incompatible React Router 6 SSG adapter; and
- lockfile normalization selects the patched Express/body-parser graph.

Do not hide a future advisory with a broad override or dismissal. Remove an
unused dependency, upgrade or replace the owning tool, and verify the frozen
consumer and development graphs first.

## October 6 advisory repair

The protected UMP release qualification detected newly disclosed critical
`proxy-addr` and high `source-map-js` advisories before publication. The root
lock selects the compatible patched releases `proxy-addr` 2.0.8 and
`source-map-js` 1.2.2; the six affected standalone infrastructure locks select
`proxy-addr` 2.0.8. Overlay Server already selected that release.

The upstream [proxy-addr advisory](https://github.com/advisories/GHSA-jqcg-44mw-7w3h)
and [source-map-js advisory](https://github.com/advisories/GHSA-68fv-2mgg-jv7q)
identify those patched versions. Their existing Node engine floors and
transitive dependency contracts remain compatible. The targeted lock refresh
introduces no new dependency
override or exception, and retains the blocking high-severity audit. Requalify
the frozen root, documentation and standalone service graphs before release.

The complete standalone audit also found the older Message Box multipart parser
and legacy UHRP/WAB development watcher paths. Message Box selects the compatible
`@fastify/busboy` 3.2.2 patch, covering the upstream
[boundary advisory](https://github.com/advisories/GHSA-xjh9-v7x6-24jw),
[header advisory](https://github.com/advisories/GHSA-x8mw-p69m-v3mx) and
[disposition advisory](https://github.com/advisories/GHSA-gxm5-99cw-xjw9).
UHRP Basic, UHRP Cloud Bucket and WAB replace their legacy Nodemon/ts-node-dev
watchers with `tsx watch`, retaining source/environment-file watch and telemetry
preload behavior. Production entry points remain unchanged. Removing that
unused watcher closure removes the unpatched `braces` advisory rather than
adding a suppression. The existing full high-severity audit, service suites and
Node 24 runtime contracts remain required.

## December 21 mysql2 and parse5 advisory repair

[GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9)
affects `mysql2` up to 3.24.6. The workspace and six infrastructure locks select
3.25.0, the first patched release. The direct ranges in Message Box, overlay,
WAB, wallet-infra, EPIC and wallet-toolbox move to `^3.25.0`.

The locks do not select a later release on purpose. From
[3.26.0](https://github.com/sidorares/node-mysql2/releases/tag/v3.26.0), full
`caching_sha2_password` authentication without TLS or a Unix socket fails with
`PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`, unless the connection sets `serverPublicKey`
or `allowPublicKeyRetrieval`. MySQL 8 uses that plugin by default. Before a lock
refresh selects 3.26.0 or later, review how each service connects to MySQL.
The published wallet-toolbox range already allowed these releases.

[GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84)
affects `parse5` from 7.0.0 to below 8.1.1. Only `jest-environment-jsdom` brings
that line into the workspace. The selector `parse5@>=7.0.0 <8.1.1` takes 8.1.1.
Exception: `parse5-jsdom-advisory-override`.

## Update and release flow

1. Refresh direct dependencies within their declared semver ranges after
   compatibility and security review. Release age is advisory, never an install
   or merge blocker. The dependency inventory may flag a newly published release
   for attention; it cannot impose a hold.
2. Remove obsolete or unused packages before considering overrides.
3. Run the frozen install, version checks, audit, lint, build, tests,
   conformance, and documentation build.
4. Review Dependabot changes as grouped maintenance work. Do not merge a bot PR
   merely because its diff is generated: check runtime relevance, changelogs,
   peer compatibility, audit impact, and full CI.
5. Patch-bump every publishable workspace package whose source or published
   manifest changed.
6. Publish through the OIDC release workflow. Never publish from a workstation.
7. Merge the generated version-sync PR, then release any infra images whose
   first-party dependency ranges changed.
8. Run or inspect the dependency/release verification workflow and retain its
   package versions, integrity/provenance records, image digests, and
   direct/latest inventory with the release evidence.

The generated sync PR may refresh infrastructure lockfiles with
`npm install --package-lock-only --ignore-scripts`. That command names no
package, executes no lifecycle script, and only produces a reviewed committed
lock for later `npm ci` and audit use. OpenSSF Scorecard alerts #200 and #221
are the same governed false positive after workflow line movement; retain the
check and the exception evidence rather than deleting the deterministic lock
refresh.

Major dependency upgrades require focused compatibility work and an explicit
rollback plan. They must preserve the [compatibility contract](../about/compatibility.md),
including existing application-wallet boundaries; a major version or migration
plan never authorizes breaking those contracts. Do not force incompatible
dependency APIs into the workspace through transitive overrides.

See [Release and Operations Guide](./release-operations.md) for the complete
preflight, publication, reconciliation, image, failure, and rollback path.
