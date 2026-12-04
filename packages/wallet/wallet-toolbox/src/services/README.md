# Wallet services

`Services` connects the wallet to configured broadcasters, headers, exchange rates, transaction bodies, proofs and exact-outpoint providers.

## Determine the status of known outputs

An operator can configure up to four named sources in priority order. The following example assumes both URLs include the operator's Asset Server API root (usually `/api/v1`). Set `anchored` only for a deployment where the status route and its coverage have been qualified. The default `bulk` mode speaks the merged binary API.

```ts
import { Services, TeranodeOutpointProvider } from '@bsv/wallet-toolbox'

declare const primaryUrl: string
declare const recoveryUrl: string
declare const txid: string

const services = new Services({
  ...Services.createDefaultOptions('main'),
  outpointProviders: [
    new TeranodeOutpointProvider('primary', primaryUrl, fetch, 'anchored'),
    new TeranodeOutpointProvider('recovery', recoveryUrl)
  ]
})
const [status] = await services.getOutpointStatuses([{ txid, vout: 0 }])
```

Each call accepts at most 64 outpoints and has a ten-second deadline, divided among configured sources. The recovery source receives only unresolved outpoints. Querying an operator reveals those exact outpoints. A configured transport can attach credentials. Use HTTPS outside loopback.

- **Spent** includes the exact input index and spending transaction ID. The wallet checks the transaction hash, input reference, Merkle proof and active headers. Teranode's binary batch route can identify candidates but cannot supply a chain anchor for an unspent assertion.
- **Unspent** is the operator's observation at the wallet's accepted tip. The wallet separately verifies the funding transaction, output and Merkle proof. The anchored Teranode adapter also checks its reported funding block, script hash and amount. The proposed status route brackets its lookup with tip reads. This is a non-atomic service assertion.
- **Unknown** covers missing/pruned records, withheld bodies or proofs, stale or changing tips, unqualified unspent assertions and unavailable providers. Pending and conflicting observations remain visible in the optional `observation` field. Use a fresh query for a money-sensitive decision.

When the primary SQL wallet monitor has an exact-outpoint source, its confirmed-spend review also pages up to 24 active wallet outputs at a time. A durable cursor resumes after restart and a new sweep starts hourly. It verifies and retains a confirmed spender, then applies the existing minimum depth, ownership checks and reversible spend receipt. Operator and failed-broadcast reviews can query their chosen outputs directly. None of these reads discovers new deposits to an arbitrary address.

Teranode's transaction endpoint can return raw or extended-format bytes. The adapter removes extended input annotations before checking the transaction ID, and validates each BRC-74 proof against the wallet's own active header. [Bulk spend-status route](https://github.com/bsv-blockchain/teranode/pull/950) · [Anchored status proposal](https://github.com/bsv-blockchain/teranode/pull/2280)
