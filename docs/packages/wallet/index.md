---
id: wallet-domain
title: Wallet
kind: meta
domain: wallet
version: 'n/a'
last_updated: '2026-11-13'
last_verified: '2026-11-13'
review_cadence_days: 30
status: stable
tags: ['domain', 'wallet']
---

# Wallet Domain

Higher-layer packages for key management, balance tracking, transaction signing, token operations, and mobile wallet pairing. These packages provide persistent state, BRC-100 wallet implementation, and framework-agnostic permission systems.

The wallet domain builds on top of [@bsv/sdk](../sdk/bsv-sdk.md). If you only need transaction building without persistent state or key management, use the SDK directly. If you need full wallet functionality with storage, key derivation, background monitoring, or token support, use packages from this domain.

## Packages in this Domain

| Package                                                      | Purpose                                                                                                                            |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| [@bsv/wallet-toolbox](./wallet-toolbox.md)                   | Node BRC-100 wallet implementation with SQLite/MySQL storage, background monitoring, Shamir key sharing, and permission management |
| [@bsv/wallet-toolbox-client](./wallet-toolbox-client.md)     | Browser-safe wallet, IndexedDB, and remote storage distribution                                                                    |
| [@bsv/wallet-toolbox-mobile](./wallet-toolbox-mobile.md)     | React Native/mobile-safe wallet and remote storage distribution                                                                    |
| [@bsv/btms](./btms.md)                                       | UTXO-based token issuance, transfer, burning, and ownership proof validation                                                       |
| [@bsv/btms-permission-module](./btms-permission-module.md)   | Framework-agnostic BRC-98/99 permission hooks for BTMS token spending with custom UI callback                                      |
| [@bsv/ecpm-permission-module](./ecpm-permission-module.md)   | BRC-98 semantic module for applying and removing wallet-derived scalars from secp256k1 points                                      |
| [@bsv/color-permission-module](./color-permission-module.md) | BRC-207 module for holding, sending and receiving BRC-162 fungible tokens                                                          |
| [@bsv/rabin-permission-module](./rabin-permission-module.md) | BRC-98 semantic module for wallet-held Rabin keys and signatures that Bitcoin Script can verify                                    |
| [@bsv/sigma-permission-module](./sigma-permission-module.md) | BRC-98 semantic module for wallet-held Sigma-protocol proofs (Schnorr, DLEQ, OR) that Bitcoin Script can verify                    |
| [@bsv/wallet-relay](./wallet-relay.md)                       | Mobile-to-desktop wallet pairing via QR codes and encrypted WebSocket relay with React components                                  |

## Common Use Cases

### I'm building an app and need user signatures

Use [@bsv/wallet-toolbox](./wallet-toolbox.md) to create a full wallet with persistent storage and signing, or integrate with user-installed wallets via the BRC-100 interface.

### I'm building a web app that integrates with user wallets

Use [@bsv/wallet-toolbox](./wallet-toolbox.md) for local wallet, or [@bsv/wallet-relay](./wallet-relay.md) for mobile wallet pairing via QR code.

### I need to issue and manage tokens

Use [@bsv/btms](./btms.md) for token operations (issue, send, accept, burn). Integrate with [@bsv/wallet-toolbox](./wallet-toolbox.md) for wallet signing and [@bsv/btms-permission-module](./btms-permission-module.md) for permission control.

### I'm building a wallet application myself

Use [@bsv/wallet-toolbox](./wallet-toolbox.md) as reference implementation. It demonstrates BRC-100 compliance, storage abstraction, key management, and background monitoring patterns.

### I need mobile-to-desktop signing without downloading wallet software

Use [@bsv/wallet-relay](./wallet-relay.md) for QR pairing. Desktop shows QR, mobile scans, then mobile wallet signs and relays responses back encrypted.

### I want fine-grained permission control over token operations

Use [@bsv/btms-permission-module](./btms-permission-module.md) with your custom permission handler (modal, alert, web component, etc.).

### I need wallet-native point multiplication

Use [@bsv/ecpm-permission-module](./ecpm-permission-module.md) to install the
`p ecpm` scheme. It reuses `getPublicKey`, so applications can apply or remove
a BRC-42/43-derived scalar from a named point without extending the BRC-100
wallet interface or exposing the scalar.

### I need BRC-162 tokens in a wallet

Use [@bsv/color-permission-module](./color-permission-module.md) to install the
BRC-207 `color` scheme. Applications send, receive and list tokens through the
ordinary BRC-100 calls; the module selects, signs and verifies token outputs
against the asset overlays.

### I need signatures that a contract can verify over arbitrary data

Use [@bsv/rabin-permission-module](./rabin-permission-module.md) to install the
`p rabin` scheme. It reuses `encrypt`, so applications can obtain a
wallet-held Rabin public key and Rabin signatures (BRC-206) that Bitcoin Script
verifies with a few arithmetic opcodes, without holding the signing key.

### I need proofs that a contract can verify with a wallet-held key

Use [@bsv/sigma-permission-module](./sigma-permission-module.md) to install the
`p sigma` scheme. It reuses `encrypt`, so applications can obtain a statement
point and deterministic Schnorr, DLEQ and OR proofs that Bitcoin Script
verifies, without ever holding the secret scalar.

## Key Concepts

- **BRC-100 Wallet Interface** — Standard interface implemented by all wallet packages. Apps can work with any wallet (desktop, mobile, hardware) without code changes.
- **Action** — High-level transaction intent. App specifies outputs; wallet picks inputs internally for privacy and flexibility.
- **SignableTransaction** — Opaque reference to a created action. App requests wallet to sign this reference; wallet handles ECDSA signing.
- **Storage Backend** — Pluggable abstraction layer. Same wallet code works with SQLite (Node.js), IndexedDB (browser), or remote HTTPS server.
- **Key Derivation** — BRC-42/43 hierarchical key generation. Each protocol can request keys from wallet without exposing root key.
- **Monitor** — Background daemon that polls blockchain for transaction confirmations, acquires merkle proofs, and rebroadcasts stalled transactions.
- **BTMS Token** — UTXO-based token identified by canonical asset ID (`{txid}.{vout}`). Each token is a separate on-chain output with metadata.
- **Ownership Proof** — Cryptographic proof of token ownership without revealing private key. Used for collateral, escrow, access control.
- **Relay Session** — Encrypted tunnel between desktop and mobile wallet. QR encodes relay URL + session ID; mobile scans and establishes WebSocket connection.
- **Permission Module** — BRC-98/99 hooks that intercept special operations (token spend, burn) and prompt user via custom callback.
- **Semantic Permission Module** — A BRC-98 module that owns a P-scheme's meaning and returns a conforming result without requiring the underlying BRC-100 method to retain its ordinary behavior.

## Architecture Overview

![Wallet domain architecture: btms, btms-permission-module and wallet-relay sit on top of wallet-toolbox, which itself contains storage, services, key management, and permissions modules — all building on @bsv/sdk for cryptography and transactions](../../assets/diagrams/wallet-architecture.svg)

## Storage & Platform Support

| Package                     | Node.js       | Browser           | Mobile                   |
| --------------------------- | ------------- | ----------------- | ------------------------ |
| **wallet-toolbox**          | SQLite, MySQL | —                 | —                        |
| **wallet-toolbox-client**   | Build tooling | IndexedDB, Remote | Hybrid/WebView dependent |
| **wallet-toolbox-mobile**   | Build tooling | —                 | Remote                   |
| **btms**                    | ✓             | ✓                 | ✓                        |
| **btms-permission-module**  | ✓             | ✓                 | ✓                        |
| **ecpm-permission-module**  | ✓             | ✓                 | Host-dependent           |
| **color-permission-module** | ✓             | ✓                 | Host-dependent           |
| **rabin-permission-module** | ✓             | ✓                 | Host-dependent           |
| **sigma-permission-module** | ✓             | ✓                 | Host-dependent           |
| **wallet-relay**            | Server        | React components  | Supported via relay      |

## When to Use Each Package

### Wallet Toolbox

- You're building a wallet application
- You need persistent transaction history and UTXO state
- You want BRC-100 compliance
- You need key derivation for multiple protocols
- You want background transaction monitoring
- You need different storage for different platforms

### BTMS

- You're building token issuance/transfer system
- You need UTXO-based tokens with on-chain metadata
- You want automated PushDrop encoding/decoding
- You need ownership proofs for collateral/escrow

### BTMS Permission Module

- You want user approval for token operations
- You need framework-agnostic permission callbacks
- You're building a wallet with permission control
- You want custom UI for permission prompts

### Wallet Relay

- You're building a web app needing mobile signatures
- You want QR-based pairing (no software download)
- You need encrypted communication over untrusted networks
- You want stateless session management

### NOT for these

- Don't use wallet packages if you only need transaction building — use [@bsv/sdk](../sdk/bsv-sdk.md) directly
- Don't use wallet-toolbox if you only need BRC-100 interface types — import from SDK instead

## Backup and recovery

Wallet recovery needs both key material and records/derivation metadata.
Browser storage, remote replication and key-manager snapshots each cover only
part of that requirement. Use the [recovery guide](../../guides/wallet-backup-recovery.md),
[BRC-38/39 API guide](../../guides/wallet-data-portability.md) and
[recovery drill](../../guides/wallet-recovery-drill.md) before shipping a wallet.

## Next Steps

- **[@bsv/wallet-toolbox](./wallet-toolbox.md)** — Full wallet implementation
- **[@bsv/wallet-toolbox-client](./wallet-toolbox-client.md)** — Browser distribution
- **[@bsv/wallet-toolbox-mobile](./wallet-toolbox-mobile.md)** — Mobile distribution
- **[@bsv/btms](./btms.md)** — Token protocol
- **[@bsv/wallet-relay](./wallet-relay.md)** — Mobile pairing
- **[@bsv/btms-permission-module](./btms-permission-module.md)** — Token permissions
- **[SDK Domain](../sdk/index.md)** — Cryptography and transactions
