# 4.1.2 unpublished patch candidate

- `Script.toASM` includes a top-level `OP_RETURN` and prints ordinary suffix
  instructions in the usual ASM. If that notation would change any suffix bytes,
  the entire suffix prints as one final `0x<hex>` token immediately after
  `OP_RETURN`. `Script.fromASM` restores that suffix byte for byte. Existing
  ASM input, including explicit `OP_PUSHDATA*` operands, retains its encoding.

# 4.1.1

- A non-array tag container raises TypeError (an Error subclass) with the existing
  diagnostic; valid tag arrays and other validation errors are unchanged.
- Remove the fixed GlobalKVStore tag-count cap from creation, tag-filter queries
  and signed-token decoding. Larger tag arrays retain every entry.
- Validate the freshly signed token before requesting a funded wallet action,
  retaining token-byte-bound refusal before any spend.
- Retain unique, non-empty strings, the 256-byte UTF-8 per-tag bound, signed-token
  field/payload bounds and signature/controller checks. Wallet tags/labels are unchanged.
- Pair client/overlay SDK4.1.1 with Overlay Topics2.0.4; existing stored token bytes
  and records need no migration. Older validators may still reject larger tag sets.

# 4.1.0 unpublished integration candidate

Combines current main (including SDK 4.0.1 hotfix compatibility) with PR #569. Retains the published numeric wallet wire format, additive payment transport and archive/primary-handoff APIs. Publication is a separate release action.

# CHANGELOG for `@bsv/sdk`

All notable changes to this project will be documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec2.0.0.html).

## Legacy certificate compatibility (4.0.0 candidate)

- Restore existing certificate listing, discovery, proof, relinquishment, signature
  verification and BRC-103 requests for canonical Base64 types of 1–128 bytes.
  New signing and both acquisition protocols still require exactly 32 bytes.
- Add an opt-in binary substrate profile with sentinel type slots and phantom
  certificate metadata; original signed objects and ordinary encodings remain
  unchanged. Binary HTTP includes a dedicated internal capability endpoint and
  explicit missing-route probe fallback; wallet routers must register the new
  transport route. Both adapters must upgrade for legacy binary use. No new BRC-100
  app API or storage schema/RPC is required; strict remote relinquishment servers
  must upgrade their SDK reference validator.
- Historical note: SDK 2.8.0 began rejecting non-32-byte types accepted by earlier
  signing/JSON paths. Those types never reliably round-tripped through the old
  fixed-width binary parser. This profile restores their use without reissuance.

### Revenue profile spend construction

Revenue listing profile witness estimates use the existing Script encoder for
push prefixes and retain their exact conservative activation and active bounds
(39,110 and 6,542 bytes). Internal funded snapshots receive an explicit header
choice. Public construction defaults, signatures, transaction bytes and ABI
remain compatible; no consumer migration is required.

### Fresh purchase and release ownership companions

Add seven opt-in purchase response, commitment, POTATOES and release-evidence
companions. Original public entry points, signature/request binding, refusals,
encodings and limits remain compatible; every invocation validates fresh input.
No migration is required. Hosted qualification remains separate.

The explicit server purchase companions use lazy fixed-grammar metadata after
complete fresh input ownership. Ordinary standalone schema validation, portable
parsers, all field/domain checks and custom callbacks retain their behavior.
No input or verdict is cached; no wire, storage, default or root-export migration
is introduced. Complete hosted qualification remains required.

`validateOutputByteEncoding(value, maximumBytes)` returns the current canonical
standard Base64 string after validating its alphabet, framing, padding bits and
exact decoded-size bound. It avoids constructing a decoded array when a caller
only needs the encoded representation. Defaults, limit predicates and refusal
order match `decodeOutputBytes`; decoding retains its existing implementation.
The private fixed owned-record schema selects this validator only after fresh
complete parent ownership. Ordinary byte callbacks and portable parser paths
remain unchanged. This establishes representation only; endpoint schema,
transaction validity, signature, custody and current authorization still need
independent checks. No input or validation verdict is retained. The helper is an
additive SDK export and requires no wire or stored-data migration. Hosted
runtime and mutation qualification remain required; static checks establish no
performance improvement.

### Fresh authentication byte ownership

Authentication byte ownership captures each external array element through its own data descriptor once. Shape validation then checks values in the private arrays produced by the completed bounded snapshot traversal. Sparse arrays, accessors, invalid byte values and all size, depth and node limits retain their existing refusals. Every operation constructs fresh owned data; no caller input or validation verdict is cached. Public declarations, wire bytes, signature and session checks, errors and defaults are unchanged. No consumer migration is required. Complete composed qualification remains required; this implementation change alone establishes no performance improvement.

### Authenticated transport failure evidence

Authenticated fetch network failures now preserve the original thrown value as
the wrapper's optional `Error.cause` when the value is not a same-realm Error.
This retains cross-realm native error evidence while preserving existing
messages, Error names, stack behavior and request dispatch counts. No automatic
replay, payment authorization, wire change or consumer migration is introduced.

## Table of Contents

- [Unreleased](#unreleased)
- [2.1.4 - 2026-05-26](#214---2026-05-26)
- [2.1.3 - 2026-05-23](#213---2026-05-23)
- [2.1.2 - 2026-05-20](#212---2026-05-20)
- [2.1.1 - 2026-05-17](#211---2026-05-17)
- [2.1.0 - 2026-05-04](#210---2026-05-04)
  - ts-stack hereon
- [2.0.14 - 2026-04-22](#2014---2026-04-22)
- [2.0.13 - 2026-03-19](#2013---2026-03-19)
- [2.0.10 - 2026-03-17](#2010---2026-03-17)
- [2.0.9 - 2026-03-16](#209---2026-03-16)
- [2.0.8 - 2026-03-16](#208---2026-03-16)
- [2.0.7 - 2026-03-10](#207---2026-03-10)
- [2.0.6 - 2026-03-07](#206---2026-03-07)
- [2.0.5 - 2026-02-27](#205---2026-02-27)
- [2.0.4 - 2026-02-17](#204---2026-02-17)
- [2.0.3 - 2026-02-12](#203---2026-02-12)
- [2.0.2 - 2026-02-09](#202---2026-02-09)
- [2.0.1 - 2026-02-04](#201---2026-02-04)
- [2.0.0 - 2026-02-04](#200---2026-02-04)
- [1.10.4 - 2026-02-04](#1104---2026-02-04)
- [1.10.3 - 2026-01-26](#1103---2026-01-26)
- [1.10.2 - 2026-01-21](#1102---2026-01-21)
- [1.10.1 - 2026-01-08](#1101---2026-01-08)
  - TOB Security Review
- [1.9.31 - 2025-12-29](#1931---2025-12-29)
- [1.9.30 - 2025-12-18](#1930---2025-12-18)
- [1.9.29 - 2025-12-12](#1929---2025-12-12)
- [1.9.28 - 2025-12-11](#1928---2025-12-11)
- [1.9.27 - 2025-12-11](#1927---2025-12-11)
- [1.9.26 - 2025-12-10](#1926---2025-12-10)
- [1.9.25 - 2025-12-09](#1925---2025-12-09)
- [1.9.24 - 2025-12-09](#1924---2025-12-09)
- [1.9.23 - 2025-12-08](#1923---2025-12-08)
- [1.9.22 - 2025-12-05](#1922---2025-12-04)
- [1.9.21 - 2025-12-04](#1921---2025-12-04)
- [1.9.20 - 2025-12-02](#1920---2025-12-02)
- [1.9.19 - 2025-12-02](#1919---2025-12-02)
- [1.9.18 - 2025-12-02](#1918---2025-12-02)
- [1.9.17 - 2025-12-01](#1917---2025-12-01)
- [1.9.16 - 2025-12-01](#1916---2025-12-02)
- [1.9.15 - 2025-12-01](#1915---2025-12-01)
- [1.9.14 - 2025-12-01](#1914---2025-12-01)
- [1.9.13 - 2025-12-01](#1913---2025-12-01)
- [1.9.12 - 2025-12-01](#1912---2025-12-01)
- [1.9.11 - 2025-11-24](#1911---2025-11-24)
- [1.9.10 - 2025-11-17](#1910---2025-11-17)
- [1.9.9 - 2025-11-15](#199---2025-11-15)
- [1.9.8 - 2025-11-15](#198---2025-11-15)
- [1.9.7 - 2025-11-14](#197---2025-11-14)
- [1.9.6 - 2025-11-13](#196---2025-11-13)
- [1.9.5 - 2025-11-13](#195---2025-11-13)
- [1.9.3 - 2025-11-11](#193---2025-11-11)
- [1.9.2 - 2025-11-11](#192---2025-11-11)
- [1.9.1 - 2025-11-10](#191---2025-11-10)
- [1.9.0 - 2025-11-09](#190---2025-11-09)
- [1.8.13 - 2025-11-06](#1813---2025-11-06)
- [1.8.12 - 2025-11-06](#1812---2025-11-06)
- [1.8.11 - 2025-10-30](#1811---2025-10-30)
- [1.8.10 - 2025-10-28](#1810---2025-10-28)
- [1.8.9 - 2025-10-27](#189---2025-10-27)
- [1.8.8 - 2025-10-22](#188---2025-10-22)
- [1.8.7 - 2025-10-22](#187---2025-10-22)
- [1.8.5 - 2025-10-21](#185---2025-10-21)
- [1.8.4 - 2025-10-20](#184---2025-10-20)
- [1.8.3 - 2025-10-16](#183---2025-10-16)
- [1.8.2 - 2025-10-03](#182---2025-10-03)
- [1.8.1 - 2025-10-02](#181---2025-10-02)
- [1.8.0 - 2025-10-02](#180---2025-10-02)
- [1.7.8 - 2025-10-02](#178---2025-10-02)
- [1.7.6 - 2025-09-09](#176---2025-09-08)
- [1.7.5 - 2025-09-08](#175---2025-09-08)
- [1.7.4 - 2025-09-08](#174---2025-09-08)
- [1.7.3 - 2025-09-05](#173---2025-09-05)
- [1.7.2 - 2025-09-05](#172---2025-09-05)
- [1.7.1 - 2025-09-03](#171---2025-09-03)
- [1.7.0 - 2025-09-03](#170---2025-09-03)
- [1.6.26 - 2025-09-02](#1626---2025-09-02)
- [1.6.25 - 2025-09-02](#1625---2025-09-02)
- [1.6.24 - 2025-08-19](#1624---2025-08-19)
- [1.6.20 - 2025-07-22](#1620---2025-07-22)
- [1.6.19 - 2025-07-21](#1619---2025-07-21)
- [1.6.18 - 2025-07-20](#1618---2025-07-20)
- [1.6.17 - 2025-07-18](#1617---2025-07-18)
- [1.6.16 - 2025-07-17](#1616---2025-07-17)
- [1.6.14 - 2025-07-17](#1614---2025-07-17)
- [1.6.13 - 2025-07-17](#1613---2025-07-17)
- [1.6.12 - 2025-07-08](#1612---2025-07-08)
- [1.6.11 - 2025-07-05](#1611---2025-07-05)
- [1.6.10 - 2025-07-02](#1610---2025-07-02)
- [1.6.9 - 2025-07-02](#169---2025-07-02)
- [1.6.8 - 2025-06-26](#168---2025-06-26)
- [1.6.7 - 2025-06-25](#167---2025-06-25)
- [1.6.6 - 2025-06-25](#166---2025-06-25)
- [1.6.5 - 2025-06-21](#165---2025-06-21)
- [1.6.4 - 2025-06-20](#164---2025-06-20)
- [1.6.3 - 2025-06-20](#163---2025-06-20)
- [1.6.2 - 2025-06-18](#162---2025-06-18)
- [1.6.1 - 2025-06-16](#161---2025-06-16)
- [1.6.0 - 2025-05-29](#160---2025-05-29)
- [1.5.3 - 2025-05-29](#153---2025-05-29)
- [1.5.1 - 2025-05-13](#151---2025-05-13)
- [1.5.0 - 2025-05-09](#150---2025-05-09)
  - Hereon compatible with Metanet Mobile v0.0.1
- [1.4.23 - 2025-04-29](#1423---2025-04-29)
- [1.4.22 - 2025-04-27](#1422---2025-04-27)
- [1.4.21 - 2025-04-13](#1421---2025-04-17)
- [1.4.20 - 2025-04-23](#1420---2025-04-23)
- [1.4.19 - 2025-04-09](#1419---2025-04-09)
- [1.4.18 - 2025-04-02](#1418---2025-04-02)
- [1.4.17 - 2025-04-01](#1417---2025-04-01)
- [1.4.16 - 2025-04-01](#1416---2025-04-01)
- [1.4.15 - 2025-03-31](#1415---2025-03-31)
- [1.4.14 - 2025-03-31](#1414---2025-03-31)
- [1.4.13 - 2025-03-30](#1413---2025-03-30)
- [1.4.12 - 2025-03-28](#1412---2025-03-28)
- [1.4.11 - 2025-03-25](#1411---2025-03-25)
- [1.4.10 - 2025-03-24](#1410---2025-03-24)
- [1.4.8 - 2025-03-17](#148---2025-03-17)
- [1.4.7 - 2025-03-17](#147---2025-03-17)
- [1.4.6 - 2025-03-15](#146---2025-03-15)
- [1.4.5 - 2025-03-15](#145---2025-03-15)
- [1.4.4 - 2025-03-15](#144---2025-03-15)
- [1.4.3 - 2025-03-14](#143---2025-03-14)
- [1.4.2 - 2025-03-13](#142---2025-03-13)
- [1.4.1 - 2025-03-12](#141---2025-03-12)
- [1.4.0 - 2025-03-10](#140---2025-03-7)
  - Scope increase to include Identity, Storage, and Message Box client functionality
- [1.3.36 - 2025-03-07](#1336---2025-03-7)
- [1.3.35 - 2025-03-07](#1335---2025-03-7)
- [1.3.34 - 2025-03-06](#1334---2025-03-6)
- [1.3.33 - 2025-03-06](#1333---2025-03-6)
- [1.3.32 - 2025-03-06](#1332---2025-03-6)
- [1.3.30 - 2025-03-05](#1330---2025-03-5)
- [1.3.29 - 2025-03-05](#1329---2025-03-5)
- [1.3.28 - 2025-02-28](#1328---2025-02-28)
- [1.3.27 - 2025-02-28](#1327---2025-02-28)
- [1.3.26 - 2025-02-28](#1326---2025-02-28)
- [1.3.25 - 2025-02-27](#1325---2025-02-27)
- [1.3.24 - 2025-02-22](#1324---2025-02-22)
- [1.3.23 - 2025-02-21](#1323---2025-02-21)
- [1.3.22 - 2025-02-19](#1322---2025-02-19)
- [1.3.21 - 2025-02-17](#1321---2025-02-17)
- [1.3.20- 2025-02-11](#1320---2025-02-17)
- [1.3.19 - 2025-02-16](#1319---2025-02-16)
- [1.3.18 - 2025-02-12](#1318---2025-02-12)
- [1.3.17- 2025-02-11](#1317---2025-02-11)
- [1.3.15- 2025-02-07](#1315---2025-02-07)
- [1.3.14- 2025-02-07](#1314---2025-02-07)
- [1.3.12 - 2025-01-29](#139---2025-01-29)
- [1.3.11 - 2025-01-28](#139---2025-01-28)
- [1.3.10 - 2025-01-27](#139---2025-01-27)
- [1.3.9 - 2025-01-23](#139---2025-01-23)
- [1.3.8 - 2025-01-20](#138---2025-01-20)
- [1.3.7 - 2025-01-18](#137---2025-01-18)
- [1.3.6 - 2025-01-17](#136---2025-01-17)
- [1.3.4 - 2025-01-17](#134---2025-01-17)
- [1.3.3 - 2025-01-13](#133---2025-01-13)
- [1.3.2 - 2025-01-13](#132---2025-01-13)
- [1.3.1 - 2025-01-13](#131---2025-01-13)
- [1.3.0 - 2025-01-11](#130---2025-01-11)
  - Scope increase to include [auth](./src/auth/) Mutual Authentication and Monetization Framework
- [1.2.22 - 2025-01-06](#1222---2025-01-06)
- [1.2.21 - 2025-01-03](#1221---2025-01-03)
- [1.2.19 - 2024-12-19](#1219---2024-12-19)
- [1.2.18 - 2024-12-19](#1218---2024-12-19)
- [1.2.17 - 2024-12-18](#1217---2024-12-18)
- [1.2.15 - 2024-12-16](#1215---2024-12-16)
- [1.2.14 - 2024-12-14](#1214---2024-12-14)
- [1.2.13 - 2024-12-13](#1213---2024-12-13)
- [1.2.12 - 2024-12-12](#1212---2024-12-12)
- [1.2.11 - 2024-12-10](#1211---2024-12-10)
- [1.2.10 - 2024-12-10](#1210---2024-12-10)
- [1.2.9 - 2024-12-06](#129---2024-12-06)
- [1.2.8 - 2024-12-02](#128---2024-12-02)
- [1.2.7 - 2024-12-02](#127---2024-12-02)
- [1.2.6 - 2024-11-30](#126---2024-11-30)
- [1.2.5 - 2024-11-30](#125---2024-11-30)
- [1.2.4 - 2024-11-29](#124---2024-11-29)
- [1.2.3 - 2024-11-26](#123---2024-11-26)
- [1.2.2 - 2024-11-26](#122---2024-11-26)
- [1.2.1 - 2024-11-25](#121---2024-11-25)
- [1.2.0 - 2024-11-25](#120---2024-11-25)
  - Scope increase to include [wallet](./src/wallet/) and [overlay-tools](./src/overlay-tools/)
- [1.1.33 - 2024-11-22](#1133---2024-11-22)
- [1.1.32 - 2024-11-22](#1132---2024-11-22)
- [1.1.30 - 2024-11-02](#1130---2024-11-02)
- [1.1.29 - 2024-10-23](#1129---2024-10-23)
- [1.1.28 - 2024-10-23](#1128---2024-10-23)
- [1.1.26 - 2024-10-22](#1126---2024-10-22)
- [1.1.25 - 2024-10-21](#1125---2024-10-21)
- [1.1.24 - 2024-10-04](#1124---2024-10-04)
- [1.1.22 - 2024-09-02](#1122---2024-09-02)
- [1.1.21 - 2024-09-02](#1121---2024-09-02)
- [1.1.17 - 2024-08-21](#1117---2024-08-21)
- [1.1.14 - 2024-07-30](#1114---2024-07-30)
- [1.1.13 - 2024-07-19](#1113---2024-07-19)
- [1.1.10 - 2024-06-28](#1110---2024-06-28)
- [1.1.8 - 2024-06-19](#118---2024-06-19)
- [1.1.6 - 2024-06-12](#116---2024-06-12)
- [1.1.5 - 2024-06-11](#115---2024-06-11)
- [1.1.4 - 2024-05-10](#114---2024-05-10)
- [1.1.0 - 2024-05-06](#110---2024-05-06)
  - First changes from open source community
- [1.0.0 - 2024-02-10](#100---2024-02-10)
  - Open Source launch
- [Template for New Releases](#template-for-new-releases)

## [Unreleased]

### LocalKVStore removal stops on an inconsistent empty page

- `LocalKVStore.remove` throws when `listOutputs` returns an empty page while
  reporting a positive `totalOutputs`, naming that total, the page (offset 0),
  and the key. It no longer repeats the same request. `set` and lookup keep
  their existing behavior. No migration is required for a wallet that returns
  a consistent page.

### Optional client timeout configuration (4.0.1 patch candidate)

- Add `LookupResolverConfig.trackerTimeoutMs` for SLAP discovery, retaining the
  5,000 ms default and independent host and whole-query deadlines.
- Add exported `AuthFetchOptions.responseTimeoutMs` in the existing fifth
  constructor argument, retaining the 30,000 ms default independently of
  transport `requestTimeoutMs`.
- Validate explicit settings at construction and retain listener/timer cleanup
  and the existing guard against dispatch after expiry. No API, wire or
  wallet-data migration is required; callers opt in to different timing.

### BRC-112 balances as numbers; listOutputs encoding restored (4.0.1 hotfix)

- `ListOutputsResult.totalOutputs` is a number again, typed
  `PositiveInteger64OrZero` (new alias: a finite non-negative integer summary,
  exact through 2^53 as a JavaScript number). `DecimalString` is
  retained as a deprecated export for source compatibility. A BRC-112 balance query (`balance <basket>` or
  `p <module> balance <basket>`) returns the balance as a nonnegative integer,
  which may exceed the 2^32 - 1 output-count bound. A JavaScript number is exact
  to 2^53 and rounded above; code that moves coins sums the outputs. Result
  validation accepts that integer at any magnitude, with no outputs and no
  BEEF, for both balance forms (JSON carries the Number), and keeps the
  safe-integer count rule for every other query.
- The BRC-100 binary `listOutputs` response encodes a balance result like any
  other result: `totalOutputs` is its varint, without the 2^32 - 1 count bound
  (up to 2^64 - 1), read as a bigint and converted to a number. The processor
  refuses a balance of 2^64 or more, which the varint cannot carry. This also lets
  `balance <basket>` satoshi sums above 2^32 - 1 cross the binary wire.
- Default binary responses restore the deployed SDK 2/3 layout without an
  unnegotiated per-output `spendable` byte. The explicitly selected,
  acknowledged spendability extension from #674 remains available. No separate
  profile for the defective 4.0.0 layout is introduced.
- Migration: `typeof totalOutputs === 'number'` checks added for 4.0.0 are
  always true and may be removed. A module balance read as text is now a
  number.

### Established HMAC key encoding (4.0.1 hotfix)

- Restore the published SDK2/3 minimal-length unsigned big-endian encoding of
  the ECDH shared point's X coordinate in both `createHmac` and `verifyHmac`.
  Existing tags and persisted HMAC-derived identifiers remain reproducible.
- Back out #1370's unshipped fixed-width encoding and the proposed relaxed
  verifier. There is one HMAC convention, with no second encoding, selection
  option or fallback. The BRC-56/BRC-100 amendment makes this convention explicit.
- No caller, stored-data or application-wallet migration is required.

### Performance (4.0.0 candidate)

- Bound the windowed point-multiplication table cache. Every distinct public
  key verified added a table that was never released (about 3 KiB per key);
  the generator's tables are kept and other points share a 64-entry
  least-recently-used cache.
- `PrivateKey.toPublicKey()` caches its result, so P2PKH signing and key
  derivation no longer recompute k·G per call. The cache checks a SHA-256
  fingerprint of the key's current value, never a copy of the secret; each
  call still returns an independent `PublicKey`, and an in-place change to
  the key recomputes it. `KeyDeriver` reuses its `anyone` public key.
- `toArray` from a `Uint8Array`, hex decoding to `number[]`, `Writer.toArray`,
  `Transaction.toBEEF`/`fromHexBEEF`, `Beef.toBinary` and `Beef.mergeBeef(Beef)`
  convert bytes with a presized loop instead of `Array.from` or a growing
  `number[]` writer. Output bytes are unchanged.
- Adds `benchmarks/key-cache-bench.js` and `benchmarks/beef-conversion-bench.js`.

### Fixed (4.0.0 candidate)

- `MerklePath` refuses a one-level proof whose only leaf is not at offset 0.
  A block of one transaction contains only its coinbase, at index 0, so any
  other offset is a missing sibling. `fromHex`, the constructor (including
  deferred root validation), and root computation throw
  `Missing hash for index <offset> at height 0`. `combine()` recomputes the
  merged root and leaves the receiver unchanged when that root differs from
  the paths it merged. Offset 0, including `fromCoinbaseTxidAndHeight`, is
  unchanged. Valid proofs need no migration. Fixes #1083.

- `verifyNonce` returns `false` when the wallet rejects an HMAC mismatch
  (`ERR_INVALID_HMAC`, or an error whose message is exactly `HMAC is not valid`)
  instead of propagating that rejection. `Peer` can then raise its own
  unverifiable-nonce error, and an authentication server can answer 401 so
  `AuthFetch` drops the stale session and re-handshakes (issue #1086).
  Other wallet failures still reject. No API, wire, or wallet-data migration.

### Overlay topic and lookup service names (4.0.0 candidate)

- `TopicBroadcaster` (`SHIPBroadcaster`) topics and `OverlayAdminTokenTemplate`
  SHIP/SLAP names accept the `tm_` or `ls_` prefix followed by lowercase
  letters and digits in segments joined by single underscores, up to 256 bytes
  (the overlay engine's topic limit). The previous grammar allowed letters only
  and 50 characters, which refused the BRC-207 per-asset names
  `tm_color_<txid>_<vout>` and `ls_color_<txid>_<vout>`. Leading, trailing and
  consecutive underscores, uppercase, other characters and a missing prefix are
  still rejected.
- Adds `isOverlayTopicName`, `isOverlayLookupServiceName`,
  `OVERLAY_TOPIC_NAME_PATTERN`, `OVERLAY_LOOKUP_SERVICE_NAME_PATTERN` and
  `MAX_OVERLAY_NAME_BYTES` to the overlay tools exports.
- Migration: none. Every name accepted before is still accepted.

### BRC-112 module balances and listOutputs spendability (4.0.0 candidate)

- `ListOutputsResult.totalOutputs` is `PositiveIntegerOrZero | DecimalString`.
  A BRC-112 module balance query (`p <module> balance <basket>`) returns the
  exact balance as canonical decimal text with no outputs and no BEEF; every
  other query still returns a count. Result validation requires decimal text
  for those queries and rejects it for all others.
- Restore the deployed SDK 2/3 binary `listOutputs` layout by default: no
  spendability byte is inserted before custom instructions. Existing clients
  and wallets can upgrade independently. Frozen published SDK 3.2.1 frames
  cover both interoperability directions, six-output pages, BEEF, absent/empty/
  single-byte/Unicode/253-byte instructions, tags, labels and module baskets.
- Non-spendable inventory records use an explicitly selected request extension:
  `new WalletWireTransceiver(wire, { listOutputsEncoding: 'spendable' })` appends
  version byte `1` after `seekPermission`; the response acknowledges it with
  signed VarInt `-1` after the success byte. A supporting processor includes each
  output's spendability byte only for that request. Legacy requests cannot
  silently turn a non-spendable record into a spendable one. JSON preserves
  non-spendable records too. New module balance queries carry only decimal text.
- Migration: TypeScript that compares or adds `totalOutputs` must first check
  `typeof totalOutputs === 'number'`. Ordinary baskets always return a number.

- Version the new exported payment transport/error/payload APIs as part of the
  4.0.0 source candidate after immutable published 3.2.1. No publication occurs
  through this source change.

- Reduce authenticated large-payload preparation overhead with one-pass byte validation/copy and value-only array snapshots; preserve byte checks, wire formats, limits and deadlines. No migration is required.

### 4.0.0 candidate — prepared BRC-118 payments and recipient interoperability

- Preserve native body serialization and inferred Content-Type on ordinary HTTP
  fallback, including cached unauthenticated peers; retain owned payment bytes.

- Negotiate bounded multipart payments, preserving original payload bytes and exact
  signed boundary parameters while retaining nonempty non-multipart signature preimages.
- Prepare the real payment and request before broadcast; submit once, reuse the
  transaction across retries, abort refused reservations where supported, and
  retain typed context for cancellation, size refusal and uncertain outcomes.
- Pair zero-length byte request normalization with auth middleware 2.3.0: both
  use the BRC-104 `-1` sentinel, including the existing Express raw-parser path.
  Empty-byte clients/receivers that used length `0` need a coordinated upgrade;
  nonempty request preimages are unchanged.
- Derive the recipient's own BRC-29 child key on settlement receipt.
- Add independent Python wire/preimage vectors, real HTTP/proxy-limit tests and
  adversarial payment lifecycle coverage. See the BRC-118 guide for migration.

### Fixed (3.2.1)

- Add `canonicalOutputJSONWithDirectRecords`, an opt-in canonical text emitter
  that freshly checks records and arrays with the existing canonical bytes,
  descriptor observations, refusals and resource limits. Native private-state
  serializers explicitly select it; existing and portable entry points retain
  their selections. Add independent parity, refusal and property coverage.
  No input, encoding or authority verdict is cached. Hosted qualification
  remains required.

- Reuse a lazy, private non-streaming UTF-8 decoder with fixed options; freshly
  check every input and preserve malformed UTF-8, BOM, duplicate-key and Unicode
  refusals across retries. Bounded ASCII strings establish Unicode validity and
  exact byte length directly; non-ASCII strings retain surrogate-before-size
  refusal order. No input or verdict is cached and no consumer migration is needed.

- Reject trailing line terminators in canonical U64, Hex32, compressed identity,
  Base64 and request-ID primitives using strict absolute end assertions. Preserve
  valid canonical forms, encoded-bound precedence and Base64 padding-bit checks.

- Construct program-value ownership with native JSON parsing only after complete bounded canonical validation and byte emission. A bounded private traversal selects null prototypes only on fresh, unexposed records; incoming text retains duplicate-aware parsing. Special keys, own data attributes, independent ownership, UTF-16 order and all refusal boundaries remain unchanged.

### Added (3.3 source candidate)

- Add explicit `WithOwnedRecords` purchase and release parser companions for
  server bindings. Portable `WithInlineStrings` text/byte parsing retains the
  general parser. Preserve complete fresh syntax, decoded duplicates, Unicode,
  safe integers, resource bounds, intrinsic packet checks and all existing APIs.
  No input, graph or authority verdict is cached.

- Compose nested policy, STEAK and release grammar checks after complete fresh parent ownership; keep embedded-text parsing, every bound/refusal and intrinsic/authority check, original APIs and no input/verdict cache or new root export.

- Initialize lazy fixed companion grammars in standalone statements before returning their validator configuration; retain fresh input checks, existing declarations, wire behavior and browser budgets.

- Lazily instantiate fixed nested companion grammars so unused paths can be removed from browser bundles; retain no supplied input or verdict. Carry explicit fresh-ownership purchase and release parsing through fixed nested policy, STEAK and release-evidence companion grammars. Preserve ordinary schemas, nested JSON-text inputs, all bounds/refusals and signature/request bindings. Internal helpers add no root SDK export; no input or verdict is cached.

- Assemble the explicit native owner's private independent graph during fresh canonical traversal; return both results only after all checks pass. Preserve ordinary ownership, complete descriptor/refusal order, canonical bytes, resource limits and array/record attributes. Add ordered-reflection, reentrancy, refusal and 300-case recursive differential tests without changing original tests or mutation sites.

- Add explicit `ownOutputJSONWithInlineStrings` returning fresh canonical text and independent null-prototype data through the separately selected serializer. Native protected-ledger copies select it; ordinary ownership, all representation/resource checks, schemas and authority fences remain unchanged. No input, graph, shape or verdict is cached.

- Add opt-in `canonicalOutputJSONWithInlineStrings` with direct ASCII field emission and the original complete fresh traversal, descriptor/reflection order, canonical bytes and resource refusals. Private native payload/ledger serialization selects the companion; ordinary SDK serialization is unchanged. No input, graph or verdict is cached. Simplify the scalar inspector to a complete member grammar with explicit separator and safe-integer checks, retaining unsupported-shape/error fallbacks.

- Add opt-in `inspectOutputJSONEncodingWithScalarRecords` with fresh complete compact-scalar validation, canonical-input inspection and independent ownership. Unsupported shapes and refusals retain the original lexical observer/error order, including one observation of limits and byteLength. Native protected-ledger plaintext inspection explicitly selects it; ordinary SDK inspection, browser paths, authentication, custody and all bounds remain unchanged. No input or verdict is cached and no existing consumer migration is required.
- Add opt-in `parseOutputJSONWithStringRecords` with fresh complete lexical, quote-boundary, duplicate-name and resource validation before independent null-prototype graph construction. Preserve ordinary parsing, every original public declaration and all limits; other shapes/refusals use the original parser/error order. The Node private-payload codec and native protected-ledger envelope-metadata reader select the additive entry; browser consumers retain the original path. No input, shape, authorization or verdict is cached.
- Preserve canonical Base64 syntax, decoded bytes, allocation bounds and refusal order while checking final unused sextet bits directly after the decoded-byte limit. Preserve fresh Unicode validation and exact 1,024-byte bounds while avoiding native UTF-8 array allocation for ASCII strings. No input or validation result is cached; no consumer migration is required.
- Traverse freshly parsed, completely validated private JSON graphs with direct dense array iteration and null-prototype own record fields, avoiding intermediate values-array copies. Caller graphs, validation order, data attributes, independence, wire bytes and every limit remain unchanged. No input or verdict is cached.
- Lexically validate incoming JSON with fresh decoded-key Sets and successful-value counts before native data-only graph construction. Preserve every syntax, Unicode, integer, duplicate-key, resource and trailing-data refusal, null-prototype records, own data attributes and independent ownership. No input or verdict is cached.
- Sort fresh primitive canonical JSON names with one captured locale-independent UTF-16 comparator. Explicit schema normalization still counts every canonical byte and creates an independent owned graph without constructing discarded composite text; public serialization, all refusal boundaries and limits remain unchanged.
- Add opt-in `ownOutputJSONWithCountedRecords` for fresh value-only ownership with complete canonical byte accounting. Audited native import bindings select it where only `.value` is consumed; text-requiring paths and original method bodies remain intact.
- Add `inspectOutputJSONEncoding` for fresh duplicate-aware, bounded parsing with a canonical-input flag and an independently owned value. The flag is not a schema, signature or authorization verdict. Ordinary parsing, canonical UTF-16 key order, literal/number encodings, limits and refusal order are preserved; optional inspection code stays separate from ordinary parser bundles.
- Preserve own decoded-key duplicate detection and ordinary data-property construction for fresh null-prototype parsed records; traverse canonical fields in order without per-field callbacks. Preserve special property names, all bounds, exact encodings and refusal order.

- Add the portable `RevenueListingProfile` two-stage literal codec, immutable public-child schedule and exact 717-byte metadata with required height expiry. Both locks match unchanged PR295 positive wire vectors. Recognition does not establish activation, lineage or transaction validity; the separate `RevenueListingProfilePlan` and `RevenueListingProfileSpend` entries add immutable route planning, owned complete funding layouts, full 114/15-value public witnesses, protected seller-child requests and full purchase commitments. Tests execute complete positive routes and all eight recipients. The separately installed native reference composition exercises these codecs with protected child authority, wallet funding, lineage and alias recovery; complete exact-source qualification remains required.

- Add full input-zero purchase commitment calculation, fixed public BRC-197 child derivation and commitment/current-alias BRC-196 wire bindings. Exact historical release identity remains unchanged. The replacement-family/wallet/native-alias composition is implemented but final-source qualification remains open; earlier six-route reference receipts do not qualify BRC PR295.

- Add opt-in `OutputPurchaseTransport` for exact retained BRC-196 prepare/submit/recover exchanges, original recipient/domain/release/transaction binding and authenticated errors without HTTP payment. Its optional wallet identity fence shares the existing finite deadline; durable custody, new-work authorization, Script validation and usable private material remain separate. Existing transport APIs and defaults are preserved.

- Add opt-in `OutputProposalTransport` for exact saved BRC-194 put/get/finalize operations, signed author and selected policy bindings, active expiry, explicit prior-reservation identity and authenticated unpaid error handling. It never discovers, persists, funds, signs a proposal or starts automatic retries.

- Add bounded BRC-199 signed request/result and status representations, direct authenticated requester/root/chain bindings, exact decision identities and restoration-basis checks. New-request clocks are separate from historical recovery. Evidence, local authority, durable decisions and all-path serving guards remain separate; existing discovery behavior is unchanged.
- Add bounded BRC-195 payment-header parsing and exact single BRC-29 funding-output inspection with proof-independent wallet operation identifiers. Callers retain responsibility for independently derived payment keys, chain acceptance, acquisition reservation and durable idempotent wallet credit.

- Add bounded BRC-195 private-publication and paid-lookup representations, publication semantic digests, frozen quote bindings and exact amount/recovery checks. Protected storage, authenticated transport, payment validation/internalization and usable secret delivery remain separate. Existing BRC-105 and lookup-context behavior is unchanged.
- Add closed BRC-196 purchase preparation, signed terms, submission, uncharged recovery and STEAK/POTATOES envelopes. Explicit verification binds the original selected seller/request and retained acquisition/transaction/private result; legacy STEAK is unchanged. Domain, release-policy, durable admission and recipient usability checks remain independent.
- Add bounded BRC-195/196 release-policy and evidence representations, independently selected chain/transaction/policy binding, and exact registered BRC-77 processor-attestation verification. Parsing declared confirmation depth does not establish mining; acquisition durability, selected-chain verification and private delivery remain separate. Existing APIs and encodings are unchanged.
- Construct protocol JSON maps with explicit own data fields, retaining accepted keys, null prototypes and ordinary property attributes. Add full-source mutation and generated round-trip/byte-bound qualification; existing JSON encodings and parser limits remain unchanged.
- Retain the historical opt-in `RevenueListingPlan` and `RevenueListingSpend` compatibility entries for all six former BRC-197 routes, exact mandatory outputs, retained remainders, explicit retirement top-up, per-input seller/unanimous consent signatures, funded snapshot ownership and final-layout checks. They never acquire keys, fund or broadcast. Complete lineage, BRC-100 wallet and fulfillment integration remain separate.
- Retain the separate historical `@bsv/sdk/script/templates/RevenueListing` compatibility codec for the former BRC-197 executable, exact descriptors and canonical 305-byte revenue schedules. Program bytes are explicitly supplied and authenticated; no root bundle, existing API or storage migration is required. Lineage, spend construction, wallet integration and fulfillment remain separate obligations.

- Add `OutputLookupTransport` for retained-contract BRC-193 HTTP open/read/close, explicit peer and signed contract binding, bounded original response bytes, unpaid error recovery and cancellation. Reads validate scope, limits, fixed deadlines and snapshot/live continuity without automatically persisting or advancing a cursor. Existing SDK defaults and endpoints remain unchanged. Callers must persist opening identity and atomically commit received groups with each checkpoint; this client component does not claim a complete durable service.

- Add per-request `requireMutualAuth` and `expectedIdentityKey` to AuthFetch. Required authentication disables ordinary HTTP fallback; a canonical peer pin authenticates the handshake before application dispatch and checks matched response senders. Restrictions survive stale-session recovery and caller option changes. Existing defaults, wire formats and payment behavior remain unchanged.

- Add opt-in BRC-192–194 output observation, proposal, progressive lookup, endpoint and signed capability representations, bounded canonical JSON parsing, domain-separated digests and identity-bound packet verification. These utilities do not change existing lookup, submission, wallet or transaction verification behavior. Durable application orchestration is provided by the separate `@bsv/output-knowledge` package. No existing API or stored-data migration is required.
- Add closed BRC-194 proposal put/get/finalize request and response codecs. Author signature and policy checks, authenticated provider state, Bitcoin evidence and topical admission remain separate responsibilities; parsing never authorizes an action.
- Add `retainOutputCapability` and `restoreOutputCapability` for bounded local retention of the original signed manifest, selector and freshness policy. Recovery revalidates the original selection without substituting current discovery or treating manifest expiry as loss of an existing obligation. Local storage integrity, current authorization and operation deadlines remain required. No existing API or stored encoding changes.
- Add bounded common packet-service error parsing and exact BRC-193 HTTP mappings, including `not-found` responses and explicit capacity minimums. Errors cannot carry successful cursors or trigger automatic payment; local cancellation and storage revision failures retain their existing behavior.
- Add `AuthFetch.fetch(..., { allowPayments: false })` to disable automatic BRC-105 payment for unpaid authenticated requests. The opt-out survives authentication recovery and caller option mutation; omission or `true` preserves existing payment behavior. Ordinary HTTP fallback errors are unchanged. No migration is required for existing callers.

### Fixed (3.2.1 candidate)

- Align `OP_SUBSTR`, `OP_LEFT` and `OP_RIGHT` operand decoding with
  [SV Node v1.2.3](https://github.com/bitcoin-sv/bitcoin-sv/releases/tag/v1.2.3).
  The node now decodes the offset, length and count operands through a checked
  int64 script-number path (`int_serialization.h` `deserialize<int64_t>`): an
  operand longer than nine bytes, or whose sign-magnitude value lies outside
  the signed 64-bit range, fails with `SCRIPT_ERR_SCRIPTNUM_OVERFLOW`. Node
  v1.2.2, and this interpreter until now, read only the first eight bytes and
  ignored the rest, so a nine-byte `04 00 00 00 00 00 00 00 80` was treated as
  `4` instead of `-4`. Operands of eight bytes or fewer, the int32 saturation
  of the decoded value and the range errors are unchanged.
- `OP_SPLIT` rejects a position above `INT32_MAX` in addition to one above the
  element size, matching the node's new guard for elements larger than
  `INT32_MAX` bytes.
- Added node `opcode_tests.cpp` / `int_serialization_tests.cpp` vectors to
  `ChronicleOpcodes.test.ts` and flipped the one synthetic v1.2.2 regression
  vector (`gen-00795`) whose verdict the node changed. No API, wire or
  wallet-data migration is required.

### Identity search recovery (3.2.0 candidate)

- Match `any` queries against saved contact names and keys, retain exact named
  selectors and return contact-only matches in parallel searches without
  duplicating their public-certificate overrides.
- Add opt-in `contactErrorMode`, `contactTimeoutMs` and `onContactError` to both
  resolution option types. Fallback bounds optional contact loading while
  preserving public lookup errors and trust checks. Legacy callers retain their
  defaults and original contact failures.
- No wire, wallet permission, certificate, or persistence migration. UIs must
  adopt recovery explicitly and distinguish lookup errors from empty results.

- Add caller-installed additional-output authorization to `completeBoundAction`.
  Bind independently verified local outputs by exact index, script and amount
  while preserving the default external-input restriction and value conservation.

### Removed (3.0.0 candidate)

- Remove the legacy `identity/DIDTokenValidation` module and its
  `CanonicalDIDToken`, `DID_TOKEN_PROTOCOL`, `MAX_DID_SERIAL_BYTES`,
  `decodeCanonicalDIDToken` and `normalizeDIDSerialNumber` exports. Consumers
  must move identity-key DID operations to `@bsv/did` and public certificate
  discovery to supported wallet/identity APIs; serial records do not identify
  issuer or subject. See [migration guidance](../../docs/guides/identity-did-vc-migration.md).
  This source removal deletes no user records or on-chain outputs.

### Fixed (2.8.11 candidate)

- `WalletClient` and the binary BRC-100 wire no longer reject every `acquireCertificate` issuance. Result validation required the returned `fields` to equal the request's, but issuance sends plaintext values and the certificate comes back with each value encrypted, so a valid issuance always failed with `Invalid acquireCertificate result certificate.fields: expected the requested certificate fields`. An issuance result is now bound to exactly the requested field names; a direct acquisition, whose request already carries the encrypted values, is still bound to them exactly. No API, wire or wallet-data migration is required.

### Fixed (2.8.9 candidate)

- AuthFetch bounds general payloads in binary bytes using its HTTP request and configured response budgets instead of charging each byte against the generic JSON authentication envelope budget. Complete 4 MiB CHIRP chunks now reach the transport; HTTP request/response bounds, authentication checks, certificate limits and redirect rejection remain enforced. No API, wire or wallet-data migration is required.

### Fixed (2.8.8 candidate)

- Align explicit Script verification with bitcoin-sv's coin-era and Chronicle version gates, CLTV/CSV, historical signature hashing, original-digest serialization, numeric widths and shift bounds. Node-derived transaction fixtures cover each corrected mismatch.
- Reject `OP_NUM2BIN` sizes above the node's signed 32-bit bound before allocation. Check an optional caller-supplied `memoryLimit` before allocating; omitted limits remain unbounded. Resource exhaustion does not prove a script invalid. No API, wire or wallet-data migration is required.

### Fixed (2.8.7 candidate)

- Identity search now compares complete English text tokens, ignores default stopwords, and handles excluded phrases without treating each phrase word as independently excluded. Ordered named-field matches scan one literal token at a time, preserving case, punctuation and line-boundary semantics. The existing limitation for language-specific stemming remains; this release does not claim full MongoDB linguistic equivalence.

- `WalletClient` and the binary BRC-100 wire no longer reject valid `discoverByAttributes` results. Result validation bound every requested key to an exact decrypted-field value, so the identity overlay's all-fields `any` search (read as a literal field name) and its fuzzy named-field matches were rejected even after the wallet had verified them. Validation now applies the overlay's matching contract, matching `@bsv/wallet-toolbox` 2.14.2: `any` is a case- and diacritic-insensitive text search with quoted phrases and `-term` exclusions over every field except `profilePhoto`/`icon`; named fields match fuzzily, `userName` exactly, and blank named attributes are ignored. Every result is still bound to the query it answered; certificate and identity verification are unchanged. Word stemming is not reproduced. No API, wire or wallet-data migration is required.

### Fixed (2.8.6 candidate)

- `Brc29RemittanceModule.acceptSettlement` now derives the recipient's own BRC-42 child key (`forSelf: true`) when checking settlement output ownership. Since 2.8.0 it derived the sender-facing key, so every valid incoming BRC-29 payment was rejected with `brc29.internalize_failed` before `internalizeAction` (funds were never lost; payments stayed pending). Adds a sender/recipient round-trip test using real `ProtoWallet` key derivation. No API, wire or wallet-data migration is required.

### Added and fixed (2.8.5 candidate)

- Add optional local general-message payload policy to `Peer` and `snapshotAuthMessage`; HTTP server transports can delegate payload capacity while retaining metadata, byte, signature and replay validation. Existing defaults remain unchanged.

- Raise request and signed-response header limits by 4x: 32 KiB ordinary values, 256 KiB aggregate names and values, 512 headers, and 1 KiB names. Raise the separate certificate-policy header limit to 256 KiB. BRC-105 `x-bsv-payment` request proofs may share the full aggregate budget. Bounds remain finite and server/proxy limits still apply. No API, BRC100, wire or wallet-data migration is required; protected publication is separate.

### 2.8.4 candidate — established action-history display metadata

- Accept empty historical action, input and output descriptions, and empty
  unassigned basket names, without changing stored values or BRC100 wire bytes.
- Keep nonempty description bounds, UTF-8 ceilings, request validation,
  requested scripts and labels, and transaction/value checks unchanged.
- Add direct, HTTP JSON, binary and shared conformance regression coverage.
- No application API or account-data migration is required. Publication remains
  a separate protected workflow action.

### 2.8.3 candidate — BRC100 discovery and action-history compatibility

- Pass the configured caller originator through automatic discovery probes so
  HTTP WalletWire keeps its existing caller binding without rejecting discovery.
- Bind the default HTTP JSON fetch receiver for native browser implementations;
  preserve supplied HTTP clients, discovery ordering, deadlines and validation.
- Restore signed `listActions` net amounts with the existing int64 wire encoding,
  matching established SDK behavior and JSON validation. Reject out-of-range,
  unsafe, noncanonical and truncated values without relaxing counts, lengths or
  individual output values.
- No BRC100 API, wire or account-data migration. Applications affected by these
  client defects can update the SDK without changing their calls; wallet releases
  do not require every application to upgrade in coordination.
- Publication remains a separate protected release workflow.

### 2.8.2 candidate — wallet discovery timeout lifecycle

- Keep React Native and XDM discovery bounded without carrying the short probe
  timeout into later wallet operations that may wait for user approval.
- Preserve caller-configured operation timeouts, listener cleanup, response
  validation and origin checks. No API or wire migration is required.
- Applications using automatic discovery must upgrade their bundled SDK; a
  wallet-only upgrade does not change the SDK served by an application.
- This source candidate is not published until the protected npm workflow completes.

### 2.8.1 candidate — portable authenticated empty fields

- Fix portable AES-GCM decryption of valid authenticated empty plaintext. This
  restores native/browser/mobile interoperability for empty encrypted fields.
- Preserve historical encryption bytes and full authentication-tag validation;
  add independent native-oracle tests across AES key sizes, IV lengths and block
  boundaries, plus tampering and forced-portable SymmetricKey coverage.
- Migration: none. Existing accounts, ciphertexts and public APIs are unchanged.
  Publication remains subject to the protected npm workflow.

### 2.8.0 candidate — authenticated boundaries and additive secure TOTP APIs

- Correct empty authenticated HTTP response preimages to use the BRC-104 `-1`
  length sentinel. Public transport byte vectors and real AuthFetch/Express
  signature tests cover 204 and empty 401/403/404 responses and status tampering.
  Non-empty responses and conforming servers require no migration.

- Add `TOTP.generateSecure()` and `TOTP.validateSecure()` for conventional
  six-digit, zero-padded codes while retaining the published two-digit,
  unpadded `generate()` and `validate()` behavior for wire compatibility.

- Bind authenticated general messages, certificate requests, and certificate
  responses to the identity stored in the nonce-selected session. Reject
  mismatched transport identity metadata and dispatch only the identity used
  for signature verification. The BRC-103 v0.1 wire envelope, nonce derivation,
  payload bytes, and signature format are unchanged.
- Own and bound every BRC-103 message, policy, certificate, proof, and byte
  collection before asynchronous wallet work. Reject inherited/accessor data,
  malformed public keys/outpoints/base64/DER, excessive frames, unrequested
  proof fields, and certificate mutation during signing. New master keyrings
  encode 32-byte keys while preserving decryption of legacy minimal encodings.
- Prevent inbound traffic from retargeting `Peer`'s implicit outbound
  destination, preserve authenticated sessions during capacity pressure, cap
  AuthFetch's received-certificate buffer, and parse payment amounts as exact
  positive safe integers.
- Bound SimplifiedFetch request/response framing and signed-header work. Redact
  URL credentials/path/query, sensitive header values, transaction bytes, and
  payment derivation data from AuthFetch diagnostics; the wallet remains the
  BRC-105 spending-authorization boundary.
- Require every completed `createAction` and `signAction` transaction to carry
  direct source-value evidence, either in its returned BEEF or in the immutable
  `createAction.inputBEEF` request. Reject duplicate input outpoints and
  zero-input value creation. Deferred `signableTransaction` results retain
  historical partial-BEEF compatibility. Completed `signAction` results, and
  `createAction` results without matching request evidence, must include the
  direct source transactions in their returned BEEF.
- Restore explicit byte-wise initial-response nonce concatenation so verifier
  behavior remains correct if nonce base64 framing changes in the future.
- Document two v0.1 compatibility limits: initial certificate members are not
  covered by the nonce-pair signature, and `RequestedCertificateSet` is an
  allowlist rather than a complete type/field-fulfillment assertion. Use signed
  post-handshake requests and explicit application authorization where needed.
- Clarify the intended Contacts trust model throughout the identity API and
  guides: a saved identity-key association is authoritative local policy based
  on the user's independent validation, like an accepted self-signed
  certificate, but is neither transferable nor third-party certification.

### 2.7.0 candidate — authentication policy and settlement acceptance

- Bind standalone certificate validation to local handshake and dynamic request
  snapshots while retaining the BRC-103 v0.1 wire shape. Shared session adapters
  must retain the new optional local policy fields and coordinate writers.
- Clarify that certificate callbacks observe committed validation and cannot veto it.
- Require `accepted: true` from the wallet before accepting BRC-29 settlement.

- Stop late certificate work and session recovery from dispatching requests after
  an AuthFetch authentication timeout. Preserve the original gateway error and
  do not automatically replay failed writes.

### Added

- Add optional `x-bsv-payment-known-txids` support to AuthFetch BRC-105 payment
  creation and repricing. Forward up to 256 unique, valid lowercase recipient
  transaction IDs to wallet `createAction` options so compatible wallets can
  omit known BEEF ancestors. Existing services require no migration; an absent
  or invalid-only header preserves payment behavior.
- Add shared BRC-100 byte-boundary helpers that preserve valid `number[]` and
  `Uint8Array` fast paths by identity, recover the numeric-key form emitted by
  historical JSON transports, serialize typed arrays portably, and reject
  sparse or invalid byte records.
- Add the `teratestnet` lookup/SHIP preset, isolated TTN SLAP roots, and
  explicit identity/registry overlay routing without changing BRC-100's
  mainnet/testnet wallet-network response.
- Add `Mnemonic.toEntropy()` to recover and checksum-validate the entropy encoded
  by a BIP-39 mnemonic without deriving its seed.
- Add optional caller labels to AuthFetch BRC-105 payment actions while retaining
  the deterministic nonce-derived recovery label on every payment.
- Add `Beef.mergeProvenTxs` and opt-in deferred `MerklePath` root validation
  for storage engines that batch independently proven transactions. The final
  compound proof is still validated before use, while shared branches are
  hashed once instead of once per transaction.
- Add `KeyDeriver.derivePrivateKeys` so fragmented wallets can reuse one BRC-42
  shared-secret calculation per counterparty while deriving many exact child
  keys. Single-key derivation and derived key bytes are unchanged.
- Add explicit script-verification context and a distinct resource-exhaustion
  error so transaction version and local interpreter limits cannot be mistaken
  for consensus validity.
- Add an optional compact-byte Wallet Wire lane while preserving the existing
  `number[]` transport contract for older and third-party substrates.
- Add opt-in, provider-neutral telemetry with scalar event attributes,
  correlation IDs, sink isolation, severity filtering, and centralized
  secret redaction.
- Add `LookupResolver.queryDetailed()` and per-outcome host-settlement counts
  so security-sensitive callers can distinguish authoritative empty answers
  from partial availability.
- Add bounded LookupResolver discovery: later SLAP tracker advertisements can
  join an active query, hosts are scheduled fairly under concurrency and byte
  limits, and HTTP bodies are read incrementally. Raw `query$` output remains
  unverified; `onEvidence` is the C02 intake seam. Existing 2s host / 5s
  tracker delays, reputation/backoff, freeform answers, and CORS/public
  lookup request headers are unchanged.

### Changed

- LookupResolver host cache no longer lets a tighter-limit discovery satisfy a
  later larger query, and `query()` still throws the historical no-competent-hosts
  error when a deadline expires before any host is admitted.
- `LookupResolver.query()` and `queryDetailed()` now reject with an `AbortError`
  when the caller's `options.signal` cancels the attempt, at any host count,
  instead of flattening a cancelled run into an empty output list. `query$()`
  still reports the cancellation as a `terminalReason: 'cancelled'` snapshot.
- A lookup that exhausts a client resource budget during SLAP discovery, before
  any host is admitted, now throws `LookupResourceLimitError` naming the limit
  instead of the historical no-competent-hosts error. That message is reserved
  for a deadline or a settled attempt that genuinely found no host.
- Batch BEEF mutation bookkeeping and reuse compound Merkle intermediate hashes.
  The optional asynchronous P2PKH backend now forwards its already validated
  compressed public key directly into the unlocking script. Existing BEEF
  bytes, proof validation, synchronous signing, and transaction signatures are
  unchanged.
- Cache BEEF dependency-sort results until transaction or proof state changes,
  so repeated wallet known-txid preparation is proportional to the returned
  list instead of re-running the complete topological sort. BEEF ordering,
  validation results, and serialized bytes are unchanged.
- Point SDK contributors and AI agents to the canonical stack-level
  contribution and quality policy without changing package behavior.
- Harden UTF-8, binary JSON, secret-redaction, cryptographic compatibility, and
  optional-state handling while preserving the existing SDK 2.x wire and call
  contracts.
- Simplify certificate, primitive, remittance, transaction, and wallet-wire
  implementation paths and improve benchmark/conformance generator
  maintainability without changing generated vectors.
- Release prep for `2.1.8`: transaction, BEEF, signature-hash, and deep-graph
  performance improvements described below.
- Add explicit zero-copy `Uint8Array` transaction/BEEF parsing APIs, lazy raw-transaction
  materialization, and `Transaction.toBEEFBytes()` for correctly typed BEEF output.
- Add a reproducible multi-megabyte transaction pipeline benchmark.

- Consolidate script-template and TOTP array construction and simplify
  transaction dependency traversal without changing serialized output,
  traversal order, or public APIs.
- Pre-size Wallet Wire frames and keep large BRC-100 binary arguments/results
  as `Uint8Array` views through processor/transceiver handoff. The optional
  compact-byte substrate avoids redundant response writers and aggregate
  copies while the legacy `number[]` transport and every BRC-100 shape remain
  unchanged.
- Declare `WindowCWISubstrate` signing and certificate methods with the
  canonical BRC-100 argument and result types, so strict packed-package
  consumers receive the same contract that the implementation delegates to.
- Remove arbitrary post-Genesis script element and default interpreter-memory
  caps; explicit caller budgets remain enforceable but are not reported as
  invalid scripts.
- Keep large hex, Atomic BEEF, and binary Wallet Wire payloads in
  `Uint8Array` storage, cache repeat Atomic BEEF serialization, and invalidate
  that cache when the graph changes.
- Instrument overlay lookup lifecycle and host outcomes without emitting lookup
  query payloads or host URL paths.
- Make transaction signing/verification share BIP143 hash components, replace recursive
  spend-chain traversal with iterative work queues, and use indexed O(V+E) BEEF graph operations.
- Keep copy-safe parsing as the default while eliminating intermediate boxed-byte and script copies.

### Deprecated

- Deprecate `Transaction.toBEEFUint8Array()`, whose historical runtime value is a `number[]`,
  in favor of `Transaction.toBEEFBytes()`. The legacy behavior remains unchanged for compatibility.

### Removed

### Fixed

- Re-queue a `TransactionEvidenceCoordinator` candidate that was displaced by a
  concurrency-limited attempt instead of discarding it. A same-txid alternate
  candidate already admitted to a job could previously be lost without ever
  being tried when every concurrency slot was in use at the moment of its
  retry, causing an otherwise-valid candidate to fail with `limit`. No public
  API change; internal candidate/byte accounting is unaffected.

- Use asynchronous platform SHA-256 for ProtoWallet signature payloads of at
  least 64 KiB. Preserve deterministic signatures, direct digests, short input
  behavior, and portable fallback over a snapshot if native hashing is unavailable
  or fails. SDK Vite/UMD raw ceilings become 742,500 / 556,000 bytes; the dependent
  Message Box Client UMD measures 510,540 bytes on hosted Linux and its ceiling
  becomes 511,000 bytes. No protocol or API migration is required.

- Normalize both supported `CreateActionResult` AtomicBEEF representations,
  `number[]` and Wallet Wire `Uint8Array`, into the portable byte-array form
  emitted by BRC-29 remittance settlements. Binary wallet substrates no longer
  fail payment creation with `brc29.invalid_tx`, and JSON transports receive
  the same transaction shape as historical wallets.
- Bind the default `HTTPWalletWire` fetch client to its global receiver so
  browser `WalletClient` auto-discovery can reach Cicada on port 3301 instead
  of falling through after an `Illegal invocation` error.
- Preserve `HTTPWalletJSON` action wire compatibility by serializing
  `Uint8Array` request fields as JSON arrays and normalizing direct and nested
  action transactions, list-output BEEF, cryptographic byte results, and
  review-action error BEEF returned by older wallet HTTP implementations.
- Preserve BRC-100 byte fields across React Native JSON bridges in both
  directions, including deferred-signing `signableTransaction.tx` results.
  `WalletClient` no longer confuses its schemeless BRC-100 originator with a
  browser message origin, originless native responses remain compatible, and
  every auto-detected substrate has a bounded version probe so discovery cannot
  deadlock on an unresponsive candidate.
- Preserve typed arrays portably in authenticated JSON request bodies,
  remittance envelopes, overlay lookup queries, and serialized wallet review
  errors. Historical numeric-key recovery is limited to typed protocol fields
  such as authentication payload/signature and overlay output BEEF/context;
  arbitrary JSON objects are never reinterpreted by name or shape. Existing
  `number[]` payloads retain their zero-copy fast path. The reviewed
  Vite, esbuild, and UMD raw ceilings advance by 2 kB to 740, 559, and 554 kB;
  compressed ceilings remain unchanged.

- Fix raw `BeefTx` transaction IDs to use canonical display byte order and invalidate cached BEEF
  serialization when public transaction-list state changes.
- Invalidate every transaction serialization cache when adding outputs, not only the hash cache.
- Make Atomic BEEF extraction compute the exact dependency closure regardless of parsed transaction
  order, reject unrelated incoming Atomic BEEF data, and keep BEEF validity synchronized with nested
  transaction mutations. Duplicate transaction IDs and invalid BUMP indexes now fail validation
  deterministically instead of being accepted or throwing.
- Detect direct mutation of public transaction fields before reusing serialized bytes, hashes, or
  transaction IDs, and do not expose the mutable internal transaction-hash cache.
- Invalidate BEEF serialization and proof indexes after in-place mutation of a nested BUMP.

- Release prep for `2.1.7`: fix `Brc29RemittanceModule` settlement acceptance to always use the
  `wallet payment` internalization protocol. The deprecated
  `internalizeProtocol: 'basket insertion'` configuration now fails fast with
  recovery guidance instead of constructing an invalid remittance and
  misclassifying recipient funds as custom outputs.

### Security

- `HTTPSOverlayLookupFacilitator` now issues lookup and SLAP tracker discovery
  requests with `redirect: 'error'`. A SLAP-advertised host can no longer
  redirect the serialized lookup body to an origin that the advertised-host
  scheme and credential checks never saw, such as `http:`, loopback, or
  link-local. A redirected response is recorded as an ordinary availability
  failure for the advertised host.
- Treat cryptographic verification as successful only when it returns an
  affirmative result: `GlobalKVStore` rejects forged controller-signed overlay
  values, and `IdentityClient` refuses to publish signature-invalid identity
  certificates. The reviewed UMD raw ceiling advances by 1 kB to 556 kB,
  covering the measured 555,017-byte bundle; compressed and module-bundle
  ceilings remain unchanged.
- Reject non-object BRC-103 messages before field access, await asynchronous
  general-message and certificate listeners so their failures reach the owning
  request, register initial-response waiters before transports can answer,
  bound pending authenticated HTTP requests and response time, and clean up
  listeners after malformed responses, transport errors, retries, and timeouts.
- Verify that a `ReactNativeWebView` response was delivered by the React Native
  bridge before its payload is read. A response now has to come from this
  window, from the frame bridging for it, or from a host-synthesized event
  without a source, and a relaying host frame has to carry this document's
  origin or the configured wallet origin. Framed documents, openers, and
  sandboxed frames with opaque origins can no longer answer a BRC-100
  invocation, while bridge injections, `window.postMessage` responses,
  host-stamped origins on synthesized events, and an exact configured domain
  keep their existing behavior.

---

## [4.6.0] - 2026-12-31

- Adds optional provider-negotiated wallet sessions so applications can keep consequential operations on the profile and network the user reviewed. Sessions capture a concrete profile wallet, retain normal permissions, and refuse stale dispatch without falling back to an unbound wallet. A bounded provider registry and HTTP, direct browser, and React Native transport support are included.
  
  The Wallet Toolbox mobile build forwards the added public session exports from its peer SDK, retaining the original ESM and CommonJS objects and full runtime export parity.

  Migration: No migration is required for ordinary BRC-100 calls or existing wallet implementations. Applications may explicitly request `WalletClient.bindSession` and handle unsupported providers before starting a consequential operation. Wallet providers adopting the extension must bind the captured permission layer through its concrete wallet dispatch.

## [4.5.0] - 2026-12-29

- Accepts Go overlay STEAK answers whose index lists are JSON null and whose instructions include ancillaryTxids or the go-overlay-services ancillaryTxIDs spelling.

  Migration: No consumer migration is required.

- StorageUploader accepts optional requestTimeoutMs and responseTimeoutMs. requestTimeoutMs bounds DNS resolution and socket inactivity in the default fetch client, which carries the file upload PUT, and is AuthFetch's transport deadline; responseTimeoutMs is AuthFetch's response wait on the authenticated /upload, /find, /list and /renew routes. A host that answers the PUT after more than 30 seconds can now be given longer instead of the upload failing after it was paid for. createPublicNetworkFetch accepts the same requestTimeoutMs option. Both default to 30,000 ms, accept 1 to 2,147,483,647 and throw RangeError at construction when invalid.

  Migration: No consumer migration is required. Omitting the options keeps the 30,000 ms defaults, and createPublicHTTPSFetch is unchanged.

## [4.4.0] - 2026-12-20

- @bsv/sdk: KeyDeriverApi.derivePrivateKeys stays synchronous and returns PrivateKey[]. An optional derivePrivateKeysAsync lane is added for a native or off-thread batch deriver. CachedKeyDeriver.derivePrivateKeysAsync caches keys only after that promise fulfills; a rejection is not cached. The concrete KeyDeriver.derivePrivateKeys stays synchronous. @bsv/wallet-toolbox: the admin-originator hooks work on the default auto action-batch path. validateResolvedActionInput runs for explicit inputs in auto as well as legacy, so a non-admin spend of a protected output is refused in both modes. An admin or hooked child that spends an output still staged in an open batch commits that signed batch before legacy createAction records the spend. If the batch still has an unsigned plan, that child is refused with WERR_INVALID_OPERATION and the workspace is left in place. A joined action declares BEEF-only explicit inputs to extendActionBatch with no new funding reservation, so a storage server that has validateResolvedActionInput refuses them instead of planning the spend without the hook. createAction and listActions validate the raw originator the same way signAction and abortAction do; a scheme, path, or query is rejected, and admin comparison uses the hostname only after that check. After sendWith, the parent output is spent by the child in both legacy and auto. Admin actions keep the minimal funding plan on the batch planner and on legacy createAction, so an exact input set does not gain funding inputs. setAdminOriginator stores the lowercase hostname, ignoring scheme, port, and case. Call originators must already be a hostname with an optional port; port and case still match, and any other host fails closed. AdminValidCreateActionArgs and ValidateResolvedActionInput are exported from the package root. Wallet does not authenticate the originator string: a host that exposes Wallet without WalletPermissionsManager must supply a trustworthy originator, and a storage server must not authorize from the client-asserted isAdminOriginator flag. No wire, BEEF or BRC-100 change.

  Migration: @bsv/sdk: callers of KeyDeriverApi.derivePrivateKeys keep using the synchronous PrivateKey[] result. A native or off-thread deriver implements derivePrivateKeysAsync instead. @bsv/wallet-toolbox: no consumer migration is required. Upgrade clients before or with a storage server that sets validateResolvedActionInput: an older client does not recognize the `resolvedInputHook` refusal, so its auto-mode actions with explicit inputs fail with WERR_INVALID_PARAMETER instead of falling back to legacy createAction. Hosts that expose Wallet without WalletPermissionsManager must pass a trustworthy originator.

- Adds an optional synchronous crypto backend. An application registers a native secp256k1, hash, HMAC, PBKDF2 or AES-256-GCM module once with `registerSyncCryptoBackend`, and the SDK uses it for ECDSA signing and verification, key derivation, ECDH, signature recovery and hashing with byte-identical results. A failing backend falls back to the TypeScript code. `@bsv/sdk/primitives/SyncCryptoConformance` checks a backend against known answers and the TypeScript implementation. With no backend registered, behavior is unchanged.

  Migration: No consumer migration is required. Applications that patch the SDK dist files for native cryptography can register a backend instead.

## [4.3.0] - 2026-12-15

- Transaction.fee(..., 'random') draws its change-split digit uniformly. Bytes 252-255 are discarded, so each digit 1-9 is equally likely. The logarithmic share formula, fee total and output order are unchanged.

  Migration: No consumer migration is required.

- Wallet hosts can review exact action costs, journal signing, grant scoped session access and verify account revisions. Storage preserves interrupted submissions and synchronization checkpoints. PeerPay and authenticated HTTP clients can recover original payments with opt-in receipts and order lookup.

  Migration: Existing wire calls remain supported. Hosts and applications can see these stricter results: - A standing spending authorization has no expiry. A grant with a nonzero `expiry` is rejected, for a single or a grouped spending approval. Omit `expiry` or use a one-time payment approval. - A permission `requestID` is an opaque, single-use identifier. Do not parse it or reuse it for a later prompt. - `signAction` through the permissions manager signs only caller inputs that declared an `unlockingScriptLength` in `createAction`. The supplied unlocking script cannot exceed that length. - A device with a saved UMP checkpoint accepts only a verified successor of that revision. Supply `readPredecessor` when the overlay omits the parent transactions of a mined renewal. - Recoverable PeerPay needs a wallet that returns the complete source chain up to each proof for a deferred action. A partial preview is refused before signing. - A new action cannot name a `sendWith` transaction that already waits in another queued broadcast group. If detected before storage, the action stays an unsigned draft. Abort it by reference or let the monitor expire it. If another writer claims the group after this check, the new signed member stays in `nosend` until handoff. Reconcile its status before cancellation. Never issue a replacement while submission is uncertain. Use a compatible SDK for reviewed actions. Configure durable journals and a read-only authenticated order lookup before enabling HTTP recovery. Enable peer receipts only with participating wallets. Reconcile uncertain submissions before authorizing another action. No schema migration is required.

## [4.2.3] - 2026-12-10

- HTTPWalletJSON deserializes a code 5 answer from internalizeAction as WERR_REVIEW_ACTIONS. The review is bound to the transaction bytes captured when the call is issued, so a later change to the caller's args does not rebind it, and the review does not accept tx or noSendChange.

  Migration: No consumer migration is required. Callers of internalizeAction that previously saw an invalid error-code exception for this answer now receive WERR_REVIEW_ACTIONS.

## [4.2.2] - 2026-12-03

- Transaction.verify() and the default Spend interpreter reject a signature whose sighash omits SIGHASH_FORKID, the same requirement the node enforces. Callers that pass verifyFlags keep the previous rule: the bit is required only when that set includes it. Signatures produced by the SDK, public types and wallet wire formats are unchanged.

  Migration: A caller that verifies a pre-fork signature through Transaction.verify() or Spend without verifyFlags must pass an explicit verifyFlags set that omits SIGHASH_FORKID. No other migration is required.

- HTTPWalletJSON keeps typed isError envelopes, including WERR_REVIEW_ACTIONS, WERR_INVALID_PARAMETER and WERR_INSUFFICIENT_FUNDS. An HTTP 400 JSON object without isError and with a string message of at most 4096 UTF-8 bytes now throws an Error whose message includes that text and HTTP status 400. A string name and code of at most 128 characters are copied onto the error. Blank, non-string or oversized messages, non-400 statuses and isError envelopes keep their existing errors.

  Migration: No wire or call migration is required.

- Script.fromASM('') returns the empty script, so fromASM(toASM(script)) holds for a script with no chunks. An empty token from a leading, trailing or repeated space throws 'invalid ASM: empty token' instead of inserting an empty push. toASM() writes a zero-length push, including a non-minimal OP_PUSHDATA of length 0, as OP_0. In @bsv/wallet-helper, addOpReturnData writes an empty field as OP_0; the script bytes are unchanged.

  Migration: Valid single-spaced ASM needs no migration. A caller that used a blank ASM token as an empty push must write OP_0, OP_FALSE or 0.

- Apply explicit Spend verification flags consistently when the optional verifier is cold or declines a Script and the SDK evaluates it in TypeScript. Enforce the signature fork ID whenever the flag is enabled, using the node's implied strict encoding. Keep transaction and source-output Script literals unchanged during evaluation.

  Migration: When comparing Script verdicts, provide identical verification flags, including the applicable era flags for the spending block and source output. No API, wire, or stored-data migration is required.

## [4.2.1] - 2026-12-01

- createAction refuses an input that omits unlockingScript and sets unlockingScriptLength to 0. The field is a BRC-100 PositiveInteger (minimum 1); lengths of 1 and above remain accepted. An empty unlockingScript is still refused as a hexadecimal string, before the length check.

  Migration: No wire, storage or schema migration is required. A caller that sent unlockingScriptLength 0 must send a length of at least 1 or supply the script.

## [4.2.0] - 2026-11-26

- HTTPSOverlayBroadcastFacilitator.send now rejects a non-2xx answer with OverlayBroadcastHTTPError, which keeps the HTTP status and the first 8 KiB of the response body while the message stays 'Failed to facilitate broadcast'. The body is untrusted, server-controlled text: do not render it as HTML or log it unescaped. validateSTEAK is now exported.

  Migration: No consumer migration is required.

- When a certificate request is embedded in an initialResponse, Peer holds that session's general messages,
  bounded at 30 seconds, until its own answer has been sent or has ended without one; certificates-received
  listeners still run first and can prevent disclosure. A new opt-in sendEmptyCertificateResponses option on
  Peer and AuthFetch answers such a request with an empty certificateResponse when the wallet holds no
  requested certificate; by default nothing is sent, as before.

  Migration: Embedded certificate requests: no API break and empty answers stay off by default. toPeer on a session whose embedded certificate answer is pending can be delayed, at most 30 seconds, by the wallet's certificate lookup; a send from inside a certificates-received listener is not held. Enable sendEmptyCertificateResponses only for servers that accept an empty answer: @bsv/auth-express-middleware replies 400 ERR_CERTIFICATES_REQUIRED and clears that session's active certificate request. go-sdk's Peer already sends empty answers and accepts them.

- LivePolicy accepts an optional second constructor argument { policyUrl, httpClient } so the fee rate can be read
  from any ARC-compatible /v1/policy endpoint through an injected HttpClient. The default endpoint, client
  resolution, caching, fallback and LivePolicy.getInstance() are unchanged.

  Migration: LivePolicy endpoint: no consumer migration is required; both options are optional and the default endpoint, client, cache and fallback rate are unchanged. To use another network, pass a configured LivePolicy to Transaction.fee() instead of relying on the default.

- Adds the opt-in LookupQueryOptions.wholeBeef (forwarded as LookupRequestOptions.wholeBeef): the HTTPS lookup
  facilitator omits X-Aggregation and reads the per-output JSON answer, keeping history a lookup service
  returns beyond each output's first proven transaction, which the aggregated answer drops; a binary answer to
  such a request counts as a rejection without a reputation penalty. Default lookups, SLAP discovery and
  outpoint deduplication are unchanged.

  Migration: Whole-BEEF lookups: no API, wire or data migration; the default is unchanged and callers opt in per query. A lookup service answering whole-BEEF queries with plain BEEF should put each output's subject last; callers that need the longest history from several hosts merge the onEvidence copies themselves.

- Adds SignedMessage.signWithWallet, which produces a BRC-77 signature through a WalletInterface
  (byte-compatible with SignedMessage.sign), and an optional expectedSigner option on SignedMessage.verify so a
  caller can require a particular signer. Existing calls and signatures are unchanged.

  Migration: SignedMessage: no consumer migration is required. signWithWallet and the expectedSigner option are additive, and three-argument verify calls behave as before. A caller that passes expectedSigner gets false, not a thrown error, for a designated-verifier signature by another key even when the recipient key is missing or wrong.

- Initial-response certificate validation accepts a zero-field proof when the initiating Peer's retained
  session request lists the certificate's type with an empty field array: the signed core, subject and
  requested certifier and type are checked, the keyring must be empty, null or omitted, and nothing is
  decrypted. validateCertificates gains an optional allowZeroFields argument, default false. An initial
  response on a responder session or after the handshake keeps the nonempty path, standalone zero-field
  responses stay refused, and a lost session snapshot is no longer backfilled from the mutable
  certificatesToRequest.

  Migration: Zero-field certificate proofs: existing validateCertificates callers keep the nonempty path unless they pass allowZeroFields true, which they should do only for a request they retained locally and bound to an authenticated message. A zero-field proof carries no keyring for the verifier and the initial-response signature does not cover certificates, so it shows that a valid certificate names the authenticated identity as subject, not that the holder presented it; do not call decryptFields on such a certificate. Behaviour change on the nonempty path: a session whose store lost its request snapshot no longer freezes a policy at authentication time, so later standalone certificate responses on that session are checked against the Peer's current certificatesToRequest. No API break, wire or stored-data change.

- StorageDownloader.download now throws StorageDownloadError, which keeps the existing messages and adds attempts: each advertised host tried, with a reason (http with its status, timeout, size, integrity, empty or network); an empty list means no host advertises the file. Adds the opt-in DownloaderConfig.timeoutMs per-host deadline (1 to 2147483647) covering the request and the body; a host that misses it has its request aborted and its body read cancelled, and the next host is tried. There is still no deadline by default. StorageDownloader reads a response with no WHATWG body stream (such as React Native fetch) through arrayBuffer() when the host declares a Content-Length within maxDownloadBytes, with the same size and hash checks; without one the host is recorded as a size failure and the next host is tried. StorageUploader reads such provider replies through arrayBuffer() too. Native fetch responses keep the streamed path. Additive only.

  Migration: No consumer migration is required.

- StorageUploader again treats an upload reply without requiredHeaders as no extra upload headers, so paid uploads to go-uhrp-storage-server hosts no longer fail after payment. A present requiredHeaders, including null, is validated as before.

  Migration: No consumer migration is required.

- StorageUploader.publishFile now sends the provider's required content-type header in place of the file's own type, so signed upload URLs that cover content-type no longer reject the PUT with 403. With no required content type the file's type is still sent.

  Migration: No consumer migration is required.

- Add optional BroadcastResponse.txStatus and BroadcastResponse.arcStatus, set by Teranode and ARC when the service reports them and kept by validateBroadcastResult. Teranode.broadcast now reads ARC-style status bodies: a JSON body with a txStatus is read with ARC's rules and the result carries it as data. RECEIVED stays a success but means received, not yet validated, and may still be rejected. A well-formed competingTxs list is carried as ARC carries it, and ARC reads competingTxs: null, which ARC sends when nothing competes, as no competing transactions instead of ERR_INVALID_RESPONSE. A non-2xx keeps its HTTP code and description and adds the body's ARC status, txStatus and detail under more. A bare 2xx with no body, OK or any non-status body is unchanged, so plain Teranode nodes see the same result.

  Migration: Behaviour change: a 2xx body reporting a status in ARC's failure set (REJECTED, DOUBLE_SPEND_ATTEMPTED, INVALID, MALFORMED, MINED_IN_STALE_BLOCK), a txStatus naming an orphan, or another well-formed txid is now a failure, with code txStatus and more { txStatus, arcStatus, competingTxs } (or ERR_TXID_MISMATCH). Callers that treated every 2xx Teranode answer as success must handle that failure result. Callers that need certainty for RECEIVED check txStatus or poll the service (GET /tx/{txid}).

- Export transactionSize, transactionInputSize, transactionOutputSize and varUintSize so a fee can be estimated from script lengths before a transaction is built; SatoshisPerKilobyte sizes through the same function with identical results.

  Migration: No consumer migration is required.

## [2.1.4] - 2026-05-26

### Fixed

- `Mnemonic.fromString()` now validates the input phrase at parse time and throws if it is not a
  valid BIP-39 mnemonic (unknown words, wrong length, or bad checksum). Previously the method
  accepted any string and the error only surfaced later when `toSeed()` was called.

---

## [2.1.3] - 2026-05-23

### Added

- Opt-in `AsyncSessionManager` for auth peers that need async session-store backends; the default
  `SessionManager` remains sync so existing callers are unaffected.

### Changed

- `AbortActionResult.aborted` is now typed `boolean` (was the literal `true`). Wallets implementing
  the BRC-100 interface may return `aborted: false` when they refuse to abort an action because the
  underlying transaction is positively confirmed on chain. Recommended caller follow-up is
  `internalizeAction`. Network-unreachable conditions still return `aborted: true` — refusal is
  reserved for positive on-chain confirmation. Source:
  `packages/sdk/src/wallet/Wallet.interfaces.ts`.
- `HTTPSOverlayLookupFacilitator.lookup()` now enforces a hard wall-clock timeout; deadline + error
  helpers extracted to keep cognitive complexity within Sonar's threshold.
- Content-Type detection for octet-stream lookup responses is now normalized (case/whitespace
  tolerant).

### Fixed

- Coinbase transaction validation condition + added immature/mature coinbase spend test cases.
- `stringifyErrorValue` no longer wraps unknown branches in `String()` (S6551); added branch
  coverage for lookup error normalisation.

---

## [2.1.2] - 2026-05-20

### Changed

- Refactored `HTTPSOverlayLookupFacilitator.lookup` + `mergeAnswer` (extracted
  `parseOctetStreamLookup`, `extractAtomicOutputs`, `resolveTxIdForOutput`) to bring cognitive
  complexity under Sonar's 15-line threshold.
- `ContactsManager`: use `??=` for `inFlightLoad`; flip negated `identityKey` check.
- `SymmetricKey`: drop unused `err` binding in native AES-GCM catch.
- `LookupResolver`: drop unnecessary `LookupAnswer` cast in `lookupHostWithTracking`.

### Removed

- `debug/profiler.ts` and all `plog`/`pstart` instrumentation — the RN perf work is done and the
  spans were a development aid, not part of the public API.

### Added

- `IdentityClient` branch coverage: contacts-miss paths, parallel hit/miss, legacy boolean opt-in,
  `overrideWithContacts` precedence, `parseIdentities` batched path, `scheduler.yield` fallback.
  Line coverage now 99.5%.

---

## [2.1.1] - 2026-05-17

### Added

- `LookupResolver.query()` accepts an optional `LookupQueryOptions` argument with two new knobs:
  `graceMs` (override the per-call grace window between the first responder and resolution; default
  still 80 ms) and `softTimeoutMs` (resolve early with whatever has arrived once any host has
  answered or the soft timeout has elapsed).
- `LookupResolver.query$()` — async-iterable form of `query`. Emits a cumulative `outputs` snapshot
  after the grace window, then re-emits whenever a late host returns additional outputs, and a final
  `isFinal: true` emission once every in-flight host has settled.
- `LookupAnswerProgress` envelope on each `query$()` emission carries `txIds`, `isFinal`,
  `hostCount`, and `completedHosts` so callers can render "still gathering from X more hosts" UI.
- `IdentityClient.resolveByIdentityKey` and `IdentityClient.resolveByAttributes` accept an
  options-object form with `parallel?: boolean` to keep the legacy parallel behavior when a fresh
  overlay answer alongside the contact record is required.

### Changed

- `HTTPSOverlayLookupFacilitator.lookup()` default per-host timeout dropped from 5 s to 2 s. Real
  user-abandonment threshold is ~2 s; hosts that can't beat it add latency we never collect on.
- `IdentityClient.resolveByIdentityKey` / `resolveByAttributes` now short-circuit on a contacts hit
  by default: the overlay is **not** queried when a matching contact already exists. Callers that
  want both run can opt in with `{ parallel: true }`.

---

## [2.1.0] - 2026-05-04

### Changed

- Published `@bsv/sdk` from the `ts-stack` monorepo release workflow for the first time.

---

## [2.0.14] - 2026-04-22

### Added

- Added multi-provider storage uploads with `DEFAULT_UHRP_SERVERS`, configurable `resilienceLevel`, and public `StorageUploader.estimateCost()` quote previews.
- Added `RenewResiliencyError` to surface partial per-host renewal outcomes when a multi-host renewal does not meet the required resilience threshold.

### Changed

- Updated `StorageUploader.publishFile()` to collect bounded cheapest-first quotes and upload to the cheapest hosts until the resilience target is met.
- Updated storage lookup, listing, and renewal flows to support host-scoped multi-host management for resilient uploads.

---

## [2.0.13] - 2026-03-19

### Added

- `MerklePath.extract(txids: string[]): MerklePath` — given a compound `MerklePath` (e.g. a full-block path with all txids at level 0, or any trimmed compound path), extracts a minimal compound proof covering only the requested transaction IDs.
  - For each txid the method walks every tree level and reconstructs the required sibling hashes using `findOrComputeLeaf`, correctly handling odd-level Bitcoin Merkle duplication at every height.
  - The resulting per-txid proofs are combined with `combine()` (which also calls `trim()`) into a single compact compound path.
  - The extracted path is verified against the source path's Merkle root before being returned; a mismatch throws.
  - Typical usage: build a full-block compound path once, then call `extract` to hand lightweight sub-proofs to individual transaction consumers without retaining the full block data.
  - 7 new tests added to `MerklePath.test.ts` covering: single-txid extraction, multi-txid extraction, hex round-trip, size reduction, extraction from a trimmed multi-level compound path, empty-input error, and unknown-txid error.

---

## [2.0.10] - 2026-03-17

### Fixed

- **OP_RIGHT** (0xb5): Fixed incorrect slice — `buf.slice(size - len, len)` was returning the wrong bytes; corrected to `buf.slice(size - len)` to match the node's `data.shrink(size-len, len)`.
- **OP_VER** (0x62): Changed encoding from script-number to 4-byte little-endian, matching the node's `to_le(tx_version, val.data())`.
- **OP_VERIF / OP_VERNOTIF** (0x65, 0x66): Updated version comparison to use 4-byte little-endian encoding (matches only when the stack item is exactly 4 bytes), consistent with the node's Chronicle-era implementation.
- Removed OP_NOP11–OP_NOP77 from the interpreter's NOP handler; in node v1.2.0 opcodes >= `FIRST_UNDEFINED_OP_VALUE` (0xba) return `SCRIPT_ERR_BAD_OPCODE`. These byte values are retained in `OP.ts` solely for ASM serialisation round-trips.

### Added

- Canonical opcode alias names from node v1.2.0: `OP_CHECKLOCKTIMEVERIFY` (0xb1), `OP_CHECKSEQUENCEVERIFY` (0xb2), plus Chronicle-restored aliases `OP_SUBSTR` (0xb3), `OP_LEFT` (0xb4), `OP_RIGHT` (0xb5), `OP_LSHIFTNUM` (0xb6), `OP_RSHIFTNUM` (0xb7).
- `ChronicleOpcodes.test.ts` — 74 new tests based on the [bitcoin-sv node v1.2.0 chronicle_upgrade_tests](https://github.com/bitcoin-sv/bitcoin-sv/tree/172c8fa38cce30cf4df0327b33c7418ea6289de8/test/functional/chronicle_upgrade_tests) covering:
  - OP_VER 4-byte LE encoding and version matching
  - OP_VERIF / OP_VERNOTIF branching with exact 4-byte comparison
  - Restored Chronicle opcodes: OP_SUBSTR, OP_LEFT, OP_RIGHT, OP_2MUL, OP_2DIV, OP_LSHIFTNUM, OP_RSHIFTNUM
  - Undefined opcodes (>= 0xba) correctly error instead of acting as NOPs
  - Valid NOPs (OP_NOP1, CLTV, CSV, NOP9, NOP10) still function
  - OP_LEFT + OP_RIGHT composition round-trip via OP_CAT
  - Edge cases for version matching and script number sizes

---

## [2.0.9] - 2026-03-16

### Added

- `Transaction.preimage()` method — returns the sighash preimage for a given input index, signature scope (default `SIGHASH_FORKID | SIGHASH_ALL`), and optional subscript.

### Fixed

- `TransactionSignature` was not exported as a default export, causing incorrect named-import usage in `Spend.ts` and downstream consumers; corrected to `export default class TransactionSignature`.
- Export `SignatureHashCache` type from `primitives/index.ts` so consumers can reference it without reaching into internals.

---

## [2.0.8] - 2026-03-16

### Fixed

- Added explicit `type` import for `WalletInterface`, `DescriptionString5to50Bytes`, and `CreateActionOptions` in `Transaction.ts` to prevent downstream TypeScript build errors when consuming `@bsv/sdk` (e.g. from `@bsv/wallet`).
- Fixed `MockWallet` class in `Transaction.test.ts` that used an invalid `implements Partial<WalletInterface>` clause, causing type errors under strict compilation. Replaced with `as unknown as WalletInterface` casts at call sites.

---

## [2.0.7] - 2026-03-10

### Fixed

- `OP_LSHIFT` in the `Spend` script interpreter now correctly truncates the result to the original operand's byte length by masking off overflow MSBs, preventing incorrect stack values when shifts produce more bytes than the input (e.g. `0x6A09E667 << 30` now yields `0xC0000000` instead of overflowing to 8 bytes).

---

## [2.0.6] - 2026-03-07

### Fixed

output tag normalization across createAction and listOutputs.

---

## [2.0.5] - 2026-02-27

### Fixed

- LookupResolver: Reduced the post-first-response grace window for overlay host aggregation from 200ms to 80ms to improve lookup latency.
- Overlay lookup path: Removed remaining fixed post-first-response delay bottlenecks; only request timeouts and host backoff remain.

---

## [2.0.4] - 2026-02-17

### Fixed

- Fix authenticated requests hanging on stale sessions — `Peer.handleIncomingMessage` no longer swallows errors, allowing proper HTTP error responses and client-side recovery.
- Tighten `AuthFetch` retry to HTTP 401 only (was `< 500`), preventing unsafe retries of non-idempotent requests after 500 errors.
- Skip sending empty `certificateResponse` messages that raced with `certificateRequest` on the same nonce key, corrupting server-side handle routing.
- Allow empty certificate lists in `Peer.processCertificateResponse` without throwing.
- Add 30-second timeout to `AuthFetch.sendCertificateRequest` with listener cleanup.

---

## [2.0.3] - 2026-02-12

### Changed

- LookupResolver: First-responder SLAP resolution — resolve as soon as any tracker returns valid hosts
- LookupResolver: Grace window (200ms) for host queries — prevents slow hosts from blocking lookups
- ContactsManager: Parallelized `wallet.decrypt` calls via `Promise.allSettled`
- IdentityClient: Parallelized contacts + overlay discovery in `resolveByIdentityKey` via `Promise.all`
- TopicBroadcaster: Added 5-minute cache with concurrent request deduplication for SHIP host lookups

---

## [2.0.2] - 2026-02-09

### Changed

- Prioritize Cicada over JSON substrate in WalletClient.

---

## [2.0.1] - 2026-02-04

### Changed

- Optimized `Script.findAndDelete` to avoid per-chunk script serialization.
- Expanded `findAndDelete` benchmarks to cover mixed scripts with varied sizes and match ratios.
- Added tests for `findAndDelete` covering repeated matches, `OP_RETURN` data, and `PUSHDATA2` payloads.

## [2.0.0] - 2026-02-04

### Added

- Support for the Chronicle protocol udpate: opcodes, OTDA, relaxed malleability, SIGHASH_CHRONICLE.
- Implemented new `Transaction.completeWithWallet()` method that provides complete BRC-100 wallet integration for transaction funding, signing, and broadcasting.
- Added the remittance manager system with identity flows, state machine + event hooks, and a Basic BRC-29 module plus a remittance getting started guide.
- Utils toUint8Array (like toArray, but also accepts Uint8Array input and output is always Uint8Array)
- Beef toUint8ArrayAtomic (like toBinaryAtomic but result is Uint8Array)

### Changed

- UTF8 encoding and decoding is now TextEncoder and TextDecoder based, and therefore standard. Previously we had a custom implementation which did thinks slightly differently, which caused issues when connecting client sand servers which use different languages. May cause a difference in HMAC calculation and therefore major version number is appropriate.
- BEEF and AtomicBEEF types are now EITHER Byte[] OR Uint8Array. BREAKING CHANGE. Requires code to convert to single type, possibly using new toUint8Array Utils method.
- Migrate ReaderUint8Array from wallet-toolbox to ts-sdk Utils to support Uint8Array binary format in Beef and Transaction.
- Utils toHex now handles Uint8Array input
- Beef mergeRawTx, mergeBeef now handle Uint8Array input
- Beef fromBinary now accepts Uint8Array
- Beef fromReader now accepts ReaderUint8Array
- BeefTx constructor now accepts Uint8Array
- BeefTx fromReader now accepts ReaderUint8Array
- MerklePath fromReader now accepts ReaderUint8Array
- Transaction.fromBEEF and fromAtomicBEEF now use BEEF type instead of number[]
- Transaction fromReader now accepts ReaderUint8Array
- Transaction fromEF now accepts Uint8Array
- Beef.test.ts now tests toUint8ArrayAtomic result bytes are equal to toBinaryAtomic

### Fixed

- The session nonce was not being used correctly in the initial response message. Specifically the base64 string nonces were being concatenated as strings prior to decode, which sometimes lead to only reading the first of the two values because of a terminating "=" character in the first nonce. Reported by Freddie in https://github.com/bsv-blockchain/ts-sdk/security/advisories/GHSA-vjpq-xx5g-qvmm

---

## [1.10.4] - 2026-02-04

### Fixed

- Fixed TypeScript compilation errors in `Peer.ts` where optional `sessionNonce` property was passed to methods expecting non-nullable strings.
- Fixed test for certificate gating to properly prevent auto-response during certificate validation.

---

## [1.10.3] - 2026-01-26

- Updates to Transaction, MerklePath, Beef, BeefTx to support Uint8Array serialization.

- Added ReaderUint8Array to Utils
- Added WriterUint8Array to Utils

---

## [1.10.2] - 2026-01-21

- Added a default fallback for identity resolution when a wallet is not available.

---

## [1.10.1] - 2026-01-08

### Security

- Checkpoint for Trail of Bits security review, details in [Security Review Project](https://github.com/orgs/bsv-blockchain/projects/10).

---

## [1.9.31] - 2025-12-29

### Security

- Documented the use of table-based AES and AES-GCM implementations and their associated cache-timing considerations as part of a TOB-5 security review.
- Clarified that applications requiring strict side-channel resistance should use platform-native cryptography APIs or vetted constant-time libraries.

---

## [1.9.30] - 2025-12-18

### Added

- Added constant-time scalar multiplication (`mulCT`) for elliptic curve points.
- Added comprehensive unit tests for constant-time scalar multiplication, including generator and non-generator points, negative scalars, and edge cases.
- Expanded test coverage across Point, ECDSA, PublicKey, and PrivateKey to validate correctness and edge-case behavior.

### Changed

- Updated ECDSA signing to use constant-time scalar multiplication internally.
- Refactored elliptic curve scalar multiplication internals to improve timing consistency without changing public APIs.

### Fixed

- Fixed incorrect handling of negative scalars during BigInt conversion in scalar multiplication.
- Corrected discrepancies between constant-time and variable-time scalar multiplication results.
- Ensured scalar multiplication by zero and point-at-infinity cases behave correctly and consistently.

### Security

- Reduced timing side-channel risk in elliptic curve scalar multiplication paths by introducing constant-time algorithms (TOB-4).

---

## [1.9.29] - 2025-12-12

### Added

- Introduced constantTimeEquals() utility for timing-safe byte comparisons.
- Added new unit tests covering constant-time comparison behavior, TOTP validation paths, and ProtoWallet HMAC verification.

### Changed

- Updated TOTP validation logic to compare passcodes using constant-time comparison.
- Updated ProtoWallet HMAC verification to avoid string comparison and instead use constant-time byte comparison.

### Fixed

- Ensured incorrect but same-length HMACs correctly fail validation through secure comparison logic.
- Fixed timing-side-channel vulnerability (TOB-8) where secrets and HMAC outputs were previously compared using ===.

### Security

- Hardened TOTP and HMAC verification paths against timing attacks by replacing all secret-derived comparisons with constant-time equivalents.

---

## [1.9.28] - 2025-12-11

### Added

- Add getBytes64 helper for 64-bit length fields.
- Added long ciphertext test case.

### Changed

- Changed AESGCM to use Uint8Arrays instead of number[] for all inputs and outputs for optimization.

### Fixed

- Use 64-bit length encoding for GHASH inputs.

---

## [1.9.27] - 2025-12-11

### Fixed

- Addressed TOB-24: hardened elliptic-curve point validation across `fromDER`, `fromX`, and `fromJSON`.
- Added bigint-secure curve equation checking to `Point.validate()`.
- Fixed modular sqrt and pow logic (`biModSqrt`, `biModPow`) to correctly detect invalid X coordinates.
- Ensured consistent `Invalid point` errors for malformed input.
- Added negative tests and roundtrip validation tests.

---

## [1.9.26] - 2025-12-10

### Security

- Addressed TOB-25 by adding explicit ECDSA and elliptic-curve regression tests
  ensuring correct propagation and handling of the point at infinity during
  scalar multiplication and signature verification.
  These tests prevent regressions where invalid infinity points could be
  incorrectly treated as valid curve points.

---

## [1.9.25] - 2025-12-09

### Added

- Documentation disclaimer for our specific AESGCM implementation of padding for additional authenticated data (AAD) and ciphertext.

### Removed

- Removed support for additional authenticated data (AAD) padding in AESGCM.

---

## [1.9.24] - 2025-12-09

### Fixed

- Addressed TOB-20: clarified and corrected byte-order helper behavior in
  `Hash.ts`.
  - The original `htonl()` implementation (a byte-swap) is now formally
    exposed as `swapBytes32()` for clarity.
  - Introduced `realHtonl()`, which applies true host-to-network conversion
    based on runtime endianness.
  - Added `isHostLittleEndian` export to ensure deterministic behavior and
    allow complete test coverage.

### Added

- Comprehensive unit tests for `swapBytes32()`, `realHtonl()`, and all
  32-bit edge cases, including simulated big-endian environments.

### Security

- TOB-20 remediation ensures byte-order correctness for PBKDF2, SHA-family
  padding, and any future code paths relying on word-level endian handling.

---

## [1.9.23] - 2025-12-08

### Fixed

- Implemented strict infinity normalization for JacobianPoint, ensuring
  all infinity representations (`null`, `"0"`, or BigNumber(0)) are treated
  canonically and compare equal (TOB-18).
- Gracefully handle encoding of the point at infinity (TOB-19).
  `Point.encode()` now returns the SEC1-compliant `0x00` encoding instead
  of triggering internal assertions when coordinates are null.

### Security

- Addressed TOB-18 and TOB-19: eliminated assertion failures and ensured
  standards-compliant behavior for malformed or edge-case elliptic curve
  point objects.

---

### [1.9.22] - 2025-12-04

### Changed

- Removed the export of DRBG from the package.
- Added disclaimer to DRBG documentation.

---

### [1.9.21] - 2025-12-04

### Security

- Implemented strict validation for hex string parsing across the codebase,
  addressing TOB-21.  
  Non-hex characters now cause an immediate error instead of being silently
  discarded, preventing message-forgery scenarios.

### Fixed

- Rewrote the `toArray` and `hexToArray` conversion logic to enforce strict
  hexadecimal input handling rather than permissive filtering.
- Corrected UTF-8 decoding behavior to ensure invalid byte sequences produce
  a single `U+FFFD` replacement character as specified.
- Updated all internal hash and array conversion utilities to maintain consistent
  behavior with strong input validation.

---

### [1.9.20] - 2025-12-02

### Security

- Corrected ECDSA nonce range validation to strictly follow the specification.
  The implementation now correctly accepts `k = 1` and `k = n-1` when generating or
  validating nonces, resolving the issue raised in TOB-23.

### Fixed

- Updated both locations in the ECDSA sign function where the incorrect bound
  check was performed, ensuring consistent and standards-compliant behavior.

---

### [1.9.19] - 2025-12-02

### Added

- Added DRBG checks for entropy and nonce length to ensure uniqueness of generated sequences.

### Changed

- Tests for DRBG was fully rewritten and expanded upon.

---

### [1.9.18] - 2025-12-02

### Added

- Added checks for messages that are too long for the hash function.

### Changed

- Changed the Hash class to use BigInt for padding.
- Changed the way padding is calculated for big endian and little endian.

---

### [1.9.17] - 2025-12-01

### Added

- Added bound checking in the toUTF8 function to prevent buffer overflows.

---

### [1.9.16] - 2025-12-01

### Added

- AES unpadding of keys.

---

### [1.9.15] - 2025-12-01

### Added

- AESGCM checks for initialization vector and key length for both encryption and decryption.

---

### [1.9.14] - 2025-12-01

### Added

- Added a standalone secp256r1 (P-256) BigInt implementation with ECDSA signing, verification, and tests.

---

### [1.9.13] - 2025-12-01

### Added

- Changed the toArray function to throw on invalid base64 strings.

---

### [1.9.12] - 2025-12-01

### Added

- Added decryption validation to SymmetricKey.

---

### [1.9.11] - 2025-11-24

### Removed

- Removed dependency on react-native-get-random-values polyfill from Random.ts

---

### [1.9.10] - 2025-11-17

### Added

- Added `Certificate.fromObject` method for creating Certificate instances from plain objects.

---

### [1.9.9] - 2025-11-15

### Fixed

- Ensured `OP_LSHIFT` and `OP_RSHIFT` maintain the original stack element endianness and added regression tests covering the bug.

---

### [1.9.8] - 2025-11-15

### Added

- Added WalletLoggerInterface with change to validationHelpers to inject logging into wallet requests.

---

### [1.9.7] - 2025-11-14

### Added

- Added handling of already spent transactions for the identity client's revoke method.
- Added originator checks for all methods that may try to create a new wallet.

---

### [1.9.6] - 2025-11-13

### Added

- Script interpreter now routes script numbers through bigint-only paths (stack indexing, bit shifts, split/num2bin sizing, and CHECKMULTISIG counters) to avoid JS safe-number limits while keeping checks accurate.

---

### [1.9.5] - 2025-11-13

### Added

- Added support for revoking certificate revelation.

---

### [1.9.3] - 2025-11-11

### Added

- Added `withDoubleSpendRetry` overlay tool to retry broadcast with resolved competing transactions.
- Updated GlobalKVStore to use `withDoubleSpendRetry` in set/remove operations.

---

### [1.9.2] - 2025-11-11

### Fixed

- Fixed bug with RegistryClient definition removal.
- Added support for updating existing registry definitions.

---

### [1.9.1] - 2025-11-10

### Fixed

- Added support for originator param in LocalKVStore wallet calls.

---

### [1.9.0] - 2025-11-09

### Added

- Faster serialization and caching improvements
- Use node- and browser-specific fast-paths opportunistically
- Cache signatures in Spend to avoid repeated verifications
- Cache serialized values and use Uint8Array in more places
- These changes are not intended to be breaking, but a minor version increment is performed out of an abundance of caution

---

### [1.8.13] - 2025-11-06

### Added

- LookupResolver: Support for custom overlay ranking to allow for expedited lookups and reputation tracking.

---

### [1.8.12] - 2025-11-06

### Fixed

- **WalletError**: unknownToJson now using isError and name rather than constructor.name

---

### [1.8.11] - 2025-10-30

### Fixed

- **Transaction**: Default sequence value changed from 0 to 0xffffffff (max sequence) for transaction inputs in serialization and script validation. This aligns with the default set within the preimage calculation. This change ensures that the transaction is marked as final by default, which is the expected behavior for most transactions. addInput had this build in already, this extends that to the constructor approach.

---

### [1.8.10] - 2025-10-28

### Added

- WalletClient argument validation methods to throw WERR_INVALID_PARAMETER errors.
- validationHelpers functions exported under Validation.
- Support for WERR_INVALID_PARAMETER and WERR_INSUFFICIENT_FUNDS errors through HTTPWalletJSON

---

### [1.8.9] - 2025-10-27

### Fixed

- Default fetch binding now works in more environments.

---

### [1.8.8] - 2025-10-22

### Added

- **GlobalKVStore**: Support for tags in set/get operations

---

### [1.8.7] - 2025-10-22

### Fixed

- **Auth**: Peer transport now preserves detailed `SimplifiedFetchTransport` errors instead of replacing them with generic peer send failures.
- Improved error handling when payments are involved

---

### [1.8.5] - 2025-10-21

### Added

- **LookupResolver**: Support compact binary return format

---

### [1.8.4] - 2025-10-20

### Added

- **LookupResolver**: Validate format of all host overrides.

### [1.8.3] - 2025-10-16

### Added

- **Random**: New random number generator that works across all JavaScript environments.

---

### [1.8.2] - 2025-10-03

### Added

- **GlobalKVStore**: Added import for GlobalKVStore.

---

### [1.8.1] - 2025-10-02

### Added

- **GlobalKVStore**: New global key-value storage system using overlay services to track key-value pairs
  - Full CRUD operations: `get()`, `set()`, `remove()` with PushDrop token outputs
  - Flexible query system supporting key, controller, and protocolID parameters
  - Optional history tracking with `Historian` integration for chronological value chains
  - Optional token data inclusion for transaction details and BEEF access
  - Atomic operations with key-based locking for concurrent safety
- **Historian**: Overlay tool for building chronological history by traversing transaction input ancestry and interpreting outputs with provided interpreter functions.

---

### [1.8.0] - 2025-10-02

### Added

- Added `secure-json-api` substrate to allow for HTTPS JSON API communication.

### Changed

- Changed the way in which the substrates attempt to connect to speed up the decision by 20x. Now all substrates are tried in parallel and the first successful one is used. XDM is attempted if all else fails because the delayed caused by absence would otherwise be 200ms.

---

### [1.7.8] - 2025-10-02

### Added

- **LivePolicy fee model**: New dynamic fee model that fetches current rates from ARC GorillaPool API (`https://arc.gorillapool.io/v1/policy`) with intelligent caching and fallback mechanisms

---

### [1.7.7] - 2025-09-19

### Added

- Atomic BEEF bemchmark for long chains
- Performance enhancements when dealing with long BEEF chains

---

### [1.7.6] - 2025-09-09

### Fixed

- Set the originator of AuthFetch within the constructor so it properly uses originator.

---

### [1.7.5] - 2025-09-08

### Fixed

- Plumbed originator through Peer and AuthFetch to pass to WalletInterface calls.
- Updated IdentityClient to support limit on getContacts, and only request locking scripts to increase performance.

---

### [1.7.4] - 2025-09-08

### Fixed

- Use shared lookup resolver to benefit from competent host caching.

---

### [1.7.3] - 2025-09-05

### Fixed

- Fixed bug with LookupResolver default fetch in browser.

---

### [1.7.2] - 2025-09-05

### Changed

- Cache lookup resolver state for faster overlay operations

---

### [1.7.1] - 2025-09-03

### Changed

- Support overriding identity resolution results with personal contacts in IdentityClient.discoverByIdentityKey and IdentityClient.discoverByAttributes

---

### [1.7.0] - 2025-09-03

### Changed

- Use Uint8Array for storage instead of number arrays
- Support chunked hashing for more efficient uploads and downloads of large data

---

### [1.6.26] - 2025-09-02

### Fixed

- Fixed bug with ContactsManager caching system.

---

### [1.6.25] - 2025-09-02

### Added

- IdentityClient now supports saving, getting, and removing encrypted personal contacts.
- SPV verification bugfix

---

### [1.6.24] - 2025-08-19

### Fixed

- Modified Script.writeBin so that when passed an empty array the chunk is correctly written as OP_0 when toASM() is called

---

### [1.6.23] - 2025-08-13

### Change

- ListOutputsArgs offset is now number, negative values sort newest first, newest output is offset -1.

---

### [1.6.22] - 2025-08-06

### Fixed

- TOB-BSV-2: Fix vulnerability in toKeyShares function which allowed for repeated x-coordinates and zeroed x-coordinates which would have lead to privateKey leaks and unrecoverable shares.
- Fix platform specific build errors on Apple Silicon

---

## [1.9.30] - 2025-12-18

### Added

- Added constant-time scalar multiplication (`mulCT`) for elliptic curve points.
- Added comprehensive unit tests for constant-time scalar multiplication, including generator and non-generator points, negative scalars, and edge cases.
- Expanded test coverage across Point, ECDSA, PublicKey, and PrivateKey to validate correctness and edge-case behavior.

### Changed

- Updated ECDSA signing to use constant-time scalar multiplication internally.
- Refactored elliptic curve scalar multiplication internals to improve timing consistency without changing public APIs.

### Fixed

- Fixed incorrect handling of negative scalars during BigInt conversion in scalar multiplication.
- Corrected discrepancies between constant-time and variable-time scalar multiplication results.
- Ensured scalar multiplication by zero and point-at-infinity cases behave correctly and consistently.

### Security

- Reduced timing side-channel risk in elliptic curve scalar multiplication paths by introducing constant-time algorithms (TOB-4).

---

## [1.9.29] - 2025-12-12

### Added

- Introduced constantTimeEquals() utility for timing-safe byte comparisons.
- Added new unit tests covering constant-time comparison behavior, TOTP validation paths, and ProtoWallet HMAC verification.

### Changed

- Updated TOTP validation logic to compare passcodes using constant-time comparison.
- Updated ProtoWallet HMAC verification to avoid string comparison and instead use constant-time byte comparison.

### Fixed

- Ensured incorrect but same-length HMACs correctly fail validation through secure comparison logic.
- Fixed timing-side-channel vulnerability (TOB-8) where secrets and HMAC outputs were previously compared using ===.

### Security

- Hardened TOTP and HMAC verification paths against timing attacks by replacing all secret-derived comparisons with constant-time equivalents.

---

## [1.9.28] - 2025-12-11

### Added

- Add getBytes64 helper for 64-bit length fields.
- Added long ciphertext test case.

### Changed

- Changed AESGCM to use Uint8Arrays instead of number[] for all inputs and outputs for optimization.

### Fixed

- Use 64-bit length encoding for GHASH inputs.

---

## [1.9.27] - 2025-12-11

### Fixed

- Addressed TOB-24: hardened elliptic-curve point validation across `fromDER`, `fromX`, and `fromJSON`.
- Added bigint-secure curve equation checking to `Point.validate()`.
- Fixed modular sqrt and pow logic (`biModSqrt`, `biModPow`) to correctly detect invalid X coordinates.
- Ensured consistent `Invalid point` errors for malformed input.
- Added negative tests and roundtrip validation tests.

---

## [1.9.26] - 2025-12-10

### Security

- Addressed TOB-25 by adding explicit ECDSA and elliptic-curve regression tests
  ensuring correct propagation and handling of the point at infinity during
  scalar multiplication and signature verification.
  These tests prevent regressions where invalid infinity points could be
  incorrectly treated as valid curve points.

---

## [1.9.25] - 2025-12-09

### Added

- Documentation disclaimer for our specific AESGCM implementation of padding for additional authenticated data (AAD) and ciphertext.

### Removed

- Removed support for additional authenticated data (AAD) padding in AESGCM.

---

## [1.9.24] - 2025-12-09

### Fixed

- Addressed TOB-20: clarified and corrected byte-order helper behavior in
  `Hash.ts`.
  - The original `htonl()` implementation (a byte-swap) is now formally
    exposed as `swapBytes32()` for clarity.
  - Introduced `realHtonl()`, which applies true host-to-network conversion
    based on runtime endianness.
  - Added `isHostLittleEndian` export to ensure deterministic behavior and
    allow complete test coverage.

### Added

- Comprehensive unit tests for `swapBytes32()`, `realHtonl()`, and all
  32-bit edge cases, including simulated big-endian environments.

### Security

- TOB-20 remediation ensures byte-order correctness for PBKDF2, SHA-family
  padding, and any future code paths relying on word-level endian handling.

---

## [1.9.23] - 2025-12-08

### Fixed

- Implemented strict infinity normalization for JacobianPoint, ensuring
  all infinity representations (`null`, `"0"`, or BigNumber(0)) are treated
  canonically and compare equal (TOB-18).
- Gracefully handle encoding of the point at infinity (TOB-19).
  `Point.encode()` now returns the SEC1-compliant `0x00` encoding instead
  of triggering internal assertions when coordinates are null.

### Security

- Addressed TOB-18 and TOB-19: eliminated assertion failures and ensured
  standards-compliant behavior for malformed or edge-case elliptic curve
  point objects.

---

### [1.9.22] - 2025-12-04

### Changed

- Removed the export of DRBG from the package.
- Added disclaimer to DRBG documentation.

---

### [1.9.21] - 2025-12-04

### Security

- Implemented strict validation for hex string parsing across the codebase,
  addressing TOB-21.  
  Non-hex characters now cause an immediate error instead of being silently
  discarded, preventing message-forgery scenarios.

### Fixed

- Rewrote the `toArray` and `hexToArray` conversion logic to enforce strict
  hexadecimal input handling rather than permissive filtering.
- Corrected UTF-8 decoding behavior to ensure invalid byte sequences produce
  a single `U+FFFD` replacement character as specified.
- Updated all internal hash and array conversion utilities to maintain consistent
  behavior with strong input validation.

---

### [1.9.20] - 2025-12-02

### Security

- Corrected ECDSA nonce range validation to strictly follow the specification.
  The implementation now correctly accepts `k = 1` and `k = n-1` when generating or
  validating nonces, resolving the issue raised in TOB-23.

### Fixed

- Updated both locations in the ECDSA sign function where the incorrect bound
  check was performed, ensuring consistent and standards-compliant behavior.

---

### [1.9.19] - 2025-12-02

### Added

- Added DRBG checks for entropy and nonce length to ensure uniqueness of generated sequences.

### Changed

- Tests for DRBG was fully rewritten and expanded upon.

---

### [1.9.18] - 2025-12-02

### Added

- Added checks for messages that are too long for the hash function.

### Changed

- Changed the Hash class to use BigInt for padding.
- Changed the way padding is calculated for big endian and little endian.

---

### [1.9.17] - 2025-12-01

### Added

- Added bound checking in the toUTF8 function to prevent buffer overflows.

---

### [1.9.16] - 2025-12-01

### Added

- AES unpadding of keys.

---

### [1.9.15] - 2025-12-01

### Added

- AESGCM checks for initialization vector and key length for both encryption and decryption.

---

### [1.9.14] - 2025-12-01

### Added

- Added a standalone secp256r1 (P-256) BigInt implementation with ECDSA signing, verification, and tests.

---

### [1.9.13] - 2025-12-01

### Added

- Changed the toArray function to throw on invalid base64 strings.

---

### [1.9.12] - 2025-12-01

### Added

- Added decryption validation to SymmetricKey.

---

### [1.9.11] - 2025-11-24

### Removed

- Removed dependency on react-native-get-random-values polyfill from Random.ts

---

### [1.9.10] - 2025-11-17

### Added

- Added `Certificate.fromObject` method for creating Certificate instances from plain objects.

---

### [1.9.9] - 2025-11-15

### Fixed

- Ensured `OP_LSHIFT` and `OP_RSHIFT` maintain the original stack element endianness and added regression tests covering the bug.

---

### [1.9.8] - 2025-11-15

### Added

- Added WalletLoggerInterface with change to validationHelpers to inject logging into wallet requests.

---

### [1.9.7] - 2025-11-14

### Added

- Added handling of already spent transactions for the identity client's revoke method.
- Added originator checks for all methods that may try to create a new wallet.

---

### [1.9.6] - 2025-11-13

### Added

- Script interpreter now routes script numbers through bigint-only paths (stack indexing, bit shifts, split/num2bin sizing, and CHECKMULTISIG counters) to avoid JS safe-number limits while keeping checks accurate.

---

### [1.9.5] - 2025-11-13

### Added

- Added support for revoking certificate revelation.

---

### [1.9.3] - 2025-11-11

### Added

- Added `withDoubleSpendRetry` overlay tool to retry broadcast with resolved competing transactions.
- Updated GlobalKVStore to use `withDoubleSpendRetry` in set/remove operations.

---

### [1.9.2] - 2025-11-11

### Fixed

- Fixed bug with RegistryClient definition removal.
- Added support for updating existing registry definitions.

---

### [1.9.1] - 2025-11-10

### Fixed

- Added support for originator param in LocalKVStore wallet calls.

---

### [1.9.0] - 2025-11-09

### Added

- Faster serialization and caching improvements
- Use node- and browser-specific fast-paths opportunistically
- Cache signatures in Spend to avoid repeated verifications
- Cache serialized values and use Uint8Array in more places
- These changes are not intended to be breaking, but a minor version increment is performed out of an abundance of caution

---

### [1.8.13] - 2025-11-06

### Added

- LookupResolver: Support for custom overlay ranking to allow for expedited lookups and reputation tracking.

---

### [1.8.12] - 2025-11-06

### Fixed

- **WalletError**: unknownToJson now using isError and name rather than constructor.name

---

### [1.8.11] - 2025-10-30

### Fixed

- **Transaction**: Default sequence value changed from 0 to 0xffffffff (max sequence) for transaction inputs in serialization and script validation. This aligns with the default set within the preimage calculation. This change ensures that the transaction is marked as final by default, which is the expected behavior for most transactions. addInput had this build in already, this extends that to the constructor approach.

---

### [1.8.10] - 2025-10-28

### Added

- WalletClient argument validation methods to throw WERR_INVALID_PARAMETER errors.
- validationHelpers functions exported under Validation.
- Support for WERR_INVALID_PARAMETER and WERR_INSUFFICIENT_FUNDS errors through HTTPWalletJSON

---

### [1.8.9] - 2025-10-27

### Fixed

- Default fetch binding now works in more environments.

---

### [1.8.8] - 2025-10-22

### Added

- **GlobalKVStore**: Support for tags in set/get operations

---

### [1.8.7] - 2025-10-22

### Fixed

- **Auth**: Peer transport now preserves detailed `SimplifiedFetchTransport` errors instead of replacing them with generic peer send failures.
- Improved error handling when payments are involved

---

### [1.8.5] - 2025-10-21

### Added

- **LookupResolver**: Support compact binary return format

---

### [1.8.4] - 2025-10-20

### Added

- **LookupResolver**: Validate format of all host overrides.

### [1.8.3] - 2025-10-16

### Added

- **Random**: New random number generator that works across all JavaScript environments.

---

### [1.8.2] - 2025-10-03

### Added

- **GlobalKVStore**: Added import for GlobalKVStore.

---

### [1.8.1] - 2025-10-02

### Added

- **GlobalKVStore**: New global key-value storage system using overlay services to track key-value pairs
  - Full CRUD operations: `get()`, `set()`, `remove()` with PushDrop token outputs
  - Flexible query system supporting key, controller, and protocolID parameters
  - Optional history tracking with `Historian` integration for chronological value chains
  - Optional token data inclusion for transaction details and BEEF access
  - Atomic operations with key-based locking for concurrent safety
- **Historian**: Overlay tool for building chronological history by traversing transaction input ancestry and interpreting outputs with provided interpreter functions.

---

### [1.8.0] - 2025-10-02

### Added

- Added `secure-json-api` substrate to allow for HTTPS JSON API communication.

### Changed

- Changed the way in which the substrates attempt to connect to speed up the decision by 20x. Now all substrates are tried in parallel and the first successful one is used. XDM is attempted if all else fails because the delayed caused by absence would otherwise be 200ms.

---

### [1.7.8] - 2025-10-02

### Added

- **LivePolicy fee model**: New dynamic fee model that fetches current rates from ARC GorillaPool API (`https://arc.gorillapool.io/v1/policy`) with intelligent caching and fallback mechanisms

---

### [1.7.7] - 2025-09-19

### Added

- Atomic BEEF bemchmark for long chains
- Performance enhancements when dealing with long BEEF chains

---

### [1.7.6] - 2025-09-09

### Fixed

- Set the originator of AuthFetch within the constructor so it properly uses originator.

---

### [1.7.5] - 2025-09-08

### Fixed

- Plumbed originator through Peer and AuthFetch to pass to WalletInterface calls.
- Updated IdentityClient to support limit on getContacts, and only request locking scripts to increase performance.

---

### [1.7.4] - 2025-09-08

### Fixed

- Use shared lookup resolver to benefit from competent host caching.

---

### [1.7.3] - 2025-09-05

### Fixed

- Fixed bug with LookupResolver default fetch in browser.

---

### [1.7.2] - 2025-09-05

### Changed

- Cache lookup resolver state for faster overlay operations

---

### [1.7.1] - 2025-09-03

### Changed

- Support overriding identity resolution results with personal contacts in IdentityClient.discoverByIdentityKey and IdentityClient.discoverByAttributes

---

### [1.7.0] - 2025-09-03

### Changed

- Use Uint8Array for storage instead of number arrays
- Support chunked hashing for more efficient uploads and downloads of large data

---

### [1.6.26] - 2025-09-02

### Fixed

- Fixed bug with ContactsManager caching system.

---

### [1.6.25] - 2025-09-02

### Added

- IdentityClient now supports saving, getting, and removing encrypted personal contacts.
- SPV verification bugfix

---

### [1.6.24] - 2025-08-19

### Fixed

- Modified Script.writeBin so that when passed an empty array the chunk is correctly written as OP_0 when toASM() is called

---

### [1.6.23] - 2025-08-13

### Change

- ListOutputsArgs offset is now number, negative values sort newest first, newest output is offset -1.

---

### [1.6.22] - 2025-08-06

### Fixed

- TOB-BSV-2: Fix vulnerability in toKeyShares function which allowed for repeated x-coordinates and zeroed x-coordinates which would have lead to privateKey leaks and unrecoverable shares.
- Fix platform specific build errors on Apple Silicon

---

### [1.6.21] - 2025-07-25

### Added

- Added `Transaction.completeWithWallet` method

---

### [1.6.20] - 2025-07-22

### Fixed

- Small ECDSA optimizations
- Proper types for script evaluation errors (useful for programmatic access)
- Clear rspack errors and use latest version

---

### [1.6.19] - 2025-07-21

### Added

- Improve performance of PBKDF2-SHA512 by 5x
- Improve build performance by 5x with rspack
- ECDSA signature verification speed increased by 50%
- Improve performance for sha256, sha512, sha256hmac, and sha512hmac with native BigInt logic
- Fix remaining lint errors, removing final two files from the ignore-list

---

### [1.6.18] - 2025-07-20

### Added

- More default SLAP trackers (run by BSVA) to ensure redundancy and resiliency.

---

## [1.6.17] - 2025-07-18

### Fixed

- Increase ECDSA performance by 3x by using jacobian coordinates

---

## [1.6.16] - 2025-07-17

### Fixed

- Improved performance of point multiplication by 10x
- Make proper use of CachedKey deriver within ProtoWallet by default.
- Cache shared secret within BKDS

---

## [1.6.15] - 2025-07-17

### Added

- `signal` property to HttpClientRequestOptions for request aborting including timeouts.

### Fixed

- SymmetricKeyCompatibility.test.ts failed to compile with extra toBe argument.

---

## [1.6.14] - 2025-07-17

### Changed

- Default broadcaster changed to Gorilla Pool ARC because they do not enforce an api key.

## [1.6.13] - 2025-07-16

### Added

- Added new guides covering advanced SDK usage patterns
- Added markdown validation system with pre-commit hooks for documentation quality

### Fixed

- Fixed markdown formatting issues for improved Material MkDocs rendering

---

## [1.6.12] - 2025-07-08

### Fixed

- Fixed a bug where the WalletClient decrypt method was not first calling connectToSubstrate.

---

## [1.6.11] - 2025-07-05

### Fixed

- Fixed an edge-case where the originator header wasn't correctly set when in non-browser environments.

## [1.6.10] - 2025-07-02

### Added

- Comprehensive documentation overhaul with new tutorials, guides, and reference materials
- Interactive coding environment integration

### Changed

- Reorganized documentation structure

## [1.6.9] - 2025-07-02

### Fixed

- Fixed an edge-case where the originator header wasn't correctly set when in non-browser environments.

## [1.6.8] - 2025-06-26

### Change

- VarInt read and write methods will now handle negative numbers by writing them as Int64.
- `readVarIntNum` method now takes a signed argument to control whether to read as Int64 or Uint64.

### Added

- OverflowInt64 and OverflowUint64 constants.
- `readInt64LEBn` method to read Int64 values.

---

## [1.6.7] - 2025-06-25

### Change

To LocalKVStore:

- Extend locks to lockQueues and to get and remove operations.

---

## [1.6.6] - 2025-06-25

### Change

To LocalKVStore:

- Make the `set` method update each key value atomically.
- Add acceptDelayedBroadcast constructor argument, default false.

---

## [1.6.5] - 2025-06-21

### Added

- ChainTracker which relies on an instance of [Block Headers Service](https://github.com/bsv-blockchain/block-headers-service).

---

## [1.6.4] - 2025-06-20

### Change

- Export the type for `ScriptChunk` properly.

---

## [1.6.3] - 2025-06-20

### Change

- `SimplifiedFetchTransport`: Added more checks to ensure the connection at the transport layer is correct when sending certificates.

---

## [1.6.2] - 2025-06-18

### Change

- Use `OffChainValues` with TopicBroadcaster from `tx.metadata`
- Handle and return context explicitly in LookupResolver

---

## [1.6.1] - 2025-06-16

### Change

- New types for Private Overlay support

---

## [1.6.0] - 2025-05-29

### Fixed

- Align eval mem limits with current miner policy while stopping memory attacks at 100MB
- Use BigInt in BigNumber for faster performance
- Optimize script interpreter memory usage

## [1.5.3] - 2025-05-29

### Change

- Make verifyValid in Beef class public. It was private.

---

## [1.5.1] - 2025-05-13

### Fixed

- Stop parsing script chunks once we hit an op return out of a conditional block.

---

## [1.5.0] - 2025-05-09

### Added

- ReactNativeWebView substrate, intentionally keeping the JSON stringify simple option for seralization, not using base64 so that we can update JSON HTTP at the same time as ReactNativeWebView. Therefore NOT for production use yet. I'm keen to get this in here so that updating deps within apps will allow us to test many apps from within mobile context in these early days.

---

## [1.4.24] - 2025-05-01

### Added

- A binary body http client and Teranode HTTP broadcaster.

---

## [1.4.22] - 2025-04-27

### Added

- A helper function to create a VerifiableCertificate from a WalletCertificate for ease of use

---

## [1.4.22] - 2025-04-27

### Added

- Max Memory Allocation for script evaluation defaulting to 100 KB for practicality (concensus policy is 100 MB but this would kill a regular browser window for example, so users who want to do things like OP_PUSHTX with a massive ordinal in the input should explicitly set a higher limit as so:

```js
tx.verify('scripts only', new SatoshisPerKilobyte(1), 100000000)
```

Developers are encouraged to have this set to something pretty low if their app is just for P2PKH for example where allocation can be more like 35 bytes. That would prevent malicious actors sending high memory use transactions as an attack on the service.

### Changed

There was some slightly weird patterns in the Spend step method which. It was async, I think unnecessarily. It was also looping beyond the point of script execution failure. Noticable now that it will fail on exceeding the allowed memory allocation.

---

## [1.4.21] - 2025-04-17

### Fixed

- Transaction.test.js: addP2PKHOutput: removed repeated and incomplete test and added extra test to fulfill description

---

## [1.4.20] - 2025-04-23

### Fixed

- Export HTTPWalletJSON substrate.

---

## [1.4.19] - 2025-04-09

### Added

- find, list, and renew functions to the StorageUploader class along with tests for each

---

## [1.4.18] - 2025-04-02

### Changes

- LocalKVStore: Additional testing, passing.

### Added

- WERR_REVIEW_ACTIONS error class and support through HTTPWalletJson

---

## [1.4.17] - 2025-04-01

### Added

- Key value storage implementation

---

## [1.4.16] - 2025-04-01

### Fix

- Updating jest.config.js to remove warning of use of globals

### Security

- Updating dependencies

---

## [1.4.15] - 2025-03-31

### Change

- Simplified AuthFetch error handling to avoid intercepting external errors, improving the developer experience.

---

## [1.4.14] - 2025-03-31

### Change

- Tx fee update to 1 sat per kilobyte as default.

---

## [1.4.13] - 2025-03-30

### Fix

- Exported DRBG from Primitives
- Added Dev Dependencies @types/node and @jest/globals

---

## [1.4.12] - 2025-03-28

### Fix

- Removed registryOperator check from token parseLockingScript helper function.

---

## [1.4.11] - 2025-03-25

### Fix

- Sorts AuthFetch request and response headers by key before serialization to ensure a consistent order for signing and verification.

---

## [1.4.10] - 2025-03-24

### Fix

- Fix signature pre-image mismatch caused by browser-modified content-type header in AuthFetch.

---

## [1.4.9] - 2025-03-18

### Add

- Add action status 'failed' which is the result of abortAction.

---

## [1.4.8] - 2025-03-17

### Fixed

- Fix timeout in SHIP broadcaster

---

## [1.4.7] - 2025-03-17

### Fixed

- Fixed midding headers in StorageUploader
- Added check for expiryTime in StorageDownloader
- Fix timeout in lookup resolver

## [1.4.6] - 2025-03-15

### Fixed

- Fixed a bug in local-only broadcast mode

---

## [1.4.5] - 2025-03-15

### Fixed

- Fixed a bug in local-only broadcast mode

---

## [1.4.4] - 2025-03-15

### Fixed

- Fixed allow HTTP bug in broadcast facilitator

---

## [1.4.3] - 2025-03-14

### Fixed

- Bug fixes and removed ambiguity with the registration process in the RegistryClient.

---

## [1.4.2] - 2025-03-13

### Added

- Implement UHRP Storage Downloader

---

## [1.4.1] - 2025-03-12

### Added

- Implement IdentityClient
- Implement RegistryClient

---

## [1.4.0] - 2025-03-10

### Added

- Implement UHRP Storage Uploader
- Implement UHRP Storage Downloader
- Test coverage WIP

---

## [1.3.36] - 2025-03-7

### Fixed

- AuthFetch waits for pending certificate requests before exchanging data

---

## [1.3.35] - 2025-03-7

### Fixed

- Beef toBinary was missing a sortTxs() call.

---

## [1.3.34] - 2025-03-6

### Added

- Support for the Babbage testnet SLAP tracker
- Support for overlay network presets for mainnet, testnet, or local

---

## [1.3.33] - 2025-03-6

### Fixed

- Add support for privileged certificates in MasterCertificate and VerifiableCertificate classes.

---

## [1.3.32] - 2025-03-6

### Fixed

- Removed ambiguity with the keyID used in master and verifiable certificate field encryption.

---

## [1.3.31] - 2025-03-6

### Fixed

- Beef verify now checks that BUMPs contain required txids.

---

## [1.3.30] - 2025-03-5

### Fixed

- Re-handshake in AuthFetch if a server forgets about a session that the client maintained

---

## [1.3.29] - 2025-03-5

### Added

- Concurrent session management for the same peer across devices

---

## [1.3.28] - 2025-02-28

### Fixed

- Persisted payee derivation information in AuthFetch
- Use the first output index for AuthFetch payments

---

## [1.3.27] - 2025-02-28

### Fixed

- Added defaults for undefined AuthFetch request body (specifically for content-type of application/json).
- This prevents signature verification errors due to express defaults for requests with undefined body.

---

## [1.3.26] - 2025-02-28

### Fixed

- Fixed a bug with AuthFetch where when responding to error 402, the derivationSuffix was not sent to the server.
- Updated used createNonce for the derivationSuffix creation to link it to the sender.

---

## [1.3.25] - 2025-02-27

### Fixed

- Previously, the function split each character’s 16-bit code unit into two bytes (if the high byte was non-zero), which only worked for ASCII and failed on non-ASCII/multi-byte characters. Now emojis can be encoded correctly!

---

## [1.3.24] - 2025-02-22

### Added

- Originator support to PushDrop template

---

## [1.3.23] - 2025-02-21

### Fixed

- Fixed a bug with SHIPCast's default configuration.

---

## [1.3.22] - 2025-02-19

### Fixed

- Fixed a bug with how the HTTPWalletJSON response was parsed to check for errors.

---

## [1.3.21] - 2025-02-17

### Fixed

- Update type returned in Hash.SHA512._digestHex method so that it doesn't fail tsc builds.

---

## [1.3.20] - 2025-02-17

### Fixed

- ATOMIC BEEF should use little endian encoding of the txid, rather than big endian.

---

## [1.3.19] - 2025-02-16

### Change

- Make URL, httpClient, getHttpHeaders protected instead of private to support extending WhatsOnChain class.

---

## [1.3.18] - 2025-02-12

### Fixed

- Avoid collapsing doc details. Not supported by github pages.

---

## [1.3.17] - 2025-02-11

### Fixed

- Added error handling to HTTPWalletJSON

---

## [1.3.15] - 2025-02-07

### Fixed

- Hot fix for SimplifiedFetchTransport due to a bug introduced with linting fixes.

---

## [1.3.14] - 2025-02-07

### Changed

- Fixed build issue, and conformed to ts-standard

---

## [1.3.12] - 2025-01-29

### Changed

- Modified ProtoWallet to make the KeyDeriver optional, and to allow an optional originator argument on each supported method.
- This allows any Wallet that implements WalletInterface to be a ProtoWallet.

---

## [1.3.11] - 2025-01-28

### Changed

- Refactored certificate classes and helper functions based on usage requirements in the new acquireCertificate method via the issuance path.
- Changed certain MasterCertificate methods to static functions for use-cases where an instantiated class isn't convenient.

---

## [1.3.10] - 2025-01-27

### Changed

- Create and Verify Nonce utility functions now support optional counterparty param.
- This enables the verification of nonces created by a counterparty.

---

### Changed

- Export `WalletInterface` and `ProtoWallet` but not `Wallet`
- ProtoWallet does not deal with privilege or originators

---

## [1.3.8] - 2025-01-20

### Fixed

- Fixed the double export of Beef class as named and default which was messing up the constructor somehow. Now it's a named export and that means the BEEF_V1 and V2 constants are also available as exported values.

---

## [1.3.7] - 2025-01-18

### Fixed

- Fixed the double export of Beef class as named and default which was messing up the constructor somehow. Now it's a named export and that means the BEEF_V1 and V2 constants are also available as exported values.

---

## [1.3.6] - 2025-01-17

### Added

- Consolidated certificate functionality
- Added certificate tests

---

## [1.3.4] - 2025-01-17

### Changed

Changes to cleanup and normalize types in Wallet.interfaces.ts and dependent files.

- Wallet.interfaces.ts

- KeyDeriver.ts
- CachedKeyDeriver.ts
- ProtoWallet.ts

- WalletClient.ts
- HttpWalletJSON.ts
- WalletWireTranceiver.ts
- XDM.ts
- window.CWI.ts

### Added

- WalletCrypto.ts: Pulled out of ProtoWallet for reuse as a base class.

---

## [1.3.3] - 2025-01-13

### Changed

- Removed unnecessary length byte of signatures in the encoding of a Certificate in Binary.

---

## [1.3.2] - 2025-01-13

### Added

- Support for last session persistence in Peer

## [1.3.1] - 2025-01-13

### Fixed

- Updated the Auth SimplifiedFetchTransport to bind window.fetch in a browser context.

---

## [1.3.0] - 2025-01-11

### Changed

- Minor Version release (should have been done at 1.2.21 due to Mutual Authentication Scope increase)
- Renamed toBin => toBinary and fromBin => fromBinary so that the methods match other classes.

---

## [1.2.22] - 2025-01-06

### Fixed

- #158
- Export certificate helpers

---

## [1.2.21] - 2025-01-03

### Added

- Implemented a Mutual Authentication and Service Monetization Framework

---

## [1.2.19] - 2024-12-19

### Added

- new method on the interface for ChainTrackers which returns the current height of the blockchain.
- Implemented a Coinbase specific MerklePath .verify conditional block which ensures the input is spendable if it's a coinbase output.

---

## [1.2.18] - 2024-12-19

### Added

- Enumerated constants for the tx data type in beef encoded transaction lists.

### Removed

- Removed the idea of "V1" and "V2" beef. There is already a version number which is encoded in the bytes, I think it's clearer if we stick to one.
- Removed the V1 capability to use txidOnly.

### Fixed

- There was a slice of the BeefTxs array in Beef which should be a splice (remove a tx)

### Changed

- Refactored a bunch of functions on advice from Sonar Qube which suggested they were a little to dense for most people to follow.
- Refactored for loops into for-of loops where possible.
- Refactored loops where the loop counter is updated within the loop which is advised against.

---

## [1.2.17] - 2024-12-18

### Added

Beef addComputedLeaves
MerklePath.fromReader and MerklePath constructor legalOffsetsOnly optional argument

### Fixed

Beef toBinaryAtomic now prunes transactions newer than target txid.
Beef mergeBeefTx error if both isTxidOnly
Bug [#162](https://github.com/bsv-blockchain/ts-sdk/issues/162)

---

## [1.2.15] - 2024-12-16

### Added

- A helper function for most commonly used output type. `tx.addP2PKHOutput(address, satoshis)`
- Make sure to check the provided hash is 20 bytes.

---

## [1.2.14] - 2024-12-14

### Added

- fromCoinbaseTxidAndHeight method to the MerklePath class for that special case
- added test demonstrating how to validate scripts only for one tx even when you don't have a merkle path for the previous tx.

  ```js
  // merklePath just has to be set to any object.
  sourceTransaction.merklePath = { assumeValid: true }
  tx.inputs[0].sourceTransaction = sourceTransaction
  await tx.verify('scripts only')
  ```

---

## [1.2.13] - 2024-12-13

### Added

- JSON HTTP substrate, with corresponding swagger-ui documentation.
- Example args and responses to the swagger-ui

### Added

- PrivateKey test linter errors

---

## [1.2.12] - 2024-12-12

### Added

- Added optional broadcastMany to Broadcaster interface.

## [1.2.11] - 2024-12-10

### Added

- Added a fix to ensure PrivateKeys as hex are always 64 chars in length ensuring 256 bit keys.

## [1.2.10] - 2024-12-10

### Added

Beef makeTxidOnly

### Fixed

Beef sortTx fix for partially valid and txidOnly data.

### Security

---

## [1.2.9] - 2024-12-06

### Added

- Added support for returning coinsRemoved in an overlay Submitted Transaction Execution AcKnowledgment (STEAK) message.

---

## [1.2.8] - 2024-12-02

### Added

- Stop people inadvertently creating corrupted public keys.

---

## [1.2.7] - 2024-12-02

### Added

- Define the security level of protocolIDs as a type so that we can attach a JSDoc explaining what each value means.

### Added

- Use a default value in the async fee() function when no args are used rather than requiring a value and then setting if undefined.

---

## [1.2.6] - 2024-11-30

### Added

- revealSpecificKeyLinkage requires a counterparty.
- ProtoWallet now correctly implements the wallet interface.

---

## [1.2.5] - 2024-11-30

### Added

- Testnet capabilities & config override for node to function without error to defaultBroadcaster
- broadcastMany function to ARCBroadcaster

---

## [1.2.4] - 2024-11-29

### Added

- A "random" distributioun mode for change allocation which approximates Benford's Law in attempt to distribute the remainder of: (inputSats - knownOutputSats - txFee) across the outputs marked "change: true".

---

## [1.2.3] - 2024-11-26

### Added

- Added support for Overlay broadcast and lookup timeouts.

---

## [1.2.2] - 2024-11-26

### Added

- Updated the default ShipBroadcast config, tests, and docs.

---

## [1.2.1] - 2024-11-25

### Added

- [NPM package provenance](https://github.blog/security/supply-chain-security/introducing-npm-package-provenance/) support

---

## [1.2.0] - 2024-11-25

### Added

- Implement BRC-100 wallet interface
- Add PushDrop token template
- SHIP and SLAP overlay tooling including broadcaster and lookup

---

## [1.1.33] - 2024-11-22

### Added

Beef.toBinaryAtomic(txid: string) to serialize Beef with AtomicBEEF header.

### Fixed

Transaction.fromAtomicBEEF

1. Test for all required dependencies was ignoring BUMP hashes.
2. Test for unused transactions required additional fix.

---

## [1.1.32] - 2024-11-22

### Added

1. allowPartial optional argument to Transaction toBEEF and toAtomicBEEF to avoid errors on missing sourceTransactions.
2. findBump, findTransactionForSigning, findAtomicTransaction to Beef class.
3. mergeBeefFromParty to BeefParty
4. isValid to BeefTx, used by new sortTx.
5. Add serialized AtomicBEEF deserialization to Beef class.
6. Add atomicTxid property to Beef class.

### Fixed

1. sortTxs of Beef class fixed to handle incompletely valid data, order now matches spec for isValid true BEEF.

### Removed

1. degree property from BeefTx class, was used only by original sortTxs algorithm.

---

## [1.1.30] - 2024-11-02

### Added

- Feature - Schorr class which allows ZKP creation and verification. BRC-94 and BRC-100 related.

### Changed

- electrumEncrypt correctly allows fromPrivateKey to be omitted

## [1.1.29] - 2024-10-23

### Fixed

- ECIES ElectrumDecrypt counterparty decryption bug

## [1.1.28] - 2024-10-23

### Added

- UMD support added for use in non-standard environments.

## [1.1.26] - 2024-10-22

### Added

- Atomic BEEF serializer and deserializer for `Transaction` class
- Ability to select a TXID from a BEEF when construction a `Transaction.fromBEEF()`

## [1.1.25] - 2024-10-21

### Added

- `Beef`, `BeefTx`, and `BeefParty` classes

## [1.1.24] - 2024-10-04

### Fixed

- Addressed #125
- Optimized SPV verification

## [1.1.22] - 2024-09-02

### Added

- Base64 mode support for BSM

## [1.1.21] - 2024-09-02

### Added

- Broadcaster types have been updated to better align with Arc
- Added some convenience functions for toDER and fromDER on the point and pubkey classes where missing.

### Changed

- In the PublicKey class pubkey.toDER() to defaults to return a number[] rather than string. If a string is desired .toString() or .toDER('hex') have equivalent functionality.

## [1.1.17] - 2024-08-21

### Added

Transaction static fromReader method is now public.

## [1.1.14] - 2024-07-30

### Added

Ability to split a private key into shares using Shamir's Secret Sharing Scheme. Use like this:

```javascript
const key = PrivateKey.fromRandom()
const recovery = key.split(2, 5)
const sameKey = PrivateKey.fromShares(recovery.shares, recovery.threshold)
```

## [1.1.13] - 2024-07-19

### Fixed

Transaction SPV verification now correctly returns true for "scripts only" verification when a merkle proof is found.

## [1.1.10] - 2024-06-28

### Fixed

ARC Broadcaster correctly parses status -> code, details -> description. Adds optional txid and more to error response if provided.

## [1.1.8] - 2024-06-19

### Added

TOTP class which allows the generation of time based pass codes. Use varies but originally included for validating shared secrets between remote counterparties over a secure channel.

## [1.1.6] - 2024-06-12

### Added

- Allow Fees in historic transaction to be validated against a FeeModel.

## [1.1.5] - 2024-06-11

### Fixed

- Unnecessary `Buffer.from` in pbkdf2 function has been removed.

## [1.1.4] - 2024-05-10

### Added

- MerklePath trim function which removes data if it can be calculated. Backported from go-sdk by tonesnotes. Only affects compound Merkle paths which are not yet widely used.

### Changed

- The corresponding error messages associated with invalid MerklePaths which no longer check empty levels if they are above level 0.

## [1.1.0] - 2024-05-06

### Added

- Ability to create TransactionInputs from a utxo, creating a partial sourceTransaction.
  Use is like so:

```javascript
const input = fromUtxo(
  {
    txid: '434555433eaca96dff6e71a4d02febd0dd3832e5ca4e5734623ca914522e17d5',
    vout: 0,
    script: '76a914d01b0b702ee90e00944342f97c772a8be83e42a288ac',
    satoshis: 1234
  },
  new P2PKH().unlock(key)
)

tx.addInput(input)
```

- Ability to create a transaction from Extended Format bytes or hex. The result being a partial sourceTransaction in each input.

```javascript
const tx = Transaction.fromHexEF(
  '020000000000000000ef01b2faffe1e1d3c88f4092f34646c060ea2b6a93acc3010484c747ed4c051c2555080000006a4730440220392bcec91f190ce38db9bf53d03886ab63d9bd24fcf7174e8a8df21d23382ba7022038f20c1f3f6583951d01af0be30612a6c0b46d949b4aae60f42644ce513f3e55412103ea0ff49ec6fbb9cbc942d9c1fce9c04e12a91c1209b239466e0a29147da55db1ffffffff01f45500000000001976a914de337957f543c8d1fad2cfff0b57bb5b4264d91788ac0390010000000000001976a9144d255baa50a14bef4cce1eb8012a02768e8ffaa888acd3600000000000001976a91447e22d8011bb446cc3f606179e333f64a9b6206b88ac04915500000000001976a914d24cb016397008a85c88b1278a36434fdd4e801f88ac00000000'
)
```

### Removed

- Use of sourceSatoshis as a parameter of TransactionInput type.

### Fixed

- Increase default maxNumSize to MAX_SAFE_INJTEGER to resolve OP_BIN2NUM execution failures. by @tonesnotes in <https://github.com/bsv-blockchain/ts-sdk/pull/20>
- Docs examples by @ty-everett in <https://github.com/bsv-blockchain/ts-sdk/pull/21>
- Allow BigNumber constructor to accept a BigNumber. by @tonesnotes in <https://github.com/bsv-blockchain/ts-sdk/pull/22>
- Hash enc digest hex by @tonesnotes in <https://github.com/bsv-blockchain/ts-sdk/pull/27>
- [feature] helper function to allow Address => Locking Script by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/24>
- [chore] npm run doc by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/26>
- CRITICAL FIX for BigNumber fromSm by @tonesnotes in <https://github.com/bsv-blockchain/ts-sdk/pull/30>
- [feature]: Block Header Service api by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/23>
- Tone bug 31 by @tonesnotes in <https://github.com/bsv-blockchain/ts-sdk/pull/33>
- Low Level Docs by @ty-everett in <https://github.com/bsv-blockchain/ts-sdk/pull/32>
- push(...x) fails for large array x values by @tonesnotes in <https://github.com/bsv-blockchain/ts-sdk/pull/36>
- [fix] length must be that of the data, not the original argument. by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/37>
- [chore] ts-standard and linter stuff by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/38>
- [feature] compact sigs by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/39>
- controversial stuff by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/40>
- Avoid requiring sourceTransaction on inputs. by @tonesnotes in <https://github.com/bsv-blockchain/ts-sdk/pull/41>
- [fix] Enforce signature length in compact sigs by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/44>
- Concept-level documentation by @ty-everett in <https://github.com/bsv-blockchain/ts-sdk/pull/45>
- refactor: add more static factory methods to HD class and use them in examples by @dorzepowski in <https://github.com/bsv-blockchain/ts-sdk/pull/48>
- refactor: replace returned type union with method overloading for transaction id. by @dorzepowski in <https://github.com/bsv-blockchain/ts-sdk/pull/50>
- [docs] HOW_TX.md review and edits. Note: A topic worth discussing is c… by @jonesjBSV in <https://github.com/bsv-blockchain/ts-sdk/pull/53>
- [chore] remove redundant line by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/56>
- I suspect it should be this - see ts-paymail for more suggestions by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/60>
- [fix] adding startsWith OP_ seems to fix the ASM parsing bug by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/58>
- Add Transaction.parseScriptOffsets by @tonesnotes in <https://github.com/bsv-blockchain/ts-sdk/pull/59>
- [fix] Compact SIgnatures Pubkey Recovery function precision. by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/63>
- feat(#65): configure ARC with custom http client by @dorzepowski in <https://github.com/bsv-blockchain/ts-sdk/pull/66>
- feat: default broadcaster and chain tracker by @dorzepowski in <https://github.com/bsv-blockchain/ts-sdk/pull/67>
- Fixed fee model by @tiagolr in <https://github.com/bsv-blockchain/ts-sdk/pull/70>
- toAddress() string prefix support by @tiagolr in <https://github.com/bsv-blockchain/ts-sdk/pull/72>
- Addional input field sourceSatoshis to be used in fee calculation by @tiagolr in <https://github.com/bsv-blockchain/ts-sdk/pull/71>
- Tone key length by @tonesnotes in <https://github.com/bsv-blockchain/ts-sdk/pull/79>
- Improve JSON content type detection by @oskarszoon in <https://github.com/bsv-blockchain/ts-sdk/pull/80>
- example-utxos-tx.md by @tiagolr in <https://github.com/bsv-blockchain/ts-sdk/pull/75>
- Allow ARC config to set CallbackURL and other headers as required by @sirdeggen in <https://github.com/bsv-blockchain/ts-sdk/pull/81>
- Tone overlay1 by @tonesnotes in <https://github.com/bsv-blockchain/ts-sdk/pull/82>

### New Contributors

- @tonesnotes made their first contribution in <https://github.com/bsv-blockchain/ts-sdk/pull/20>
- @dorzepowski made their first contribution in <https://github.com/bsv-blockchain/ts-sdk/pull/48>
- @jonesjBSV made their first contribution in <https://github.com/bsv-blockchain/ts-sdk/pull/53>
- @tiagolr made their first contribution in <https://github.com/bsv-blockchain/ts-sdk/pull/70>
- @oskarszoon made their first contribution in <https://github.com/bsv-blockchain/ts-sdk/pull/80>

## [1.0.0] - 2024-02-10

### Added

- Initial release of the BSV Blockchain Libraries Project SDK.
- Sound Cryptographic Primitives for key management, signature computations, and encryption protocols.
- Script Level Constructs with network-compliant script interpreter.
- Comprehensive Transaction Construction and Signing API.
- Mechanisms for Transaction Broadcast Management.
- Tools for Merkle Proof Verification and representation.
- Structures and interfaces for full Serializable SPV Structures.
- Enhanced mechanisms for Secure Encryption and Signed Messages.

---

### Template for New Releases

Replace `X.X.X` with the new version number and `YYYY-MM-DD` with the release date:

```
## [X.X.X] - YYYY-MM-DD

### Added
-

### Changed
-

### Deprecated
-

### Removed
-

### Fixed
-

### Security
-
```

Use this template as the starting point for each new version. Always update the "Unreleased" section with changes as they're implemented, and then move them under the new version header when that version is released.
