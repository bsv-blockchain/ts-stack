# Test vectors

These files are the conformance test for the template. An implementation conforms if it reproduces every value (SPEC.md section 8). All hex is lowercase. Byte strings are hex.

`../tools/gen-vectors.mjs` writes every file in this folder except `rfc8391/`. `../tools/check.mjs` checks every file.

## `locking-scripts.json`

`cases[]`: `ecdsaHash` and `wotsHash` in, and the locking script out as `lockingScriptLength`, `lockingScriptHead` (bytes 0 to 61) and `lockingScriptSha256`. Bytes 62 to the end equal template bytes 10 to the end.

`invalid[]`: value lengths that an implementation MUST refuse.

## `example.json`, `example-locking-script.hex`

The worked example of BRC-269 section 8: the inputs, every value between them, the address, and the whole 39,619-byte locking script. The keys are public test values. Never use them for funds.

## `wots-keys.json`

Four cases from Rúnar's cross-SDK fixture. `input`: `skSeed`, `pubSeed`, leaf `index`, `layer`, `tree` (a decimal string), `ecdsaPubKeyHash`, `ecdsaSig`, `ecdsaPubKey`. `expected`: the two addresses, the 104-byte `publicKey`, `publicKeyHash`, `lockingScriptSha256`, `digest` = SHA-256(`ecdsaSig`), `wotsSig`, and `unlockingScript`.

## `spends.json`

Whole transactions. For each case, rebuild the prevout locking script from `prevout.ecdsaHash` and `prevout.wotsHash`, run input `inputIndex` with `prevout.satoshis` in a BSV script interpreter, and compare the result with `expect`:

| Case | Expect | Why |
| --- | --- | --- |
| `runar-fixture-spend` | accept | Made by the Rúnar SDK. |
| `example-spend` | accept | The BRC-269 example keys. |
| `runar-keys-spend` | accept | The Rúnar keys, leaf 3. |
| `sighash-none-accepted` | accept | The script does not fix the sighash type. Signers MUST still use `0x41`. |
| `tampered-wots-signature` | reject | One byte of the WOTS+ signature changed. |
| `wots-signs-raw-ecdsa-bytes` | reject | The WOTS+ key signed raw ECDSA bytes, not SHA-256 of them. |
| `wots-key-not-committed` | reject | A valid WOTS+ signature under another key. |
| `ecdsa-key-not-committed` | reject | A valid ECDSA signature under another key. |
| `changed-output` | reject | The transaction changed after signing. |
| `wots-signature-2143-bytes` | reject | The WOTS+ signature is one byte short. |
| `wots-public-key-103-bytes` | reject | The WOTS+ public key is one byte short. |
| `three-items` | reject | Only three stack items. |

## `addresses.json`

BRC-269 V addresses of type `0x02`. `cases[]` encode and decode. `invalid[]` MUST fail to decode as type `0x02`; one of them is the old 47-byte address of the earlier BRC-269 template.

## `rfc8391/`

RFC 8391 WOTS+ vectors from Rúnar commit `dc5ffa383fc0cb20ecdeae6737b887dc5761ad8b`, `tests/vectors/wots-rfc8391/`. Rúnar made them with xmss-reference commit `171ccbd`, the reference implementation of RFC 8391. The two C drivers are included. `runar-wallet-fixture.json` is Rúnar's `conformance/sdk-wots-plus-wallet/fixture.json`, the source of `wots-keys.json` and the first spend. These files are under the MIT licence in `../source/LICENSE`.

| File | Vectors |
| --- | --- |
| `xmss-reference-vectors.json` | 5, with fixed inputs |
| `xmss-reference-random-vectors.json` | 24, with deterministic random inputs |

Each vector has `skSeed`, `pubSeed`, `msg`, the two 32-byte addresses, `pk` (the 67 chain ends), `sig` and `leaf`. The template uses the first 20 bytes of each address.
