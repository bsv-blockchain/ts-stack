import { Utils, type Transaction } from '@bsv/sdk'
import {
  check,
  choices,
  compare,
  encodeCanonical,
  isMap,
  profileUri,
  PROFILE_BASE,
  type EpicMap,
  type Registration
} from '../core/index.js'
import {
  bytes,
  exact,
  invoiceSuffix,
  isAddressed,
  isReusablePayment,
  profileId,
  profileNames,
  pubkey,
  reusableCancellationSuffix,
  validateTerms
} from './terms.js'
import { validateAdvancedRegistration } from '../advanced/index.js'
export * from './terms.js'
export interface EpicCombination {
  /** Exact ordered URIs of an explicitly BRC-defined choice. */
  uris: readonly string[]
  intrinsic: boolean
  validate(tx: Transaction, registration: Registration): void
}
export interface EpicProfile {
  uri: string
  intrinsic: boolean
  validate(tx: Transaction, registration: Registration): void
}
function validateChoices(opts: EpicMap[]) {
  if (opts.length > 1)
    check(
      opts.length === 2 &&
        opts.every(t => isAddressed(t.profile)) &&
        opts[0].public === opts[1].public,
      'unsupported profile combination'
    )
  if (opts.length === 2 && opts[0].public === true) {
    for (const k of ['q', 'L', 'sig'])
      check(
        compare(encodeCanonical(opts[0][k]), encodeCanonical(opts[1][k])) === 0,
        'inconsistent signed option set'
      )
    for (const k of ['payer', 'payee', 'url', 'expires', 'cancelKey', 'settleKey']) {
      const a = opts[0].terms,
        b = opts[1].terms
      check(
        isMap(a) && isMap(b) && compare(encodeCanonical(a[k]), encodeCanonical(b[k])) === 0,
        'inconsistent public choices'
      )
    }
  }
}
function validateAddressed(t: EpicMap, r: Registration, count: number) {
  check(
    r.suffix.length === 71 &&
      compare(r.suffix, invoiceSuffix(r.suffix.slice(2, 35), r.suffix.slice(36, 69))) === 0,
    'invalid addressed marker'
  )

  if (t.public === true) {
    exact(t, ['profile', 'public', 'q', 'L', 'salt', 'terms', 'sig'])
    bytes(t.q, 32)
    bytes(t.salt, 32)
    check(
      isMap(t.terms) &&
        t.terms.profile === t.profile &&
        Array.isArray(t.L) &&
        t.L.length === count &&
        t.sig instanceof Uint8Array,
      'invalid public invoice'
    )
    validateTerms(t.terms, r.suffix)

    return
  }
  exact(t, ['profile', 'boxes'])
  check(
    !('i' in r.payload) && Array.isArray(t.boxes) && (t.boxes.length === 2 || t.boxes.length === 3),
    'invalid sealed invoice'
  )
  const recipients = new Set<string>(),
    senders = new Set<string>()
  for (const box of t.boxes) {
    check(
      box instanceof Uint8Array &&
        box.length >= 151 &&
        compare(box.slice(0, 4), Uint8Array.of(66, 66, 16, 51)) === 0,
      'invalid BRC-78 box'
    )
    senders.add(Utils.toHex(Array.from(pubkey(box.slice(4, 37)))))
    recipients.add(Utils.toHex(Array.from(pubkey(box.slice(37, 70)))))
  }
  check(
    recipients.size === t.boxes.length && senders.size === t.boxes.length,
    'duplicate invoice keys'
  )
}
function validateExtension(
  profile: EpicProfile | EpicCombination,
  tx: Transaction,
  r: Registration
) {
  profile.validate(tx, r)
  if (profile.intrinsic)
    check(compare(r.suffix, Uint8Array.of(0, 105)) === 0, 'intrinsic choice must burn')
  return { intrinsic: profile.intrinsic }
}
export class ProfileRegistry {
  readonly #extensions = new Map<string, EpicProfile>()
  readonly #combinations = new Map<string, EpicCombination>()
  constructor(
    profiles: readonly EpicProfile[] = [],
    combinations: readonly EpicCombination[] = []
  ) {
    for (const group of combinations) {
      check(
        group.uris.length >= 2 &&
          group.uris.length <= 16 &&
          new Set(group.uris).size === group.uris.length &&
          group.uris.some(u => !isAddressed(u)),
        'invalid custom combination'
      )
      group.uris.forEach(profileUri)
      const key = JSON.stringify(group.uris)
      check(!this.#combinations.has(key), 'duplicate combination')
      this.#combinations.set(key, group)
    }
    for (const p of profiles) {
      profileUri(p.uri)
      check(
        !profileNames.some(n => profileId(n) === p.uri) && !this.#extensions.has(p.uri),
        'duplicate profile'
      )
      this.#extensions.set(p.uri, p)
    }
  }
  validate(tx: Transaction, r: Registration): { intrinsic: boolean } {
    const opts = choices(r.payload.p)
    const customGroup =
      opts.length > 1 ? this.#combinations.get(JSON.stringify(opts.map(o => o.profile))) : undefined
    if (customGroup) return validateExtension(customGroup, tx, r)
    validateChoices(opts)
    for (const t of opts) {
      const id = t.profile
      profileUri(id)
      const custom = this.#extensions.get(id)
      if (custom) return validateExtension(custom, tx, r)
      if (isAddressed(id)) {
        validateAddressed(t, r, opts.length)
      } else if (
        ['auction', 'crowdfund', 'fixed-key-invoice', 'swap-offer'].some(
          n => id === PROFILE_BASE + n
        )
      ) {
        if (id === profileId('swap-offer')) validateTerms(t, r.suffix)
        validateAdvancedRegistration(tx, r.bytes)
      } else {
        validateTerms(t, r.suffix)
        if (isReusablePayment(id))
          check(
            compare(r.suffix, reusableCancellationSuffix(pubkey(t.payee), r.payload.c)) === 0,
            'invalid reusable cancellation marker'
          )
      }
    }
    return { intrinsic: opts[0].profile === profileId('intrinsic-tip') }
  }
}
export function validatePublicRegistration(tx: Transaction, r: Registration) {
  return new ProfileRegistry().validate(tx, r)
}
