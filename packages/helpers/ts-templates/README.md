# BSV Script Templates

Candidate `2.2.0` adds the 1Color attribute reader (`readOneColorAttributes`, `reqMatchesDeploy`), `OneColor.lockRemainder` and the 36-byte-aware `oneColorTokenId*` helpers on top of published `2.1.1` (the `OneColor` BRC-162 template and SDK4 peer support). Existing templates, wire formats and defaults remain supported. The additive APIs and migration guidance are documented below.

BSV BLOCKCHAIN | Script Templates

A collection of script templates for use with the official BSV TypeScript SDK

## Overview

The goal of this repository is to provide a place where developers from around the ecosystem can publish all manner of script templates, without needing to update the core library. We're generally neutral and unbiased about what people contribute, so feel free to contribute and see what people do with your cool idea!

## Using

You can write code like this:

```ts
import { Transaction } from '@bsv/sdk'
import { OpReturn } from '@bsv/templates'

// Then, just use your template with the SDK!
const instance = new OpReturn()
const tx = new Transaction()
tx.addOutput({
  lockingScript: OpReturn.lock(...),
  satoshis: ...
})
```

## Module compatibility

Published 1.10.3 repairs CommonJS SDK import interop reported
in [stack#571](https://github.com/bsv-blockchain/ts-stack/issues/571). Both
`require('@bsv/templates')` and ESM imports construct and sign the same scripts;
root and `@bsv/templates/MandalaToken.ts` exports retain their public shape.
No API or script-encoding migration is required.

The unpublished 1.10.4 candidate retains that runtime repair and adds the packed
consumer-check command. `pnpm pack:check` runs synthetic signed spends from exact packed artifacts in
clean CJS and ESM consumers with published SDK 2.8.0 and the candidate SDK.
For offline qualification, `TEMPLATES_PUBLISHED_SDK_TARBALL` may name a local
SDK 2.8.0 tarball. The check verifies the reviewed registry SHA-512 digest and
installed version for either the downloaded or supplied artifact; resolver age
policy and lifecycle-script restrictions stay unchanged.

## Current Templates

| Name                                            | Description                                              |
| ----------------------------------------------- | -------------------------------------------------------- |
| [Bsv21Binary](./src/Bsv21Binary.ts)             | Lock and decode BRC-162 (BSV-21 binary) token outputs    |
| [OneColor](./src/OneColor.ts)                   | Lock, decode and read BRC-162 1Color token outputs       |
| [OpReturn](./src/OpReturn.ts)                   | Tag data in a non-spendable script                       |
| [Metant](./src/Metanet.ts)                      | Create transactions that follow the Metanet protocol     |
| [MultiPushDrop](./src/MultiPushDrop.ts)         | Create data tokens with multiple trusted owners          |
| [P2MSKH](./src/P2MSKH.ts)                       | Spend with an M-of-N public-key threshold                |
| [R1K1Wallet](./src/R1K1Wallet.ts)               | Use P-256 hardware normally and a K1 recovery key        |
| [R1Comb](./src/R1Comb.ts)                       | Let any one of 1..5 P-256 hardware keys open a vault     |
| [WotsPlusRfc8391](./src/WotsPlusRfc8391.ts)     | Canonical `wots-plus-rfc8391`: ECDSA plus RFC 8391 WOTS+ |
| [PostQuantumWallet](./src/PostQuantumWallet.ts) | Deprecated: ECDSA plus a one-time WOTS+ signature        |
| [SPHINCSWallet](./src/SPHINCSWallet.ts)         | Spend with ECDSA plus a stateless SLH-DSA signature      |

### Signing trust boundary

Signing templates validate the source transaction ID, output index, satoshi
amount, locking script, sequence, and signature scope before requesting a
wallet signature. When both a complete source transaction and explicit source
metadata are supplied, they must agree exactly. Treat validation failures as a
source-provenance or transaction-construction error; do not retry by discarding
one of the conflicting values.

`MultiPushDrop` signs only its complete canonical contract shape and supports
at most 120 distinct compressed locking keys. Its documented trusted-owner
model still applies: any one owner can spend or destroy the token.

`P2MSKH` signs only when the ordered public-key list hashes to the commitment in
the source locking script and the wallet-derived signing key belongs to that
list. Preserve the same ordered list while gathering incremental signatures;
an address, key list, or partial unlocking script from an untrusted party is
validated but is not itself proof that the intended payment policy is safe.

### BRC-162 tokens: `Bsv21Binary`

`OneColor` is the BRC-162 1Color template. It reads and writes the same outputs
as `Bsv21Binary` and also the 36-byte token id of an asset first deployed under
BRC-161 at a nonzero output (`<txid>_<vout>`); a 36-byte id with vout 0 is
rejected. `Bsv21Binary` is unchanged and still accepts only 32-byte ids.

`Bsv21Binary` builds and reads [BRC-162](https://brc.dev/162) (BSV-21 binary)
token outputs. A token output is a fixed prefix on an ordinary locking script:

```
<token id | OP_0> <amount> OP_2DROP [<payload> OP_DROP] OP_DUP OP_HASH160 <pkh> OP_EQUALVERIFY OP_CHECKSIG
```

```ts
import { PrivateKey } from '@bsv/sdk'
import { Bsv21Binary, encodeStrictCbor, tokenIdFromString, tokenIdToString } from '@bsv/templates'

const owner = PrivateKey.fromRandom()
const pubKeyHash = owner.toPublicKey().toHash() as number[]

// A deploy output has a null token id; its payload is a strict-CBOR map.
const template = new Bsv21Binary()
const deployScript = template.lock(null, 0n, pubKeyHash, encodeStrictCbor({ sym: 'USD', dec: 2n }))
console.log(Bsv21Binary.decode(deployScript).role) // 'deploy'

// Later outputs name the token by `<deploy txid, 64 lowercase hex>_0`.
const tokenId = `${'ab'.repeat(32)}_0`
const lockingScript = template.lock(tokenId, 1_000_000n, pubKeyHash) // amounts are bigint

const decoded = Bsv21Binary.decode(lockingScript)
console.log(decoded.role) // 'value' ('authority' when the amount is 0n)
console.log(decoded.amount) // 1000000n
console.log(decoded.tokenId !== undefined && tokenIdToString(decoded.tokenId) === tokenId) // true
console.log(tokenIdFromString(tokenId).length) // 32 wire bytes, natural order
```

Every value has exactly one accepted encoding, so every engine that reads the
same bytes reads the same token output:

- **Token id:** a direct push of exactly 32 bytes (the deploy txid in natural
  byte order), or `OP_0` on a deploy. `OP_PUSHDATA*` is not accepted.
- **Amount:** `bigint`, `0` to `2^64 - 1`. `0` is `OP_0`, `1` to `16` are
  `OP_1` to `OP_16`, anything larger is a direct push (`0x01` to `0x09`) of the
  minimal little-endian script number. Policy caps below `2^64 - 1`, aggregate
  arithmetic and conservation across inputs and outputs belong to the caller.
- **Role:** `deploy` (no id), `authority` (id, amount `0`) or `value`.
- **Invalid vs. not a token:** `isTokenShaped(script)` tells a script that
  starts `<push> <push> OP_2DROP` from any other script. `Bsv21Binary.decode`
  throws `Bsv21BinaryError` for a token-shaped script that is not canonical
  (for example amount `5` pushed as `01 05`), so it is never silently read as
  "not a token".

### 1Color payload attributes

`readOneColorAttributes(payload)` reads the payload of a 1Color output under
the BRC-207 wallet rules. It is pure and never throws, whatever it is given.
`payload` says what the output carries:

- `'absent'`: no payload push;
- `'empty'`: a zero-byte payload (`OP_0 OP_DROP`);
- `'opaque'`: nonzero bytes that are not a strictly valid DAG-CBOR map
  (trailing bytes, unsorted or duplicate keys, a non-map, bytes outside
  0..255). Nothing is recovered from it;
- `'map'`: a strictly valid DAG-CBOR map, also returned as `map`.

Each reserved field (`dec`, `sym`, `icon`, `req`, `ext`) is
`{ status: 'absent' }`, `{ status: 'valid', value }` or
`{ status: 'malformed', reason }`. Every field is `'absent'` unless `payload`
is `'map'`. In a map, a reserved key that is present but ill-shaped is
`'malformed'`, never `'absent'`:

- `dec`: a CBOR unsigned integer `0` to `18`. A float, even `2.0`, is malformed;
- `sym`: text;
- `icon`: exactly `[mediaType text, bytes]`. A display treats a malformed icon
  as absent;
- `req`: a map from processing-profile ids (`isProfileId`) to exactly
  `{ params, version }`, `version` a CBOR unsigned integer `1` to `2^32 - 1`
  and `params` any value, including `null`. `reqBytes` is the exact wire span
  of the `req` value, set only when `req` is valid;
- `ext`: a map from processing-profile ids to any value.

`reqMatchesDeploy(deploy, later)` checks that a later output repeats the
deploy's `req`. It fails closed, in this order: a malformed deploy `req` gives
`false` for every later output; a later output without `req` gives `true`; a
malformed later `req` gives `false`; otherwise the canonical DAG-CBOR bytes
must be equal, and a deploy without `req` counts as the empty map `a0`. Bytes
are compared as written, so `params: 1.0` never matches `params: 1`.

`OneColor.lockRemainder(tokenId, amount, remainder, payload?)` puts the 1Color
prefix in front of any locking script. With no payload and a remainder that
starts with `<push> OP_DROP`, it writes the empty-payload marker
`OP_0 OP_DROP` first (BRC-162), so the remainder's first push is never read as
a payload. A push here is `OP_0`, `OP_1NEGATE`, `OP_1` to `OP_16` or any data
push. `needsEmptyPayloadMarker(remainder.chunks)` tells whether it will.

New 1Color code should prefer `oneColorTokenIdFromString` and
`oneColorTokenIdToString`, which accept 32- and 36-byte ids.
`tokenIdFromString` and `tokenIdToString` accept 32-byte (`_0`) ids only.

```ts
import { PrivateKey } from '@bsv/sdk'
import {
  OneColor,
  encodeStrictCbor,
  oneColorTokenIdFromString,
  readOneColorAttributes,
  reqMatchesDeploy
} from '@bsv/templates'

const pubKeyHash = PrivateKey.fromRandom().toPublicKey().toHash() as number[]
const template = new OneColor()

const deployScript = template.lock(null, 0n, pubKeyHash, encodeStrictCbor({ sym: 'USD', dec: 2n }))
const deploy = readOneColorAttributes(OneColor.decode(deployScript).payload)
if (deploy.dec.status === 'valid') console.log(deploy.dec.value) // 2

const tokenId = `${'ab'.repeat(32)}_1` // a BRC-161 asset deployed at output 1
console.log(oneColorTokenIdFromString(tokenId).length) // 36
const later = readOneColorAttributes(
  OneColor.decode(template.lock(tokenId, 5n, pubKeyHash)).payload
)
console.log(later.payload) // 'absent'
console.log(reqMatchesDeploy(deploy, later)) // true: the later output omits req
```

### Strict CBOR payloads

Payload attributes are read from a small, dependency-free subset of
[DAG-CBOR](https://ipld.io/specs/codecs/dag-cbor/spec/), so two decoders cannot
read different attributes from the same bytes. `encodeStrictCbor` writes it,
`decodeStrictCbor` throws `StrictCborError` and `tryDecodeStrictCbor` returns
`undefined` for anything outside it:

- the top level is a map with text keys, strictly increasing by encoded bytes
  (no duplicates);
- values are unsigned integers up to `2^64 - 1` (`bigint`), byte strings
  (`Uint8Array`), strict UTF-8 text, `null`, booleans and nested maps;
- headers are definite and minimal-length;
- nesting depth is at most `STRICT_CBOR_MAX_DEPTH` (4), the encoding is at most
  `STRICT_CBOR_MAX_BYTES` (4096) and there are no trailing bytes.

Floats, tags (including 42), negative integers, arrays and indefinite lengths
are refused.

Version 2.0.0 removes `MandalaToken`, `MandalaAdmin` and `ADMIN_PROTOCOL`;
BRC-162 `Bsv21Binary` outputs replace them and are not wire-compatible.

### R1-K1 hardware wallet

`R1K1Wallet` commits to `HASH160(compressedR1PublicKey || privateSalt)` and a
separate secp256k1 public-key hash. The salt hides reuse of a PIV public key
until an R1 spend reveals both values. Keep every 32-byte salt backed up with
the wallet metadata; losing it disables that output's R1 path but not K1
recovery.

```ts
import { Hash, type PrivateKey, Utils } from '@bsv/sdk'
import { R1K1Wallet } from '@bsv/templates'

declare const compressedP256PublicKeyHex: string
declare const k1RecoveryPrivateKey: PrivateKey
declare const signWithYubiKeyPiv: (digest: Uint8Array) => Promise<Uint8Array>

const template = new R1K1Wallet()
const r1PublicKey = Utils.toArray(compressedP256PublicKeyHex, 'hex')
const salt = crypto.getRandomValues(new Uint8Array(32))
const lockingScript = await template.lock(
  Hash.hash160([...r1PublicKey, ...salt]),
  Hash.hash160(k1RecoveryPrivateKey.toPublicKey().encode(true) as number[])
)

const normalSpend = template.unlock({
  path: 'r1',
  publicKey: r1PublicKey,
  salt,
  // Submit this 32-byte digest unchanged to PIV GENERAL AUTHENTICATE.
  // Return the YubiKey DER ECDSA signature (or raw 64-byte r || s).
  signDigest: digest => signWithYubiKeyPiv(digest)
})

const recoverySpend = template.unlock({
  path: 'k1',
  privateKey: k1RecoveryPrivateKey
})
```

The synthesized P-256 verifier produces a 959,632-byte locking script after
constructor commitments are baked. This exceeds common 500 KB miner policy;
confirm the target miner's limits before funding an output.

An R1 unlocking script also pushes the BIP-143 preimage, whose `scriptCode`
contains roughly 960 KB of the contract after `OP_CODESEPARATOR`. The R1 path
therefore involves about 2 MB of locking-plus-unlocking script material, and
the witness alone adds roughly 960 KB to the spending transaction. Account for
the resulting fees and confirm any maximum-transaction policy; `estimateLength`
includes this preimage push. The K1 unlocking script remains small.

PIV proves that the hardware key signed the supplied digest, but a YubiKey
does not display or independently validate the Bitcoin transaction. A PIN or
touch policy protects key use, not transaction intent; review transactions on
a trusted host before approving them.

### R1C vault: `R1Comb`

`R1Comb` (subpath `@bsv/templates/R1Comb.ts`, not in the root entry) is a
1-of-N lock (N = 1..5) that any one committed P-256 key opens
alone. It is the script of the BSV Wallet Vault, made for keys that sign P-256
only, such as a YubiKey PIV slot. No key appears on the chain until it spends:
the lock holds `HASH160(salt || combTable(key))` for each key, and the unlock
reveals one comb table, the salt and a P-256 signature that the script checks
in full over an OP_PUSH_TX sighash preimage.

```ts
import type { Transaction } from '@bsv/sdk'
import * as R1Comb from '@bsv/templates/R1Comb.ts'

declare const p256PublicKeysHex: string[] // 1..5 keys, 33- or 65-byte SEC1
declare const saltHex64: string // 32 random bytes per output; keep it with the wallet
declare const signWithYubiKeyPiv: (digestHex: string) => Promise<number[]> // DER ECDSA
declare const tx: Transaction // version 1; input 0 spends the locked output
declare const sourceSatoshis: number

const keys = p256PublicKeysHex.map(k => R1Comb.compressPubkey(k))
const lockingScript = R1Comb.buildLock({
  commitments: keys.map(k => R1Comb.commitment(k, saltHex64)),
  saltHex64
})

const preimage = R1Comb.sighashPreimage(tx, 0, sourceSatoshis)
// Sign this 32-byte digest unchanged (PIV GENERAL AUTHENTICATE). Either DER S form is accepted.
const derSig = await signWithYubiKeyPiv(R1Comb.signerDigest(preimage))
const unlockingScript = R1Comb.buildUnlock({ preimage, derSig, pubkeyHex33: keys[0], saltHex64 })
R1Comb.verifyVaultInput({ tx, inputIndex: 0, sourceSatoshis, lockingScript, unlockingScript })
```

- A lock is 45,199 bytes for one key and 45,175 + 25·N bytes for N = 2..5
  (`R1C_LOCK_LEN`). An unlock is at most 2,560 bytes (`R1C_UNLOCK_LEN`).
- The spending transaction must be version 1, and the signature scope is
  `SIGHASH_ALL | FORKID`. `buildUnlock` refuses anything else.
- Losing the salt makes the output unspendable: every key's commitment
  includes it.
- `verifyVaultInput` runs the SDK interpreter with `R1C_VERIFY_FLAGS`. Run it
  on every input before broadcast.
- The locks and unlocks are byte-identical to the Vault's. See
  `test/vectors/r1comb/README.md`.

### Canonical hybrid ECDSA + RFC 8391 WOTS+: `WotsPlusRfc8391`

`WotsPlusRfc8391` (subpath `@bsv/templates/WotsPlusRfc8391.ts`, not in the
root entry) is the `wots-plus-rfc8391` script template of
[script-templates](https://github.com/bsv-blockchain/script-templates/tree/main/templates/wots-plus-rfc8391).
That repository's `template.hex` and `SPEC.md` are the authority for the bytes
and the rules; this package stores the same bytes precompiled and passes every
conformance vector in `test/vectors/wots-plus-rfc8391/`, including the spends
in the script interpreter and the BRC-269 addresses.

The lock (39,619 bytes) commits to HASH160 of a compressed secp256k1 public
key and SHA-256 of a 104-byte RFC 8391 WOTS+ public key (WOTSP-SHA2_256:
`pubSeed || otsAddress || ltreeAddress || leaf`). A spend gives an ECDSA
signature over the transaction and a WOTS+ signature over SHA-256 of that
exact ECDSA signature. An unlock is at most 2,361 bytes.

```ts
import { Hash, PrivateKey, type Transaction } from '@bsv/sdk'
import { WotsPlusRfc8391, wotsPlusKeygen, wotsPlusSign } from '@bsv/templates/WotsPlusRfc8391.ts'

declare const ecdsaKey: PrivateKey
declare const skSeed: number[] // 32 secret bytes, one value per output
declare const pubSeed: number[] // 32 public bytes
declare const tx: Transaction // input 0 spends the locked output

const wots = wotsPlusKeygen(skSeed, pubSeed) // layer 0, tree 0, index 0
const template = new WotsPlusRfc8391()
const lockingScript = template.lock(
  Hash.hash160(ecdsaKey.toPublicKey().encode(true) as number[]),
  WotsPlusRfc8391.wotsPublicKeyHash(wots.publicKey)
)

tx.inputs[0].unlockingScriptTemplate = template.unlock({
  ecdsaPrivateKey: ecdsaKey, // or ecdsaPublicKey + signEcdsaDigest(digest)
  wotsPublicKey: wots.publicKey,
  // `message` is SHA-256 of the exact ECDSA checksig bytes.
  signWots: message => wotsPlusSign(message, wots)
})
```

- `WotsPlusRfc8391.toAddress` and `fromAddress` encode and read the BRC-269 V
  address (type `0x02`).
- SPEC section 7 applies: one WOTS+ key per output, never a second WOTS+
  signature with a key (even when the first transaction never reached the
  chain), a deterministic ECDSA signer, and sighash `0x41`. The unlocker binds
  one transaction digest per unlocker, as `PostQuantumWallet` does; a wallet
  must persist that binding across restarts.
- `sighashPreimage`, `ecdsaChecksigSignature`, `wotsMessage` and
  `unlockingScript` build the same spend one step at a time.

### Hybrid ECDSA + WOTS+: `PostQuantumWallet` (deprecated)

`PostQuantumWallet` predates the canonical template and is kept for outputs
that already use its script. Use `WotsPlusRfc8391` for new outputs.

`PostQuantumWallet` (subpath `@bsv/templates/PostQuantumWallet.ts`, not in the
root entry) is the Runar `PostQuantumWallet` contract, stored precompiled. The
lock commits to HASH160 of a compressed secp256k1 public key and HASH160 of a
64-byte WOTS+ public key. A spend gives an ECDSA signature and a WOTS+
signature over those exact ECDSA bytes, including the sighash flag. The signing helpers use `SIGHASH_ALL | FORKID` (0x41), which commits to all
outputs and input outpoints. `unlockingScript()` refuses an ECDSA signature
whose last byte is not 0x41. The on-chain contract can accept another valid
sighash scope, and fields outside that scope would remain changeable; these
helpers do not assemble that spend. WOTS+ is hash-based, so Shor's algorithm
does not apply to it. With one-time WOTS+ key use and an intact key commitment,
recovering the ECDSA key alone does not authorize a new ECDSA signature.
`pubSeed` does not separate WOTS+ keys: the secret chain starts depend only on
the secret seed.

Both public-key commitments are 20-byte HASH160 values. Finding another key
that matches a fixed commitment takes about 2^160 generic classical trials or
2^80 generic quantum work with Grover's algorithm. The SHA-256 WOTS+ chains
do not raise the commitments' quantum preimage margin to 128 bits. A design
requiring that margin needs a different lock with 32-byte commitments.

```ts
import { Hash, PrivateKey, type Transaction } from '@bsv/sdk'
import {
  PostQuantumWallet,
  wotsPlusPublicKey,
  wotsPlusSign
} from '@bsv/templates/PostQuantumWallet.ts'

declare const ecdsaKey: PrivateKey
declare const seed: number[] // 32 secret bytes, one value per output
declare const pubSeed: number[] // 32 public bytes; does not separate keys
declare const tx: Transaction // input 0 spends the locked output

const wotsPublicKey = wotsPlusPublicKey(seed, pubSeed)
const template = new PostQuantumWallet()
const lockingScript = template.lock(
  Hash.hash160(ecdsaKey.toPublicKey().encode(true) as number[]),
  PostQuantumWallet.wotsPublicKeyHash(wotsPublicKey)
)

tx.inputs[0].unlockingScriptTemplate = template.unlock({
  ecdsaPrivateKey: ecdsaKey, // or ecdsaPublicKey + signEcdsaDigest(digest)
  wotsPublicKey,
  signWots: message => wotsPlusSign(message, seed, pubSeed)
})
```

- A lock is 19,636 bytes. An unlock is at most 2,320 bytes
  (`PostQuantumWallet.maxUnlockingScriptLength`).
- `unlock()`, `sighashPreimage()`, `ecdsaChecksigSignature()` and
  `unlockingScript()` require `SIGHASH_ALL | FORKID` (0x41). The subscript is
  the whole locking script. `unlockingScript()` checks the sighash byte before
  the WOTS+ signature. The lock itself can accept another scope; WOTS+
  authenticates the ECDSA signature's scope byte too, and these helpers will
  not build that spend.
- A WOTS+ key is safe for one message only. Use one secret seed per output,
  never reuse an address, and retain the signed transaction for rebroadcast.
  `pubSeed` does not separate keys. `signEcdsaDigest` must be deterministic:
  the same digest must always return the same DER bytes. A new ECDSA signature,
  even with only a new nonce, is a second WOTS+ message.
- `unlock` verifies the ECDSA signature before `signWots` runs, and one unlocker
  signs one transaction digest only. That guard lasts for the life of the
  unlocker. A higher-level wallet must atomically persist each WOTS+ key's
  binding to the exact ECDSA signature bytes before it calls `signWots`, and
  refuse different bytes across restarts or concurrent signers. The wallet
  must keep the completed transaction so it can rebroadcast without re-signing.
- To sign inputs one at a time, use `PostQuantumWallet.sighashPreimage`, sign
  HASH256 of it, pass the DER signature to `ecdsaChecksigSignature`, give the
  result to the WOTS+ signer, and call `PostQuantumWallet.unlockingScript`.
- The locking scripts are byte-identical to Runar compiler output at the commit
  named in `src/PostQuantumWallet.artifact.ts`.

### Hybrid ECDSA + SLH-DSA: `SPHINCSWallet`

`SPHINCSWallet` (subpath `@bsv/templates/SPHINCSWallet.ts`, not in the root
entry) is the Runar `SPHINCSWallet` contract, stored precompiled. It has the
same shape as `PostQuantumWallet`, with SLH-DSA-SHA2-128s (FIPS 205, formerly
SPHINCS+) in place of WOTS+. The lock commits to HASH160 of a compressed
secp256k1 public key and HASH160 of a 32-byte SLH-DSA public key. A spend gives
an ECDSA signature and an SLH-DSA signature over those exact ECDSA bytes.

SLH-DSA is stateless: one key can sign many spends, so a fee bump or a re-sign
is safe and no signing state needs to persist. The cost is size.

|                    | `PostQuantumWallet` | `SPHINCSWallet` |
| ------------------ | ------------------- | --------------- |
| Lock               | 19,636 bytes        | 188,631 bytes   |
| Unlock (max)       | 2,320 bytes         | 8,000 bytes     |
| Signatures per key | 1                   | many            |

```ts
import { Hash, PrivateKey, type Transaction } from '@bsv/sdk'
import { SPHINCSWallet, slhDsaKeyPair, slhDsaSign } from '@bsv/templates/SPHINCSWallet.ts'

declare const ecdsaKey: PrivateKey
declare const skSeed: number[] // 16 secret bytes
declare const skPrf: number[] // 16 secret bytes
declare const pkSeed: number[] // 16 bytes, published in the public key
declare const tx: Transaction // input 0 spends the locked output

const { secretKey, publicKey } = slhDsaKeyPair(skSeed, skPrf, pkSeed)
const template = new SPHINCSWallet()
const lockingScript = template.lock(
  Hash.hash160(ecdsaKey.toPublicKey().encode(true) as number[]),
  SPHINCSWallet.slhDsaPublicKeyHash(publicKey)
)

tx.inputs[0].unlockingScriptTemplate = template.unlock({
  ecdsaPrivateKey: ecdsaKey, // or ecdsaPublicKey + signEcdsaDigest(digest)
  slhDsaPublicKey: publicKey,
  signSlhDsa: message => slhDsaSign(message, secretKey)
})
```

- The on-chain verifier checks the FIPS 205 internal interface
  (`slh_verify_internal`): the message is the raw ECDSA checksig bytes. Signers
  that only offer the external interface add a `0x00 || len(ctx) || ctx` prefix,
  and their signatures do not unlock this output. `slhDsaSign` signs with the
  internal interface and is deterministic (`opt_rand = PK.seed`).
- `slhDsaKeyPair` runs about 290,000 SHA-256 operations and `slhDsaSign` about
  2.2 million, both with the pure-JavaScript SHA-256 of `@bsv/sdk`. Expect
  seconds per signature. `signSlhDsa` can call a faster signer instead.
- `unlock()`, `sighashPreimage()`, `ecdsaChecksigSignature()` and
  `unlockingScript()` require `SIGHASH_ALL | FORKID` as `PostQuantumWallet`
  does, and the same 20-byte commitment margin applies.
- The locking scripts are byte-identical to Runar compiler output at the commit
  named in `src/SPHINCSWallet.artifact.ts`. A lock and spend of this script ran
  on BSV mainnet on 2026-12-08
  ([lock](https://whatsonchain.com/tx/a28f63fa5a5756eec598dd7845c8921bf5eb4155328838beee2ab63229cacf7f),
  [spend](https://whatsonchain.com/tx/f8054eef217bcf9e598283b3dbde95e105f50629633040be69d9cd0b80b12a64)).

## Contribution Guidelines

We're always looking for contributors to add the coolest new templates. Whatever kinds of scripts you come up with - all contributions are welcome.

1. **Fork & Clone**: Fork this repository and clone it to your local machine.
2. **Set Up**: Run `npm i` to install all dependencies.
3. **Make Changes**: Create a new branch and make your changes.
4. **Test**: Ensure all tests pass by running `npm test`.
5. **Commit**: Commit your changes and push to your fork.
6. **Pull Request**: Open a pull request from your fork to this repository.
   For more details, check the
   [repository contribution guidelines](https://github.com/bsv-blockchain/ts-stack/blob/main/CONTRIBUTING.md).

For information on past releases, check out the [changelog](./CHANGELOG.md). For future plans, check the [roadmap](./ROADMAP.md)!

## Support & Contacts

Project Owners: Ty Everett

Development Team Lead: Ty Everett

For questions, bug reports, or feature requests, please open an issue on GitHub or contact us directly.

## License

Current TS Stack changes are licensed under the Apache License 2.0; see
[LICENSE](./LICENSE). This package also retains pre-uniformization code
under the Open BSV License Version 4. Redistributors must preserve
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) and the applicable text in
[`LICENSES/`](./LICENSES/).

Thank you for being a part of the BSV Blockchain Script Templates Project. Let's build the future of BSV Blockchain together!

## SDK4 hotfix peer requirement

The SDK4 peer alternative starts at `@bsv/sdk ^4.0.1`, which restores numeric
wallet results and legacy wire compatibility. Existing SDK2/3 alternatives and
lower bounds remain unchanged. SDK4 users should install the 4.0.1 hotfix; no
application-wallet wire or data migration is required.
