# Auction, crowdfunding, swaps and fixed-key invoices

Use `@bsv/epic/advanced` for the Bitcoin transaction builders and
`@bsv/epic/server` for the authenticated swap service. The examples below
start with a registration that the application has resolved on its selected
chain, validated against the current profile and authorized for its deployment
scheme. Preserve the original code, issuance outpoint and scheme in the wallet
journal.

## Fixed-key invoice

```ts
import { buildFixedInvoicePayment, verifyInput } from '@bsv/epic/advanced'

const tx = buildFixedInvoicePayment(issuance, digest, funding, change, maximumFee)
verifyInput(tx, 0)
```

Each funding input must have its verified `sourceTransaction` attached. Inspect
the committed first output, change, fee and current marker status before asking
the wallet to sign the funding inputs. Preserve the exact signed transaction
before submitting it to the issuance chain and `tm_epic`. A conflicting spend
requires reconciliation. `fixedInvoiceOutputs(payload)` returns the exact
issuance output for a new invoice.

## Crowdfunding

```ts
import {
  assemblePledges,
  createPledge,
  encodePledge,
  inspectPledge,
  walletPledgeSigner
} from '@bsv/epic/advanced'

const common = { issuance, code: digest, chain: genesisBytes, now: unixSeconds, evidence }
const pledge = await createPledge({
  ...common,
  source: fundingOutpoint,
  sign: walletPledgeSigner(wallet, protocolID, keyID, counterparty)
})
const offer = encodePledge(pledge)
const observed = await inspectPledge({ ...common, offer })
const settlement = await assemblePledges({ ...common, offers: selectedOffers })
```

A contributor authorizes its entire input value and releases a real signature
over the fixed output vector. Persist the original encoded offer before
sharing it. `inspectPledge` verifies one observation. `assemblePledges` takes
the chosen distinct subset, verifies every source and signature, constructs
the complete transaction and calls `evidence.approveSettlement` before returning.
Use that callback to check actual processor limits, complete BEEF size and fee
policy and prospective token admission. A wallet can report a fundable candidate
only after these checks. Confirm Bitcoin processing and every required token
admission before crediting an actual payment.

`CampaignEvidence.source` independently verifies the supplied source BEEF and
network, value, key, current conflict status and, for color, its complete BRC-176
packet and BRC-207 admission. Its `live` argument distinguishes checking the
committed inventory from rechecking a selected input. `assertActive` checks
the issuer and campaign marker and the one-shot fee reserve. `approveDestination`
classifies the complete destination script and obtains approval for its terms.

Show the campaign mode before releasing a pledge. In basic BSV mode, disjoint
sets of pledges can each fund the full payout. Each pledge spends its own
outpoint at most once. The assembler must enforce the aggregate fee ceiling.
The signature fixes the contributor's full debit and the payout outputs, but
other inputs can change the aggregate fee. Revoking the marker cannot recall
an exported basic signature. For a single payout, use `mode: "once"` with BSV
or 1Color. Settlement consumes the marker and reserve and requires an exact
subset of the committed inventory. See [BRC-265 §5.9](https://github.com/bsv-blockchain/BRCs/blob/master/payments/0265.md#59-crowdfunding).

`cancelCampaign` builds an issuer revocation. `withdrawGuardedCoin` spends a contributor's
own guard with an independent owner signature. Confirm actual outpoints after
a withdrawal or a competing settlement.

## Auction

```ts
import { buildAuctionBid, buildAuctionMaturity, closeAuction } from '@bsv/epic/advanced'

const history = { issuance, digest, raises: confirmedRaisesOldestFirst }
const bid = await buildAuctionBid(history, evidence, {
  deposit,
  price,
  receivePKH,
  refundPKH,
  fundingPKH,
  minerFee
})
```

`auctionOutputs(payload)` returns the four required issuance outputs.
`prepareAuctionFunding` creates the bidder's bounded one-input, one-output
funding transaction. Preserve the bidder's receive, refund and funding key
derivation records. The lot and pot unlocking scripts are public and complete
when `buildAuctionBid` returns. The bidder signs input 2 with
`ALL | FORKID`. A displaced bidder receives its full prior bid in output 0.
The evidence adapter confirms the original issuance and every actual raise,
checks live marker, lot, pot and funding outpoints, and independently approves
the 1Color lot and valuation. Retain all confirmed raise bodies. The history
has at most 32 raises.

At the eligible block height, publish the transaction from
`buildAuctionMaturity(history, evidence)`. Pass its confirmed, unspent result
to `closeAuction(history, evidence, permit)`. Recheck current lot and pot
after a race. The closing transaction needs no further seller or bidder signature.
An optional fee input requires the signing owner's explicit approval of its
entire donated value. Confirm the award, seller proceeds or no-sale return and
required topical admission before showing settlement.

## Whole-fill swaps

Construct `SwapEvidence` with `verifiedSwapEvidence`. Its first argument binds
the maker, taker, receiving mode and BRC-100 wallet (or its public-key interface).
Its second argument supplies a chain tracker, current outpoint status, source
ownership and lineage/admission checks, and prospective admission and fee
policy. The SDK validates receipt schemas, derives exact BRC-29 or BRC-207
custody keys, verifies input signatures, restricts change to same-asset taker
input locks and conserves each asset. `confirmedSwapParent(chainTracker)`
accepts a complete independently verifiable BEEF for each confirmed input.
A host that resolves omitted TXIDs from verified local knowledge can supply
an equivalent verified parent resolver.

1. Bind an authenticated `ready` response to the original attempt, identities,
   active issuance, terms and exclusive deadline. Keep these fields durable.
2. `buildSwapPlan` constructs the two designated outputs using the supplied
   unchanged receipts. The maker's two inputs are empty. Attach the taker's
   approved sources and change, and call `authorizeSwapFill` with the original
   reservation, source BEEFs, input signer and taker wallet. Persist the exact
   returned request before sending it. The size check serializes upper bounds
   for all enclosing swap messages, including final BEEF and a facilitated
   acknowledgement.
3. A direct maker uses `countersignSwapFill` or mounts `EpicSwapService` behind
   BRC-103/104 with `epicMiddleware`. The service serializes reservations and
   preserves the exact fill, final transaction and revisions in its
   `AttemptStore`. Its configured endpoint URL and identity must match the
   verified direct or signed delegated route. Supply an authenticated checkout
   origin for each scheme and a stable storage encryption key from the host.
4. For facilitated signing, the maker reads its authenticated `owner-next`
   and `owner-read` jobs. `signSwapOwnerJob` checks both commitments, the signed
   taker request, source and receipt bindings, and the original deadline. The
   maker persists the returned `owner-sign` body before transmitting it. The
   facilitator verifies both unlocking scripts and preserves the completed BEEF.
5. The host's `publishOrRecover` checks actual chain acceptance, each applicable
   asset topic, `tm_epic` and wallet custody. Consult the passed deadline at
   the instant of initial publication. If the method receives
   `allowPublication: false`, it may only observe existing effects. Persist
   and idempotently recover each component by final TXID. The returned
   `admitted` state permits facilitated delivery after Bitcoin and all asset
   admissions. Direct `accepted` additionally requires durable maker custody.
6. The taker calls `verifyCompletedSwap(retainedPartial, finalTransaction)`
   with verified parent transactions attached and checks acceptance and its own
   vout 0. A facilitated exchange queues the two original BRC-232 receipts
   separately. Only the maker's signed vout 1 acknowledgement advances payer
   status to accepted. Loss of the last reply, expiry and reorg all require
   reconciliation of those original bytes.

## Reproduce the checks

Run `pnpm --filter @bsv/epic test` from TS Stack. The covenant fixtures derive
from the [BRC-265 reference corpus at 5609468](https://github.com/bsv-blockchain/BRCs/tree/5609468df0f63f35c0f4e8d547326795849cd115/payments/media/epic).
The SDK compares serialized transactions and executes the inputs independently
in the Bitcoin Script interpreter.

Run `pnpm --filter @bsv/epic exec tsx --test test/advanced.regtest.ts` for
native mining. Preload the exact SV Node image using
`docker pull --platform linux/amd64 bitcoinsv/bitcoin-sv@sha256:d96fe4786a00e5fc10bc9e0e76a6006376f9472d4eb74d07e4c1e0d019493d33`.
The test creates a temporary network-isolated regtest node, mines private
wallet funds and resolves the actual mined outpoints. The image is run with
`--pull=never`. All keys and satoshis in these fixtures belong to the test.

## Wallet activity, release and reconciliation

`EpicAdvancedWallet` accepts an existing `EpicWalletClient`, a release policy
and an optional clock. Its `pledge`, `bid` and `fill` methods authorize and
sign with wallet-controlled BRC-43 keys. The application supplies the derivation
protocol, key ID and counterparty for the UTXO it selected. The SDK verifies the
derived public key against the actual input. The maker's marker signature
spends the payee identity itself. A direct maker must provide its authorized
identity signing facility. A derived BRC-43 child cannot spend that marker.

The policy's `approve` callback presents the exact reviewed terms before
signing. Its `live` callback checks source conflicts and current admission
immediately before signing or sending. Persist a fresh 32-byte attempt and
reuse it after interruption. `recover(code, attempt)` reads the original
signed artifact locally, including when certification has lapsed. Call
`release(code, attempt, send)` for external delivery. It records submission
before the side effect, rechecks certification, expiry and currentness, and
supplies the same signed bytes to an idempotent sender. The sender rechecks
the deadline immediately before starting network I/O. For bid transactions
submit the completed transaction to the chain and required topics. For a
pledge transmit the signed offer. For a fill send the authenticated endpoint
request. `observe` records independently verified effects against this signed
artifact. `client.history(code)` exposes approval, release, observed status,
TXIDs and applicable counterparty or facilitator details.

## Delegated identity decisions

A facilitator can use `PolicyDecisionRegistry` from `@bsv/epic/protocol`
with the actual service wallet, encrypted attempt store, scheme, chain and verified
branch. Call `expect(policy)` with the locally required policy and authenticated
subject for this attempt. Route authenticated BRC-104 decision messages to
`processBytes(peer, bytes)`. The registry compares the verifier, subject binding,
policy ID, audience and payment scope and verifies the BRC-3 signature before
returning the recorded receipt. An exact retry recovers the original receipt.
Call `allows(localPolicy)` at every payment action that depends on this check.
Require current certification and independent authorization for that payment.
The stored verdict contains the request and message commitments and the decision.
The facilitator receives the signed decision from the verifier.
