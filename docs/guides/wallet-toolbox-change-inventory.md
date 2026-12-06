---
id: wallet-toolbox-change-inventory
title: 'How wallet-toolbox manages change outputs: a reproducible simulation'
kind: guide
domain: wallet
version: '1.0.0'
last_updated: '2026-12-06'
last_verified: '2026-12-06'
review_cadence_days: 90
status: stable
tags: [wallet, change, utxo, simulation, bsv]
---

# How wallet-toolbox manages change outputs: a reproducible simulation

This page measures what the default `@bsv/wallet-toolbox` configuration already does when it funds a payment and creates change. The simulation calls the real `Wallet`, SQLite storage, and `createAction` funding allocator. It does not reimplement coin selection. A mock chain accepts every broadcast and mines a proof between steps, so outputs become confirmed and spendable. No mainnet transaction is created.

The generator and the numbers below live in `packages/wallet/wallet-toolbox/simulations/utxo-inventory/`.

## What the default code does

A new user gets a `default` basket with two stored targets (`StorageReaderWriter.ts` lines 203–214, constants in `managedChangePolicy.ts` lines 14–18):

| Setting                    |        Default | Role                                                                             |
| -------------------------- | -------------: | -------------------------------------------------------------------------------- |
| `numberOfDesiredUTXOs`     |            144 | How many healthy change outputs the basket is aiming for                         |
| `minimumDesiredUTXOValue`  | 5,000 satoshis | Preferred size of a healthy output                                               |
| `maxOutputsPerAction`      |              8 | Most change outputs one action may create                                        |
| `migrationInputsPerAction` |              4 | Most undersized outputs one action may sweep after it is already funded          |
| `pendingComparisonInputs`  |             16 | When a settled plan is larger than this, later plans are compared by exact bytes |

`createAction` passes those values into `generateChangeSdk` (`createAction.ts` lines 1266–1283). For an ordinary payment the call is:

- `changeInitialSatoshis` and `changeFirstSatoshis` are the basket minimum, 5,000 satoshis.
- `targetNetCount` is `numberOfDesiredUTXOs` minus the count of change outputs already at or above that minimum (`createAction.ts` lines 1303–1308 and 1273).
- `maxChangeOutputs` is 8 (`generateChange.ts` line 27). The same cap is documented there: a pool of 144 is filled over many transactions, not one fan-out.
- `surplusPoolShaping` is on. The planner does not add an input merely to manufacture more outputs. It only splits surplus that is already in the transaction after the payment and its fee are covered (`generateChange.ts` lines 205–229 and 686–691).
- Up to four undersized but fee-positive inputs can be migrated afterward (`generateChange.ts` lines 118–133).

Input choice is the canonical selector in `actionPlanning.ts` lines 7–27: an exact value if one was requested, otherwise the smallest output that covers the target, otherwise the largest output below the target. Parents are tried in order: confirmed, then confirmed plus unproven, then those plus sending.

Each change output gets a new BRC-29 key. `createAction.ts` lines 1747–1753 draw a derivation prefix and a derivation suffix, and `buildSignableTransaction.ts` lines 330–348 locks that output to the key derived from that pair. The toolbox has no switch that pays change back to a key it has already used.

The fee model is `sat/kb`. `Setup.createStorageKnex` sets the storage default to 100 satoshis per kilobyte (`Setup.ts` line 369). The fee for a planned transaction is `ceil(size / 1000 × satsPerKb)`. A change output below the dust floor, twice the fee of a one-input one-output spend, is folded into a larger output (`generateChange.ts` lines 341–352 and 93–101).

With one desired UTXO, `targetNetCount` is `1` minus the number of healthy outputs. Once one healthy output exists, the target is no longer positive, so surplus is not split. The wallet still derives a fresh key for that single change output.

## Three strategies, two toolbox configurations

| Essay case                           | What this page runs          | Toolbox settings                                                                                                                                             |
| ------------------------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. One change output                 | `conventional-single-change` | Real wallet. `numberOfDesiredUTXOs = 1`. Minimum stays 5,000. Cap stays 8.                                                                                   |
| 2. Fresh keys, no denomination split | `fresh-keys-single-change`   | The same run as case 1. The toolbox always uses a fresh BRC-29 change key, so "one change output" and "fresh keys, one change output" are one configuration. |
| 3. Adaptive inventory                | `default-inventory`          | Real wallet with the defaults above: 144, 5,000, and 8.                                                                                                      |

Reused change keys are 0 in every toolbox run. A separate baseline, labelled **not wallet-toolbox**, only counts a counterfactual: if those same change outputs had all paid one key, the number of reused outputs would be one less than the change-output count. That baseline does not select inputs or compute fees.

Merchant scripts in the timeline are stable (the café is one address). That reuse is part of the scripted payments. It is not the wallet's change key.

## Timeline

The reference rate is **1 BSV = 50 USD**, so **1 USD = 2,000,000 satoshis**. It is a fixed conversion for this page, not a market feed. The script covers 90 days. Amounts:

| Story              |                              USD |                                       Satoshis |
| ------------------ | -------------------------------: | ---------------------------------------------: |
| Paywalled article  |                              n/a |                   1–100, from a fixed sequence |
| Coffee             |                             3.50 |                                      7,000,000 |
| Beer               |                                6 |                                     12,000,000 |
| Groceries          | 80 (everyday) or 120 (few large) |                     160,000,000 or 240,000,000 |
| Rent               |             400, 1,000, or 1,200 |   800,000,000, 2,000,000,000, or 2,400,000,000 |
| One large purchase |                       250 or 800 |                   500,000,000 or 1,600,000,000 |
| Monthly salary     |             800, 2,000, or 2,200 | 1,600,000,000, 4,000,000,000, or 4,400,000,000 |
| Small incoming     |                       1, 2, or 5 |            2,000,000, 4,000,000, or 10,000,000 |

Mixes:

- **micropayment-heavy** — six articles most weeks, weekly coffee, monthly rent and salary, a few beers. 97 outgoing payments.
- **everyday** — the default mix below. Salary and rent each month, coffee several times a week, weekly groceries, beer and a small incoming every other week, articles twice a week, one larger purchase on day 45. 87 outgoing payments.
- **few-large** — salary, rent, and groceries each month, two coffees, two articles, one large purchase. 11 outgoing payments.

Fee rates are 1, 50, and 100 satoshis per kilobyte. **50 is the mid rate** in the charts. 100 is the storage default. Incoming value is a BRC-29 output funded by a mature mock coinbase and internalized with `internalizeAction`. The wallet's own payments go through `createAction`.

## Charts

Everyday mix, 50 sat/kB. Case 1 and case 2 are the `single-change` line. Case 3 is `default-inventory`.

![Spendable change outputs after each event. The single-change wallet stays near one output per incoming payment. The default inventory climbs through the first month and then levels off around 150.](../assets/diagrams/utxo-inventory/utxo-count-everyday-50.svg)

![Median, 90th percentile, and maximum of input satoshis divided by satoshis paid. The vertical scale is log10 because the single-change maximum is orders of magnitude above the median.](../assets/diagrams/utxo-inventory/ratio-everyday-50.svg)

![Wallet fees in satoshis. "create inventory" is the marginal fee of change outputs beyond the first. "spend" is the rest of the fee.](../assets/diagrams/utxo-inventory/fees-everyday-50.svg)

![Share of outgoing payments that spent more than one input.](../assets/diagrams/utxo-inventory/multi-input-everyday-50.svg)

The series behind the charts is `results/chart-data.json`.

## Results

Everyday mix at 50 sat/kB. Cases 1 and 2 share one toolbox run.

|                                                   | Case 1 and case 2: one change output | Case 3: default inventory |
| ------------------------------------------------- | -----------------------------------: | ------------------------: |
| Outgoing payments                                 |                                   87 |                        87 |
| Median input / paid                               |                            204.71426 |                  5.104382 |
| 90th percentile input / paid                      |                        108,096.72973 |                135.864865 |
| Maximum input / paid                              |                          249,124,997 |              1,669.333333 |
| Payments with more than one input                 |                                   0% |                     8.05% |
| Change outputs created                            |                                   87 |                       234 |
| Distinct change keys                              |                                   87 |                       234 |
| Reused change keys                                |                                    0 |                         0 |
| Total wallet fees (satoshis)                      |                                1,044 |                     1,345 |
| Marginal fee of extra change outputs              |                                    0 |                       252 |
| Remainder of the fee                              |                                1,044 |                     1,093 |
| Payments that created more than one change output |                                   0% |                    24.14% |
| Average transaction size (bytes)                  |                               225.51 |                    294.83 |
| Spendable change outputs at day 89                |                    10, all confirmed |        150, all confirmed |

The same mid fee for the other mixes:

| Mix                | Configuration     | Median input/paid |            p90 |                Max | Multi-input |  Fees | Extra-output fee | Final UTXOs | Share of payments with extra change |
| ------------------ | ----------------- | ----------------: | -------------: | -----------------: | ----------: | ----: | ---------------: | ----------: | ----------------------------------: |
| Micropayment-heavy | one change output |     34,416.137931 |     166,602.25 | 533,333,333.333333 |          0% | 1,164 |                0 |          16 |                                  0% |
| Micropayment-heavy | default inventory |         86.576271 |     344.928571 | 533,333,333.333333 |      11.34% | 1,481 |              240 |         145 |                              20.62% |
| Few large payments | one change output |          1.833333 | 909,090.909091 |         22,647,727 |          0% |   132 |                0 |           4 |                                  0% |
| Few large payments | default inventory |          1.833333 |     454.636364 |       2,462.670455 |      18.18% |   266 |              120 |          72 |                              90.91% |

At 1 sat/kB the `ceil(size / 1000 × rate)` rule often does not move when a few hundred extra bytes are added, so the marginal extra-output fee is 0 even while the default wallet is still creating several change outputs. At 100 sat/kB, the everyday totals are 2,001 satoshis with one change output and 2,610 satoshis with the default inventory, of which 503 satoshis are the marginal extra-output fee. Every fee rate is in `results/summary.json`.

Two payments from the everyday mix at 50 sat/kB show the shape behind the medians:

| Payment                        | One change output                                          | Default inventory                                           |
| ------------------------------ | ---------------------------------------------------------- | ----------------------------------------------------------- |
| First rent, 2,000,000,000 sats | 1 input of 4,000,000,000; 1 change output; fee 12; ratio 2 | 1 input of 4,000,000,000; 8 change outputs; fee 24; ratio 2 |
| First coffee, 7,000,000 sats   | 1 input of 1,999,999,988; ratio 285.714284                 | 1 input of 70,256,124; 8 change outputs; ratio 10.036589    |
| First 8-sat article            | 1 input of 1,992,999,976; ratio 249,124,997                | 1 input of 8,110; 1 change output; ratio 1,013.75           |

The one-change wallet keeps a single large output, so a later small payment spends that output. The default wallet has usually split surplus into several outputs by then, and the selector takes a smaller one. A large purchase can go the other way: on day 45 the default inventory spent 1,679,999,964 satoshis to pay 500,000,000 (ratio 3.36), while the one-change wallet spent 710,999,620 (ratio 1.421999). Splitting value does not make every later payment smaller.

## Rerun

From a checkout of this tree, with the repository's package manager and Node:

```bash
pnpm sim:utxo-inventory
```

The command runs the full matrix and rewrites:

- `packages/wallet/wallet-toolbox/simulations/utxo-inventory/results/summary.json`
- `packages/wallet/wallet-toolbox/simulations/utxo-inventory/results/manifest.json`
- `packages/wallet/wallet-toolbox/simulations/utxo-inventory/results/transactions.csv`
- `packages/wallet/wallet-toolbox/simulations/utxo-inventory/results/chart-data.json`
- `docs/assets/diagrams/utxo-inventory/*.svg`

Running it twice on an unchanged generator produces byte-identical files. These files were produced from commit `e93be969a307934f9ef325fd12985f8fc9f99459`. A commit that only records that identifier does not change the generator. Wallet randomness comes from a fixed `randomVals` stream, one block per action. The ordinary wallet test `utxo-inventory.sim.test.ts` runs the first four everyday events at 50 sat/kB so the harness still executes when the full matrix is not requested.

SHA-256 of the committed measurement files:

| File               | SHA-256                                                            |
| ------------------ | ------------------------------------------------------------------ |
| `summary.json`     | `aafb7f799cdc6d632e332130e28a84b484005a03ac9934f7b24995114674cef4` |
| `manifest.json`    | `b26f9094c9160fef2969fc7c115d3c6c28a7fa0d8fbd1fdb2d213ad6cc773b94` |
| `transactions.csv` | `008ef55052dfe0e12bb60c69dfe8986a76dc2a8bdde87ecefd15cb0da2b25bb5` |
| `chart-data.json`  | `e5f4f2f981f60bbcf02db9ab0065bb915e53ef85bae0819416ddf167f6bf50bc` |

## Limitations

- The chain is the toolbox mock chain. Broadcasts succeed and proofs are mined locally. Nothing is sent to a public BSV network, and the run does not include propagation delay or a reorg.
- `acceptDelayedBroadcast` is set false so each payment is broadcast before the next block. The default monitor would send the same transaction after a short wait. Input selection and change splitting are unchanged.
- Production draws `randomVals` from `Random()` when the caller does not supply them. This run supplies a fixed stream so the files match. The stream is new for every action, which is what keeps change keys distinct.
- Incoming payments use the same BRC-29 internalization pattern as the toolbox's mock-chain tests, including a sender identity equal to the receiving wallet. The satoshis are real managed change after internalization.
- Cases 1 and 2 are one configuration. The toolbox cannot be told to reuse a destination key. The single-key figure is a labelled count, not a second wallet.
- "Fee to create the inventory" is only the marginal `ceil` fee of change outputs after the first. It is not a separate setup transaction. At 1 sat/kB that margin is often zero. The rest of each fee is reported as the spend remainder, which still includes the bytes of the inputs and the payment output.
- The script is 90 days of fixed payments at 50 USD per BSV. It is not a recording of a person's wallet, and the rate does not move.
- One wallet pays at a time. The run does not exercise concurrent `createAction` reservations.
- The published wallet packages are not modified, and their versions are not bumped. This page and the simulation are repository measurement material.
