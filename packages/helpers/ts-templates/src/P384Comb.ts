/**
 * P384C: the 1-of-N P-384 comb-verifier vault template.
 *
 * A locking script that N (1..5) P-384 (secp384r1) keys can each open alone,
 * with no key on the chain. The lock holds N salted commitments
 * hash256(salt || T), where T is the 3,136-byte comb table of one key. The
 * unlock reveals that table, the salt and a P-384 ECDSA signature as the
 * numbers r, s and s^-1. The script checks the commitment and then verifies the
 * signature in full: fixed-base comb multiplication with complete Jacobian
 * additions, over a sighash preimage that an OP_PUSH_TX signature binds to the
 * spending transaction. Made for hardware keys that sign P-384 only, such as a
 * PIV slot.
 *
 * The API mirrors R1Comb. The OP_PUSH_TX part of the lock is shared with
 * R1Comb. The script bytes are a consensus contract: the vectors in
 * test/vectors/p384comb pin them.
 *
 * Unlock, bottom to top (six pushes):
 *   r | T | s | sInv | preimage | salt
 *   r      full affine x of R = u1 G + u2 Q (not reduced mod n), a number
 *   T      one data push of 64 fields of 49 bytes (3,136 bytes)
 *   s      low-S scalar, a number;  sInv = s^-1 mod n, a number
 *   preimage  the 158-byte sighash preimage (scope 0x41, scriptCode `ac`)
 *   salt   32 bytes
 * r, s and sInv are the only numbers in the unlock. They are unique under the
 * MINIMALDATA rule; T, the preimage and the salt are exact bytes.
 *
 * Why T is one push: the committed bytes are the pushed bytes. The lock hashes
 * salt || T once. The 32-byte size check on the salt fixes the boundary between
 * salt and table, so no other split of the same bytes can match the commitment.
 * A field of T is not range-checked: only a table that a lock committed to can
 * reach the comb loop, and the table that this module commits to is canonical.
 * A lock builder therefore makes every commitment with `commitment`, from a
 * public key that the builder checked, and takes no ready commitment from
 * another party.
 * T = le49(y31) || le49(x31) || ... || le49(y0) || le49(x0), where (xj, yj) is
 * the comb entry Tj * Q and le49 writes 48 little-endian bytes and one zero
 * byte. The script cuts T into its 64 fields with OP_SPLIT and turns a field
 * into a number with OP_BIN2NUM only when the loop reads it.
 *
 * SECURITY: nothing secret passes through this module: public keys, per-output
 * salts, signatures that a key already produced and script bytes. The bigint
 * curve arithmetic is therefore not constant time and does not need to be.
 */
import { hash256 } from '@bsv/sdk/primitives/Hash'
import { toArray, toHex } from '@bsv/sdk/primitives/utils'
import { LockingScript, OP, Script, Spend, UnlockingScript } from '@bsv/sdk/script'
import type Transaction from '@bsv/sdk/transaction/Transaction'
import {
  R1CombError,
  R1C_VERIFY_FLAGS,
  asm,
  encNum,
  pushData,
  pushTxScript,
  sighashPreimage as r1SighashPreimage,
  signerDigest as r1SignerDigest,
  type AsmParam
} from './R1Comb.js'

/** Every refusal of this module. `code` is always `template-invalid`. */
export class P384CombError extends Error {
  readonly code = 'template-invalid' as const
  constructor(message: string) {
    super(message)
    this.name = 'P384CombError'
  }
}

function invalid(message: string): P384CombError {
  return new P384CombError(message)
}

/** Run a shared helper; its refusals leave this module as P384CombError with the same message. */
function guard<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    throw error instanceof R1CombError ? invalid(error.message) : error
  }
}

const asmOf = (text: string, params: Record<string, AsmParam> = {}): number[] =>
  guard(() => asm(text, params))

// ───────────────────────── comb geometry and sizes ─────────────────────────
/** Signed digits per column: the 384-bit recoded scalar is read as 6 rows of 64 columns. */
export const COMB_ROWS = 6
/** Columns of the comb: 64 columns of 6 digits cover the 384-bit scalar. */
export const COMB_COLS = 64
/** Entries per base point = 2^(COMB_ROWS - 1). */
export const TABLE_SIZE = 32
/** Bytes of one table field: a 384-bit coordinate, little-endian, plus a zero byte. */
export const COORD_WIDTH = 49
/** The salt is 32 bytes; its size check fixes the boundary between salt and table in the hash. */
export const SALT_BYTES = 32
/** A lock holds at most 5 key commitments. */
export const P384C_MAX_KEYS = 5
/** BIP143 preimage length with subscript `ac` (2 bytes) and scope 0x41. */
export const P384C_PREIMAGE_LEN = 158
/** SIGHASH_ALL | SIGHASH_FORKID: the only scope the template supports. */
export const P384C_SIGHASH = 0x41
/** Hard maximum of the unlocking script: r 50 + T 3,139 + s 49 + sInv 50 + preimage 160 + salt 33. */
export const P384C_UNLOCK_LEN = 3481
/** Bytes of the 64 table fields in T. */
export const TABLE_BYTES = 2 * TABLE_SIZE * COORD_WIDTH

/** Exact lock size: 24,738 bytes for one key, 24,702 + 37 N for N = 2..5. */
export function P384C_LOCK_LEN(n: number): number {
  if (n === 1) return 24738
  if (Number.isInteger(n) && n >= 2 && n <= P384C_MAX_KEYS) return 24702 + 37 * n
  throw invalid(`P384C_LOCK_LEN: N must be 1..${P384C_MAX_KEYS}, got ${String(n)}`)
}

// ───────────────────────── curve constants ─────────────────────────
/** The P-384 field prime p = 2^384 - 2^128 - 2^96 + 2^32 - 1. */
export const P384_P: bigint = (1n << 384n) - (1n << 128n) - (1n << 96n) + (1n << 32n) - 1n
/** The P-384 group order n. */
export const P384_N: bigint =
  0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973n
/** Largest canonical low-S P-384 signature scalar. */
export const P384_LOW_S_MAX: bigint = (P384_N - 1n) / 2n
/** 2^384 - 1: the recode constant of the lock's H2 segment. */
export const RECODE_CONST: bigint = (1n << 384n) - 1n
const CURVE_B =
  0xb3312fa7e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aefn

/** An affine point of P-384. The point at infinity is `null` wherever a point may be absent. */
export interface AffinePoint {
  x: bigint
  y: bigint
}
type Point = AffinePoint | null

const GENERATOR: AffinePoint = {
  x: 0xaa87ca22be8b05378eb1c71ef320ad746e1d3b628ba79b9859f741e082542a385502f25dbf55296c3a545e3872760ab7n,
  y: 0x3617de4a96262c6f5d9e98bf9292dc29f8f41dbd289a147ce9da3113b5f0b8c00a60b1ce1d7e819d7a431d7c90ea0e5fn
}

// ───────────────────────── bigint and byte helpers ─────────────────────────
const mod = (a: bigint, m: bigint): bigint => ((a % m) + m) % m
const bytesOf = (hex: string): number[] => toArray(hex, 'hex') as number[]
const beToBig = (b: number[]): bigint => BigInt('0x' + toHex(b))
const leToBig = (b: number[]): bigint => beToBig([...b].reverse())
const hex48 = (v: bigint): string => v.toString(16).padStart(96, '0')

/** Modular inverse by the extended Euclid algorithm. The modulus is prime and the value is not 0 mod m. */
function modInverse(value: bigint, m: bigint): bigint {
  let [r0, r1] = [m, mod(value, m)]
  let [t0, t1] = [0n, 1n]
  while (r1 !== 0n) {
    const q = r0 / r1
    ;[r0, r1] = [r1, r0 - q * r1]
    ;[t0, t1] = [t1, t0 - q * t1]
  }
  return mod(t0, m)
}

function modPow(base: bigint, exponent: bigint, m: bigint): bigint {
  let result = 1n
  let b = mod(base, m)
  for (let e = exponent; e > 0n; e >>= 1n) {
    if ((e & 1n) === 1n) result = (result * b) % m
    b = (b * b) % m
  }
  return result
}

function nonNull<T>(value: T | null, message: string): T {
  if (value === null) throw invalid(message)
  return value
}

// ───────────────────────── P-384 affine arithmetic ─────────────────────────
// y^2 = x^3 - 3x + b over F_p, prime order n, cofactor 1.
const curveRhs = (x: bigint): bigint => mod(x * x * x - 3n * x + CURVE_B, P384_P)

/** Chord or tangent slope; null when the points are opposite (their sum is infinity). */
function slopeOf(a: AffinePoint, b: AffinePoint): bigint | null {
  if (a.x !== b.x) return mod((b.y - a.y) * modInverse(b.x - a.x, P384_P), P384_P)
  if (mod(a.y + b.y, P384_P) === 0n) return null
  return mod(3n * (a.x * a.x - 1n) * modInverse(2n * a.y, P384_P), P384_P)
}

function addPoints(a: Point, b: Point): Point {
  if (a === null || b === null) return a ?? b
  const slope = slopeOf(a, b)
  if (slope === null) return null
  const x = mod(slope * slope - a.x - b.x, P384_P)
  return { x, y: mod(slope * (a.x - x) - a.y, P384_P) }
}

const negatePoint = (p: AffinePoint): AffinePoint => ({ x: p.x, y: mod(-p.y, P384_P) })

/** k * base by double and add, k reduced mod n; k = 0 gives infinity. */
function multiplyPoint(base: Point, k: bigint): Point {
  let sum: Point = null
  let addend = base
  for (let bits = mod(k, P384_N); bits > 0n; bits >>= 1n) {
    if ((bits & 1n) === 1n) sum = addPoints(sum, addend)
    addend = addPoints(addend, addend)
  }
  return sum
}

// ───────────────────────── public keys ─────────────────────────
const SEC1_HEX = /^([0-9a-fA-F]{98}|[0-9a-fA-F]{194})$/

/** The square root of rhs mod p with the requested parity. p = 3 (mod 4), so rhs^((p + 1) / 4) is a root whenever one exists. */
function rootWithParity(rhs: bigint, odd: boolean): bigint {
  const root = modPow(rhs, (P384_P + 1n) / 4n, P384_P)
  return (root & 1n) === (odd ? 1n : 0n) ? root : P384_P - root
}

/**
 * Decode a 49-byte compressed or 97-byte uncompressed SEC1 key into a point on
 * the curve. `where` names the public function in a refusal.
 */
function decodeSec1(sec1Hex: string, where: string): AffinePoint {
  if (typeof sec1Hex !== 'string' || !SEC1_HEX.test(sec1Hex)) {
    throw invalid(`${where}: expected 49- or 97-byte SEC1 hex`)
  }
  const lower = sec1Hex.toLowerCase()
  const compressed = lower.length === 98
  const prefix = lower.slice(0, 2)
  if (compressed ? prefix !== '02' && prefix !== '03' : prefix !== '04') {
    throw invalid(`${where}: bad SEC1 prefix`)
  }
  const x = BigInt('0x' + lower.slice(2, 98))
  // One point has one encoding: a coordinate >= p is refused, never reduced.
  if (x >= P384_P) throw invalid(`${where}: not a valid P-384 point`)
  const rhs = curveRhs(x)
  const y = compressed ? rootWithParity(rhs, prefix === '03') : BigInt('0x' + lower.slice(98))
  if (y >= P384_P || mod(y * y, P384_P) !== rhs) {
    throw invalid(`${where}: not a valid P-384 point`)
  }
  return { x, y }
}

const compressPoint = ({ x, y }: AffinePoint): string => ((y & 1n) === 0n ? '02' : '03') + hex48(x)

/**
 * 49-byte compressed (02/03) or 97-byte uncompressed (04) SEC1 hex in, 49-byte
 * compressed lowercase hex out. Refuses a bad length, a bad prefix, a
 * coordinate >= p and a point that is not on the curve.
 */
export function compressPubkey(sec1Hex: string): string {
  return compressPoint(decodeSec1(sec1Hex, 'compressPubkey'))
}

// ───────────────────────── comb tables ─────────────────────────
/**
 * Comb table scalar for entry j (0 <= j < 32):
 *   T_j = 2^(64·5) + Σ_{k<5} (bit_k(j) ? +1 : -1) · 2^(64k)
 * The top digit is fixed +1; the script applies the sign digit by negating y.
 */
export function combTableScalar(j: number): bigint {
  let scalar = 1n << BigInt(COMB_COLS * (COMB_ROWS - 1))
  for (let k = 0; k < COMB_ROWS - 1; k++) {
    scalar += (((j >> k) & 1) !== 0 ? 1n : -1n) << BigInt(COMB_COLS * k)
  }
  return scalar
}

/**
 * T_j * base for j in 0..31. The 6 points 2^(64k) * base come from doublings
 * (320 of them); each entry then takes 5 additions or subtractions of those
 * points, in place of 32 scalar multiplications.
 */
function tableOf(base: AffinePoint): AffinePoint[] {
  const rows: AffinePoint[] = [base]
  for (let k = 1; k < COMB_ROWS; k++) {
    let point: Point = rows[k - 1]
    for (let i = 0; i < COMB_COLS; i++) point = addPoints(point, point)
    rows.push(nonNull(point, 'comb table: base point has small order'))
  }
  return Array.from({ length: TABLE_SIZE }, (_, j) => {
    let entry: Point = rows[COMB_ROWS - 1]
    for (let k = 0; k < COMB_ROWS - 1; k++) {
      entry = addPoints(entry, ((j >> k) & 1) !== 0 ? rows[k] : negatePoint(rows[k]))
    }
    return nonNull(entry, 'comb table: entry is the point at infinity')
  })
}

const copyTable = (table: readonly AffinePoint[]): AffinePoint[] =>
  table.map(({ x, y }) => ({ x, y }))

let gTableCache: AffinePoint[] | null = null
/** table(G): computed on first use, then constant. Returns a copy. */
export function gTable(): AffinePoint[] {
  gTableCache ??= tableOf(GENERATOR)
  return copyTable(gTableCache)
}

const TABLE_CACHE_MAX = 8
const qTableCache = new Map<string, AffinePoint[]>()
/** The memoised table of a key (FIFO, at most 8 keys). Not a copy: callers must not change it. */
function pointTable(point: AffinePoint): readonly AffinePoint[] {
  const key = compressPoint(point)
  let table = qTableCache.get(key)
  if (table === undefined) {
    table = tableOf(point)
    if (qTableCache.size >= TABLE_CACHE_MAX) {
      const [oldest] = qTableCache.keys()
      qTableCache.delete(oldest)
    }
    qTableCache.set(key, table)
  }
  return table
}

/**
 * table(Q): 32 affine points T_j·Q for a 49-byte compressed or 97-byte
 * uncompressed key. Memoised per key (FIFO, at most 8 keys). Returns a copy.
 */
export function combTable(pubkeyHex49: string): AffinePoint[] {
  return copyTable(pointTable(decodeSec1(pubkeyHex49, 'combTable')))
}

// ───────────────────────── commitment ─────────────────────────
/** 48 little-endian bytes of v, then one zero byte. Refuses a value outside [0, 2^384). */
export function le49(v: bigint): number[] {
  if (v < 0n || v >= 1n << 384n) throw invalid('le49: value must be in [0, 2^384)')
  const field = Array.from({ length: COORD_WIDTH - 1 }, (_, k) =>
    Number((v >> BigInt(8 * k)) & 0xffn)
  )
  return [...field, 0]
}

/** The 3,136 bytes of a table: entry 31 first, y before x. */
const serializeTable = (table: readonly AffinePoint[]): number[] =>
  [...table].reverse().flatMap(({ x, y }) => [...le49(y), ...le49(x)])

function tableBytes(pubkeyHex: string, where: string): number[] {
  return serializeTable(pointTable(decodeSec1(pubkeyHex, where)))
}

/**
 * T = le49(y31) || le49(x31) || ... || le49(y0) || le49(x0): the 3,136 bytes
 * that the unlock pushes and the lock commits to. The key is 49-byte compressed
 * or 97-byte uncompressed SEC1 hex.
 */
export function canonicalTableBytes(pubkeyHex49: string): number[] {
  return tableBytes(pubkeyHex49, 'canonicalTableBytes')
}

const SALT_HEX = /^[0-9a-fA-F]{64}$/
function saltBytes(saltHex64: string): number[] {
  if (typeof saltHex64 !== 'string' || !SALT_HEX.test(saltHex64)) {
    throw invalid(`salt must be ${SALT_BYTES} bytes as 64 hex chars`)
  }
  return bytesOf(saltHex64)
}

/**
 * hash256(salt || T) as 64 lowercase hex: the value baked into the lock. Build
 * every commitment of a lock with this function, from a public key that you
 * checked: the lock cannot tell whether a committed table belongs to a key.
 */
export function commitment(pubkeyHex49: string, saltHex64: string): string {
  return toHex(hash256([...saltBytes(saltHex64), ...tableBytes(pubkeyHex49, 'commitment')]))
}

// ───────────────────────── scalar recoding ─────────────────────────
/**
 * u' = ((u odd ? u : u - n) + 2^384 - 1) / 2, for u reduced mod n first. The
 * recoded scalar has 384 bits, read as 6 signed-digit rows of 64 columns, and
 * is exactly what the lock's H2 segment computes.
 */
export function recode(u: bigint): bigint {
  const reduced = mod(u, P384_N)
  const odd = reduced % 2n === 1n ? reduced : reduced - P384_N
  return (odd + RECODE_CONST) / 2n
}

// ───────────────────────── lock text ─────────────────────────
// The lock is assembled from asm text (opcode names, decimal numbers, <hex>
// pushes and {PARAM}s). Every depth below is a stack picture, bottom to top.
// The header stages have the names H0, H1, H2, H4 and H5: no stage is named H3.
//
//   unlock       r T s sInv preimage salt                alt: -
//   H0           version check; e = BIN2NUM(hash256(preimage) || 00)
//                r T s sInv e                            alt: preimage salt
//   H1           range checks, s*sInv == 1, u1 = e*sInv, u2 = r*sInv (mod n)
//                r T u1 u2                               alt: preimage salt n
//   H2           recode both scalars into V = u1' + u2' * 2^640
//                r T V                                   alt: preimage salt
//   H4           salt from alt, SIZE == 32, h = hash256(salt || T)
//                r T V h                                 alt: preimage
//   H5           h equals one of the N commitments
//                r T V                                   alt: preimage
//   SPLIT        V to alt; T cut into 64 raw 49-byte fields c0..c63 (c0 = y31)
//                r c0 .. c63                             alt: preimage V
//   G table      64 numbers yG31 xG31 .. yG0 xG0
//   PRELOOP      MASK, M, V back from alt, p
//                r Q(64) G(64) MASK M V p                alt: preimage
//   columns      the comb loop; the accumulator X Y Z sits above p
//   tail         X == r Z^2 (mod p), clear the stack, OP_PUSH_TX part

/** Unlock items: r T s sInv preimage salt. */
const UNLOCK_ITEMS = 6
/** [r T s sInv e]: r is 4 below the top. */
const H1_R_DEPTH = 4
/** [r T V salt]: T is 2 below the top. */
const H4_T_DEPTH = 2

// Gather and lookup geometry. The recoded scalars share one number
// V = u1' + u2' * 2^K with K = 640. One multiplication by M and two shifts read
// the six digit bits of each scalar for a column, see gatherText.
const GATHER_K = 640
/** Bytes of V as pushed by NUM2BIN: K / 8 + 49. */
const GATHER_WV = GATHER_K / 8 + COORD_WIDTH
/** Bit offset of the u1' digit in the product: (COLS - 1)(ROWS - 1). */
const GATHER_WG = (COMB_COLS - 1) * (COMB_ROWS - 1)
/** Bit offset of the u2' digit in the product. */
const GATHER_WQ = GATHER_WG + GATHER_K
/** 2^ROWS: a 6-bit digit. */
const DIGIT_MOD = 1 << COMB_ROWS
/** w = 2g - 63 is the odd signed weight of digit g. */
const WEIGHT_BIAS = DIGIT_MOD - 1

// PICK depths. Stack with the accumulator: r Q(64) G(64) MASK M V p X Y Z.
//   V is 4 deep, M 5 and MASK 6 below the top; after one copy on top the
//   gather reaches M at 6 and MASK at 7.
const GATHER_V_DEPTH = 4
const GATHER_MASK_DEPTH = 7
const GATHER_M_DEPTH = 6
// Column 0 has no accumulator: r Q(64) G(64) MASK M V p. V is 1 deep, M 2 and
// MASK 3; after the copy M is at 3 and MASK at 4.
const GATHER0_V_DEPTH = 1
const GATHER0_MASK_DEPTH = 4
const GATHER0_M_DEPTH = 3
// Lookup: the PICK index of x_j is |w| + c with |w| = 2j + 1, so x_j is
// |w| + c deep once the index itself is popped. Then the stack ends
// ... G(64) MASK M V p Z X Y w idx, so x_G0 is 9 deep and c = 8; the Q table
// lies 64 items deeper, c = 72.
const LOOKUP_G_DEPTH = 8
const LOOKUP_Q_DEPTH = 72
// Column 0 has no accumulator: ... G(64) MASK M V p w idx puts x_G0 6 deep, so
// the Q table is 70 deep and c = 69.
const LOOKUP_Q0_DEPTH = 69
/** [r Q(64) G(64) MASK M V p X Y], Z squared on top: r is 135 deep. */
const TAIL_R_DEPTH = 2 * 2 * TABLE_SIZE + 4 + 3
/** After the final check [r Q(64) G(64) MASK M V p Y] remain: 134 items, 67 pairs. */
const TAIL_DROP_PAIRS = (1 + 2 * 2 * TABLE_SIZE + 4 + 1) / 2

/** H0 and H1: shape and range checks, then u1 and u2. */
const HEADER_TEXT = `
  OP_DEPTH {DEPTH} OP_NUMEQUALVERIFY
  OP_OVER 4 OP_SPLIT OP_DROP <01000000> OP_EQUALVERIFY
  OP_OVER OP_HASH256 <00> OP_CAT OP_BIN2NUM
  2 OP_ROLL OP_TOALTSTACK OP_SWAP OP_TOALTSTACK
  {N} OP_TOALTSTACK
  2 OP_PICK 1 {HALFP1} OP_WITHIN OP_VERIFY
  OP_OVER 1 OP_FROMALTSTACK OP_DUP OP_TOALTSTACK OP_WITHIN OP_VERIFY
  {RDEPTH} OP_PICK OP_DUP 1 {P} OP_WITHIN OP_VERIFY
    OP_FROMALTSTACK OP_DUP OP_TOALTSTACK OP_NUMNOTEQUAL OP_VERIFY
  2 OP_PICK 2 OP_PICK OP_MUL OP_FROMALTSTACK OP_DUP OP_TOALTSTACK OP_MOD 1 OP_NUMEQUALVERIFY
  OP_OVER OP_MUL OP_FROMALTSTACK OP_DUP OP_TOALTSTACK OP_MOD
  {RDEPTH} OP_PICK 2 OP_PICK OP_MUL OP_FROMALTSTACK OP_DUP OP_TOALTSTACK OP_MOD
  2 OP_ROLL OP_DROP 2 OP_ROLL OP_DROP
`

/** One recode step: v = u odd ? u : u - n (n is on the alt stack), then (v + 2^384 - 1) / 2. */
const RECODE_STEP =
  'OP_DUP 2 OP_MOD OP_NOTIF OP_FROMALTSTACK OP_DUP OP_TOALTSTACK OP_SUB OP_ENDIF {C} OP_ADD 2 OP_DIV'

/** H2: u2' to 49 bytes, u1' to 80 bytes, joined as one number V = u1' + u2' * 2^640; n is dropped. */
const RECODE_TEXT = `
  ${RECODE_STEP} ${COORD_WIDTH} OP_NUM2BIN OP_SWAP
  ${RECODE_STEP} ${GATHER_K / 8} OP_NUM2BIN OP_SWAP OP_CAT OP_BIN2NUM
  OP_FROMALTSTACK OP_DROP
`

/** H4: the salt must be 32 bytes; the commitment hashes salt || T. */
const TABLE_HASH_TEXT = `OP_FROMALTSTACK OP_SIZE ${SALT_BYTES} OP_NUMEQUALVERIFY ${H4_T_DEPTH} OP_PICK OP_CAT OP_HASH256`

/** SPLIT: V to alt, then 63 cuts of 49 bytes leave the 64 raw table fields. */
const SPLIT_STEP = `${COORD_WIDTH} OP_SPLIT`
const SPLIT_TEXT = [
  'OP_TOALTSTACK',
  ...Array.from({ length: 2 * TABLE_SIZE - 1 }, () => SPLIT_STEP)
].join(' ')

/** PRELOOP: MASK, M, V back from the alt stack, p. */
const PRELOOP_TEXT = '{MASK} {M} OP_FROMALTSTACK {P}'

/** Column 0 builds the accumulator (x, y, 1) in Z X Y order from the looked-up Q point. */
const START_ACCUMULATOR_TEXT = 'OP_1 OP_ROT OP_ROT'

/**
 * Jacobian doubling of X Y Z (a = -3). Stack in: ... p X Y Z; out: ... p Z X Y
 * (X, Y, Z reduced mod p).
 */
const DOUBLE_TEXT = `
OP_2DUP OP_MUL OP_2MUL 4 OP_PICK OP_MOD OP_ROT OP_DUP OP_MUL OP_2SWAP OP_DUP OP_MUL
OP_2DUP OP_SUB OP_2OVER OP_MUL 4 OP_MUL OP_2SWAP OP_ADD OP_ROT OP_MUL 3 OP_MUL
OP_TUCK OP_DUP OP_MUL OP_OVER OP_2MUL OP_SUB 5 OP_PICK OP_MOD OP_TUCK OP_SUB OP_ROT
OP_MUL OP_ROT OP_DUP OP_MUL 8 OP_MUL OP_SUB 3 OP_PICK OP_MOD
`

/**
 * Complete addition of the looked-up Q point (x, y) to the accumulator, which
 * is in Z X Y order. It handles accumulator = infinity, the same point and the
 * opposite point. Out: Z X Y.
 */
const ADD_Q_TEXT = `
4 OP_PICK OP_NOT OP_IF OP_2SWAP OP_2DROP 1 OP_2SWAP OP_NIP OP_ROT OP_ELSE OP_TUCK
5 OP_PICK OP_DUP OP_MUL OP_ROT OP_2DUP OP_MUL OP_2SWAP 7 OP_PICK OP_MUL OP_MUL
4 OP_PICK OP_SUB 7 OP_PICK OP_MOD OP_OVER 6 OP_PICK OP_SUB 8 OP_PICK
OP_MOD OP_2DUP OP_BOOLOR OP_IF OP_TOALTSTACK OP_2SWAP OP_2DROP OP_FROMALTSTACK OP_ELSE OP_2DROP OP_OVER OP_ROT
OP_MUL OP_1SUB 3 OP_MUL 5 OP_PICK OP_MUL OP_ROT OP_2MUL OP_ENDIF OP_TUCK OP_DUP
OP_MUL OP_TUCK 6 OP_PICK OP_MUL OP_2OVER OP_MUL 6 OP_ROLL OP_MUL OP_TOALTSTACK OP_2ROT
OP_ADD OP_2ROT OP_MUL 5 OP_PICK OP_MOD OP_2SWAP OP_OVER OP_DUP OP_MUL OP_2ROT OP_MUL
OP_SUB OP_TUCK OP_SUB OP_ROT OP_MUL OP_FROMALTSTACK OP_SUB 3 OP_PICK OP_MOD OP_SWAP 3
OP_PICK OP_MOD OP_SWAP OP_ENDIF
`

/** The same complete addition for the G point; the accumulator ends in X Y Z order. */
const ADD_G_TEXT = `
4 OP_PICK OP_NOT OP_IF OP_2SWAP OP_2DROP OP_ROT OP_1ADD OP_ELSE OP_TUCK 5 OP_PICK
OP_DUP OP_MUL OP_ROT OP_2DUP OP_MUL OP_2SWAP 7 OP_PICK OP_MUL OP_MUL 4 OP_PICK
OP_SUB 7 OP_PICK OP_MOD OP_OVER 6 OP_PICK OP_SUB 8 OP_PICK OP_MOD OP_2DUP
OP_BOOLOR OP_IF OP_TOALTSTACK OP_2SWAP OP_2DROP OP_FROMALTSTACK OP_ELSE OP_2DROP OP_OVER OP_ROT OP_MUL OP_1SUB
3 OP_MUL 5 OP_PICK OP_MUL OP_ROT OP_2MUL OP_ENDIF OP_TUCK OP_DUP OP_MUL OP_TUCK
6 OP_PICK OP_MUL OP_2OVER OP_MUL 6 OP_ROLL OP_MUL OP_TOALTSTACK OP_OVER OP_DUP OP_MUL
OP_2SWAP OP_TOALTSTACK OP_2ROT OP_ADD OP_MUL OP_SUB OP_2SWAP OP_MUL 3 OP_PICK OP_MOD OP_OVER
4 OP_PICK OP_MOD OP_2SWAP OP_SUB OP_FROMALTSTACK OP_MUL OP_FROMALTSTACK OP_SUB 3 OP_PICK OP_MOD
OP_ROT OP_ENDIF
`

/**
 * The tail check: Z != 0 (the sum is not infinity) and X == r Z^2 (mod p). The
 * pushed r is the full affine x of R, so no reduction mod n takes part.
 */
const TAIL_CHECK_TEXT = `OP_DUP OP_VERIFY OP_DUP OP_MUL ${TAIL_R_DEPTH} OP_PICK OP_MUL OP_ROT OP_SUB 2 OP_PICK OP_MOD OP_NOT OP_VERIFY`

// ───────────────────────── lock segments ─────────────────────────
interface LockConstants {
  /** 129 little-endian bytes: the bit k*64 of each half set for k < 6. */
  mask: number[]
  /** sum of 2^(63 j), j < 6: one multiplication collects the digit bits of a column. */
  m: bigint
}

/** MASK and M from the geometry. Called once, when the lock body is first built. */
function lockConstants(): LockConstants {
  const bit = (e: number): bigint => 1n << BigInt(e)
  let rowBits = 0n
  let spread = 0n
  for (let k = 0; k < COMB_ROWS; k++) {
    rowBits |= bit(COMB_COLS * k)
    spread |= bit((COMB_COLS - 1) * k)
  }
  const mask = rowBits | (rowBits << BigInt(GATHER_K))
  return {
    mask: Array.from({ length: GATHER_WV }, (_, i) => Number((mask >> BigInt(8 * i)) & 0xffn)),
    m: spread
  }
}

/** H0 to H2 and H4: identical for every lock. */
function emitHeader(): number[] {
  return [
    ...asmOf(HEADER_TEXT, {
      DEPTH: UNLOCK_ITEMS,
      N: P384_N,
      HALFP1: P384_LOW_S_MAX + 1n,
      P: P384_P,
      RDEPTH: H1_R_DEPTH
    }),
    ...asmOf(RECODE_TEXT, { C: RECODE_CONST }),
    ...asmOf(TABLE_HASH_TEXT)
  ]
}

/** H5: the hash equals one of the N baked 32-byte commitments. 34 bytes (N = 1) or 37 N - 2 bytes (N >= 2). */
function emitCommitmentCheck(commitments: number[][]): number[] {
  const last = commitments.length - 1
  if (last === 0) return asmOf('{C} OP_EQUALVERIFY', { C: commitments[0] })
  const tests = commitments
    .slice(0, last)
    .flatMap(c => asmOf('OP_DUP {C} OP_EQUAL OP_SWAP', { C: c }))
  const ors = Array.from({ length: last }, () => OP.OP_BOOLOR)
  return [...tests, ...asmOf('{C} OP_EQUAL', { C: commitments[last] }), ...ors, OP.OP_VERIFY]
}

/** The 64 table(G) coordinates as numbers, yG31 xG31 .. yG0 xG0. */
function emitGTable(): number[] {
  return gTable()
    .reverse()
    .flatMap(({ x, y }) => [...encNum(y), ...encNum(x)])
}

/**
 * GATHER(shift): the six digit bits of both scalars for one column.
 *   prod = BIN2NUM(NUM2BIN(V >> shift, 129) AND MASK) * M
 *   gG = (prod >> 315) mod 64   bits of u1', bit k = row k   -> alt stack
 *   gQ = (prod >> 955) mod 64   bits of u2'                  -> stack
 * MASK keeps bit 64 k of each half; M = sum 2^(63 j) moves bit k of row k to the
 * same place, so no two partial products share a bit and no carry occurs. The
 * shift is 63 - column; the last column needs no shift.
 */
function gatherText(shift: number, depths: [number, number, number]): string {
  const [vDepth, maskDepth, mDepth] = depths
  const shiftTokens = shift > 0 ? `${shift} OP_RSHIFTNUM` : ''
  return `${vDepth} OP_PICK ${shiftTokens} ${GATHER_WV} OP_NUM2BIN ${maskDepth} OP_PICK OP_AND OP_BIN2NUM ${mDepth} OP_PICK OP_MUL
    OP_DUP ${GATHER_WG} OP_RSHIFTNUM ${DIGIT_MOD} OP_MOD OP_TOALTSTACK ${GATHER_WQ} OP_RSHIFTNUM ${DIGIT_MOD} OP_MOD`
}

/**
 * LOOKUP(digit g): w = 2g - 63 (odd), j = (|w| - 1) / 2; x = the table item at
 * PICK index |w| + c, y = the item one deeper; y is negated when w < 0. The Q
 * items are raw 49-byte strings and become numbers here; a field with top byte
 * 0x00 and a value below 2^384 is a non-negative number. The G items are numbers.
 */
function lookupText(c: number, rawFields: boolean): string {
  const toNumber = rawFields ? ' OP_BIN2NUM' : ''
  return `OP_2MUL ${WEIGHT_BIAS} OP_SUB OP_DUP OP_ABS ${c} OP_ADD OP_DUP OP_PICK${toNumber} OP_SWAP OP_1ADD OP_PICK${toNumber} OP_ROT 0 OP_LESSTHAN OP_IF OP_NEGATE OP_ENDIF`
}

/**
 * One column of the comb. Column 0 meets an accumulator at infinity, so it has
 * no DOUBLE and no Q addition: the accumulator starts as the looked-up Q point.
 * Every later column doubles, then adds the Q point and the G point.
 */
function emitColumn(c: number): number[] {
  const shift = COMB_COLS - 1 - c
  const gDigit = [OP.OP_FROMALTSTACK]
  if (c === 0) {
    const depths: [number, number, number] = [GATHER0_V_DEPTH, GATHER0_MASK_DEPTH, GATHER0_M_DEPTH]
    return [
      ...asmOf(gatherText(shift, depths)),
      ...asmOf(lookupText(LOOKUP_Q0_DEPTH, true)),
      ...asmOf(START_ACCUMULATOR_TEXT),
      ...gDigit,
      ...asmOf(lookupText(LOOKUP_G_DEPTH, false)),
      ...asmOf(ADD_G_TEXT)
    ]
  }
  const depths: [number, number, number] = [GATHER_V_DEPTH, GATHER_MASK_DEPTH, GATHER_M_DEPTH]
  return [
    ...asmOf(DOUBLE_TEXT),
    ...asmOf(gatherText(shift, depths)),
    ...asmOf(lookupText(LOOKUP_Q_DEPTH, true)),
    ...asmOf(ADD_Q_TEXT),
    ...gDigit,
    ...asmOf(lookupText(LOOKUP_G_DEPTH, false)),
    ...asmOf(ADD_G_TEXT)
  ]
}

/** SPLIT, G table, PRELOOP, the 64 columns and the tail: identical for every lock. */
function emitBody(): number[] {
  const { mask, m } = lockConstants()
  return [
    ...asmOf(SPLIT_TEXT),
    ...emitGTable(),
    ...asmOf(PRELOOP_TEXT, { MASK: mask, M: m, P: P384_P }),
    ...Array.from({ length: COMB_COLS }, (_, c) => emitColumn(c)).flat(),
    ...asmOf(TAIL_CHECK_TEXT),
    ...Array.from({ length: TAIL_DROP_PAIRS }, () => OP.OP_2DROP),
    ...pushTxScript()
  ]
}

interface LockParts {
  header: number[]
  body: number[]
}
let lockPartsCache: LockParts | null = null
function lockParts(): LockParts {
  lockPartsCache ??= { header: emitHeader(), body: emitBody() }
  return lockPartsCache
}

// ───────────────────────── public: buildLock / bakedCommitments ─────────────────────────
const COMMITMENT_HEX = /^[0-9a-fA-F]{64}$/

function parseCommitments(commitments: unknown, where: string): number[][] {
  if (
    !Array.isArray(commitments) ||
    commitments.length < 1 ||
    commitments.length > P384C_MAX_KEYS
  ) {
    throw invalid(`${where}: commitments must be 1..${P384C_MAX_KEYS} hash256 hex strings`)
  }
  // Array.from reads an empty slot as undefined, so a sparse list is refused here.
  const lower = Array.from(commitments as unknown[], item => {
    if (typeof item !== 'string' || !COMMITMENT_HEX.test(item)) {
      throw invalid(`${where}: commitment must be 64 hex chars`)
    }
    return item.toLowerCase()
  })
  if (new Set(lower).size !== lower.length) throw invalid(`${where}: duplicate commitment`)
  return lower.map(bytesOf)
}

/**
 * N in 1..5 salted table commitments, each made by `commitment` from a public
 * key that the builder checked. saltHex64 is validated but never emitted into
 * the lock. Any one committed key opens the output alone.
 */
export function buildLock(a: { commitments: string[]; saltHex64: string }): LockingScript {
  const list = parseCommitments(a.commitments, 'buildLock')
  saltBytes(a.saltHex64)
  const { header, body } = lockParts()
  const bytes = [...header, ...emitCommitmentCheck(list), ...body]
  if (bytes.length !== P384C_LOCK_LEN(list.length)) {
    throw invalid(
      `buildLock: emitted ${bytes.length} bytes, expected ${P384C_LOCK_LEN(list.length)}`
    )
  }
  return new LockingScript(Script.fromBinary(bytes).chunks)
}

/**
 * The commitments of an exact P384C lock, in order. The lock is rebuilt from
 * them and compared byte for byte, so anything else is refused.
 */
export function bakedCommitments(lock: Script): string[] {
  const bin = lock.toBinary()
  const n = Array.from({ length: P384C_MAX_KEYS }, (_, k) => k + 1).find(
    k => P384C_LOCK_LEN(k) === bin.length
  )
  if (n === undefined) {
    throw invalid(`bakedCommitments: ${bin.length} bytes is not a P384C lock length`)
  }
  const { header, body } = lockParts()
  const check = bin.slice(header.length, bin.length - body.length)
  // N >= 2: n - 1 blocks `OP_DUP <C> OP_EQUAL OP_SWAP` of 36 bytes, then `<C> OP_EQUAL`.
  const start = (i: number): number => (i < n - 1 ? 36 * i + 2 : 36 * (n - 1) + 1)
  const found = Array.from({ length: n }, (_, i) =>
    toHex(check.slice(start(i), start(i) + SALT_BYTES))
  )
  const list = parseCommitments(found, 'bakedCommitments')
  const rebuilt = [...header, ...emitCommitmentCheck(list), ...body]
  if (rebuilt.length !== bin.length || rebuilt.some((b, i) => b !== bin[i])) {
    throw invalid('bakedCommitments: not a P384C lock')
  }
  return found
}

// ───────────────────────── sighash preimage and signer digest ─────────────────────────
/**
 * Version-1 BIP143 preimage, subscript `ac`, scope 0x41, for input `inputIndex`
 * of `tx` whose source output carried `sourceSatoshis`. Refuses a missing
 * input, a missing source, a bad amount and a version other than 1 with a
 * P384CombError. Any other error passes through unchanged.
 */
export function sighashPreimage(
  tx: Transaction,
  inputIndex: number,
  sourceSatoshis: number
): number[] {
  return guard(() => r1SighashPreimage(tx, inputIndex, sourceSatoshis))
}

/**
 * 96 lowercase hex: 16 zero bytes then reverse(hash256(preimage)), the 48-byte
 * digest that the P-384 signer signs. The script reads e little-endian, so the
 * zero bytes do not change the integer. Refuses a preimage that no lock accepts.
 */
export function signerDigest(preimage: number[]): string {
  return '00'.repeat(16) + guard(() => r1SignerDigest(preimage))
}

/**
 * Refuse a preimage that no lock accepts: wrong length, version, scriptCode or
 * scope. The shared check reports as `signerDigest`; `where` replaces that name.
 */
function requirePreimage(preimage: number[], where: string): void {
  try {
    r1SignerDigest(preimage)
  } catch (error) {
    if (!(error instanceof R1CombError)) throw error
    throw invalid(error.message.replace(/^signerDigest:/, `${where}:`))
  }
}

// ───────────────────────── DER ─────────────────────────
const DER_INTEGER_MAX = 49

function derError(why: string): P384CombError {
  return invalid(`decodeDerSignature: ${why}`)
}

/** One DER INTEGER at `at`: minimal, non-negative, 1..49 bytes. */
function readDerInteger(der: number[], at: number): { value: bigint; end: number } {
  if (der[at] !== 0x02) throw derError('expected INTEGER')
  const length = der[at + 1]
  const end = at + 2 + length
  if (!(length >= 1 && length <= DER_INTEGER_MAX) || end > der.length) {
    throw derError('bad INTEGER length')
  }
  const body = der.slice(at + 2, end)
  if (body[0] >= 0x80) throw derError('negative INTEGER')
  if (length > 1 && body[0] === 0x00 && body[1] < 0x80) throw derError('non-minimal INTEGER')
  return { value: beToBig(body), end }
}

const isByte = (b: unknown): boolean =>
  typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 0xff

/** Strict DER `SEQUENCE { INTEGER r, INTEGER s }` to (r, s), both in [1, n - 1]. Short-form lengths only (at most 104 bytes). */
export function decodeDerSignature(der: number[]): { r: bigint; s: bigint } {
  if (!Array.isArray(der) || der.length < 8 || der.length > 2 * DER_INTEGER_MAX + 6) {
    throw derError('length')
  }
  // Array.from reads an empty slot as undefined, so a sparse array is refused.
  if (!Array.from(der).every(isByte)) throw derError('not a byte array')
  if (der[0] !== 0x30) throw derError('not a SEQUENCE')
  if (der[1] !== der.length - 2) throw derError('bad SEQUENCE length')
  const first = readDerInteger(der, 2)
  const second = readDerInteger(der, first.end)
  if (second.end !== der.length) throw derError('trailing bytes')
  const { value: r } = first
  const { value: s } = second
  if (r === 0n || r >= P384_N || s === 0n || s >= P384_N) throw derError('scalar out of range')
  return { r, s }
}

// ───────────────────────── verification flags ─────────────────────────
/**
 * The @bsv/sdk Spend flags: MINIMALDATA, UTXO_AFTER_CHRONICLE, SIGHASH_FORKID,
 * STRICTENC, CLEANSTACK, SIGPUSHONLY and LOW_S.
 */
export const P384C_VERIFY_FLAGS: readonly string[] = [...R1C_VERIFY_FLAGS]

// ───────────────────────── fullR / buildUnlock ─────────────────────────
/** x of R = u1 G + u2 Q for a preimage that passed requirePreimage; null if R is the point at infinity. */
function signatureR(preimage: number[], rSig: bigint, s: bigint, q: AffinePoint): bigint | null {
  const sInv = modInverse(s, P384_N)
  const u1 = mod(leToBig(hash256(preimage)) * sInv, P384_N)
  const u2 = mod(rSig * sInv, P384_N)
  const point = addPoints(multiplyPoint(GENERATOR, u1), multiplyPoint(q, u2))
  return point === null ? null : point.x
}

/**
 * R = u1 G + u2 Q for e = LE(hash256(preimage)), u1 = e s^-1, u2 = rSig s^-1 (mod n).
 * The key is 49-byte compressed or 97-byte uncompressed SEC1 hex.
 * Returns the full affine x (in [0, p)), or null if R is the point at infinity.
 * Throws on s = 0 mod n.
 */
export function fullR(a: {
  preimage: number[]
  rSig: bigint
  s: bigint
  pubkeyHex49: string
}): bigint | null {
  requirePreimage(a.preimage, 'fullR')
  const q = decodeSec1(a.pubkeyHex49, 'fullR')
  const s = mod(a.s, P384_N)
  if (s === 0n) throw invalid('fullR: s = 0 (mod n)')
  return signatureR(a.preimage, a.rSig, s, q)
}

/**
 * The 6-push unlocking script: r, T, s, sInv, preimage, salt. s is normalised
 * to low-S: (r, n - s) verifies whenever (r, s) does and has the same R, so a
 * signer may return either form while the lock accepts one scalar. It does not
 * verify the signature against the key: the interpreter does. The key is
 * 49-byte compressed or 97-byte uncompressed SEC1 hex.
 * Refuses a preimage that no lock accepts, a bad key, bad DER, R at infinity
 * and a bad salt.
 */
export function buildUnlock(a: {
  preimage: number[]
  derSig: number[]
  pubkeyHex49: string
  saltHex64: string
}): UnlockingScript {
  requirePreimage(a.preimage, 'buildUnlock')
  const q = decodeSec1(a.pubkeyHex49, 'buildUnlock')
  const { r: rSig, s: sSig } = decodeDerSignature(a.derSig)
  const s = sSig > P384_LOW_S_MAX ? P384_N - sSig : sSig
  const r = nonNull(signatureR(a.preimage, rSig, s, q), 'buildUnlock: R is the point at infinity')
  const bytes = [
    ...encNum(r),
    ...pushData(serializeTable(pointTable(q))),
    ...encNum(s),
    ...encNum(modInverse(s, P384_N)),
    ...pushData(a.preimage),
    ...pushData(saltBytes(a.saltHex64))
  ]
  if (bytes.length > P384C_UNLOCK_LEN) {
    throw invalid(`buildUnlock: ${bytes.length} bytes exceeds P384C_UNLOCK_LEN`)
  }
  return new UnlockingScript(Script.fromBinary(bytes).chunks)
}

// ───────────────────────── strict local verification ─────────────────────────
/** Input `inputIndex` of `tx` and the id of the transaction that it spends. */
function spentInput(
  tx: Transaction,
  inputIndex: number
): { input: Transaction['inputs'][number]; txid: string } {
  const input = tx.inputs[inputIndex]
  if (input === undefined) throw invalid(`verifyVaultInput: input ${inputIndex} does not exist`)
  const txid = input.sourceTXID ?? input.sourceTransaction?.id('hex')
  if (txid === undefined) {
    throw invalid('verifyVaultInput: input needs sourceTXID or sourceTransaction')
  }
  return { input, txid }
}

/**
 * Run @bsv/sdk Spend with P384C_VERIFY_FLAGS for one input. Returns true. A
 * script that fails throws the interpreter's own error. A missing input, a
 * missing source and a false result throw a P384CombError.
 */
export function verifyVaultInput(a: {
  tx: Transaction
  inputIndex: number
  sourceSatoshis: number
  lockingScript: LockingScript
  unlockingScript: UnlockingScript
}): true {
  const { tx, inputIndex, sourceSatoshis, lockingScript, unlockingScript } = a
  const { input, txid } = spentInput(tx, inputIndex)
  const spend = new Spend({
    lockingScript,
    unlockingScript,
    inputIndex,
    sourceSatoshis,
    sourceTXID: txid,
    sourceOutputIndex: input.sourceOutputIndex,
    inputSequence: input.sequence ?? 0xffffffff,
    transactionVersion: tx.version,
    lockTime: tx.lockTime,
    outputs: tx.outputs,
    otherInputs: tx.inputs.filter((_, i) => i !== inputIndex),
    verifyFlags: [...P384C_VERIFY_FLAGS]
  })
  if (spend.validate() !== true) throw invalid('verifyVaultInput: script evaluated to false')
  return true
}
