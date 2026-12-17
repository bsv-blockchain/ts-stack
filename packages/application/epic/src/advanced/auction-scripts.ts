import { type TransactionOutput } from '@bsv/sdk'
import { decodePayload } from '../core/index.js'
import { authenticator } from './authenticator.js'
import {
  MAX_COLOR,
  MAX_MONEY,
  URI,
  FINAL,
  bytes,
  compact,
  decimal,
  empty,
  fields,
  hex,
  le,
  numberPush,
  op,
  output,
  p2pkh,
  push,
  requireValue,
  size,
  tokenPrefix,
  type Bytes
} from './bitcoin.js'

export interface AuctionTerms {
  asset: string
  amount: bigint
  reserve: bigint
  tick: bigint
  height: number
  seller: Bytes
  fee: number
}
export function auctionTerms(payload: Bytes): AuctionTerms {
  requireValue(payload.length <= 32768, 'Oversized auction')
  const { p } = decodePayload(payload)
  fields(p, 'profile asset amount reserve tick closeHeight sellerPKH closeFee')
  requireValue(
    p.profile === URI + 'auction' &&
      typeof p.asset === 'string' &&
      p.asset.length === 66 &&
      /^[0-9a-f]{64}_0$/.test(p.asset),
    'Invalid auction asset'
  )
  requireValue(
    typeof p.closeHeight === 'number' &&
      Number.isInteger(p.closeHeight) &&
      p.closeHeight >= 2 &&
      p.closeHeight < 500000000,
    'Invalid maturity height'
  )
  const fee = decimal(p.closeFee, (MAX_MONEY - 3n) / 2n)
  return {
    asset: p.asset,
    amount: decimal(p.amount, MAX_COLOR),
    reserve: decimal(p.reserve, MAX_MONEY - fee),
    tick: decimal(p.tick, MAX_MONEY),
    height: p.closeHeight,
    seller: size(p.sellerPKH, 20),
    fee: Number(fee)
  }
}
type Expr = number | bigint | string | Bytes | [string, ...Expr[]]
/** Emit postfix Script expressions. Symbolic names are positions in the preserved unlocking stack. */
function compile(x: Expr, args: string[], depth = 0): Bytes {
  if (typeof x === 'number' || typeof x === 'bigint') return numberPush(x)
  if (x instanceof Uint8Array) return push(x)
  if (typeof x === 'string') {
    requireValue(args.includes(x), 'Unknown covenant slot')
    return bytes(numberPush(args.length - 1 - args.indexOf(x) + depth), op('PICK'))
  }
  const [operator, ...argsToOp] = x
  if (operator === 'CHOOSE')
    return bytes(
      compile(argsToOp[0], args, depth),
      op('IF'),
      compile(argsToOp[1], args, depth),
      op('ELSE'),
      compile(argsToOp[2], args, depth),
      op('ENDIF')
    )
  return bytes(...argsToOp.map((arg, i) => compile(arg, args, depth + i)), op(operator))
}
const cut = (x: Expr, p: Expr, s: Expr): Expr => ['SPLIT DROP', ['SPLIT NIP', x, p], s]
const cat = (first: Expr, ...rest: Expr[]): Expr =>
  rest.reduce<Expr>((a, b) => ['CAT', a, b], first)
const num = (x: Expr): Expr => ['BIN2NUM', cat(x, Uint8Array.of(0))]
const width = (x: Expr, n: number): Expr => ['NUM2BIN', x, n]
const byte = (x: Expr): Expr => cut(width(x, 2), 0, 1)
const length = (x: Expr): Expr => ['SIZE NIP', x]
const eq = (x: Expr, y: Expr): Expr => ['EQUAL', x, y]
const checks = (a: string[], ...tests: Expr[]): Bytes =>
  bytes(...tests.map(x => bytes(compile(x, a), op('VERIFY'))))
const depth = (n: number) => bytes(op('DEPTH'), numberPush(n), op('NUMEQUALVERIFY'))
const finish = (n: number) => op('2DROP '.repeat(Math.floor(n / 2)) + (n % 2 ? 'DROP ' : '') + '1')
const V1 = le(1, 4),
  ZERO = le(0, 4),
  TWO = le(2, 4),
  SAT = le(1, 8)
const getPoint = (): Expr => cut('pre', 68, 36)
const end = (n: number, len: number): Expr => cut('pre', ['SUB', length('pre'), n], len)
function checkPre(a: string[], seq = FINAL, time = 0): Bytes {
  return bytes(
    compile('pre', a),
    authenticator(),
    checks(
      a,
      eq(cut('pre', 0, 4), V1),
      eq(cut('pre', 4, 32), ['HASH256', 'outs']),
      eq(end(44, 4), le(seq, 4)),
      eq(end(8, 8), bytes(le(time, 4), le(65, 4)))
    )
  )
}
function pkhOut(price: Expr, pkh: Expr): Expr {
  return cat(price, hex('1976a914'), pkh, hex('88ac'))
}
function lotOut(t: AuctionTerms, pkh: Expr): Expr {
  const prefix = tokenPrefix(t.asset, t.amount)
  return cat(bytes(SAT, compact(prefix.length + 25), prefix, hex('76a914')), pkh, hex('88ac'))
}
export function auctionPot(): Bytes {
  const a = ['outs', 'pre'],
    mine = getPoint(),
    root = cut(mine, 0, 32)
  return bytes(
    depth(2),
    checkPre(a),
    checks(a, eq(cut('outs', 0, 72), cat(root, V1, root, TWO)), eq(cut('outs', 36, 36), mine), [
      'LESSTHANOREQUAL',
      length('outs'),
      180
    ]),
    finish(2)
  )
}
const fundingPrefix = () =>
  bytes(
    op('DEPTH 2 NUMEQUALVERIFY SIZE'),
    numberPush(33),
    op('NUMEQUALVERIFY OVER SIZE NIP'),
    numberPush(73),
    op('LESSTHANOREQUAL VERIFY OVER SIZE 1SUB SPLIT NIP'),
    push(Uint8Array.of(65)),
    op('EQUALVERIFY')
  )
export function auctionFunding(pkh: Bytes): Bytes {
  return bytes(fundingPrefix(), p2pkh(pkh))
}
function depositTxid(): Expr {
  const script = cat(bytes(fundingPrefix(), hex('76a914')), 'fk', hex('88ac'))
  return [
    'HASH256',
    cat(
      bytes(V1, [1]),
      'fo',
      byte(length('fs')),
      'fs',
      bytes(le(FINAL, 4), [1]),
      'fv',
      compact(auctionFunding(new Uint8Array(20)).length),
      script,
      ZERO
    )
  ]
}
export function auctionPermit(root: Bytes): Bytes {
  const a = ['outs', 'pre']
  return bytes(
    depth(2),
    checkPre(a),
    checks(
      a,
      eq(cut('outs', 72, 36), cat(size(root, 32), ZERO)),
      eq(cut('outs', 108, 36), getPoint())
    ),
    finish(2)
  )
}
function gate(t: AuctionTerms): Bytes {
  const a = ['outs', 'pre'],
    sentinel = Uint8Array.from({ length: 32 }, (_, i) => i),
    template = auctionPermit(sentinel)
  const pos = template.findIndex((_, i) => sentinel.every((v, j) => template[i + j] === v))
  requireValue(pos >= 0, 'Missing root slot')
  const raw = cat(
    bytes(SAT, compact(template.length), template.slice(0, pos)),
    cut(getPoint(), 0, 32),
    template.slice(pos + 32)
  )
  return bytes(
    depth(2),
    checkPre(a, FINAL - 1, t.height - 1),
    checks(a, eq('outs', getPoint()), eq(cut('outs', 32, 4), le(3, 4))),
    checks(a, eq(['HASH256', raw], end(40, 32))),
    finish(2)
  )
}
function marker(payload: Bytes): Bytes {
  const prefix = bytes(
    push(payload),
    op('DROP DUP'),
    authenticator(),
    op('OVER'),
    numberPush(32),
    op('SPLIT NIP'),
    numberPush(4),
    op('SPLIT DROP'),
    push(V1),
    op('EQUALVERIFY DUP'),
    numberPush(4),
    op('SPLIT NIP'),
    numberPush(32),
    op('SPLIT DROP 2 PICK HASH256 EQUALVERIFY DUP'),
    numberPush(68),
    op('SPLIT NIP'),
    numberPush(36),
    op('SPLIT DROP 2 PICK'),
    numberPush(72),
    op('SPLIT NIP'),
    numberPush(36),
    op('SPLIT DROP OVER EQUALVERIFY'),
    numberPush(32),
    op('SPLIT'),
    push(ZERO),
    op('EQUALVERIFY NIP SWAP'),
    numberPush(32),
    op('SPLIT DROP')
  )
  const edge = bytes(
    op('2DUP EQUAL NOT IF ROT SIZE'),
    numberPush(12288),
    op('LESSTHANOREQUAL VERIFY DUP HASH256 ROT EQUALVERIFY'),
    numberPush(5),
    op('SPLIT SWAP'),
    push(bytes(V1, [3])),
    op('EQUALVERIFY'),
    numberPush(32),
    op('SPLIT'),
    numberPush(4),
    op('SPLIT DROP'),
    push(V1),
    op('EQUALVERIFY ENDIF')
  )
  return bytes(
    prefix,
    ...Array.from({ length: 32 }, () => edge),
    op('EQUALVERIFY DEPTH 0 NUMEQUAL')
  )
}
export function auctionState(t: AuctionTerms, metadata: Bytes): Bytes {
  const token = tokenPrefix(t.asset, t.amount),
    start = token.length + 4,
    offset = 107
  const a = ['outs', 'bid', 'lot', 'refund', 'fo', 'fs', 'fk', 'fv', 'change', 'pre', 'mode']
  const prev = getPoint(),
    parent = cut(prev, 0, 32),
    current = cut('pre', offset + start, 81)
  const round = num(cut(current, 0, 1)),
    high = num(cut(current, 1, 8)),
    oldLot = cut(current, 9, 20),
    oldRefund = cut(current, 29, 20),
    price = num('bid')
  const root: Expr = ['CHOOSE', round, cut(current, 49, 32), parent]
  const next = cat(byte(['ADD', round, 1]), 'bid', 'lot', 'refund', root)
  const pot = auctionPot(),
    potOut = cat(width(['ADD', price, t.fee], 8), bytes(compact(pot.length), pot))
  const fixed = checks(
    a,
    eq(cut('outs', 0, 72), cat(parent, V1, parent, TWO)),
    eq(cut('outs', 0, 36), prev),
    eq(end(52, 8), SAT)
  )
  const raise = checks(
    a,
    eq(length('outs'), 108),
    eq(cut('outs', 72, 36), cat(depositTxid(), ZERO)),
    eq(length('bid'), 8),
    eq(length('lot'), 20),
    eq(length('refund'), 20),
    eq(length('fo'), 36),
    ['LESSTHANOREQUAL', length('fs'), 252],
    eq(length('fk'), 20),
    eq(length('fv'), 8),
    eq(length('change'), 8),
    ['LESSTHAN', round, 32],
    ['GREATERTHAN', price, high],
    ['GREATERTHANOREQUAL', price, t.reserve],
    ['LESSTHANOREQUAL', price, MAX_MONEY - BigInt(t.fee)],
    eq(['MOD', ['SUB', price, t.reserve], t.tick], 0)
  )
  const close = checks(
    a,
    ['GREATERTHANOREQUAL', length('outs'), 144],
    ['LESSTHANOREQUAL', length('outs'), 180],
    eq(['MOD', length('outs'), 36], 0),
    eq(cut('outs', 72, 36), cat(root, ZERO)),
    ...['bid', 'lot', 'refund', 'fs', 'fk', 'fv', 'change'].map(n => eq(n, empty)),
    ['LESSTHANOREQUAL', length('fo'), 12000],
    eq(cut('fo', 0, 41), cat(bytes(V1, [1]), cut('outs', 72, 32), le(3, 4))),
    eq(cut('outs', 108, 36), cat(['HASH256', 'fo'], ZERO))
  )
  const refund = bytes(
    compile(round, a),
    op('IF'),
    compile(pkhOut(width(high, 8), oldRefund), a),
    op('ELSE'),
    push(hex('000000000000000002006a')),
    op('ENDIF')
  )
  const award = bytes(
    compile(round, a),
    op('IF'),
    compile(cat(lotOut(t, oldLot), pkhOut(width(high, 8), t.seller)), a),
    op('ELSE'),
    compile(lotOut(t, t.seller), a),
    op('ENDIF')
  )
  const verified = bytes(op('HASH256'), compile(end(40, 32), a, 1), op('EQUALVERIFY'))
  const prefix = bytes(token, op('0 DROP'), push(size(metadata, 81)), op('DROP'))
  let len = 4000
  for (let pass = 0; pass < 5; pass++) {
    const nextScript = cat(
      cut('pre', offset, start),
      next,
      cut('pre', offset + start + 81, len - start - 81)
    )
    const outputs = cat(bytes(SAT, compact(len)), nextScript, potOut)
    const replaced = bytes(
      refund,
      compile(outputs, a, 1),
      op('CAT'),
      compile(num('change'), a, 1),
      op('IF'),
      compile(pkhOut('change', 'fk'), a, 1),
      op('CAT ENDIF')
    )
    const script = bytes(
      prefix,
      depth(a.length),
      checkPre(a),
      fixed,
      compile('mode', a),
      op('IF'),
      checks(a, eq('mode', 1)),
      raise,
      replaced,
      verified,
      op('ELSE'),
      checks(a, eq('mode', 0)),
      close,
      award,
      verified,
      op('ENDIF'),
      finish(a.length)
    )
    if (script.length === len) return script
    len = script.length
  }
  throw new Error('Auction script length failed to stabilize')
}
export function auctionOutputs(payload: Bytes): TransactionOutput[] {
  const t = auctionTerms(payload)
  return [
    output(1, marker(payload)),
    output(1, auctionState(t, new Uint8Array(81))),
    output(t.fee, auctionPot()),
    output(t.fee + 1, gate(t))
  ]
}
