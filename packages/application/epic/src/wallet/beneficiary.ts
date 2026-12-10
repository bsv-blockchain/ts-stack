import { check } from '../core/index.js'
import { endpointUrl, pubkey } from '../profiles/terms.js'
import { hex } from '../protocol/invoices.js'

export interface EpicBeneficiaryExpectation {
  /** Verified identity from authenticated merchant settings, a saved contact or a separate channel. */
  identityKey: string
  /** Human-readable merchant name from that same independent source. */
  displayName: string
  /** Explicit HTTPS origins approved by that source, including an approved facilitator if used. */
  origins: readonly string[]
}

export function verifyEpicBeneficiary(
  expectation: EpicBeneficiaryExpectation | undefined,
  payee: Uint8Array,
  endpoint: unknown
): EpicBeneficiaryExpectation {
  const url = new URL(endpointUrl(endpoint))
  check(
    expectation &&
      expectation.identityKey === hex(pubkey(payee)) &&
      expectation.displayName.trim().length > 0 &&
      expectation.origins.includes(url.origin),
    'unrecognized EPIC beneficiary or origin'
  )
  return { ...expectation, origins: [...expectation.origins] }
}
