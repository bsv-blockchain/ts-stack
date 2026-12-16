# Recovering an interrupted wallet submission

Keep the original transaction ID and action reference until the wallet has a verified outcome. A service timeout, local write failure, or missing receipt cannot establish whether a payment reached a provider. Do not create a replacement payment from that observation.

## Submission and proof checks

The captured storage writer records submission intent and moves the sender's immediate action to `sending` before calling a provider. If that durable write fails, the provider is never called. Recording intent does not set `wasBroadcast`. Only evidence of acceptance can do that. A signed, outgoing legacy action in `unprocessed` can have a lost reply. Aborting it or failing it solely because of its age would free the original inputs. The wallet keeps those inputs reserved. Unsigned preparations and genuinely unsent actions remain cancellable. A sender cannot cancel a signed no-send action once another profile on the same provider has started submitting it, even if the chain still reports an unknown result.

When a proof check times out after an attempt, the monitor can queue the **same signed bytes** again. Local BEEF assembly errors cannot turn a previous attempt into a failed payment. For unresolved attempts, a positive `maxRebroadcastAttempts` stops automatic resubmission after the configured cycles and leaves proof monitoring active. A zero limit retains unlimited cycles. Previously accepted transactions keep the existing explicit-cap behavior.

For an immediate `sendWith` group, a local failure while rebuilding the final BEEF holds the whole group before submission. Reconcile the original transaction IDs and retry the complete group after repairing the local evidence. A local preparation error is neither a network verdict nor proof that a retry has been scheduled.

## Scheduled groups

For delayed `sendWith`, every prepared member and its sender status enter the queue in one transaction. A stale request or a failed update rolls back the group. Retry using the original IDs after reconciliation.

Holding a retry stops submission only. Previously attempted requests remain eligible for proof checks and status reconciliation while queued, including when SSE is disabled. Fresh queue entries are excluded from those network lookups.

`MonitorOptions.allowScheduledBroadcast` is an optional synchronous, hold-only callback. It receives request metadata and the IDs of other unproven raw transactions in the final envelope. With a callback installed, only a literal `true` permits the handoff. An exception holds the group. A decision applies to the whole scheduled group, never to a subset. Foreground sends do not use this callback.

For example, a host can require review before a scheduled send includes an unproven ancestor.

```ts
const options = {
  ...monitorOptions,
  allowScheduledBroadcast: ({ unprovenAncestors }: { unprovenAncestors: readonly string[] }) =>
    unprovenAncestors.length === 0
}
```

The monitor scans bounded pages and returns to the front after the tail. A held group, changed batch, or inactive owner cannot authorize or block an unrelated payment. Storage and transport errors still surface to the caller.

## Recovering missing input evidence

Set `recoverMissingInputProofs: true` in the storage provider options to enable read-only recovery. By default it is off. An authenticated `findProvenTxReqsAuth` lookup by one exact transaction ID may return reconstructed input BEEF when the stored envelope is empty. The transaction must have one matching outgoing action for that user. Every parent must already be present locally with a proof matching the active chain. The wallet checks the original transaction, input scripts and complete BEEF. This path never posts a transaction or changes the stored request.

Recovery is limited to 12 inputs, 256 KiB of evidence, four concurrent lookups per provider, and a 2.5 second response budget. An unavailable tracker, timeout, invalid proof or failed check leaves the original response unchanged. Treat missing evidence as unresolved.

## MySQL synchronization

For whole-second MySQL checkpoints, the reader recovers an adjacent rounded-up boundary from completed entity timestamps. During a paged sync, the merge map stores the precise original lower bound with its offsets. After an interruption, the reader restores that same bound and removes the internal marker before handing progress to the merge engine. The largest timestamp seen on an unfinished page is unsafe as a new cursor. Historical partial pages without a marker keep their existing offset basis. No schema migration is required.

## Distinguish intake from acceptance

For each selected ARC or Arcade provider set `requireNetworkAcceptance: true` on
its configuration (`arcConfig`, `arcGorillaPoolConfig` or `arcadeConfig`). With
this option, an intake acknowledgement such as HTTP 202 `RECEIVED` leaves
the outcome unresolved. Keep the signed request and poll the same transaction
or listen for updates. With strict Arcade enabled, an SSE `SENT_TO_NETWORK`
event also leaves the request pending. Wait for actual network observation,
acceptance or a verified proof. The default preserves the existing POST and
forwarding behavior, including terminal HTTP 400 refusals. Use strict mode
on every selected ARC or Arcade provider to keep ambiguous intake refusals
pending on resubmission.

Polling and SSE now ignore prose-only conflicts, retry exhaustion without a
network verdict, and intake-only rejection codes as grounds for freeing inputs.
A structured rejection with a competing transaction, a spent-input verdict or
an explicit conflict status can still require review. Do not infer that a second
payment is safe from a service error or a pending state.
