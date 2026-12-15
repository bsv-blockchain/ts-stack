# Paymail examples

These private examples demonstrate the `@bsv/paymail` server and client flows.
They are developer fixtures, not a deployable service or published package.

From the repository root:

```sh
pnpm --filter example-paymail build
pnpm --filter example-paymail server
pnpm --filter example-paymail client
```

The commands that contact external services require operator-supplied test
configuration. Set `PAYMAIL_EXAMPLE_SATOSHI_XPRV`,
`PAYMAIL_EXAMPLE_HAL_XPRV`, and `PAYMAIL_EXAMPLE_JWT_SECRET` only in the local
process environment when running the wallet/broadcast examples. Do not commit
credentials, production keys, or live-user data. Examples must continue to
compile against the workspace package and should be converted to deterministic
automated tests wherever an external service is not fundamentally required.

The server defaults to `DOMAIN=localhost`, `PORT=3000`, and the advertised
origin `http://localhost:3000`. Set `PAYMAIL_BASE_URL` to the externally
reachable origin when a proxy, custom port, or deployed HTTPS endpoint is used.

The receive examples require Paymail sender verification, verify reference
tokens with an explicit HS512 algorithm, require each accepted transaction to
pay the locking script named by its reference, and record matching outpoints
idempotently. Keep those checks if adapting the fixture. A real service also
needs durable replay state, authenticated persistence, rate limits, and an
application-specific transaction policy; this in-memory example does not
provide those production controls.

Supply a current funding transaction with its ancestry as hex BEEF in
`PAYMAIL_EXAMPLE_SATOSHI_FUNDING_BEEF` or `PAYMAIL_EXAMPLE_HAL_FUNDING_BEEF`.
Pay the corresponding wallet's `start-0` address. The example verifies the
BEEF, binds matching outputs to that address, and uses the supplied ancestry
when sending a payment. Retain the latest unspent funding record between
runs. A receipt proves inclusion and ownership, while current spend state
requires a separate check.

The example broadcasts using the SDK default. Existing integrations can
explicitly select the deprecated TAAL adapter with `ARC_API_KEY`, or inject
`legacyExplorerServices` into `createExampleUsers` to scan the historical
five example addresses. That scan depends on the indexer's coverage.
