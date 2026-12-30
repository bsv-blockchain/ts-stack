# @bsv/epic

Create, resolve, pay, and track Everett Payment and Invoice Codes with a BRC-100 wallet. This package implements the ten reference profiles in [BRC-265](https://github.com/bsv-blockchain/BRCs/blob/master/payments/0265.md). It uses the BSV SDK for transactions, Script, wallet operations and authentication, and Output Knowledge for overlay observations. The lightest entry point handles codes and registration bytes.

## Install

Install with `pnpm add @bsv/epic @bsv/sdk`. In a TS Stack workspace use `"@bsv/epic": "workspace:^"` and a compatible `@bsv/sdk` peer. The public API is ESM with TypeScript declarations. SQLite adapters require Node with `node:sqlite` support. Mobile hosts can supply their own durable `EpicEventStore` and a wallet transport.

```ts
import { decodeCode, encodeCode } from '@bsv/epic'

const { scheme, digest } = decodeCode('epic-unsafe:6pAawKp4tJXTqnPF6v7oenjrUq')
const canonical = encodeCode(digest, scheme)
```

Use the entire URI for QR or clipboard sharing. Use `epic-unsafe:` for interactive development and isolate its identities, routes, journals and caches. Reserve `epic:` and binary QR for certified deployments. An isolated conformance harness may compare fixture bytes.

Under [BRC-265 §8.1](https://github.com/bsv-blockchain/BRCs/blob/master/payments/0265.md#81-certification-and-implementation), each production host needs a current TPNIL decision for its own product, artifact digest, profile, role and enabled modes. Configure `SignedEpicCertificationGate` with a loader for the signed ISI-7 register and an independently provisioned Ed25519 public key and minimum epoch. Use `EpicJournalCertificationCheckpoint` with a dedicated durable SQLite or IndexedDB store. Preserve the highest verified epoch and its digest across restarts, trust-root changes and backup restores. If certification evidence becomes unavailable or expires, stop new production actions and reconcile previously released transactions by their stored identities. See [production dispatch and fulfillment](API.md#production-dispatch-and-fulfillment).

## Wallet integration

```ts
import { WalletClient } from '@bsv/sdk'
import { EpicWalletClient, IndexedDbEpicStore } from '@bsv/epic/wallet'
import type { EpicWalletOptions } from '@bsv/epic/wallet'
import { epicWalletResolver } from '@bsv/epic/overlay'

export async function connectWallet(
  options: Omit<EpicWalletOptions, 'resolve' | 'store' | 'wallet'>,
  openResolver: Parameters<typeof epicWalletResolver>[0],
  freshContext: Parameters<typeof epicWalletResolver>[1]
) {
  return EpicWalletClient.connect({
    ...options,
    wallet: new WalletClient(),
    store: await IndexedDbEpicStore.open(),
    resolve: epicWalletResolver(openResolver, freshContext)
  })
}
```

Bind the genesis hash and an independently authenticated branch identifier. Supply chain verification, current spend and conflict information, transaction publication, topic admission and wallet approval for the networks your application supports. A verified unmined registration connected to proved ancestry is eligible at checkout. Positive inclusion alone cannot establish that the marker remains usable.

Use `basket.page()` to enumerate references and `basket.forget(code)` to remove one from the local basket. On-chain revocation requires a separate marker spend. The default basket for external payment applications is `epic codes`. Set `walletHost: true` inside a privileged wallet to use `admin epic`. Override `basket` for an application-specific store. References live in independent wallet-owned outputs and survive the spend of the registration itself. Keep the wallet's key backup, references and application journal together in the recovery plan. `remember` verifies and stores a scanned code. `history(code)` streams revisioned decisions, attempts, transaction identifiers, routes and recovery artifacts for that code. `actions(attempt)` retrieves the associated wallet actions. Restrict history access to the wallet originator.

For issuance, reserve an input with `createAnchor`, use its serialized outpoint as `c`, choose the profile fields and script suffix, and pass the complete plan to `issue`. Persist the attempt before the first wallet call. `publishIssued` submits the exact issuance. After an uncertain publication use the stored transaction and admission evidence. For a private or public addressed invoice, `InvoiceIntroduction` and `WalletInvoiceIssuer` reserve a stable input and handle the payer's authenticated viewing-key exchange. Generate separate invoice-scoped recovery keys and protect them before publishing.

If the wallet reports insufficient funds while creating an unsigned draft, follow the [issuance recovery procedure](src/wallet/README.md#recovering-an-issuance). Keep the original attempt and any funded anchor. A lost signing response requires recovery of the original action.

For ordinary checkout construct `EpicCheckoutClient` with a BRC-177 lifecycle source and `createNodeEpicFetch()` on Node, or `createPlatformEpicFetch(socket)` over an assessed native socket bridge. The bridge resolves all addresses, pins its connection to the approved public set, and validates TLS for the original hostname. Production checkout also requires an independent `expectedBeneficiary` with the intended identity, display name, and approved origins. Obtain those from an authenticated directory, local contact or separate channel before scanning. The application approves the resolved beneficiary, route, amount, asset, actual input set, outputs and fee. Call `prepare`, `sign`, and `reconcile(code, attempt, 'submit')` in sequence. Save the attempt ID. On a lost response, call `reconcile(code, attempt, 'status')` on the original route. The wallet can handle `pending`, `delivered`, and `accepted` separately. Show confirmation only after independently checking block inclusion. A confidential invoice uses `openInvoiceOption` with its saved viewer, the authenticated merchant and the original issuance context.

The [wallet integration guide](src/wallet/README.md) covers private introductions, BRC-207 funding, custody and crash recovery.

## Profiles

| Profile           | Wallet or application operation                                                                                                                                       |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BSV Pay           | Repeated payer-selected BRC-29 payments to the authenticated beneficiary.                                                                                             |
| BSV Invoice       | Exact amount, designated payer, one-of-two marker settlement or unilateral merchant cancellation.                                                                     |
| 1Color Invoice    | The same invoice flow with exact units, custody, lineage and admission of the specified asset.                                                                        |
| Intrinsic Tip     | An archived one-satoshi burn offers BSV and/or particular 1Color assets. Check which assets the issuer actually listed.                                               |
| Expiring Pay      | Reject fresh approvals, signing and publication at the exclusive cutoff. Continue reconciling earlier releases. Exported signatures remain valid after expiry.        |
| Legacy Address    | `signChainPayment` and `publishChainPayment` apply BRC-234 stage and current spendability checks on every release. The receiver can use chain scanning.               |
| Swap Offer        | Construct and verify both legs, sign a whole fill, retain exact owner jobs and reconcile a single final BEEF. Covers token/token and either BSV leg.                  |
| Auction           | Reconstruct confirmed escrow and public bid history, verify the 1Color lot independently, fund a BSV bid with its prior refund, and close after the committed height. |
| Crowdfunding      | Check and collect actual ALL/ANYONECANPAY pledged-input signatures against frozen outputs, prove sources, and assemble and settle once fundable.                      |
| Fixed-Key Invoice | Build and verify a version-one covenant payment with the exact first P2PKH output. Its confirmed marker spend identifies fulfillment.                                 |

`@bsv/epic/advanced` exports the transaction builders, validators and Script templates for the last four contract families. See the [advanced integration guide](ADVANCED.md). Applications supply live chain state, branch binding, fees, consent, and topical evidence. Use the immutable source outpoints, original signed bytes and independent topic evidence when recovering. Bid order and campaign funding observations reflect the chain and the signatures the observer actually possesses.

To add a profile, publish the version-specific HTTPS URI and behavior in a BRC, then register an `EpicProfile` in `ProfileRegistry`. Supply an `EpicWalletProfile` handler via `client.use`. Dispatch exact URIs without fetching them, validate every required field and script, and obtain the current certification scope when handling `epic:`. Existing routes and baskets are configurable per application. One attempt always retains its selected profile and asset.

## Backend and overlay integration

Mount `epicMiddleware` after a BRC-104 authenticator. The following factory takes an actual wallet, a chain-specific receiver backend, a secret for the checkout journal for this development example.

```ts
import express from 'express'
import { createAuthMiddleware } from '@bsv/auth-express-middleware'
import type { WalletInterface } from '@bsv/sdk'
import {
  EpicCheckout,
  EpicReceiverBackend,
  epicAuthTransportLimits,
  epicMiddleware,
  type ReceiverPorts
} from '@bsv/epic/server'
import { SqliteAttemptStore } from '@bsv/epic/server/sqlite'

export function exampleReceiver(
  wallet: WalletInterface,
  ports: ReceiverPorts,
  chain: Uint8Array,
  key: Uint8Array
) {
  const app = express()
  app.use(
    createAuthMiddleware({
      wallet,
      captureRawBody: true,
      allowUnauthenticated: false,
      transportLimits: epicAuthTransportLimits
    })
  )
  const store = new SqliteAttemptStore('epic-checkout.sqlite', key)
  const checkout = new EpicCheckout({
    chain,
    scheme: 'epic-unsafe',
    store,
    backend: new EpicReceiverBackend(ports)
  })
  app.post('/epic', epicMiddleware(checkout))
  return app
}
```

For a direct payment, authenticate the beneficiary's identity. For facilitated delivery, configure the facilitator URL explicitly when issuing the code, bind it with `delegateRoute`, and verify the signed delegation or limited invoice route before contacting the facilitator. Authenticate the exact endpoint key and disclose its role to the payer. There is no default facilitator. Use separate authenticated origins and journals for certified and unsafe audiences. Default Node EPIC transport pins public DNS answers at connection time and rejects redirects. Browser and native hosts must provide equivalent connection policy through their network boundary.

Implement `ReceiverPorts` using a synchronized chain tracker, spend and conflict observations, exact-TXID processor results, idempotent wallet insertion and relevant token admission. The checkout store serializes attempts, invoice slots, credits and beneficiary inboxes. The encrypted SQLite reference is for one host. For multiple serving replicas, use `MySqlAttemptStore` from `@bsv/epic/server/mysql` with a mysql2/promise pool pointing to a shared writable InnoDB database. Set up the schema once with `MySqlAttemptStore.open(pool, key, true)`, then open each application instance with `false` and a least-privilege account. Configure the database for full durability and sufficient packet size for a complete recovery record (96 MiB is tested). The store encrypts values and uses opaque keyed indexes. It waits for a serializable commit before returning the claim. Keep durable idempotent processor effects and independently recoverable beneficiary custody alongside it. Keep the storage key apart from the journal, authenticate restores and reconcile every exposed artifact before serving new requests. Protect and age out surplus personal evidence under the promised retention policy, retaining unresolved items and the necessary duplicate-credit claims. See the [receiver guide](src/server/RECEIVER.md).

Mount `EpicTopicManager` under `tm_epic` and `EpicLookupService` under `ls_epic`. Persist and synchronize intrinsic registrations, publish issuance and spends, and keep archived evidence current across reorganizations. Use `EpicKnowledgeResolver` with explicitly selected authenticated providers and branch-scoped currentness. A timeout, incomplete archive or disputed outpoint cannot establish absence. The [overlay guide](src/overlay/README.md) describes operator and wallet wiring.

### Identity and consent

Use `EpicServiceRouter` if the same authenticated origin serves checkout, introductions, swaps and policy operations. Configure `beforeReserve` to check the actual subject and verifier against local policy. It can return a full `policy` request before acquiring a reservation. `DisclosureVerifier` binds it to the authenticated BRC-103 session. The wallet's disclosure handler must present the requested fields, purpose, retention and verifier before any certificate is sent. Capture the exact authenticated certificate response and verify the subject's binding over those bytes. Return a scoped decision to a facilitator with `PolicyDecisionRegistry` if a separate verifier holds the personal evidence. Only a positive current decision can advance the original attempt to a reservation. See BRC-265 §7.1 for the wire contract.

Configure durable stores with an independently verified branch identity. Genesis hashes alone can coincide across supported branches. Branch names and storage keys stay local. Public HTTPS deployment also requires service-specific concurrency and rate limits, private logs, clock synchronization, backup and custody verification, and tests of actual processor and asset-topic behavior.

## Validation

Run `pnpm --filter @bsv/epic test`, `typecheck`, `test:coverage`, `test:browser`, and `pack:check` in TS Stack. The suite exercises the BRC encoding and cryptographic fixtures, real BRC-104 checkout, wallet-toolbox BRC-100 integration, durable overlay and wallet storage, competing attempts, recipient credit, processor recovery, and Script execution. Run `pnpm --filter @bsv/epic test:regtest` with the pinned SV Node image for an isolated node-level covenant qualification. Use `test:mysql` with the pinned MySQL image to exercise competing reservations from two servers and recovery from the same encrypted database. The source and tests do not spend public-network funds.

## License

Distributed under [Apache License 2.0](LICENSE). Redistributors must retain the [NOTICE](NOTICE), [PATENTS](PATENTS) and [third-party notices](THIRD_PARTY_NOTICES.md).
