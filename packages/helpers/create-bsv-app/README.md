# create-bsv-app

The unified CLI and starter catalogue for BSV applications. It replaces the deprecated `@bsv/app` package and brings its maintained example catalogue into the same tool as the generated React, Express, and full-stack starters. Convo is intentionally not included.

`create-bsv-app` can:

- generate a clean BSV-enabled application;
- copy a complete example from the shared starter catalogue;
- add BSV wallet capabilities to an existing React or Express project; and
- record the exact starter source and target layout in `bsv-scaffold.json`.

## Quick start

Create a full-stack wallet application and run both apps from the repository root:

```bash
npx create-bsv-app new my-app --starter full-stack --yes
cd my-app
npm run dev
```

Create a React-only or Express-only application:

```bash
npx create-bsv-app new my-react-app --starter react --yes
npx create-bsv-app new my-api --starter express --yes
```

Copy a complete example from the catalogue:

```bash
npx create-bsv-app new my-meter-app --starter meter --yes
cd my-meter-app
# Follow the copied starter's README for its development commands.
```

Dependencies are installed before the command finishes. Pass `--skip-install` when another tool or CI job will install them; the summary's next steps then name the install command (`npm run install:apps` for a full-stack project). When the generated client reads `VITE_API_URL`, the next steps also say that a production build needs it. The summary lists the files written, overwritten (with `--force`) and skipped.

## Starter catalogue

The catalogue is defined once in `src/starters.ts` and drives the CLI, interactive prompts, browser UI, validation, and provenance manifest.

### Generated starters

| id           | What it creates                                                           |
| ------------ | ------------------------------------------------------------------------- |
| `custom`     | Choose React, Express, or both and select capabilities yourself.          |
| `react`      | Vite + React + TypeScript with the wallet baseline.                       |
| `express`    | Express + TypeScript with the wallet/auth server baseline.                |
| `full-stack` | Independent `client/` and `server/` packages plus one root `npm run dev`. |

### Complete example starters

| id                | Example                                 | BRC-102 project structure |
| ----------------- | --------------------------------------- | ------------------------- |
| `brc102-frontend` | Frontend project template               | Yes                       |
| `brc102-backend`  | Overlay backend project template        | Yes                       |
| `pollr`           | Blockchain polls backed by overlays     | Yes                       |
| `meter`           | Wallets, sCrypt contracts, and overlays | Yes                       |
| `metamarket`      | Marketplace for 3D objects              | Yes                       |
| `todo`            | Wallet baskets and encryption           | Yes                       |
| `marscast`        | Micropayment-monetized Mars weather     | No                        |
| `coinflip`        | Trustless peer-to-peer interactions     | Yes                       |
| `postboard`       | Public message board on an overlay      | Yes                       |
| `locksmith`       | Lock and unlock coins with a message    | Yes                       |
| `peerpay`         | Identity-backed peer-to-peer payments   | Yes                       |
| `atfinder`        | Alternative PeerPay interface           | No                        |

Complete examples are shallow-cloned from their declared branch, detached from the source repository by removing the copied `.git` directory, and recorded with repository, ref, and commit provenance. BRC-102 is useful deployment metadata, not a requirement for inclusion in the catalogue.

## Generated capabilities

Generated starters can include these composable capabilities:

| id                | What it adds                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `wallet-connect`  | Default baseline: connect a BRC-100 desktop or relay wallet, expose app-wide wallet state, and provide the shared BRC-103 proof primitive.                         |
| `wallet-login`    | Passwordless login using a proof bound to the server identity and `action: "login"`.                                                                               |
| `signed-requests` | Per-request authentication using a proof bound to the route and request body.                                                                                      |
| `tx-core`         | Default: `TransactionBuilder` and `getAddress` (documented with examples), `dataScript`, `internalizePayment`, tx/BEEF parsing, a wallet network guard, demo page. |

New generated projects include `wallet-connect` and `tx-core` by default. Capability dependencies are expanded in new mode, so selecting `wallet-login` or `signed-requests` also installs the wallet baseline.

A new generated project also gets a short `README.md` for people (how to run it, ports, demo pages, a wallet and faucet for testnet, environment variables) next to the detailed `AGENTS.md`. A generated server gets a gitignored `.env` holding a random development `SERVER_PRIVATE_KEY`, plus a `.env.example`; its `dev` script loads `.env` with `tsx watch --env-file-if-exists=.env` (Node 22.9 or later). The generated transactions demo refuses to build or pay when the wallet reports a different network than the app's (`requireWalletNetwork` in `txUtils.ts`), and asks the user to check their wallet's network when the wallet does not say, as paired phone wallets do not. Demo pages load on demand, and the generated `vite.config.ts` puts `@bsv/sdk` in its own chunk.

Generated projects use `@bsv/sdk` ^4.0.1 and `@bsv/auth` ^0.1.8. In add mode, the CLI raises an existing project's outdated `dependencies` ranges for the packages a capability needs and reports what it changed or could not change. A raise within the same major version applies to any package (for example `qrcode` ^1.4.0 to ^1.5.0). A raise across a major version (for a `0.x` range, across a minor version) can break your own code, so it is never applied silently. For the `@bsv/*` packages whose ranges create-bsv-app pins, the interactive terminal asks before raising them; `--yes`, `--file` and `--ui` leave them unless `--upgrade-bsv-deps` is passed. A pinned package left below the major the generated code needs is reported with a warning naming the package, the range found, the range needed and the `--upgrade-bsv-deps` opt-in. Any other package, such as `express` ^4 where a capability needs ^5 or `react-router-dom` ^6 where it needs ^7, is always left and reported as a major upgrade to check manually. `devDependencies` and unrecognised ranges are never changed and are listed for manual review. When the run installs dependencies, this report and any "Also adding" notice print before the install starts, so a failed install does not hide them.

Generated provider files (`WalletContext.tsx`, `WalletConnectionContext.tsx`) export only components; the hooks live in `useWallet.ts` and `useWalletConnection.ts`. A project from 1.3.0 or earlier keeps its provider files in add mode, and those still export the hooks, so add mode writes `useWallet.ts` and `useWalletConnection.ts` as re-exports of them and every page shares one context. The summary lists those files as legacy wiring, and `AGENTS.md` says how to migrate.

The generated development server uses a bounded, expiring, single-use nonce store for replay protection. Replace it with an atomic Redis or database implementation before running multiple server processes. Generated API calls reject redirects, remain on the configured origin, enforce a whole-response deadline and byte ceilings, and strictly decode JSON. Automatic server-key discovery trusts that configured HTTPS origin; pass an independently validated key to the generated hooks when the application needs identity pinning.

## Modes

### `new`

Creates a project in an empty directory. The target may contain only `.git` and/or `bsv-scaffold.json` when reproducing a saved configuration.

```bash
npx create-bsv-app new my-app --starter react --yes
```

The project name defaults to the target directory name. Use `--name` to override it.

### `add`

Adds selected capabilities to an existing project without running a base generator:

```bash
cd existing-react-app
npx create-bsv-app add --capabilities wallet-login --yes
```

The tool reuses `bsv-scaffold.json` when present. Otherwise it detects common existing layouts:

- a root React or Express package;
- `client/` + `server/`; or
- `frontend/` + `backend/`.

If one root package contains both React and Express, provide a config file with explicit target paths so the tool does not guess where client and server files belong.

Without an explicit mode, a valid manifest or detected project selects `add`; otherwise the tool selects `new`.

## Input methods

Every input method resolves the same `ProjectConfig` and runs the same pipeline.

### Interactive terminal

```bash
npx create-bsv-app
```

A new project first asks for a starter (the generated starters and the complete examples), then the project name. Without a directory argument, the project goes in a folder named after it, as with create-vite; the CLI checks that the folder is empty right after the name, before the remaining questions. The capabilities prompt names the capabilities every generated project includes (`wallet-connect` and `tx-core`). With no terminal, the command exits 1 and asks for `--yes` or `--file`.

New projects default to the full custom stack: React frontend, Express backend, and every capability selected. Deselect what you do not need. The `--ui` form starts from the same defaults. These defaults apply to the interactive terminal and `--ui` flows only; `--yes` resolves from flags alone, so it still needs `--frontend` or `--backend`. In add mode, no new capabilities are pre-selected; a capability you select brings the capabilities it requires (for example `tx-core` brings `wallet-connect` when the project has a frontend, since only its demo page uses it; a backend-only project gets `tx-core` alone), and the CLI says which it added.

### Non-interactive flags

```bash
npx create-bsv-app new my-app \
  --starter custom \
  --frontend react \
  --backend express \
  --capabilities wallet-login,signed-requests \
  --yes
```

### Config file

```json
{
  "mode": "new",
  "name": "my-app",
  "starter": "custom",
  "stack": {
    "frontend": { "framework": "react", "variant": "react-ts" },
    "backend": { "framework": "express" }
  },
  "targets": { "client": "client", "server": "server" },
  "bsvDir": "src/bsv",
  "capabilities": ["wallet-login"],
  "glue": true,
  "install": true,
  "packageManager": "pnpm",
  "network": "test"
}
```

```bash
npx create-bsv-app --dir my-app --file config.json
```

The file is authoritative except that an explicit `--mode` flag overrides its mode. Other config flags given with `--file` (such as `--skip-install` or `--network`) are ignored with a warning each, and each unknown top-level key gets a warning. In add mode, keys the file leaves out (such as `network`, `bsvDir`, `stack` or `targets`) come from the project's `bsv-scaffold.json`, and the file's capabilities are added to the recorded ones. A new single-target project with an explicit non-root target folder (for example `"targets": { "client": "web" }` for a frontend-only project) scaffolds the framework into that folder, next to its capability files.

### Local browser UI

```bash
npx create-bsv-app --ui --dir my-app
```

The UI listens only on `127.0.0.1`, shows the same registry-backed choices, and submits to the same pipeline. The project name defaults to the target directory's name, as with `--yes`. Other flags given with `--ui` pre-fill the form; flags for settings the form does not show, such as `--bsv-dir` or `--skip-install` in add mode, still apply. Its generated page carries a per-process, cryptographically random session token. The server accepts generation and planning requests only from its exact loopback origin with that token, a JSON content type, and a body of at most 64 KiB. It also rejects DNS-rebinding Host values and does not expose manifest-derived values as executable HTML. These checks are part of the local security boundary: do not proxy or embed the UI in another site.

## Flags

| Flag                                       | Description                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| `new` / `add`                              | Optional mode subcommand.                                                   |
| `--dir <path>`                             | Target directory; also accepted as the one positional argument.             |
| `--starter <id>`                           | Generated or complete-example starter from the unified catalogue.           |
| `--name <name>`                            | Project name; defaults to the target directory in non-interactive new mode. |
| `--frontend <react\|none>`                 | Custom generated frontend.                                                  |
| `--backend <express\|none>`                | Custom generated backend.                                                   |
| `--variant <name>`                         | Vite template variant; defaults to `react-ts`.                              |
| `--capabilities <a,b>`                     | Comma-separated generated capability ids.                                   |
| `--bsv-dir <path>`                         | Capability helper directory; defaults to `src/bsv`.                         |
| `--package-manager <npm\|pnpm\|yarn\|bun>` | Generator and install package manager.                                      |
| `--network <main\|test\|ttn>`              | Generated BSV network default.                                              |
| `--install` / `--skip-install`             | Enable or skip dependency installation; enabled by default.                 |
| `--glue` / `--no-glue`                     | Enable or skip automatic generated app wiring.                              |
| `--force`                                  | In add mode, overwrite existing capability utility files.                   |
| `--upgrade-bsv-deps`                       | In add mode, raise pinned `@bsv/*` ranges across a major without asking.    |
| `--file <path>`                            | Read a complete JSON configuration.                                         |
| `--ui`                                     | Use the local browser interface.                                            |
| `--yes`                                    | Resolve from flags without prompting.                                       |

Unknown options, missing flag values, invalid enum values, conflicting modes, and extra positional arguments are rejected.

Yarn 1 cannot run a pinned `yarn create vite@<version>`, so with Yarn 1 the React app is generated with `npx create-vite@<version>` and Yarn installs the dependencies. Yarn 2+, pnpm, npm and bun use their own `create`. create-vite's own next-step instructions are not shown, since the summary prints the project's; its output is shown if it fails.

## Generated project ergonomics

Single-app generated starters run from their project root. A generated full-stack project keeps `client/` and `server/` independently installable and deployable, while its small private root package provides:

```bash
npm run dev          # run client and server together
npm run build        # build both packages
npm run install:apps # install both packages again
```

Use the selected package manager in place of `npm` when applicable.

The generated client reads `VITE_API_URL` and `VITE_BSV_NETWORK`. The generated server reads `SERVER_PRIVATE_KEY`, `PORT`, `CLIENT_ORIGIN`, `SERVER_ORIGIN`, and `BSV_NETWORK`. Local development defaults work only outside production. In a new glued project, `npm run build` in the client fails without `VITE_API_URL`. Production startup requires an explicit HTTPS `VITE_API_URL`, a stable canonical `SERVER_PRIVATE_KEY`, and explicit HTTPS `CLIENT_ORIGIN` and `SERVER_ORIGIN`; the generated configuration rejects malformed ports, origins, networks, and keys rather than silently changing security authority. `CLIENT_ORIGIN` controls browser sharing through CORS—it is not authentication or authorization. `SERVER_ORIGIN` is the address a phone uses to reach the server for wallet pairing (default `http://localhost:<PORT>`); a physical phone needs an HTTPS `SERVER_ORIGIN`, because BSV Browser rejects an `http://` origin: in development, run a tunnel such as `cloudflared tunnel --url http://localhost:3000` and set `SERVER_ORIGIN` to the HTTPS URL it prints, then scan from **Connections → Scan QR Code** in BSV Browser. `SERVER_ORIGIN=http://<your LAN IP>:<your server port>` works only with wallets that allow local-network HTTP. Plain HTTP is accepted only for `localhost` / `*.localhost` names and loopback or private-network IP addresses, and LAN HTTP pairing works in development only (`NODE_ENV` not `production` on the server, the Vite dev build on the client). `SERVER_ORIGIN` is also the origin the wallet shows the user at connect, so in production set it to the app's public HTTPS origin users recognise; with separate app and API hosts the wallet shows the API host.

## Manifest and provenance

Every run writes `bsv-scaffold.json`. Version 2 records target paths and starter provenance while remaining able to read version 1 manifests from earlier builds:

```json
{
  "version": 2,
  "name": "my-app",
  "network": "test",
  "stack": {
    "frontend": { "framework": "react", "variant": "react-ts" },
    "backend": { "framework": "express" }
  },
  "targets": { "client": "client", "server": "server" },
  "bsvDir": "src/bsv",
  "capabilities": ["wallet-connect", "wallet-login"],
  "starter": { "id": "full-stack", "kind": "generated" }
}
```

Repository starters additionally record `repository`, `ref`, and the cloned `commit`.

## For AI agents

Use `--file` for deterministic automation, or select a starter directly with flags. After generation, read `AGENTS.md` for exact capability APIs and wiring. For a copied example, read its own README and inspect `bsv-scaffold.json` for source provenance.

## Contributing

- Add or update catalogue entries only in `src/starters.ts`.
- Add generated capabilities in `src/capabilities/` and register them in `src/registry.ts`.
- Keep generated files runnable and document production boundaries in their generated `AGENTS.md` sections.
- Validate with:

```bash
pnpm --filter create-bsv-app test
pnpm --filter create-bsv-app lint:ci
pnpm --filter create-bsv-app build
```

The package is maintained in the [`bsv-blockchain/ts-stack`](https://github.com/bsv-blockchain/ts-stack) monorepo. The former `@bsv/app` package exists only as a deprecation redirect to this CLI.

## License

Current TS Stack changes are licensed under the Apache License 2.0; see
[LICENSE](./LICENSE). This package also retains pre-uniformization code
under its package-specific Open BSV License Version 4 grant. Redistributors
must preserve [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) and the
applicable text in [`LICENSES/`](./LICENSES/).
