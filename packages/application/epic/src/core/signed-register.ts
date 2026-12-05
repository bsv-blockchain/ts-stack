import type { CertificationDecision, EpicCertificationScope } from './certification.js'
import { check } from './cbor.js'

const registerSchema = 'tpnil-epic-register@1'
const trustSchema = 'tpnil-epic-trust@1'
const isi = 'ISI-7@0.1.0'
const maxBytes = 4_000_000
const maxDecisions = 4096
const maxLifetime = 86_400
const roles = new Set([
  'issuer',
  'payer',
  'receiver',
  'facilitator',
  'subject',
  'contributor',
  'bidder',
  'taker',
  'verifier',
  'overlay'
])
const modes = new Set([
  'direct',
  'facilitated',
  'public',
  'sealed',
  'onchain',
  'basic',
  'once',
  'disclosure'
])
const profilePattern =
  /^https:\/\/brc\.dev\/epic\/v1\/(?:bsv-pay|bsv-invoice|1color-invoice|intrinsic-tip|expiring-pay|legacy-address|swap-offer|auction|crowdfund|fixed-key-invoice)$/
const digestPattern = /^[a-f0-9]{64}$/
const productPattern = /^[A-Za-z0-9][A-Za-z0-9 ._/@:+-]{0,127}$/
const decisionFields =
  'product,artifactDigest,role,profile,modes,isi,epoch,status,notBefore,notAfter,nextUpdate,evidenceDigest'
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export interface EpicRegisterTrustAnchor {
  schema: 'tpnil-epic-trust@1'
  /** Unpadded base64url raw Ed25519 public key, pinned through an independent trust channel. */
  publicKey: string
  minimumEpoch: number
}

export interface EpicRegisterCheckpoint {
  epoch: number
  digest: string
}

export interface EpicRegisterCheckpointStore {
  /** Atomically persist higher epochs. Accept the same epoch only for the same digest.
   * Retain state across restarts, root changes and application data restores. */
  observe(checkpoint: EpicRegisterCheckpoint): Promise<boolean>
}

export interface SignedEpicRegisterOptions {
  product: string
  artifactDigest: string
  trust: EpicRegisterTrustAnchor
  /** Supply exact UTF-8 bytes. The source can only feed data, never a trust decision. */
  load(): Promise<Uint8Array>
  checkpoint: EpicRegisterCheckpointStore
  now?: () => number
}

interface RegisterPayload {
  schema: typeof registerSchema
  epoch: number
  notBefore: number
  nextUpdate: number
  decisions: (CertificationDecision & { evidenceDigest: string })[]
}

function integer(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

function canonicalObject<T extends object>(bytes: Uint8Array, fields: string): T {
  const raw = decoder.decode(bytes)
  const value: unknown = JSON.parse(raw)
  check(
    value &&
      typeof value === 'object' &&
      Object.keys(value).join(',') === fields &&
      JSON.stringify(value) === raw,
    'noncanonical EPIC register JSON'
  )
  return value as T
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  check(typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value), 'invalid register base64url')
  const decoded = atob(value.replaceAll('-', '+').replaceAll('_', '/'))
  const unpaddedLength = Math.ceil((decoded.length * 4) / 3)
  check(
    btoa(decoded).slice(0, unpaddedLength).replaceAll('+', '-').replaceAll('/', '_') === value,
    'noncanonical register base64url'
  )
  return Uint8Array.from(decoded, char => char.codePointAt(0)!)
}

function subjectKey(d: CertificationDecision): string {
  return JSON.stringify([d.product, d.artifactDigest, d.role, d.profile, d.modes[0]])
}

function validatePayload(payload: RegisterPayload, minimumEpoch: number, now: number): void {
  check(
    payload.schema === registerSchema &&
      integer(payload.epoch) &&
      payload.epoch >= minimumEpoch &&
      integer(payload.notBefore) &&
      integer(payload.nextUpdate) &&
      integer(now) &&
      payload.notBefore <= now &&
      now < payload.nextUpdate &&
      payload.nextUpdate - payload.notBefore <= maxLifetime &&
      Array.isArray(payload.decisions) &&
      payload.decisions.length <= maxDecisions,
    'invalid or stale EPIC register'
  )
  let previous = ''
  for (const d of payload.decisions) {
    check(
      d &&
        Object.keys(d).join(',') === decisionFields &&
        typeof d.product === 'string' &&
        productPattern.test(d.product) &&
        typeof d.artifactDigest === 'string' &&
        digestPattern.test(d.artifactDigest) &&
        typeof d.evidenceDigest === 'string' &&
        digestPattern.test(d.evidenceDigest) &&
        roles.has(d.role) &&
        typeof d.profile === 'string' &&
        profilePattern.test(d.profile) &&
        Array.isArray(d.modes) &&
        d.modes.length === 1 &&
        modes.has(d.modes[0]) &&
        d.isi === isi &&
        integer(d.epoch) &&
        d.epoch <= payload.epoch &&
        ['active', 'suspended', 'withdrawn'].includes(d.status) &&
        integer(d.notBefore) &&
        integer(d.notAfter) &&
        integer(d.nextUpdate) &&
        d.notBefore < d.notAfter &&
        d.notBefore < d.nextUpdate &&
        d.nextUpdate <= payload.nextUpdate,
      'invalid EPIC register decision'
    )
    const key = subjectKey(d)
    check(previous < key, 'duplicate or unsorted EPIC register decision')
    previous = key
  }
}

async function verify(
  options: SignedEpicRegisterOptions,
  keyBytes: Uint8Array<ArrayBuffer>,
  scope: EpicCertificationScope
): Promise<boolean> {
  try {
    const bytes = await options.load()
    check(bytes instanceof Uint8Array && bytes.length <= maxBytes, 'invalid EPIC register size')
    const envelope = canonicalObject<{ payload: string; signature: string }>(
      bytes,
      'payload,signature'
    )
    const body = decodeBase64(envelope.payload)
    const signature = decodeBase64(envelope.signature)
    check(signature.length === 64, 'invalid EPIC register signature length')
    const subtle = globalThis.crypto.subtle
    const key = await subtle.importKey('raw', keyBytes, 'Ed25519', false, ['verify'])
    check(await subtle.verify('Ed25519', key, signature, body), 'invalid EPIC register signature')
    const register = canonicalObject<RegisterPayload>(
      body,
      'schema,epoch,notBefore,nextUpdate,decisions'
    )
    const clock = options.now ?? (() => Math.floor(Date.now() / 1000))
    validatePayload(register, options.trust.minimumEpoch, clock())
    const digest = Array.from(new Uint8Array(await subtle.digest('SHA-256', body)), byte =>
      byte.toString(16).padStart(2, '0')
    ).join('')
    if (!(await options.checkpoint.observe({ epoch: register.epoch, digest }))) return false

    const decision = register.decisions.find(
      d =>
        d.product === options.product &&
        d.artifactDigest === options.artifactDigest &&
        d.role === scope.role &&
        d.profile === scope.profile &&
        d.modes[0] === scope.mode
    )
    const now = clock()
    return (
      decision?.status === 'active' &&
      integer(now) &&
      register.notBefore <= now &&
      decision.notBefore <= now &&
      now < Math.min(decision.notAfter, decision.nextUpdate)
    )
  } catch {
    return false
  }
}

const authenticators = new WeakMap<object, (scope: EpicCertificationScope) => Promise<boolean>>()

/** TPNIL's signed register verifier. Only this verifier can authorize production SDK processing. */
export class SignedEpicCertificationGate {
  constructor(options: SignedEpicRegisterOptions) {
    const trust = { ...options.trust }
    check(
      Object.keys(trust).length === 3 &&
        trust.schema === trustSchema &&
        integer(trust.minimumEpoch) &&
        productPattern.test(options.product) &&
        digestPattern.test(options.artifactDigest),
      'invalid EPIC register trust configuration'
    )
    const key = decodeBase64(trust.publicKey)
    check(key.length === 32, 'invalid EPIC register public key')
    const snapshot = { ...options, trust, load: options.load.bind(options) }
    authenticators.set(this, scope => verify(snapshot, key, scope))
  }

  async authorize(scope: EpicCertificationScope): Promise<boolean> {
    return authenticateProductionScope(this, scope)
  }
}

export async function authenticateProductionScope(
  gate: object | undefined,
  scope: EpicCertificationScope
): Promise<boolean> {
  return gate !== undefined && (await authenticators.get(gate)?.(scope)) === true
}
