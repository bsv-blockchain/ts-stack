# @bsv/message-box-client

Authenticated, optionally encrypted store-and-forward messaging for BSV
applications. The package supports browser and Node.js consumers, HTTP polling,
live authenticated WebSockets, overlay-based host discovery, peer payments,
token-settlement adapters, permissions, quotes, and push-device registration.

## Install

```bash
npm install @bsv/message-box-client @bsv/sdk
```

`@bsv/sdk` is a required peer dependency. The package supports Node.js 22 and
newer and publishes module-correct ESM and CommonJS entry points.

## Basic messaging

```ts
import { MessageBoxClient } from '@bsv/message-box-client'
import { WalletClient } from '@bsv/sdk'

const wallet = new WalletClient()
const messages = new MessageBoxClient({
  walletClient: wallet,
  host: 'https://message-box-us-1.bsvb.tech'
})

const recipient = '025706528f0f6894b2ba505007267ccff1133e004452a1f6b72ac716f246216366'

await messages.sendMessage({
  recipient,
  messageBox: 'general_inbox',
  body: { text: 'Hello' }
})

const pending = await messages.listMessages({
  messageBox: 'general_inbox'
})

await messages.acknowledgeMessage({
  messageIds: pending.map(message => message.messageId)
})
```

TerraTestNet clients select the isolated overlay network and provide the
dedicated TTN Message Box deployment explicitly:

```ts
const ttnMessages = new MessageBoxClient({
  walletClient: wallet,
  host: 'https://messagebox.ttn.example',
  networkPreset: 'teratestnet'
})
```

The explicit host is required until the dedicated TTN Message Box service has
been deployed. This prevents TTN clients from silently using a testnet service.

`listMessages()` preserves its historical fetch-all behavior by following
bounded server pages. Limit aggregate client memory when appropriate:

```ts
const firstTwoPages = await messages.listMessages({
  messageBox: 'general_inbox',
  pageSize: 250,
  maxPages: 2
})

const nextThousand = await messages.listMessages({
  messageBox: 'general_inbox',
  offset: 1000,
  limit: 1000
})
```

The client uses AuthFetch for BRC-105 challenges. It intentionally does not add
a second Message Box-specific cost-approval mechanism because BRC-100 wallet
permissions already govern payment authorization.

The UMD bundle includes SDK 2.5.0 support for the optional
`x-bsv-payment-known-txids` response header; module consumers can enable it by
using SDK 2.5.0 or later. This SDK extension lets recipients advertise already
validated payment ancestors so compatible wallets can omit them from payment
BEEF. It is not a standardized BRC-105 header. Existing compatible SDK peers
remain supported, and services that omit the header retain existing payment
behavior. No consumer migration is required.

Explicit `init()` is optional. Public methods initialize the wallet identity
when needed:

```ts
await messages.init()
```

Client diagnostics, including errors, are disabled by default. Set
`enableLogging: true` only when fixed lifecycle events are useful to a trusted
local operator. Diagnostics intentionally omit message bodies and IDs,
identity keys, hosts and query parameters, wallet exceptions, settlement
artifacts, transactions, payment amounts, device tokens, and server response
objects. Applications should record their own correlation identifier when
they need to connect a fixed client event to an application request; do not
reintroduce wallet or message data into console logs.

Encryption is enabled by default through the wallet protocol. Plaintext is an
explicit interoperability choice:

```ts
await messages.sendMessage({
  recipient,
  messageBox: 'public_payloads',
  body: 'This payload is intentionally plaintext.',
  skipEncryption: true
})
```

The server authenticates and routes ciphertext but does not hold the wallet
keys required to decrypt it.

## Live messages

```ts
await messages.listenForLiveMessages({
  messageBox: 'general_inbox',
  onMessage: message => {
    console.log(message.sender, message.body)
  }
})

await messages.sendLiveMessage({
  recipient,
  messageBox: 'general_inbox',
  body: 'Live when possible, store-and-forward when needed.'
})
```

`sendLiveMessage()` uses an authenticated WebSocket and falls back to the HTTP
send route when the socket is unavailable or does not acknowledge delivery.
A success must echo the sent message ID. A legacy error without an ID triggers
immediate fallback only when it identifies a single outstanding send unambiguously.
Otherwise each unconfirmed send waits up to ten seconds before retrying over
HTTP with its original ID and relay. After 1,024 acknowledgement rooms on one
socket, sends to additional rooms use HTTP until the socket is replaced.
A conflicting WebSocket identity pin is a misconfiguration, not an unavailable
socket, so it still throws.
It captures and validates the same immutable recipient, message-box, body,
message-ID, permission, and payment-ceiling authority as `sendMessage()` before
opening or joining a socket. Room names are exact, control-free strings rather
than values the client or server silently trims.
Call `disconnectWebSocket()` when a long-lived client shuts down.

### What the live socket does on its own

A dropped socket is kept while Socket.IO reconnects it, and the rooms you
asked for are joined again once the new connection authenticates — membership
belongs to the server-side socket that joined, so a replacement has to ask for
itself. A server-forced disconnect is one Socket.IO will not retry, so the
client rebuilds the socket itself: immediately the first time, then doubling
from one second to a thirty-second cap until a socket holds its
authentication.

Joins are paced: at most 16 await the server's answer on a socket, and the rest
go out as answers arrive, or after five seconds without one. The server drops a
socket with more than 32 signed messages in process, so a client on more than
32 boxes that sent every join at once never kept its socket.

A room counts as joined on the current socket from the moment it is requested,
before the server answers, until the server refuses it with `joinFailed` or you
leave it. `getJoinedRooms()` and the live status's `rooms` both mean that.

Two things follow for a caller:

- **Polling is required for correctness, not as a fallback.** A live message
  reaches only the sockets held by the process that served the send, and a
  paid message is never pushed at all. Keep calling `listMessages()`; it is
  also the only path that internalizes a recipient payment.
- **`getJoinedRooms()` reports; it is not a lever.** It returns the rooms
  joined on the current socket, requested and not refused. Mutating the
  returned set does not cancel a rejoin — call `leaveRoom()`, which releases
  the room whether or not the socket is up.

### Knowing what the socket is doing

```ts
const stop = messages.onLiveStatus(({ state, rooms, reason }) => {
  // 'connecting' | 'live' | 'reconnecting' | 'closed'
  poller.setInterval(state === 'live' ? 60_000 : 5_000)
})
```

The listener is called once immediately with the current status and on every
transition after that; `onLiveStatus` returns a function that removes it, and
`messages.liveStatus` reads the same value without subscribing.

`reconnecting` means something will restore the socket — Socket.IO's own retry,
or a rebuild the client has scheduled. `closed` means nothing will: a deliberate
`disconnectWebSocket()`, a drop under `managerOptions.reconnection: false`, or a
rebuild that failed. The next call that needs a socket still builds one.

`rooms` lists the rooms joined on the current socket, as defined above, and is
empty unless the state is `live`. A room the server refuses is removed from it
with a new report. A listener that throws is logged and does not stop the
others.

The status describes this socket. It is not a delivery guarantee: keep polling
`listMessages()` whatever it says.

### Socket options

`socketOptions` is forwarded to the underlying `AuthSocketClient` when the live
socket is created. Use it to select Socket.IO transports when a deployment's
fronting infrastructure does not carry Engine.IO HTTP polling:

```ts
const messages = new MessageBoxClient({
  walletClient: wallet,
  host: 'https://messagebox.example',
  socketOptions: { managerOptions: { transports: ['websocket'] } }
})

await messages.listenForLiveMessages({
  messageBox: 'general_inbox',
  onMessage: message => {
    console.log(message.sender, message.body)
  }
})
```

It also carries `requestedCertificates`, `sessionManager`,
`maxPendingAuthMessages`, and `onError`.

Four fields are excluded from the type. `wallet` and `originator` are owned by
the client, which always uses its own values. `managerOptions.autoConnect` is
excluded because the socket connects when it is created and `AuthSocketClient`
exposes no way to start one later, so disabling auto-connect could never
connect; the constructor throws if it is passed as `false`.

`managerOptions.retries` is also excluded: AuthSocket does not send the raw
Socket.IO acknowledgements that message retries require, so enabling retries
would block subsequent authentication and application messages. The constructor
rejects nonzero retries. Connection reconnection settings such as `reconnection`
and `reconnectionAttempts` remain supported.

`managerOptions.reconnection: false` is read and honoured: a drop disposes the
socket rather than waiting for a retry that will never come. **Nothing rebuilds
it on its own under that setting.** The next `initializeConnection()`,
`joinRoom()`, `listenForLiveMessages()` or `sendLiveMessage()` builds a new
socket and restores the rooms and subscriptions, so a client that sends
recovers on its next send — but one that only subscribes and then waits never
does. Leave reconnection enabled unless the host is driving reconnection
itself.

`socketOptions` applies **only to the live socket path** — `initializeConnection()`,
`listenForLiveMessages()`, and `sendLiveMessage()`. It has no effect on
`sendMessage()`, `listMessages()`, or `acknowledgeMessage()`, which use
authenticated HTTP.

## Host selection and public-service access

An explicitly configured host must use HTTPS except on loopback (`localhost`,
`*.localhost`, `127.0.0.0/8`, or `[::1]`). It must be an exact absolute URL
without surrounding whitespace, credentials, a query, a fragment, or control
characters. Route prefixes are supported:

```ts
const messages = new MessageBoxClient({
  walletClient: wallet,
  host: 'https://messaging.example.com/api'
})
```

Every Message Box HTTP response must be the result of successful BRC-103 mutual
authentication. The client rejects AuthFetch's ordinary-HTTP compatibility
fallback, requires a canonical curve-valid server identity, and keeps the first
authenticated identity for each origin authoritative for that client instance.
For durable independent trust, pin expected server identities by base URL:

```ts
const messages = new MessageBoxClient({
  walletClient: wallet,
  host: 'https://messaging.example.com/api',
  serverIdentityKeysByHost: {
    'https://messaging.example.com': '02…'
  }
})
```

Pins are per URL origin, so two route prefixes on the same origin cannot name
different identities. Different overlay hosts may authenticate with different
identities. A server-key change requires creating a new client with an updated,
independently validated pin; it is never accepted silently within an instance.

Overlay advertisements are untrusted network input. Discovered destinations
must use public HTTPS addresses; loopback, private, link-local, reserved, and
documentation-only hosts are rejected before a request is made. If no valid
advertisement exists, the configured host is used. Each returned transaction,
output index, canonical PushDrop envelope, advertised identity, and signature is
bounded and independently verified against the requested identity. The lookup
provider therefore supplies candidates, not routing authority.

Message Box is a public protocol service. Compatible servers should remain
browser-accessible by default with credential-free wildcard CORS, including
opaque `Origin: null` callers such as mobile webviews. Operators may opt into
an exact-origin allowlist or disable browser CORS. CSP governs served documents
and is not API authorization. BRC-103 authentication, recipient ownership,
permissions, payments, quotas, and message encryption remain the security
boundaries.

## Permissions and delivery quotes

```ts
await messages.setMessageBoxPermission({
  messageBox: 'notifications',
  sender: recipient,
  recipientFee: 10
})

const quote = await messages.getMessageBoxQuote({
  recipient,
  messageBox: 'notifications'
})
```

Permission fees use these values:

- `-1`: blocked
- `0`: allowed without a recipient fee
- positive integer: required satoshi amount

Set `checkPermissions: true` on `sendMessage()` when the client should quote
and construct the required payment before sending. The mutually authenticated
Message Box is authoritative for its own price, while the wallet remains the
final spending authority. Applications can add an independent ceiling with
`maximumPayment`; the client rejects a larger quote before requesting a wallet
action:

```ts
await messages.sendMessage({
  recipient,
  messageBox: 'notifications',
  body: { title: 'Bounded-cost alert' },
  checkPermissions: true,
  maximumPayment: 25
})
```

Quote rows must bind every requested recipient and message-box name exactly
once. Fees are bounded integers, blocked-recipient and status fields must agree,
and aggregate arithmetic must stay in the safe-integer domain. Before a payment
is transmitted, the client independently parses the wallet's Atomic BEEF and
requires every delivery and recipient output to retain its requested script,
amount, and remittance index. A custom wallet response is never treated as
payment evidence merely because it returned transaction bytes.

Outgoing recipients are canonical compressed public keys. Message-box names,
caller-supplied message IDs, and serialized bodies are exact and bounded; body
objects and request records must contain only plain own data. The client
captures the complete send authority before its first asynchronous operation,
so later caller mutation cannot change the recipient, message box, body, flags,
or payment ceiling. Server send results are accepted only when their recipient
and message ID match the submitted message.
Permission and device responses are also treated as untrusted protocol input:
records, canonical identity keys, fees, timestamps, masked tokens, platform
values, identifiers, and pagination arguments must match their bounded schema.

## Peer payments

```ts
import { PeerPayClient } from '@bsv/message-box-client'

const payments = new PeerPayClient({ walletClient: wallet })

await payments.sendPayment({
  recipient,
  amount: 50_000
})

const incoming = await payments.listIncomingPayments()
for (const payment of incoming) {
  await payments.acceptPayment(payment)
}
```

`PeerPayClient` uses BRC-29 wallet-payment derivation and the same authenticated
Message Box transport. It also supports live delivery, payment requests,
responses, cancellations, and explicit rejection/refund flows.
Its SDK peer accepts both historical `number[]` and binary Wallet Wire
`Uint8Array` transaction results, while payment messages retain a portable JSON
byte-array representation. Receipt remains compatible with pending messages
whose typed-array bytes were already serialized as contiguous numeric keys.
PeerPay receipt also accepts the canonical standard-base64 Atomic BEEF string
described by BRC-29. This receive-only compatibility applies to inbox lists,
indexed reloads, and live payments; senders keep the existing portable JSON
byte array. Empty, unpadded, URL-safe, whitespace-bearing, noncanonical pad-bit,
and malformed base64 strings are rejected before wallet work. Both encodings
retain the 64 MiB decoded transaction ceiling; base64 length is checked before
decoding. This does not raise relay request limits or provide delivery-limit
discovery, pre-broadcast sizing, or a durable retry/refund journal.
The same compatibility contract covers paid-message fees, batch delivery,
token settlements, live-message fallback, and generic remittance transport.
In a multi-recipient send, the quoted server delivery fee applies to every
allowed recipient. The client checks the aggregate against `maximumPayment`
and places it in the batch's single server remittance output.
Malformed, sparse, or out-of-range byte records are rejected before wallet
internalization and the source message remains available for retry or recovery.
Incoming-payment reads are capped at 1,000 messages and validate canonical
sender keys, transaction bytes, derivation metadata, positive integer amounts,
output indexes, and message IDs. Live callbacks apply the same validation.
Use `acceptPayment` or `rejectPayment` on the payment object returned by the
same client. It remembers the actual relay, sender and token independently of
the caller, reloads the message by ID on that relay and checks the match before
wallet work. Only that relay receives the acknowledgement. A JSON copy loses
this local association. After a restart, call `findIncomingPaymentsByMessageId(id, host)`
with the retained host and compare the result against the retained sender,
recipient, amount and transaction outpoint before passing it to that client.
Never take a relay from a message body. A different relay can reuse the same
ID, so keep the source with each notice. Omission of the default output index, object key
order and complete legacy BEEF encoding do not change the selected payment.
For durable credits use the network, recipient
and transaction outpoint (transaction ID and output index).

Existing JavaScript callers can still pass `{ messageId }` to `acceptPayment`
or `rejectPayment` after the same client receives a unique payment on its
configured relay through `listIncomingPayments`, `findIncomingPaymentsByMessageId`,
`listIncomingPaymentsPage` or `listenForLivePayments`. This shortcut checks
the original notice again and verifies the receiving wallet's BRC-29 output
and configured network, even for a small rejection. It uses the recovery
verifier's 4 MiB limit. Test networks require a matching `networkPreset`
and `currentNetwork` reader. Local networks require the full payment.

The shortcut is for one decision, never for recovery. The client keeps private
metadata for at most 1,000 distinct IDs in memory. It never recycles a slot.
After an attempt, restart, conflicting notice, change of relay or mixed paged
and non-paged reads of the same ID, verify the original and pass the full
payment instead. Do the same for IDs beyond the limit. A relay can assign an
old ID to another payment, so never reconstruct a prior decision from an ID
alone. Full payment calls and listings require no additional wallet reads.

**Older messages with a recipient fee.** `listIncomingPayments` imports the
fee before offering the payment. An identical fee on multiple relays is
imported once per listing. Use the returned payment with the same client's
`acceptPayment` or `rejectPayment`. Both methods check the original relay,
notice and fee again without repeating the fee import. A failed import,
missing fee or change to the fee leaves the original in the inbox. The
read-only indexed and paged APIs continue to skip paid envelopes. Use
idempotent wallet imports across separate listings or devices.

On receipt, PeerPay upgrades legacy plain BEEF v1 and v2 only for one complete
transaction graph rooted at the final transaction. Explicit Atomic BEEF keeps
its declared subject. Settlement still checks the BRC-29 recipient script,
amount and selected output. Senders should continue using Atomic BEEF.

Relay listings request an acknowledgement revision. When available, only
the original row at the same relay can be acknowledged. Changes, conflicts
and failed conditional requests never trigger ID-only fallback. For legacy
relays, the normal payment methods re-read the original immediately before
an ID-only acknowledgement. Another device can still replace the row between
that read and deletion. Upgrade the relay to eliminate this race.

When wrapping `acknowledgeMessage` for payments listed with
`listIncomingPayments` or live notices, await your storage check, then forward
the entire argument unchanged, including `host` and any `ackRevision`.
Dropping the revision fails closed. Do not cache or reuse the arguments.
Paged and receipt flows use their own unpaid acknowledgement path.

### Remove an already credited notice

If import completed before an acknowledgement failed, use the same client's
freshly listed payment with an independent wallet credit reader. For example,
after restarting on mainnet, restore the original relay and message ID and
compare the payment against the outpoint saved at import.

```ts
const { payments: notices } = await payments.listIncomingPaymentsPage({
  host: saved.host,
  messageId: saved.messageId
})
if (notices.length !== 1) throw new Error('Review the original payment')
await payments.acknowledgeCreditedPayment(notices[0], 'main', async expected => {
  if (expected.txid !== saved.txid || expected.outputIndex !== saved.outputIndex) return []
  return await walletHistory.findAcceptedCredits(expected)
})
```

Implement `walletHistory.findAcceptedCredits` using durable wallet records,
including spent outputs. Return the actual rows, never an echo of the request.
The reader must confirm exactly one credit for the sender, recipient, network,
amount and outpoint. This method requires a revision-capable relay, uses
unpaid authenticated reads and sends a conditional acknowledgement only.
It cannot import a payment, create a refund or send a receipt. If it fails,
retain the credit and review the current notice. Do not send funds again.

Payment-request lists and live callbacks likewise require a canonical
body/envelope identity match, bounded fields, an unexpired request, and an
affirmative 32-byte HMAC proof. Replayed request IDs from one sender fail
closed. Fulfill and decline calls use only the selected message ID, reload the
authenticated inbox, and reject concurrent processing of that ID by the same
client instance. Response reads are bounded and preserve the authenticated
`sender` and `messageId`; always bind both `requestId` and `sender` to the
original request recipient.

### Load payments one page at a time

Use `listIncomingPaymentsPage()` to show progress on a single relay. It
defaults to the configured host and reads up to 100 stored messages. Pass a
trusted host explicitly to read a different relay. Each request accepts
`limit` from 1 to 1,000 and `offset` from 0 to 100,000. A relay must support
the [page contract](../../../specs/messaging/message-box-http.yaml).
The existing `listIncomingPayments()` remains available for older services.

```ts
const controller = new AbortController()
const options = { limit: 25, signal: controller.signal }
let page = await payments.listIncomingPaymentsPage(options)
const pending = [...page.payments]
let skipped = page.skipped
while (page.hasMore && page.nextOffset < 100) {
  // Render progress between requests. Cancel on a wallet or profile change.
  page = await payments.listIncomingPaymentsPage({
    ...options,
    host: page.host,
    offset: page.nextOffset
  })
  pending.push(...page.payments)
  skipped += page.skipped
}
// Show that more messages remain when page.hasMore or skipped > 0.
```

The cursor advances by stored rows, including unreadable notices and
envelopes carrying an additional payment. These are counted in `skipped`
and left on the relay. A page with no usable payments may still have more
rows. Restart at offset zero after acknowledgements or other inbox changes.
Offsets refer to a live queue. A failed or cancelled read leaves the
previously displayed results unconfirmed.

Listing does not settle payments. The page, indexed recheck and acknowledgement
use a mutually authenticated transport that cannot pay HTTP challenges. Pass
the original payment object to the same client's `acceptPayment` or
`rejectPayment`. The client checks its sender and content against a fresh
indexed lookup on the source relay before settlement. Rejection can initiate
a refund under the existing rules.

After a restart, use `listIncomingPaymentsPage({ host, messageId })` with
the saved relay and ID. Review the returned payment against the saved details
and check local credit history before taking any action. A fresh lookup
alone cannot prove whether a previous attempt succeeded.

### Before sending money

Use `preflightPayment(recipient)` before creating a transaction. It requires
one distinct signed advertisement and a mutually authenticated zero-fee
quote. If both parties already agreed on a relay, pass its URL as the second
argument. The returned URL is the route to retain. A missing or ambiguous
route, refusal, fee or unavailable quote stops this check before funding.
Quotes and sends with `maximumPayment: 0` use a wallet that refuses payment
actions even when an older SDK handles a relay fee challenge automatically.
If the live connection changes during encoding, the client retries over HTTP
on the original relay with the same message ID.
An advertisement does not prove a peer can parse a payment or spend an output.
For older services the existing send helpers still accept an explicit URL and
retain their discovery fallback. Configure `networkPreset` for the right chain.
TerraTestNet requires an explicit `messageBoxHost`.

```ts
const host = await payments.preflightPayment(recipient)
await payments.sendPayment({ recipient, amount: 25 }, host)
```

A successful send means the relay accepted the message. Live payment delivery
can fall back to HTTP once. If that reply is lost, the client reports the
error without submitting the payment notice a second time. If the outcome is
uncertain, check the original payment before attempting any further action.
Use the journal below for restart-safe delivery. Preserve default encryption.

For custom transports, `encodePeerPayBody(token)` produces a single JSON notice
with the same derivation prefix and suffix under `customInstructions` and at
the top level. `decodePeerPayBody(body)` accepts either complete form or both
when identical. This codec handles the inner body only. Validate the authenticated
sender, transaction, recipient output and amount separately. Each send still
requires a stable message ID and a mutually supported encrypted envelope.

A repeated `anointHost` for a single matching advertisement reuses the outpoint
when the wallet also reports it as spendable. If a reply is lost, call
`anointHost` with the same host and wallet. When the only spendable record is
missing from discovery, the client asks the wallet for the original transaction
and verifies its outpoint, identity, signature, amount and host. It can submit
that same transaction again without creating a new action. Recovery requires
all verified routes to agree on the same host, transaction and output index,
even after a restart. Repeated proofs of the same output are fine. A missing
proof, conflicting route or ambiguous basket leaves the request unconfirmed.
Check again after the original appears.
Verify the advertised identity and URL from another client before reporting
the inbox as ready. Serialize requests across separate wallet connections.

### Restart-safe delivery and signed credit receipts (opt-in)

Use this path when both peers have agreed to v1 and a shared authenticated
relay with free delivery in both directions. Check the route **before**
funding. These methods refuse relay payments. A wallet may charge for the
original transaction. Existing PeerPay senders and receivers keep their
current behavior and do not have to exchange receipts.

Store one immutable decision per user approval. Both identity keys are
compressed public keys, and `amount` is a positive integer in satoshis.

```ts
import { PeerPayClient, type PeerPayIntent } from '@bsv/message-box-client'

const payments = new PeerPayClient({ walletClient: wallet })
const intent: PeerPayIntent = {
  id: 'wallet-payment-v1-' + crypto.randomUUID(),
  network: 'main',
  sender,
  recipient,
  amount: 250,
  host: await payments.preflightPayment(recipient, 'https://relay.example.org')
}

// Only on initial approval, with the application's durable PeerPayJournal.
await payments.prepareRecoverablePayment(intent, journal)
await payments.deliverRecoverablePayment(intent, journal)

// On the recipient, use the authenticated inbox ID and local wallet history.
const result = await receiver.acceptPaymentWithReceipt(
  intent.id,
  'main',
  intent.host,
  readCredits,
  receiptJournal
)

// Later on the sender, including after restarting with the same intent.
const credited = await payments.verifyPaymentReceipt(intent, journal)
```

For `test` and `ttn`, pass `currentNetwork` on both clients. Read the active
chain independently from wallet configuration, since both use BRC-100
`testnet`. All operations check the current wallet and network. Before
signing, the client budgets the UTF-8 token, wallet input signatures, AES-GCM
overhead and base64 wrapping against the 4 MiB encrypted message limit.
The effective Atomic BEEF limit is smaller and depends on its contents.
Use a wallet that returns the complete source chain up to each proof when
asked for a deferred action with `knownTxids: []`. A partial preview cannot
predict delivery size and is refused before signing. If a wallet changes
the proof set after signing and the result no longer fits, reconcile the
same checkpoint once a compact, mined original becomes available. Check
the chosen relay's own limit before funding. An oversized unsigned proposal
is cancelled only while the original wallet and network are still selected.

- **Store before delivery.** Implement `PeerPayJournal.reserve` as an atomic
  insert by ID across processes. Persist the intent on reservation, the
  checkpoint before signing and the complete prepared payment before delivery.
  Use protected storage with immutable records and read-after-write consistency.
  A token hash alone cannot authenticate a changed journal. Keep unresolved
  reservations across restarts. Never log tokens or signable references.
- **Reconcile an unsigned proposal.** If the wallet cannot confirm an abort
  before checkpointing, `prepareRecoverablePayment` throws
  `PeerPayCleanupRequiredError`. Store its `reference` privately alongside
  the original intent. Return to the same sender, network and originator,
  confirm the action is still unsigned and abort that reference only.
  Keep the reservation until reconciliation is complete. The reference is
  omitted from the serialized error. Never log or transmit it. A switch
  after checkpointing instead leaves the original checkpoint in the journal.
- **Recover a lost signing response.** If `load(id)` is empty after an
  interruption, call `recoverOriginalPayment(intent, journal, readOriginal)`.
  The client checks one outgoing action labelled with the ID, its transaction ID,
  the authorized template, derivation and output. The application's
  `readOriginal(id, txid)` must verify wallet custody, submission or queuing,
  input signatures and parents before returning the signed original. A mined
  Atomic BEEF may omit parents at the subject's proof. In that case, verify
  custody and signature evidence against the wallet's retained original.
  The client also checks the subject proof against the selected wallet's
  current height and block header. Missing or ambiguous evidence leaves the
  intent unresolved. If the identity or network changes after checkpointing,
  reconcile the saved reference on the original profile. Never fund a
  replacement to resolve an unknown outcome.
- **Resume delivery.** When a prepared payment exists, check for the receipt
  first. To retry delivery, call only `deliverRecoverablePayment` with the same
  intent and journal. It reloads the exact token and message ID. A relay
  acceptance or duplicate response cannot establish credit.
- **Confirm credit independently.** `readCredits(expected)` looks up the
  outpoint in authoritative accepted wallet history, including spent outputs.
  Return an empty array only for confirmed absence. Throw if unavailable.
  Return actual records with sender, recipient, network, txid, output index and
  amount. An existing exact credit skips internalization. A new one must be
  read back before the receipt is sent. Serialize acceptance across clients
  or use idempotent wallet internalization. If `receiptSent` or
  `acknowledged` is false, keep the confirmed credit and reconcile the inbox
  before retrying. Never request another payment.

**Import, receipt and cleanup as separate steps.** For a wallet that reads
its own durable history, keep the original `IncomingPayment` selected on this
client. Use the separate steps only on an explicit decision. Listing and
refreshing an inbox should never initiate an import or receipt.

```ts
// Only after the user chose Accept and wallet history proves no prior credit.
await receiver.acceptPaymentWithoutAcknowledgement(selected)

// If the import reply was lost, reconcile the same wallet output first.
// With an existing confirmed credit, start here and skip the import.
const result = await receiver.sendCreditedPaymentReceipt(
  selected,
  'main',
  readCredits,
  receiptJournal
)
if (result.receiptSent) {
  // Only if the original relay supports conditional acknowledgement.
  await receiver.acknowledgeCreditedPayment(selected, 'main', readCredits)
}
```

These methods require a payment listed by this client and an authenticated
relay with indexed pagination. The receipt method requires a v1 intent ID.
It checks the selected sender, amount, output, derivation and original relay
before submitting a signed receipt. Return one matching credit from the
active wallet, including an already spent output. Verify the wallet owner
and derivation against the credited record. Credit does not require mining.
After a restart, re-list the original on its saved relay and compare it with
the retained decision before continuing. Keep the journal across restarts.

Sending a receipt never imports, refunds, funds a relay payment or removes
the notice. Its `acknowledged` result is always false. Missing or conflicting
evidence stops the operation. When `receiptSent` is false, retain the credit
and reconcile delivery, including any interrupted journal write. Never
fall back to an ID-only acknowledgement. A relay without a revision can
still receive a receipt but cannot perform this conditional cleanup.
Existing `acceptPayment` and `acceptPaymentWithReceipt` callers keep their
original behavior.

**Retrying receipt delivery and inbox cleanup.** The optional fifth argument
implements `PeerPayReceiptJournal`. Use durable, protected storage on the
recipient. Key records by the normalized relay host, payment message box,
intent ID and receipt message ID. Save the exact record only after the relay
confirms receipt storage. The authenticated response must include exactly
one `results` entry matching the receipt recipient and message ID. A generic
HTTP success or top-level ID alone leaves the original in the inbox.
On retry, the client reads the accepted credit again,
checks the record and verifies the recipient's own signature against the
original. It can then retry acknowledgement without sending a second receipt.
A failed local save leaves the payment in the inbox even if the relay accepted
the receipt.

If the relay stored the receipt but its response was lost, repeating the send
can produce a duplicate error. That error never authorizes cleanup. A
collaborating sender can retrieve the signed receipt from its own inbox.

```ts
// On the sender, against the original intent and protected funding journal.
const evidence = await payments.readVerifiedPaymentReceipt(intent, journal)
```

Exchange a defined result over an authenticated application channel between the
two participants. On the recipient, match the sender and the original host,
payment box and intent before importing the evidence with
`await receiptJournal.save(evidence)`. Retry `acceptPaymentWithReceipt` with
that journal. The recipient verifies the signature again before acknowledging.
Never import an unconfirmed locally generated signature as delivery evidence.
If verification is unavailable, retain the original credit and pending inbox.

The recipient signs the UTF-8 bytes of compact JSON
`["wallet-payment-receipts-v1",network,id,sender,recipient,txid,outputIndex,amount]`
using protocol `[1, "wallet payment receipt"]`, key ID `v1` and the sender as
counterparty. The receipt inbox is `wallet-payment-receipts-v1`, the message
ID is the lowercase hexadecimal SHA-256 of those bytes, and the body contains
`{ signature }` as a JSON byte array field. The sender verifies the recipient's
signature against the stored payment. A verified receipt attests to recipient
credit. Check mining separately. A missing receipt leaves credit unknown.

## Token settlement

`PeerTokenClient` routes token transfers and requests through Message Box while
delegating token-standard-specific transaction work to registered
`TokenSettlementAdapter` implementations:

```ts
import { PeerTokenClient } from '@bsv/message-box-client'

const tokens = new PeerTokenClient({
  walletClient: wallet,
  adapters: [myTokenAdapter]
})
```

The library does not assume a token-standard wire format. Adapters own the
standard-specific construction, acceptance, termination, and receipt data for
their protocol, while the client enforces common authority boundaries:
canonical peer keys, bounded transaction/message fields, canonical positive
integer amounts, exact adapter action verdicts, and unchanged requested
protocol/asset/amount fields. Incoming reads are capped at 1,000 records.
`acceptToken()` uses only the supplied message ID, reloads the authenticated
inbox, requires one unique fresh match, and acknowledges only after the adapter
returns the literal `accept` action. An acknowledgement outage after accepted
custody is recoverable and does not turn the result into a truthy error string.
Token requests apply the same bounded authenticated-envelope model. Live and
listed requests require a canonical body/envelope sender match, an unexpired
bounded schema, and an affirmative 32-byte HMAC proof. Fulfillment and decline
operations reload the inbox by message ID and use only the unique fresh request;
fulfillment also requires the selected source's protocol and asset to match it.
Outgoing requests, cancellations, and response listings validate and bound all
common fields before wallet or transport work. One client instance rejects
concurrent fulfill/decline processing for the same token-request message.

`RemittanceAdapter` exposes Message Box as an SDK remittance communication
layer.

## HTTP and WebSocket contract

The client uses these authenticated HTTP routes:

| Method | Route                 | Purpose                                              |
| ------ | --------------------- | ---------------------------------------------------- |
| POST   | `/sendMessage`        | Send to one or up to 100 recipients                  |
| POST   | `/listMessages`       | Read a named box owned by the authenticated identity |
| POST   | `/acknowledgeMessage` | Delete acknowledged messages owned by the identity   |
| POST   | `/registerDevice`     | Register a Firebase push token                       |
| GET    | `/devices`            | List the identity's registered devices               |
| POST   | `/permissions/set`    | Set a sender-specific or box-wide permission         |
| GET    | `/permissions/get`    | Read a permission                                    |
| GET    | `/permissions/list`   | List permissions                                     |
| GET    | `/permissions/quote`  | Quote one or up to 100 recipients                    |

The corresponding OpenAPI source is
[`specs/messaging/message-box-http.yaml`](../../../specs/messaging/message-box-http.yaml).
Live delivery uses authenticated Socket.IO events and identity-owned rooms.

## Public exports

- `MessageBoxClient`
- `PeerPayClient`
- `PeerTokenClient`
- `RemittanceAdapter`
- `TokenSettlementAdapter` and its supporting types
- messaging, payment, token, device, permission, quote, and batch-send types
- standard message-box name constants

## Development

From the repository root:

```bash
pnpm --filter @bsv/message-box-client typecheck
pnpm --filter @bsv/message-box-client lint
pnpm --filter @bsv/message-box-client test
pnpm --filter @bsv/message-box-client test:coverage
pnpm --filter @bsv/message-box-client pack:check
pnpm --filter @bsv/message-box-client test:browser
```

The unit suite is deterministic and does not contact a deployed service.
`test:integration` is explicitly opt-in because it requires configured wallet,
Message Box, database, WebSocket, and overlay services:

```bash
MESSAGE_BOX_RUN_INTEGRATION=true \
MESSAGE_BOX_INTEGRATION_HOST=http://127.0.0.1:8080 \
MESSAGE_BOX_WALLET_ORIGINATOR=localhost \
pnpm --filter @bsv/message-box-client test:integration
```

Targets under `*.bsvb.tech` require an additional explicit
`MESSAGE_BOX_ALLOW_PRODUCTION_INTEGRATION=true` acknowledgement because the
suite creates and acknowledges real messages.

The release tarball contains compiled ESM/CommonJS JavaScript, matching
declarations and source maps, the UMD browser bundle, this README, and the
license. It does not publish TypeScript source, tests, coverage, editor files,
or package-manager locks.

## License

TS Stack first-party material is under the [Apache License 2.0](./LICENSE).
The UMD bundle incorporates separately licensed SDK material; keep
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) and [LICENSES/](./LICENSES/)
with the bundle.

## Payment acceptance and acknowledgment ordering

`acknowledgeNotification` checks the original notification envelope, internalizes
a present recipient payment with the configured originator, and acknowledges
only after the wallet returns `accepted: true`. A notification without a
payment can be acknowledged immediately. Failures, incomplete envelopes and payments with no wallet-payment outputs
remain queued. Its boolean return contract is unchanged: `false` can
mean no payment or a retained failed payment.

Incoming payment envelopes accept Atomic BEEF up to 32 MiB and at most 101
payment outputs, matching the existing 100-recipient batch plus delivery-fee
output contract. The client snapshots those fields independently so a valid
large transaction is not rejected by the smaller generic JSON-graph limit;
sparse arrays, accessors, non-byte values, and oversized fields still fail
closed before wallet work.

`acceptPayment` also requires affirmative wallet acceptance before acknowledgment;
validation and internalization failures reject instead of returning a truthy
error string. An acknowledgement failure after accepted custody is recoverable
and does not change the successful result.
For refundable amounts, `rejectPayment` internalizes first, sends the refund,
and then acknowledges. A failed internalization prevents both refund and
acknowledgment; a failed refund send leaves the message queued. The existing
small-payment policy is unchanged.

This is the initial ordering remediation for [issue #503](https://github.com/bsv-blockchain/ts-stack/issues/503).
It does not provide a durable refund journal or exactly-once delivery. Reconcile
uncertain refund-send outcomes before retrying, since a send may have completed
before its response was lost. Payment-envelope retention and outcome reporting
through `listMessages`/`listMessagesLite`, basket-insertion policy, and resumable
refund semantics remain open. Use the original envelope for notification payment
processing; a plain acknowledgment is not evidence that a payment was accepted.

Payment- and token-request fulfillment also cannot provide cross-process or
cross-crash exactly-once settlement with the current protocol. If settlement
succeeds but its response fails or is lost, the request remains queued and an
automatic retry can pay twice. Do not retry an uncertain fulfillment until the
wallet and peer have been reconciled. Persist each authenticated request ID and
sender together with every attempted or completed settlement transaction ID.
Before fulfilling or retrying, reject a transaction ID already associated with
a different request and reject a different transaction ID for a request whose
outcome has not been reconciled. Apply the same durable correlation in every
service process; in-memory serialization is not cross-process replay
protection.

## SDK4 hotfix peer requirement

The SDK4 peer alternative starts at `@bsv/sdk ^4.0.1`, which restores numeric
wallet results and legacy wire compatibility. Existing SDK2/3 alternatives and
lower bounds remain unchanged. SDK4 users should install the 4.0.1 hotfix; no
application-wallet wire or data migration is required.

### Settlement diagnostics

`PeerPaySettlementError` exposes the termination `code`. On a compatible SDK
it also carries the local failure `stage` and an optional allowlisted
`walletCode`. No wallet exception is forwarded to the peer. In particular,
a failure during signing, internalization or wallet result validation needs
reconciliation before any further payment attempt.
