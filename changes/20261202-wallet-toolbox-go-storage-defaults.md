---
release:
  '@bsv/wallet-toolbox': major
---

The default remote storage of Setup.createWalletClientNoEnv, Setup.createWalletClient, SetupClient.createWalletClientNoEnv and SetupClient.createWalletClient now points at BSVA's Go wallet storage servers, one per chain: https://go-wallet-us-1.bsvblockchain.tech for 'main', https://go-wallet-testnet-us-1.bsvblockchain.tech for 'test', https://go-wallet-ttn-us-1.bsvblockchain.tech for 'ttn' and https://go-wallet-tstn-us-1.bsvblockchain.tech for 'tstn'. Previously 'main' defaulted to https://storage.babbage.systems and every other chain to https://staging-storage.babbage.systems. That server now runs on Teratestnet, so a testnet wallet built with the default stored its actions against Teratestnet headers and internalizeAction rejected valid testnet payments as invalid AtomicBEEF; BSVA is also moving its wallet infrastructure from the TypeScript to the Go storage server. Chains without a default ('stn', 'regtest', 'mock') throw WERR_INVALID_PARAMETER when storageUrl or endpointUrl is omitted. An explicit URL is used unchanged for every chain.

A Wallet now refuses storage on another chain. When any storage managed by its WalletStorageManager (remote or local, set up by Setup, SetupClient or by hand) reports a chain other than the wallet's, makeAvailable, addWalletStorageProvider or the Wallet constructor throws WERR_NETWORK_CHAIN naming both chains and the storage, before a user is registered on that storage.

## Migration

A wallet that relied on the old default keeps its data on the old server; with the new default it opens an empty wallet on the Go server. To keep using the old server, pass its URL explicitly: storageUrl for createWalletClientNoEnv, endpointUrl for createWalletClient. Use https://storage.babbage.systems for 'main' and https://staging-storage.babbage.systems for 'ttn'. A 'test' wallet that used the old default was on https://staging-storage.babbage.systems, which now runs on Teratestnet; the chain check refuses that server for a 'test' wallet, which now starts on the Go testnet storage. Callers that already pass storageUrl or endpointUrl for a server on the wallet's chain need no change. Code that combined a wallet with storage on another chain now gets WERR_NETWORK_CHAIN and must use storage on the wallet's chain.
