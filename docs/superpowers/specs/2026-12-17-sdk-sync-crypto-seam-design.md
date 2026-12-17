---
id: sdk-sync-crypto-seam-design
title: 'Design: Synchronous native crypto seam for @bsv/sdk'
kind: spec
domain: sdk
version: 'n/a'
last_updated: '2026-12-17'
last_verified: '2026-12-17'
status: experimental
tags: [sdk, crypto, native, mobile, seam, design]
---

# Design: Synchronous native crypto seam for `@bsv/sdk`

**Date:** 2026-12-17
**Branch:** `claude/sdk-sync-crypto-seam-fd45cc`
**Status:** Approved by the maintainer on 2026-12-17. Implemented in the pull request that adds this file.

## Goal

An application with a native `libsecp256k1` module (for example a React Native app
with a synchronous Nitro/JSI module) registers that module once at startup.
After that, the SDK's synchronous primitives use it. Every result is byte-identical
to the pure TypeScript result. The application needs no patch of `@bsv/sdk`.

The first consumer is `bsv-wallet`. It carries a patch-package patch of more than
2,000 lines against the SDK `dist` files. That patch breaks on every SDK release.

### Non-goals

- No change to the existing async seam (`registerAsyncCryptoBackend` and the
  `AsyncCryptoBackend` interface). Its behavior and types stay as they are.
- No new dependency in `@bsv/sdk`. The SDK does not import `@noble/secp256k1`.
  An application that wants a noble tier registers its own backend.
- No wire, serialization, key-derivation or capability change.
- No native transaction signing engine in the first PR (see
  [Transaction.sign and batch verify](#7-transactionsign-and-batch-verify)).

## Background

### What the patch does

The patch adds `primitives/NativeSecp.js`. It probes `globalThis.__bsvSecpNative`
(a Nitro module) and `globalThis.__bsvEngineNative`. It has an always-on
`@noble/secp256k1` tier. It then hooks the synchronous paths of the SDK. Every hook
falls back to the SDK's JavaScript on any failure.

### What the SDK has today

`packages/sdk/src/primitives/AsyncCryptoBackend.ts` defines an optional, **async**
backend. It is registered at `globalThis.__bsvSdkAsyncCryptoBackendV1`. These call
sites use it: `P2PKH.unlock().sign`, `KeyDeriver` async derivation, `ProtoWallet`
(`createSignature`, `verifySignature`, public key), and `@bsv/verifast`
(`BdkVerifierCore` implements and registers it).

The async seam does not fit the patch, for three reasons:

1. The hot paths are public synchronous APIs: `ECDSA.sign`, `PrivateKey.toPublicKey`,
   `deriveSharedSecret`, `deriveChild`, `Hash.sha256`. They cannot await.
2. The async seam treats a returned result as authoritative. It falls back only
   before it picks a backend. The patch needs the opposite for thrown errors (see
   [Fallback rules](#3-fallback-rules)).
3. The async interface has required members. A hash-only or secp-only native
   module cannot implement it.

## Decisions at a glance

| #   | Question                          | Decision                                                                                                                                                                                                                                                                                       |
| --- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | One registry or two               | A **second, sync registry** next to the async one. New file, new versioned global key. Async code is untouched.                                                                                                                                                                                |
| 2   | Operation set                     | Bytes in, bytes out. Primitives plus optional BRC-42 composites, hash/HMAC/PBKDF2 and AES-GCM. Same names as the async seam where the contract is the same.                                                                                                                                    |
| 3   | Fallback                          | The **SDK** guards the inputs, so a non-eligible call (`customK`, `forceLowS=false`, key outside `[1, n-1]`) never reaches the backend. A throw or a structurally invalid output falls back to JS. A structurally valid output is authoritative. This differs from the async seam, on purpose. |
| 4   | Equivalence                       | A framework-free differential checker on a subpath export, plus known-answer vectors. It runs on Hermes against the real module. A small known-answer self-test also runs at registration.                                                                                                     |
| 5   | Hash injection                    | The hash, HMAC, PBKDF2 and AES-GCM operations join the same sync backend. Registration replaces the load-time `__bsvNativeCrypto` probe. A helper adapts a Node-compatible crypto object.                                                                                                      |
| 6   | Security                          | The backend is trusted code in the same trust domain as the SDK. This is the async seam's model. Self-test, conformance and diagnostics reduce accident risk. They do not stop hostile code in the same realm.                                                                                 |
| 7   | Native transaction engine / batch | Out of scope for PR 1. It fits later as optional **async** operations on the existing async seam.                                                                                                                                                                                              |
| 8   | Go / Python                       | Nothing to implement. No wire change.                                                                                                                                                                                                                                                          |

## 1. Registry

### Shape

Add `packages/sdk/src/primitives/SyncCryptoBackend.ts`. Export it from
`primitives/index.ts` beside `AsyncCryptoBackend`. Do not edit `AsyncCryptoBackend.ts`.

```ts
export function registerSyncCryptoBackend(
  backend: SyncCryptoBackend,
  options?: { selfTest?: boolean; onFallback?: (event: SyncCryptoFallbackEvent) => void }
): void
export function unregisterSyncCryptoBackend(backend: SyncCryptoBackend): void
export function runWithoutSyncCryptoBackend<T>(fn: () => T): T // reference mode, sync only
```

The registry lives at `globalThis.__bsvSdkSyncCryptoBackendV1`. The global key is an
implementation detail, not the API. It exists for the same reason as the async key:
a bundler can load two copies of the SDK (CJS and ESM, or a peer copy in the
wallet-toolbox mobile bundle), and both must see one registration. The stored
value is a record `{ backend, onFallback }`. A later call to `register…` replaces
the earlier record (last one wins, as in the async seam).

Why a separate registry, not new members on `AsyncCryptoBackend`:

- Adding required members breaks every implementer. `BdkVerifierCore` writes the
  async global directly, so the shape is also a de facto wire.
- A sync call has no cold state. It needs no `preload` or `isReady`.
- The result rules differ (see [Fallback rules](#3-fallback-rules)).

### Precedence when both registries are set

- A call site that already uses the async backend (`P2PKH.sign`, `ProtoWallet`,
  `KeyDeriver.*Async`) first tries the async backend for the operations it
  advertises. That behavior does not change.
- When the async backend declines, the call site runs its JavaScript path. That
  path calls `ECDSA.sign`, `toPublicKey`, `deriveChild` and so on. These now use the
  sync backend.
- With only a sync backend, the async call sites reach it through those same
  primitives. No call site needs a second code path.

### Overlap with the mobile peer exports

`packages/wallet/wallet-toolbox/mobile/sdk-peer-exports.ts` lists the `primitives`
symbols that the mobile bundle re-exports from the peer SDK. It names the async
seam functions. PR 1 must add the new sync seam symbols there (commit `53fd864dc`
is the precedent). The parallel session that stops mangling of that bundle may
edit the same file. Rebase before you open the PR.

## 2. Operation set

All values are `Uint8Array`. All scalars are 32-byte big-endian. Conversion from
`BigNumber`, `Point` and `number[]` happens only at the seam, inside the SDK.
The backend never sees a `BigNumber`.

A method is present when the backend supports it. The SDK treats an absent method as
"unsupported" and uses JS for that operation. There is no `supportsCrypto`.

```ts
export interface SyncCryptoBackend {
  readonly name?: string // diagnostics only

  // secp256k1
  signDigest?: (privateKey: Uint8Array, digest: Uint8Array) => Uint8Array // 32, 32 -> DER, RFC 6979, low-S
  verifyDigest?: (publicKey: Uint8Array, digest: Uint8Array, signature: Uint8Array) => boolean // 33, 32, DER
  publicKeyFromPrivate?: (privateKey: Uint8Array) => Uint8Array // 32 -> SEC1 point
  multiplyPublicKey?: (publicKey: Uint8Array, scalar: Uint8Array) => Uint8Array // 33, 32 -> SEC1 point (un-hashed ECDH)
  tweakPrivateKeyAdd?: (privateKey: Uint8Array, tweak: Uint8Array) => Uint8Array // 32, 32 -> 32
  tweakPublicKeyAdd?: (publicKey: Uint8Array, tweak: Uint8Array) => Uint8Array // 33, 32 -> SEC1 point
  recoverPublicKey?: (digest: Uint8Array, signature: Uint8Array, recoveryId: number) => Uint8Array // 32, 64 (r||s), 0|1 -> SEC1 point

  // BRC-42 composites (one crossing instead of three)
  deriveChildPrivateKey?: (
    privateKey: Uint8Array,
    counterparty: Uint8Array,
    invoice: Uint8Array
  ) => Uint8Array // 32, 33, utf8 -> 32
  deriveChildPublicKey?: (
    privateKey: Uint8Array,
    publicKey: Uint8Array,
    invoice: Uint8Array
  ) => Uint8Array // 32, 33, utf8 -> SEC1 point

  // hash and symmetric
  sha1?: (data: Uint8Array) => Uint8Array // -> 20
  sha256?: (data: Uint8Array) => Uint8Array // -> 32
  sha512?: (data: Uint8Array) => Uint8Array // -> 64
  ripemd160?: (data: Uint8Array) => Uint8Array // -> 20
  hmacSha256?: (key: Uint8Array, data: Uint8Array) => Uint8Array // -> 32
  hmacSha512?: (key: Uint8Array, data: Uint8Array) => Uint8Array // -> 64
  pbkdf2Sha512?: (
    password: Uint8Array,
    salt: Uint8Array,
    iterations: number,
    length: number
  ) => Uint8Array
  createHash?: (algorithm: 'sha1' | 'sha256' | 'sha512' | 'ripemd160') => IncrementalHash // for the SHA1, SHA256, SHA512 and RIPEMD160 classes
  createHmac?: (algorithm: 'sha256' | 'sha512', key: Uint8Array) => IncrementalHash
  aes256GcmEncrypt?: (key: Uint8Array, iv: Uint8Array, plaintext: Uint8Array) => Uint8Array // -> ciphertext || tag16
  aes256GcmDecrypt?: (key: Uint8Array, iv: Uint8Array, sealed: Uint8Array) => Uint8Array | null // null = authentication failed
}
export interface IncrementalHash {
  update: (data: Uint8Array) => void
  digest: () => Uint8Array
}
```

Notes on the contract:

- **Same names as the async seam** where the contract is the same: `signDigest`,
  `verifyDigest`, `publicKeyFromPrivate`, `multiplyPublicKey`, `tweakPublicKeyAdd`,
  `tweakPrivateKeyAdd`. One native module can implement both with a thin wrapper.
  The async seam signs the digest it is given. So does this one. The double SHA-256
  of `PrivateKey.sign` stays in the SDK.
- **A point is SEC1 form**: 33 bytes compressed or 65 bytes uncompressed. The
  uncompressed form is faster for the SDK, because `Point` is affine and a compressed
  form needs a BigInt square root to decompress. The patch measured this
  (`…Uncompressed` variants, "M3"). The SDK accepts both and checks the prefix byte
  against the length. A point input is always 33-byte compressed.
- **`signDigest`** returns canonical DER with low `s`. The SDK parses it with
  `Signature.fromDER` and checks `1 <= r < n` and `1 <= s <= n/2`.
- **`verifyDigest`** accepts any `s` in `[1, n-1]`. It does not enforce low-S. This
  matches `ECDSA.verify`. A backend built on `libsecp256k1` must normalize `s` first
  (`secp256k1_ecdsa_signature_normalize`), as the patch does.
- **`tweak*Add` and the composites MUST throw** when the tweak (or the HMAC inside
  a composite) is `>= n`, and when the result is zero or the point at infinity.
  They MUST NOT reduce modulo `n`. The JS code does reduce in these cases, so the
  SDK must use JS there (see below).
- **`aes256GcmDecrypt`** returns `null` only for an authentication failure. A throw
  means "this backend could not run". The SDK then falls back to JS.
- The IV of `SymmetricKey` is 32 bytes. The backend must accept IV lengths other than 12.

### Mapping from the patch

| Patch hook                                                                     | Seam operation                                                                       | PR 1     |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | -------- |
| `ECDSA.sign` (`forceLowS === true`, no `customK`)                              | `signDigest`                                                                         | Yes      |
| `ECDSA.verify`                                                                 | `verifyDigest`                                                                       | Yes      |
| `PrivateKey.toPublicKey`                                                       | `publicKeyFromPrivate`                                                               | Yes      |
| `PrivateKey` / `PublicKey` `deriveSharedSecret`                                | `multiplyPublicKey`                                                                  | Yes      |
| `PrivateKey.deriveChild`, no cache callbacks                                   | `deriveChildPrivateKey` if present, else the primitives below                        | Yes      |
| `PrivateKey.deriveChild`, with cache callbacks                                 | `multiplyPublicKey` + HMAC + `tweakPrivateKeyAdd`                                    | Yes      |
| `PublicKey.deriveChild`                                                        | `deriveChildPublicKey`, else `multiplyPublicKey` + `tweakPublicKeyAdd`               | Yes      |
| `Signature.RecoverPublicKey`                                                   | `recoverPublicKey` (recovery id 0 and 1 only)                                        | Yes      |
| `Signature.CalculateRecoveryFactor`                                            | none. It loops over `RecoverPublicKey`, so it is accelerated.                        | Implicit |
| `Schnorr.generateProof` / `verifyProof`                                        | reserved: `schnorrGenerateProof`, `schnorrVerifyProof`                               | Deferred |
| `Hash.ts` `NODE_CRYPTO` probe (hash, HMAC, PBKDF2)                             | `sha256`, `sha512`, `ripemd160`, `hmac*`, `pbkdf2Sha512`, `createHash`, `createHmac` | Yes      |
| `SymmetricKey` AES-GCM via `__bsvNativeCrypto`                                 | `aes256GcmEncrypt`, `aes256GcmDecrypt`                                               | Yes      |
| `@noble/secp256k1` tier                                                        | none. The app registers a noble-based backend itself.                                | App      |
| `P2PKH` `nativeBatchP2pkh`, `Transaction.sign` tiers 1 and 2, `batchEcdsaSign` | none (see section 7)                                                                 | Deferred |

Schnorr is deferred because it bakes the BRC-69 challenge construction into the
backend contract, and key-linkage proofs are not a hot path. The names are
reserved so a later PR does not rename anything.

## 3. Fallback rules

### The rule, per outcome

| Outcome                                                | SDK behavior                                                   |
| ------------------------------------------------------ | -------------------------------------------------------------- |
| No backend registered, or the method is absent         | JS. Silent.                                                    |
| The SDK guard says the call is not eligible            | JS. The backend is not called. `onFallback('ineligible')`.     |
| The backend throws                                     | JS. `onFallback('threw')`. The error is never rethrown.        |
| The output has the wrong type, length, prefix or shape | Treated as a throw. JS. `onFallback('invalid-output')`.        |
| The output is structurally valid                       | **Authoritative.** The SDK does not cross-check it against JS. |

This differs from the async seam, which also treats a valid result as authoritative
but throws `validateAsyncCryptoBytes` errors to the caller instead of falling back.
The sync rule is deliberate. A synchronous call has no side effect to undo, and
`libsecp256k1` rejects some inputs that the JS code accepts. Preserving the JS
result for those inputs is the whole point of byte-exactness. The async behavior
stays as it is.

A wrong `verifyDigest` boolean, or a signature that is well formed but wrong,
cannot be detected cheaply. The SDK does not try. The protection is the
registration self-test and the conformance checker (section 4).

### SDK-side input guards

The SDK decides eligibility before the call. It does not rely on the backend to
throw. The patch relies on the throw for `ECDSA.sign`, and that is not enough.

| Operation              | Route to the backend only when                                                                                                                                                                                                                                                                                  | Otherwise                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `signDigest`           | `forceLowS === true`, `customK === undefined`, key is non-negative and in `[1, n-1]`, digest non-negative with bit length `<= 256`. The digest is passed **reduced mod n** (see below).                                                                                                                         | JS. `customK` and `forceLowS=false` always stay on JS.   |
| `verifyDigest`         | digest bit length `<= 256` and non-negative, `r` and `s` in `[1, n-1]`, public key has both coordinates and they are non-negative                                                                                                                                                                               | JS (it returns `false` or throws as today)               |
| `publicKeyFromPrivate` | scalar non-negative and in `[1, n-1]`. The existing fingerprint cache in `toPublicKey` stays in front of the backend.                                                                                                                                                                                           | JS (`mulCT` semantics for 0, negative, `>= n`)           |
| `multiplyPublicKey`    | the existing `validate()` of the point has passed, scalar in `[1, n-1]`                                                                                                                                                                                                                                         | JS                                                       |
| `tweakPrivateKeyAdd`   | key non-negative and in `[1, n-1]`, tweak `< n`                                                                                                                                                                                                                                                                 | JS                                                       |
| `tweakPublicKeyAdd`    | the point has passed `validate()`, tweak `< n`                                                                                                                                                                                                                                                                  | JS                                                       |
| composites             | private key in `[1, n-1]`, counterparty point passed `validate()`, and the invoice string is well formed UTF-16 (no lone surrogate), so a string-based native entry point sees the same bytes as the SDK. The SDK cannot pre-check the HMAC, so the backend MUST throw when it is `>= n` or the result is zero. | JS                                                       |
| `recoverPublicKey`     | recovery id is 0 or 1, `r` and `s` in `[1, n-1]`, digest non-negative and `< 2^256`                                                                                                                                                                                                                             | JS. Ids 2 and 3 have mod-p cases the SDK resolves in JS. |
| hash, HMAC, PBKDF2     | none beyond the type of the input                                                                                                                                                                                                                                                                               | JS                                                       |
| AES-GCM                | key is 32 bytes                                                                                                                                                                                                                                                                                                 | JS                                                       |

### The digest `>= n` case

`ECDSA.sign` calls `truncateToN`. For a digest `>= n` it subtracts `n` **before** it
builds the RFC 6979 nonce input. A backend that uses the 32 input bytes as they are
could then build a different nonce for the same digest. Both signatures would be
valid, but their bytes would differ. A caller can reach this case:
`ProtoWallet.createSignature` signs a caller-supplied `hashToDirectlySign`.

The SDK therefore reduces the digest (one conditional subtraction of `n`) before
it calls `signDigest`. After the reduction the digest is below `n`, so every
RFC 6979 implementation builds the same nonce input as the JS code. This does not
depend on how any one library treats an unreduced digest. The SDK reduces the digest for
`verifyDigest` and `recoverPublicKey` too (the JS code reduces it there), so **a backend
never receives a digest at or above `n`**. The self-test and the conformance checker
send a backend only digests below `n`. Vectors for `n`, `n+1` and `2^256-1` run through
the SDK entry points (`ECDSA.sign`, `ECDSA.verify`, `RecoverPublicKey`) instead, with and
without a backend.

### `deriveChild` and the cache callbacks

`deriveChild` is composed from hooked primitives, not hooked as a block. The JS
body already calls `deriveSharedSecret` and then does `add(hmac).mod(n)`.

- The SDK calls the callbacks in the same order and with the same arguments as JS:
  `retrieveCachedSharedSecret(priv, pub)`, then on a miss `multiplyPublicKey`,
  then `cacheSharedSecret(priv, pub, point)`. A cache hit skips the backend ECDH.
- The HMAC goes through the sync hash operations. The tweak add goes through
  `tweakPrivateKeyAdd` or `tweakPublicKeyAdd`.
- The composite (`deriveChildPrivateKey`, `deriveChildPublicKey`) is used only when
  **neither** callback is supplied. With a callback the contract is "the callback
  receives a `Point`", so the SDK needs the intermediate point.
- JS-only cases: HMAC `>= n`, child key zero, child point at infinity. The JS code
  reduces or returns what it returns today. A backend that throws sends the call to
  JS, which keeps these cases exact. The probability for a random invoice is below
  `2^-127`. The rule exists for correctness, not for speed.

### `onFallback` diagnostics

The patch warns once in `__DEV__` for `customK` and `forceLowS=false`. The SDK does
not know `__DEV__`. `onFallback` gives the application that hook:

```ts
type SyncCryptoFallbackEvent = {
  operation: SyncCryptoOperation
  reason: 'ineligible' | 'threw' | 'invalid-output'
  detail?: string // a fixed string such as 'customK'. Never key material, digests or inputs.
  error?: unknown // only for 'threw'
}
```

A backend error message must not contain secrets. The SDK never logs the event
itself.

## 4. Conformance

Any backend must be byte-identical to the JS code. The proof has three parts.

### 4.1 Registration self-test

`registerSyncCryptoBackend` runs a short known-answer test by default
(`selfTest: false` skips it). It calls each operation that the backend provides
on a few built-in vectors and compares exact bytes. If a vector fails, the call
**throws** and nothing is registered. The application fails at startup, not in
production signing. The vector table is small (hundreds of bytes). It also catches
an async backend registered by mistake: its methods return a `Promise`.

### 4.2 Conformance checker

`packages/sdk/src/primitives/SyncCryptoConformance.ts`, reachable as
`@bsv/sdk/primitives/SyncCryptoConformance`. The `exports` map of
`packages/sdk/package.json` already has a `./primitives/*` wildcard (ESM, CJS and
types). `@bsv/verifast` imports `@bsv/sdk/primitives/AsyncCryptoBackend` through
the same entry, so no new `exports` entry is needed. A packaged test loads the new path
through ESM and CommonJS and proves that both copies of the SDK share one registration. The module is **not**
re-exported from `primitives/index.ts`, so it does not add bytes to the main
browser bundle.

```ts
export function runSyncCryptoConformance(
  backend: SyncCryptoBackend,
  options?: { cases?: number; seed?: number; operations?: SyncCryptoOperation[] }
): {
  passed: number
  failures: Array<{ operation: string; vector: string; expected: string; actual: string }>
}
```

It uses no test framework, no `node:` API and no JSON import. `bsv-wallet` calls it
on Hermes, on a device or simulator, against the real Nitro module. It has two phases.

1. **Known answers.** Fixed vectors, checked against the backend directly. They do not
   depend on the SDK's JS code, so a JS bug cannot hide a backend bug. Sources, checked
   in this session:
   - **Hash, HMAC, RIPEMD-160, AES-GCM:** exact expected values in
     `conformance/vectors/sdk/crypto/{sha256,hmac,ripemd160,aes}.json`.
   - **BRC-42 (private and public child):** five exact vectors each in
     `primitives/__tests/BRC42.private.vectors.ts` and `BRC42.public.vectors.ts`
     (from the `sendover` project).
   - **Public key:** `keys/public-key.json` (for example private key 1 gives the
     generator point).
   - **Signing:** the shared JSON has only **three** exact DER vectors
     (`crypto/signature.json`: `sig-der-001`, `-007`, `-010`). `crypto/ecdsa.json`
     asserts verification and DER length, not signature bytes. `DRBG.vectors.ts` is
     HMAC-DRBG and the P-256 case, not secp256k1 signatures. PR 1 therefore adds a
     small table of exact RFC 6979 low-S secp256k1 vectors (published vectors from
     other implementations, for example the Bitcoin Core and Trezor test sets, plus
     edge keys and digests). Each value is produced once with an independent
     implementation and recorded with its provenance in the file header.
   - **Embedding.** The vectors are checked-in TypeScript literals in
     `SyncCryptoConformanceVectors.ts`. They are **not** generated and the module does
     not import the JSON, so it runs on Hermes. The BRC-42 rows equal the sendover vectors,
     and a test pins that. A second test recomputes the hash, HMAC, PBKDF2 and AES-GCM
     rows with `node:crypto`, and checks each public key against the SDK. No file is
     generated by repository tooling, so the generated-files rule does not apply.
   - **Parity class.** The new signing vectors stay in the TypeScript module. They do not
     go into `conformance/vectors`. Go and Python runners run every `required` vector
     there, and section 8 keeps them out of this PR.
2. **Differential.** A small seeded generator (the same seed gives the same run) makes
   random and edge inputs. For each input the checker calls the backend directly and
   compares with the JS reference computed under `runWithoutSyncCryptoBackend`.
   It then registers the backend and compares the SDK entry points (`PrivateKey.sign`,
   `toPublicKey`, `deriveChild`, …) with the reference. This second pass proves
   the guards and the fallbacks, not only the backend.

`runWithoutSyncCryptoBackend(fn)` clears the registry for the duration of a
synchronous `fn` and restores it in a `finally`. It is public API, because
application test suites also need a JS reference.

Edge inputs that the generator always includes:

- keys `1`, `2`, `n-1`, `n-2`, and keys with leading zero bytes;
- digests `0`, `1`, `n-1`, `n`, `n+1`, `2^256-1`, and short digests;
- signatures with `r` or `s` of 31 and 32 bytes (DER lengths 68 to 72), `r` with the
  high bit set, `s` above and below `n/2`;
- verify: high-S accepted, `r` or `s` equal to `0` or `n`, off-curve and missing
  coordinates (the outcome must equal JS, which is a throw or `false`);
- tweaks `0`, `n-1`, `n`, `n+1`, and `k + t = n` (zero result: must throw);
- BRC-42: empty, long and non-ASCII invoice numbers, with and without callbacks;
- public key at infinity as the result of a tweak;
- AES-GCM: empty plaintext, 32-byte IV, a flipped tag bit (must give `null`);
- hash inputs of length 0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128 and 1 MiB.

### 4.3 In-repo tests

A reference backend, built from the SDK's own JS code under
`runWithoutSyncCryptoBackend`, must pass the checker. For each operation a
deliberately wrong backend (one flipped byte, a wrong length, a thrown error, a
`Promise` return) must fail it, or must trigger the right fallback. This
proves that the checker has teeth.

## 5. Hash and AES injection

`Hash.ts` resolves `NODE_CRYPTO` once at module load. `SHA256`, `SHA512` and the HMAC
classes capture the native object in a private field at construction.
`SymmetricKey.ts` has a second copy of the same probe and uses `Buffer`. The patch
adds a third read, `globalThis.__bsvNativeCrypto`, which must be set before any SDK
module loads. An application that imports in the wrong order silently loses
acceleration.

The seam replaces this with registration:

- The sync backend carries the hash and AES operations in section 2. They are bytes
  in, bytes out. No `Buffer`, no Node object.
- The lookup is lazy. `sha256()` and the other one-shot functions read the registry on
  each call (one property read). Registration works at any time after import.
- Order of use: registered backend, then the existing Node builtin probe, then JS.
  Behavior on Node does not change when nothing is registered.
- An incremental object (`new SHA256()`) decides at construction. An object built
  before registration keeps its implementation to the end. This is stated in the JSDoc.
- A helper, `syncCryptoBackendFromNodeCrypto(nodeCrypto)`, builds the hash, HMAC,
  PBKDF2 and AES operations from a Node-compatible object (`createHash`,
  `createHmac`, `pbkdf2Sync`, `createCipheriv`, `createDecipheriv`). `bsv-wallet`
  passes its existing quick-crypto object and gets the same behavior as
  `__bsvNativeCrypto` today, without the load-order rule. A backend that implements
  one-shot operations natively is faster: one JSI crossing, not three.
- `SymmetricKey` maps a `null` from `aes256GcmDecrypt` to its existing
  authentication error. A throw falls back to JS (the Node path today reports every
  error as an authentication failure and never falls back. That behavior is kept
  for the Node builtin path and is not carried into the registered path).

`packages/sdk/README.md` mentions async platform SHA-256 in `ProtoWallet`. That path
is unrelated and does not change.

## 6. Security and threat model

**Asset.** Private keys, ECDH shared points and signatures pass through the backend.

**Trust.** The backend is code in the application's own JS realm. It is trusted at
the same level as the SDK. The async seam already makes this choice. The global
registry key is a writable property of `globalThis` in both seams.

**What the seam does not add.** Any code that can write
`globalThis.__bsvSdkSyncCryptoBackendV1` can also replace `PrivateKey.prototype.sign`
or `Hash.sha256`. In a single JS realm there is no boundary to defend here. The seam
turns an unreviewed patch of `dist` files into one documented, testable point.
A first-registration-wins or "freeze" option was considered and rejected: it would
not stop prototype patching, and it would make test setup harder.

**Accident risk.** The real risk is a mismatched or wrong build that signs without
error: wrong architecture, wrong curve parameters, a changed nonce function. Mitigations:

- the registration self-test (section 4.1);
- the conformance checker in the application's own CI and device tests;
- SDK-side guards, so unusual inputs never reach native code;
- structural validation of every output (type, length, prefix, DER shape, low-S);
- `onFallback`, so repeated `threw` or `invalid-output` events are visible.

**Not detected.** A structurally valid but wrong signature or boolean. The SDK does
not verify its own signatures after signing, because that removes the speed gain.
An application may do so at its own call sites.

**Secrets.** The SDK creates the `Uint8Array` copies for each call and does not keep
them. A JS `BigNumber` cannot be zeroed, so the SDK does not claim zeroization.
`onFallback` never receives inputs or key material.

**Side channels.** A native `libsecp256k1` call is a better constant-time posture
than JS `mulCT`. The seam does not weaken any JS path that is still in use.

## 7. `Transaction.sign` and batch verify

Out of scope for PR 1. The patch has two large tiers there: the Tier-3 engine
(`globalThis.__bsvEngineNative.batchSignP2pkhInputs`, a framed skeleton plus 73-byte
meta records) and Tier 2 (`batchEcdsaSign`, one async crossing). Both are async.
They also move per-input sighash work to native code.

How they fit later, without a new registry:

- Add optional **async** operations to the **async** seam, behind `supportsCrypto`
  (the existing extension point): `signDigestBatch(items)` first. The async seam
  already has `verifyDigestBatch`, used by `@bsv/verifast`.
- A native sighash-plus-sign engine becomes one more async operation with a
  versioned, documented binary frame. `Transaction.sign` calls it only when every
  input is eligible and falls back to the per-template path otherwise, as the patch does.
- **Do not copy the patch's `nativeBatchP2pkh` metadata.** It puts the private key on
  the public unlocking template object. Any holder of the template could read the
  key. A later design keeps the signing plan in a module-private `WeakMap` that only
  `Transaction.ts` can read.

**What `bsv-wallet` loses when it deletes the patch after PR 1:** the Tier-3 engine
and the Tier-2 batched signing. Per-input signing still uses the sync backend
(`P2PKH.sign` calls `privateKey.sign`, and `toPublicKey` is cached). Sighash
preimages are built in JS. Large transactions will be slower than with the patch
until the async batch operation exists. See open question 2.

## 8. Cross-language

TypeScript is the reference for Go and Python. This change adds no wire, encoding,
key-derivation or capability behavior. It is an in-process substitution that must
return identical bytes. Go and Python need no implementation.

The new known-answer vectors reuse `conformance/vectors/sdk/crypto`. The edge vectors
(digest `>= n`, high-S verify) are kept in the TypeScript conformance module in PR 1.
Promoting them to portable JSON would make the Go and Python runners execute them. That
could expose a divergence there, and per the repository rule it needs a genuine
problem first. It is a separate step.

## 9. Compatibility, release and documentation

- **Additive.** With no registered backend every code path is the current one. A
  registered backend changes timing, not bytes. No existing export changes. This
  follows the [compatibility contract](../../about/compatibility.md): new
  capabilities are additive, an unsupported operation has a compatible fallback,
  and accepted inputs, defaults, results, errors and encodings stay the same. The
  seam touches no wire or BRC-100 boundary, so the legacy-client interoperability
  evidence in that document does not apply. The evidence for this change is the
  byte-equality suite in sections 4 and 10, run on the unchanged default path and with
  a registered backend. Because `@bsv/sdk` is Tier 0 and the change is in cryptography,
  the PR description records the trust-boundary review in section 6.
- **Release.** `AGENTS.md`, `changes/README.md` and CI forbid a feature PR from
  editing a public package `version`. The brief for this work asked for a version
  bump; the repository rule wins. PR 1 adds one change file:
  `pnpm change @bsv/sdk:minor --summary "…" --migration "No consumer migration is required."`
  The generated `chore: version packages` PR bumps the version. `bsv-wallet`
  can then move from its patch against 4.2.2 to that release.
- **Docs.** Update the SDK README (a "Native cryptography backends" section next to
  the existing backend text), the JSDoc of every new export, and add an example for
  the `bsv-wallet` style registration. Do **not** regenerate the stale ts2md output in
  `packages/sdk/docs/reference`. Revert any churn there.
- **Bundle.** The registry, guards and self-test vectors enter the main bundle. The
  conformance checker and full vectors do not. Measure with the browser budget
  (`packages/sdk/browser-budget.json`). Budgets are advisory, but report the delta.
- **Mobile peer exports.** Mirror the new `primitives` exports in
  `wallet-toolbox/mobile/sdk-peer-exports.ts`.
- **Performance of the default path.** Each hooked call adds one `globalThis`
  property read when no backend is registered. Measured on Node 26 with the built ESM
  package: the lookup costs about 4 ns, and a 32-byte `sha256` costs about 1.25 µs, so the
  overhead is below 1 percent. A call that reaches an installed backend adds a short
  closure and the output checks.

## 10. Test plan

Tests first, per hook, in this order.

1. Registry: register, replace, unregister by identity, the self-test failure,
   `Promise`-returning backend rejected, `runWithoutSyncCryptoBackend` restores
   state after a throw.
2. Per primitive (`ECDSA`, `PrivateKey`, `PublicKey`, `Signature`): a spy backend
   proves routing when eligible. `customK` (number and function) and
   `forceLowS=false` never reach it. Key `0`, negative, `>= n` never reach it. A digest
   `>= n` arrives reduced. A throw, a wrong length, a wrong prefix and a high-S
   output each fall back to JS and emit the right event. Results equal the JS result
   byte for byte.
3. `deriveChild`: callback order and arguments equal the JS order. A cache hit skips
   the backend ECDH. A throwing composite falls back to JS.
4. Hash and AES: one-shot and incremental routing, construction-time capture,
   `null` versus throw for AES-GCM, the Node-crypto adapter.
5. The conformance checker: the reference backend passes, each mutated backend fails.
6. Existing suites: `pnpm --filter @bsv/sdk test` with no backend registered, to prove
   no change. Then the same BRC-42 and ECDSA vector suites with the reference
   backend registered.

Repository gates before the PR: focused tests, `pnpm --filter @bsv/sdk test:coverage`,
`pack:check`, lint and format, and `pnpm health:check` from a worktree outside the
main checkout (after a build, before typecheck).

## 11. What `bsv-wallet` does after PR 1

```ts
import { registerSyncCryptoBackend, syncCryptoBackendFromNodeCrypto } from '@bsv/sdk'
import { runSyncCryptoConformance } from '@bsv/sdk/primitives/SyncCryptoConformance'

registerSyncCryptoBackend(
  {
    name: 'bsv-secp-native',
    ...syncCryptoBackendFromNodeCrypto(quickCrypto), // hash, HMAC, PBKDF2, AES-GCM
    // Thin wrappers over the Nitro module. Its methods take and return ArrayBuffer,
    // so each wrapper converts at the edge. Method names are those of the patch.
    signDigest: (k, d) => new Uint8Array(secp.ecdsaSign(buf(d), buf(k))),
    verifyDigest: (p, d, s) => secp.ecdsaVerify(buf(d), buf(s), buf(p)), // the module normalizes s
    publicKeyFromPrivate: k => new Uint8Array(secp.pubkeyCreateUncompressed(buf(k))),
    multiplyPublicKey: (p, s) => new Uint8Array(secp.ecdhSharedPointUncompressed(buf(s), buf(p))),
    tweakPrivateKeyAdd: (k, t) => new Uint8Array(secp.privkeyTweakAdd(buf(k), buf(t)))
    // tweakPublicKeyAdd -> pubkeyTweakAddUncompressed, recoverPublicKey -> ecdsaRecoverUncompressed
    // (takes a 65-byte compact signature, so the wrapper builds [31 + id, r, s])
  },
  { onFallback: e => __DEV__ && console.warn('[sdk-crypto]', e.operation, e.reason, e.detail) }
)
```

The composites map to `brc42DeriveChild` and `brc42DeriveChildPubUncompressed`. Those
native methods take the invoice as a **string**. The seam passes UTF-8 bytes. The
wrapper decodes them, which is exact because the SDK sends a composite only for a
well-formed invoice string (see the guards table). A bytes entry point in the module
would remove the decode.

The patch file, `NativeSecp.js` and the `globalThis.__bsvSecpNative`,
`__bsvNativeCrypto` and `__bsvEngineNative` probes are deleted. The app's CI runs
`runSyncCryptoConformance` against the module on a simulator.

## Decisions of the maintainer

The maintainer answered the open questions of the first draft on 2026-12-17.

1. **Schnorr:** deferred. The operation names are reserved and not implemented.
2. **`Transaction.sign` batching and the engine:** accepted. `bsv-wallet` loses its
   batch tiers until a follow-up adds async `signDigestBatch`.
3. **Self-test:** on by default. A failing backend makes `registerSyncCryptoBackend` throw.
4. **Hash scope:** include incremental hashing **everywhere SDK hashing takes place**.
   The seam covers the one-shot functions (`sha1`, `sha256`, `sha512`, `ripemd160`,
   `hash256`, `hash160`, `sha256hmac`, `sha512hmac`, `pbkdf2`) and every hash class
   (`SHA1`, `SHA256`, `SHA512`, `RIPEMD160`, `SHA256HMAC`, `SHA512HMAC`; `SHA1HMAC` is
   built on `SHA1`). `createHash` accepts `sha1` and `ripemd160` as well.
5. **Versioning:** the change file replaces the version bump.
6. **BotBoard:** no handle. This work does not affect other agents.

## Implementation notes

- A backend object needs no `supportsCrypto`: a method is present or absent.
- An incremental hash object fixes its implementation at construction. A failure while
  the object is in use (a malformed digest) is reported to the caller and cannot move to
  JavaScript, because the input is not retained. A failure at construction falls back.
- The vectors are checked-in TypeScript literals produced once with `@noble/curves` and
  `node:crypto`, and cross-checked against the SDK. The BRC-42 rows equal the sendover
  vectors, and a test pins that. No new JSON enters `conformance/vectors`.
- The in-repo reference backend (`createJavaScriptSyncCryptoBackend`) and the Node adapter
  (`syncCryptoBackendFromNodeCrypto`) are exported from the conformance subpath and from
  `primitives` respectively.
- Private (`#`) methods are avoided in `PublicKey`, `PrivateKey` and `Signature`: their
  constructors call `super` conditionally, and downleveled private methods break that.
  The hooks are module-level functions.
