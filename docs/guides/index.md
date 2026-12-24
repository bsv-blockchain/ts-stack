---
id: guides-overview
title: 'Guides'
kind: meta
version: '1.0.0'
last_updated: '2026-10-02'
last_verified: '2026-10-02'
review_cadence_days: 30
status: stable
tags: [guides, tutorials, how-to]
---

# Guides

Comprehensive step-by-step walkthroughs for building production applications
with the ts-stack. Guides use current public APIs, runnable examples, and
explicit operational assumptions.

## Wallet recovery learning path

1. [Wallet backup and recovery](wallet-backup-recovery.md): inventory keys, data,
   product state and independent recovery access.
2. [BRC-38/39 wallet data portability](wallet-data-portability.md): implement
   encrypted exports, preview and explicit restore/merge using current APIs.
3. [Recovery drill and acceptance checklist](wallet-recovery-drill.md): prove
   clean-device/provider-loss recovery and document limits.
4. [AI-agent implementation brief](wallet-recovery-agent-brief.md): give a coding
   agent the source map, constraints and acceptance criteria.

## Wallet change outputs

[How wallet-toolbox manages change outputs](./wallet-toolbox-change-inventory.md)
runs the default wallet, storage, and funding allocator over scripted BSV payments
and records input size, fees, keys, and UTXO count.

## Available Guides

### 1. [Build a Wallet-Aware App](./wallet-aware-app.md)

Create a TypeScript application that integrates BRC-100 wallets for transaction creation, signing, and broadcasting. Learn wallet initialization, UTXO management, transaction monitoring, and SDK integration.

**Time:** ~20 minutes | **Level:** Intermediate

### 2. [Run an Overlay Node](./run-overlay-node.md)

Deploy a production-ready overlay service that indexes and queries PushDrop data. Configure topic managers, set up MongoDB storage, enable GASP sync, and advertise via SHIP/SLAP for peer discovery.

**Time:** ~30 minutes | **Level:** Intermediate

### 3. [Peer-to-Peer Messaging](./peer-to-peer-messaging.md)

Build authenticated, encrypted messaging between peers using BRC-103 mutual authentication. Choose between store-and-forward HTTP (MessageBox) or real-time WebSocket (Authsocket) transport.

**Time:** ~25 minutes | **Level:** Intermediate

### 4. [HTTP 402 Payment Gating](./http-402-payments.md)

Monetize your API with Bitcoin SV micropayments using HTTP 402 Payment Required. Build a payment-gated Express server and an auto-paying client that transparently handles payment challenges.

**Time:** ~25 minutes | **Level:** Intermediate

### 5. [Compiled Package Boundary Examples](./compiled-package-examples.md)

See how SDK, identity, messaging, middleware, Overlay, wallet, network, and
WASM packages compose in strict TypeScript. CI compiles these examples against
the exact packed workspace artifacts.

**Time:** ~10 minutes | **Level:** Intermediate

### 6. [Build Production CHIRP and LCH Applications](./chirp-lch-production.md)

Publish large verified ciphertext, license it, pay independently operated
rights controllers, recover safely after transaction creation, and deploy the
creator, issuer, Payee, wallet, evidence, Delivery, and storage roles.

**Time:** ~45 minutes | **Level:** Advanced

### 7. [BRC-118 Authenticated Multipart Payments](./brc118-payments.md)

Carry larger BRC-105 payments with exact-byte authentication, bounded parsing,
receiver-first negotiation and preparation before broadcast.

**Time:** ~25 minutes | **Level:** Advanced

### 8. [Understand and Contribute Registry Metadata](./registry-metadata.md)

Document protocols through the BRC process, request accurate optional descriptions,
and keep registry stewardship separate from wallet permissions. Includes exact
lookup identities, publisher choice, updates and wallet fallback expectations.

**Level:** Beginner to Intermediate

### 8. [Durable Progressive and Live Lookup](./durable-live-lookup.md)

Compose the experimental durable lookup provider, query policies and optional
Overlay Express adapter, including recovery, authorization and retention boundaries.

**Level:** Advanced | **Status:** Unpublished implementation candidate

## Recommended Learning Path

1. Start with **Wallet-Aware App** if you're new to wallets and transactions
2. Learn **P2P Messaging** to understand identity and authentication
3. Explore **Overlay Node** for understanding data indexing and discovery
4. Master **HTTP 402 Payments** to monetize your services
5. Use **Production CHIRP and LCH Applications** for large licensed media,
   multilateral settlement, and resilient content delivery

## Quick Links

**New to ts-stack?** Start with [Get Started](../get-started/).

**Need a spec?** Check [Specifications](../specs/).

**Looking for a package?** Browse [Packages](../packages/).

**Want to implement a protocol?** See [Conformance Testing](../conformance/).

**Looking for infrastructure examples?** Check [Infrastructure Components](../infrastructure/).

## Resumable wallet synchronization

[Sync reliability and proof recovery](wallet-sync-reliability.md) describes the
Toolbox 2.14 candidate API, cancellation, atomic checkpoints, foreground fairness,
proof recovery, benchmark scope and the next coherent-snapshot milestone.

### [Authenticated Non-Final Proposals](./non-final-proposals.md)

Compose the signed policy, durable journal, retained admission and native response
disclosure layers behind explicitly selected BRC-194 endpoints.

## Identity, DIDs and credentials

- [Unified integration and implementer guidance](identity-did-vc.md)
- [Breaking API and service migration](identity-did-vc-migration.md)

## Private acquisition and recovery

- [Purchase commitments and public child keys](./revenue-listing-commitments.md):
  calculate the stable purchase identity, bind historical signed release and
  independently assess current aliases under the optional reference domain.
- [Authenticated seller acquisition and recovery](./private-acquisition-recovery.md):
  compose durable obligations, wallet credits, disclosure and the optional host.
- [Explicit paid lookup clients and protected workflow state](./paid-lookup-client.md):
  retain original requests, use finite selected-host payment/recovery calls,
  encrypt durable control state and guard new wallet signing after delays.

### Immutable protected operation objects

[Retain original requests, contracts and results](./protected-operation-objects.md)
with explicit native/browser custody, complete logical capacity reservations,
immutable first bytes and recovery through the original operation.

### [Durable Private Lookup Buyer](./durable-private-lookup-buyer.md)

Compose original capability and request custody, an explicitly authorized durable
wallet action, unpaid recovery, immutable delivered results and independent current
material validation. Includes the complete native buyer/seller HTTP example and
its qualification limits.

### [LCH Overlay Acquisition](./lch-overlay-acquisition.md)

Bind original signed consent, finite role authority, concrete compensation,
independent funding and recipient-bound keys to a protected retained entitlement.
Covers the optional paid domain, native recovery and authenticated offline playback.

- [Recipient-authorized private lookup context](./private-publication-lookup-context.md)
