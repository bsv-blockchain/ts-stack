import { CID } from 'multiformats/cid'

export class EpicSizeError extends RangeError {}
export function checkSize(withinLimit: boolean) {
  if (!withinLimit) throw new EpicSizeError('EPIC body exceeds size limit')
}
export class EpicFloat {
  constructor(readonly value: number) {
    if (!Number.isFinite(value)) throw new Error('EPIC requires a finite binary64')
  }
}
export type EpicValue =
  null | boolean | number | bigint | string | Uint8Array | EpicFloat | CID | EpicValue[] | EpicMap
export interface EpicMap {
  [key: string]: EpicValue
}
export const MAX_BODY = 16_000_000
const typedArrayPrototype: Uint8Array = Object.getPrototypeOf(Uint8Array.prototype)
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
export function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason)
}
export function isMap(value: unknown): value is EpicMap {
  return (
    value != null &&
    typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  )
}
export function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]
  return a.length - b.length
}
export function concat(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}
function wellFormedText(text: string): boolean {
  for (const scalar of text) {
    const point = scalar.codePointAt(0)!
    if (point >= 0xd800 && point <= 0xdfff) return false
  }
  return true
}
const widths = [1, 2, 4, 8]
const minima = [24n, 256n, 65536n, 4294967296n]
function head(major: number, arg: bigint): Uint8Array {
  check(arg >= 0n && arg <= 0xffffffffffffffffn, 'integer outside DAG-CBOR range')
  if (arg < 24n) return Uint8Array.of(major * 32 + Number(arg))
  const n = [255n, 65535n, 4294967295n, 0xffffffffffffffffn].findIndex(max => arg <= max)
  const out = new Uint8Array(1 + widths[n])
  out[0] = major * 32 + 24 + n
  for (let i = out.length - 1; i > 0; i--) {
    out[i] = Number(arg & 255n)
    arg >>= 8n
  }
  return out
}
function encodeNumber(value: EpicFloat | bigint | number): Uint8Array {
  if (value instanceof EpicFloat || (typeof value === 'number' && !Number.isInteger(value))) {
    const number = value instanceof EpicFloat ? value.value : value
    check(Number.isFinite(number), 'nonfinite float')
    const result = new Uint8Array(9)
    result[0] = 251
    new DataView(result.buffer).setFloat64(1, number)
    return result
  }
  check(typeof value === 'bigint' || Number.isSafeInteger(value), 'unsafe integer')
  const n = BigInt(value)
  return n < 0n ? head(1, -1n - n) : head(0, n)
}
export function encodeCanonical(value: EpicValue, limit = MAX_BODY): Uint8Array {
  check(limit <= MAX_BODY, 'invalid wire size limit')
  return encodeLocalCanonical(value, limit)
}
/** Recovery journal framing may enclose a complete wire artifact. Never use for wire frames. */
export function encodeLocalCanonical(value: EpicValue, limit = 33_000_000): Uint8Array {
  check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 33_000_000, 'invalid size limit')
  // Grow geometrically without allocating one object per serialized byte.
  let out = new Uint8Array(Math.min(256, limit)),
    used = 0
  function emit(bytes: Uint8Array) {
    const end = used + bytes.length
    checkSize(end <= limit)
    if (end > out.length) {
      const larger = new Uint8Array(Math.min(limit, Math.max(end, out.length * 2)))
      larger.set(out)
      out = larger
    }
    out.set(bytes, used)
    used = end
  }
  function write(v: EpicValue, depth: number) {
    check(depth <= 64, 'DAG-CBOR depth')
    if (v === null || typeof v === 'boolean') {
      emit(Uint8Array.of(v === null ? 246 : 244 + Number(v)))
      return
    }
    if (v instanceof EpicFloat || typeof v === 'bigint' || typeof v === 'number') {
      emit(encodeNumber(v))
      return
    }
    if (typeof v === 'string') {
      check(v.length <= limit && wellFormedText(v), 'invalid DAG-CBOR string')
      const b = encoder.encode(v)
      emit(head(3, BigInt(b.length)))
      emit(b)
      return
    }
    if (v instanceof Uint8Array) {
      emit(head(2, BigInt(v.length)))
      emit(v)
      return
    }
    if (Array.isArray(v)) {
      emit(head(4, BigInt(v.length)))
      for (const e of v) write(e, depth + 1)
      return
    }
    if (v instanceof CID) {
      emit(head(6, 42n))
      write(concat(Uint8Array.of(0), v.bytes), depth + 1)
      return
    }
    check(isMap(v), 'unsupported DAG-CBOR value')
    const keys = Object.keys(v)
      .map(k => ({ k, b: encoder.encode(k) }))
      .sort((a, b) => a.b.length - b.b.length || compare(a.b, b.b))
    emit(head(5, BigInt(keys.length)))
    for (const { k } of keys) {
      write(k, depth + 1)
      write(v[k], depth + 1)
    }
  }
  write(value, 0)
  return out.slice(0, used)
}
export function decodeCanonical(raw: Uint8Array, limit = MAX_BODY): EpicValue {
  check(limit <= MAX_BODY, 'invalid wire size limit')
  return decodeLocalCanonical(raw, limit)
}
// Read native view metadata without invoking a subclass's accessors. This also
// accepts genuine Uint8Array views from another realm and Node Buffer slices.
function frameView(input: Uint8Array, limit: number): Uint8Array {
  check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 33_000_000, 'invalid size limit')
  check(
    ArrayBuffer.isView(input) &&
      Reflect.get(typedArrayPrototype, Symbol.toStringTag, input) === 'Uint8Array',
    'DAG-CBOR frame must be a byte array'
  )
  const size: number = Reflect.get(typedArrayPrototype, 'byteLength', input)
  check(size > 0, 'invalid DAG-CBOR size')
  checkSize(size <= limit)
  const buffer: ArrayBufferLike = Reflect.get(typedArrayPrototype, 'buffer', input)
  const start: number = Reflect.get(typedArrayPrototype, 'byteOffset', input)
  const bytes = new Uint8Array(buffer, start, size)
  // A local ArrayBuffer cannot change while this synchronous decoder runs.
  // Snapshot shared or foreign storage so every read sees the same frame.
  return buffer instanceof ArrayBuffer ? bytes : bytes.slice()
}

export function decodeLocalCanonical(input: Uint8Array, limit = 33_000_000): EpicValue {
  const raw = frameView(input, limit)
  const size = raw.byteLength
  let offset = 0
  function take(n: number) {
    check(n <= size - offset, 'truncated DAG-CBOR')
    const start = offset
    offset += n
    return raw.subarray(start, offset)
  }
  function* entries(count: number, depth: number): Generator<[string, EpicValue]> {
    let previous: Uint8Array | undefined
    for (let i = 0; i < count; i++) {
      const start = offset
      check(raw[offset] >>> 5 === 3, 'non-text key')
      const key = item(depth + 1)
      check(typeof key === 'string', 'invalid key')
      const current = raw.subarray(start, offset)
      check(
        !previous ||
          current.length > previous.length ||
          (current.length === previous.length && compare(previous, current) < 0),
        'unordered or duplicate key'
      )
      previous = current
      yield [key, item(depth + 1)]
    }
  }
  function simple(info: number): EpicValue {
    if (info === 20) return false
    if (info === 21) return true
    if (info === 22) return null
    check(info === 27, 'invalid DAG-CBOR simple value')
    const field = take(8)
    return new EpicFloat(new DataView(field.buffer, field.byteOffset, 8).getFloat64(0))
  }
  function argument(info: number): bigint {
    if (info < 24) return BigInt(info)
    check(info < 28, 'invalid DAG-CBOR argument')
    let n = 0n
    for (const byte of take(widths[info - 24])) n = (n << 8n) | BigInt(byte)
    check(n >= minima[info - 24], 'nonminimal CBOR argument')
    return n
  }
  function item(depth: number): EpicValue {
    check(depth <= 64, 'DAG-CBOR depth')
    const first = take(1)[0],
      type = first >>> 5,
      info = first & 31
    if (type === 7) return simple(info)
    const n = argument(info)
    if (type <= 1) {
      const v = type === 0 ? n : -1n - n
      return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(v)
        : v
    }
    if (type === 6) {
      check(n === 42n, 'unsupported CBOR tag')
      const link = item(depth + 1)
      check(link instanceof Uint8Array && link.length > 1 && link[0] === 0, 'invalid CID')
      return CID.decode(link.subarray(1))
    }
    check(n <= BigInt(size - offset), 'declared length exceeds remaining buffer')
    const count = Number(n)
    if (type === 2) return take(count).slice()
    if (type === 3) return decoder.decode(take(count))
    if (type === 4) {
      const arr: EpicValue[] = []
      for (let i = 0; i < count; i++) arr.push(item(depth + 1))
      return arr
    }
    check(count <= Math.floor((size - offset) / 2), 'declared map exceeds remaining buffer')
    // fromEntries creates own data properties, including for "__proto__".
    return Object.setPrototypeOf(Object.fromEntries(entries(count, depth)), null) as EpicMap
  }
  const result = item(0)
  check(offset === size, 'trailing DAG-CBOR bytes')
  return result
}
