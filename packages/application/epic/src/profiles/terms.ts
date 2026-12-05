import { KeyDeriver, PublicKey, Utils, type WalletProtocol } from '@bsv/sdk'
import {
  check,
  compare,
  concat,
  isMap,
  PROFILE_BASE,
  type EpicValue,
  type EpicMap
} from '../core/index.js'

export const profileNames = [
  'bsv-pay',
  'bsv-invoice',
  '1color-invoice',
  'intrinsic-tip',
  'expiring-pay',
  'legacy-address',
  'swap-offer',
  'auction',
  'crowdfund',
  'fixed-key-invoice'
] as const
export type ProfileName = (typeof profileNames)[number]
export function profileId(name: ProfileName): string {
  return PROFILE_BASE + name
}
export function exact(map: EpicMap, required: string[], optional: string[] = []): void {
  check(
    required.every(k => Object.hasOwn(map, k)) &&
      Object.keys(map).every(k => required.includes(k) || optional.includes(k)),
    'missing or unexpected normative field'
  )
}
export function bytes(v: unknown, n: number): Uint8Array {
  check(v instanceof Uint8Array && v.length === n, 'invalid byte string')
  return v
}
export function pubkey(v: unknown): Uint8Array {
  const k = bytes(v, 33)
  check(
    (k[0] === 2 || k[0] === 3) && PublicKey.fromString(Utils.toHex(Array.from(k))).validate(),
    'invalid compressed public key'
  )
  return k
}
export function denomination(asset: unknown): bigint {
  if (asset === 'bsv') return 2100000000000000n
  check(
    typeof asset === 'string' && asset.length === 66 && /^[0-9a-f]{64}_0$/.test(asset),
    'invalid 1Color asset'
  )
  return 0xffffffffffffffffn
}
export function amount(v: unknown, asset: unknown = 'bsv'): bigint {
  check(
    typeof v === 'string' && v.length <= 20 && /^[1-9]\d*$/.exec(v)?.[0] === v,
    'invalid positive decimal amount'
  )
  const n = BigInt(v)
  check(n <= denomination(asset), 'amount overflow')
  return n
}
export function endpointUrl(v: unknown): string {
  check(
    typeof v === 'string' && v.startsWith('https://') && !/[\s\\?#]/u.test(v),
    'invalid HTTPS URL'
  )
  const url = new URL(v)
  check(
    !url.username &&
      !url.password &&
      !v.slice(8).split('/')[0].includes('@') &&
      !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) &&
      !url.hostname.startsWith('[') &&
      url.hostname
        .replace(/\.$/, '')
        .split('.')
        .every(l => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(l)),
    'invalid endpoint host'
  )
  return v
}
export function isReusablePayment(profile: unknown): boolean {
  return profile === profileId('bsv-pay') || profile === profileId('expiring-pay')
}

export function reusableCancellationKeyId(point: Uint8Array): string {
  return Utils.toBase64(Array.from(bytes(point, 36)))
}

/** BRC-42/43 public derivation of the issuer's BRC-265 reusable cancellation key. */
export function reusableCancellationSuffix(payee: Uint8Array, point: Uint8Array): Uint8Array {
  const anyone = new KeyDeriver('anyone')
  const identity = Utils.toHex(pubkey(payee))
  check(identity !== anyone.identityKey, 'public issuer cancellation key')
  const child = anyone.derivePublicKey(
    reusableCancellationProtocol(),
    reusableCancellationKeyId(point),
    identity
  )
  return concat(
    Uint8Array.of(33),
    Uint8Array.from(child.encode(true) as number[]),
    Uint8Array.of(172)
  )
}

export function reusableCancellationProtocol(): WalletProtocol {
  return [2, 'epic reusable cancellation']
}

export function invoiceSuffix(settle: Uint8Array, cancel: Uint8Array): Uint8Array {
  pubkey(settle)
  pubkey(cancel)
  check(compare(settle, cancel) !== 0, 'duplicate invoice keys')
  return concat(Uint8Array.of(81, 33), settle, Uint8Array.of(33), cancel, Uint8Array.of(82, 174))
}
export function isAddressed(id: unknown): boolean {
  return id === profileId('bsv-invoice') || id === profileId('1color-invoice')
}
const stagePatterns = [
  '1',
  '1[6789ABCDEFGH]',
  '1[9ABCDE]',
  '1[BCD]',
  '1[CD]',
  '1C',
  '1C[TUVWXYZabcdefghijkmnopqrstuvw]',
  '1C[abcdefghijkmnop]',
  '1C[efghijkm]',
  '1C[ghij]',
  '1C[hi]',
  '1Ch',
  '1Ch[UVWXYZabcdefghijkmnopqrstuvwx]',
  '1Ch[bcdefghijkmnopq]',
  '1Ch[fghijkmn]',
  '1Ch[hijk]',
  '1Ch[ij]',
  '1Chi',
  '1Chic',
  '1Chick',
  '1Chicke',
  '1Chicken',
  '1ChickenN',
  '1ChickenNu',
  '1ChickenNug',
  '1ChickenNugg',
  '1ChickenNugge',
  '1ChickenNugget'
]
export function eligibleLegacyAddress(address: unknown, stage: number): string {
  check(
    typeof address === 'string' &&
      address.length <= 35 &&
      Number.isInteger(stage) &&
      stage >= 0 &&
      stage < stagePatterns.length,
    'invalid legacy stage or address'
  )
  const d = Utils.fromBase58Check(address)
  check(
    Array.isArray(d.data) &&
      d.data.length === 20 &&
      d.prefix[0] === 0 &&
      Utils.toBase58Check(d.data) === address &&
      new RegExp('^' + stagePatterns[stage]).test(address),
    'ineligible BRC-234 address'
  )
  return address
}
function validateLines(lines: EpicValue, asset: EpicValue, total: bigint) {
  check(Array.isArray(lines) && lines.length > 0 && lines.length <= 256, 'invoice lines')
  let sum = 0n
  for (const line of lines) {
    check(isMap(line), 'invalid line')
    exact(line, ['label', 'amount'])
    check(
      typeof line.label === 'string' &&
        line.label.length > 0 &&
        new TextEncoder().encode(line.label).length <= 120,
      'line label'
    )
    sum += amount(line.amount, asset)
  }
  check(sum === total, 'invoice total mismatch')
}
function validateAddressedTerms(t: EpicMap, suffix: Uint8Array, keys: string[], opt: string[]) {
  keys.push('payer', 'settleKey', 'cancelKey', 'expires', 'amount')
  pubkey(t.payer)
  opt.push('lines', 'memo')
  const color = t.profile === profileId('1color-invoice')
  if (color) {
    keys.push('asset')
    check(t.asset !== 'bsv' && t.asset !== undefined, 'expected 1Color')
  }
  const asset = color ? t.asset : 'bsv',
    total = amount(t.amount, asset)
  check(
    compare(suffix, invoiceSuffix(pubkey(t.settleKey), pubkey(t.cancelKey))) === 0,
    'invoice marker differs from terms'
  )
  if (t.lines !== undefined) validateLines(t.lines, asset, total)
  if (t.memo !== undefined)
    check(
      typeof t.memo === 'string' && new TextEncoder().encode(t.memo).length <= 500,
      'memo length'
    )
}
export function validateTerms(
  t: EpicMap,
  suffix: Uint8Array,
  policy?: { now: number; legacyStage?: number }
): void {
  const id = t.profile
  check(
    typeof id === 'string' && profileNames.some(n => id === profileId(n)),
    'unknown default profile'
  )
  if (id === profileId('legacy-address')) {
    exact(t, ['profile', 'address'])
    check(!policy || policy.legacyStage !== undefined, 'BRC-234 stage required')
    eligibleLegacyAddress(t.address, policy?.legacyStage ?? 0)
    return
  }
  const keys = ['profile', 'payee', 'url'],
    opt = ['facilitator']
  pubkey(t.payee)
  endpointUrl(t.url)
  if (t.facilitator !== undefined) {
    const f = t.facilitator
    check(isMap(f), 'invalid facilitator')
    exact(f, ['key', 'sig'])
    check(
      compare(pubkey(f.key), pubkey(t.payee)) !== 0 &&
        f.sig instanceof Uint8Array &&
        f.sig.length >= 8 &&
        f.sig.length <= 72,
      'invalid facilitator authorization'
    )
  }
  if (isAddressed(id)) {
    validateAddressedTerms(t, suffix, keys, opt)
  } else if (id === profileId('intrinsic-tip')) {
    keys.push('assets')
    check(
      Array.isArray(t.assets) &&
        t.assets.length > 0 &&
        new Set(t.assets).size === t.assets.length &&
        compare(suffix, Uint8Array.of(0, 105)) === 0,
      'invalid intrinsic marker or asset list'
    )
    t.assets.forEach(denomination)
  } else if (id === profileId('expiring-pay')) keys.push('expires')
  else if (id === profileId('swap-offer')) {
    keys.push('give', 'want')
    const leg = (x: EpicValue) => {
      check(isMap(x), 'invalid swap leg')
      exact(x, ['asset', 'amount'])
      amount(x.amount, x.asset)
      return x.asset
    }
    check(
      leg(t.give) !== leg(t.want) &&
        compare(suffix, concat(Uint8Array.of(33), pubkey(t.payee), Uint8Array.of(172))) === 0,
      'invalid swap terms'
    )
  } else check(id === profileId('bsv-pay'), 'profile uses separate covenant')
  if (keys.includes('expires'))
    check(
      typeof t.expires === 'number' &&
        Number.isSafeInteger(t.expires) &&
        t.expires > 0 &&
        (!policy || policy.now < t.expires),
      'invalid or expired terms'
    )
  exact(t, keys, opt)
}
