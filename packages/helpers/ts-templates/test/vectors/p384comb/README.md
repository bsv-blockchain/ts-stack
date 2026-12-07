# P384C (`P384Comb`) vectors

`P384Comb` builds a 1-of-N P-384 vault lock and its unlock. The script bytes
are a consensus contract. These files pin them.

Design in one line: the lock holds N salted commitments `hash256(salt || T)`.
`T` is the 3,136-byte comb table of one public key. The unlock has six pushes:
`r`, `T`, `s`, `sInv`, preimage, salt. The lock is 24,738 bytes for N = 1. The
unlock is at most 3,481 bytes.

## Files

- `vectors.json` holds the vectors. `src/__tests/P384Comb.test.ts` checks every
  golden, edge, oracle and negative vector in it. Some fields are documentation
  and the test does not read them: the prose fields (`description`,
  `fieldStatus` and its notes), `design.tableForm`, `design.firstColumn`,
  `negatives.lockOf`, `negatives.transactionOf` and, in the edge vectors,
  `transaction.scriptCodeHex` and `transaction.sighashScope`.
- `lock-n1.hex` is the N = 1 lock of `golden[0]`, as hex. The test compares it
  byte for byte with `buildLock`.

## What `vectors.json` holds

- `design`: the comb geometry (6 rows, 64 columns), the table form and the
  first-column rule, the verification flags, the lock lengths for N = 1..5 and
  the maximum unlock length.
- `golden`: 5 spends, one for each N = 1..5. Each has keys, salt, transaction
  fields, the signer's DER signature (low-S for some cases, high-S for
  others) and the expected lock, commitments, preimage, digests, unlock,
  transaction id, table hash, full `R` and `sInv`, and `segments` (see below).
  The full unlock hex is stored for `golden[0]` only. The other cases store
  `unlockSha256`.
- `edge`: 21 spends of N = 1 locks. See the next section. Each stores the
  unlock as `unlockSha256`.
- `oracle`: 3 keys with the private key, the comb table `T` as hex, its sha256
  and the commitment of that table. Each key also has a 48-byte digest
  (`digest48`, the sha384 of the label in `digest48Source`) and a signature over
  it (`signature.r`, `signature.s`).
- `negatives`: 18 changed copies of the unlock of `golden[0]`, and the control.
  See below.
- `fieldStatus`: the same split of values as the next section, in the file.

All hex is lowercase.

## Which values are independent of the module

- The public keys, the table bytes and the commitments of the three `oracle`
  keys were computed with the Go standard library (`crypto/elliptic`).
  Nothing in them comes from `P384Comb`. The key `one` has private key 1, so
  its table is also the table of the generator `G`.
- The oracle signatures and every golden and edge signature were verified with
  Go `crypto/ecdsa`. The test file also verifies the three oracle signatures
  with its own P-384 arithmetic.
- The test file computes the comb walk of every edge vector again with its own
  affine arithmetic. It compares the exceptional cases of that walk with
  `events`, its result with `fullX`, and its 32 table points with the table
  of the module.
- Every spend verdict (golden and edge accept, negatives reject) was confirmed
  in two interpreters: the `@bsv/sdk` `Spend` interpreter and the go-sdk
  interpreter. The test suite runs the `@bsv/sdk` interpreter on every spend. The
  go-sdk run was made outside the suite.

## Which values are regression pins

These values come from a separate reference implementation of the same design.
That implementation is not in this repository. The values prove that
`P384Comb` builds the same bytes as it does. They do not prove that the script
is correct.

- Lock bytes and hashes (`lockSha256`, `lock-n1.hex`).
- Unlock bytes and hashes (`unlockHex`, `unlockSha256`).
- Commitments of the golden and edge keys.
- Preimages, digests and transaction ids of the golden spends.
- Segment lengths of the golden locks.
- The mutated unlocks of `negatives`.

## The edge vectors

The comb adds table points to an accumulator in 64 columns. Three exceptional
cases need their own branch in the addition code:

- the same point is added again (the addition becomes a doubling),
- the opposite point is added (the sum is the point at infinity),
- a point is added to the point at infinity.

Each edge vector is a valid spend that was made to hit one of these cases at a
named column. `events` lists every case that occurs, as `column`, `op`
(`DOUBLE`, `Q` or `G`) and `case` (`infinity`, `same` or `opposite`).
`targets` lists the cases that the vector was made for. Column 0 is the first
column that the loop runs. The accumulator starts at the point at infinity, so
every vector lists a `DOUBLE` and a `Q` case in column 0. The lock has no
doubling and no addition for these two: its first column loads the table entry
of `Q`. The groups are:

- `A`: the key is `G`. The additions hit the same or the opposite point, and
  the accumulator stays at infinity over many columns.
- `B`: keys such as 2G, -G, 3G, or keys solved from the collision relation, so
  that a Q addition or a G addition at a chosen column hits the same or the
  opposite point.
- `C`: extreme values of `u1` and `u2` (1, 2, n - 2, n - 1), so that the digit
  is the same in every column.
- `D`: the full x of `R` is larger than `n`, so `r` in the signature is short
  and the unlock must push the full x.
- `E`: high-S signatures as signed, one of them with an `r` whose top bit is
  set (a 49-byte DER INTEGER).
- `F`: an ordinary signature, as a control.

A wrong branch in the addition code gives a wrong point in the middle of the
loop. A random spend does not show this. These vectors do. `derOriginal` is
the signature as signed and `derLowS` its low-S form. Both build the same
unlock.

## How the negatives are stored

The control is the unlock of `golden[0]`. Each negative is stored as

```
{ prefixLen, suffixLen, middleHex, unlockSha256 }
```

so that

```
mutated = control[0, prefixLen) || middle || control[length - suffixLen, length)
```

`unlockSha256` is the sha256 of the mutated bytes. Each case also has `id`,
`description`, `verdict` (always `reject`) and `expectedRejectedAt`, the stage
of the lock that must refuse it. The control must pass with the same lock and
transaction. Every negative must fail.

The other keys of `negatives` say what the cases are made against:

- `lockOf`: which lock they run against, as text: `golden[0]`, the N = 1 lock.
- `lockSha256`: the sha256 of that lock. It equals
  `golden[0].expected.lockSha256`.
- `transactionOf`: which transaction they spend, as text: the transaction of
  `golden[0]`. The unlocking script of each case replaces the unlocking script
  of that transaction's input.
- `sourceSatoshis`: the value, in satoshis, of the output that the lock sits
  in. The preimage in the unlock commits to it.
- `control`: `unlockSha256` and `verdict` (`accept`) of the unmutated unlock.

## Stage names

The text of the lock is built from parts that `src/P384Comb.ts` names in its
lock text comment: `H0`, `H1`, `H2`, `H4` and `H5` (no part is named `H3`),
then `SPLIT`, the G table, `PRELOOP`, the columns and the tail. The stage names in `expectedRejectedAt` say
which check of the lock stops the unlock. Each stage is the opcode at which the
interpreter stops:

| `expectedRejectedAt`                                              | Check that stops the unlock                                                                                        |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `H0 depth check`                                                  | the unlock does not have exactly six items (`OP_DEPTH`)                                                            |
| `H1 low-S check`                                                  | `s` is not in `[1, (n - 1) / 2]`                                                                                   |
| `H1 range check`                                                  | `sInv` is not in `[1, n - 1]`                                                                                      |
| `H4 size check`                                                   | the salt is not 32 bytes                                                                                           |
| `H5 commitment`                                                   | `hash256(salt \|\| T)` is not one of the baked commitments                                                         |
| `tail check`                                                      | the last check of the tail, `X = r Z^2 (mod p)`, fails                                                             |
| `MINIMALDATA (push form)`                                         | a flag rule: a push is not minimal, so the unlocking script stops before the lock runs                             |
| `MINIMALDATA (number, at its first arithmetic use in the header)` | a flag rule: a number is not minimal, so the lock stops at the first opcode that reads it (the range check of `r`) |

The test file names each check by its opcode and the number of equal opcodes
before it, and ties those names to the segment lengths below.

## Segments of a golden lock

`golden[*].expected.segments` gives the length in bytes of each part of the lock.
The parts follow each other in this order, and `lock` is their sum:

| key               | part                                                                         | length for N = 1 |
| ----------------- | ---------------------------------------------------------------------------- | ---------------- |
| `header`          | `H0`, `H1` and `H2`: shape and range checks, `u1` and `u2`, recoding         | 365              |
| `tableHashing`    | `H4`: salt size check and `hash256(salt \|\| T)`                             | 9                |
| `commitmentCheck` | `H5`: the baked commitments and their comparison (37 N - 2 bytes for N >= 2) | 34               |
| `split`           | `SPLIT`: cuts `T` into its 64 fields                                         | 190              |
| `gTable`          | the 64 coordinates of the table of `G`                                       | 3,165            |
| `preloop`         | `PRELOOP`: puts `MASK`, `M`, `V` and `p` on the stack for the loop           | 223              |
| `combLoop`        | the 64 columns of the comb loop                                              | 20,190           |
| `tail`            | the final check, the stack clean-up and the OP_PUSH_TX part                  | 562              |
| `lock`            | the whole lock                                                               | 24,738           |
