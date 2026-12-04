# Checkout receiver

Load the 32-byte store encryption key from the deployment’s protected secret store. Configure EpicReceiverBackend as the backend for EpicCheckout. The application provides independent network state, a real receiving BRC-100 wallet and processor contracts:

```ts
import { EpicCheckout, EpicReceiverBackend, checkoutHandler } from '@bsv/epic/server'
import { SqliteAttemptStore } from '@bsv/epic/server/sqlite'

const backend = new EpicReceiverBackend(ports)
const checkout = new EpicCheckout({
  backend,
  store: new SqliteAttemptStore(path, key),
  chain,
  branch,
  scheme,
  gate
})
const receive = checkoutHandler(checkout, authenticatedBRC104Principal)
```

For multiple serving replicas, import `MySqlAttemptStore` from `@bsv/epic/server/mysql`. During deployment, create the table once using `await MySqlAttemptStore.open(migrationPool, key, true)`, then close that store and pool. Each serving replica uses `await MySqlAttemptStore.open(applicationPool, key, false)` on the same writable InnoDB primary with the same 32-byte secret. Give the serving account read/write access to the application database. Configure the server and client packet limits to accommodate encrypted journal rows containing retained transaction evidence. Keep the secret available for recovery and restore the database together with its matching key.

`resolveTerms` returns a verified exact registration outpoint in txid.0 notation, beneficiary identity, receiving mode, asset, expiry, payer binding and signed terms. In direct mode configure the beneficiary wallet. With facilitation this wallet is the service identity; derive the public receiving child using the anyone sender and the signed beneficiary. Check the limited private invoice route projection or the full signed route before returning terms. Bind chain, profile, service URL, beneficiary and certification decisions to the authenticated deployment.

The backend parses the canonical BRC-232 bytes, requires one exact receipt, loads all named sources and reconstructs the derived payment script. It verifies the BRC-177 authenticated root against the payer, expected network, distinct funding anchor and exclusive expiry margin, and runs Bitcoin input scripts. Addressed authorization fixes the complete unsigned transaction, exact parent identities and the payment receipt. Final addressed settlements must exercise the payer role signature in the one-of-two marker.

Supply a validated ChainTracker, a synchronized spend index returning exact spenders, and a consensus finality check scoped to the same branch. `assertActive` repeats the current branch and registration check immediately before publication. Implement `review` for fees, unexpected change, resource limits, consent and application-specific policy. Configure a processor that accepts complete ancestor packages where necessary, reports affirmative acceptance by exact txid, and atomically refuses dispatch after the deadline. Never return absent when the provider is unreachable. Keep the same outpoint stable during retry and independently reconcile its actual spender. For shared processes persist publication intents and use a processor adapter with idempotent dispatch by chain and txid; internalization must likewise be idempotent for the same wallet, txid and output index.

For 1Color, `deployment` supplies the exact BRC-62 proof of deploy output zero. `verifyInput` must prove each input's historic lineage/admission under that exact asset. It must work during recovery after the settlement consumes the input. `admit` verifies admission of the processed subject and its designated output under the asset's topic rules. The backend independently checks an empty required-profile set, value roles, satoshi carriers, whole-transaction unit conservation, beneficiary script and receipt. Configure `registrationSpend` to verify the exact tm_epic acknowledgment for an invoice spend, including on recovered submissions.

A processor outage, unknown spender, missing admission or ambiguous wallet effect leaves the claimed delivery pending. A recovery after reservation expiry may confirm a previously processed transaction or retry exact wallet internalization. It cannot initiate a new Bitcoin publication. Facilitated mode returns delivered after processing and admission; EpicCheckout separately persists the inbox and verifies the beneficiary acknowledgment. Use BRC-103/104 mutual authentication, protect the evidence and keys at rest, separately scope production and unsafe namespaces and preserve the attempt database through restarts.
