import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MasterCertificate,
  PrivateKey,
  ProtoWallet,
  VerifiableCertificate,
  type WalletInterface
} from '@bsv/sdk'
import { type EpicMap } from '../src/core/index.js'
import { profileId } from '../src/profiles/index.js'
import {
  evaluateCertificates,
  sendConsentedPresentation,
  type CertificatePredicate,
  type CurrentCertificate
} from '../src/protocol/policy.js'
import { DisclosureVerifier, StoredDisclosureOutbox } from '../src/server/policy.js'
import { SqliteAttemptStore } from '../src/server/sqlite.js'

const w = (n: number) => new ProtoWallet(new PrivateKey(n))
const id = (n: number) => new PrivateKey(n).toPublicKey().toString()
const pk = (n: number) => Uint8Array.from(Buffer.from(id(n), 'hex'))
const b64 = (n: number, len = 32) => Buffer.alloc(len, n).toString('base64')
const kind = b64(12),
  chain = new Uint8Array(32).fill(1),
  verifier = w(5),
  holder = w(4),
  other = w(9)
const full = (p: ProtoWallet) => p as unknown as WalletInterface
const fresh: CurrentCertificate = { checkedAt: 950, validUntil: 1200, revocation: 'unspent' }
async function attestation(
  issuer: number,
  serial: number,
  value = 'Everett Market',
  fields = ['name'],
  revocation = 'ab'.repeat(32) + '.0'
) {
  const issued = await MasterCertificate.issueCertificateForSubject(
    w(issuer),
    id(4),
    { name: value, contact: 'private@example.invalid' },
    kind,
    async () => revocation,
    b64(serial)
  )
  const revelation = await MasterCertificate.createKeyringForVerifier(
    holder,
    id(issuer),
    id(5),
    issued.fields,
    fields,
    issued.masterKeyring,
    issued.serialNumber
  )
  return new VerifiableCertificate(
    kind,
    issued.serialNumber,
    issued.subject,
    issued.certifier,
    issued.revocationOutpoint,
    issued.fields,
    revelation,
    issued.signature
  )
}
test('real BRC-52 certificate evaluation weighs distinct attesting issuers by predicate and verifies signatures, freshness and active revocation outpoints', async () => {
  const first = await attestation(6, 11),
    second = await attestation(7, 12)
  const p: CertificatePredicate = {
    type: kind,
    field: 'name',
    accepts: v => v === 'Everett Market',
    weights: new Map([
      [id(6), 1],
      [id(7), 2]
    ]),
    threshold: 3,
    maxAge: 60,
    requireRevocation: true
  }
  const a = {
    certificates: [first, second],
    verifier,
    subject: id(4),
    expectedSubject: id(4),
    predicates: [p],
    now: 1000,
    current: async () => fresh
  }
  assert.equal(await evaluateCertificates(a), true)
  assert.equal(
    await evaluateCertificates({ ...a, certificates: [first, first, await attestation(6, 13)] }),
    false
  )
  assert.equal(await evaluateCertificates({ ...a, expectedSubject: id(8) }), false)
  assert.equal(await evaluateCertificates({ ...a, subject: id(8), expectedSubject: id(8) }), false)
  assert.equal(
    await evaluateCertificates({
      ...a,
      certificates: [first, await attestation(7, 14, 'Other market')]
    }),
    false
  )
  assert.equal(
    await evaluateCertificates({
      ...a,
      certificates: [first, await attestation(7, 15, 'Everett Market', ['contact'])]
    }),
    false
  )
  assert.equal(
    await evaluateCertificates({ ...a, predicates: [p, { ...p, field: 'contact' }] }),
    false
  )
  for (const e of [
    { ...fresh, checkedAt: 900 },
    { ...fresh, validUntil: 1000 },
    { ...fresh, revocation: 'revoked' as const },
    { ...fresh, revocation: 'unknown' as const }
  ])
    assert.equal(await evaluateCertificates({ ...a, current: async () => e }), false)
  const disabled = await attestation(7, 16, 'Everett Market', ['name'], '00'.repeat(32) + '.0')
  assert.equal(await evaluateCertificates({ ...a, certificates: [first, disabled] }), false)
  assert.equal(
    await evaluateCertificates({
      ...a,
      certificates: [first, disabled],
      current: async c => (c === disabled ? { ...fresh, revocation: 'disabled' } : fresh)
    }),
    false
  )
  await assert.rejects(evaluateCertificates({ ...a, verifier: other }))
  first.signature = second.signature
  assert.equal(await evaluateCertificates(a), false)
})
test('consented BRC-103 disclosure persists exact response bytes and a minimal per-challenge verdict across retries, rechallenges and expired sessions', async () => {
  const store = new SqliteAttemptStore(':memory:'),
    local = b64(11, 48),
    remote = b64(12, 48)
  let now = 1000,
    approve = true,
    attempts = 0,
    builds = 0,
    sent = 0,
    firstReplyLost = true
  const policy: EpicMap = {
    op: 'policy',
    code: new Uint8Array(20),
    attempt: new Uint8Array(32).fill(8),
    profile: profileId('bsv-pay'),
    challenge: new Uint8Array(32).fill(9),
    subject: pk(4),
    verifier: pk(5),
    requirements: [{ type: new Uint8Array(32).fill(12), fields: ['name'] }],
    certifiers: [pk(6)],
    policyId: new Uint8Array(32).fill(5),
    purpose: 'Verify business identity',
    retention: 'Erase presentation after verifying',
    expires: 1500
  }
  const server = () => new DisclosureVerifier(full(verifier), chain, store, () => now)
  const cert = await attestation(6, 20)
  const json = {
    version: '0.1',
    messageType: 'certificateResponse',
    identityKey: id(4),
    certificates: [cert],
    nonce: b64(1),
    initialNonce: local,
    yourNonce: remote,
    signature: [1]
  }
  const raw = new TextEncoder().encode(JSON.stringify(json))
  const outbox = new StoredDisclosureOutbox(store)
  let lastBound: EpicMap | undefined
  const channel = {
    session: local,
    verifier: id(5),
    async answer(m: EpicMap) {
      await server().consent(remote, id(4), m)
    },
    async build() {
      builds++
      return raw
    },
    async present(data: Uint8Array) {
      sent++
      await server().capture(remote, id(4), data)
    },
    async disclose(m: EpicMap) {
      lastBound = m
      const result = await server().verify(remote, id(4), m, async () => {
        attempts++
        return true
      })
      if (firstReplyLost) {
        firstReplyLost = false
        throw Error('reply lost')
      }
      return result
    }
  }
  const args = {
    wallet: full(holder),
    chain,
    policy,
    scheme: 'epic-unsafe' as const,
    now: () => now,
    consent: async () => approve,
    channel,
    outbox
  }
  try {
    await server().require(remote, id(4), policy)
    await assert.rejects(() => server().capture(remote, id(4), raw))
    const poll = {
      op: 'policy-poll',
      code: policy.code,
      attempt: policy.attempt,
      profile: policy.profile
    }
    assert.equal((await server().poll(remote, id(4), poll)).op, 'policy')
    await assert.rejects(
      sendConsentedPresentation({ ...args, channel: { ...channel, verifier: id(9) } })
    )
    await assert.rejects(sendConsentedPresentation(args), /reply lost/)
    assert.equal(builds, 1)
    assert.equal(attempts, 1)
    assert.equal(sent, 1)
    assert.equal((await sendConsentedPresentation(args)).state, 'verified')
    assert.equal(builds, 1)
    assert.equal(sent, 1)
    // An identical bound request can recover the completed verdict directly without redisclosure.
    assert.ok(lastBound)
    assert.equal(
      (
        await server().verify(remote, id(4), lastBound, async () => {
          throw Error('must not reverify')
        })
      ).state,
      'verified'
    )
    await assert.rejects(server().verify(b64(99, 48), id(4), lastBound, async () => true))
    await assert.rejects(
      server().verify(
        remote,
        id(4),
        { ...lastBound, attempt: new Uint8Array(32).fill(88) },
        async () => true
      )
    )
    await assert.rejects(server().require(b64(99, 48), id(4), policy))
    const declined = { ...policy, challenge: new Uint8Array(32).fill(10) }
    await server().require(remote, id(4), declined)
    approve = false
    assert.equal((await sendConsentedPresentation({ ...args, policy: declined })).state, 'declined')
    assert.equal(builds, 1)
    assert.equal(sent, 1)
    assert.equal(
      (await server().verify(remote, id(4), lastBound, async () => false)).state,
      'verified'
    )
    const final = { ...policy, challenge: new Uint8Array(32).fill(11) }
    await server().require(remote, id(4), final)
    await server().consent(remote, id(4), { challenge: final.challenge, state: 'consented' })
    const secret = JSON.parse(new TextDecoder().decode(raw))
    secret.certificates[0].decryptedFields = { contact: 'private@example.invalid' }
    await assert.rejects(() =>
      server().capture(remote, id(4), new TextEncoder().encode(JSON.stringify(secret)))
    )
    await assert.rejects(() => server().capture(remote, id(4), raw, 'gzip'))
    await server().capture(remote, id(4), raw)
    now = 1500
    assert.equal((await server().poll(remote, id(4), poll)).state, 'none')
    await assert.rejects(() => server().capture(remote, id(4), raw))
  } finally {
    store.close()
  }
})
