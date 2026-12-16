# Wallet consent and payment recovery

A host can authorize one operation, grant temporary access, or save a permission token. A temporary permission creates no transaction. Spending remains a separate decision.

## Connect an application

Use one `WalletPermissionsManager` per authenticated wallet, profile and network. Install the host callbacks before accepting application requests. The following example assumes a trusted UI that selects a subset of a declared group and shows its originator and scope.

```ts
import { WalletPermissionsManager } from '@bsv/wallet-toolbox'

const manager = new WalletPermissionsManager(wallet, adminOriginator, {
  preferAppPermissionGroups: true,
  differentiateActionLabelOperations: true,
  spendingAuthorizationMode: 'alwaysPrompt'
})

manager.bindCallback('onGroupedPermissionRequested', async request => {
  const granted = await chooseAccess(request)
  if (!granted) return manager.denyGroupedPermission(request.requestID)

  const result = await manager.grantGroupedPermissionWithOutcome({
    requestID: request.requestID,
    granted,
    sessionDurationMs: 300_000
  })
  showCurrentAccess(result.grants)
})

manager.bindCallback('onSpendingAuthorizationRequested', async request => {
  if (!(await approvePayment(request))) return manager.denyPermission(request.requestID)
  await manager.grantPermissionWithOutcome({ requestID: request.requestID, ephemeral: true })
})
```

Treat `requestID` as an opaque, single-use identifier. Concurrent requests for the same capability may share a prompt. Revoking its session rejects the outstanding call immediately, even when the dialog is still open. An answer for that dialog cannot settle a later prompt. Close the stale dialog and discard its answer.

Always settle host prompts, including on dismissal or UI failure. Await the decision once, release deferred application calls on success, show errors on rejection and refresh the access inventory. For a mixed manifest, present the selected non-spending scopes separately. In per-payment mode the manager excludes standing spending requests from the group, ignores existing allowances, and never mints a spending token. Each payment has a separate decision, even for concurrent requests with the same amount. A request that sets `seekPermission: false` cannot open a prompt.

The optional `permissionPolicy` hook runs after administrator, reserved-name and configured exemptions, before caches and saved tokens. It receives the normalized originator, request scope, usage context and `seekPermission`. Return `'deny'` to reject with `ERR_PERMISSION_DENIED`, `'continue'` for the usual checks, or `'allow'` for this call only. An allow cannot bypass `alwaysPrompt` for spending. An invalid decision or rejected hook fails closed. An Action Label request carries `actionLabel` including its operation. Existing broad label grants still cover both listing and applying.

## Handle persistence explicitly

The three methods `grantPermissionWithOutcome`, `grantGroupedPermissionWithOutcome` and `grantCounterpartyPermissionWithOutcome` resolve with a serializable `PermissionGrantOutcome`. Each entry in `grants` contains the approved request scope and its absolute `expiresAt` in milliseconds. Zero denotes no timed expiry. The persistence field determines how the approval applies.

| Persistence | Host behavior                                                                            |
| ----------- | ---------------------------------------------------------------------------------------- |
| `once`      | Complete the pending individual operation. No subsequent authority.                      |
| `session`   | Show the temporary permission and expiry. No token, backup, renewal or deferred charge.  |
| `token`     | Refresh the saved permission list. The token action can still await broadcast or mining. |

A rejection indicates the requested grant did not complete. Never treat an error message or a funding exception as an approval. Existing individual `grantPermission` calls without a session option retain their legacy early waiter settlement. Adopt the outcome methods for matching host and application settlement. Legacy grouped token writes can involve several transactions. After a partial failure, reconcile stored permissions before retrying.

- `sessionDurationMs` selects free, temporary access for 1 ms through 30 minutes. It requires privileged-operation differentiation. The manager refuses spending, privileged keys, ambiguous level-2 peers and conflicting lifetimes. An individual session grant covers its approved usage. A manifest approval covers the selected scopes across usages. A basket listing or removal request checks that exact operation before and after the group decision. An insertion-only session cannot satisfy it. Pass `usageType` to `hasBasketAccess` when checking an operation other than insertion.
- Standing spending authorizations have a monthly amount and no expiry. A nonzero `expiry` is rejected before saving an individual or grouped spending token. Use a one-time payment approval when an indefinite allowance is inappropriate.
- `unfundedSessionDurationMs` explicitly permits the selected temporary alternative when a new non-spending token action cannot be funded. The host must disclose that alternative when requesting consent. The result has `persistence: 'session'` and `reason: 'unfunded'`. Any requested token expiry in epoch seconds further limits the session. Only a typed preparation-time funding error qualifies. A mixed spending group, renewal, review, multi-batch write or lost signing reply cannot activate fallback.
- `listSessionPermissions()` returns detached temporary scopes. Include them alongside the separate saved-token inventory. `revokeSessionPermissions(originator, ['protocol'])` clears that category and returns the number of temporary grants removed. Omit categories for an entire app, or omit both arguments on logout or lock. `revokeAllForOriginator` also clears selected temporary permissions, even with an empty token inventory. Saved tokens remain independently valid until spent. A successful `revokePermission` or `revokePermissions` clears only matching saved-token caches, temporary scopes and prompts. Unrelated grants and prompts survive. A failed token write leaves those scopes intact. For best-effort batches, check the returned list of successfully revoked tokens.
- Recreate the manager on identity, profile or network changes. Clear sessions when authentication ends. A component remount or ordinary background transition need not end an authenticated session. Never copy temporary grants to another manager.

## Review the exact wallet change

For a paid save, pass `review` to `grantGroupedPermissionWithOutcome`. For a removal, pass the same callback shape as the second argument of `revokePermissions(tokens, review)`. A review covers a single transaction of up to 25 new non-spending tokens or 15 verified existing tokens for removal. No splitting or automatic retry is attempted. The caller must use the same local signer and manager for review and submission.

```ts
const review = {
  confirm: async cost => showWalletChange(cost),
  beforeSubmit: async cost => {
    if (!sessionIsCurrent()) return false
    await recordOriginalReference(cost.reference, cost.total)
    return sessionIsCurrent()
  }
}
await manager.grantGroupedPermissionWithOutcome({ requestID, granted, review })
```

The frozen quote carries the reference, requested outputs, recovered inputs, network fee, storage fee and total in satoshis. A negative total is a credit. Confirmation runs after binding the requested transaction and before any input signature. The manager checks the final decision again immediately before submission. Both callbacks must return `true`. A declined confirmation with a verified abort reports `PERMISSION_ACTION_CANCELLED`. An unconfirmed abort reports `PERMISSION_ABORT_UNCONFIRMED` and needs reconciliation.

For other local, bound actions, call `readActionCost(result, requestedOutputs, recoveredInputs)` with the exact signable result and independently checked satoshi totals. The manager's administrator-only `signReviewedAction(args, originator, beforeSubmit)` awaits a final host checkpoint. Its callback must throw to stop signing.

Before handoff, each supplied spend must identify a caller input with a declared unlocking script limit. The manager checks the hex script against the byte limit for that outpoint, including when the wallet reorders inputs. Local validation failures trigger an abort of the unsigned action. After handoff, even a typed wallet error can leave submission uncertain.

A lost reply leaves the original reference blocked. The manager neither aborts nor re-signs it. Inspect `listUnresolvedSubmissions()` and reconcile against the original transaction and wallet history. The list belongs to this manager instance. Persist the reference in the host's operation journal before submission to survive a restart. Never replace a transaction based solely on a timeout or a missing receipt.

## Distribution and migration

Use the same API with `@bsv/wallet-toolbox`, `@bsv/wallet-toolbox-client` and `@bsv/wallet-toolbox-mobile`. Upgrade the package that constructs the manager, including any delegated wallet layer. Reviewed transactions require an SDK with `completeBoundAction.reviewVersion === 1`. Older peers may continue to use the existing unreviewed APIs.

Keep policy, callbacks and authorization in the trusted wallet host. Across IPC or worker boundaries, transfer a correlated decision result or structured error code. Recheck session ownership before applying the response. Avoid forwarding raw tokens or secret application data. These host APIs add no BRC-100 wire fields.
