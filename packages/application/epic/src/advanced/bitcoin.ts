import {
  BigNumber,
  ECDSA,
  Hash,
  LockingScript,
  Spend,
  OP,
  PublicKey,
  Transaction,
  TransactionSignature,
  UnlockingScript,
  Utils,
  type TransactionInput,
  type TransactionOutput
} from '@bsv/sdk'
import { decodePayload, payloadDigest } from '../core/index.js'

export type Bytes = Uint8Array
export const MAX_MONEY = 2100000000000000n
export const MAX_COLOR = (1n << 64n) - 1n
export const FINAL = 0xffffffff
export const URI = 'https://brc.dev/epic/v1/'
export const empty = new Uint8Array()
export function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}
export function bytes(...parts: ArrayLike<number>[]): Bytes {
  return join(parts)
}
export function join(parts: ArrayLike<number>[]): Bytes {
  const out = new Uint8Array(parts.reduce((len, p) => len + p.length, 0))
  let pos = 0
  for (const part of parts) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}
export function hex(s: string): Bytes {
  return Uint8Array.from(Utils.toArray(s, 'hex'))
}
export function hexOf(raw: ArrayLike<number>): string {
  return Utils.toHex(Array.from(raw))
}
export function same(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
export function size(v: unknown, n: number): Bytes {
  requireValue(v instanceof Uint8Array && v.length === n, 'Invalid byte field length')
  return v
}
export function key(v: unknown): Bytes {
  const k = size(v, 33)
  requireValue(
    (k[0] === 2 || k[0] === 3) && PublicKey.fromString(hexOf(k)).validate(),
    'Invalid compressed key'
  )
  return k
}
export function decimal(v: unknown, max: bigint): bigint {
  requireValue(
    typeof v === 'string' && /^[1-9]\d{0,19}/.exec(v)?.[0] === v && BigInt(v) <= max,
    'Invalid decimal amount'
  )
  return BigInt(v)
}
export function fields(value: object, names: string): void {
  const expected = names.split(' ')
  requireValue(
    Object.keys(value).length === expected.length && expected.every(n => Object.hasOwn(value, n)),
    'Unexpected required fields'
  )
}
export function le(value: number | bigint, length: number): Bytes {
  let v = BigInt(value)
  requireValue(v >= 0n && v < 1n << BigInt(8 * length), 'Unsigned integer overflow')
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    out[i] = Number(v & 255n)
    v >>= 8n
  }
  return out
}
export function uint(value: Bytes): bigint {
  return value.reduceRight((a, b) => (a << 8n) + BigInt(b), 0n)
}
export function compact(n: number): Bytes {
  requireValue(Number.isSafeInteger(n) && n >= 0, 'Invalid CompactSize')
  if (n < 253) return Uint8Array.of(n)
  if (n <= 65535) return bytes([253], le(n, 2))
  if (n <= FINAL) return bytes([254], le(n, 4))
  return bytes([255], le(n, 8))
}
export function op(names: string): Bytes {
  return Uint8Array.from(
    names
      .trim()
      .split(/\s+/)
      .map(n => {
        const opcode = (OP as Record<string, number | string>)['OP_' + n]
        requireValue(typeof opcode === 'number', 'Unknown opcode ' + n)
        return opcode
      })
  )
}
export function push(data: Bytes): Bytes {
  const n = data.length
  if (n === 0) return Uint8Array.of(0)
  if (n === 1 && data[0] >= 1 && data[0] <= 16) return Uint8Array.of(0x50 + data[0])
  if (n === 1 && data[0] === 129) return Uint8Array.of(0x4f)
  if (n < 76) return bytes([n], data)
  if (n <= 255) return bytes([76, n], data)
  if (n <= 65535) return bytes([77], le(n, 2), data)
  return bytes([78], le(n, 4), data)
}
export function scriptNumber(value: bigint | number): Bytes {
  let n = BigInt(value)
  requireValue(n >= 0n, 'Negative integer')
  const data: number[] = []
  while (n) {
    data.push(Number(n & 255n))
    n >>= 8n
  }
  if (((data.at(-1) ?? 0) & 128) !== 0) data.push(0)
  return Uint8Array.from(data)
}
export function numberPush(n: bigint | number): Bytes {
  return push(scriptNumber(n))
}
export function lock(raw: Bytes): LockingScript {
  return LockingScript.fromBinary(raw)
}
export function witness(...items: Bytes[]): UnlockingScript {
  return UnlockingScript.fromBinary(bytes(...items.map(push)))
}
export function p2pkh(pkh: Bytes): Bytes {
  return bytes(hex('76a914'), size(pkh, 20), hex('88ac'))
}
export function hash160(k: Bytes): Bytes {
  return Uint8Array.from(Hash.hash160(Array.from(k)))
}
export function hash256(k: Bytes): Bytes {
  return Uint8Array.from(Hash.hash256(Array.from(k)))
}
export function output(satoshis: number, raw: Bytes): TransactionOutput {
  requireValue(
    Number.isSafeInteger(satoshis) && satoshis >= 0 && BigInt(satoshis) <= MAX_MONEY,
    'Invalid satoshis'
  )
  return { satoshis, lockingScript: lock(raw) }
}
export function outputBytes(o: TransactionOutput): Bytes {
  requireValue(
    typeof o.satoshis === 'number' &&
      Number.isSafeInteger(o.satoshis) &&
      o.satoshis >= 0 &&
      BigInt(o.satoshis) <= MAX_MONEY,
    'Unresolved or invalid output amount'
  )
  const s = Uint8Array.from(o.lockingScript.toBinary())
  return bytes(le(o.satoshis, 8), compact(s.length), s)
}
export function sourceID(i: TransactionInput): string {
  const id = i.sourceTXID ?? i.sourceTransaction?.id('hex')
  requireValue(
    typeof id === 'string' &&
      id.length === 64 &&
      /^[a-f0-9]{64}$/.test(id) &&
      (!i.sourceTransaction || id === i.sourceTransaction.id('hex')),
    'Source transaction mismatch'
  )
  return id
}
export function outpoint(i: TransactionInput): Bytes {
  return bytes(hex(sourceID(i)).reverse(), le(i.sourceOutputIndex, 4))
}
export function input(parent: Transaction, index: number, sequence = FINAL): TransactionInput {
  requireValue(!!parent.outputs[index], 'Missing source output')
  return {
    sourceTransaction: parent,
    sourceTXID: parent.id('hex'),
    sourceOutputIndex: index,
    sequence,
    unlockingScript: new UnlockingScript()
  }
}
export function source(i: TransactionInput): TransactionOutput {
  sourceID(i)
  const prev = i.sourceTransaction?.outputs[i.sourceOutputIndex]
  requireValue(prev?.satoshis !== undefined, 'Attach the exact source transaction')
  return prev
}
export function preimage(tx: Transaction, n: number, script?: Bytes, scope = 0x41): Bytes {
  const current = tx.inputs[n],
    prev = source(current)
  return TransactionSignature.formatBip143({
    sourceTXID: sourceID(current),
    sourceOutputIndex: current.sourceOutputIndex,
    sourceSatoshis: prev.satoshis!,
    transactionVersion: tx.version,
    otherInputs: [],
    allInputs: tx.inputs,
    outputs: tx.outputs,
    inputIndex: n,
    subscript: script ? lock(script) : prev.lockingScript,
    inputSequence: current.sequence ?? FINAL,
    lockTime: tx.lockTime,
    scope
  })
}
export function checkSignature(
  signature: Bytes,
  publicKey: Bytes,
  digest: Bytes,
  scope: number
): void {
  requireValue(
    signature.length >= 9 && signature.length <= 73 && signature.at(-1) === scope,
    'Signature scope or size'
  )
  const sig = TransactionSignature.fromChecksigFormat(Array.from(signature))
  requireValue(
    sig.hasLowS() &&
      same(sig.toChecksigFormat(), signature) &&
      ECDSA.verify(
        new BigNumber(Array.from(digest)),
        sig,
        PublicKey.fromString(hexOf(key(publicKey)))
      ),
    'Invalid transaction signature'
  )
}
export function uniqueInputs(tx: Transaction): void {
  requireValue(
    new Set(tx.inputs.map(i => hexOf(outpoint(i)))).size === tx.inputs.length,
    'Duplicate input'
  )
}
export function markerPayload(tx: Transaction, digest: Bytes): Bytes {
  const o = tx.outputs[0]
  requireValue(o?.satoshis === 1, 'Invalid marker amount')
  const data = o.lockingScript.chunks[0]?.data
  requireValue(data && data.length <= 8000000, 'Missing payload')
  const payload = Uint8Array.from(data)
  requireValue(same(payloadDigest(payload), size(digest, 20)), 'EPIC digest mismatch')
  const { c } = decodePayload(payload)
  requireValue(
    tx.inputs.some(i => same(c, outpoint(i))),
    'Unconsumed registration reference'
  )
  return payload
}
export function tokenPrefix(asset: string, amount: bigint): Bytes {
  requireValue(
    asset.length === 66 && /^[0-9a-f]{64}_0$/.test(asset) && amount > 0n && amount <= MAX_COLOR,
    'Invalid token'
  )
  return bytes(push(hex(asset.slice(0, 64)).reverse()), numberPush(amount), op('2DROP'))
}

export function verifyInput(tx: Transaction, n: number): void {
  const i = tx.inputs[n],
    o = source(i)
  requireValue(i.unlockingScript, 'Missing unlocking script')
  const spend = new Spend({
    sourceTXID: sourceID(i),
    sourceOutputIndex: i.sourceOutputIndex,
    sourceSatoshis: o.satoshis!,
    lockingScript: o.lockingScript,
    transactionVersion: tx.version,
    otherInputs: [],
    allInputs: tx.inputs,
    outputs: tx.outputs,
    unlockingScript: i.unlockingScript,
    inputSequence: i.sequence ?? 0xffffffff,
    inputIndex: n,
    lockTime: tx.lockTime
  })
  requireValue(spend.validate(), 'Invalid unlocking script')
}
