import { type TransactionOutput, Script } from '@bsv/sdk'
import { decodePayload } from '../core/index.js'
import { shortAuthenticator } from './authenticator.js'
import {
  URI,
  MAX_MONEY,
  MAX_COLOR,
  FINAL,
  bytes,
  decimal,
  fields,
  hex,
  hexOf,
  key,
  le,
  numberPush,
  op,
  output,
  outputBytes,
  push,
  requireValue,
  size,
  tokenPrefix,
  type Bytes
} from './bitcoin.js'

export interface CampaignTerms {
  asset: string
  goal: bigint
  fee: number
  expires: number
  key: Bytes
  script: Bytes
  coins?: { outpoint: Bytes; units: bigint }[]
}
export function campaignTerms(payload: Bytes): CampaignTerms {
  const { p } = decodePayload(payload),
    once = p.mode === 'once'
  fields(p, 'profile asset goal fee expires key script' + (once ? ' mode coins' : ''))
  requireValue(
    p.profile === URI + 'crowdfund' &&
      typeof p.asset === 'string' &&
      (p.asset === 'bsv' || (once && p.asset.length === 66 && /^[0-9a-f]{64}_0$/.test(p.asset))),
    'Invalid campaign profile or asset'
  )
  requireValue(
    typeof p.expires === 'number' && Number.isSafeInteger(p.expires) && p.expires > 0,
    'Invalid campaign expiry'
  )
  requireValue(
    p.script instanceof Uint8Array && p.script.length > 0 && p.script.length <= 100000,
    'Invalid destination script'
  )
  const limit = p.asset === 'bsv' ? MAX_MONEY : MAX_COLOR
  const terms: CampaignTerms = {
    asset: p.asset,
    goal: decimal(p.goal, limit),
    fee: Number(decimal(p.fee, MAX_MONEY - 1n)),
    expires: p.expires,
    key: key(p.key),
    script: p.script
  }
  if (once) {
    requireValue(
      Array.isArray(p.coins) && p.coins.length > 0 && p.coins.length <= 64,
      'Invalid campaign inventory'
    )
    let previous = ''
    terms.coins = p.coins.map(coin => {
      requireValue(Array.isArray(coin) && coin.length === 2, 'Invalid coin entry')
      const outpoint = size(coin[0], 36),
        id = hexOf(outpoint)
      requireValue(id > previous, 'Repeated or unordered coin')
      previous = id
      return { outpoint, units: decimal(coin[1], limit) }
    })
    requireValue(
      terms.coins.reduce((s, c) => s + c.units, 0n) >= terms.goal,
      'Insufficient campaign inventory'
    )
  }
  return terms
}

export function campaignTarget(terms: CampaignTerms): TransactionOutput {
  if (terms.asset === 'bsv') return output(Number(terms.goal), terms.script)
  const chunks = Script.fromBinary(terms.script).chunks
  requireValue(!chunks.some(c => c.invalidLength === true), 'Malformed destination script')
  const marker =
    chunks[0].op <= 0x60 && chunks[0].op !== 0x50 && chunks[1]?.op === 0x75 ? op('0 DROP') : []
  return output(1, bytes(tokenPrefix(terms.asset, terms.goal), marker, terms.script))
}
const TAG = hex('00000000000000002c006a294550494346')
export function campaignTag(marker: Bytes): TransactionOutput {
  requireValue(
    size(marker, 36)
      .slice(32)
      .every(b => b === 0),
    'Expected marker vout zero'
  )
  return output(0, bytes(TAG.slice(9), marker))
}
const GET = op('FROMALTSTACK DUP TOALTSTACK')
const sl = (start: number, len: number) =>
  bytes(numberPush(start), op('SPLIT NIP'), numberPush(len), op('SPLIT DROP'))
const member = (start: number, len: number) => bytes(GET, sl(start, len))
export const markerCode = () => op('CHECKSIGVERIFY 1')
export const guardCode = () => op('CHECKSIGVERIFY 1 ENDIF')
function check(code: Bytes): Bytes {
  const n = 157 + code.length
  return bytes(
    GET,
    op('SIZE'),
    numberPush(n),
    op('NUMEQUALVERIFY DROP'),
    member(0, 4),
    push(le(1, 4)),
    op('EQUALVERIFY'),
    member(n - 44, 4),
    push(le(FINAL, 4)),
    op('EQUALVERIFY'),
    member(n - 8, 8),
    push(bytes(le(0, 4), le(65, 4))),
    op('EQUALVERIFY')
  )
}
const outputHash = (code: Bytes) => member(157 + code.length - 40, 32)
const scope = (s: number) =>
  bytes(op('DUP SIZE 1SUB SPLIT NIP'), push(Uint8Array.of(s)), op('EQUALVERIFY'))
const clear = () => op('DEPTH 0 NUMEQUALVERIFY')
function siblings(): Bytes {
  return bytes(
    member(68, 36),
    op('DUP'),
    sl(32, 4),
    push(le(0, 4)),
    op('EQUALVERIFY DUP'),
    sl(0, 32),
    push(le(1, 4)),
    op('CAT CAT')
  )
}
export function campaignGuard(owner: Bytes, asset = 'bsv', units = 0n): Bytes {
  const k = push(key(owner)),
    code = guardCode()
  return bytes(
    asset === 'bsv' ? [] : tokenPrefix(asset, units),
    op('IF'),
    scope(65),
    k,
    op('CHECKSIGVERIFY'),
    clear(),
    op('1 ELSE TOALTSTACK'),
    check(code),
    op('DUP HASH256'),
    member(4, 32),
    op('EQUALVERIFY'),
    numberPush(36),
    op('SPLIT DROP'),
    push(TAG),
    op('SWAP CAT CAT HASH256'),
    outputHash(code),
    op('EQUALVERIFY'),
    scope(193),
    k,
    op('CHECKSIGVERIFY'),
    clear(),
    op('FROMALTSTACK'),
    shortAuthenticator(),
    op('ENDIF')
  )
}
export function campaignReserve(): Bytes {
  return bytes(
    op('TOALTSTACK'),
    check(markerCode()),
    member(68, 36),
    op('DUP'),
    sl(32, 4),
    push(le(1, 4)),
    op('EQUALVERIFY DUP'),
    sl(0, 32),
    push(le(0, 4)),
    op('CAT SWAP CAT SWAP CAT HASH256'),
    member(4, 32),
    op('EQUALVERIFY'),
    clear(),
    op('FROMALTSTACK'),
    shortAuthenticator()
  )
}
export function campaignOutputs(payload: Bytes): TransactionOutput[] {
  const t = campaignTerms(payload),
    prefix = bytes(push(payload), op('DROP')),
    k = push(t.key)
  if (!t.coins) return [output(1, bytes(prefix, k, op('CHECKSIG')))]
  const program = bytes(
    prefix,
    op('SWAP TOALTSTACK'),
    check(markerCode()),
    op('IF'),
    scope(65),
    k,
    op('CHECKSIGVERIFY'),
    siblings(),
    op('ELSE'),
    siblings(),
    op('0'),
    ...t.coins.map(c =>
      bytes(
        op('ROT IF'),
        numberPush(c.units),
        op('ADD SWAP'),
        push(c.outpoint),
        op('CAT SWAP ENDIF')
      )
    ),
    numberPush(t.goal),
    op('NUMEQUALVERIFY'),
    push(bytes(outputBytes(campaignTarget(t)), TAG)),
    member(68, 36),
    op('CAT HASH256'),
    outputHash(markerCode()),
    op('EQUALVERIFY ENDIF HASH256'),
    member(4, 32),
    op('EQUALVERIFY'),
    clear(),
    op('FROMALTSTACK'),
    shortAuthenticator()
  )
  return [output(1, program), output(t.fee, campaignReserve())]
}
