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

The multiuser SQL monitor reads up to 64 known active wallet outputs per page. Each run starts at most eight pages, stops starting pages after 1.5 seconds or an entirely inconclusive response, and resumes from a durable cursor. A fixed highest output ID prevents new arrivals from extending a sweep forever. Healthy sweeps restart hourly. A sweep with unknown results retries after 15 minutes. A stored body and proof can avoid another download, but current inclusion and spend status are always checked. The monitor retains a verified spender promptly, even before the 100-block depth threshold for a durable spendability change. Ownership checks and reversible spend receipts still apply. Operator and failed-broadcast reviews can query their chosen outputs directly. None of these reads discovers deposits to an arbitrary address.

Teranode's transaction endpoint can return raw or extended-format bytes. The adapter removes extended input annotations before checking the transaction ID, and validates each BRC-74 proof against the wallet's own active header. [Bulk spend-status route](https://github.com/bsv-blockchain/teranode/pull/950) · [Anchored status proposal](https://github.com/bsv-blockchain/teranode/pull/2280)

## Reusing evidence across wallet operations

Pass a local evidence reader as the optional third argument to `getOutpointStatuses(points, signal, retained)`. Given a transaction ID, it returns a promise of `{ rawTx, merklePath }` or `undefined`. The wallet checks the transaction ID, active-chain proof and relevant input or output before relying on the record. An orphaned proof can be replaced without downloading the body again.

Each service view retains up to 64 transactions or proofs within a four MiB serialized byte budget. Only bodies and proofs are reusable. Every spend query obtains a new operator observation and checks the current tip. Requests group by transaction ID, share header reads for that attempt and use up to four ordinary evidence readers concurrently. Authenticated evidence requests use one reader at a time to honor wallet decisions.

A wallet configured with paid operators can also recover missing bodies and proofs through `getRawTx` and `getMerklePath` after ordinary providers fail. Each standalone call has its own budget. The status call shares one budget across providers and all its evidence requests. By default, evidence GETs are credential-free. Enable `authenticatedEvidence` only for an operator offering BRC-105 evidence reads. An unscoped background service cannot use a customer's wallet for payment.
