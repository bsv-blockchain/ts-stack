import type { WalletInterface } from '@bsv/sdk'
import {
  check,
  decodeCanonical,
  encodeCanonical,
  isMap,
  requireScope,
  type EpicCertificationGate,
  type EpicMap,
  type EpicScheme
} from '../core/index.js'
import { bytes, pubkey } from '../profiles/terms.js'
import { checkoutNamespace, type AttemptStore } from '../server/store.js'
import { digest, hex } from './invoices.js'
import { validatePolicy, verifyPolicyDecision } from './policy.js'

function snapshot(input: EpicMap): EpicMap {
  const m = decodeCanonical(encodeCanonical(input))
  check(isMap(m), 'invalid policy record')
  return m
}
const commitment = (value: EpicMap) => hex(digest(encodeCanonical(value)))

/** Facilitator-side relying party. Source expect() arguments from the locally configured
 * request for the authenticated subject. Only processBytes() is an authenticated HTTP operation. */
export class PolicyDecisionRegistry {
  readonly #chain: Uint8Array
  readonly #namespace: string
  readonly #clock: () => number
  constructor(
    readonly options: {
      wallet: WalletInterface
      store: AttemptStore
      chain: Uint8Array
      branch?: string
      scheme: EpicScheme
      gate?: EpicCertificationGate
      now?: () => number
    }
  ) {
    this.#chain = bytes(options.chain, 32).slice()
    this.#namespace = checkoutNamespace(options.scheme, this.#chain, options.branch)
    this.#clock = options.now ?? (() => Math.floor(Date.now() / 1000))
  }
  async #key(challenge: unknown) {
    const facilitator = (await this.options.wallet.getPublicKey({ identityKey: true })).publicKey
    return this.#namespace + '/policy-decision/' + facilitator + '/' + hex(bytes(challenge, 32))
  }
  #scope(profile: unknown) {
    check(typeof profile === 'string', 'invalid policy profile')
    return requireScope(
      this.options.gate,
      this.options.scheme,
      profile,
      'facilitator',
      'disclosure'
    )
  }
  async expect(localPolicy: EpicMap): Promise<void> {
    const policy = snapshot(localPolicy)
    validatePolicy(policy, this.#clock())
    const key = await this.#key(policy.challenge),
      hash = commitment(policy)
    await this.#scope(policy.profile)
    await this.options.store.transaction(t => {
      const prior = t.get(key)
      if (prior) {
        check(prior.policyHash === hash, 'different expected policy at this challenge')
        return
      }
      validatePolicy(policy, this.#clock())
      t.put(key, { policyHash: hash, request: policy, verifier: hex(pubkey(policy.verifier)) })
    })
  }
  async record(authenticatedVerifier: string, message: EpicMap): Promise<EpicMap> {
    const m = snapshot(message)
    check(
      m.op === 'decision' && authenticatedVerifier === hex(pubkey(m.verifier)),
      'wrong authenticated policy verifier'
    )
    const key = await this.#key(m.challenge),
      messageHash = commitment(m),
      store = this.options.store
    const previous = await store.transaction(t => t.get(key))
    check(
      previous?.verifier === authenticatedVerifier,
      'no locally expected decision from this verifier'
    )
    if (previous.messageHash !== undefined) {
      check(previous.messageHash === messageHash, 'different decision at this challenge')
    } else {
      check(isMap(previous.request), 'unknown policy request')
      const policy = previous.request
      await this.#scope(policy.profile)
      const decision = await verifyPolicyDecision(
        this.options.wallet,
        this.#chain,
        policy,
        m,
        this.#clock()
      )
      await this.#scope(policy.profile)
      await store.transaction(t => {
        const current = t.get(key)
        check(current && current.policyHash === previous.policyHash, 'policy expectation changed')
        if (current.messageHash !== undefined) {
          check(current.messageHash === messageHash, 'different decision at this challenge')
          return
        }
        validatePolicy(policy, this.#clock())
        // Retain the immutable commitments and minimal verdict, discard the full request.
        t.put(key, {
          policyHash: current.policyHash,
          verifier: authenticatedVerifier,
          messageHash,
          decision
        })
      })
    }
    return { challenge: m.challenge, state: 'recorded' }
  }
  async processBytes(peer: string, raw: Uint8Array): Promise<Uint8Array> {
    const m = decodeCanonical(raw)
    check(isMap(m), 'invalid policy decision message')
    return encodeCanonical(await this.record(peer, m))
  }
  /** Re-check against the actual policy for this action at prepare, sign or release time.
   * Only the exact, positive, unexpired, durably recorded decision can grant access. */
  async allows(localPolicy: EpicMap): Promise<boolean> {
    const p = snapshot(localPolicy),
      key = await this.#key(p.challenge)
    const row = await this.options.store.transaction(t => t.get(key))
    if (row?.decision !== true || row.policyHash !== commitment(p)) return false
    if (typeof p.expires !== 'number' || p.expires <= this.#clock()) return false
    await this.#scope(p.profile)
    return p.expires > this.#clock()
  }
}
