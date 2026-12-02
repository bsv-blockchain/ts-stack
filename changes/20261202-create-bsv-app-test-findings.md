---
release:
  "create-bsv-app": minor
---
Fixes the issues found in external testing of 1.3.0.

CLI:
- `--yes` without stack flags names `--starter full-stack` in its error.
- Interactive runs ask for a starter, scaffold into a folder named after the project, and fail before the remaining questions when that folder is not empty. With no terminal attached they exit 1 instead of 0.
- Yarn 1 scaffolds through `npx create-vite`.
- After `--skip-install`, "Next" prints a working install command. Add mode prints dependency warnings before installing.
- `--file` warns about ignored flags and unknown keys.
- The summary lists written, overwritten and skipped files.
- `--capabilities` ids are trimmed, and an unknown id lists the valid ones.
- The Node `DEP0190` warning is gone, and on Windows a path ending in a backslash reaches git intact.

Generated projects:
- Production builds fail without `VITE_API_URL` instead of shipping a blank page.
- Transactions are refused when the wallet reports a different network, and a check-your-network notice shows when it doesn't say.
- Generic wallet HTTP errors are shown in plain English, and the real connect error replaces "No desktop wallet found".
- An expired pairing QR shows its status and can be refreshed. The transaction reader and demo links are always visible.
- Demo routes load on demand, and `@bsv/sdk` gets its own chunk.
- The server gets a gitignored `.env` with a stable `SERVER_PRIVATE_KEY`, plus a root `README.md`. Its `package.json` requires Node 22.9 or later, and its `.gitignore` also covers `wallet-*.sqlite*` and `payments.jsonl`.
- A Teratestnet project's README points at the Teratestnet faucet and says no public wallet is known to support Teratestnet, instead of pointing at the testnet wallet and faucet.
- A fresh project passes `npm run lint`. `/api/echo` and `/api/login` answer bad bodies with 400 JSON.
- `addressForNetwork` and the network helpers are exported from `txUtils.ts`.
- AGENTS.md recommends tx-core `internalizePayment` for payments, with a server wallet on local SQLite storage or an explicit same-chain `storageUrl` (BSVA's Go wallet storage hosts per network), pairs a physical phone through an HTTPS tunnel, and gives router-aware wiring for add mode.
- The wallet-login and signed-requests demos no longer crash in an app without a router.

## Migration

No migration is required for new projects. Running add mode on a project made with 1.3.0 keeps your `WalletContext.tsx` and `WalletConnectionContext.tsx`, and writes the new `useWallet.ts` and `useWalletConnection.ts` as re-exports of them. To move to the new layout, re-run add mode with `--force` and point remaining imports of `useWallet` and `useWalletConnection` at the new files. `--force` also overwrites capability files you have edited. Add mode never rewrites `vite.config.ts`, the server `dev` script or the server's `config.ts`, so an upgraded project does not get the `VITE_API_URL` build check, the server `.env` or the `--env-file-if-exists` dev script; copy those from a freshly scaffolded project. The generated `dev` script now uses `tsx watch --env-file-if-exists=.env`, which needs Node 22.9 or later.
