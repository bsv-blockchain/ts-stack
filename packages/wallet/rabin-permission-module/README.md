# Rabin Permission Module

`@bsv/rabin-permission-module` implements the BRC-206 draft of the BRC-98
`p rabin` scheme. A wallet host registers it under the `rabin` scheme.
Applications request a modulus or a signature through the existing BRC-100
`encrypt` method. The ciphertext is an uninterpreted script-number carriage:
one push of `n` for `key`, or pushes of the signature and padding for `sign`.

## Install

```bash
npm install @bsv/rabin-permission-module @bsv/wallet-toolbox-client @bsv/sdk
```

## Protocol

```text
p rabin <key|sign> <2048|3072|4096> <logicalProtocolID>
```

The logical protocol ID is 5–382 bytes of lowercase ASCII words. The security
level, key ID, counterparty, privileged flag, and privileged reason stay in
their ordinary BRC-43 fields. `key` and `sign` for the same logical protocol,
key ID, counterparty, privilege, and modulus size share one Rabin key. The
factors come from BRC-42 followed by HKDF-SHA256 with salt `BRC-206 p rabin v1`.
Both primes are exactly half the modulus width, congruent to 3 mod 4, and pass
trial division through 4096 plus the sixteen fixed Miller-Rabin witnesses.

A signature is the principal CRT root for the smallest padding in
`0 <= padding < 65536` such that:

```text
(signature^2 + padding) mod n == LE(SHA-256(message))
```

That is the equation Rúnar checks on chain. `decrypt` is rejected: revealing a
square root of an arbitrary residue would factor `n`.

```ts
import {
  createRabinModule,
  decodeRabinKey,
  decodeRabinSignature
} from '@bsv/rabin-permission-module'
import { WalletPermissionsManager } from '@bsv/wallet-toolbox-client'

const rabin = createRabinModule({
  keyDeriver: wallet.keyDeriver,
  authorize: async request => showRabinPrompt(request)
})

const manager = new WalletPermissionsManager(wallet, adminOriginator, {
  permissionModules: { rabin }
})

const key = await manager.encrypt(
  {
    protocolID: [2, 'p rabin key 2048 rabin oracle feed'],
    keyID: 'price',
    plaintext: [],
    counterparty: 'self'
  },
  'app.example'
)

const signed = await manager.encrypt(
  {
    protocolID: [2, 'p rabin sign 2048 rabin oracle feed'],
    keyID: 'price',
    plaintext: messageBytes,
    counterparty: 'self'
  },
  'app.example'
)

const modulus = decodeRabinKey(key.ciphertext)
const { signature, padding } = decodeRabinSignature(signed.ciphertext)
```

Security level 0 is implicit. Levels 1 and 2, and every privileged request,
require the `authorize` callback to return literal `true` before any key is
derived. Grants last five minutes by default, never more than 24 hours, and
are capped at 1,024 entries. At most 64 authorization prompts and 16 key
generations may be in flight, and at most 128 factorizations stay cached.
`dispose` and `lock` overwrite cached secret bytes.

The module is trusted wallet code. Applications receive `n`, the signature, and
the padding. They do not receive `p`, `q`, or the BRC-42 seed.

## Threat model

The module accepts only `encrypt`. `onRequest` and `onResponse` reject every
other method. A `WalletPermissionsManager` does not apply ordinary basket and
label grants to names that start with `p `; it asks the registered module
instead. Rejecting those hooks is what stops an originator from writing a
`p rabin …` basket or label, or from listing every action that carries one,
without a grant.

`decrypt` stays rejected. A square root of an arbitrary residue modulo `n`
factors `n`.

### Short-hash relation attack

Verification publishes a square root modulo `n` of a short value,
`LE(SHA-256(message)) - padding`. The hash is 256 bits and `n` is at least
2048 bits. The short-hash relation attack, from Desmedt–Odlyzko and made
practical by Coron, Naccache, Tibouchi and Weinmann against ISO/IEC 9796-2 and
EMV, looks for a multiplicative relation among many such short values.
Combining the matching signatures produces two distinct square roots of one
residue, and their difference factors `n`. A factored modulus forges later
signatures under that key. Those published breaks used hashes shorter than
SHA-256, so the concrete cost here is higher. The module still must not offer
an unlimited signing oracle.

Security level 0 does not prompt, and the originator is not an input to key
derivation, so every application the wallet serves can collect signatures
under the same level-0 key. The padding search is unprompted work as well.
The module counts `sign` requests per originator: at most 30 in any
60-second window, across at most 1,024 originators. A host may set a lower
`signRateLimit` or `maxSignRateOrigins`, not a higher one. A request past
either cap is rejected before key generation or signing. `key` requests are
not counted, because the modulus is public. `dispose` and `lock` clear cached
factors and grants, and they do not reset the windows, because they do not
rotate the key. The limit slows collection. It does not by itself make the
relation infeasible. Use level 1 or 2 for any key that must stay unforgeable.

## Verification

```bash
pnpm --filter @bsv/sdk build
pnpm --filter @bsv/wallet-toolbox-client build
pnpm --filter @bsv/rabin-permission-module typecheck
pnpm --filter @bsv/rabin-permission-module lint
pnpm --filter @bsv/rabin-permission-module test:coverage
pnpm --filter @bsv/rabin-permission-module test:property
pnpm --filter @bsv/rabin-permission-module build
pnpm --filter @bsv/rabin-permission-module pack:check
```

## License

Apache License 2.0. See `LICENSE`.
