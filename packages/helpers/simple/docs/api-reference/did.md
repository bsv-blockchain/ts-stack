# DID API

## Offline identity keys

`DID` delegates to the proposed BRC-202 identity-key profile in `@bsv/did`.

| API                                | Result                                                                      |
| ---------------------------------- | --------------------------------------------------------------------------- |
| `DID.fromIdentityKey(key: string)` | Canonical identity-key `did:key` string; throws on invalid compressed point |
| `DID.resolve(did: string)`         | `DidResolutionResult` with a deterministic document or explicit error       |
| `wallet.getDID()`                  | `DidDocument` from the selected wallet identity key                         |
| `wallet.resolveDID(did: string)`   | `DidResolutionResult`, synchronously and offline                            |

`DidDocument` and `DidResolutionResult` are re-exported types from `@bsv/did`. Resolution supplies empty document metadata; it invents no creation time, chain history, key control, or status evidence. Other methods return `methodNotSupported`; malformed profile input returns `invalidDid`.

## Resolve a did:bsv identifier

Browser and server wallets expose `wallet.resolveBsvDID(did, options?)`. It returns
a `Promise<BsvDidResolutionResult>`. Pass a bare `did:bsv:` followed by the 64
lowercase hexadecimal characters of the issuance transaction ID.

All fields in `BsvDidResolutionOptions` are optional.

| Field         | Purpose                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------ |
| `resolverUrl` | Public HTTPS base URL. Defaults to `https://did.bsvblockchain.com`.                              |
| `versionId`   | Document transaction ID as 64 lowercase hexadecimal characters. Omit it for the current version. |
| `network`     | `main` (default), `test` or `stn`. The resolver must report it in `X-DID-BSV-Network`.           |
| `signal`      | An `AbortSignal` to cancel the request.                                                          |

Check these fields on the result before using a document.

- `didResolutionMetadata` may contain `error`, `reason` and `blockHeight`.
- `didDocumentMetadata` may contain `versionId`, `pendingUpdate` and `deactivated`.
- `didDocument` is `null` or an object whose `id` matches the requested DID.
  Validate any other fields your application uses. Their types are `unknown`.

Resolver errors can arrive in a result. Invalid input, malformed or mismatched
responses, a resolver that reports another network or none, network failures
and cancellation reject the promise. The client limits each lookup to 35
seconds and each response to 1 MiB.

See the [DID guide](../guides/did.md) for examples, browser requirements and
how to check the current status of a historical document.
