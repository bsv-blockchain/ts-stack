import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BigNumber,
  Hash,
  LockingScript,
  OP,
  Script,
  Spend,
  Transaction,
  UnlockingScript,
  Utils
} from '@bsv/sdk'
import * as P384Comb from '../P384Comb.js'
import { P384CombError } from '../P384Comb.js'
import * as R1Comb from '../R1Comb.js'

/**
 * P384Comb is a consensus contract: test/vectors/p384comb/vectors.json pins the
 * locks and unlocks of its golden, edge and negative cases. See the README
 * there for which values are independent of the module and which are
 * regression pins.
 */
const DIR = join(__dirname, '../../test/vectors/p384comb')

interface TxDesc {
  version: number
  sourceTXID: string
  sourceOutputIndex: number
  sourceSatoshis: number
  sequence: number
  lockTime: number
  outputSatoshis: number
  outputScriptHex: string
  scriptCodeHex: string
  sighashScope: number
}
interface GoldenCase {
  N: number
  signerIndex: number
  publicKeysCompressed: string[]
  saltHex64: string
  transaction: TxDesc
  derSigner: string
  signerSIsHighS: boolean
  expected: {
    commitments: string[]
    lockLength: number
    lockSha256: string
    preimage: string
    signerDigest48: string
    signerDigest32: string
    unlockLength: number
    unlockHex?: string
    unlockSha256: string
    txid: string
    tableBytesSha256: string
    witnessFullR: string
    witnessSInv: string
    segments: Record<string, number>
  }
}
interface EdgeCase {
  id: string
  group: string
  description: string
  publicKeyUncompressed: string
  publicKeyCompressed: string
  saltHex64: string
  transaction: TxDesc
  derOriginal: string
  derLowS: string
  fullX: string
  events: { column: number; op: string; case: string }[]
  targets: { column: number; op: string; case: string }[]
  expected: {
    commitment: string
    lockLength: number
    lockSha256: string
    preimage: string
    signerDigest48: string
    unlockLength: number
    unlockSha256: string
    verdict: string
  }
}
interface OracleKey {
  label: string
  privateKey: string
  publicKeyUncompressed: string
  publicKeyCompressed: string
  digest48: string
  digest48Source: string
  signature: { r: string; s: string; oracleVerify: boolean }
  tableLength: number
  tableSha256: string
  tableHex: string
  saltHex64: string
  commitmentOfOracleTable: string
}
interface NegativeCase {
  id: string
  description: string
  verdict: string
  expectedRejectedAt: string
  prefixLen: number
  suffixLen: number
  middleHex: string
  unlockSha256: string
}
const V = JSON.parse(readFileSync(join(DIR, 'vectors.json'), 'utf8')) as {
  design: {
    rows: number
    cols: number
    lockLengthN1To5: number[]
    unlockMaxLength: number
    verifyFlags: string[]
  }
  golden: GoldenCase[]
  edge: EdgeCase[]
  oracle: OracleKey[]
  negatives: {
    lockSha256: string
    sourceSatoshis: number
    control: { unlockSha256: string; verdict: string }
    cases: NegativeCase[]
  }
}
const LOCK_N1_HEX = readFileSync(join(DIR, 'lock-n1.hex'), 'utf8').trim()

const hex = (a: number[]): string => Utils.toHex(a)
const sha = (a: number[]): string => Utils.toHex(Hash.sha256(a))
const bytesOf = (h: string): number[] => Utils.toArray(h, 'hex') as number[]
const littleEndian = (b: number[]): bigint => BigInt('0x' + hex([...b].reverse()))
/** Run something that must refuse with a P384CombError; check its class, code and message. */
const refuses = (run: () => unknown, message?: RegExp): void => {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(P384CombError)
  expect(caught).toMatchObject({ code: 'template-invalid', name: 'P384CombError' })
  if (message !== undefined) expect((caught as Error).message).toMatch(message)
}

/** A value made at its first use, so that a failure belongs to a test and not to the collection of the suite. */
const lazy = <T>(make: () => T): (() => T) => {
  let made: { value: T } | undefined
  return () => (made ??= { value: make() }).value
}

const P = P384Comb.P384_P
const N = P384Comb.P384_N

// ───────────────────────── a P-384 signer that lives in this file ─────────────────────────
// Affine P-384 arithmetic for the tests, with its own constants. Inversion uses
// Fermat's little theorem.
type Pt = [bigint, bigint] | null
const CURVE_P = 2n ** 384n - 2n ** 128n - 2n ** 96n + 2n ** 32n - 1n
const CURVE_N =
  0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973n
const CURVE_B =
  0xb3312fa7e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aefn
const CURVE_G: Pt = [
  0xaa87ca22be8b05378eb1c71ef320ad746e1d3b628ba79b9859f741e082542a385502f25dbf55296c3a545e3872760ab7n,
  0x3617de4a96262c6f5d9e98bf9292dc29f8f41dbd289a147ce9da3113b5f0b8c00a60b1ce1d7e819d7a431d7c90ea0e5fn
]
const md = (a: bigint, m: bigint): bigint => ((a % m) + m) % m
function powMod(base: bigint, exp: bigint, m: bigint): bigint {
  let acc = 1n
  let b = md(base, m)
  for (let e = exp; e > 0n; e >>= 1n) {
    if (e & 1n) acc = (acc * b) % m
    b = (b * b) % m
  }
  return acc
}
const invMod = (a: bigint, m: bigint): bigint => powMod(a, m - 2n, m)
function ecAdd(a: Pt, b: Pt): Pt {
  if (a === null) return b
  if (b === null) return a
  const [x1, y1] = a
  const [x2, y2] = b
  if (x1 === x2 && md(y1 + y2, CURVE_P) === 0n) return null
  const lambda =
    x1 === x2
      ? md(3n * (x1 * x1 - 1n) * invMod(2n * y1, CURVE_P), CURVE_P)
      : md((y2 - y1) * invMod(x2 - x1, CURVE_P), CURVE_P)
  const x3 = md(lambda * lambda - x1 - x2, CURVE_P)
  return [x3, md(lambda * (x1 - x3) - y1, CURVE_P)]
}
function ecMul(k: bigint, point: Pt): Pt {
  let acc: Pt = null
  let addend = point
  for (let e = md(k, CURVE_N); e > 0n; e >>= 1n) {
    if (e & 1n) acc = ecAdd(acc, addend)
    addend = ecAdd(addend, addend)
  }
  return acc
}
const affine = (point: Pt): [bigint, bigint] => point as [bigint, bigint]
const compressedOf = (point: Pt): string => {
  const [x, y] = affine(point)
  return (y & 1n ? '03' : '02') + x.toString(16).padStart(96, '0')
}
const derInt = (v: bigint): number[] => {
  const h = v.toString(16)
  const body = bytesOf(h.length % 2 === 1 ? '0' + h : h)
  if (body[0] >= 0x80) body.unshift(0)
  return [0x02, body.length, ...body]
}
const derOf = (r: bigint, s: bigint): number[] => {
  const body = [...derInt(r), ...derInt(s)]
  return [0x30, body.length, ...body]
}
/** ECDSA over a raw digest value with a fixed nonce. */
function signRaw(d: bigint, e: bigint, k: bigint): { r: bigint; s: bigint } {
  const r = md(affine(ecMul(k, CURVE_G))[0], CURVE_N)
  return { r, s: md(invMod(k, CURVE_N) * (e + r * d), CURVE_N) }
}
/** ECDSA verification: x(u1 G + u2 Q) reduced mod n equals r. */
function ecdsaVerifies(q: Pt, e: bigint, r: bigint, s: bigint): boolean {
  if (r < 1n || r >= CURVE_N || s < 1n || s >= CURVE_N) return false
  const w = invMod(s, CURVE_N)
  const sum = ecAdd(ecMul(md(e * w, CURVE_N), CURVE_G), ecMul(md(r * w, CURVE_N), q))
  return sum !== null && md(sum[0], CURVE_N) === r
}
const ownKeys = new Map<bigint, string>()
const publicOf = (d: bigint): string => {
  if (!ownKeys.has(d)) ownKeys.set(d, compressedOf(ecMul(d, CURVE_G)))
  return ownKeys.get(d) as string
}
/** The digest value that the lock derives from a preimage: hash256, read little-endian. */
const digestOf = (preimage: number[]): bigint => littleEndian(Hash.hash256(preimage))

// ───────────────────────── the comb walk, from the arithmetic of this file ─────────────────────────
const negate = (point: Pt): Pt => (point === null ? null : [point[0], md(-point[1], CURVE_P)])
const samePoint = (a: Pt, b: Pt): boolean =>
  a !== null && b !== null && a[0] === b[0] && a[1] === b[1]
/**
 * The 32 comb entries of a point: (2^320 ± 2^256 ± 2^192 ± 2^128 ± 2^64 ± 1) P.
 * Bit i of the entry number is the sign of 2^(64 i).
 */
function ownTable(point: Pt): Pt[] {
  const rows: Pt[] = [point]
  for (let i = 1; i < 6; i++) {
    let next = rows[i - 1]
    for (let k = 0; k < 64; k++) next = ecAdd(next, next)
    rows.push(next)
  }
  const table: Pt[] = []
  for (let j = 0; j < 32; j++) {
    let sum = rows[5]
    for (let i = 0; i < 5; i++) {
      sum = ecAdd(sum, ((j >> i) & 1) === 1 ? rows[i] : negate(rows[i]))
    }
    table.push(sum)
  }
  return table
}
/** A scalar as 384 signed digits: bit t of the result is 1 for the digit +1 and 0 for -1. */
const signedDigits = (u: bigint): bigint => {
  const k = md(u, CURVE_N)
  return ((k % 2n === 1n ? k : k - CURVE_N) + 2n ** 384n - 1n) / 2n
}
/** The point that one column adds: the sum of its six signed rows. */
function columnPoint(table: Pt[], digits: bigint, column: number): Pt {
  const bit = (row: number): number => Number((digits >> BigInt(column + 64 * row)) & 1n)
  const entry = [0, 1, 2, 3, 4].reduce((sum, row) => sum | (bit(row) << row), 0)
  return bit(5) === 1 ? table[entry] : negate(table[31 - entry])
}
interface WalkEvent {
  column: number
  op: string
  case: string
}
/**
 * u1 G + u2 Q as the comb computes it: 64 columns, each a doubling, an addition
 * from the table of Q and an addition from the table of G. Returns the result
 * and every exceptional case on the way. Column 0 is the first that the loop runs.
 */
function combWalk(
  qEntries: Pt[],
  gEntries: Pt[],
  u1: bigint,
  u2: bigint
): { result: Pt; events: WalkEvent[] } {
  const steps = [
    ['Q', qEntries, signedDigits(u2)],
    ['G', gEntries, signedDigits(u1)]
  ] as const
  const events: WalkEvent[] = []
  let acc: Pt = null
  for (let column = 0; column < 64; column++) {
    if (acc === null) events.push({ column, op: 'DOUBLE', case: 'infinity' })
    acc = ecAdd(acc, acc)
    for (const [op, table, digits] of steps) {
      const point = columnPoint(table, digits, 63 - column)
      if (acc === null) events.push({ column, op, case: 'infinity' })
      else if (samePoint(acc, point)) events.push({ column, op, case: 'same' })
      else if (samePoint(acc, negate(point))) events.push({ column, op, case: 'opposite' })
      acc = ecAdd(acc, point)
    }
  }
  return { result: acc, events }
}

// ───────────────────────── interpreter refusals and where they happen ─────────────────────────
type SpendArgs = Parameters<typeof P384Comb.verifyVaultInput>[0]

const spendOf = (
  tx: Transaction,
  sats: number,
  lock: LockingScript,
  unlock: UnlockingScript,
  inputIndex = 0
): SpendArgs => ({
  tx,
  inputIndex,
  sourceSatoshis: sats,
  lockingScript: lock,
  unlockingScript: unlock
})

/** Run the interpreter on one input with a chosen flag list (the module always uses its own). */
function evaluateWithFlags(a: SpendArgs, flags: readonly string[]): boolean {
  const input = a.tx.inputs[a.inputIndex]
  return new Spend({
    lockingScript: a.lockingScript,
    unlockingScript: a.unlockingScript,
    inputIndex: a.inputIndex,
    sourceSatoshis: a.sourceSatoshis,
    sourceTXID: input.sourceTXID ?? (input.sourceTransaction as Transaction).id('hex'),
    sourceOutputIndex: input.sourceOutputIndex,
    inputSequence: input.sequence ?? 0xffffffff,
    transactionVersion: a.tx.version,
    lockTime: a.tx.lockTime,
    outputs: a.tx.outputs,
    otherInputs: a.tx.inputs.filter((_, i) => i !== a.inputIndex),
    verifyFlags: [...flags]
  }).validate()
}

interface Position {
  context: string
  op: string
  /** Occurrences of the same opcode before the failing one, in the same script. */
  before: number
  /** Occurrences of the same opcode after the failing one, in the same script. */
  after: number
}
const OP_NAMES = new Map(Object.entries(OP).map(([name, code]) => [code, name] as const))

/** Run `run`, which must fail in the interpreter; return where the failing opcode sits. */
function interpreterFailure(
  args: SpendArgs,
  run: () => unknown = () => P384Comb.verifyVaultInput(args)
): { position: Position; message: string } {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(Error)
  expect(caught).not.toBeInstanceOf(P384CombError)
  const message = (caught as Error).message
  expect(message).toMatch(/^Script evaluation error: /)
  const where = /Context: (\w+), PC: (\d+)/.exec(message)
  expect(where).not.toBeNull()
  const [, context, pc] = where as RegExpExecArray
  const script = context === 'LockingScript' ? args.lockingScript : args.unlockingScript
  const ops = script.chunks.map(c => c.op)
  const index = Number(pc)
  const same = (o: number): boolean => o === ops[index]
  return {
    message,
    position: {
      context,
      op:
        index >= ops.length
          ? END_OF_SCRIPT.op
          : (OP_NAMES.get(ops[index]) ?? `0x${ops[index].toString(16)}`),
      before: ops.slice(0, index).filter(same).length,
      after: ops.slice(index + 1).filter(same).length
    }
  }
}

/** Opcodes of the OP_PUSH_TX part that can stop a script: how many OP_VERIFY it holds. */
const PUSH_TX_VERIFIES = Script.fromBinary(R1Comb.pushTxScript()).chunks.filter(
  c => c.op === OP.OP_VERIFY
).length

/** Where a script stops: the failing opcode, with the count of equal opcodes before or after it. */
type Check = Partial<Position> & { op: string }
/**
 * The checks of the lock, named by the failing opcode that stops a script. A
 * header check is named by the number of equal opcodes before it. A tail check
 * is named by the number of OP_VERIFY after it.
 */
const lockCheck = (op: string, count: { before: number } | { after: number }): Check => ({
  context: 'LockingScript',
  op,
  ...count
})
const CHECK = {
  depth: lockCheck('OP_NUMEQUALVERIFY', { before: 0 }),
  version: lockCheck('OP_EQUALVERIFY', { before: 0 }),
  lowS: lockCheck('OP_VERIFY', { before: 0 }),
  inverseRange: lockCheck('OP_VERIFY', { before: 1 }),
  rRange: lockCheck('OP_VERIFY', { before: 2 }),
  rNotOrder: lockCheck('OP_VERIFY', { before: 3 }),
  product: lockCheck('OP_NUMEQUALVERIFY', { before: 1 }),
  saltSize: lockCheck('OP_NUMEQUALVERIFY', { before: 2 }),
  commitment: lockCheck('OP_EQUALVERIFY', { before: 1 }),
  notInfinity: lockCheck('OP_VERIFY', { after: PUSH_TX_VERIFIES + 1 }),
  finalCheck: lockCheck('OP_VERIFY', { after: PUSH_TX_VERIFIES })
}
/**
 * A script that runs to its end with a false value on top. A wrong preimage ends
 * this way: the signature check of the OP_PUSH_TX part, the last opcode of the
 * lock, pushes false.
 */
const END_OF_SCRIPT: Check = { context: 'LockingScript', op: 'end of script' }

// ───────────────────────── transactions from vector descriptions ─────────────────────────
const G0 = V.golden[0]
const SAT0 = G0.transaction.sourceSatoshis

interface SpendOptions {
  version?: number
  /** Adds another input after or before the vault input. */
  otherInput?: 'after' | 'before'
}
/** Index of the vault input in a transaction that `spendTx` builds. */
const vaultIndex = (options: SpendOptions): number => (options.otherInput === 'before' ? 1 : 0)

/** The transaction of a vector description, with one more input if `otherInput` asks for it. */
function spendTx(t: TxDesc, unlock?: UnlockingScript, options: SpendOptions = {}): Transaction {
  const vault = {
    sourceTXID: t.sourceTXID,
    sourceOutputIndex: t.sourceOutputIndex,
    sequence: t.sequence,
    unlockingScript: unlock ?? new UnlockingScript([])
  }
  const other = {
    sourceTXID: '22'.repeat(32),
    sourceOutputIndex: 1,
    sequence: 7,
    unlockingScript: new UnlockingScript([])
  }
  const inputs = { none: [vault], after: [vault, other], before: [other, vault] }[
    options.otherInput ?? 'none'
  ]
  return new Transaction(
    options.version ?? t.version,
    inputs,
    [{ lockingScript: LockingScript.fromHex(t.outputScriptHex), satoshis: t.outputSatoshis }],
    t.lockTime
  )
}

/** The six pushes of an unlock: numbers as numbers, the rest as bytes. */
interface UnlockParts {
  r: bigint
  table: number[]
  s: bigint
  sInv: bigint
  preimage: number[]
  salt: string
}
function unlockOf(p: UnlockParts): UnlockingScript {
  return new UnlockingScript()
    .writeBn(new BigNumber(p.r))
    .writeBin(p.table)
    .writeBn(new BigNumber(p.s))
    .writeBn(new BigNumber(p.sInv))
    .writeBin(p.preimage)
    .writeBin(bytesOf(p.salt))
}

/**
 * A public key for which (r, s) is a valid signature over the digest of a
 * preimage, with R = nonce G. The key is solved from the signature, so no key
 * is chosen first: d = (s k - e) / r.
 */
function keyForSignature(
  preimage: number[],
  nonce: bigint,
  s: bigint
): { q: string; parts: UnlockParts } {
  const [rFull] = affine(ecMul(nonce, CURVE_G))
  const d = md((s * nonce - digestOf(preimage)) * invMod(md(rFull, CURVE_N), CURVE_N), CURVE_N)
  const q = publicOf(d)
  return {
    q,
    parts: {
      r: rFull,
      table: P384Comb.canonicalTableBytes(q),
      s,
      sInv: invMod(s, CURVE_N),
      preimage,
      salt: G0.saltHex64
    }
  }
}
const lockOf = (key: string, salt = G0.saltHex64): LockingScript =>
  P384Comb.buildLock({ commitments: [P384Comb.commitment(key, salt)], saltHex64: salt })

const SIGNATURE_NONCE = 0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5an

/** A lock, a transaction and the parts of an unlock that opens it with a signature derived from the key. */
function derivedSpend(
  s: bigint,
  options: SpendOptions = {}
): { q: string; lock: LockingScript; tx: Transaction; index: number; parts: UnlockParts } {
  const index = vaultIndex(options)
  // The preimage of a version 2 spend differs from the version 1 one only in its first byte.
  const preimage = P384Comb.sighashPreimage(
    spendTx(G0.transaction, undefined, { ...options, version: 1 }),
    index,
    SAT0
  )
  preimage[0] = options.version ?? 1
  const { q, parts } = keyForSignature(preimage, SIGNATURE_NONCE, s)
  return { q, lock: lockOf(q), tx: spendTx(G0.transaction, undefined, options), index, parts }
}

jest.setTimeout(120_000)

describe('P384Comb: geometry and sizes', () => {
  it('has the comb geometry and the unlock limits', () => {
    expect([P384Comb.COMB_ROWS, P384Comb.COMB_COLS, P384Comb.TABLE_SIZE]).toEqual([6, 64, 32])
    expect([V.design.rows, V.design.cols]).toEqual([P384Comb.COMB_ROWS, P384Comb.COMB_COLS])
    expect([P384Comb.COORD_WIDTH, P384Comb.TABLE_BYTES, P384Comb.SALT_BYTES]).toEqual([
      49, 3136, 32
    ])
    expect([P384Comb.P384C_MAX_KEYS, P384Comb.P384C_PREIMAGE_LEN, P384Comb.P384C_SIGHASH]).toEqual([
      5, 158, 0x41
    ])
    expect(P384Comb.P384C_UNLOCK_LEN).toBe(V.design.unlockMaxLength)
  })

  it('has the P-384 constants', () => {
    expect(P).toBe(CURVE_P)
    expect(N).toBe(CURVE_N)
    expect(P384Comb.P384_LOW_S_MAX).toBe((CURVE_N - 1n) / 2n)
    expect(P384Comb.RECODE_CONST).toBe(2n ** 384n - 1n)
    expect(P384Comb.combTableScalar(0)).toBe(
      2n ** 320n - 2n ** 256n - 2n ** 192n - 2n ** 128n - 2n ** 64n - 1n
    )
    expect(P384Comb.combTableScalar(31)).toBe(
      2n ** 320n + 2n ** 256n + 2n ** 192n + 2n ** 128n + 2n ** 64n + 1n
    )
  })

  it('has the lock length for N = 1..5 and refuses every other N', () => {
    expect([1, 2, 3, 4, 5].map(n => P384Comb.P384C_LOCK_LEN(n))).toEqual(V.design.lockLengthN1To5)
    expect(V.design.lockLengthN1To5).toEqual([24738, 24776, 24813, 24850, 24887])
    for (const n of [0, 6, -1, 1.5, Number.NaN])
      refuses(() => P384Comb.P384C_LOCK_LEN(n), /N must be/)
  })

  it('uses the same verification flags as R1Comb, in the same order', () => {
    expect([...P384Comb.P384C_VERIFY_FLAGS]).toEqual([...R1Comb.R1C_VERIFY_FLAGS])
    expect([...P384Comb.P384C_VERIFY_FLAGS]).toEqual(V.design.verifyFlags)
  })

  it('has the right error class', () => {
    const error = new P384CombError('x')
    expect([error.name, error.code, error.message, error instanceof Error]).toEqual([
      'P384CombError',
      'template-invalid',
      'x',
      true
    ])
  })
})

describe('P384Comb: the oracle keys, with values from the Go standard library', () => {
  it.each(V.oracle.map(o => [o.label, o] as const))(
    'key %s: encoding, table and commitment',
    (_label, o) => {
      expect(P384Comb.compressPubkey(o.publicKeyUncompressed)).toBe(o.publicKeyCompressed)
      expect(P384Comb.compressPubkey(o.publicKeyCompressed)).toBe(o.publicKeyCompressed)
      const table = P384Comb.canonicalTableBytes(o.publicKeyCompressed)
      expect(table).toHaveLength(o.tableLength)
      expect(table).toHaveLength(P384Comb.TABLE_BYTES)
      expect(hex(table)).toBe(o.tableHex)
      expect(sha(table)).toBe(o.tableSha256)
      expect(P384Comb.commitment(o.publicKeyCompressed, o.saltHex64)).toBe(
        o.commitmentOfOracleTable
      )
    }
  )

  it('table(G) equals the table of the key with private key 1', () => {
    const one = V.oracle.find(o => o.label === 'one') as OracleKey
    expect(BigInt('0x' + one.privateKey)).toBe(1n)
    const bytes = bytesOf(one.tableHex)
    const field = (j: number, coordinate: 'y' | 'x'): bigint => {
      const at = (31 - j) * 98 + (coordinate === 'y' ? 0 : 49)
      return littleEndian(bytes.slice(at, at + 49))
    }
    const g = P384Comb.gTable()
    expect(g).toHaveLength(32)
    g.forEach(({ x, y }, j) => {
      expect(x).toBe(field(j, 'x'))
      expect(y).toBe(field(j, 'y'))
    })
  })

  it('combTable returns the points that the table bytes hold', () => {
    for (const o of V.oracle) {
      const bytes = bytesOf(o.tableHex)
      P384Comb.combTable(o.publicKeyUncompressed).forEach(({ x, y }, j) => {
        expect(littleEndian(bytes.slice((31 - j) * 98 + 49, (31 - j) * 98 + 98))).toBe(x)
        expect(littleEndian(bytes.slice((31 - j) * 98, (31 - j) * 98 + 49))).toBe(y)
      })
    }
  })

  it.each(V.oracle.map(o => [o.label, o] as const))(
    'key %s: the stored signature verifies with the arithmetic of this file',
    (_label, o) => {
      // digest48 is the sha384 of the label named in digest48Source.
      const label = /^sha384\("(.*)"\)$/.exec(o.digest48Source)?.[1] as string
      expect(createHash('sha384').update(label).digest('hex')).toBe(o.digest48)
      expect(o.signature.oracleVerify).toBe(true)
      const [x, y] = [o.publicKeyUncompressed.slice(2, 98), o.publicKeyUncompressed.slice(98)].map(
        h => BigInt('0x' + h)
      )
      const q: Pt = [x, y]
      expect(compressedOf(q)).toBe(o.publicKeyCompressed)
      expect(compressedOf(ecMul(BigInt('0x' + o.privateKey), CURVE_G))).toBe(o.publicKeyCompressed)
      const e = BigInt('0x' + o.digest48)
      const r = BigInt('0x' + o.signature.r)
      const s = BigInt('0x' + o.signature.s)
      expect(ecdsaVerifies(q, e, r, s)).toBe(true)
      // The check has teeth: another digest, another r and another s all fail.
      expect(ecdsaVerifies(q, e + 1n, r, s)).toBe(false)
      expect(ecdsaVerifies(q, e, r + 1n, s)).toBe(false)
      expect(ecdsaVerifies(q, e, r, s + 1n)).toBe(false)
    }
  )

  it('fullR returns the nonce point of a signature made with each oracle key', () => {
    // The oracle digests are 48-byte values, not preimages, so this signs the
    // digest of a real preimage: u1 G + u2 Q = R holds for the signature's own e.
    const pre = bytesOf(G0.expected.preimage)
    const e = digestOf(pre)
    const nonce = 0x1234567n
    for (const o of V.oracle) {
      const d = BigInt('0x' + o.privateKey)
      const { r, s } = signRaw(d, e, nonce)
      const x = P384Comb.fullR({ preimage: pre, rSig: r, s, pubkeyHex49: o.publicKeyCompressed })
      expect(x).toBe(affine(ecMul(nonce, CURVE_G))[0])
      expect(md(x as bigint, N)).toBe(r)
    }
  })
})

describe('P384Comb: golden spends for N = 1..5', () => {
  it.each(V.golden.map(g => [g.N, g] as const))('N = %i', (_n, g) => {
    const e = g.expected
    const lock = P384Comb.buildLock({ commitments: e.commitments, saltHex64: g.saltHex64 })
    const bin = lock.toBinary()
    expect(bin).toHaveLength(e.lockLength)
    expect(bin).toHaveLength(P384Comb.P384C_LOCK_LEN(g.N))
    expect(sha(bin)).toBe(e.lockSha256)
    expect(
      Object.values(e.segments)
        .slice(0, -1)
        .reduce((a, b) => a + b, 0)
    ).toBe(e.lockLength)
    if (g.N === 1) expect(hex(bin)).toBe(LOCK_N1_HEX)
    expect(P384Comb.bakedCommitments(LockingScript.fromBinary(bin))).toEqual(e.commitments)

    const key = g.publicKeysCompressed[g.signerIndex]
    expect(g.publicKeysCompressed.map(k => P384Comb.commitment(k, g.saltHex64))).toEqual(
      e.commitments
    )
    expect(sha(P384Comb.canonicalTableBytes(key))).toBe(e.tableBytesSha256)

    const tx = spendTx(g.transaction)
    const pre = P384Comb.sighashPreimage(tx, 0, g.transaction.sourceSatoshis)
    expect(hex(pre)).toBe(e.preimage)
    // The script code and the scope sit at fixed places of the 158-byte preimage.
    expect(hex(pre.slice(104, 106))).toBe('01' + g.transaction.scriptCodeHex)
    expect(littleEndian(pre.slice(154))).toBe(BigInt(g.transaction.sighashScope))
    expect(g.transaction.sighashScope).toBe(P384Comb.P384C_SIGHASH)
    expect(P384Comb.signerDigest(pre)).toBe(e.signerDigest48)
    expect(P384Comb.signerDigest(pre)).toBe('00'.repeat(16) + e.signerDigest32)

    const der = bytesOf(g.derSigner)
    const { r, s } = P384Comb.decodeDerSignature(der)
    expect(s > P384Comb.P384_LOW_S_MAX === g.signerSIsHighS).toBe(true)
    const rx = BigInt('0x' + e.witnessFullR)
    expect(P384Comb.fullR({ preimage: pre, rSig: r, s, pubkeyHex49: key })).toBe(rx)
    expect(P384Comb.fullR({ preimage: pre, rSig: r, s: N - s, pubkeyHex49: key })).toBe(rx)

    const unlock = P384Comb.buildUnlock({
      preimage: pre,
      derSig: der,
      pubkeyHex49: key,
      saltHex64: g.saltHex64
    })
    const ub = unlock.toBinary()
    expect(ub).toHaveLength(e.unlockLength)
    expect(ub.length).toBeLessThanOrEqual(P384Comb.P384C_UNLOCK_LEN)
    expect(sha(ub)).toBe(e.unlockSha256)
    if (e.unlockHex !== undefined) expect(hex(ub)).toBe(e.unlockHex)
    const pushes = unlock.chunks.map(c => c.data as number[])
    expect(pushes.map(p => p.length).slice(1)).toEqual([
      3136,
      pushes[2].length,
      pushes[3].length,
      158,
      32
    ])
    expect(littleEndian(pushes[0])).toBe(rx)
    expect(littleEndian(pushes[3])).toBe(BigInt('0x' + e.witnessSInv))
    expect(hex(pushes[1])).toBe(hex(P384Comb.canonicalTableBytes(key)))
    // the low-S form is pushed whatever form the signer returned
    expect(littleEndian(pushes[2])).toBe(s > P384Comb.P384_LOW_S_MAX ? N - s : s)

    tx.inputs[0].unlockingScript = unlock
    expect(tx.id('hex')).toBe(e.txid)
    expect(P384Comb.verifyVaultInput(spendOf(tx, g.transaction.sourceSatoshis, lock, unlock))).toBe(
      true
    )
  })
})

describe('P384Comb: edge vectors made to hit exceptional curve cases', () => {
  const gEntries = ownTable(CURVE_G)

  it('has 21 edge vectors; groups A and B name the cases that each was made for', () => {
    expect(V.edge).toHaveLength(21)
    for (const v of V.edge) {
      expect(v.expected.verdict).toBe('accept')
      if (v.group === 'A' || v.group === 'B') expect(v.targets.length).toBeGreaterThan(0)
      for (const target of v.targets) expect(v.events).toContainEqual(target)
    }
    const cases = new Set(V.edge.flatMap(v => v.events.map(e => `${e.op} ${e.case}`)))
    expect([...cases].sort()).toEqual([
      'DOUBLE infinity',
      'G infinity',
      'G opposite',
      'G same',
      'Q infinity',
      'Q opposite',
      'Q same'
    ])
  })

  it.each(V.edge.map(v => [v.id, v] as const))(
    'walk %s: the comb of this file hits the listed cases and ends at R',
    (_id, v) => {
      // The cases come from affine arithmetic alone: no value of the module is used
      // but the DER decoder.
      const q: Pt = [
        BigInt('0x' + v.publicKeyUncompressed.slice(2, 98)),
        BigInt('0x' + v.publicKeyUncompressed.slice(98))
      ]
      const qEntries = ownTable(q)
      const { r, s } = P384Comb.decodeDerSignature(bytesOf(v.derLowS))
      const w = invMod(s, CURVE_N)
      const e = digestOf(bytesOf(v.expected.preimage))
      const walk = combWalk(qEntries, gEntries, md(e * w, CURVE_N), md(r * w, CURVE_N))
      expect(walk.events).toEqual(v.events)
      expect(affine(walk.result)[0]).toBe(BigInt('0x' + v.fullX))
      // The table of the module holds the same 32 points.
      expect(P384Comb.combTable(v.publicKeyCompressed).map(({ x, y }) => [x, y])).toEqual(qEntries)
    }
  )

  it.each(V.edge.map(v => [v.id, v] as const))('spend %s', (_id, v) => {
    const e = v.expected
    const key = P384Comb.compressPubkey(v.publicKeyUncompressed)
    expect(key).toBe(v.publicKeyCompressed)
    expect(P384Comb.commitment(key, v.saltHex64)).toBe(e.commitment)
    const lock = P384Comb.buildLock({ commitments: [e.commitment], saltHex64: v.saltHex64 })
    expect(lock.toBinary()).toHaveLength(e.lockLength)
    expect(sha(lock.toBinary())).toBe(e.lockSha256)

    const tx = spendTx(v.transaction)
    const pre = P384Comb.sighashPreimage(tx, 0, v.transaction.sourceSatoshis)
    expect(hex(pre)).toBe(e.preimage)
    expect(P384Comb.signerDigest(pre)).toBe(e.signerDigest48)

    const low = bytesOf(v.derLowS)
    const original = bytesOf(v.derOriginal)
    const { r, s } = P384Comb.decodeDerSignature(low)
    expect(P384Comb.fullR({ preimage: pre, rSig: r, s, pubkeyHex49: key })).toBe(
      BigInt('0x' + v.fullX)
    )
    const args = { preimage: pre, pubkeyHex49: key, saltHex64: v.saltHex64 }
    const unlock = P384Comb.buildUnlock({ ...args, derSig: low })
    expect(P384Comb.buildUnlock({ ...args, derSig: original }).toHex()).toBe(unlock.toHex())
    expect(unlock.toBinary()).toHaveLength(e.unlockLength)
    expect(sha(unlock.toBinary())).toBe(e.unlockSha256)
    tx.inputs[0].unlockingScript = unlock
    expect(P384Comb.verifyVaultInput(spendOf(tx, v.transaction.sourceSatoshis, lock, unlock))).toBe(
      true
    )
  })
})

describe('P384Comb: negative unlocks of the first golden spend', () => {
  const lock = lazy(() =>
    P384Comb.buildLock({ commitments: G0.expected.commitments, saltHex64: G0.saltHex64 })
  )
  const control = bytesOf(G0.expected.unlockHex as string)
  const rebuild = (c: NegativeCase): number[] => [
    ...control.slice(0, c.prefixLen),
    ...bytesOf(c.middleHex),
    ...control.slice(control.length - c.suffixLen)
  ]
  const argsFor = (bytes: number[]): SpendArgs => {
    const unlock = UnlockingScript.fromBinary(bytes)
    return spendOf(spendTx(G0.transaction, unlock), V.negatives.sourceSatoshis, lock(), unlock)
  }
  // Each stage name of vectors.json as the failing opcode in the interpreter.
  const STAGES: Record<string, { at: Check; reason?: RegExp }> = {
    'H0 depth check': { at: CHECK.depth },
    'H1 low-S check': { at: CHECK.lowS },
    'H1 range check': { at: CHECK.inverseRange },
    'H4 size check': { at: CHECK.saltSize },
    'H5 commitment': { at: CHECK.commitment },
    'tail check': { at: CHECK.finalCheck },
    'MINIMALDATA (push form)': {
      at: { context: 'UnlockingScript', op: 'OP_PUSHDATA4', before: 0, after: 0 },
      reason: /not minimally-encoded/
    },
    'MINIMALDATA (number, at its first arithmetic use in the header)': {
      at: { context: 'LockingScript', op: 'OP_WITHIN', before: 2 },
      reason: /non-minimally encoded script number/
    }
  }

  it('is made from the lock and the control of the first golden case', () => {
    expect(V.negatives.lockSha256).toBe(G0.expected.lockSha256)
    expect(sha(lock().toBinary())).toBe(V.negatives.lockSha256)
    expect(sha(control)).toBe(V.negatives.control.unlockSha256)
    expect(V.negatives.control.verdict).toBe('accept')
    expect(V.negatives.cases).toHaveLength(18)
  })

  it('accepts the control', () => {
    expect(P384Comb.verifyVaultInput(argsFor(control))).toBe(true)
  })

  it('names every stage of vectors.json by a failing opcode', () => {
    expect([...new Set(V.negatives.cases.map(c => c.expectedRejectedAt))].sort()).toEqual(
      Object.keys(STAGES).sort()
    )
  })

  it.each(V.negatives.cases.map(c => [c.id, c] as const))('rejects %s at its stage', (_id, c) => {
    expect(c.verdict).toBe('reject')
    const bytes = rebuild(c)
    expect(sha(bytes)).toBe(c.unlockSha256)
    expect(bytes).not.toEqual(control)
    const stage = STAGES[c.expectedRejectedAt]
    const { position, message } = interpreterFailure(argsFor(bytes))
    expect(position).toMatchObject(stage.at)
    if (stage.reason !== undefined) expect(message).toMatch(stage.reason)
  })
})

describe('P384Comb: where the checks sit in the lock', () => {
  // The stage assertions above and below name a check by its opcode. These
  // assertions tie the names to the segment lengths that vectors.json lists.
  const lock = lazy(() =>
    P384Comb.buildLock({ commitments: G0.expected.commitments, saltHex64: G0.saltHex64 })
  )
  const segmentEnds = (): [string, number][] => {
    let end = 0
    return Object.entries(G0.expected.segments)
      .filter(([name]) => name !== 'lock')
      .map(([name, length]) => [name, (end += length)])
  }
  /** Name of the segment that holds the chunk at `index` of the lock. */
  const segmentOf = (index: number): string => {
    const start = lock()
      .chunks.slice(0, index)
      .reduce((sum, c) => sum + new Script([c]).toBinary().length, 0)
    return segmentEnds().find(([, end]) => start < end)?.[0] as string
  }
  /** Chunk index of the check: the `before`-th opcode of its kind, or the one with `after` equal opcodes behind it. */
  const indexOfCheck = (check: Check): number => {
    const all = lock().chunks.flatMap((c, i) => (OP_NAMES.get(c.op) === check.op ? [i] : []))
    return check.after === undefined
      ? all[check.before as number]
      : all[all.length - 1 - check.after]
  }

  it('puts the header checks, the salt size check, the commitment check and the tail checks in their segments', () => {
    const where = (check: Check): string => segmentOf(indexOfCheck(check))
    for (const name of [
      'depth',
      'version',
      'lowS',
      'inverseRange',
      'rRange',
      'rNotOrder',
      'product'
    ] as const) {
      expect(where(CHECK[name])).toBe('header')
    }
    expect(where(CHECK.saltSize)).toBe('tableHashing')
    expect(where(CHECK.commitment)).toBe('commitmentCheck')
    expect(where(CHECK.notInfinity)).toBe('tail')
    expect(where(CHECK.finalCheck)).toBe('tail')
    expect(segmentOf(lock().chunks.length - 1)).toBe('tail')
    expect(lock().chunks.at(-1)?.op).toBe(OP.OP_CHECKSIG)
  })
})

describe('P384Comb: spends with a key derived from the signature', () => {
  const half = P384Comb.P384_LOW_S_MAX
  const open = (d: ReturnType<typeof derivedSpend>, parts: Partial<UnlockParts> = {}): SpendArgs =>
    spendOf(d.tx, SAT0, d.lock, unlockOf({ ...d.parts, ...parts }), d.index)

  it.each([
    ['s = 1', 1n],
    ['s = 2', 2n],
    ['s = (n - 3) / 2', half - 1n],
    ['s = (n - 1) / 2, the largest low-S value', half]
  ] as const)('verifies a valid spend with %s', (_name, s) => {
    // Proves the range checks accept both ends of the low-S range.
    const d = derivedSpend(s)
    expect(P384Comb.verifyVaultInput(open(d))).toBe(true)
  })

  it.each([
    ['first', 'after', 0],
    ['second', 'before', 1]
  ] as const)(
    'verifies a valid spend when the vault is the %s of two inputs',
    (_name, otherInput, index) => {
      // The preimage hashes every input and names its own, so verifyVaultInput must
      // pass the other input and the index of the vault input to the interpreter.
      const d = derivedSpend(3n, { otherInput })
      expect(d.tx.inputs).toHaveLength(2)
      expect(d.index).toBe(index)
      expect(d.tx.inputs[index].sourceTXID).toBe(G0.transaction.sourceTXID)
      expect(P384Comb.verifyVaultInput(open(d))).toBe(true)
    }
  )

  it('buildUnlock keeps s = (n - 1) / 2, the largest low-S value, as it is', () => {
    const d = derivedSpend(half)
    const unlock = P384Comb.buildUnlock({
      preimage: d.parts.preimage,
      derSig: derOf(md(d.parts.r, N), half),
      pubkeyHex49: d.q,
      saltHex64: d.parts.salt
    })
    expect(unlock.toHex()).toBe(unlockOf(d.parts).toHex())
    expect(P384Comb.verifyVaultInput(spendOf(d.tx, SAT0, d.lock, unlock))).toBe(true)
  })

  it('refuses the other inverse of s (n - sInv) at the product check', () => {
    // s * (n - sInv) = n - 1 (mod n), not 1; every other part is valid.
    const d = derivedSpend(3n)
    const failure = interpreterFailure(open(d, { sInv: N - d.parts.sInv }))
    expect(failure.position).toMatchObject(CHECK.product)
  })

  it('refuses s = (n + 1) / 2, the smallest high-S value, at the low-S check', () => {
    const d = derivedSpend(3n)
    const s = half + 1n
    expect(interpreterFailure(open(d, { s, sInv: invMod(s, N) })).position).toMatchObject(
      CHECK.lowS
    )
  })

  it('refuses sInv + n at the range check of sInv', () => {
    const d = derivedSpend(3n)
    expect(interpreterFailure(open(d, { sInv: d.parts.sInv + N })).position).toMatchObject(
      CHECK.inverseRange
    )
  })

  it('refuses a version 2 spend with an honest preimage at the version check', () => {
    // The unlock is valid for the version 2 transaction apart from the version rule.
    const d = derivedSpend(3n, { version: 2 })
    expect(d.parts.preimage[0]).toBe(2)
    expect(d.tx.version).toBe(2)
    expect(interpreterFailure(open(d)).position).toMatchObject(CHECK.version)
  })

  it('refuses an extra bottom item at the depth check, with the policy flags off', () => {
    // CLEANSTACK and MINIMALDATA are off, so only the lock itself can refuse the item.
    const flags = P384Comb.P384C_VERIFY_FLAGS.filter(f => f !== 'CLEANSTACK' && f !== 'MINIMALDATA')
    expect(flags).toHaveLength(P384Comb.P384C_VERIFY_FLAGS.length - 2)
    const d = derivedSpend(3n)
    const honest = unlockOf(d.parts)
    const padded = UnlockingScript.fromBinary([OP.OP_1, ...honest.toBinary()])
    expect(evaluateWithFlags(spendOf(d.tx, SAT0, d.lock, honest), flags)).toBe(true)
    const args = spendOf(d.tx, SAT0, d.lock, padded)
    const failure = interpreterFailure(args, () => evaluateWithFlags(args, flags))
    expect(failure.position).toMatchObject(CHECK.depth)
  })

  it('refuses r = p at the range check of r although a key for it exists', () => {
    // R = (0, sqrt b) is a curve point. With r = p, u2 = p / s is not 0 mod n,
    // so a key Q = (R - u1 G) / u2 exists and this unlock is valid but for the range rule.
    const preimage = P384Comb.sighashPreimage(spendTx(G0.transaction), 0, SAT0)
    const s = 3n
    const y0 = powMod(CURVE_B, (CURVE_P + 1n) / 4n, CURVE_P)
    expect(md(y0 * y0, CURVE_P)).toBe(CURVE_B)
    const u1 = md(digestOf(preimage) * invMod(s, CURVE_N), CURVE_N)
    const u2 = md(P * invMod(s, CURVE_N), CURVE_N)
    const diff = ecAdd([0n, y0], ecMul(-u1, CURVE_G))
    const q = compressedOf(ecMul(invMod(u2, CURVE_N), diff))
    expect(P384Comb.fullR({ preimage, rSig: P, s, pubkeyHex49: q })).toBe(0n)
    const parts: UnlockParts = {
      r: P,
      table: P384Comb.canonicalTableBytes(q),
      s,
      sInv: invMod(s, CURVE_N),
      preimage,
      salt: G0.saltHex64
    }
    const args = spendOf(spendTx(G0.transaction), SAT0, lockOf(q), unlockOf(parts))
    expect(interpreterFailure(args).position).toMatchObject(CHECK.rRange)
  })

  it('refuses r = 0 at the range check of r', () => {
    const d = derivedSpend(3n)
    expect(interpreterFailure(open(d, { r: 0n })).position).toMatchObject(CHECK.rRange)
  })

  it('refuses r = n at the check that r differs from n', () => {
    const d = derivedSpend(3n)
    expect(interpreterFailure(open(d, { r: N })).position).toMatchObject(CHECK.rNotOrder)
  })

  it('refuses a result at the point at infinity at the Z != 0 check', () => {
    // d = -e / r gives u1 G + u2 Q = 0 for s = 1. The lock must refuse before it compares x.
    const preimage = P384Comb.sighashPreimage(spendTx(G0.transaction), 0, SAT0)
    const r = 5n
    const q = publicOf(md(-digestOf(preimage) * invMod(r, CURVE_N), CURVE_N))
    expect(P384Comb.fullR({ preimage, rSig: r, s: 1n, pubkeyHex49: q })).toBeNull()
    const parts: UnlockParts = {
      r,
      table: P384Comb.canonicalTableBytes(q),
      s: 1n,
      sInv: 1n,
      preimage,
      salt: G0.saltHex64
    }
    const args = spendOf(spendTx(G0.transaction), SAT0, lockOf(q), unlockOf(parts))
    expect(interpreterFailure(args).position).toMatchObject(CHECK.notInfinity)
  })

  it('refuses a replaced table, an exchanged salt and a changed output at their checks', () => {
    const d = derivedSpend(3n)
    const table = [...d.parts.table]
    table[100] ^= 1
    expect(interpreterFailure(open(d, { table })).position).toMatchObject(CHECK.commitment)
    expect(interpreterFailure(open(d, { salt: 'a5'.repeat(32) })).position).toMatchObject(
      CHECK.commitment
    )
    const changed = spendOf(
      new Transaction(
        1,
        d.tx.inputs,
        [{ lockingScript: LockingScript.fromHex('51'), satoshis: 1 }],
        0
      ),
      SAT0,
      d.lock,
      unlockOf(d.parts)
    )
    expect(interpreterFailure(changed).position).toMatchObject(END_OF_SCRIPT)
  })
})

describe('P384Comb: round trip with a signer that lives in the test', () => {
  const dA = 0x1f2e3d4c5b6a79881706f5e4d3c2b1a0ffeeddccbbaa99887766554433221100aabbccddeeff0011n
  const dB = 0x0badc0de0badc0de0badc0de0badc0de0badc0de0badc0de0badc0de0badc0de0badc0de0badc0den
  const salt = '5a'.repeat(32)
  const otherSalt = 'a5'.repeat(32)
  const nonce = 0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdefn
  const sats = 50_000
  const lockFor = (...keys: bigint[]): LockingScript =>
    P384Comb.buildLock({
      commitments: keys.map(d => P384Comb.commitment(publicOf(d), salt)),
      saltHex64: salt
    })
  const txFor = (lock: LockingScript, outputSats: number): Transaction => {
    const src = new Transaction(1, [], [{ lockingScript: lock, satoshis: sats }], 0)
    return new Transaction(
      1,
      [{ sourceTransaction: src, sourceOutputIndex: 0 }],
      [{ lockingScript: LockingScript.fromHex('51'), satoshis: outputSats }],
      0
    )
  }
  const derFor = (d: bigint, preimage: number[], high: boolean): number[] => {
    const { r, s } = signRaw(d, BigInt('0x' + P384Comb.signerDigest(preimage)), nonce)
    const low = s > P384Comb.P384_LOW_S_MAX ? N - s : s
    return derOf(r, high ? N - low : low)
  }
  /** A lock of the committed keys, a transaction that spends it, and the unlock that `signer` builds for it. */
  function vault(
    committed: bigint[],
    signer: bigint,
    options: { high?: boolean; salt?: string } = {}
  ) {
    const lock = lockFor(...committed)
    const tx = txFor(lock, 40_000)
    const preimage = P384Comb.sighashPreimage(tx, 0, sats)
    const unlock = P384Comb.buildUnlock({
      preimage,
      derSig: derFor(signer, preimage, options.high === true),
      pubkeyHex49: publicOf(signer),
      saltHex64: options.salt ?? salt
    })
    return { lock, tx, preimage, unlock, args: spendOf(tx, sats, lock, unlock) }
  }

  it('opens a 2-key lock with either key, from low-S or high-S DER', () => {
    for (const d of [dA, dB]) {
      const low = vault([dA, dB], d)
      const high = vault([dA, dB], d, { high: true })
      expect(high.unlock.toHex()).toBe(low.unlock.toHex())
      expect(P384Comb.verifyVaultInput(low.args)).toBe(true)
    }
  })

  it('refuses a key that the lock does not commit to', () => {
    expect(interpreterFailure(vault([dA], dB).args).position).toMatchObject(CHECK.commitment)
  })

  it('refuses a changed output', () => {
    const a = vault([dA], dA)
    expect(P384Comb.verifyVaultInput(a.args)).toBe(true)
    const changed = spendOf(txFor(a.lock, 39_999), sats, a.lock, a.unlock)
    expect(interpreterFailure(changed).position).toMatchObject(END_OF_SCRIPT)
  })

  it('refuses a changed salt', () => {
    expect(interpreterFailure(vault([dA], dA, { salt: otherSalt }).args).position).toMatchObject(
      CHECK.commitment
    )
  })

  it('refuses a signature over another transaction', () => {
    const a = vault([dA], dA)
    const otherPreimage = P384Comb.sighashPreimage(txFor(a.lock, 30_000), 0, sats)
    const unlock = P384Comb.buildUnlock({
      preimage: otherPreimage,
      derSig: derFor(dA, otherPreimage, false),
      pubkeyHex49: publicOf(dA),
      saltHex64: salt
    })
    const args = spendOf(a.tx, sats, a.lock, unlock)
    expect(interpreterFailure(args).position).toMatchObject(END_OF_SCRIPT)
  })

  it('takes sourceTXID before sourceTransaction, as the preimage does', () => {
    const lock = lockFor(dA)
    const other = new Transaction(
      1,
      [],
      [{ lockingScript: LockingScript.fromHex('52'), satoshis: 5 }],
      0
    )
    const tx = new Transaction(
      1,
      [
        {
          sourceTXID: '11'.repeat(32),
          sourceTransaction: other,
          sourceOutputIndex: 0,
          sequence: 0xffffffff
        }
      ],
      [{ lockingScript: LockingScript.fromHex('51'), satoshis: 40_000 }],
      0
    )
    expect(other.id('hex')).not.toBe('11'.repeat(32))
    const preimage = P384Comb.sighashPreimage(tx, 0, sats)
    // The outpoint of the preimage holds sourceTXID, after the version and two hashes.
    expect(hex(preimage.slice(68, 100))).toBe('11'.repeat(32))
    const unlock = P384Comb.buildUnlock({
      preimage,
      derSig: derFor(dA, preimage, false),
      pubkeyHex49: publicOf(dA),
      saltHex64: salt
    })
    expect(P384Comb.verifyVaultInput(spendOf(tx, sats, lock, unlock))).toBe(true)
  })

  it('computes R from the point sums of the group law', () => {
    const { preimage } = vault([dA], dA)
    const e = BigInt('0x' + P384Comb.signerDigest(preimage))
    const { r, s } = signRaw(dA, e, nonce)
    const x = P384Comb.fullR({ preimage, rSig: r, s, pubkeyHex49: publicOf(dA) })
    expect(md(x as bigint, N)).toBe(r)
    expect(x).toBe(affine(ecMul(nonce, CURVE_G))[0])
  })
})

describe('P384Comb: encodings and refusals', () => {
  const key = G0.publicKeysCompressed[0]
  const salt = G0.saltHex64
  const preimage = bytesOf(G0.expected.preimage)
  const der = bytesOf(G0.derSigner)
  const h96 = (v: bigint): string => v.toString(16).padStart(96, '0')
  const [gx, gy] = affine(CURVE_G)

  it('compressPubkey encodes both parities and accepts either input form', () => {
    expect(P384Comb.compressPubkey('04' + h96(gx) + h96(gy))).toBe('03' + h96(gx))
    expect(P384Comb.compressPubkey('04' + h96(gx) + h96(P - gy))).toBe('02' + h96(gx))
    expect(P384Comb.compressPubkey('02' + h96(gx))).toBe('02' + h96(gx))
    expect(P384Comb.compressPubkey('03' + h96(gx).toUpperCase())).toBe('03' + h96(gx))
    expect(P384Comb.compressPubkey(('04' + h96(gx) + h96(gy)).toUpperCase())).toBe('03' + h96(gx))
  })

  describe('bad public keys', () => {
    const offCurve = (() => {
      for (let x = 2n; ; x++) {
        const rhs = md(x * x * x - 3n * x + CURVE_B, P)
        if (powMod(rhs, (P - 1n) / 2n, P) !== 1n) return x
      }
    })()
    // (xOfY1, 1) is a curve point, so y = p + 1 is a second spelling of a valid point.
    const xOfY1 =
      0x2261b2bf605c22f2f3aef6338719b2c486388ad5240719a5257315969ef01ba27f0a104c89704773a81fdabee6ab5c78n
    const bad = [
      '04' + h96(xOfY1) + h96(P + 1n),
      42 as unknown as string,
      '',
      '02' + 'zz'.repeat(48),
      '02' + h96(gx).slice(2),
      '04' + h96(gx) + h96(gy).slice(2),
      '05' + h96(gx),
      '00' + h96(gx),
      '02' + h96(gx) + h96(gy),
      '04' + h96(gx) + h96(P + 5n),
      '04' + h96(gx) + h96(gy + 1n),
      '02' + h96(P),
      '04' + h96(P) + h96(gy),
      '02' + h96(offCurve)
    ]

    it('compressPubkey refuses non-hex, bad lengths, bad prefixes and invalid points', () => {
      for (const k of bad) refuses(() => P384Comb.compressPubkey(k), /^compressPubkey: /)
    })

    it('accepts the one spelling of a point whose other spelling it refuses', () => {
      expect(md(xOfY1 ** 3n - 3n * xOfY1 + CURVE_B, P)).toBe(1n)
      expect(P384Comb.compressPubkey('04' + h96(xOfY1) + h96(1n))).toBe('03' + h96(xOfY1))
      expect(bad[0]).toBe('04' + h96(xOfY1) + h96(P + 1n))
    })

    it('every function that takes a key names itself in the refusal', () => {
      const preimageArgs = { preimage, rSig: 1n, s: 1n }
      const calls: [string, (k: string) => unknown][] = [
        ['combTable', k => P384Comb.combTable(k)],
        ['canonicalTableBytes', k => P384Comb.canonicalTableBytes(k)],
        ['commitment', k => P384Comb.commitment(k, salt)],
        ['fullR', k => P384Comb.fullR({ ...preimageArgs, pubkeyHex49: k })],
        [
          'buildUnlock',
          k => P384Comb.buildUnlock({ preimage, derSig: der, pubkeyHex49: k, saltHex64: salt })
        ]
      ]
      for (const [name, call] of calls) {
        for (const k of bad) refuses(() => call(k), new RegExp(`^${name}: `))
      }
    })
  })

  it('comb table scalars agree with the table points for a small key', () => {
    const two = publicOf(2n)
    const table = P384Comb.combTable(two)
    for (const j of [0, 5, 31]) {
      const t = P384Comb.combTableScalar(j)
      const point = affine(ecMul(t, ecMul(2n, CURVE_G)))
      expect([table[j].x, table[j].y]).toEqual(point)
    }
  })

  describe('table cache', () => {
    /** Tables that `run` builds: the table builder makes one list of 32 points per key. */
    const tableBuilds = (run: () => void): number => {
      const from = jest.spyOn(Array, 'from')
      try {
        run()
        return from.mock.calls.filter(([source]) => {
          const shape = source as { length?: unknown } | null
          return (
            typeof shape === 'object' &&
            shape !== null &&
            !Array.isArray(shape) &&
            shape.length === P384Comb.TABLE_SIZE
          )
        }).length
      } finally {
        from.mockRestore()
      }
    }

    it('keeps the tables of the last 8 keys and builds an evicted one again', () => {
      const keys = Array.from({ length: 10 }, (_, i) => publicOf(BigInt(1000 + i)))
      // A new key costs one table build: this is what the counts below measure.
      expect(tableBuilds(() => P384Comb.combTable(publicOf(999n)))).toBe(1)
      for (const k of keys) P384Comb.combTable(k)
      // Ten keys went through a cache of 8: keys[2] is the oldest that is left.
      expect(tableBuilds(() => P384Comb.combTable(keys[2]))).toBe(0)
      expect(tableBuilds(() => P384Comb.combTable(keys[1]))).toBe(1)
      expect(tableBuilds(() => P384Comb.combTable(keys[0]))).toBe(1)
      expect(tableBuilds(() => P384Comb.combTable(keys[9]))).toBe(0)
      // First in, first out: a hit does not keep keys[4], now the oldest, when a new key comes.
      expect(tableBuilds(() => P384Comb.combTable(keys[4]))).toBe(0)
      expect(tableBuilds(() => P384Comb.combTable(publicOf(2000n)))).toBe(1)
      expect(tableBuilds(() => P384Comb.combTable(keys[4]))).toBe(1)
    })

    it('returns copies of tables and bytes', () => {
      const k = publicOf(7n)
      const values = P384Comb.combTable(k).map(({ x, y }) => ({ x, y }))
      const copy = P384Comb.combTable(k)
      copy[0].x = 0n
      copy.pop()
      expect(P384Comb.combTable(k)).toEqual(values)
      const bytes = P384Comb.canonicalTableBytes(k)
      bytes[0] ^= 0xff
      expect(P384Comb.canonicalTableBytes(k)[0]).not.toBe(bytes[0])
      const g = P384Comb.gTable()
      g[0].y = 0n
      expect(P384Comb.gTable()[0].y).not.toBe(0n)
    })
  })

  it('le49 writes 48 little-endian bytes and a zero byte, and refuses other values', () => {
    expect(P384Comb.le49(0n)).toEqual(Array.from({ length: 49 }, () => 0))
    expect(P384Comb.le49(0x0102n).slice(0, 3)).toEqual([2, 1, 0])
    expect(P384Comb.le49(2n ** 384n - 1n)).toEqual([...Array.from({ length: 48 }, () => 255), 0])
    refuses(() => P384Comb.le49(-1n), /le49/)
    refuses(() => P384Comb.le49(2n ** 384n), /le49/)
  })

  it('recode follows the H2 arithmetic for every residue class', () => {
    for (const u of [0n, 1n, 2n, 3n, N - 1n, N, N + 1n, -1n, -N, 2n ** 383n, 2n ** 400n + 12345n]) {
      const r = P384Comb.recode(u)
      expect(r >= 0n && r < 2n ** 384n).toBe(true)
      const signed = 2n * r - P384Comb.RECODE_CONST
      expect(signed % 2n).not.toBe(0n)
      expect(md(signed - u, N)).toBe(0n)
    }
    expect(P384Comb.recode(1n)).toBe(2n ** 383n)
    expect(P384Comb.recode(2n)).toBe((2n ** 384n - 1n - N + 2n) / 2n)
  })

  it('salts and commitments refuse bad input', () => {
    for (const s of ['zz', '', 'ab'.repeat(31), 'ab'.repeat(33), 7 as unknown as string]) {
      refuses(() => P384Comb.commitment(key, s), /salt must be 32 bytes/)
    }
    expect(P384Comb.commitment(key, salt.toUpperCase())).toBe(P384Comb.commitment(key, salt))
    expect(P384Comb.commitment(key, salt)).toBe(G0.expected.commitments[0])
  })

  it('buildLock refuses bad commitment lists and salts', () => {
    const c = V.golden[1].expected.commitments
    const sparse: string[] = []
    sparse[1] = c[1]
    const refusals: [string, unknown, string, RegExp][] = [
      ['an empty list', [], salt, /^buildLock: commitments must be 1\.\.5/],
      ['a string', 'x', salt, /^buildLock: commitments must be 1\.\.5/],
      [
        'six commitments',
        Array.from({ length: 6 }, () => c[0]),
        salt,
        /^buildLock: commitments must be 1\.\.5/
      ],
      ['a short commitment', ['00'], salt, /^buildLock: commitment must be 64 hex chars/],
      ['a non-string commitment', [7], salt, /^buildLock: commitment must be 64 hex chars/],
      [
        'a commitment of 40 hex chars',
        ['00'.repeat(20)],
        salt,
        /^buildLock: commitment must be 64 hex chars/
      ],
      [
        'a duplicate, in another case',
        [c[0], c[0].toUpperCase()],
        salt,
        /^buildLock: duplicate commitment$/
      ],
      ['a bad salt', c, 'nope', /salt must be 32 bytes/],
      ['a list with an empty slot', sparse, salt, /^buildLock: commitment must be 64 hex chars/]
    ]
    for (const [, list, s, message] of refusals) {
      refuses(() => P384Comb.buildLock({ commitments: list as string[], saltHex64: s }), message)
    }
    const upper = P384Comb.buildLock({ commitments: c.map(x => x.toUpperCase()), saltHex64: salt })
    const lower = P384Comb.buildLock({ commitments: c, saltHex64: salt })
    expect(upper.toHex()).toBe(lower.toHex())
  })

  it('buildLock does not emit the salt', () => {
    const a = P384Comb.buildLock({ commitments: [G0.expected.commitments[0]], saltHex64: salt })
    const b = P384Comb.buildLock({
      commitments: [G0.expected.commitments[0]],
      saltHex64: '77'.repeat(32)
    })
    expect(a.toHex()).toBe(b.toHex())
  })

  it('bakedCommitments refuses scripts that are not an exact P384C lock', () => {
    refuses(() => P384Comb.bakedCommitments(LockingScript.fromHex('51')), /not a P384C lock length/)
    refuses(() => P384Comb.bakedCommitments(new LockingScript([])), /not a P384C lock length/)
    const bin = bytesOf(LOCK_N1_HEX)
    refuses(
      () => P384Comb.bakedCommitments(LockingScript.fromBinary([...bin, 0x61])),
      /not a P384C lock length/
    )
    refuses(
      () => P384Comb.bakedCommitments(LockingScript.fromBinary(bin.slice(1))),
      /not a P384C lock length/
    )
  })

  describe('bakedCommitments after a byte of the lock changes', () => {
    // Offsets from the segment lengths of vectors.json: the bytes on both sides of
    // each segment boundary, and the middle of each segment.
    const lengths = Object.entries(G0.expected.segments).filter(([name]) => name !== 'lock')
    const offsets = lengths.flatMap(([name, length], i) => {
      const start = lengths.slice(0, i).reduce((sum, [, l]) => sum + l, 0)
      // The middle of the commitment check lies inside a commitment, which may hold any bytes.
      const middle = name === 'commitmentCheck' ? [] : [start + Math.floor(length / 2)]
      return [start - 1, start, start + length - 1, ...middle].filter(at => at >= 0)
    })
    it.each([...new Set([...offsets, V.design.lockLengthN1To5[0] - 1])])(
      'refuses a lock with byte %i changed',
      at => {
        const bin = bytesOf(LOCK_N1_HEX)
        bin[at] ^= 0x5a
        refuses(
          () => P384Comb.bakedCommitments(LockingScript.fromBinary(bin)),
          /^bakedCommitments: /
        )
      }
    )
  })

  it('bakedCommitments refuses a lock with one chunk changed outside the commitments', () => {
    type Chunk = LockingScript['chunks'][number]
    /** The same chunk with one bit of its data changed, or another opcode of one byte. */
    const changed = (c: Chunk): Chunk =>
      c.data === undefined
        ? { op: c.op === OP.OP_NOP ? OP.OP_DROP : OP.OP_NOP }
        : { ...c, data: [c.data[0] ^ 1, ...c.data.slice(1)] }
    for (const g of V.golden) {
      const lock = P384Comb.buildLock({ commitments: g.expected.commitments, saltHex64: salt })
      // The commitments are the only 32-byte pushes of the lock.
      const pushes = lock.chunks.flatMap((c, i) => (c.data?.length === 32 ? [i] : []))
      expect(pushes).toHaveLength(g.N)
      const last = pushes[pushes.length - 1]
      const end = lock.chunks.length - 1
      // The first chunk, the chunks on both sides of the commitments, one of the loop and the last chunk.
      for (const at of [0, pushes[0] - 1, last + 1, Math.floor((last + end) / 2), end]) {
        const chunks = lock.chunks.map((c, i) => (i === at ? changed(c) : c))
        expect(new LockingScript(chunks).toBinary()).toHaveLength(g.expected.lockLength)
        refuses(
          () => P384Comb.bakedCommitments(new LockingScript(chunks)),
          /^bakedCommitments: not a P384C lock$/
        )
      }
    }
  })

  it('bakedCommitments reads N = 1..5 commitments and refuses a duplicate', () => {
    for (const g of V.golden) {
      const lock = P384Comb.buildLock({ commitments: g.expected.commitments, saltHex64: salt })
      expect(P384Comb.bakedCommitments(lock)).toEqual(g.expected.commitments)
    }
    const two = V.golden[1].expected.commitments
    const lock = P384Comb.buildLock({ commitments: two, saltHex64: salt })
    // The commitments are the only 32-byte pushes of the lock.
    const pushes = lock.chunks.flatMap((c, i) => (c.data?.length === 32 ? [i] : []))
    expect(pushes.map(i => hex(lock.chunks[i].data as number[]))).toEqual(two)
    const chunks = lock.chunks.map((c, i) =>
      i === pushes[1] ? { ...c, data: [...(lock.chunks[pushes[0]].data as number[])] } : c
    )
    refuses(
      () => P384Comb.bakedCommitments(new LockingScript(chunks)),
      /^bakedCommitments: duplicate commitment$/
    )
  })

  const alter = (at: number, value: number): number[] => {
    const p = [...preimage]
    p[at] = value
    return p
  }
  it.each([
    ['a short preimage', preimage.slice(1), /preimage/],
    ['a long preimage', [...preimage, 0], /preimage/],
    ['version 2', alter(0, 2), /version 1/],
    ['scope 0x01 (ALL without FORKID)', alter(154, 0x01), /scope/],
    ['scope 0x43 (SINGLE|FORKID)', alter(154, 0x43), /scope/],
    ['scope 0xc1 (ALL|FORKID|ANYONECANPAY)', alter(154, 0xc1), /scope/],
    ['scope with a high byte set', alter(155, 0x01), /scope/],
    ['scriptCode OP_CHECKSIGVERIFY', alter(105, 0xad), /scriptCode/],
    ['scriptCode length 2', alter(104, 0x02), /scriptCode/]
  ])(
    'refuses a preimage with %s in every helper, under the name of the helper',
    (_label, p, why) => {
      const { r, s } = P384Comb.decodeDerSignature(der)
      refuses(() => P384Comb.signerDigest(p), new RegExp(`^signerDigest: .*${why.source}`))
      refuses(
        () => P384Comb.fullR({ preimage: p, rSig: r, s, pubkeyHex49: key }),
        new RegExp(`^fullR: .*${why.source}`)
      )
      refuses(
        () => P384Comb.buildUnlock({ preimage: p, derSig: der, pubkeyHex49: key, saltHex64: salt }),
        new RegExp(`^buildUnlock: .*${why.source}`)
      )
    }
  )

  it('accepts the unaltered preimage and reports a version error', () => {
    expect(P384Comb.signerDigest(preimage)).toBe(G0.expected.signerDigest48)
    refuses(() => P384Comb.signerDigest(alter(0, 2)), /version 1/)
  })

  it('sighashPreimage refuses a missing input, a missing source, a bad amount and version 2', () => {
    refuses(() => P384Comb.sighashPreimage(new Transaction(1, [], [], 0), 0, 1), /does not exist/)
    const bare = new Transaction(1, [{ sourceOutputIndex: 0, sequence: 1 }], [], 0)
    refuses(() => P384Comb.sighashPreimage(bare, 0, 1), /sourceTXID or sourceTransaction/)
    const spend = (version: number): Transaction =>
      new Transaction(version, [{ sourceTXID: '00'.repeat(32), sourceOutputIndex: 0 }], [], 0)
    refuses(() => P384Comb.sighashPreimage(spend(1), 0, -1), /non-negative/)
    refuses(() => P384Comb.sighashPreimage(spend(1), 0, 1.5), /non-negative/)
    refuses(() => P384Comb.sighashPreimage(spend(2), 0, 1), /version 1/)
    expect(P384Comb.sighashPreimage(spend(1), 0, 1)).toHaveLength(P384Comb.P384C_PREIMAGE_LEN)
  })

  it('sighashPreimage lets an error that comes from the transaction pass through unchanged', () => {
    const source = Object.assign(new Transaction(1, [], [], 0), {
      id: (): never => {
        throw new TypeError('boom')
      }
    })
    const broken = new Transaction(1, [{ sourceTransaction: source, sourceOutputIndex: 0 }], [], 0)
    let caught: unknown
    try {
      P384Comb.sighashPreimage(broken, 0, 1)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(TypeError)
    expect(caught).not.toBeInstanceOf(P384CombError)
  })

  it('fullR and buildUnlock let an unexpected error from the preimage check pass through', () => {
    // A preimage whose first byte cannot be read: the failure is not a refusal of the template.
    const unreadable = [...preimage]
    Object.defineProperty(unreadable, 0, {
      get: (): number => {
        throw new RangeError('unreadable byte')
      }
    })
    const calls = [
      () => P384Comb.fullR({ preimage: unreadable, rSig: 1n, s: 1n, pubkeyHex49: key }),
      () =>
        P384Comb.buildUnlock({
          preimage: unreadable,
          derSig: der,
          pubkeyHex49: key,
          saltHex64: salt
        })
    ]
    for (const call of calls) {
      expect(call).toThrow(RangeError)
      expect(call).not.toThrow(P384CombError)
    }
  })

  describe('decodeDerSignature', () => {
    const body = (...parts: number[][]): number[] => [0x30, parts.flat().length, ...parts.flat()]
    const one = [0x02, 0x01, 0x01]

    it('accepts a 49-byte INTEGER', () => {
      expect(P384Comb.decodeDerSignature(der).r).toBeGreaterThan(0n)
      expect(P384Comb.decodeDerSignature(body(one, one))).toEqual({ r: 1n, s: 1n })
      const wide = [0x02, 49, 0x00, 0x80, ...Array.from({ length: 46 }, () => 0), 0x01]
      expect(P384Comb.decodeDerSignature(body(wide, one)).r).toBe(2n ** 383n + 1n)
    })

    const two = [0x02, 0x02, 0x01, 0x01]
    const fill = (length: number, value: number): number[] => Array.from({ length }, () => value)
    it.each<[string, number[], string]>([
      ['not an array', 'x' as unknown as number[], 'length'],
      ['empty', [], 'length'],
      ['7 bytes', [0x30, 5, 2, 1, 1, 2, 1], 'length'],
      ['105 bytes', [0x30, 103, ...fill(103, 0)], 'length'],
      ['not a SEQUENCE', [0x31, ...der.slice(1)], 'not a SEQUENCE'],
      ['bad SEQUENCE length', [der[0], der[1] + 1, ...der.slice(2)], 'bad SEQUENCE length'],
      ['r tag', body([0x03, 1, 1], one), 'expected INTEGER'],
      ['r length 0', body([0x02, 0], two), 'bad INTEGER length'],
      ['r length 50', body([0x02, 50, ...fill(50, 1)], one), 'bad INTEGER length'],
      ['r runs past the end', [0x30, 6, 0x02, 9, 1, 0x02, 1, 1], 'bad INTEGER length'],
      ['negative r', body([0x02, 1, 0x80], one), 'negative INTEGER'],
      ['non-minimal r', body([0x02, 2, 0x00, 0x01], one), 'non-minimal INTEGER'],
      ['s tag', body(one, [0x03, 1, 1]), 'expected INTEGER'],
      ['s length 0', body(two, [0x02, 0]), 'bad INTEGER length'],
      ['s length 50', body(one, [0x02, 50, ...fill(50, 1)]), 'bad INTEGER length'],
      ['negative s', body(one, [0x02, 1, 0x80]), 'negative INTEGER'],
      ['non-minimal s', body(one, [0x02, 2, 0x00, 0x01]), 'non-minimal INTEGER'],
      ['s missing', body([0x02, 6, 1, 2, 3, 4, 5, 6]), 'expected INTEGER'],
      ['trailing byte inside the SEQUENCE', body(one, one, [0]), 'trailing bytes'],
      ['r = 0', body([0x02, 1, 0], one), 'scalar out of range'],
      ['s = 0', body(one, [0x02, 1, 0]), 'scalar out of range'],
      ['r = n', body(derInt(N), one), 'scalar out of range'],
      ['s = n', body(one, derInt(N)), 'scalar out of range']
    ])('refuses %s', (_label, bytes, why) => {
      refuses(() => P384Comb.decodeDerSignature(bytes), new RegExp(`^decodeDerSignature: ${why}$`))
    })

    it('accepts r = n - 1 and s = n - 1, the largest scalars', () => {
      expect(P384Comb.decodeDerSignature(body(derInt(N - 1n), derInt(N - 1n)))).toEqual({
        r: N - 1n,
        s: N - 1n
      })
    })

    it('refuses an array with an empty slot', () => {
      const sparse: number[] = []
      der.forEach((b, i) => {
        if (i !== 10) sparse[i] = b
      })
      expect(sparse).toHaveLength(der.length)
      refuses(() => P384Comb.decodeDerSignature(sparse), /^decodeDerSignature: not a byte array$/)
    })

    it.each([256, -1, 1.5, Number.NaN, '5' as unknown as number])(
      'refuses the array item %p, which is not a byte',
      item => {
        const damaged = [...der]
        damaged[10] = item
        refuses(
          () => P384Comb.decodeDerSignature(damaged),
          /^decodeDerSignature: not a byte array$/
        )
        refuses(
          () =>
            P384Comb.buildUnlock({
              preimage,
              derSig: damaged,
              pubkeyHex49: key,
              saltHex64: salt
            }),
          /^decodeDerSignature: not a byte array$/
        )
      }
    )
  })

  it('fullR refuses s = 0 mod n, handles a zero u2 and finds a cancelling sum', () => {
    refuses(() => P384Comb.fullR({ preimage, rSig: 5n, s: 0n, pubkeyHex49: key }), /s = 0/)
    refuses(() => P384Comb.fullR({ preimage, rSig: 5n, s: N, pubkeyHex49: key }), /s = 0/)
    // u2 = 0 for rSig = 0 and for rSig = n: R = u1 G = e G when s = 1.
    const e = digestOf(preimage)
    const eG = affine(ecMul(e, CURVE_G))[0]
    expect(P384Comb.fullR({ preimage, rSig: 0n, s: 1n, pubkeyHex49: key })).toBe(eG)
    expect(P384Comb.fullR({ preimage, rSig: N, s: 1n, pubkeyHex49: key })).toBe(eG)
    // Q = G: u1 G + u2 G is the point at infinity when r = -e, the same point when r = e.
    const g = '03' + h96(gx)
    expect(P384Comb.fullR({ preimage, rSig: N - e, s: 1n, pubkeyHex49: g })).toBeNull()
    const doubled = affine(ecMul(2n * e, CURVE_G))
    expect(P384Comb.fullR({ preimage, rSig: e, s: 1n, pubkeyHex49: g })).toBe(doubled[0])
  })

  it('buildUnlock refuses R at the point at infinity', () => {
    // d = -e / r makes u1 G + u2 Q = (e + r d) / s G = 0 for s = 1.
    const r = 5n
    const q = publicOf(md(-digestOf(preimage) * invMod(r, N), N))
    expect(P384Comb.fullR({ preimage, rSig: r, s: 1n, pubkeyHex49: q })).toBeNull()
    refuses(
      () =>
        P384Comb.buildUnlock({
          preimage,
          derSig: derOf(r, 1n),
          pubkeyHex49: q,
          saltHex64: salt
        }),
      /point at infinity/
    )
  })

  it('buildUnlock refuses a bad key, bad DER and a bad salt', () => {
    const a = { preimage, derSig: der, pubkeyHex49: key, saltHex64: salt }
    refuses(() => P384Comb.buildUnlock({ ...a, pubkeyHex49: '02' }), /^buildUnlock: /)
    refuses(() => P384Comb.buildUnlock({ ...a, derSig: der.slice(1) }), /^decodeDerSignature: /)
    refuses(() => P384Comb.buildUnlock({ ...a, saltHex64: 'ab' }), /salt must be 32 bytes/)
    expect(P384Comb.buildUnlock(a).toBinary()).toHaveLength(G0.expected.unlockLength)
    expect(P384Comb.buildUnlock({ ...a, pubkeyHex49: key.toUpperCase() }).toHex()).toBe(
      P384Comb.buildUnlock(a).toHex()
    )
  })

  describe('verifyVaultInput', () => {
    /** The golden lock and unlock with a transaction that has no input. */
    const args = lazy(() =>
      spendOf(
        new Transaction(1, [], [], 0),
        SAT0,
        P384Comb.buildLock({ commitments: G0.expected.commitments, saltHex64: salt }),
        P384Comb.buildUnlock({ preimage, derSig: der, pubkeyHex49: key, saltHex64: salt })
      )
    )

    it('refuses a missing input and a missing source', () => {
      refuses(() => P384Comb.verifyVaultInput(args()), /does not exist/)
      const bare = new Transaction(1, [{ sourceOutputIndex: 0 }], [], 0)
      refuses(
        () => P384Comb.verifyVaultInput({ ...args(), tx: bare }),
        /sourceTXID or sourceTransaction/
      )
    })

    it('throws the interpreter error when the transaction is not the signed one', () => {
      const other = new Transaction(
        1,
        [{ sourceTXID: '11'.repeat(32), sourceOutputIndex: 0 }],
        [],
        0
      )
      expect(interpreterFailure({ ...args(), tx: other }).position).toMatchObject(END_OF_SCRIPT)
    })

    it('throws the interpreter error for a script that fails', () => {
      const tx = spendTx(G0.transaction)
      const falseLock = spendOf(tx, SAT0, LockingScript.fromHex('00'), new UnlockingScript([]))
      const failure = interpreterFailure(falseLock)
      expect(failure.message).toMatch(/top stack element must be truthy after script evaluation/)
      expect(failure.position).toMatchObject(END_OF_SCRIPT)
    })

    it('refuses when the interpreter reports false', () => {
      const trueLock = LockingScript.fromHex('51')
      const src = new Transaction(1, [], [{ lockingScript: trueLock, satoshis: 10 }], 0)
      const tx = new Transaction(1, [{ sourceTransaction: src, sourceOutputIndex: 0 }], [], 0)
      const validate = jest.spyOn(Spend.prototype, 'validate').mockReturnValueOnce(false)
      try {
        refuses(
          () => P384Comb.verifyVaultInput(spendOf(tx, 10, trueLock, new UnlockingScript([]))),
          /^verifyVaultInput: script evaluated to false$/
        )
      } finally {
        validate.mockRestore()
      }
    })

    it('reads the source transaction id from a transaction object', () => {
      const trueLock = LockingScript.fromHex('51')
      const src = new Transaction(1, [], [{ lockingScript: trueLock, satoshis: 10 }], 0)
      const tx = new Transaction(1, [{ sourceTransaction: src, sourceOutputIndex: 0 }], [], 0)
      expect(P384Comb.verifyVaultInput(spendOf(tx, 10, trueLock, new UnlockingScript([])))).toBe(
        true
      )
    })
  })

  it('every refusal is a P384CombError with the code template-invalid', () => {
    const attempts: (() => unknown)[] = [
      () => P384Comb.P384C_LOCK_LEN(9),
      () => P384Comb.compressPubkey('zz'),
      () => P384Comb.le49(-1n),
      () => P384Comb.commitment(key, 'zz'),
      () => P384Comb.buildLock({ commitments: [], saltHex64: salt }),
      () => P384Comb.bakedCommitments(LockingScript.fromHex('51')),
      () => P384Comb.signerDigest([]),
      () => P384Comb.decodeDerSignature([]),
      () => P384Comb.fullR({ preimage, rSig: 1n, s: 0n, pubkeyHex49: key }),
      () => P384Comb.buildUnlock({ preimage: [], derSig: der, pubkeyHex49: key, saltHex64: salt })
    ]
    for (const run of attempts) refuses(run)
  })
})

describe('P384Comb: unlock and lock structure', () => {
  const unlock = UnlockingScript.fromHex(G0.expected.unlockHex as string)

  it('pushes r, T, s, sInv, preimage and salt, and nothing else', () => {
    expect(unlock.chunks).toHaveLength(6)
    expect(unlock.chunks.every(c => c.data !== undefined || (c.op >= 0x51 && c.op <= 0x60))).toBe(
      true
    )
    expect(unlock.chunks[1].op).toBe(0x4d)
    expect(unlock.chunks[4].op).toBe(0x4c)
    expect(unlock.chunks[5].data).toEqual(bytesOf(G0.saltHex64))
  })

  it('commits to the pushed bytes: the commitment hashes salt || T', () => {
    const table = unlock.chunks[1].data as number[]
    expect(hex(Hash.hash256([...bytesOf(G0.saltHex64), ...table]))).toBe(G0.expected.commitments[0])
  })

  it('is rebuilt byte for byte from its numbers and pushes', () => {
    const chunks = unlock.chunks.map(c => c.data as number[])
    const rebuilt = unlockOf({
      r: littleEndian(chunks[0]),
      table: chunks[1],
      s: littleEndian(chunks[2]),
      sInv: littleEndian(chunks[3]),
      preimage: chunks[4],
      salt: hex(chunks[5])
    })
    expect(rebuilt.toHex()).toBe(unlock.toHex())
  })
})

describe('P384Comb: the OP_PUSH_TX part is shared with R1Comb', () => {
  const pushTx = R1Comb.pushTxScript()
  const endsWith = (whole: number[], part: number[]): boolean =>
    hex(whole.slice(whole.length - part.length)) === hex(part)

  it('ends every P384C lock', () => {
    for (const g of V.golden) {
      const lock = P384Comb.buildLock({
        commitments: g.expected.commitments,
        saltHex64: g.saltHex64
      })
      expect(endsWith(lock.toBinary(), pushTx)).toBe(true)
    }
    expect(pushTx.length).toBeGreaterThan(300)
    expect(pushTx.at(-1)).toBe(0xac)
  })

  it('ends the R1Comb shared suffix', () => {
    expect(endsWith(R1Comb.sharedSuffix(), pushTx)).toBe(true)
  })

  it('is returned as a copy', () => {
    const copy = R1Comb.pushTxScript()
    copy[0] ^= 0xff
    expect(R1Comb.pushTxScript()).toEqual(pushTx)
    expect(Script.fromBinary(pushTx).toBinary()).toEqual(pushTx)
  })
})
