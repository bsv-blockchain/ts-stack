import { eachInOrder } from '../core/sequence.js'
import {
  parseOutputJSON,
  snapshotAuthMessage,
  Utils,
  VerifiableCertificate,
  type ProtoWallet,
  type WalletInterface
} from '@bsv/sdk'
import {
  check,
  compare,
  decodeCanonical,
  encodeCanonical,
  isMap,
  profileUri,
  requireScope,
  type EpicCertificationGate,
  type EpicScheme,
  type EpicMap,
  type EpicValue
} from '../core/index.js'
import { bytes, exact, pubkey } from '../profiles/terms.js'
import { digest, hex, signRecord, verifyRecord } from './invoices.js'
export interface CertificatePredicate {
  type: string
  field: string
  accepts(value: string): boolean
  /** Keys are independently trusted compressed certifier identities. */
  weights: ReadonlyMap<string, number>
  threshold: number
  maxAge: number
  requireRevocation: boolean
}
export interface CurrentCertificate {
  checkedAt: number
  validUntil: number
  revocation: 'unspent' | 'disabled' | 'revoked' | 'unknown'
}
interface CertificateEvaluation {
  certificates: readonly VerifiableCertificate[]
  verifier: ProtoWallet
  subject: string
  expectedSubject?: string
  predicates: readonly CertificatePredicate[]
  now: number
  current(certificate: VerifiableCertificate): Promise<CurrentCertificate>
}
function validatePredicates(predicates: readonly CertificatePredicate[]) {
  for (const p of predicates) {
    check(
      Number.isSafeInteger(p.threshold) &&
        p.threshold > 0 &&
        Number.isSafeInteger(p.maxAge) &&
        p.maxAge >= 0,
      'invalid trust policy'
    )
    for (const weight of p.weights.values())
      check(Number.isSafeInteger(weight) && weight > 0, 'invalid issuer weight')
  }
}
function validCertificateEvidence(
  now: number,
  evidence: CurrentCertificate,
  certificate: VerifiableCertificate
): boolean {
  if (
    ![now, evidence.checkedAt, evidence.validUntil].every(Number.isSafeInteger) ||
    evidence.checkedAt > now ||
    evidence.validUntil <= now ||
    evidence.revocation === 'revoked'
  )
    return false
  const disabled = certificate.revocationOutpoint === '0'.repeat(64) + '.0'
  return disabled === (evidence.revocation === 'disabled') && evidence.revocation !== 'unknown'
}
function countDisclosedValues(
  matching: { p: CertificatePredicate; i: number }[],
  values: Record<string, string>,
  evidence: CurrentCertificate,
  now: number,
  certifier: string,
  counts: Set<string>[],
  observed: Set<string>[]
) {
  for (const { p, i } of matching) {
    if (
      !Object.hasOwn(values, p.field) ||
      now - evidence.checkedAt > p.maxAge ||
      (p.requireRevocation && evidence.revocation !== 'unspent')
    )
      continue
    observed[i].add(values[p.field])
    if (p.accepts(values[p.field])) counts[i].add(certifier)
  }
}
async function evaluateCertificate(
  certificate: VerifiableCertificate,
  args: CertificateEvaluation,
  counts: Set<string>[],
  observed: Set<string>[],
  serials: Map<string, string>
) {
  const { predicates, now, subject } = args
  const matching = predicates
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.type === certificate.type && p.weights.has(certificate.certifier))
  if (!matching.length || certificate.subject !== subject || !(await certificate.verify()))
    return false
  if (Object.keys(certificate.keyring).some(k => !matching.some(({ p }) => p.field === k)))
    return false
  const id = JSON.stringify([certificate.certifier, certificate.type, certificate.serialNumber]),
    sig = certificate.signature
  if (!sig) return false
  if (serials.has(id) && serials.get(id) !== sig) return false
  serials.set(id, sig)
  const evidence = await args.current(certificate)
  if (!validCertificateEvidence(now, evidence, certificate)) return false
  if (!Object.keys(certificate.keyring).length) return true
  const values = await certificate.decryptFields(args.verifier)
  countDisclosedValues(matching, values, evidence, now, certificate.certifier, counts, observed)
  return true
}
/** Run after BRC-103 certificate authentication. The evidence source authenticates the issuance
 * chain, current revocation outpoint, and any issuer-defined validity restrictions. */
export async function evaluateCertificates(args: CertificateEvaluation): Promise<boolean> {
  const { predicates, now, subject } = args
  if (!predicates.length || !Number.isSafeInteger(now) || now < 0) return false
  if (args.expectedSubject !== undefined && subject !== args.expectedSubject) return false
  validatePredicates(predicates)
  const counts = predicates.map(() => new Set<string>()),
    observed = predicates.map(() => new Set<string>()),
    serials = new Map<string, string>()
  let valid = true
  await eachInOrder(args.certificates, async certificate => {
    if (valid) valid = await evaluateCertificate(certificate, args, counts, observed, serials)
  })
  if (!valid) return false
  return predicates.every(
    (p, i) =>
      observed[i].size === 1 &&
      [...counts[i]].reduce((sum, k) => sum + BigInt(p.weights.get(k)!), 0n) >= BigInt(p.threshold)
  )
}
/** Inputs include pending as well as completed amounts for this same beneficiary/window.
 * Persist approvals/reservations atomically at the application boundary before releasing funds. */
export function identityDecision(a: {
  mode: 'strict' | 'advisory'
  verified: boolean
  expectedMismatch: boolean
  amount: bigint
  prior: bigint
  limit: bigint | undefined
  valuationCurrent: boolean
}) {
  check(
    a.amount > 0n && a.prior >= 0n && (a.limit === undefined || a.limit > 0n),
    'invalid identity review amounts'
  )
  if (a.verified && !a.expectedMismatch) return 'verified'
  if (a.mode === 'strict') return 'blocked'
  return a.expectedMismatch ||
    a.limit === undefined ||
    !a.valuationCurrent ||
    a.prior + a.amount >= a.limit
    ? 'explicit-warning'
    : 'advisory'
}
function same(a: EpicValue, b: EpicValue) {
  return compare(encodeCanonical(a), encodeCanonical(b)) === 0
}
export function validatePolicy(m: EpicMap, now: number) {
  exact(m, [
    'op',
    'code',
    'attempt',
    'profile',
    'challenge',
    'subject',
    'verifier',
    'requirements',
    'certifiers',
    'policyId',
    'purpose',
    'retention',
    'expires'
  ])
  check(
    m.op === 'policy' &&
      typeof m.expires === 'number' &&
      Number.isSafeInteger(m.expires) &&
      m.expires > now,
    'expired policy'
  )
  bytes(m.code, 20)
  bytes(m.attempt, 32)
  profileUri(m.profile)
  bytes(m.challenge, 32)
  bytes(m.policyId, 32)
  pubkey(m.subject)
  pubkey(m.verifier)
  check(!same(m.subject, m.verifier), 'identical disclosure roles')
  for (const v of [m.purpose, m.retention])
    check(
      typeof v === 'string' && v.length > 0 && new TextEncoder().encode(v).length <= 500,
      'invalid disclosure notice'
    )
  check(Array.isArray(m.certifiers) && m.certifiers.length > 0, 'missing issuer')
  const certifiers = m.certifiers.map(k => hex(pubkey(k)))
  check(new Set(certifiers).size === certifiers.length, 'duplicate issuer')
  check(
    Array.isArray(m.requirements) && m.requirements.length > 0,
    'missing attribute requirements'
  )
  const types: Record<string, string[]> = Object.create(null)
  for (const r of m.requirements) {
    check(isMap(r), 'invalid requirement')
    exact(r, ['type', 'fields'])
    check(
      r.type instanceof Uint8Array &&
        r.type.length === 32 &&
        Array.isArray(r.fields) &&
        r.fields.length > 0,
      'invalid certificate request'
    )
    const id = Utils.toBase64(Array.from(r.type))
    check(!Object.hasOwn(types, id), 'duplicate type')
    const fields = r.fields.map(k => {
      check(
        typeof k === 'string' &&
          !['__proto__', 'constructor', 'prototype'].includes(k) &&
          k.length > 0 &&
          new TextEncoder().encode(k).length <= 50,
        'invalid field'
      )
      return k
    })
    check(new Set(fields).size === fields.length, 'duplicate field')
    types[id] = fields
  }
  return { certifiers, types }
}
export function presentationHash(raw: Uint8Array, policy: EpicMap, now: number) {
  const wanted = validatePolicy(policy, now),
    frame = parseOutputJSON(raw)
  snapshotAuthMessage(frame)
  check(isMap(frame), 'invalid presentation')
  exact(frame, [
    'version',
    'messageType',
    'identityKey',
    'certificates',
    'initialNonce',
    'yourNonce',
    'nonce',
    'signature'
  ])
  check(
    isMap(frame) &&
      frame.messageType === 'certificateResponse' &&
      frame.identityKey === hex(pubkey(policy.subject)) &&
      Array.isArray(frame.certificates),
    'unexpected certificate response'
  )
  for (const cert of frame.certificates) {
    check(
      isMap(cert) &&
        typeof cert.type === 'string' &&
        typeof cert.certifier === 'string' &&
        wanted.certifiers.includes(cert.certifier) &&
        cert.subject === frame.identityKey &&
        Object.hasOwn(wanted.types, cert.type) &&
        isMap(cert.keyring),
      'unexpected presentation'
    )
    exact(cert, [
      'type',
      'serialNumber',
      'subject',
      'certifier',
      'revocationOutpoint',
      'fields',
      'keyring',
      'signature'
    ])
    check(
      isMap(cert.fields) &&
        Object.values(cert.fields).every(v => typeof v === 'string') &&
        Object.values(cert.keyring).every(v => typeof v === 'string'),
      'invalid encrypted certificate'
    )
    check(
      Object.keys(cert.keyring).every(k => wanted.types[cert.type as string].includes(k)),
      'unrequested revelation'
    )
  }
  return digest(raw)
}
function binding(chain: Uint8Array, p: EpicMap, h: Uint8Array) {
  return encodeCanonical([
    'EPIC disclosure v1',
    bytes(chain, 32),
    p.code,
    p.profile,
    p.attempt,
    p.challenge,
    p.subject,
    p.verifier,
    h
  ])
}
export async function bindPresentation(
  wallet: WalletInterface,
  chain: Uint8Array,
  p: EpicMap,
  raw: Uint8Array,
  now: number,
  consent: (policy: EpicMap) => Promise<boolean>
) {
  check(
    (await wallet.getPublicKey({ identityKey: true })).publicKey === hex(pubkey(p.subject)),
    'wrong subject wallet'
  )
  const hash = presentationHash(raw, p, now)
  check(await consent(p), 'disclosure declined')
  return {
    op: 'disclose',
    code: p.code,
    profile: p.profile,
    attempt: p.attempt,
    challenge: p.challenge,
    presentationHash: hash,
    sig: await signRecord(
      wallet,
      'epic disclosure',
      bytes(p.challenge, 32),
      binding(chain, p, hash),
      hex(pubkey(p.verifier))
    )
  }
}
export async function verifyPresentationBinding(
  wallet: WalletInterface,
  chain: Uint8Array,
  p: EpicMap,
  m: EpicMap,
  raw: Uint8Array,
  now: number
) {
  exact(m, ['op', 'code', 'profile', 'attempt', 'challenge', 'presentationHash', 'sig'])
  const h = presentationHash(raw, p, now)
  check(
    m.op === 'disclose' &&
      same(bytes(m.presentationHash, 32), h) &&
      ['code', 'profile', 'attempt', 'challenge'].every(k => same(m[k], p[k])),
    'wrong disclosure binding'
  )
  await verifyRecord(
    wallet,
    'epic disclosure',
    bytes(p.challenge, 32),
    binding(chain, p, h),
    pubkey(p.subject),
    m.sig,
    false
  )
}
function decisionFields(p: EpicMap, facilitator: Uint8Array, decision: boolean) {
  return {
    op: 'decision',
    code: p.code,
    attempt: p.attempt,
    profile: p.profile,
    challenge: p.challenge,
    subjectBinding: digest(encodeCanonical(['EPIC policy subject v1', p.challenge, p.subject])),
    policyId: p.policyId,
    verifier: p.verifier,
    facilitator: pubkey(facilitator),
    decision,
    expires: p.expires
  }
}
function decisionBytes(chain: Uint8Array, m: EpicMap) {
  return encodeCanonical([
    'EPIC policy decision v1',
    bytes(chain, 32),
    m.code,
    m.profile,
    m.attempt,
    m.challenge,
    m.subjectBinding,
    m.policyId,
    m.verifier,
    m.facilitator,
    m.decision,
    m.expires
  ])
}
export async function signPolicyDecision(
  wallet: WalletInterface,
  chain: Uint8Array,
  p: EpicMap,
  facilitator: Uint8Array,
  decision: boolean,
  now: number
) {
  validatePolicy(p, now)
  check(
    (await wallet.getPublicKey({ identityKey: true })).publicKey === hex(pubkey(p.verifier)),
    'wrong decision issuer'
  )
  const m = decisionFields(p, facilitator, decision)
  return {
    ...m,
    sig: await signRecord(
      wallet,
      'epic policy decision',
      bytes(p.challenge, 32),
      decisionBytes(chain, m),
      hex(facilitator)
    )
  }
}
export async function verifyPolicyDecision(
  wallet: WalletInterface,
  chain: Uint8Array,
  p: EpicMap,
  m: EpicMap,
  now: number
) {
  validatePolicy(p, now)
  const key = pubkey(
    Uint8Array.from(
      Utils.toArray((await wallet.getPublicKey({ identityKey: true })).publicKey, 'hex')
    )
  )
  const { sig, ...fields } = m
  check(
    typeof fields.decision === 'boolean' && same(fields, decisionFields(p, key, fields.decision)),
    'decision scope differs from requested policy'
  )
  await verifyRecord(
    wallet,
    'epic policy decision',
    bytes(p.challenge, 32),
    decisionBytes(chain, m),
    pubkey(p.verifier),
    sig,
    false
  )
  return fields.decision
}

export interface DisclosureChannel {
  /** Taken from the completed BRC-103 handshake, not from the request body. */
  session: string
  verifier: string
  answer(message: EpicMap): Promise<void>
  /** Construct the exact authenticated certificateResponse locally. Only send via present. */
  build(requested: ReturnType<typeof validatePolicy>): Promise<Uint8Array>
  present(original: Uint8Array): Promise<void>
  disclose(binding: EpicMap): Promise<EpicMap>
}
export interface SavedDisclosure {
  raw: Uint8Array
  binding: EpicMap
  request: Uint8Array
  presented?: boolean
  result?: EpicMap
}
export interface DisclosureOutbox {
  /** Scope to authenticated account and scheme. Atomically keep the first approved artifact.
   * Encrypt sensitive frames at rest. Erase them at the disclosed retention deadline. */
  get(id: string): Promise<SavedDisclosure | undefined>
  put(id: string, item: SavedDisclosure): Promise<SavedDisclosure>
  presented(id: string): Promise<void>
  /** Durably record the verdict and purge transient raw revelation bytes per retention. */
  completed(id: string, result: EpicMap): Promise<void>
}
/** Subject-side disclosure in one already authenticated direction. Consent precedes presentation construction and transmission. */
export async function sendConsentedPresentation(args: {
  wallet: WalletInterface
  chain: Uint8Array
  policy: EpicMap
  scheme: EpicScheme
  gate?: EpicCertificationGate
  channel: DisclosureChannel
  outbox: DisclosureOutbox
  now: () => number
  consent: (policy: EpicMap) => Promise<boolean>
}): Promise<EpicMap> {
  const { wallet, chain, channel, outbox, now } = args,
    p = decodeCanonical(encodeCanonical(args.policy))
  check(isMap(p), 'invalid policy')
  const verifier = hex(pubkey(p.verifier)),
    subject = hex(pubkey(p.subject))
  check(
    channel.session.length > 0 &&
      channel.session.length <= 1024 &&
      channel.verifier === verifier &&
      (await wallet.getPublicKey({ identityKey: true })).publicKey === subject,
    'wrong disclosure session'
  )
  const request = digest(encodeCanonical(p)),
    id = hex(
      digest(
        encodeCanonical([
          'EPIC private presentation',
          args.scheme,
          bytes(chain, 32),
          channel.session,
          subject,
          verifier,
          p.challenge
        ])
      )
    )
  let item = await outbox.get(id)
  if (item) {
    check(compare(item.request, request) === 0, 'different request at the same challenge')
    if (item.result) return item.result
  }
  const requirements = validatePolicy(p, now())
  if (!item) {
    await requireScope(args.gate, args.scheme, String(p.profile), 'subject', 'disclosure')
    const approved = await args.consent(p)
    const answer = { challenge: p.challenge, state: approved ? 'consented' : 'declined' }
    await channel.answer(answer)
    if (!approved) return answer
    validatePolicy(p, now())
    check(compare(request, digest(encodeCanonical(p))) === 0, 'policy changed after consent')
    const raw = await channel.build(requirements)
    const response = parseOutputJSON(raw)
    check(isMap(response) && response.initialNonce === channel.session, 'wrong presenting session')
    // Validate the exact original frame and its entire revelation allowlist before the transport sees it.
    const bound = await bindPresentation(wallet, chain, p, raw, now(), async () => true)
    item = await outbox.put(id, { raw: raw.slice(), binding: bound, request })
  }
  check(compare(item.request, request) === 0, 'different request at the same challenge')
  validatePolicy(p, now())
  check(
    compare(presentationHash(item.raw, p, now()), bytes(item.binding.presentationHash, 32)) === 0,
    'stored disclosure changed'
  )
  if (!item.presented) {
    await requireScope(args.gate, args.scheme, String(p.profile), 'subject', 'disclosure')
    await channel.present(item.raw)
    await outbox.presented(id)
  }
  const result = await channel.disclose(item.binding)
  exact(result, ['challenge', 'state'])
  check(
    same(result.challenge, p.challenge) &&
      (result.state === 'verified' || result.state === 'insufficient'),
    'invalid disclosure verdict'
  )
  await outbox.completed(id, result)
  return result
}
