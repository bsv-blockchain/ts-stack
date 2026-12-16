# EPIC SDK API

The package uses ESM and includes TypeScript declarations for each entry. Import only the features needed by your application. An EPIC digest is a 20-byte Uint8Array in encoded byte order. Identifiers carried as binary TXIDs use display order where the protocol specifies it. Use the exported outpoint encoder for registration commitments.

| Entry                           | APIs and use                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@bsv/epic` or `@bsv/epic/core` | `encodeCode`, `decodeCode` and `encodeBinary` handle visible codes and QR transport. `encodeCanonical`, `decodeCanonical`, `registrationScript`, `readRegistration` and `payloadDigest` implement canonical registration and digest semantics.                                                                                                                                                                      |
| `@bsv/epic/profiles`            | `ProfileRegistry` and `validatePublicRegistration` check public required fields, script suffixes, sealed or public invoice shapes and intrinsic semantics. `profileId` maps a default short name to its versioned URI.                                                                                                                                                                                              |
| `@bsv/epic/protocol`            | `EpicEndpointClient` performs BRC-104 authenticated exchanges. `openInvoiceOption`, `createSealedOptions`, `deriveInvoiceKeys`, `verifyRoute`, `openLimitedRoute`, `responseRevision` and the policy helpers validate invoice, delegation, response and identity evidence.                                                                                                                                          |
| `@bsv/epic/wallet`              | `EpicWalletClient` integrates BRC-100, `EpicBasket` stores outpoint references and `EpicActivityJournal` retains encrypted, revisioned local state. Wallet checkout and on-chain helpers reserve, sign, reconcile, publish or collect the selected profile's payment. `WalletInvoiceIssuer` issues addressed invoices. Browser applications can persist wallet records with `IndexedDbEpicStore`.                   |
| `@bsv/epic/wallet/sqlite`       | `SqliteEpicStore` supplies the Node wallet journal store.                                                                                                                                                                                                                                                                                                                                                           |
| `@bsv/epic/server`              | `EpicCheckout`, `checkoutHandler` and `epicMiddleware` serve authenticated attempts. `EpicReceiverBackend` verifies transactions and executes receiver-owned publication. `InvoiceIntroduction`, `FacilitatorViewer` and `EpicSwapService` implement their respective role-specific protocols.                                                                                                                      |
| `@bsv/epic/server/sqlite`       | `SqliteAttemptStore` supplies the atomic checkout record, publication claim and inbox store. Use a protected 32-byte key for disk databases.                                                                                                                                                                                                                                                                        |
| `@bsv/epic/server/mysql`        | `MySqlAttemptStore` uses an injected MySQL pool and a protected encryption key to synchronize checkout attempts between backend instances.                                                                                                                                                                                                                                                                          |
| `@bsv/epic/overlay`             | `EpicTopicManager`, `EpicLookupService`, `epicLookupHandler` and `epicBroadcaster` integrate BRC-22/24/88. `EpicKnowledgeResolver`, `epicWalletResolver`, `verifyIndexedEpic` and `verifyCachedEpic` resolve exact evidence under an independent chain view.                                                                                                                                                        |
| `@bsv/epic/overlay/sqlite`      | `SQLiteEpicArchive` retains BEEF and current membership across restarts and fork reconciliation.                                                                                                                                                                                                                                                                                                                    |
| `@bsv/epic/advanced`            | `buildSwapPlan`, `authorizeSwapFill`, `verifySwapFill` and `verifyCompletedSwap` cover the two swap legs. `auctionOutputs`, `buildAuctionBid`, `buildAuctionMaturity` and `closeAuction` implement the funded open auction. `campaignOutputs`, `createPledge`, `assemblePledges` and `cancelCampaign` cover assurances. `fixedInvoiceOutputs` and `buildFixedInvoicePayment` implement fixed-key covenant invoices. |

## Registration and lookup

```ts
import { decodeCode, encodeCode, readRegistration } from '@bsv/epic'

const scanned = decodeCode(textOrQrBytes)
const uri = encodeCode(scanned.digest, scanned.scheme)
const registration = readRegistration(issuanceTransaction)
```

The codec checks encodings and the registration commitment. Resolve liveness and verify issuance before using the registration for payment. Applications configuring third-party profiles must supply the same semantic validator to issuing, indexing and paying components. Ensure local trust decisions and source selection are scoped to the active branch. A parseable code does not attest to a merchant's identity or location.

## Integration guides

- [Wallet setup and profile workflows](README.md)
- [Swap, auction, assurance and fixed-key covenant workflows](ADVANCED.md)
- [Overlay indexing, archive recovery and Output Knowledge](src/overlay/README.md)
- [Receiver publication, 1Color admission and wallet receipt](src/server/RECEIVER.md)

## Production dispatch and fulfillment

A production host initializes `SignedEpicCertificationGate` with its exact artifact digest and an independently provisioned TPNIL trust anchor. Persist the global epoch and signed payload digest before authorizing the profile, role and mode. Reuse the checkpoint after publication-root rotation. The [ISI-7 register fixture](https://github.com/bsv-blockchain/ts-stack/blob/main/packages/application/epic/test/certification-fixtures/tpnil-register.json) exercises synthetic activation and withdrawal in an isolated test. Never use its trust anchor in a deployment. Browser and mobile clients need an assessed DNS-pinning socket bridge. A production payer selects the profile and mode before looking up an external code.

An `accepted` reply records processor acceptance or verified inclusion together with the original wallet credit. Set a fulfillment threshold for each chain, asset and order risk tier. Recheck the evidence immediately before releasing goods and hold the order if the evidence is unavailable. Bind fulfillment to the order and settlement outpoint so retries cannot release goods twice. Continue reconciling after release, including after a reorganization. Apply idempotent accounting reversals to the original credit and retain the history. See [BRC-265 §6.5](https://github.com/bsv-blockchain/BRCs/blob/master/payments/0265.md#65-merchant-fulfillment-and-accounting). Expiry governs new publication. External holders may retain and submit previously exported signatures.

## Authenticated transport deadlines

`EpicEndpointClient(wallet, route, publicFetch, originator, timeouts)` accepts optional `requestTimeoutMs` for the HTTP fetch and response-body read, and `responseTimeoutMs` for the authenticated reply. Each defaults to 30,000 milliseconds and accepts integers from 1 through 2,147,483,647. Configure both deadlines for the expected link speed, envelope size and wallet signing time. The 16,000,000-byte duplex integration test uses 120,000 milliseconds for both client deadlines and the receiver's request reader. A timeout can occur after an endpoint has accepted a request. Reconcile the existing attempt by its identifier before taking another payment action.

## Platform verification

`test:browser` installs the packed dependency graph, measures Vite and esbuild bundles, and runs a production build in Chromium. The browser test reopens an encrypted journal after a full browser restart. `test:mobile` compiles and loads the packed portable entries with Metro for iOS and Android and compiles both bundles to Hermes bytecode. Applications must provide a BRC-100 wallet, secure entropy and durable storage supported by their runtime. Import SQLite and MySQL adapters explicitly on a server.

## Source attribution

BRCs. Copyright 2023–2026 BSV Association. The TypeScript implementation adapts reference scripts and transaction fixtures from the [original Apache-2.0 reference corpus at 5609468](https://github.com/bsv-blockchain/BRCs/tree/5609468df0f63f35c0f4e8d547326795849cd115/payments/media/epic). The [merged BRC-265 specification](https://github.com/bsv-blockchain/BRCs/blob/7879b16bcf4f1dac49a7c79111ea8edbf27ae7bb/payments/0265.md) and its [reference corpus](https://github.com/bsv-blockchain/BRCs/tree/7879b16bcf4f1dac49a7c79111ea8edbf27ae7bb/payments/media/epic) include subsequent changes to reusable cancellation, recovery, crowdfunding and certification. [Upstream notice](https://github.com/bsv-blockchain/BRCs/blob/5609468df0f63f35c0f4e8d547326795849cd115/NOTICE) · [Apache License 2.0](LICENSE)
