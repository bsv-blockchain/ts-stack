import type { EpicCertificationGate } from './index.js'
import { check } from './cbor.js'
export interface EpicCertificationScope {
  profile: string
  role: string
  mode: string
}

export interface CertificationDecision {
  product: string
  artifactDigest: string
  role: string
  profile: string
  modes: readonly string[]
  isi: string
  epoch: number
  status: 'active' | 'withdrawn' | 'suspended'
  notBefore: number
  notAfter: number
  nextUpdate: number
}
export interface CertificationRegister {
  /** Authenticate original register bytes under the host's independent TPNIL trust anchor.
   * Resolve authenticated rotations and return the decision for this exact artifact and scope. */
  verifiedDecision(scope: {
    product: string
    artifactDigest: string
    profile: string
    role: string
    mode: string
  }): Promise<CertificationDecision>
  /** Atomically reject a smaller epoch and persist the maximum before returning success.
   * Keep the epoch across application restarts, including status revocation. */
  observeEpoch(scope: string, epoch: number): Promise<boolean>
}
export class RegisterCertificationGate implements EpicCertificationGate {
  constructor(
    readonly product: string,
    readonly artifactDigest: string,
    readonly register: CertificationRegister,
    readonly now = () => Math.floor(Date.now() / 1000)
  ) {
    check(
      product.length > 0 && /^[a-f0-9]{64}$/.test(artifactDigest),
      'invalid certification subject'
    )
  }
  async authorize(scope: { profile: string; role: string; mode: string }): Promise<boolean> {
    const d = await this.register.verifiedDecision({
      ...scope,
      product: this.product,
      artifactDigest: this.artifactDigest
    })
    if (
      d.product !== this.product ||
      d.artifactDigest !== this.artifactDigest ||
      d.profile !== scope.profile ||
      d.role !== scope.role ||
      !d.modes.includes(scope.mode) ||
      !d.isi ||
      !Number.isSafeInteger(d.epoch) ||
      d.epoch < 0
    )
      return false
    if (
      !(await this.register.observeEpoch(
        JSON.stringify([d.product, d.artifactDigest, d.profile, d.role, scope.mode]),
        d.epoch
      ))
    )
      return false
    const now = this.now()
    return (
      d.status === 'active' &&
      [d.notBefore, d.notAfter, d.nextUpdate, now].every(Number.isSafeInteger) &&
      d.notBefore <= now &&
      now < Math.min(d.notAfter, d.nextUpdate)
    )
  }
}
