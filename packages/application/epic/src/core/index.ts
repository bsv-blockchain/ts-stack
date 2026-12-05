import { authenticateProductionScope } from './signed-register.js'
import { Hash, Utils, type Transaction } from '@bsv/sdk'
import {
  check,
  compare,
  concat,
  decodeCanonical,
  encodeCanonical,
  isMap,
  type EpicMap
} from './cbor.js'
export * from './cbor.js'
export const MAX_PAYLOAD = 8_000_000
export const PROFILE_BASE = 'https://brc.dev/epic/v1/'
export type EpicScheme = 'epic' | 'epic-unsafe'
export interface EpicPayload extends EpicMap {
  c: Uint8Array
  p: EpicMap
}
export interface Registration {
  payload: EpicPayload
  bytes: Uint8Array
  digest: Uint8Array
  suffix: Uint8Array
}
export function outpoint(txid: string, vout: number): Uint8Array {
  check(
    /^[0-9a-f]{64}$/.test(txid) && Number.isInteger(vout) && vout >= 0 && vout <= 0xffffffff,
    'invalid outpoint'
  )
  const result = new Uint8Array(36)
  result.set(Utils.toArray(txid, 'hex').reverse())
  new DataView(result.buffer).setUint32(32, vout, true)
  return result
}
export function profileUri(value: unknown): asserts value is string {
  check(
    typeof value === 'string' &&
      value.startsWith('https://') &&
      !/[\s\\]/u.test(value) &&
      new URL(value).hostname.length > 0,
    'invalid profile identifier'
  )
}
export function choices(p: EpicMap): EpicMap[] {
  if (!Array.isArray(p.profile)) {
    profileUri(p.profile)
    return [p]
  }
  const uris = p.profile,
    options = p.options
  check(
    Object.keys(p).length === 2 &&
      uris.length >= 2 &&
      uris.length <= 16 &&
      new Set(uris).size === uris.length &&
      Array.isArray(options) &&
      options.length === uris.length,
    'invalid profile alternatives'
  )
  return uris.map((uri, i) => {
    profileUri(uri)
    const opt = options[i]
    check(isMap(opt) && !('profile' in opt), 'invalid alternative')
    return { ...opt, profile: uri }
  })
}
export function decodePayload(raw: Uint8Array): EpicPayload {
  const p = decodeCanonical(raw, MAX_PAYLOAD)
  check(
    isMap(p) &&
      Object.keys(p).every(k => ['c', 'p', 'i', 'e'].includes(k)) &&
      isMap(p.p) &&
      p.c instanceof Uint8Array &&
      p.c.length === 36,
    'invalid registration map'
  )
  if ('e' in p)
    check(p.e instanceof Uint8Array && p.e.length >= 1 && p.e.length <= 49, 'invalid nonce')
  if ('i' in p) {
    check(isMap(p.i), 'invalid optional fields')
    for (const [k, n] of [
      ['label', 120],
      ['memo', 500]
    ] as const) {
      const s = p.i[k]
      if (s !== undefined)
        check(
          typeof s === 'string' && new TextEncoder().encode(s).length <= n,
          'invalid optional text'
        )
    }
  }
  choices(p.p)
  return p as EpicPayload
}
export function payloadDigest(bytes: Uint8Array): Uint8Array {
  return Uint8Array.from(Hash.ripemd160(Array.from(bytes)))
}
export function trimDigest(digest: Uint8Array): Uint8Array {
  check(digest.length === 20, 'invalid digest')
  let n = digest.length
  while (n > 0 && digest[n - 1] === 0) n--
  check(n > 0, 'empty code')
  return digest.subarray(0, n)
}
export function encodeCode(digest: Uint8Array, scheme: EpicScheme): string {
  check(scheme === 'epic' || scheme === 'epic-unsafe', 'invalid EPIC scheme')
  return scheme + ':' + Utils.toBase58(Array.from(trimDigest(digest)))
}
const tag = Uint8Array.of(69, 80, 73, 67)
export function encodeBinary(digest: Uint8Array, scheme: EpicScheme): Uint8Array {
  check(scheme === 'epic', 'binary QR requires certified scheme')
  return concat(tag, trimDigest(digest))
}
export function decodeCode(input: string | Uint8Array): { scheme: EpicScheme; digest: Uint8Array } {
  let scheme: EpicScheme = 'epic',
    body: Uint8Array
  if (typeof input === 'string') {
    const separator = input.indexOf(':')
    const prefix = input.slice(0, separator).toLowerCase()
    const digits = input.slice(separator + 1)
    check(separator > 0 && (prefix === 'epic' || prefix === 'epic-unsafe'), 'invalid EPIC URI')
    check(
      digits.length > 0 && digits.length <= 28 && !/[^1-9A-HJ-NP-Za-km-z]/.test(digits),
      'invalid EPIC URI'
    )
    scheme = prefix
    body = Uint8Array.from(Utils.fromBase58(digits))
    check(Utils.toBase58(Array.from(body)) === digits, 'noncanonical Base58')
  } else {
    check(
      input instanceof Uint8Array && input.length <= 24 && compare(input.subarray(0, 4), tag) === 0,
      'invalid binary EPIC'
    )
    body = input.subarray(4)
  }
  check(body.length > 0 && body.length <= 20 && body.at(-1) !== 0, 'invalid compressed digest')
  const digest = new Uint8Array(20)
  digest.set(body)
  return { scheme, digest }
}
export function minimalPush(data: Uint8Array): Uint8Array {
  const n = data.length
  if (n === 0) return Uint8Array.of(0)
  if (n === 1 && ((data[0] >= 1 && data[0] <= 16) || data[0] === 129))
    return Uint8Array.of(data[0] === 129 ? 79 : 80 + data[0])
  if (n < 76) return concat(Uint8Array.of(n), data)
  const opcode = [255, 65535, 0xffffffff].findIndex(max => n <= max) + 76
  const width = 2 ** (opcode - 76)
  const header = new Uint8Array(1 + width)
  header[0] = opcode
  for (let i = 0; i < width; i++) header[i + 1] = (n >>> (8 * i)) & 255
  return concat(header, data)
}
export function registrationScript(payload: EpicPayload, suffix: Uint8Array): Uint8Array {
  const bytes = encodeCanonical(payload, MAX_PAYLOAD)
  decodePayload(bytes)
  return concat(minimalPush(bytes), Uint8Array.of(117), suffix)
}
export function readRegistration(tx: Transaction): Registration {
  const output = tx.outputs[0]
  check(output?.satoshis === 1, 'expected one-satoshi registration at output zero')
  const raw = Uint8Array.from(output.lockingScript.toBinary()),
    op = raw[0]
  let off = 1,
    n = op
  if (op >= 76 && op <= 78) {
    const width = 2 ** (op - 76)
    check(raw.length > width, 'truncated registration push')
    n = 0
    for (let i = 0; i < width; i++) n += raw[off++] * 2 ** (8 * i)
    check(n >= [76, 256, 65536][op - 76], 'nonminimal registration push')
  } else check(op > 0 && op < 76, 'expected data push')
  check(n <= MAX_PAYLOAD && raw[off + n] === 117, 'invalid push/drop')
  const bytes = raw.slice(off, off + n),
    payload = decodePayload(bytes)
  check(
    tx.inputs.some(i => {
      const id = i.sourceTXID ?? i.sourceTransaction?.id('hex')
      return id !== undefined && compare(outpoint(id, i.sourceOutputIndex), payload.c) === 0
    }),
    'missing committed input'
  )
  return { bytes, payload, digest: payloadDigest(bytes), suffix: raw.subarray(off + n + 1) }
}
/** Legacy authorization interface. Use SignedEpicCertificationGate for production processing. */
export interface EpicCertificationGate {
  authorize(scope: { profile: string; role: string; mode: string }): Promise<boolean>
}
export async function requireScope(
  gate: EpicCertificationGate | undefined,
  scheme: EpicScheme,
  profile: string,
  role: string,
  mode: string
): Promise<void> {
  check(scheme === 'epic' || scheme === 'epic-unsafe', 'unknown processing scheme')
  profileUri(profile)
  if (scheme === 'epic')
    check(
      await authenticateProductionScope(gate, { profile, role, mode }),
      'EPIC production certification required'
    )
}
export * from './certification.js'
export {
  SignedEpicCertificationGate,
  type EpicRegisterTrustAnchor,
  type EpicRegisterCheckpoint,
  type EpicRegisterCheckpointStore,
  type SignedEpicRegisterOptions
} from './signed-register.js'
