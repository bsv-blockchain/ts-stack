# EPIC overlay

Register `new EpicTopicManager()` as `tm_epic` and `new EpicLookupService(archive, currentView)` as `ls_epic` in the BSV overlay engine. Enable its normal Bitcoin validation. Both components use the profile validator, registration script and commitment checks from this package. To deploy an extension, pass the same marker parser to the manager, service, archive and resolvers. The parser must validate all normative fields and the script before returning its digest and intrinsic status.

Supply each issuance and every spend to the topic (including revocation or settlement with no replacement marker). Retry its original BEEF until acknowledged. Submit asset transitions to the asset topic as required. Use independent acknowledged SHIP hosts for publication and use trusted SLAP discoveries or explicitly configured HTTPS hosts for queries. Services for different chains require separate archives and independent Bitcoin views.

## Serving a synchronized archive

```ts
import { EpicLookupService, EpicTopicManager, epicLookupHandler } from '@bsv/epic/overlay'
import { SQLiteEpicArchive } from '@bsv/epic/overlay/sqlite'

const archive = new SQLiteEpicArchive(databasePath, verifiedBranchIdentity)
const manager = new EpicTopicManager()
const lookup = new EpicLookupService(archive, () => chainIndex.currentCompleteView())
const handleLookup = epicLookupHandler(lookup)
```

Mount the Fetch handler on the BRC-24 POST route for EPIC. When a server hosts multiple services, route its other service names to their own handlers. The public response contains only BEEF and index 0. The handler serves retained BEEF directly even if the Engine pruned its transaction graph. An uninitialized, stale, over-limit or unavailable index produces an error. Configure HTTPS, bounded concurrency, ingress body limits and request timeouts on the HTTP host.

The chain index supplies a view token covering the selected ancestry **and** the pending spend/registration generation. Feed the archive validated Engine callbacks. Each new observation clears the prior completeness token. At startup and after every fork, restore or import missing intrinsic records and unconfirmed admissions from your peers and reconcile their exact subject transactions against the validated chain/mempool index. At a verified synchronization barrier use:

```ts
const revision = archive.revision()
const { view, changes } = await verifiedIndex.deltaThroughStableView()
archive.synchronize(revision, view, changes)
```

The index must supply every relevant admission, orphan, spend and withdrawal since the last durable checkpoint, including proof upgrades and non-registration spends. Revalidate conflicting transactions and their descendants. A spend observation names the exact spender. Undo each displaced spender by identity, then readmit the selected issuance if appropriate. Conditional writes reject concurrent observations so the worker can recompute the delta. Never certify a fresh empty database by calling synchronize with an empty change array. Engine eviction withdraws a candidate from the current view and retains its bytes. A subsequently confirmed issuance can be readmitted. Keep recoverable backups and replicate archived intrinsic registrations, including their BEEF, for the service lifetime. SQLite uses WAL, FULL synchronization and one writer at a time; share a transactional backend implementing EpicArchiveStore for multi-host operation. Use a Node runtime providing node:sqlite for this subpath.

## Wallet resolution

```ts
const resolver = new EpicKnowledgeResolver({
  digest,
  hosts,
  journal,
  chains,
  context,
  maximumAgeSeconds: 30
})
try {
  const result = await resolver.refresh(currentVerificationContext)
  if (result.state === 'resolved') {
    // Confirm payee, amount, branch binding and profile-specific requirements before signing.
    await display(result.transaction, result.included)
  }
} finally {
  await resolver.close()
}
```

The resolver accepts no default host. Each configured host gets a separate LookupOutputSource scope. Output Knowledge journals receipts, deduplicates facts and verifies BEEF against the supplied immutable header view. Included or final unconfirmed candidates can resolve; only a fresh listing qualifies a non-intrinsic registration. For a claimed absence every selected host must finish with an empty list. Timeout, malformed data, limits or zero discovered hosts leave an otherwise empty lookup indeterminate. A verified collision or known conflicting evidence blocks use. Implement ChainViewResolver with your independent chain history, supply a new context after policy or tip changes, and choose hosts that are authoritative for the intended branch. An operator-selected HTTPS host learns the queried digest. Keep encrypted private journals, separated by scheme, account, chain and query. Use a durable Output Knowledge journal in deployed wallets. Treat verifier/transport budget exhaustion as an unavailable result. Query registration and evidence sizes supported by your chosen providers and verification backends before issuing unusually large codes.

`epicWalletResolver(openByDigestAndScheme, freshContext)` adapts these instances to EpicWalletClient. The application retains and closes opened resolvers. To reuse a confirmed intrinsic basket record offline, pass its exact BEEF, digest and current locally verified branch view to `verifyCachedEpic`. Reorgs and missing evidence require first resolution again. Preserve the evidence when a lookup fails and keep any prior payment in recovery.

For deployments maintaining independently verified EPIC UTXO, conflict and intrinsic indices, pass `verifiedIndex` to EpicKnowledgeResolver. If receipt budgets leave the ordinary lookup indeterminate, the resolver revalidates the full-size local BEEF using TransactionEvidenceCoordinator and the exact trusted header ancestry. This path supports registrations through 8,000,000 bytes with up to 32,000,000 bytes of complete candidate BEEF. It checks the index before returning and never turns an empty local cache into a federation-wide negative. The index's currentness decision must include transaction finality, branch replay policy, known conflicts throughout unconfirmed ancestry, synchronized membership and index-generation stability through completion. Call verifyIndexedEpic directly when operating solely from a validated local service.

Use `epicBroadcaster(chainScopedLookupResolver, broadcastFacilitator)` for SHIP submission of registration or spend. Check for success and the exact txid before recording acknowledgment. The broadcaster requires acknowledgment of tm_epic; a processor's Bitcoin acceptance and each asset topic's admission are separate.
