# CHANGELOG for `@bsv/message-box-client`

All notable changes to this project will be documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Table of Contents

- [Unreleased](#unreleased)
- [2.1.1 - 2026-04-24](#211---2026-04-24)
- [2.1.0 - 2026-04-20](#210---2026-04-20)
- [2.0.7 - 2026-04-08](#207---2026-04-08)
- [2.0.0 - 2026-02-06](#200---2026-02-06)
- [Template for New Releases](#template-for-new-releases)

## [Unreleased]

- Prepare `2.7.1`: Accepts bounded canonical base64 PeerPay transactions and tightens payment and synchronization boundaries. Canonical PeerPay base64 transactions are accepted; noncanonical or oversized inputs remain rejected.


- Prepare `2.7.0` with an SDK4 peer floor of `^4.0.1`; preserve all existing SDK2/3 alternatives and lower bounds. No wire or data migration.

### 2.7.0 candidate — live socket reconnection, room restoration and reported status

- **New: `onLiveStatus(listener)`.** Reports what the live socket is doing:
  `connecting`, `live` with the rooms joined on it, `reconnecting` after a drop
  something will recover from, or `closed` with nothing coming. A joined room is
  one requested on the current socket and not refused by the server: it is
  recorded when requested, and a refused join removes it from the status at
  once. Returns an unsubscribe function and calls the listener once immediately
  with the current status; `liveStatus` reads it without subscribing. A consumer previously had
  to send a message to find out, which is why one downstream package kept a
  self-addressed ping purely to manufacture that traffic. A listener that throws
  is reported and does not stop the others. The status describes the socket
  only: `listMessages` polling stays required for correctness whatever it says.

- Keep a socket Socket.IO is still reconnecting. A transient `disconnect` used
  to drop the client's reference without closing the socket, leaving an orphan
  that kept reconnecting, re-sent `authenticated` down whichever socket had
  replaced it, and cleared that healthy socket on its own next drop. Every
  handler is now bound to the socket it belongs to.
- Track rooms the consumer asked for separately from rooms joined on the
  current socket, and re-emit them after each `authenticationSuccess` — not on
  `connect`, because the server refuses joins from an unauthenticated socket.
  Membership is cleared on a drop, since it belongs to the server-side socket
  that joined.
- Rebuild after `io server disconnect`, which Socket.IO never retries, so a
  subscriber that makes no calls of its own recovers. Only a socket that
  authenticated is rebuilt, so a server refusing authentication is not retried
  in a loop. The first rebuild is immediate and each further one doubles from
  one second to a thirty-second cap. The count resets once a socket holds its
  authentication for as long as the next delay would have been, so a relay that
  drops its sockets a little after that window still gets an immediate rebuild
  each time; the backoff bites when drops come faster than the current delay.
  `disconnectWebSocket` cancels a rebuild in flight.
- Read `socketOptions.managerOptions.reconnection` and honour `false` by
  disposing on a drop. Nothing rebuilds on its own under that setting, which is
  the host's choice and is documented on the option.
- `leaveRoom` releases its room before the connected guard, so leaving while
  disconnected no longer leaves a claim that the next connection rejoins.
  `disconnectWebSocket` clears rooms and handlers, as deliberate teardown.
- `getJoinedRooms()` reports the rooms joined on the current socket, in the
  sense above. Mutating the returned set no longer cancels a rejoin; use
  `leaveRoom`.
- Read the server's answer to a join. `joinedRoom` and `joinFailed` have always
  been emitted and were never listened for, so a refused join left the client
  certain it was subscribed to a room it had never been given. The record is
  still made optimistically on emit, so a server that answers nothing behaves
  exactly as before. **Correcting it needs a server that names the room on
  `joinFailed`**, which is new alongside this release: without a room the event
  cannot be attributed to any of the joins that may be in flight, and it is
  logged and otherwise ignored.
- One live-message listener per room per socket, reading its subscribers at
  delivery time. `leaveRoom` followed by another `listenForLiveMessages` used
  to attach a second listener — there is no `off` — and every message after
  that arrived twice for the life of the socket. A message is decrypted once
  however many subscribers a room has, and a subscriber that throws no longer
  costs the rest of the room its message.
- One acknowledgement listener per room, with sends queued behind it. Each
  `sendLiveMessage` used to attach its own and rely on an `off` the socket
  wrapper does not have, so they accumulated for the life of the socket and
  every acknowledgement walked all of them. A refusal carries no `messageId`,
  so the oldest send in flight still takes the acknowledgement, as before.
- `sendLiveMessage` falls back to HTTP when the socket cannot be established,
  authenticated or joined, instead of throwing. Right after a server restart the
  reconnected socket can be closed again while the send waits on it, and the
  send used to fail with `WebSocket disconnected` and store nothing; an
  authentication timeout failed the same way. Invalid parameters still throw,
  and so does a conflicting WebSocket identity pin, which is a misconfiguration
  that falling back would hide.
- Pace room joins: at most 16 await the server's answer per socket, and the rest
  are sent as `joinedRoom` or `joinFailed` arrives for a room in flight, or after
  five seconds without one, so a server that answers nothing still gets every
  join. The server drops a socket with more than 32 signed messages in process,
  so a client on more than 32 boxes, which re-sent every join at once after each
  authentication, was dropped, rebuilt and dropped again without ever holding a
  room. A drop clears the queue with the membership. The record stays
  optimistic: a room is in `getJoinedRooms()` from the moment it is requested,
  queued or sent, and `joinRoom` still resolves at once.
- **A live message is delivered a tick after it arrives.** It already was for
  an encrypted message; now it always is, because the body is read before any
  subscriber is called. A consumer asserting synchronous delivery in a test
  needs to let the microtask run.

### 2.6.0 candidate — bounded PeerPay receive interoperability

- Accept canonical standard base64 transaction strings alongside existing byte
  arrays and numeric-key JSON objects in list, live and indexed PeerPay receipt.
- Bound encoded/decoded sizes before conversion and retain wallet validation and
  acknowledgement order. Sender encoding and relay limits are unchanged.
- Keep #548 relay/preflight and #503 durable refund/outcome milestones open.

- Prepare `2.6.1` as a dependency-manifest patch candidate; retain existing APIs, peer ranges, defaults and migration requirements.

### 2.6.0 candidate — list APIs keep payments the wallet did not store (#503)

- `listMessages()` and `listMessagesLite()` now report `paymentOutcome` on each
  message that carried a payment (`'internalized'`, `'failed'`, `'skipped'` or
  `'no-wallet-outputs'`), and keep that `payment` on the returned message unless
  the wallet accepted it. Before, the payment envelope was always removed and a
  failed internalization was only logged, so a caller that acknowledged the
  message deleted the only copy of the payment. Both fields are optional and
  absent on messages without a payment. `listMessagesLite()` never internalizes,
  so it now returns payments as `'skipped'`. A payment missing its transaction
  or outputs is reported as `'failed'` instead of being skipped silently.
  Migration: none required; to avoid losing payments, store any returned
  `payment` before acknowledging its message.

### 2.5.4 candidate — require the BRC-29 acceptance fix

- Raise the `@bsv/sdk` peer floor from `^2.8.0` to `^2.8.6`. SDK 2.8.0 through
  2.8.5 derive the wrong recipient key in `Brc29RemittanceModule.acceptSettlement`,
  so `PeerPayClient.acceptPayment()` and `rejectPayment()` fail for every valid
  incoming payment. No source change; SDK 2.8.6 fixes acceptance.

### 2.5.3 candidate — CommonJS SDK interop and send failure codes

- Fix the CommonJS build so `new MessageBoxClient()` no longer fails with
  `LookupResolver.default is not a constructor`; SDK classes are imported by
  name from the SDK barrels.
- `sendMessage()` HTTP failures now include the server's well-formed failure
  code, for example `Message Box send failed with HTTP 400
(ERR_DUPLICATE_MESSAGE).`, so callers can recognise an already-delivered
  message. Free-text server descriptions are still never copied into errors.
- Raise the `@bsv/sdk` peer floor to `^2.8.0`. The package already required
  SDK modules that first shipped in 2.8.0, so earlier 2.x SDKs never loaded it.

### 2.5.2 candidate — authenticated transport and payment hardening

- Internalize notification payments with the configured originator before acknowledgment.
- Require affirmative wallet acceptance in notification and PeerPay paths.
- For refundable payments, internalize, send the refund, then acknowledge.
- Keep issue #503 open for envelope/outcome handling and durable refund semantics.

### Added

- Added an optional `socketOptions` client option, forwarded to
  `AuthSocketClient` when the live socket is created. It carries the
  `AuthSocketClient` options other than `wallet` and `originator`, which the
  client owns, so callers can select Socket.IO transports (for example
  `{ managerOptions: { transports: ['websocket'] } }`) to reach deployments that
  do not carry Engine.IO's HTTP polling transport, and can also supply
  `requestedCertificates`, `sessionManager`, `maxPendingAuthMessages`, and
  `onError`. `managerOptions.autoConnect` is excluded and `false` is rejected:
  the socket is started when it is created, so disabling auto-connect could
  never connect. `managerOptions.retries` is excluded and nonzero values are
  rejected because AuthSocket does not send the Socket.IO acknowledgements
  needed to advance its message retry queue. Connection reconnection options
  remain supported.
  Nothing is forwarded when unset, so default transport negotiation and all HTTP
  code paths are unchanged.

- Added the `teratestnet` overlay preset. TTN clients must provide an explicit
  Message Box host until a dedicated TTN deployment is available, preventing
  accidental use of the existing testnet staging service.

### Changed

- Rebuild the UMD bundle with SDK 2.5.0 support for the optional
  `x-bsv-payment-known-txids` payment-ancestry extension. Compatible wallets can
  omit recipient-declared known ancestors from payment BEEF; absent headers
  preserve existing behavior. No consumer migration is required, and module
  consumers can enable the same extension with SDK 2.5.0 or later.

### Deprecated

### Removed

### Fixed

- Require the SDK patch that accepts binary Wallet Wire `Uint8Array`
  transaction results in BRC-29 payment construction, and rebuild the browser
  bundle with that correction. Historical `number[]` wallet results remain
  unchanged. PeerPay receipt also recovers the numeric-key object produced when
  a typed array crosses JSON transport, preserving pending cross-version
  payments.
- Normalize and validate BRC-100 transaction bytes at every Message Box JSON
  boundary: PeerPay, token settlements, paid-message delivery, batch delivery,
  remittance adaptation, live fallback, and receipt. Current typed-array,
  historical number-array, and numeric-key JSON representations now converge
  before wallet or adapter dispatch; malformed bytes are never acknowledged.

### Security

- Require every Message Box HTTP response to remain BRC-103 mutually
  authenticated, pin one curve-valid server identity per origin, restrict
  plaintext HTTP to loopback, and support independently provisioned durable
  `serverIdentityKeysByHost` pins.
- Validate and bound overlay advertisements, PushDrop envelopes, BEEF,
  identities, room, box, message, device, permission, and token values before
  wallet or application use.
- Snapshot outgoing send authority, bind quote and send rows to exact
  recipients and message IDs, enforce safe-integer fees and optional
  `maximumPayment` ceilings, and verify that returned Atomic BEEF preserves
  every requested script, amount, and remittance index.
- Make client diagnostics opt-in and event-only so wallet, message, payment,
  host, identity, token, transaction, and response data are not logged.

---

## [2.11.0] - 2026-12-31

- PeerPay now recognizes complete legacy BEEF payments, keeps matching relay IDs separate across inboxes and checks that a payment is unchanged before settling or returning it. Revision-capable relays can reject acknowledgements of replaced messages. The new `acknowledgeCreditedPayment` method removes a notice only after an independent wallet read confirms the exact credit. It never imports or sends funds. Wallets can now separate import from signed v1 receipt delivery and inbox cleanup.

  Migration: Typed callers can keep passing the complete `IncomingPayment` returned by the client. JavaScript callers can still pass `{ messageId }` for one decision after the same client lists or receives a unique original on the configured relay. This shortcut requires a verifiable wallet output and network, follows the 4 MiB recovery limit and tracks up to 1,000 distinct IDs per client without eviction. A cold ID, a repeated attempt or conflicting relay evidence cannot identify a prior decision because relays can reuse IDs. In these cases, pass the full verified payment. Re-list on the original relay, compare the sender, recipient, amount and exact transaction output with the retained decision, then pass that payment to the same client. Track wallet credits by network, recipient and transaction outpoint. For already credited payments, use `acknowledgeCreditedPayment(payment, network, readCredits)` on a relay supporting conditional acknowledgement. Use `acceptPaymentWithoutAcknowledgement(payment)` only when a fresh wallet read confirms no prior credit. For a confirmed credit, start with `sendCreditedPaymentReceipt(payment, network, readCredits, receiptJournal)`. These methods require a selection from the same client and authenticated indexed pagination. The receipt method never imports or acknowledges. Reconcile an interrupted response with the original sender before cleanup. Existing acceptance methods remain available. Receipt delivery requires an authenticated send response with one matching recipient and message ID in `results`. If an older relay omits this evidence, reconcile with the sender before cleanup. For legacy notices carrying a recipient fee, use the full payment returned by `listIncomingPayments` with the same client's `acceptPayment` or `rejectPayment`. Only an unchanged fee accepted by that client permits normal settlement. Read-only indexed and paged listing still skips paid envelopes.

## [2.10.1] - 2026-12-29

- Recover a pending Message Box host advertisement from its original wallet output after a lost response. Repeated requests avoid funding a second advertisement while discovery catches up.

  Migration: No consumer migration is required. Use the same wallet and host when checking an interrupted request. Recovery waits for a verified route if the wallet cannot provide the original transaction.

## [2.10.0] - 2026-12-28

- PeerPay can check a recipient inbox before funding and exchange payment notices with wallets using either derivation layout. Relay fees, payment reloads and acknowledgements stay on the selected route. Use listIncomingPaymentsPage to read one authenticated relay page without settling payments or authorizing relay spend. Zero-budget sends and quotes block relay payments even on older SDKs. Live acknowledgements match the original send by ID. A legacy storage switch copies wallet data separately from conditional primary changes on each store.

  Migration: No consumer migration is required. Use preflightPayment before funding and retain its returned host for delivery and recovery. Reopen both stores after an interrupted primary switch. Custom providers need `compareAndSetActive` to change a primary selection during a legacy switch.

## [2.9.0] - 2026-12-15

- Wallet hosts can review exact action costs, journal signing, grant scoped session access and verify account revisions. Storage preserves interrupted submissions and synchronization checkpoints. PeerPay and authenticated HTTP clients can recover original payments with opt-in receipts and order lookup.

  Migration: Existing wire calls remain supported. Hosts and applications can see these stricter results: - A standing spending authorization has no expiry. A grant with a nonzero `expiry` is rejected, for a single or a grouped spending approval. Omit `expiry` or use a one-time payment approval. - A permission `requestID` is an opaque, single-use identifier. Do not parse it or reuse it for a later prompt. - `signAction` through the permissions manager signs only caller inputs that declared an `unlockingScriptLength` in `createAction`. The supplied unlocking script cannot exceed that length. - A device with a saved UMP checkpoint accepts only a verified successor of that revision. Supply `readPredecessor` when the overlay omits the parent transactions of a mined renewal. - Recoverable PeerPay needs a wallet that returns the complete source chain up to each proof for a deferred action. A partial preview is refused before signing. - A new action cannot name a `sendWith` transaction that already waits in another queued broadcast group. If detected before storage, the action stays an unsigned draft. Abort it by reference or let the monitor expire it. If another writer claims the group after this check, the new signed member stays in `nosend` until handoff. Reconcile its status before cancellation. Never issue a replacement while submission is uncertain. Use a compatible SDK for reviewed actions. Configure durable journals and a read-only authenticated order lookup before enabling HTTP recovery. Enable peer receipts only with participating wallets. Reconcile uncertain submissions before authorizing another action. No schema migration is required.

## [2.8.0] - 2026-11-26

- PaymentToken now keeps an optional, bounded note and paymail from an incoming MessageBox payment. note is text of at most 500 characters and 2,000 bytes with no control characters; paymail is a name@domain address of at most 254 bytes that `parsePaymail` in `@bsv/ts-paymail` accepts. An invalid value is dropped and the payment is still returned. The token keeps exactly its old shape when the sender sent neither. Both fields are unverified text chosen by the sender. A token that carries a sender field is still rejected.

  Migration: No migration required. note and paymail are optional and absent on older senders.

## [2.1.1] - 2026-04-24

### Changed

- Updated the default MessageBox host to `https://message-box-us-1.bsvb.tech`.
- Updated documentation and tests to stop referring to legacy hosted endpoints as defaults.

---

## [2.1.0] - 2026-04-20

### Changed

- `init()` no longer automatically calls `anointHost()`. Applications that want to advertise their host on the overlay network must now call `anointHost()` explicitly. The client still initializes correctly and all send/receive/acknowledge operations work without anointing.
- `sendLiveMessage()` HTTP fallback paths now pass the caller's `overrideHost` through to `sendMessage()` rather than independently resolving the recipient's host. Behavior is equivalent for most callers; the change ensures explicit host overrides are respected end-to-end through fallback paths.

### Security

- Removed automatic overlay advertisement broadcast on client initialization, giving applications explicit control over when their host identity is published to the network.

---

## [2.0.7] - 2026-04-08

### Added

- Payment request methods on PeerPayClient:
  - `requestPayment()` — send a payment request with HMAC-based authorization proof
  - `cancelPaymentRequest()` — cancel a pending request (requires original requestProof)
  - `listIncomingPaymentRequests()` — list requests with HMAC verification, expiry, cancellation, and amount filtering (defaults: min 1000, max 10M sats)
  - `fulfillPaymentRequest()` — pay a request and send status response
  - `declinePaymentRequest()` — decline a request with optional note
  - `listPaymentRequestResponses()` — list responses to outgoing requests
  - `listenForLivePaymentRequests()` — WebSocket listener for incoming requests
  - `listenForLivePaymentRequestResponses()` — WebSocket listener for responses
- Permission management for payment requests:
  - `allowPaymentRequestsFrom()` — whitelist an identity
  - `blockPaymentRequestsFrom()` — block an identity
  - `listPaymentRequestPermissions()` — list whitelisted/blocked identities
- New message box constants: `PAYMENT_REQUESTS_MESSAGEBOX`, `PAYMENT_REQUEST_RESPONSES_MESSAGEBOX`
- New types: `PaymentRequestMessage` (discriminated union), `PaymentRequestResponse`, `IncomingPaymentRequest`, `PaymentRequestLimits`
- Default limit constants: `DEFAULT_PAYMENT_REQUEST_MIN_AMOUNT`, `DEFAULT_PAYMENT_REQUEST_MAX_AMOUNT`
- Unit and integration tests for all payment request methods

### Security

- Payment request cancellations are now authorized via HMAC proof — only the original sender can cancel a request
- Malformed message bodies are validated and discarded instead of silently becoming ghost entries
- Cancellation sender verification prevents cross-sender cancellation spoofing

---

## [2.0.1] - 2026-02-16

### Changed

- Promise.all()!!

## [2.0.0] - 2026-02-06

### Changed

- Updated `@bsv/sdk` dependency to v2.0.0

---

### Template for New Releases

Replace `X.X.X` with the new version number and `YYYY-MM-DD` with the release date:

```
## [X.X.X] - YYYY-MM-DD

### Added
-

### Changed
-

### Deprecated
-

### Removed
-

### Fixed
-

### Security
-
```

Use this template as the starting point for each new version. Always update the "Unreleased" section with changes as they're implemented, and then move them under the new version header when that version is released.
