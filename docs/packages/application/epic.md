---
id: epic
title: '@bsv/epic'
kind: package
domain: application
npm: '@bsv/epic'
version: '0.1.1'
last_updated: '2026-12-16'
last_verified: '2026-12-16'
review_cadence_days: 30
repo: 'https://github.com/bsv-blockchain/ts-stack/tree/main/packages/application/epic'
status: experimental
tags: ['application', 'payments', 'wallet', 'overlays']
---

# @bsv/epic

The Everett Payment and Invoice Code SDK implements the ten reference profiles in [BRC-265](https://github.com/bsv-blockchain/BRCs/blob/master/payments/0265.md). Wallets can issue codes, persist basket references, resolve a registration through Output Knowledge and recover the same payment after an uncertain response. Checkout backends validate the selected terms and independently receive BSV or 1Color. The overlay components validate registrations and preserve intrinsic discovery.

Use `epic-unsafe:` in isolated development environments. Handling `epic:` or binary EPIC in production requires current TPNIL certification for the host product, exact build, role, profile and enabled modes. Installing the SDK grants no certification.

Start with the root codec module. Import wallet integration, authenticated transport, profile validators, covenant construction and server implementations through their documented subpaths. Node SQLite adapters have separate entry points. The caller selects its network history, authenticated services, wallets, certification trust and durable storage.

- [Package guide](https://github.com/bsv-blockchain/ts-stack/blob/main/packages/application/epic/README.md)
- [API reference](https://github.com/bsv-blockchain/ts-stack/blob/main/packages/application/epic/API.md)
- [Overlay service and wallet resolution](https://github.com/bsv-blockchain/ts-stack/blob/main/packages/application/epic/src/overlay/README.md)
- [Checkout receiver and recovery](https://github.com/bsv-blockchain/ts-stack/blob/main/packages/application/epic/src/server/RECEIVER.md)
