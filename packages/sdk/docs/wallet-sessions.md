# Optional wallet sessions

`WalletClient.bindSession({ identityKey, network })` asks a wallet provider to keep
subsequent calls on the concrete profile the application reviewed. It returns a
new `WalletClient`. Ordinary BRC-100 calls remain unchanged. An older provider
raises `WalletSessionUnsupportedError` only when this extension is requested.

```ts
import { WalletClient, WalletSessionUnsupportedError } from '@bsv/sdk'

const wallet = new WalletClient()
const { publicKey: identityKey } = await wallet.getPublicKey({ identityKey: true })
const { network } = await wallet.getNetwork({})
try {
  const scoped = await wallet.bindSession({ identityKey, network })
  // Use scoped for the entire operation, including derivation, wallet actions,
  // and authentication of message delivery or acknowledgment.
  await scoped.getPublicKey({ identityKey: true })
} catch (error) {
  if (error instanceof WalletSessionUnsupportedError) {
    // Ask the person to open an updated supporting wallet and reconnect.
  } else {
    throw error
  }
}
```

This is an optional implementation extension, rather than a new BRC-100
requirement. Repeated identity and network reads cannot supply this guarantee
for a legacy remote provider. Applications should report that limitation before
starting an operation which requires affinity. Never retry a failed scoped
action through an unbound client. If an action may already have taken effect,
retain its original recovery state and check that action before creating another.

## Provider contract

HTTP JSON clients POST `/walletSession` with:

```json
{
  "protocol": "brc100-wallet-session-v1",
  "identityKey": "<compressed public key>",
  "network": "mainnet"
}
```

Successful replies repeat the protocol, canonical identity and network, and add
`sessionToken` (64 lowercase hex characters) and `expiresAt` (epoch milliseconds).
The client sends that token as `X-BSV-Wallet-Session` on scoped calls. HTTP404 or405
on negotiation establishes absent support. Other failures do not trigger fallback.
Stale calls answer HTTP409 and a JSON body with `code: "WALLET_SESSION_CHANGED"`.
Existing local Cicada clients negotiate on the standard companion JSON3321 route;
wire frames are unchanged. Custom wire providers can supply `bindSession` directly.

Session negotiation retains the validated caller from the start of the operation.
An HTTP transport with an explicitly configured originator refuses a different
forwarded caller before I/O. Without a configured originator, it uses the forwarded
caller. In browsers, the actual browser supplies `Origin`; a forwarded hostname
never replaces browser-attested headers. The resulting scoped client keeps the
same caller even if the parent client's `originator` changes during discovery or
negotiation.

Direct `window.CWI` providers optionally implement `bindSession` with the same
expected identity/network and return a concrete scoped `WalletInterface`. React
Native uses the existing CWI request/reply envelope: negotiation is
`call: "walletSession"` with the JSON request in `args`. Subsequent calls carry a
top-level `walletSession` token. Session errors keep the numeric wallet error code
and optionally add `errorCode: "WALLET_SESSION_CHANGED"` or
`"WALLET_SESSION_UNSUPPORTED"`. No ordinary method envelope changes.

`WalletSessionRegistry` is a provider helper. Its synchronous capture callback
returns `{ wallet, identityKey, network, epoch }`, where `wallet` is a concrete
profile's permission layer. Call `create(request, permissionOriginator,
transportOrigin)` to negotiate and `resolve(token, permissionOriginator,
transportOrigin)` to select a scoped wallet. `transportOrigin` is the exact
browser `URL.origin`, including scheme and port, or the provider's established
native caller scope. The helper keeps permission hostname authorization separate
from this transport scope.

Sessions last five minutes, with at most64 entries and8 per permission originator.
Negotiating the same live context and scope reuses its token without extending its
expiry. Capture must advance `epoch` on logout, profile/network changes or restored
older state, including an A→B→A switch. The registry checks context at resolution
and each method invocation and never reselects another wallet.

The permission layer must forward to the captured concrete wallet. If permission
approval waits asynchronously, guard the eventual raw wallet invocation too.
Checking the mutable manager and then awaiting approval before dispatching through
that manager defeats affinity. Session validation neither grants permissions nor
replaces the wallet's approval checks. A result of an already-dispatched operation
is still valid if only the session TTL elapses while awaiting it.

For networks sharing the `testnet` name, such as TTN, verify the appropriate pinned
checkpoint through the scoped wallet before any consequential call.
