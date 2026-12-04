import test from 'node:test'
import assert from 'node:assert/strict'
import { PrivateKey, ProtoWallet, type WalletInterface } from '@bsv/sdk'
import { decodeCanonical, encodeCanonical, type EpicMap } from '../src/core/index.js'
import { profileId } from '../src/profiles/index.js'
import { PolicyDecisionRegistry, signPolicyDecision } from '../src/protocol/index.js'
import { SqliteAttemptStore } from '../src/server/sqlite.js'

const wallet = (n: number) => new ProtoWallet(new PrivateKey(n)) as unknown as WalletInterface
const identity = (n: number) => new PrivateKey(n).toPublicKey().toString()
const pk = (n: number) => Uint8Array.from(Buffer.from(identity(n), 'hex'))
const data = (n: number) => new Uint8Array(32).fill(n)

test('facilitator records only independent expected policy decisions and preserves the original receipt across retries, expiry and withdrawal', async () => {
  const store = new SqliteAttemptStore(':memory:'),
    chain = data(31),
    verifier = wallet(10),
    facilitator = wallet(20)
  const local: EpicMap = {
    op: 'policy',
    code: new Uint8Array(20).fill(1),
    attempt: data(2),
    profile: profileId('bsv-pay'),
    challenge: data(3),
    subject: pk(30),
    verifier: pk(10),
    requirements: [{ type: data(4), fields: ['name'] }],
    certifiers: [pk(40)],
    policyId: data(5),
    purpose: 'Identify beneficiary',
    retention: 'Discard after verification',
    expires: 110
  }
  let now = 100,
    covers = true
  const options = {
    wallet: facilitator,
    store,
    chain,
    branch: 'branch-A',
    scheme: 'epic' as const,
    now: () => now,
    gate: {
      async authorize(scope: { profile: string; role: string; mode: string }) {
        assert.deepEqual(scope, { profile: local.profile, role: 'facilitator', mode: 'disclosure' })
        return covers
      }
    }
  }
  const service = () => new PolicyDecisionRegistry(options),
    allow = await signPolicyDecision(verifier, chain, local, pk(20), true, now)
  const decline = await signPolicyDecision(verifier, chain, local, pk(20), false, now)
  try {
    assert.equal(await service().allows(local), false)
    await assert.rejects(service().record(identity(10), allow))
    await service().expect(local)
    await assert.rejects(service().expect({ ...local, subject: pk(31) }))
    await assert.rejects(service().record(identity(11), allow))
    await assert.rejects(service().record(identity(10), { ...allow, policyId: data(6) }))
    await assert.rejects(
      service().record(
        identity(10),
        await signPolicyDecision(verifier, chain, { ...local, subject: pk(31) }, pk(20), true, now)
      )
    )
    await assert.rejects(
      service().record(
        identity(10),
        await signPolicyDecision(verifier, chain, local, pk(21), true, now)
      )
    )
    await assert.rejects(
      service().record(
        identity(10),
        await signPolicyDecision(verifier, data(32), local, pk(20), true, now)
      )
    )
    await assert.rejects(
      new PolicyDecisionRegistry({ ...options, branch: 'branch-B' }).record(identity(10), allow)
    )
    assert.equal(await service().allows(local), false)
    const replies = await Promise.all(
      [true, true].map(() => service().processBytes(identity(10), encodeCanonical(allow)))
    )
    assert.deepEqual(replies[0], replies[1])
    assert.deepEqual(
      { ...(decodeCanonical(replies[0]) as EpicMap) },
      { challenge: local.challenge, state: 'recorded' }
    )
    const fresh = service()
    assert.equal(await fresh.allows(local), true)
    await assert.rejects(fresh.record(identity(10), decline))
    assert.equal(await fresh.allows({ ...local, policyId: data(6) }), false)
    assert.equal(await fresh.allows({ ...local, subject: pk(31) }), false)
    assert.equal(await fresh.allows({ ...local, attempt: data(7) }), false)
    const other = { ...local, challenge: data(8) }
    await fresh.expect(other)
    await fresh.record(
      identity(10),
      await signPolicyDecision(verifier, chain, other, pk(20), false, now)
    )
    assert.equal(await fresh.allows(other), false)
    covers = false
    await assert.rejects(fresh.allows(local), /certification/)
    assert.equal((await fresh.record(identity(10), allow)).state, 'recorded')
    covers = true
    now = 110
    assert.equal(await fresh.allows(local), false)
    assert.equal((await fresh.record(identity(10), allow)).state, 'recorded')
  } finally {
    store.close()
  }
})
