<div align="center">

<br/>

<img src="docs/assets/images/bsva-linear-blue.png" alt="BSV Association" width="320">

# ts-stack

**BSV TypeScript monorepo for the SDK, wallet tooling, overlays, messaging, middleware, helpers, infra services, docs, and cross-language conformance vectors.**

Most applications should start with `@bsv/simple` or `@bsv/sdk`.<br/>
Wallet builders usually start with `@bsv/wallet-toolbox`. Service operators usually start with the overlay, messaging, middleware, or infra packages.

<br/>

<a href="#-installation"><img src="https://img.shields.io/badge/node-%3E%3D24.11-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 24.11"></a>
<a href="#-installation"><img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript"></a>
<a href="./LICENSE"><img src="https://img.shields.io/github/license/bsv-blockchain/ts-stack?style=flat-square" alt="License"></a>

<br/>

<table align="center" border="0">
  <tr>
    <td align="right">
       <code>CI / CD</code> &nbsp;&nbsp;
    </td>
    <td align="left">
       <a href="https://github.com/bsv-blockchain/ts-stack/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/bsv-blockchain/ts-stack/ci.yml?branch=main&label=build%20%2B%20test&logo=github&style=flat-square" alt="Build and Test"></a>
       <a href="https://github.com/bsv-blockchain/ts-stack/actions/workflows/conformance.yml"><img src="https://img.shields.io/github/actions/workflow/status/bsv-blockchain/ts-stack/conformance.yml?branch=main&label=conformance&logo=github&style=flat-square" alt="Conformance"></a>
       <a href="https://github.com/bsv-blockchain/ts-stack/commits/main"><img src="https://img.shields.io/github/last-commit/bsv-blockchain/ts-stack?style=flat-square&logo=git&logoColor=white&label=last%20update" alt="Last Commit"></a>
    </td>
    <td align="right">
       &nbsp;&nbsp;&nbsp;&nbsp; <code>Quality</code> &nbsp;&nbsp;
    </td>
    <td align="left">
       <a href="https://codecov.io/gh/bsv-blockchain/ts-stack"><img src="https://codecov.io/gh/bsv-blockchain/ts-stack/branch/main/graph/badge.svg?style=flat-square" alt="codecov"></a>
       <a href="https://sonarcloud.io/component_measures?metric=reliability_rating&id=bsv-blockchain_ts-stack"><img src="https://sonarcloud.io/api/project_badges/measure?project=bsv-blockchain_ts-stack&metric=reliability_rating" alt="Reliability"></a>
       <a href="https://sonarcloud.io/component_measures?metric=sqale_rating&id=bsv-blockchain_ts-stack"><img src="https://sonarcloud.io/api/project_badges/measure?project=bsv-blockchain_ts-stack&metric=sqale_rating" alt="Maintainability"></a>
    </td>
  </tr>

  <tr>
    <td align="right">
       <code>Security</code> &nbsp;&nbsp;
    </td>
    <td align="left">
       <a href="https://scorecard.dev/viewer/?uri=github.com/bsv-blockchain/ts-stack"><img src="https://api.scorecard.dev/projects/github.com/bsv-blockchain/ts-stack/badge?style=flat-square" alt="Scorecard"></a>
       <a href="https://github.com/bsv-blockchain/ts-stack/actions/workflows/codeql.yml"><img src="https://img.shields.io/github/actions/workflow/status/bsv-blockchain/ts-stack/codeql.yml?branch=main&label=codeql&logo=github&style=flat-square" alt="CodeQL"></a>
       <a href="https://sonarcloud.io/component_measures?metric=security_rating&id=bsv-blockchain_ts-stack"><img src="https://sonarcloud.io/api/project_badges/measure?project=bsv-blockchain_ts-stack&metric=security_rating" alt="Security"></a>
       <a href="./.github/SECURITY.md"><img src="https://img.shields.io/badge/policy-active-success?style=flat-square&logo=security&logoColor=white" alt="Security policy"></a>
    </td>
    <td align="right">
       &nbsp;&nbsp;&nbsp;&nbsp; <code>Community</code> &nbsp;&nbsp;
    </td>
    <td align="left">
       <a href="https://github.com/bsv-blockchain/ts-stack/graphs/contributors"><img src="https://img.shields.io/github/contributors/bsv-blockchain/ts-stack?style=flat-square&color=orange" alt="Contributors"></a>
    </td>
  </tr>
</table>

</div>

<br/>
<br/>

<div align="center">

### <code>Project Navigation</code>

</div>

<table align="center">
  <tr>
    <td align="center" width="33%">
       🚀&nbsp;<a href="#-installation"><code>Installation</code></a>
    </td>
    <td align="center" width="33%">
       ⚡&nbsp;<a href="#-quick-start"><code>Quick&nbsp;Start</code></a>
    </td>
    <td align="center" width="33%">
       ✨&nbsp;<a href="#-features"><code>Features</code></a>
    </td>
  </tr>
  <tr>
    <td align="center">
       🧭&nbsp;<a href="#-how-it-works"><code>How&nbsp;It&nbsp;Works</code></a>
    </td>
    <td align="center">
       📚&nbsp;<a href="#-documentation"><code>Documentation</code></a>
    </td>
    <td align="center">
       🧰&nbsp;<a href="#-development"><code>Development</code></a>
    </td>
  </tr>
  <tr>
    <td align="center">
       🧪&nbsp;<a href="#-examples--tests"><code>Examples&nbsp;&&nbsp;Tests</code></a>
    </td>
    <td align="center">
       🔐&nbsp;<a href="#-security"><code>Security</code></a>
    </td>
    <td align="center">
       🤝&nbsp;<a href="#-contributing"><code>Contributing</code></a>
    </td>
  </tr>
  <tr>
    <td align="center">
       👥&nbsp;<a href="#-maintainers"><code>Maintainers</code></a>
    </td>
    <td align="center" colspan="2">
       📝&nbsp;<a href="#-license"><code>License</code></a>
    </td>
  </tr>
</table>

<br/>
<br/>

**ts-stack is the BSV TypeScript monorepo for the SDK, wallet tooling, overlays, messaging, middleware, helpers, infra services, docs, and cross-language conformance vectors.** Most applications should start with `@bsv/simple` or `@bsv/sdk`. Wallet builders usually start with `@bsv/wallet-toolbox`. Service operators usually start with the overlay, messaging, middleware, or infra packages.

<br/>

## 🚀 Installation

Repository development uses Node.js >= 24.11. Published packages support Node.js >= 22.
pnpm >= 10; this repo is pinned to `pnpm@10.33.2`.

```sh
pnpm install
```

<br/>

## ⚡ Quick Start

```sh
pnpm install
pnpm build
pnpm test
```

To work on one package:

```sh
pnpm --filter @bsv/sdk build
pnpm --filter @bsv/sdk test
pnpm --filter @bsv/sdk run test:coverage
```

Required tests exclude governed manual, live-network, and resource-intensive
suites. See [Test Quality and Skip Governance](docs/reference/test-quality-governance.md)
before running one of those suites. The full root command list is under
[Development](#-development).

<br/>

## ✨ Features

| Area        | Path                   | Purpose                                                                                                |
| ----------- | ---------------------- | ------------------------------------------------------------------------------------------------------ |
| SDK         | `packages/sdk/`        | Zero-dependency crypto, Script, transactions, BEEF, Merkle paths, BRC-100 types                        |
| Wallet      | `packages/wallet/`     | BRC-100 wallet implementation tooling, relay, token modules, examples                                  |
| Network     | `packages/network/`    | Teranode P2P topic listener                                                                            |
| Overlays    | `packages/overlays/`   | Overlay framework, HTTP server, topics, discovery, GASP, BTMS backend                                  |
| Messaging   | `packages/messaging/`  | Message Box client, Authsocket, Paymail, Paymail examples                                              |
| Middleware  | `packages/middleware/` | Express authentication, payment middleware, HTTP 402 payments                                          |
| Helpers     | `packages/helpers/`    | Application entry points, templates, DID, wallet utilities, amount conversion                          |
| Conformance | `conformance/`         | Language-neutral JSON vectors and runners for SDK, wallet, overlay, messaging, payments, storage, sync |
| Docs        | `docs/`, `docs-site/`  | Source docs and the Vite/React documentation site                                                      |
| Infra       | `infra/`               | Deployable servers kept outside the pnpm workspace                                                     |

<br/>

## 🧭 How It Works

### SDK

| Path                           | Package                                              | Role                                                                                       |
| ------------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [`packages/sdk`](packages/sdk) | [`@bsv/sdk`](https://www.npmjs.com/package/@bsv/sdk) | Core primitives: keys, signatures, Script, transactions, BEEF, Merkle paths, BRC-100 types |

### Wallet

| Path                                                                                 | Package                                                                                      | Role                                                          |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [`packages/wallet/wallet-toolbox`](packages/wallet/wallet-toolbox)                   | [`@bsv/wallet-toolbox`](https://www.npmjs.com/package/@bsv/wallet-toolbox)                   | BRC-100 wallet storage, signer, services, and builder toolkit |
| [`packages/wallet/wallet-toolbox/client`](packages/wallet/wallet-toolbox/client)     | [`@bsv/wallet-toolbox-client`](https://www.npmjs.com/package/@bsv/wallet-toolbox-client)     | Client-only wallet storage                                    |
| [`packages/wallet/wallet-toolbox/mobile`](packages/wallet/wallet-toolbox/mobile)     | [`@bsv/wallet-toolbox-mobile`](https://www.npmjs.com/package/@bsv/wallet-toolbox-mobile)     | Mobile/client wallet storage                                  |
| [`packages/wallet/wallet-toolbox-examples`](packages/wallet/wallet-toolbox-examples) | [`@bsv/wallet-toolbox-examples`](https://www.npmjs.com/package/@bsv/wallet-toolbox-examples) | Wallet toolbox examples                                       |
| [`packages/wallet/ts-wallet-relay`](packages/wallet/ts-wallet-relay)                 | [`@bsv/wallet-relay`](https://www.npmjs.com/package/@bsv/wallet-relay)                       | Mobile-to-desktop wallet pairing relay                        |
| [`packages/wallet/btms`](packages/wallet/btms)                                       | [`@bsv/btms`](https://www.npmjs.com/package/@bsv/btms)                                       | Basic Token Management System                                 |
| [`packages/wallet/btms-permission-module`](packages/wallet/btms-permission-module)   | [`@bsv/btms-permission-module`](https://www.npmjs.com/package/@bsv/btms-permission-module)   | Token permission display and checks                           |

### Network

| Path                                                 | Package                                                                          | Role                                   |
| ---------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------- |
| [`packages/network/ts-p2p`](packages/network/ts-p2p) | [`@bsv/teranode-listener`](https://www.npmjs.com/package/@bsv/teranode-listener) | Teranode P2P topic subscription client |

### Overlays

| Path                                                                                           | Package                                                                                            | Role                                             |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| [`packages/overlays/overlay`](packages/overlays/overlay)                                       | [`@bsv/overlay`](https://www.npmjs.com/package/@bsv/overlay)                                       | Core overlay services and transaction validation |
| [`packages/overlays/overlay-express`](packages/overlays/overlay-express)                       | [`@bsv/overlay-express`](https://www.npmjs.com/package/@bsv/overlay-express)                       | Express HTTP server for overlay services         |
| [`packages/overlays/overlay-discovery-services`](packages/overlays/overlay-discovery-services) | [`@bsv/overlay-discovery-services`](https://www.npmjs.com/package/@bsv/overlay-discovery-services) | Overlay service discovery                        |
| [`packages/overlays/topics`](packages/overlays/topics)                                         | [`@bsv/overlay-topics`](https://www.npmjs.com/package/@bsv/overlay-topics)                         | Canonical topic managers and lookup services     |
| [`packages/overlays/gasp-core`](packages/overlays/gasp-core)                                   | [`@bsv/gasp`](https://www.npmjs.com/package/@bsv/gasp)                                             | Graph Aware Sync Protocol                        |
| [`packages/overlays/btms-backend`](packages/overlays/btms-backend)                             | `@bsv/btms-backend` private                                                                        | BTMS overlay backend                             |

### Messaging

| Path                                                                                         | Package                                                                            | Role                                         |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------- |
| [`packages/messaging/message-box-client`](packages/messaging/message-box-client)             | [`@bsv/message-box-client`](https://www.npmjs.com/package/@bsv/message-box-client) | P2P message box client                       |
| [`packages/messaging/authsocket`](packages/messaging/authsocket)                             | [`@bsv/authsocket`](https://www.npmjs.com/package/@bsv/authsocket)                 | Server-side authenticated WebSocket protocol |
| [`packages/messaging/authsocket-client`](packages/messaging/authsocket-client)               | [`@bsv/authsocket-client`](https://www.npmjs.com/package/@bsv/authsocket-client)   | Authenticated WebSocket client               |
| [`packages/messaging/ts-paymail`](packages/messaging/ts-paymail)                             | [`@bsv/paymail`](https://www.npmjs.com/package/@bsv/paymail)                       | Paymail protocol library                     |
| [`packages/messaging/ts-paymail/docs/examples`](packages/messaging/ts-paymail/docs/examples) | `example-paymail` workspace example                                                | Paymail documentation examples               |

### Middleware

| Path                                                                                               | Package                                                                                            | Role                                          |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| [`packages/middleware/auth-express-middleware`](packages/middleware/auth-express-middleware)       | [`@bsv/auth-express-middleware`](https://www.npmjs.com/package/@bsv/auth-express-middleware)       | Mutual-authentication middleware for Express  |
| [`packages/middleware/payment-express-middleware`](packages/middleware/payment-express-middleware) | [`@bsv/payment-express-middleware`](https://www.npmjs.com/package/@bsv/payment-express-middleware) | Payment-gated Express routes                  |
| [`packages/middleware/402-pay`](packages/middleware/402-pay)                                       | [`@bsv/402-pay`](https://www.npmjs.com/package/@bsv/402-pay)                                       | BRC-121 HTTP 402 server middleware and client |

### Helpers

| Path                                                                       | Package                                                                  | Role                                                  |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------- |
| [`packages/helpers/simple`](packages/helpers/simple)                       | [`@bsv/simple`](https://www.npmjs.com/package/@bsv/simple)               | Recommended high-level browser/server application API |
| [`packages/helpers/bsv-wallet-helper`](packages/helpers/bsv-wallet-helper) | [`@bsv/wallet-helper`](https://www.npmjs.com/package/@bsv/wallet-helper) | Wallet helper functions                               |
| [`packages/helpers/ts-templates`](packages/helpers/ts-templates)           | [`@bsv/templates`](https://www.npmjs.com/package/@bsv/templates)         | Script templates                                      |
| [`packages/helpers/amountinator`](packages/helpers/amountinator)           | [`@bsv/amountinator`](https://www.npmjs.com/package/@bsv/amountinator)   | Satoshi/BSV conversion and formatting                 |
| [`packages/helpers/fund-wallet`](packages/helpers/fund-wallet)             | [`@bsv/fund-wallet`](https://www.npmjs.com/package/@bsv/fund-wallet)     | Testnet/devnet wallet funding helper                  |

### Infra

These deployable projects are not included in `pnpm-workspace.yaml`; they keep their original server layout under `infra/`.

| Path                                                               | Package                                                                              | Role                                                                     |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| [`infra/chaintracks-server`](infra/chaintracks-server)             | `chaintracks-server` private                                                         | Block header service exposing v1 + v2 REST API over `ChaintracksService` |
| [`infra/message-box-server`](infra/message-box-server)             | `@bsv/messagebox-server` private                                                     | Message box server                                                       |
| [`infra/overlay-server`](infra/overlay-server)                     | `@bsv/overlay-express-examples` private                                              | Overlay server deployment                                                |
| [`infra/uhrp-server-basic`](infra/uhrp-server-basic)               | [`@bsv/uhrp-lite`](https://www.npmjs.com/package/@bsv/uhrp-lite)                     | Basic UHRP storage host                                                  |
| [`infra/uhrp-server-cloud-bucket`](infra/uhrp-server-cloud-bucket) | [`@bsv/uhrp-storage-server`](https://www.npmjs.com/package/@bsv/uhrp-storage-server) | UHRP storage server for cloud bucket deployments                         |
| [`infra/wallet-infra`](infra/wallet-infra)                         | `@bsv/wallet-infra` private                                                          | UTXO management server                                                   |
| [`infra/wab`](infra/wab)                                           | `@bsv/wab-server` private                                                            | Wallet Authentication Backend                                            |
| [`infra/webrtpay-relay`](infra/webrtpay-relay)                     | `@bsv/webrtpay-relay` private                                                        | WebRTPay signalling relay for direct WebRTC payments                     |

<br/>

## 📚 Documentation

Documentation source lives in [`docs`](docs). The local site lives in [`docs-site`](docs-site).

```sh
pnpm docs:dev
pnpm docs:build
pnpm docs:preview
```

In a Pane terminal or a git worktree, use `node scripts/pane-run-script.js [target]` instead
of `pnpm docs:dev`. The target is `docs-site` (the default), `lch-reference`, or
`output-knowledge-reference`. The script takes its port from the 10-port block at `PANE_PORT`.
Without `PANE_PORT`, it uses a hash of the checkout path. When `pnpm-lock.yaml` has changed,
it reinstalls with `pnpm install --frozen-lockfile --ignore-scripts` and `pnpm rebuild esbuild`.
It rebuilds the docs manifest and stale workspace packages, and stops a dev server that an
earlier killed run of the same target left behind. It does not stop unrelated processes. It
prints the URL to open.

Package-level docs start at [`docs/packages/index.md`](docs/packages/index.md). Architecture docs start at [`docs/architecture/index.md`](docs/architecture/index.md).

### Wallet recovery resources

Wallet builders need both recoverable root key material and wallet records,
including derivation metadata. Start with [Wallet backup and recovery](docs/guides/wallet-backup-recovery.md),
then use the [BRC-38/39 integration guide](docs/guides/wallet-data-portability.md),
[recovery drill](docs/guides/wallet-recovery-drill.md) and
[AI-agent implementation brief](docs/guides/wallet-recovery-agent-brief.md).

<br/>

## 🧰 Development

Useful root commands:

| Command                | What it does                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------- |
| `pnpm build`           | Builds every workspace package except the private root package                        |
| `pnpm test`            | Runs every workspace package test script                                              |
| `pnpm lint`            | Lints every authored JS/TS file with a repository-wide zero-warning gate              |
| `pnpm format:check`    | Verifies repository and workspace formatting without changing files                   |
| `pnpm health:check`    | Enforces repository profiles, package metadata, licensing, and policy synchronization |
| `pnpm test:governance` | Verifies required skips, manual/live suites, empty-test policy, and conformance gaps  |
| `pnpm test:property`   | Builds once and fuzzes all governed parser, codec, integrity, and trust boundaries    |
| `pnpm check-versions`  | Verifies cross-package dependency references                                          |
| `pnpm sync-versions`   | Updates stale cross-package dependency references                                     |
| `pnpm conformance`     | Runs the structural conformance vector runner                                         |
| `pnpm docs:dev`        | Starts the documentation site                                                         |
| `pnpm docs:build`      | Builds and validates the documentation site                                           |
| `pnpm docs:asyncapi`   | Regenerates bundled AsyncAPI HTML assets                                              |

### Quality gates

For this repository, **quality gate passed** means that every required check
has passed on the current pull-request head, including the repository-owned
exact-head Sonar check with zero new issue findings and zero unreviewed
security hotspots. SonarCloud's aggregate `Quality Gate passed` verdict alone
does not authorize a merge; accepted or false-positive reclassification of a
new issue does not satisfy the repository gate.

The main CI workflow performs one frozen install and full package build, then
runs non-coverage tests and the SDK, DID, wallet-toolbox, VeriFast, and other
affected coverage suites in parallel. Wallet-toolbox coverage is split into
four deterministic Jest shards, while its formerly network-sensitive monitor
suite runs in a fifth isolated lane. The remaining coverage-capable packages
are split across two deterministic lanes. Coverage artifacts are normalized
and aggregated before one Codecov upload and the optional SonarCloud scan. Packages with a
`test:coverage` script execute their assertions in a coverage lane; packages
without one are selected dynamically by
[`scripts/run-ci-tests.mjs`](scripts/run-ci-tests.mjs), so each affected suite
runs once without losing assertions or coverage.

The docs build, infrastructure matrix, dependency review, structural
conformance runner, and dedicated TypeScript conformance runner remain
independent gates. Superseded runs on the same PR are canceled so runner
capacity is spent on the newest commit. The workflow expects the organization
secrets already used by the BSV repositories:

- `CODECOV_TOKEN`
- `SONAR_TOKEN`

Every LCOV report is normalized to repo-root paths by
[`scripts/normalize-lcov-paths.mjs`](scripts/normalize-lcov-paths.mjs). Root
configuration lives in [`codecov.yml`](codecov.yml) and
[`sonar-project.properties`](sonar-project.properties).

### Releases

Releases use GitHub Actions with npm OIDC provenance; no static npm token is required. Push a tag matching `<package-path>/v*` for a package release, or `v*` for a rare monorepo-wide release. Package tags publish the package at the tagged path; monorepo-wide tags publish packages changed since `origin/main`.

Each published package must be configured as an npm trusted publisher:

- Owner: `bsv-blockchain`
- Repository: `ts-stack`
- Workflow: `release.yaml`
- Environment: leave blank

### Updating imported packages

Many packages were imported with `git subtree` and retain their upstream history. When pulling upstream changes, use the actual prefix from the package map:

```sh
git subtree pull --prefix=packages/sdk <remote> <branch>
```

Keep unrelated package history and generated artifacts out of the same change when possible.

<br/>

## 🧪 Examples & Tests

Run the workspace tests, or one package:

```sh
pnpm test
pnpm --filter @bsv/sdk test
pnpm --filter @bsv/sdk run test:coverage
```

Required tests exclude governed manual, live-network, and resource-intensive
suites. See [Test Quality and Skip Governance](docs/reference/test-quality-governance.md)
before running one of those suites.

`pnpm test:property` builds once and fuzzes all governed parser, codec, integrity, and trust boundaries.
`pnpm test:governance` verifies required skips, manual/live suites, empty-test policy, and conformance gaps.

### Conformance vectors

The conformance corpus is the portable contract for other BSV libraries and nodes to test against. Vectors live under [`conformance/vectors`](conformance/vectors), use [`conformance/schema/vector.schema.json`](conformance/schema/vector.schema.json), and are indexed by [`conformance/META.json`](conformance/META.json).

Important entry points:

| Path or command                                                | Purpose                                                   |
| -------------------------------------------------------------- | --------------------------------------------------------- |
| `pnpm conformance`                                             | Runs the structural vector runner                         |
| `pnpm conformance --validate-only`                             | Validates vector files without executing behavior         |
| `pnpm --filter @bsv/conformance-runner-ts test`                | Runs the TypeScript/Jest dispatcher for supported vectors |
| [`conformance/VECTOR-FORMAT.md`](conformance/VECTOR-FORMAT.md) | Vector envelope and field rules                           |
| [`docs/conformance`](docs/conformance)                         | User-facing conformance docs                              |

CI publishes the `conformance-vectors` artifact from `main` so downstream SDKs can consume the same vector set.

<br/>

## 🔐 Security

Report vulnerabilities through the root [security policy](./.github/SECURITY.md).

Pull-request security evidence is part of [Quality gates](#quality-gates): the repository-owned exact-head Sonar check requires zero new issue findings and zero unreviewed security hotspots. OpenSSF Scorecard results are published from [`.github/workflows/scorecard.yml`](./.github/workflows/scorecard.yml), and CodeQL runs from [`.github/workflows/codeql.yml`](./.github/workflows/codeql.yml).

<br/>

## 🤝 Contributing

The entire stack follows one [contribution policy](./CONTRIBUTING.md), one
[agent doctrine](./AGENTS.md), one [code of conduct](./CODE_OF_CONDUCT.md), and
the root [security policy](./.github/SECURITY.md). Package-level `AGENTS.md`
files point back to these root rules; packages do not define competing
conventions.

Use the root issue and pull request templates. Run strict local checks before
using hosted CI, then keep a pull request in draft and remain responsible for
its exact head until all applicable checks pass with zero new Sonar or CodeQL
findings.

<br/>

## 👥 Maintainers

Code ownership is recorded in [`.github/CODEOWNERS`](./.github/CODEOWNERS). `@sirdeggen` is the default owner. Package and conformance paths are co-owned by `@sirdeggen`, `@ty-everett`, `@BraydenLangley`, and `@tonesnotes`. CI, release, dependency, and analysis controls are co-owned by `@sirdeggen` and `@ty-everett`.

| [<img src="https://github.com/sirdeggen.png" width="80" alt="sirdeggen">](https://github.com/sirdeggen) | [<img src="https://github.com/ty-everett.png" width="80" alt="ty-everett">](https://github.com/ty-everett) | [<img src="https://github.com/BraydenLangley.png" width="80" alt="BraydenLangley">](https://github.com/BraydenLangley) | [<img src="https://github.com/tonesnotes.png" width="80" alt="tonesnotes">](https://github.com/tonesnotes) |
| :----------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------: |
|                                [sirdeggen](https://github.com/sirdeggen)                                |                                [ty-everett](https://github.com/ty-everett)                                 |                                [BraydenLangley](https://github.com/BraydenLangley)                                     |                                [tonesnotes](https://github.com/tonesnotes)                                 |

<br/>

## 📝 License

Current TS Stack first-party contributions are licensed under the
[Apache License 2.0](./LICENSE). Historical grants and incorporated
material remain under the scoped terms in
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) and
[LICENSES/](./LICENSES/). The repository copies those payloads into each
affected artifact; see the [licensing policy](./docs/reference/licensing.md).
