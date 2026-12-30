# Wallet integration

Import wallet code from `@bsv/epic/wallet` and SQLite from `@bsv/epic/wallet/sqlite`. A browser application can use `IndexedDbEpicStore.open()`. A Node backend can open `new SqliteEpicStore(path)`. The Node module stays out of browser bundles. Both stores serialize competing writes and wait for commit before returning. Back up the store and the wallet keys together. A custom `EpicEventStore` must implement atomic compare-and-append across every process that uses the wallet.

```ts
const client = await EpicWalletClient.connect({
  wallet: new WalletClient(),
  originator: 'register.example',
  chain: { genesis, branch },
  store: await IndexedDbEpicStore.open(),
  certification: gate,
  resolve: lookupUniqueRegistration,
  verify: verifyAgainstSelectedChain,
  publish: publishAndVerifyAcknowledgments,
  published: checkExistingAcknowledgments,
  verifyCachedIntrinsic: checkCurrentMerkleProof
})
```

Bind the chain to checked headers and a branch identity. Configure `resolve` with the Output Knowledge resolver from `@bsv/epic/overlay`. Return the transaction only for its unique resolved outcome. Propagate unknown, conflict and incomplete discovery results. `verify` must evaluate the applicable spend, conflict, inclusion or unconfirmed ancestry evidence and the source and asset topics. Independently recheck the marker and branch before funds move. `publish` processes dependencies, obtains a receipt naming the exact TXID, and obtains required topic admissions, including tm_epic for issuance and marker spends. `published` makes the corresponding read-only recovery observation.

## Creating and organizing codes

Save `const attempt = newEpicAttempt()` before calling `createAnchor(attempt)`. Construct the registration using `outpoint(anchor.tx.id('hex'), anchor.vout)`. Supply its approved profile suffix and any required companion outputs and external input signers to `issue(plan, attempt)`. The result is signed and durably recorded. `publishIssued(code)` publishes the same transaction and saves the independent basket reference. A wallet host may select `walletHost: true` to use `admin epic`; an external application uses `epic codes`. Override `basket` for separate applications. Administrative access still requires authorization by the underlying BRC-100 wallet. A reference costs a wallet-owned one-satoshi output plus transaction fees and remains separately manageable when a registration is spent.

Call `remember` for externally acquired codes, `basket.find` for one reference and `basket.page(offset, limit)` for enumeration. `basket.forget` relinquishes the private reference. Confirmed intrinsic evidence can be saved and reopened using `verifyCachedIntrinsic`, backed by `verifyCachedEpic` and fresh independent header state. Active spendable registrations always require current verification. Use `history(code)` for timestamped signed artifacts, status changes, counterparties, facilitator interactions and receipt evidence. Use `actions(attempt)` for the BRC-100 actions associated with the attempt. Treat signed BEEF, acknowledgments, counterparties and unopened private invoice data as sensitive. Restrict file and basket access and apply a local retention policy after recovery.

### Recovering an issuance

Save the plan, code and attempt together before issuance. After a failed call, read the journal again, including after restart. For setup use the latest event from `client.journal.history('anchor:' + attempt)`. For registration, `issuanceHistory(code)` keeps its original shape. The second event is reserved for a signed transaction. If only the original signing event exists, check the latest journal entry for that attempt.

A retry is available only when the latest setup event or registration result matches all four checks below. The wallet must have rejected an explicit unsigned draft with a structured insufficient-funds error and no possible action result.

```ts
const history = await client.issuanceHistory(code)
let result
if (history.length === 1 && history[0].attempt === attempt) {
  for await (const event of client.journal.forAttempt(code, attempt)) result = event
}
const canRetry =
  result?.attempt === attempt &&
  result.kind === 'declined' &&
  result.detail.operation === 'unsigned-draft' &&
  result.detail.reason === 'WERR_INSUFFICIENT_FUNDS'
```

The optional positive integers `detail.moreSatoshisNeeded` and `detail.totalSatoshisNeeded` describe the rejected draft. Recheck funding, spending limits and user approval before retrying. Call `createAnchor(attempt)` to resume setup or reuse its signed output, then `issue(plan, attempt)` with the same terms, inputs, unlock lengths, outputs and routing. Source proofs and translated output descriptions may change. Each call claims at most one draft. If another worker wins the claim, reload the journal.

A signing record without a current draft refusal, an ambiguous error or a missing reply still requires reconciliation, including records from older releases. Look up the original action using `actions(attempt)` and distinguish setup from registration. Recover its exact signed transaction using `recoverAnchor(tx, attempt)` or `recordIssued(code, attempt, tx)`. Once registration is signed, use `publishIssued(code)` to resume publication of that transaction. Never create a replacement attempt to clear an uncertain result.

## Checkout and recovery

```ts
const checkout = new EpicCheckoutClient(client, publicFetch, walletRootPolicy)
const attempt = newEpicAttempt()
await checkout.prepare(code, profile, mode, policy, attempt)
await checkout.sign(code, attempt, policy)
const response = await checkout.reconcile(code, attempt, 'submit')
```

Both wallet clients accept transport deadlines. For example, pass the same `timeouts` object to `new EpicInvoiceClient(client, publicFetch, timeouts)` and `new EpicCheckoutClient(client, publicFetch, walletRootPolicy, undefined, timeouts)`. Set `requestTimeoutMs` to bound each HTTP fetch and body read, and `responseTimeoutMs` to bound the authenticated response, including wallet signing and verification. Each defaults to 30,000 milliseconds. The checkout's optional fourth argument supplies its clock.

Persist the attempt before the first request. `publicFetch` must enforce the public HTTPS destination and certificate at each connection. The signed terms supply the URL and authenticated identity. Use `createNodeEpicFetch()` on Node. Browser and native applications without socket access need an assessed bridge via `createPlatformEpicFetch`; it must honor the validated address list, SNI and certificate verification. For production, supply `expectedBeneficiary` from independent trusted contact or merchant information. Pass the name, verified identity, amount, asset and route to the payer during `approveRoute` before reservation. Persist the approved identity and origins with the attempt before signing or release. `policy.approve` presents the actual script, value, asset, fee and independently verified wallet change. Its transaction contains every selected source. Supply checked headers, branch/finality policy and an authenticated observation of the one eligible unmined BRC-177 anchor. The library verifies a Merkle proof for each ordinary funding source. For 1Color, supply controlled BRC-207 sources and signers, change, and a topical preflight for the named native BRC-162 asset. `openInvoice` must authenticate the merchant, selected opening, signed common list, roles, and visibility consent using the invoice protocol helpers. No merchant marker signature is needed for the payer's payment.

`walletRootPolicy(txid)` reads the real BRC-177 root policy persisted by the responsible wallet. Return its network, anchor and timestamp deadline. When the external application has no access to the reserved key, return DER bytes from the responsible wallet’s lifecycle facility in the optional signature field. The SDK verifies the signature against the exact root and wallet identity. The portable BRC-177 v1 statement defines mainnet and testnet. An integration on another chain must have a compatible portable lifecycle definition to use the protected endpoint profiles. No ordinary application can fabricate this authoritative anchor or assume access to privileged lifecycle signatures.

After a prepare timeout call `resumePrepare` with the same attempt. After losing a signAction result, look up the original label, reconstruct its signed BEEF from the wallet, and call `recoverSignedPayment`. A missing result is pending reconciliation. Release exactly the stored delivery and query `reconcile(code, attempt, 'status')`. An expiry blocks conforming fresh publication. A holder of previously exported signatures may still publish those bytes. The facilitator must return a verifiable beneficiary acknowledgment before the application displays accepted. Verify inclusion independently before displaying confirmed. After certification withdrawal the wallet can query a stored submission and retrieve signed artifacts, while signing and new submissions require current grants.

## Invoice, chain and custom flows

`WalletInvoiceIssuer` implements the reserve and issueOrRecover ports of the server's addressed-invoice introduction handler. Persist viewing keys, signed consent, exact encrypted options and the request before issuing. Its reconciliation callback locates the original BRC-100 action by request label and operation. Replay the same order and issue the same payload. `signChainPayment` supports the merchant's unilateral addressed-marker or reusable BSV Pay/Expiring Pay cancellation, consensus-fixed-key invoice payment, and chain-scanned BRC-234 payment. `publishChainPayment` reconciles the exact signed transaction before broadcasting and requires current active marker and BRC-234 eligibility again. Keep the current accepted BRC-234 stage synchronized with header reorganizations. A stalled observer must fail closed.

Use the covenant and swap modules for advanced transaction and signature construction, the overlay module for independent topical evidence and `client.use(code, handler)` for profile-specific execution. Supply versioned `EpicProfile` extensions in a `ProfileRegistry`. The application retains control of wallet authorization, external signer access, finite fees, facilitator trust, chain providers and production certification for every role and enabled mode.

For payer checkout creation, instantiate `new EpicInvoiceClient(client, publicFetch)`, call `newInvoiceRequest()` and use `get(request, {scheme, profile, mode, merchant})`. The merchant identity and introduction URL come from an independently authenticated venue or contact. The client stores its one-use view private key encrypted before transmitting the viewing key, validates the returned registration against the introduction, and gives `opening(result)` to the checkout policy. A public order additionally requires `approvePublic(terms)` and positive consent after presentation of all terms for permanent publication. Replay with the original request after reconnecting.

Set `policy.colorFunding = walletColorFunding({wallet, originator, spendable})` for a BRC-207-enabled external wallet. The default adapter inventories admitted value in the named native asset's basket and supplies a BRC-207 transfer plan to the permissions module, which chooses and signs its own actual inputs. The actual transaction is then rechecked against the named asset topic, quantity, change and recipient. A wallet host with direct authority to read its private custody tuples and use the protected keys may choose `walletHost: true`. This path explicitly selects native token UTXOs, verifies their derived keys against their scripts, signs each input and records change in the asset basket.

A wallet that issued 100 admitted units can pay 35 directly and keep 65 in the same asset. The original output uses the `ISSUE` custody selector. Store that tuple unchanged in the deployed asset's value basket. Check its actual deployment ID and index against the asset topic, even when the key uses `ISSUE`. Payment and change outputs use the asset ID. Unconfirmed admission or an unavailable spendability check cannot fund a payment.

Configure the optional checkout disclosure handler with a separately trusted verifier identity and a presentation callback using sendConsentedPresentation. The checkout checks the challenge against its original code, attempt, profile and payer before invoking this handler. Require independent consent for the exact certificate fields, purpose, verifier and retention terms. Reuse the durable disclosure outbox across reconnects. An approved presentation resumes preparation on the same attempt. A declined or insufficient disclosure leaves the attempt ineligible to sign.
