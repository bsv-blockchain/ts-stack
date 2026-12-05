# Checkout receiver

Load checkout keys from the deployment’s protected secret store. Configure EpicReceiverBackend as the backend for EpicCheckout. The application provides independent network state, a real receiving BRC-100 wallet and processor contracts:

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
const shutdown = new AbortController()
const recovery = checkout.runRecovery({
  signal: shutdown.signal,
  onError: reportPrivateRecoveryFailure,
  retentionCutoff: () => Math.floor(Date.now() / 1000) - surplusEvidenceRetentionSeconds
})
const receive = checkoutHandler(checkout, authenticatedBRC104Principal)
```

For multiple serving replicas, import `MySqlAttemptStore` from `@bsv/epic/server/mysql`. During deployment, create the table once using `await MySqlAttemptStore.open(migrationPool, key, true)`, then close that store and pool. Each serving replica uses `await MySqlAttemptStore.open(applicationPool, keys, false)` on the same writable InnoDB primary. New MySQL journals use a `JournalKeyring` with an independent 32-byte index key and a fresh 32-byte AES key for the initial positive version. Give the serving account read/write access to the application database. Configure the server and client packet limits to accommodate encrypted journal rows containing retained transaction evidence. Keep the secret available for recovery and restore the database together with its matching key.

`resolveTerms` returns a verified exact registration outpoint in txid.0 notation, beneficiary identity, receiving mode, asset, expiry, payer binding and signed terms. In direct mode configure the beneficiary wallet. With facilitation this wallet is the service identity; derive the public receiving child using the anyone sender and the signed beneficiary. Check the limited private invoice route projection or the full signed route before returning terms. Bind chain, profile, service URL, beneficiary and certification decisions to the authenticated deployment.

The backend parses the canonical BRC-232 bytes, requires one exact receipt, loads all named sources and reconstructs the derived payment script. It verifies the BRC-177 authenticated root against the payer, expected network, distinct funding anchor and exclusive expiry margin, and runs Bitcoin input scripts. Addressed authorization fixes the complete unsigned transaction, exact parent identities and the payment receipt. Final addressed settlements must exercise the payer role signature in the one-of-two marker.

Supply a validated ChainTracker, a synchronized spend index returning exact spenders, and a consensus finality check scoped to the same branch. Use the `inclusion` port to fetch a fresh Merkle path when the original saved BEEF predates inclusion or the original proof no longer verifies. `assertActive` repeats the current branch and registration check immediately before publication. Implement `review` for fees, unexpected change, resource limits, consent and application-specific policy. Configure a processor that accepts complete ancestor packages where necessary, reports affirmative acceptance by exact txid, and atomically refuses dispatch after the deadline. Never return absent when the provider is unreachable. Keep the same outpoint stable during retry and independently reconcile its actual spender. For shared processes persist publication intents and use a processor adapter with idempotent dispatch by chain and txid; internalization must likewise be idempotent for the same wallet, txid and output index.

For 1Color, `deployment` supplies the exact BRC-62 proof of deploy output zero. `verifyInput` must prove each input's historic lineage/admission under that exact asset. It must work during recovery after the settlement consumes the input. `admit` verifies admission of the processed subject and its designated output under the asset's topic rules. The backend independently checks an empty required-profile set, value roles, satoshi carriers, whole-transaction unit conservation, beneficiary script and receipt. Configure `registrationSpend` to verify the exact tm_epic acknowledgment for an invoice spend, including on recovered submissions.

A processor outage, unknown spender, missing admission or ambiguous wallet effect leaves the claimed delivery pending. A recovery after reservation expiry may confirm a previously processed transaction or retry exact wallet internalization. It cannot initiate a new Bitcoin publication. Facilitated mode returns delivered after processing and admission; EpicCheckout separately persists the inbox and verifies the beneficiary acknowledgment. Use BRC-103/104 mutual authentication, protect the evidence and keys at rest, separately scope production and unsafe namespaces and preserve the attempt database through restarts.

## Startup and recovery

Start the supervised `runRecovery` task with each checkout namespace. It walks bounded encrypted indexes and starts immediately when the host starts. Claims eligible for new publication have a separate scan budget from previously observed and expired claims. Abort the task and await it before closing the store. Bound host port calls and alert on repeated failures, recovery scan latency, overdue unresolved claims and loss of processor, topic or wallet availability. Multiple workers and concurrent requests can observe or deliver the same job. The host's processor, admission and wallet adapters must converge on the same chain, exact TXID and output index after any duplicate request or reply loss.

A claim and its exact signed delivery enter the same transaction as the duplicate-credit guard and the recovery index. The worker tries a conforming new publication only before the exclusive deadline, after current scope and policy checks. If the host configures `beforeReserve` or a claim includes a prior challenge, implement `beforeRecover` with a durable, independently verifiable decision tied to the original claim. Recovery cannot authenticate the original BRC-103 transport session. Without that decision, or after the deadline, recovery still reconciles earlier publication, admission and wallet insertion. Previously observed jobs remain indexed for reorganization checks. Account for a reversion to pending and apply the merchant's separate fulfillment and accounting reversal policy.

A journal created before the recovery index has only opaque HMAC row identifiers. Pause the old writers, retain a matched authenticated backup and the operator's authenticated inventory of exact payer/code/attempt tuples, then invoke `indexLegacyAttempt` for existing checkout attempts. Reconcile that inventory against any previously released artifacts, processor observations and wallet credits before admitting new checkouts. Missing tuple evidence is a migration blocker for that claim. Preserve its original journal and evidence while resolving it.

## Retention

Set the cutoff to the Unix second through which the published policy allows deletion of surplus evidence. The recovery task can run the bounded retention sweep via `retentionCutoff`. New claims remove the separate preflight authorization copy as part of the claim transaction. The sweep removes expired authorization copies and historical reply rows while preserving the current protocol reply and monotonic revision. Facilitated checkout stores one copy of the exact signed delivery, and inbox entries point to it. The sweep retains every unresolved claim, the signed evidence used for reorg reconciliation, the current beneficiary inbox and acknowledgment, invoice guards and outpoint deduplication. Apply separate retention to records owned by other integrations and expire old backups under the same documented custody policy.

## MySQL key rotation and authenticated restore

Keep all required keys and backup fingerprints in an authenticated inventory separately from the encrypted database and its backups. A legacy 32-byte master remains readable. Use `deriveLegacyJournalKeys` to obtain the stable index key and the legacy AES key (version zero). For migration pass both together with the original secret as `legacySecret`, and add a fresh positive data-key version. Quiesce old binaries that do not follow the write fence before activating any positive version.

1. Distribute a keyring with old and next data keys to every writer and maintenance process. Open the journal and verify that every replica can read the current fence.
2. Call `activateDataKey(nextVersion)` with a version greater than the current one. The fence serializes activation against writes, and every upgraded writer follows its authenticated version. An upgraded replica missing the new key fails closed.
3. Call `rekeyPage(cursor, limit)` starting with an undefined cursor, then pass each returned `next` cursor until it is undefined. Each page authenticates locked rows before rewriting ciphertext in place. Retrying a page is safe, and a later complete pass should rewrite zero old rows. Run one rotation at a time. Verify a full snapshot with the new active key and without the old key before removing that key from serving processes. Keep the old data key in backup custody for backups that still require it. The index key remains stable because pre-existing opaque row IDs cannot be recomputed without their logical names.
4. During a writer-quiesced backup window, export the InnoDB snapshot (use `mysqldump --single-transaction --hex-blob` for a logical export) and capture `verifySnapshot()` for the same database state. Record the ciphertext fingerprint and row count in the independent authenticated inventory. Preserve the active version and matching keys for that backup.
5. Restore into an isolated writable primary and call `verifySnapshot(expectedFingerprint)` using the independently retained fingerprint. This authenticates every row, the index key and the write fence, and detects loss, substitution or rollback relative to the chosen snapshot. Reconcile the restored claims with current external state before admitting work. Include processor, topics, wallet storage and accounting in the recovery drill.

The MySQL integration test exercises stale-writer rejection, bounded rekey, retirement of the old serving key, and an authenticated dump/restore in the pinned test container. The process-kill tests use independent durable fixture stores for the processor, topic and wallet effects. A deployment has to exercise the same boundaries with its installed integrations and real failure domains.
