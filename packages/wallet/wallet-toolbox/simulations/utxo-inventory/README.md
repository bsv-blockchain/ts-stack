# Change-output inventory simulation

This folder runs the real `@bsv/wallet-toolbox` wallet, SQLite storage, and `createAction` funding allocator. A mock chain accepts broadcasts and mines proofs so outputs become confirmed between steps. Nothing here spends mainnet coins or changes wallet behaviour.

From the repository root:

```bash
pnpm sim:utxo-inventory
```

The command writes:

- `packages/wallet/wallet-toolbox/simulations/utxo-inventory/results/summary.json`
- `packages/wallet/wallet-toolbox/simulations/utxo-inventory/results/manifest.json`
- `packages/wallet/wallet-toolbox/simulations/utxo-inventory/results/transactions.csv`
- `packages/wallet/wallet-toolbox/simulations/utxo-inventory/results/chart-data.json`
- `docs/assets/diagrams/utxo-inventory/*.svg`

A second run on an unchanged tree rewrites those files byte for byte. Randomness inside the wallet is supplied from a fixed `randomVals` stream. The public docs page is [How wallet-toolbox manages change outputs](../../../../../docs/guides/wallet-toolbox-change-inventory.md).

`utxo-inventory.sim.test.ts` runs a four-event slice in ordinary wallet tests so the harness cannot rot. Set `UTXO_INVENTORY_PROFILE=full` only for the measurement command above.
