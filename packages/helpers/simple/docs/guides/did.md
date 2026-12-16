# Resolve a DID

## Identity-key DIDs

Simple implements the proposed BRC-202 identity-key subset of `did:key` through `@bsv/did`. It encodes the user's selected compressed secp256k1 identity key and resolves offline. A DID document supplies a deterministic key representation, not proof of live control, issuer trust, a legal identity, or authorization.

```typescript
import { DID } from '@bsv/simple'

// Public synthetic specification vector, never a production identity.
const identityKey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const did = DID.fromIdentityKey(identityKey)
const result = DID.resolve(did)
console.log(result.didDocument?.id)
// did:key:zQ3shVc2UkAfJCdc1TR8E66J85h48P43r93q8jGPkPpjF9Ef9
```

For an already connected Simple wallet, `wallet.getDID()` returns its identity-key DID document. `wallet.resolveDID(did)` returns the same resolution result as `DID.resolve(did)` and performs no provider call or transaction. Invalid profile inputs produce `invalidDid`; other syntactically valid methods produce `methodNotSupported`. Paths, queries, and fragments cannot be passed as identity DIDs. Use `BsvDid.dereference` from `@bsv/did` for the exact verification-method DID URL.

The document contains a Multikey and authentication, assertionMethod, capabilityInvocation, and capabilityDelegation references. It adds neither service endpoints nor a keyAgreement relationship. Obtain the identity key using the wallet's `getPublicKey({ identityKey: true })` permission flow; do not substitute a certificate serial, transaction identifier, address, child key, or overlay-host key.

Authenticate live control separately with an appropriate challenge-bound BRC-103 flow. BRC-52 certificates use their original derived certificate-signature verification rather than ordinary root-key signing of W3C bytes. BRC-189 discovery and user-selected certifier trust remain separate; deterministic resolution installs no service and selects no trust anchor.

Changing the identity key changes the DID. This profile has no in-place creation transaction, update, recovery, rotation, or deactivation. Certificate revocation does not stop its subject DID resolving. Reusing an identity key links contexts; spelling it as a DID adds no unlinkability.

See [migration guidance](identity-credential-migration.md) and the [API reference](../api-reference/did.md). The profile is proposed, and passing its local vectors is not W3C certification or general DID-method interoperability.

## Resolve a did:bsv identifier

The [`did:bsv` method](https://bsvblockchain.com/docs/did/) keeps the same identifier
when keys rotate. Use `wallet.resolveBsvDID(did)` for a read-only lookup. The resolver
sees the DID and any requested version, so get consent before looking up someone
else's identifier. The request sends no wallet credentials.

Try this public example with a browser or server wallet. The default resolver,
`https://did.bsvblockchain.com`, serves mainnet and allows cross-origin `GET`
requests without credentials. A custom `resolverUrl` must do the same for
browser wallets.

```typescript
const exampleDid = 'did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2'
const { didDocument, didDocumentMetadata, didResolutionMetadata } =
  await wallet.resolveBsvDID(exampleDid)

if (didDocumentMetadata.deactivated) {
  console.log('DID deactivated')
} else if (didResolutionMetadata.error || !didDocument) {
  console.log('No usable document')
} else {
  console.log(didDocument.id, didDocumentMetadata.versionId)
}
```

A `did:bsv` identifier does not name its network. The client rejects a response
unless the resolver reports `main` in `X-DID-BSV-Network`. To look up a DID
created on a test network, pass `{ resolverUrl, network: 'test' }` for a
test-network resolver, and keep that DID apart from mainnet identities.

Pass `{ versionId }` as the second argument to read an earlier document. Always check the error and
deactivation fields. A current lookup can return HTTP 410 after deactivation,
while a historical lookup can return HTTP 200 with `deactivated: true`.

The wallet relies on the resolver for chain history and status. It does not
verify transactions locally. Before authenticating anyone, check the current
document, the key's permitted use and fresh proof of control.
