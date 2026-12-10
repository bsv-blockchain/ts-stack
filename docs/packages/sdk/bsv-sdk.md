---
id: bsv-sdk
title: '@bsv/sdk'
kind: package
domain: sdk
version: '4.2.3'
npm: '@bsv/sdk'
last_updated: '2026-11-22'
last_verified: '2026-11-22'
review_cadence_days: 30
status: stable
tags: ['sdk', 'crypto', 'transactions']
repo: 'https://github.com/bsv-blockchain/ts-stack/tree/main/packages/sdk'
---

# @bsv/sdk

## Plain HTTP 400 wallet errors

`HTTPWalletJSON` keeps typed `isError` envelopes, including `WERR_REVIEW_ACTIONS`.
An HTTP 400 JSON object without `isError` and with a string `message` of at most
4096 UTF-8 bytes throws an `Error` that includes that message and `HTTP status 400`.
A string `name` and `code` of at most 128 characters are copied onto the
error. Blank, non-string, or oversized messages, and every
non-400 status, keep the generic status error. No call or wire migration is
required.

## Opt-in whole-BEEF overlay lookups

An unreleased source change after 4.1.2 adds `LookupQueryOptions.wholeBeef`
(default `false`), forwarded to facilitators as
`LookupRequestOptions.wholeBeef`. When `true`, `HTTPSOverlayLookupFacilitator`
omits `X-Aggregation: yes` and reads the host's per-output JSON answer, so each
output's BEEF is returned as the lookup service produced it, including history
beyond the first proven transaction that the aggregated answer drops. A binary
answer to such a request counts as a rejection (`rejectedHosts`) with no
reputation penalty. Raise `limits.maxResponseBytes`, `limits.maxTotalBytes` and
`evidenceLimits` for long histories. Default lookups, SLAP discovery and
outpoint deduplication are unchanged; no API, wire or data migration is
required.

## Zero-field initial certificate proofs

An unreleased source change after 4.1.2 lets a `Peer` that initiates a
handshake accept an initial response proving a certificate with zero revealed
fields, when its retained request lists that certifier and type with an empty
field list. The signed core is checked, the keyring must be empty, null or
omitted, and nothing is decrypted. `validateCertificates` takes an optional
`allowZeroFields` argument, default `false`, so existing callers keep the
nonempty path. Responder sessions and standalone responses keep the nonempty
path. No wire or stored-data change. Source is not publication.

Only the initiator can use zero-field requests. A server behind
`auth-express-middleware` is the responder: a request such as
`types: { T: [] }` still receives the client's answer as a standalone
certificate response, which stays refused for an empty keyring. Certificates
accepted on the zero-field path reach `onCertificatesReceived` listeners with
encrypted `fields` and no keyring, so do not call `decryptFields` on them.

## Teranode and ARC broadcast status

`Teranode.broadcast` reads an ARC-style JSON body that carries a string
`txStatus`, with the rules `ARC` uses. A 2xx body reporting `REJECTED`,
`DOUBLE_SPEND_ATTEMPTED`, `INVALID`, `MALFORMED`, `MINED_IN_STALE_BLOCK`, a
`txStatus` naming an orphan (free-text `extraInfo` is not matched) or another
well-formed txid is now a failure, and a well-formed `competingTxs` list is
carried as `ARC` carries it. A malformed `extraInfo`, `competingTxs` or echoed
txid on a 2xx is dropped rather than refused. A non-2xx keeps its HTTP `code` and
`description` and adds the body's `status`, `txStatus` and `detail` under `more`.
`BroadcastResponse` gains optional `txStatus` and `arcStatus`, set by `Teranode`
and `ARC` and kept by `validateBroadcastResult`. `RECEIVED` stays a success but
means received, not yet validated; callers that need certainty check `txStatus`
or poll the service. A bare 2xx, `OK` or any other body is unchanged. `ARC`
reads `competingTxs: null`, which ARC sends when no transaction competes, as no
competing transactions; it used to refuse that response with
`ERR_INVALID_RESPONSE`. No code migration is required.

## createAction unlockingScriptLength

The next SDK patch release refuses a `createAction` input that omits
`unlockingScript` and sets `unlockingScriptLength` to 0. BRC-100 and
`CreateActionInput` type that field as `PositiveInteger` (minimum 1). An empty
`unlockingScript` is still refused as a hexadecimal string, before the length
check. Callers that already pass a script or a length of at least 1 are
unchanged.

## Script ASM for data outputs

The 4.1.2 source candidate prints the top-level `OP_RETURN` when a script read
from bytes is converted to ASM. Plain hex tokens still encode data pushes.
If ordinary instruction tokens would change suffix bytes, the printer places
one final `0x<hex>` token immediately after the top-level `OP_RETURN`.
The raw token supplies the whole suffix verbatim and requires nonempty,
even-length hex. For example, `OP_0 OP_RETURN 02ab` encodes as `006a0202ab`,
and `OP_0 OP_RETURN 0x02ab` encodes as `006a02ab`.

## LocalKVStore removal patch

The SDK makes `LocalKVStore.remove` reject a wallet response
with a positive `totalOutputs` and an empty page instead of repeatedly querying
offset zero. The error identifies the key and reported total; rejection releases
the per-key operation lock. An absent key still returns `[]`, and ordinary
removal, `set` and `get` are unchanged. No API, wire or stored-data migration is
required.

## GlobalKVStore tag-count compatibility patch

The source candidate restores tag sets larger than 32 entries. Client creation,
tag-filter queries, token decoding, overlay admission and history preserve all
tags. Upgrade both client and overlay SDKs to 4.1.1 and deploy Overlay Topics
2.0.4 for the lookup-query fix. Existing token bytes and stored records require
no migration. Each tag still must be unique, non-empty and at most 256 UTF-8
bytes; token payload, request and cryptographic checks remain unchanged. Wallet
output tags, action labels and other overlay protocols' count policies are unchanged.
A non-array tag container raises `TypeError` (still an `Error` subclass) with the
existing diagnostic; valid arrays and other validation errors are unchanged.

The 4.1.0 release adds bounded BRC-118 payment transport to `AuthFetch` and retains recipient-side BRC-29 derivation. See the [BRC-118 integration and migration guide](../../guides/brc118-payments.md) for preparation, negotiation, exact-byte authentication and uncertain-payment recovery. Existing nonempty non-multipart signing preimages and the 8 KiB header selection default are preserved.

Ordinary HTTP fallback retains native text, URLSearchParams, typed Blob and
FormData serialization and inferred Content-Type, including cached peers.
Mutable inputs are copied before asynchronous work; explicit headers prevail.
Authenticated payment retries retain their owned-byte snapshots.

The 4.0.1 source candidate types `ListOutputsResult.totalOutputs` as a number
again, `PositiveInteger64OrZero` (a finite nonnegative integer summary; below 2^64 on the binary wire). A BRC-112 balance query (`balance <basket>` or
`p <module> balance <basket>`) returns the balance as a nonnegative integer
with no outputs and no BEEF; it may exceed the 2^32 - 1 bound of a count, and a
JavaScript number is exact to 2^53 and rounded above. The binary `listOutputs`
default encoding preserves deployed SDK2/3 bytes and numeric balances. The
explicitly selected and acknowledged spendability extension from #674 remains
available. No separate profile for the defective 4.0.0 layout is introduced.
This candidate is not publication.

The integrated SDK4 candidate removes the obsolete serial-DID token
validation module. Native identity, certificate and authentication APIs remain.
Use the [identity/DID/VC guide](../../guides/identity-did-vc.md) and
[migration map](../../guides/identity-did-vc-migration.md). SDK3 consumer peer
qualification remains a draft prerequisite; existing SDK2 floors are preserved.

Retained versioned candidate notes below are historical source records; publication is a separate action.

The SDK3.3 source candidate adds explicitly selected BRC-192–194 output observation,
lookup, proposal put/get/finalize and signed capability representations, bounded protocol JSON and packet
verification. Existing lookup, submit and wallet interfaces retain their behavior.
Stateful orchestration is provided by the separate
[output-knowledge package](../application/output-knowledge.md). The candidate is
not a package publication.

The optional `OutputRootEvictionProtocol` entry adds BRC-199 signed request/result
bindings, status parsing, exact root-local decision identities and a separate
new-request clock check. An authenticated request does not authorize suppression;
durable serving guards, evidence/currentness and local policy remain separate.
See [root coordination](../../guides/root-eviction-coordination.md).

Proposal endpoint parsers preserve the author-signed envelope separately from the
provider's lifecycle state. They validate closed schemas and intrinsic proposal
constraints, including predecessor shape and selected critical extensions. Signature,
installed-policy, current authorization and evidence verification remain required
before any storage, admission or application effect.

`inspectOutputJSONEncoding(input, limits)` returns a freshly parsed, independently
owned value and whether the incoming encoding is canonical. It retains duplicate,
Unicode, structural and original/canonical byte bounds. The flag describes that
input, not later mutations, and supplies no schema or authority decision. Ordinary
`parseOutputJSON` acceptance remains unchanged. Canonical property ordering uses
an explicit UTF-16 code-unit comparator, independent of locale. Parsed objects are fresh
null-prototype data records, including special property names. One bounded pass
stages validated children in fresh Maps with decoded-key membership and
collection counts, constructs native owned containers, and exposes the graph only
after complete validation. Arrays receive
ordinary data properties without invoking inherited indexed setters. Strict native string
parsing and every original duplicate, Unicode and resource check still run. No
encoding, schema or authorization verdict is retained between calls. An indexed
scan of fresh primitive names selects the same UTF-16 sort at the first inversion.
Ownership captures each validated child into an independent data graph during
canonical traversal; generated text needs no second parse or normalization walk.
Caller values still receive every original validation check. Canonical
serialization uses closed module functions with a fresh explicit per-call record,
retaining no state between calls and exposing no frame to caller callbacks.

`retainOutputCapability` captures a verified selection as bounded local replay
material to persist atomically with an operation. `restoreOutputCapability`
revalidates that signed manifest at its original selection time and requires the
same endpoint, provider identity, chain, service/profile and installed rules.
Recovery can outlive manifest expiry, but current authorization and the operation's
recovery deadline still govern access. Never accept this local record from a remote
caller or use it to initiate a new operation with an expired manifest. These pure
helpers do not persist, fetch, pay or submit anything.

`OutputLookupTransport` composes that retained contract with bounded BRC-193
HTTP open/read/close. It pins the selected BRC-103 peer, validates signed selection
headers, refuses automatic payments and redirects, and preserves the advertised
base path. Public unauthenticated profiles remain explicitly selected. Request
and response bodies, observable HTTP headers, negotiated limits, session scope,
fixed deadlines and snapshot/live continuity are checked. Signed bodies are
strictly decoded as UTF-8 JSON independently of the unsigned MIME label, including
the existing middleware's `application/octet-stream` responses. Browser-hidden or
runtime-added headers still require the server/proxy's complete wire-header limit.

Save the fresh contract and high-entropy opening ID with the normalized request
before first use. Supply only a durably committed prior batch to `read`, then
commit its whole returned groups and cursor atomically before requesting more.
The transport cannot enforce that local storage obligation and does not advance
cursors itself. Original operations can recover after manifest expiry while
their session remains usable; expired contracts cannot initiate new operations.
Verified `OutputLookupServiceError` values retain bounded retry/limit hints.
Errors and unknown continuity never become empty successful batches.

For compact recovery, `outputLookupCheckpoint(batch)` copies the complete core
continuity metadata without duplicating evidence. Save it atomically with the
received groups, validate it with `parseOutputLookupCheckpoint` on recovery, then
call `readCheckpoint`. Parsing never proves authentication or persistence; retain
any extension-specific local state alongside the core boundary.
The separate 64 KiB checkpoint allowance includes worst-case JSON escaping of
all valid bounded scope, session and cursor strings. Wire response limits remain
unchanged.

Cancellation and the configurable total deadline cover authentication and body
consumption. One call, including late non-cancellable work, occupies each instance.
Authenticated calls use isolated sessions so cancellation cannot affect a different
call; no existing AuthFetch default changes. Nine actual local signed-HTTP tests
cover snapshot/live/close, identity pinning, payment refusal, altered bytes,
contract echoes, independent error bounds and cancelled-poll recovery. The fixture
is not a durable provider or client journal; full service integration remains open.

`parseOutputServiceError` validates bounded common error bodies, including capacity
details within the BRC-193 hard maxima. `outputServiceErrorHTTPStatus` provides the
specified status mapping. Verify authenticated errors before changing trusted
state; errors never contain a successful cursor or authorize automatic payment.
The independent 4,096-byte error allowance still applies when a requested page
budget is too small for a successful response.

Unpaid authenticated requests can set `AuthFetch.fetch`'s `allowPayments: false`.
Authenticated 402 responses then reach the caller without creating payment; the
decision survives authentication recovery and later caller option changes. Existing
calls still allow automatic BRC-105 handling, and ordinary HTTP fallback failures
keep their previous behavior.

Set `requireMutualAuth: true` to disable ordinary HTTP fallback. An
`expectedIdentityKey` (a canonical compressed public key) implies this requirement,
pins the BRC-103 handshake before dispatching application data, and checks the
matched request's authenticated response sender. A conflicting cached identity is
rejected without replacing it. These restrictions are captured before asynchronous
work and survive session recovery and subsequent caller option changes. Combine
the pin with `allowPayments: false` for private, unpaid service requests. Omitted
options preserve existing behavior. Use HTTPS for confidentiality; BRC-103/104
mutual authentication does not encrypt the body. Applications must separately
verify selected capability/profile bindings and authorize operations.

The 3.2.0 source candidate fixes saved-contact `any` searches and retains
contact-only matches in parallel public searches. Both identity-resolution
methods accept opt-in bounded contact recovery through `contactErrorMode`,
`contactTimeoutMs` and `onContactError`. Legacy defaults and contact failures
are preserved; public-discovery errors, certificate checks and wallet
permission gates remain intact. See the [SDK README](https://github.com/bsv-blockchain/ts-stack/tree/main/packages/sdk)
for integration details. Consumers must adopt recovery explicitly and render
lookup errors separately from successful empty results. A contact deadline
does not cancel an underlying wallet request or permission prompt. This
candidate is not publication or a deployed search-component update.

The 3.2.1 source candidate aligns the Script interpreter with
[SV Node v1.2.3](https://github.com/bitcoin-sv/bitcoin-sv/releases/tag/v1.2.3).
`OP_SUBSTR`, `OP_LEFT` and `OP_RIGHT` operands are decoded through the node's
checked int64 script-number path: an operand longer than nine bytes, or whose
value lies outside the signed 64-bit range, is a script number overflow instead
of being read from its first eight bytes, and `OP_SPLIT` also rejects a
position above `INT32_MAX`. Operands of eight bytes or fewer are unchanged and
no API, wire or wallet-data migration is required. This candidate is not
publication.

The 4.0.0 source candidate refuses a one-level Merkle proof whose only leaf
is not at offset 0. A block of one transaction contains only its coinbase, at
index 0, so any other offset is a missing sibling. Parsing, construction, and
root computation throw `Missing hash for index <offset> at height 0`, and
`combine()` leaves the receiver unchanged when the merged root differs.
Offset 0, including `fromCoinbaseTxidAndHeight`, is unchanged. This candidate
is not publication.

For `RegistryClient` and optional ProtoMap, BasketMap and CertMap descriptions,
see [registry metadata](../../guides/registry-metadata.md). It covers exact
lookups, BRC-based inclusion requests, publisher choice and the boundary between
display metadata and wallet permissions.

Published SDK 2.8.10 restores WhatsOnChain Merkle-proof verification
for block headers containing the provider's full metadata. Header objects may
contain up to 64 owned data properties, matching the existing header-list
bound. Merkle-root equality, response size limits, and rejection of accessors,
symbols, and inherited properties remain unchanged. No API, wire, proof, or
wallet-data migration is required. Protected release
[36324548797](https://github.com/bsv-blockchain/ts-stack/actions/runs/36324548797)
verified the exact registry bytes, source provenance and CycloneDX SBOM for
source `5a4053223692b020372f5a8e20f59bf9c82cc968`.

The 2.8.8 source candidate aligns explicit script verification flags with
spending-era rules, historical signature hashing, locktime operations, and
bounded numeric allocations. The default JavaScript interpreter still lacks
the block and coin heights needed for exact node consensus validation.
There is no default local allocation cap. Callers evaluating untrusted scripts
may supply a finite `memoryLimit`; a resource limit does not prove that a script
is invalid. This candidate is not yet published.

The 2.8.6 source candidate fixes BRC-29 payment acceptance.
`Brc29RemittanceModule.acceptSettlement` now derives the recipient's own
BRC-42 child key (`forSelf: true`) when checking that the settlement output
pays the recipient. SDK 2.8.0 through 2.8.5 derived the sender-facing key, so
every valid incoming BRC-29 payment was refused with `brc29.internalize_failed`
before `internalizeAction`; no funds were internalized to a wrong key and
refused payments remain pending. `RemittanceManager` and Message Box
`PeerPayClient` acceptance recover after upgrading. No API, BRC100 wire or
wallet-data migration is required. This candidate is not yet published.

The 2.8.5 source candidate restores larger BRC-105 HTTP payment proofs and
raises request and signed-response header capacity by 4x: 32 KiB per ordinary
value, 256 KiB aggregate names and values, 512 headers, and 1 KiB per name.
The requested-certificate policy header also increases to 256 KiB, checked
before JSON parsing. Only `x-bsv-payment` request values may share the full
aggregate budget rather than the ordinary per-value limit. Resource bounds
remain finite; wire framing, body limits, deadlines and signature validation
are unchanged. The response-frame overhead allowance increases from 128 KiB
to 512 KiB to accommodate the larger header budget.
Server, proxy and fetch-runtime limits apply independently and must be verified
end to end for larger proofs. Applications affected by these client limits can
upgrade without changing BRC100 calls, public APIs, wire bytes or wallet data.
Wallets remain compatible with existing conforming applications. Publication
follows the protected SDK workflow; this candidate is not yet published.

### Transport-owned general payload policy

SDK 2.8.5 adds an optional seventh `Peer` constructor argument,
`AuthMessageValidationOptions`, also accepted as the second argument to
`snapshotAuthMessage`. `maxGeneralPayloadBytes` may be a positive safe integer
for a separate general-message payload budget, or `null` to delegate payload
capacity to the transport. Omission preserves the prior aggregate message
budget. The setting is local configuration and is never taken from a peer's
message; `Peer` snapshots it when constructed.

```ts
const peer = new Peer(wallet, transport, undefined, undefined, undefined, undefined, {
  maxGeneralPayloadBytes: null
})
```

Delegation excludes only the top-level general-message byte payload from the
SDK message-size accounting. Metadata budgets, dense byte validation, owned
snapshots, signatures, session identity, nonce/replay handling, and handshake
and certificate-message validation remain. Configure HTTP server and edge
capacity before delegating. The HTTP SDK client's own request/response bounds
still apply independently.

Authentication middleware 2.2.8 requires SDK 2.8.5 and selects this transport
policy itself, so its received payment headers do not hit a hidden SDK envelope
budget. Custom `ExpressTransport`/`Peer` integrations should select the same
policy when the HTTP layer owns payload admission.

Published version 2.8.4 also restores `listActions` responses containing empty
stored descriptions or unassigned basket names, including ordinary generated
change. The original strings are preserved; wallets need not fabricate display
metadata or rewrite history. Nonempty description limits, UTF-8 byte ceilings,
required scripts and labels, signed net values, nonnegative outputs and all
new-action request validation remain unchanged. Direct, HTTP JSON and binary
clients share the same regression coverage and a portable conformance vector.
No API, wire or account-data migration is required; only clients already bundling
the affected hardened SDK need a dependency update for this defect.

The included 2.8.3 compatibility fixes repair HTTP wallet discovery with an explicit BRC100
originator and binds the default JSON transport fetch receiver for browsers.
It restores signed `listActions` net amounts with the historical wire encoding,
matching JSON validation; count, length and individual output bounds stay intact.
Apps affected by these client defects can update the SDK without changing calls.
Wallets retain the existing BRC100 contract; an ecosystem-wide application
migration is not required. The 3.0.0 candidate remains unpublished until its protected
release workflow completes.

The action-history compatibility regression affects signed `listActions` values
in the 2.8.x binary processor and client. Updating a wallet repairs responses for
older compatible clients; an application already bundling the affected 2.8.x
binary client also needs the SDK patch. No call or persisted-data change is
needed. Synthetic cross-version checks cover SDK 2.4.0, 2.5.0, 2.7.1, 2.8.1 and
2.8.2 at eight signed/unsigned boundaries: all 40 candidate cases pass, all 32
previously valid cases retain exact response bytes, and the eight known negative
2.8.1/2.8.2 failures are recorded separately. These checks are bounded fixture
evidence, not a claim that every ecosystem application has been tested.

Version 2.8.1 repairs portable decryption of authenticated empty
AES-GCM plaintext. Browser/mobile and native Node envelopes now interoperate
for empty encrypted fields. Encryption bytes and the full authentication tag
remain unchanged. No ciphertext, account-data or API migration is required.
The patch is published through the protected [SDK release](https://github.com/bsv-blockchain/ts-stack/actions/runs/35888747366) from commit `e09515508bf5bf22d7b56085170debc2b0803b2a`, with matching npm integrity and verified provenance.

Version 2.8.0 corrects BUMP offset arithmetic above 32 bits
through `Number.MAX_SAFE_INTEGER`, preserving existing wire encodings. Root
calculation, extraction, combination and trimming use the same exact numeric
domain; malformed non-integer and unsafe offsets fail explicitly. No consumer
migration is needed for this correction.

It also adds `TOTP.generateSecure()` and `TOTP.validateSecure()` for new
authentication flows. These methods default to conventional six-character,
zero-padded codes. The existing `TOTP.generate()` and `TOTP.validate()` methods
retain their published two-digit, unpadded default so existing wire protocols
do not change; applications should preserve secure codes as strings and apply
an independent attempt limit.

The foundational cryptographic and transaction library for the BSV blockchain. Zero external dependencies — all cryptographic primitives have been validated by a third-party auditor. Every other library in the ts-stack builds on top of `@bsv/sdk`. <!-- audio: ts-stack.m4a @ 27:00 -->

Provides low-level primitives (keys, signatures, hashing), script construction and execution, transaction creation and signing, and integration interfaces for wallets and overlay networks.

Security-sensitive consumers require affirmative cryptographic verdicts.
`IdentityClient` will not publish a certificate whose certifier signature is
invalid, and `GlobalKVStore` discards untrusted overlay entries unless their
controller signature verifies as valid.

Authenticated general messages, certificate requests, and certificate
responses are bound to the identity in the nonce-selected peer session.
Transport identity metadata must match that session, and callbacks receive
only the identity used for signature verification.

Completed `createAction` and `signAction` transaction results must evidence
the value of every direct input. A completed `createAction` may rely on the
caller's immutable `inputBEEF`; otherwise the returned BEEF must include each
direct source transaction. Deferred `signableTransaction` results may remain
partial for compatibility, but the final result must be complete. Duplicate
input outpoints and zero-input transactions that create value fail validation.

## Install

```bash
npm install @bsv/sdk
```

## Quick start

```typescript
import { PrivateKey, P2PKH, Transaction } from '@bsv/sdk'

const privKey = PrivateKey.fromWif('L5EY1SbTvvPNSdCYQe1EJHfXCBBT4PmnF6CDbzCm9iifZptUvDGB')
const sourceTransaction = Transaction.fromHex('0200000001...') // Previous tx hex
const recipientAddress = '1EvmsbpAY7nESLkN4ajLTMbvsaQ1HpJPGX'

const tx = new Transaction(
  1,
  [
    {
      sourceTransaction,
      sourceOutputIndex: 0,
      unlockingScriptTemplate: new P2PKH().unlock(privKey)
    }
  ],
  [
    {
      lockingScript: new P2PKH().lock(recipientAddress),
      satoshis: 5000
    },
    {
      lockingScript: new P2PKH().lock(privKey.toAddress()),
      change: true
    }
  ]
)

await tx.fee()
await tx.sign()
const broadcast = await tx.broadcast()
```

## What it provides

- **Cryptographic primitives** — `PrivateKey`, `PublicKey`, `Hash`, `Signature`, `Entropy`, `Curve` (secp256k1)
- **Script building** — `Script`, `LockingScript`, `UnlockingScript`, `ScriptChunk`, `OP` codes
- **Script templates** — `P2PKH` (Pay-to-Public-Key-Hash), `P2PK`, `P2SH`, `PushDrop` for overlay protocols
- **Transaction building** — `Transaction`, `Input`, `Output`, complete builder with signing and broadcasting
- **Fee models** — `SatoshisPerKilobyte`, `LivePolicy` for network-aware fee estimation
- **Network integration** — `ARC`, `WhatsOnChainBroadcaster`, `Teranode` broadcasters; `defaultChainTracker`, `WhatsOnChain`
- **SPV verification** — `MerklePath` for merkle inclusion proofs
- **BEEF envelopes** — `Beef` (BRC-62) for atomic transaction batches with proofs
- **Message signing** — BRC-18 signed messages
- **Wallet interface** — `WalletInterface` (BRC-100), `WalletClient()` factory, `ProtoWallet` for testing
- **Auth & identity** — `Certificate`, `IdentityKey`, `AuthModule` for peer authentication
- **Storage & KV** — `Storage` interface with `LocalStorageAdapter`, `InMemoryStorage`; `KVStore` for distributed data
- **Overlay integration** — `TopicBroadcaster`, `TopicListener`, `RemittanceProtocol`, `IdentityResolver`, `Registry`
- **2FA** — `TOTP.generateSecure()` and `TOTP.validateSecure()` for new flows;
  compatibility methods remain available for existing protocols

## AuthFetch payment ancestry

Recipients can include the optional `x-bsv-payment-known-txids` response
header in a BRC-105 402 challenge to list transactions they already possess
and have validated. `AuthFetch` forwards up to 256 unique lowercase IDs
through the wallet's `createAction` options, including newly created payments
after repricing. Compatible wallets can then omit those ancestors from payment
BEEF. Values are comma-separated 64-character hexadecimal transaction IDs;
whitespace, duplicates, and malformed entries are ignored. An absent or
invalid-only header preserves existing payment behavior, so existing consumers
require no migration. Browser services must expose the optional response header
through their existing CORS policy to enable this optimization.
The header is an optional SDK extension, not a standardized BRC-105 header.

Authenticated HTTP response bodies use a bounded streaming buffer before
signed-message decoding: 16 MiB for application responses and 1 MiB for auth
handshakes by default. `SimplifiedFetchTransportOptions` exposes
`maxResponseBytes` and `maxHandshakeResponseBytes` for explicit deployment
limits. Malformed response frames with excessive headers or lengths,
truncation, or trailing bytes are rejected.

## Common patterns

### Build a P2PKH transaction

```typescript
import { PrivateKey, P2PKH, Transaction } from '@bsv/sdk'

const privKey = PrivateKey.fromWif('L5EY1SbTvvPNSdCYQe1EJHfXCBBT4PmnF6CDbzCm9iifZptUvDGB')
const sourceTransaction = Transaction.fromHex('0200000001...')
const recipientAddress = '1EvmsbpAY7nESLkN4ajLTMbvsaQ1HpJPGX'

const tx = new Transaction(
  1,
  [
    {
      sourceTransaction,
      sourceOutputIndex: 0,
      unlockingScriptTemplate: new P2PKH().unlock(privKey)
    }
  ],
  [
    {
      lockingScript: new P2PKH().lock(recipientAddress),
      satoshis: 5000
    },
    {
      lockingScript: new P2PKH().lock(privKey.toAddress()),
      change: true
    }
  ]
)

await tx.fee()
await tx.sign()
```

### Connect to a BRC-100 wallet

```typescript
import { P2PKH, WalletClient } from '@bsv/sdk'

const wallet = new WalletClient('auto', 'example.com')
const recipientAddress = '1EvmsbpAY7nESLkN4ajLTMbvsaQ1HpJPGX'
const lockingScript = new P2PKH().lock(recipientAddress).toHex()

const { publicKey } = await wallet.getPublicKey({
  identityKey: true
})

const action = await wallet.createAction({
  description: 'Create payment',
  outputs: [
    {
      lockingScript,
      satoshis: 1000,
      outputDescription: 'Payment output'
    }
  ]
})

console.log(publicKey, action.txid)
```

`WalletClient` implements the BRC-100 method surface. It discovers a wallet substrate such as BSV Desktop over localhost or BSV Browser over a postMessage bridge.

`CreateActionResult` can carry AtomicBEEF as either a historical `number[]` or
a binary Wallet Wire `Uint8Array`. BRC-29 remittance accepts both and emits a
portable `number[]` settlement artifact for JSON-safe transport.

For advanced postMessage integrations, `XDM` defaults to the wildcard target
origin so public apps, mobile webviews, and opaque origins can reach an embedded
wallet. Every response must still come from the current parent window and match
the invocation's random request ID. When the wallet parent has a stable known
origin, pass that exact origin to `new XDM('https://wallet.example')` to require
it on both outbound and inbound messages. This transport choice is independent
of CORS and of any CSP applied to an app's documents.

### Verify SPV with merkle proof

```typescript
import { Transaction, WhatsOnChain } from '@bsv/sdk'

const beefHex = [
  '0100beef01fe636d0c0007021400fe507c0c7aa754cef1f7889d5fd395cf1f785dd7de98eed895dbedfe4e5b',
  'c70d1502ac4e164f5bc16746bb0868404292ac8318bbac3800e4aad13a014da427adce3e010b00bc4ff395ef',
  'd11719b277694cface5aa50d085a0bb81f613f70313acd28cf4557010400574b2d9142b8d28b61d88e3b2c3f',
  '44d858411356b49a28a4643b6d1a6a092a5201030051a05fc84d531b5d250c23f4f886f6812f9fe3f402d616',
  '07f977b4ecd2701c19010000fd781529d58fc2523cf396a7f25440b409857e7e221766c57214b1d38c7b481f',
  '01010062f542f45ea3660f86c013ced80534cb5fd4c19d66c56e7e8c5d4bf2d40acc5e010100b121e91836fd',
  '7cd5102b654e9f72f3cf6fdbfd0b161c53a9c54b12c841126331020100000001cd4e4cac3c7b56920d1e7655',
  'e7e260d31f29d9a388d04910f1bbd72304a79029010000006b483045022100e75279a205a547c445719420aa',
  '3138bf14743e3f42618e5f86a19bde14bb95f7022064777d34776b05d816daf1699493fcdf2ef5a5ab1ad710',
  'd9c97bfb5b8f7cef3641210263e2dee22b1ddc5e11f6fab8bcd2378bdd19580d640501ea956ec0e786f93e76',
  'ffffffff013e660000000000001976a9146bfd5c7fbe21529d45803dbcf0c87dd3c71efbc288ac0000000001',
  '000100000001ac4e164f5bc16746bb0868404292ac8318bbac3800e4aad13a014da427adce3e000000006a47',
  '304402203a61a2e931612b4bda08d541cfb980885173b8dcf64a3471238ae7abcd368d6402204cbf24f04b9a',
  'a2256d8901f0ed97866603d2be8324c2bfb7a37bf8fc90edd5b441210263e2dee22b1ddc5e11f6fab8bcd237',
  '8bdd19580d640501ea956ec0e786f93e76ffffffff013c660000000000001976a9146bfd5c7fbe21529d4580',
  '3dbcf0c87dd3c71efbc288ac0000000000'
].join('')

const tx = Transaction.fromHexBEEF(beefHex)
const chainTracker = new WhatsOnChain()

if (await tx.verify(chainTracker)) {
  console.log('This transaction is on chain, proven with SPV.')
}
```

### Encode data on-chain with PushDrop

```typescript
import { PushDrop, Utils, WalletClient } from '@bsv/sdk'

const wallet = new WalletClient('auto', 'example.com')
const pushDrop = new PushDrop(wallet)

const lockingScript = await pushDrop.lock(
  [
    Utils.toArray('myAssetId', 'utf8'),
    Utils.toArray('100', 'utf8'),
    Utils.toArray(JSON.stringify({ name: 'MyToken' }), 'utf8')
  ],
  [2, 'my app token'],
  'asset-1',
  'self',
  true,
  false
)

const output = { lockingScript: lockingScript.toHex(), satoshis: 1 }
```

## Key concepts

- **Private Key** — 256-bit value from which all wallet operations derive. Never exposed in network traffic.
- **Public Key** — Elliptic curve point derived from private key; used for address generation and signature verification.
- **Script** — Combination of operation codes and data that define spending conditions. Locking scripts constrain outputs; unlocking scripts unlock them.
- **Transaction** — Atomic unit of blockchain state change. Inputs reference previous outputs (UTXOs); outputs create new UTXOs.
- **UTXO** — Unspent Transaction Output; identified by (txid, outputIndex). Spending requires a valid unlocking script.
- **Signature** — ECDSA signature with sighash byte indicating which transaction fields are committed to.
- **Merkle Proof** — Proof of inclusion in a block; enables SPV without downloading full blocks.
- **BEEF** — BRC-62 envelope; atomic bundle of transactions with merkle proofs for offline verification.
- **Wallet Interface (BRC-100)** — Standardized interface for wallet RPC between apps and wallet services. Abstracts away key management.
- **Overlay** — Second-layer protocol using on-chain anchors (PushDrop) to build services without blockchain modifications.

## When to use this

- You're building any BSV application that needs to create, sign, or verify transactions
- You need to work with Bitcoin Script or transaction primitives
- You're implementing key management or cryptographic operations
- You want to build SPV-based light clients
- You need to integrate with overlay protocols using PushDrop

## When NOT to use this

- Use [@bsv/wallet-toolbox](../wallet/wallet-toolbox.md) instead if you need full wallet functionality with persistent storage and signing management
- Use [@bsv/btms](../wallet/btms.md) if you're building token issuance/transfer (it abstracts the Script encoding)
- Use [@bsv/wallet-relay](../wallet/wallet-relay.md) if you need mobile-to-desktop wallet pairing

## Spec conformance

- **BRC-18** — Signed messages
- **BRC-29** — Bitcoin Envelope (UTXO-addressed messages)
- **BRC-42, BRC-43** — Key derivation protocols
- **BRC-62** — BEEF (transaction envelope format)
- **BRC-100** — Wallet interface standard
- **SPV** — Full merkle proof verification support
- **Bitcoin Script** — Script construction and configurable evaluation

## Common pitfalls

> **Sighash commit mismatch** — Unlocking script hash commits only to parts of the transaction. If you modify tx after signing, signature becomes invalid. Always sign last.

> **Fee estimation timing** — `tx.fee()` may vary if mempool conditions change. Estimate early and buffer for volatility, or use live fee trackers.

> **UTXO reuse across parallel transactions** — If two transactions reference the same UTXO, only one will confirm. Wallet implementations must track pending outputs.

> **AuthFetch payment authority** — Automatic BRC-105 payment creation delegates
> spending authorization to the configured wallet's `createAction` policy. Use
> a wallet that requires the intended user or policy approval. Diagnostics omit
> URL credentials/path/query, sensitive header values, transaction bytes, and
> derivation material.

> **Script evaluation order** — Unlocking script is evaluated first, then locking script. Stack must be left with true atop for success.

> **Broadcast endpoint differences** — ARC, WhatsOnChain, Teranode have different response formats and rate limits. Implement retry logic and fallback chains.

## Related packages

- [@bsv/wallet-toolbox](../wallet/wallet-toolbox.md) — Complete wallet implementation with storage and signing
- [@bsv/btms](../wallet/btms.md) — Token issuance and transfer
- [@bsv/wallet-relay](../wallet/wallet-relay.md) — Mobile wallet pairing

## Reference

- [API reference (TypeDoc)](https://bsv-blockchain.github.io/ts-stack/api/sdk/)
- [Source on GitHub](https://github.com/bsv-blockchain/ts-stack)
- [npm](https://www.npmjs.com/package/@bsv/sdk)

## Certificate policy and observer callbacks

SDK 2.7 records the locally requested certificate policy for each BRC-103
session. Standalone responses must fit one complete locally recorded dynamic
request allowlist or the session's handshake allowlist. Policies are copied
before sending, so a later edit of the caller's object does not change
validation. Responses never select their own validation policy. A different
dynamic request cannot satisfy an unmet handshake requirement.

The legacy v0.1 `RequestedCertificateSet` has no all-of, any-of, threshold, or
optional-field expression. Compatibility validation therefore proves only that
each supplied certificate and each non-empty disclosed-field subset is allowed
by one locally recorded set. It does **not** prove that every listed certificate
type or every requested field was supplied. Each party chooses what to request,
what to provide, and how much to disclose. Before granting access, inspect the
actual certificate types, certifiers, and decrypted fields and enforce the
application's complete authorization policy. Terminate or constrain the
session or operation when the disclosures are insufficient; protocol-level
authentication never declares the claims sufficient for the application.

The v0.1 AuthMessage fields, signatures and encodings are unchanged. Because a
certificateResponse does not echo the request nonce, concurrent responses are
matched against complete local requested sets, not individual request IDs. A
successful dynamic response consumes one matching request; failed validation
keeps it available for retry. Request the intended set explicitly instead of
relying on unrequested certificates.

An `initialRequest` is unsigned, and the v0.1 `initialResponse` signature binds
the nonce pair and identity but not its `requestedCertificates` or
`certificates` members. Built-in wallet proving encrypts revealed field keys to
the requested identity, but a certificate-request callback can observe only a
claimed identity during the initial exchange. Do not disclose plaintext or
authorize side effects from that callback. Because the requested set is
mutable, make every decision from the certificates and fields actually
disclosed and validated, never from the request alone. Prefer wallet-backed
proof creation, and use a signed post-authentication certificate request or an
application-layer integrity check when request integrity itself matters.

`listenForCertificatesReceived` is an observer. The SDK commits certificate
validation and releases its waiters before invoking listeners. A throwing or
rejecting listener stops later listeners and rejects message handling, but does
not roll back validation. The callback's third argument is the local session
nonce and its optional fourth argument is the peer nonce, allowing adapters to
bind application approval to the exact validated exchange; existing two-argument
callbacks remain compatible. Apply the requested certificate policy and
explicit application authorization before performing protected work.

When a peer's `initialResponse` requests certificates, `Peer` answers after it
has validated the peer's certificates and run these listeners, so a listener
that throws prevents that disclosure. Until the answer has been sent or has
ended without one, `toPeer` on that session waits, at most 30 seconds. While
the session's certificates-received listeners run, its sends are not held, as
before, so a listener can send without waiting for the answer that follows it;
such a message precedes the answer. When the wallet holds
no requested certificate, nothing is sent unless the `Peer` options or the
`AuthFetch` options set `sendEmptyCertificateResponses: true`. Enable it only
for servers that accept an empty answer: `@bsv/auth-express-middleware` replies
400 `ERR_CERTIFICATES_REQUIRED`.

Custom `AsyncSessionManager` implementations must retain the complete
`PeerSession`, including the optional local `certificatePolicy` and
`pendingCertificateRequests` fields. They are never serialized into AuthMessage.
Peer serializes its own certificate read-modify-write operations; shared stores
must also coordinate writers across instances. Older stored sessions without
these fields use the configured handshake policy.

The in-process session store evicts only unauthenticated sessions at capacity.
If every slot is authenticated, new handshakes fail until a session expires or
is removed. Only a successful locally initiated handshake can select the
implicit destination for a later `Peer` call; inbound messages cannot retarget
it.

### Wallet discovery deadlines since 2.8.2

Automatic React Native and XDM probes retain their short discovery deadlines
and remove listeners when unavailable. A successful probe creates a separate
operational connection so authentication, permission approval and valid slow
responses do not inherit the one-second/200-millisecond discovery deadline.
Explicitly configured substrate `responseTimeout` values remain enforced, and
response validation and origin checks are unchanged. No API or wire migration
is needed. Applications affected by the timeout defect can update their bundled
SDK; a wallet release alone cannot replace code served by a web application.

### Root coordination source candidate

The optional `OutputRootEvictionTransport` executes authenticated submit/status
requests for one retained BRC-199 operation. It preserves the original signed
request, capability and independently retained evaluation policy, with finite
header/body/deadline limits and physical I/O ownership after cancellation.
`OutputRootEvictionServiceError` exposes only a validated service error. Existing
lookup transport behavior remains unchanged. See the [root coordination
guide](../../guides/root-eviction-coordination.md) for durable ownership, authority
and currentness boundaries; these helpers do not activate root policy or serving
adapters automatically.

### Retained proposal client

The optional `OutputProposalTransport` owns one saved BRC-194 put/get/finalize
request and retained capability. Each explicit `send` repeats those original
bytes through bounded mutually authenticated HTTPS with payment disabled.
Acknowledgements bind the original publication; retrieved author data retains
signature, policy/channel and active-expiry checks. Finalization exposes
`matchesRequest` to distinguish an already-reserved operation or transaction.
`OutputProposalServiceError` represents only authenticated validated provider
errors; local transport failures remain distinct. Follow the [proposal guide](../../guides/non-final-proposals.md)
for persistence, freshness, recovery and independent application/evidence checks.

## Faucet output authorization

The source candidate adds exact completed-action binding for independently
validated local storage fees and change. The SDK capability marker is
`completeBoundAction.outputAuthorizationVersion=1`; upgrade the wallet and SDK together.
Existing SDK2 peers retain strict behavior. The separate SDK3 migration still
applies; SDK2 consumers need an additive backport or that migration. Serialized
wallet results do not carry local authority. The fee fix does not change signup
persistence or interrupted-funding reconciliation. See the package README and
[release and migration ledger](../../reference/package-api-migrations.md).

The bounded parser owns a fresh private cursor frame for each input. Complete
syntax, duplicate, Unicode, integer and resource checks precede exposure. Proven
ASCII text has one UTF-8 byte per code unit; non-ASCII text retains native encoding.
Byte-view inspection counts decoded bytes independently of an overridable
byteLength property. These per-call calculations retain no input or validation
result between operations.

## Existing certificate compatibility

The source candidate restores bounded historical types through existing BRC-100
listing, proof, discovery and relinquishment APIs; SDK verification and BRC-103
requests retain the original type. New signing and acquisition require exactly
32 decoded bytes. Legacy binary use needs upgraded adapters on both ends.
Listing and proof need no storage protocol or schema change; servers enforcing
strict relinquishment must upgrade their SDK reference validator. See the
[wire profile and rollout contract](https://github.com/bsv-blockchain/ts-stack/blob/main/specs/wallet/legacy-certificate-wire.md).
