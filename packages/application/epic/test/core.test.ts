import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EpicJournalCertificationCheckpoint } from '../src/wallet/index.js'
import { SqliteEpicStore } from '../src/wallet/sqlite.js'
import fc from 'fast-check'
import { LockingScript, Transaction, Utils } from '@bsv/sdk'
import {
  compare,
  decodeCanonical,
  decodeCode,
  decodePayload,
  encodeBinary,
  encodeCanonical,
  encodeCode,
  EpicFloat,
  MAX_BODY,
  MAX_PAYLOAD,
  outpoint,
  payloadDigest,
  readRegistration,
  registrationScript,
  SignedEpicCertificationGate,
  requireScope,
  type SignedEpicRegisterOptions,
  type EpicMap
} from '../src/core/index.js'
import {
  eligibleLegacyAddress,
  profileId,
  ProfileRegistry,
  reusableCancellationSuffix,
  validateTerms
} from '../src/profiles/index.js'
const raw = (s: string) => Uint8Array.from(Buffer.from(s, 'hex')),
  hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
const recipient = raw('02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9')
const txid = hex(Uint8Array.from({ length: 32 }, (_, i) => 31 - i))
const p = {
  c: outpoint(txid, 7),
  e: raw('0240'),
  p: { url: 'https://pay.example/epic', payee: recipient, profile: profileId('bsv-pay') }
}
const suffix = reusableCancellationSuffix(recipient, p.c)
test('BRC-265 §9 encoding matches literal interimplementation vector', () => {
  const b = encodeCanonical(p),
    d = payloadDigest(b)
  assert.equal(b.length, 161)
  assert.equal(
    hex(suffix),
    '2102b4ade95863bf837bf34550db0adad658b64635edff87bf9b7963ab5e0a51aaeeac'
  )
  assert.equal(hex(d), '1fc0f70dae1ee029d0b56a73d5fa5aab0a0e3200')
  assert.equal(encodeCode(d, 'epic'), 'epic:6pAawKp4tJXTqnPF6v7oenjrUq')
  assert.equal(hex(encodeBinary(d, 'epic')), '455049431fc0f70dae1ee029d0b56a73d5fa5aab0a0e32')
  assert.deepEqual(decodeCode('EPIC:6pAawKp4tJXTqnPF6v7oenjrUq'), { scheme: 'epic', digest: d })
  assert.throws(() => decodeCode('epic:3wKwQW38n7hAiowrJwQTP3JW4RUT'))
  assert.throws(() => decodeCode('epic:SfBJnn2k9SMTUKKBF7T2unt9Pps'))
  assert.throws(() => encodeBinary(d, 'epic-unsafe'))
  const tx = new Transaction()
  tx.addInput({ sourceTXID: txid, sourceOutputIndex: 7 })
  const script = registrationScript(p, suffix)
  assert.equal(hex(script), '4ca1' + hex(b) + '75' + hex(suffix))
  tx.addOutput({ satoshis: 1, lockingScript: LockingScript.fromBinary(Array.from(script)) })
  assert.equal(hex(readRegistration(tx).digest), hex(d))
  assert.deepEqual(new ProfileRegistry().validate(tx, readRegistration(tx)), { intrinsic: false })
  tx.inputs[0].sourceOutputIndex = 0
  assert.throws(() => readRegistration(tx))
  tx.outputs[0].satoshis = 2
  assert.throws(() => readRegistration(tx))
})
test('both URI schemes and all digest lengths round-trip canonically', () => {
  fc.assert(
    fc.property(
      fc.uint8Array({ minLength: 1, maxLength: 20 }).filter(v => v.at(-1) !== 0),
      v => {
        const d = new Uint8Array(20)
        d.set(v)
        for (const scheme of ['epic', 'epic-unsafe'] as const)
          assert.deepEqual(decodeCode(encodeCode(d, scheme)), { scheme, digest: d })
        assert.deepEqual(decodeCode(encodeBinary(d, 'epic')).digest, d)
      }
    )
  )
  for (const x of [
    'epic:0',
    'epic:O',
    'epic:1',
    'epic:2\n',
    'bsv:2',
    'epic:',
    'epic:'.padEnd(42, 'z'),
    raw('455049430100'),
    raw('4501010101')
  ])
    assert.throws(() => decodeCode(x))
})
test('CBOR validates wire types, duplicate keys, text, depth and separate byte limits', () => {
  for (const invalid of [
    '1817',
    '9f01ff',
    'a2616101616102',
    'a2616201616101',
    'a10101',
    '61ff',
    '02ff',
    'f90000',
    'fb7ff0000000000000',
    '1b00',
    'd82a4100'
  ])
    assert.throws(() => decodeCanonical(raw(invalid)))
  assert.equal((decodeCanonical(raw('fb3ff0000000000000')) as EpicFloat).value, 1)
  assert.equal(hex(encodeCanonical(new EpicFloat(1))), 'fb3ff0000000000000')
  assert.throws(() => encodeCanonical(String.fromCharCode(0xd800)))
  const deep: EpicMap = {}
  let curr = deep
  for (let i = 0; i < 66; i++) {
    const next = {}
    curr.a = next
    curr = next
  }
  assert.throws(() => encodeCanonical(deep))
  const p2 = { ...p, i: { blob: new Uint8Array(0) } },
    header = encodeCanonical(p2).length + 4
  p2.i.blob = new Uint8Array(MAX_PAYLOAD - header)
  assert.equal(encodeCanonical(p2, MAX_PAYLOAD).length, MAX_PAYLOAD)
  assert.doesNotThrow(() => decodePayload(encodeCanonical(p2)))
  p2.i.blob = new Uint8Array(p2.i.blob.length + 1)
  assert.throws(() => decodePayload(encodeCanonical(p2)))
  const maxFrame = encodeCanonical(new Uint8Array(MAX_BODY - 5))
  assert.equal(maxFrame.length, MAX_BODY)
  assert.equal((decodeCanonical(maxFrame) as Uint8Array).byteLength, MAX_BODY - 5)
  assert.throws(() => encodeCanonical(new Uint8Array(MAX_BODY - 4)))
  assert.throws(() => decodeCanonical(new Uint8Array(MAX_BODY + 1)))
  for (const mutation of [
    { ...p, x: 1 },
    { ...p, e: new Uint8Array() },
    { ...p, c: new Uint8Array(35) },
    { ...p, i: { memo: '💵'.repeat(126) } }
  ])
    assert.throws(() => decodePayload(encodeCanonical(mutation)))
  assert.equal(compare(encodeCanonical(decodeCanonical(encodeCanonical(p))), encodeCanonical(p)), 0)
})
test('CBOR frames validate the native byte view and isolate returned byte strings', () => {
  const otherInputs: unknown[] = [
    'f6',
    [246],
    new Uint16Array([246]),
    new DataView(new ArrayBuffer(1))
  ]
  for (const other of otherInputs) {
    assert.throws(() => decodeCanonical(other as Uint8Array), /must be a byte array/)
  }
  for (const limit of [-1, 0, 1.5, Number.NaN, MAX_BODY + 1]) {
    assert.throws(() => decodeCanonical(raw('f6'), limit), /size limit/)
  }
  const backing = Buffer.from('ffff420102ffff', 'hex')
  const frame = backing.subarray(2, 5)
  assert.throws(() => decodeCanonical(frame, 2), /exceeds size limit/)
  const decoded = decodeCanonical(frame, 3)
  frame[1] = 3
  assert.deepEqual(decoded, Uint8Array.of(1, 2))
  const foreign = runInNewContext('Uint8Array.of(0xf5)') as Uint8Array
  assert.equal(decodeCanonical(foreign), true)
  const shared = new Uint8Array(new SharedArrayBuffer(1))
  shared[0] = 246
  assert.equal(decodeCanonical(shared), null)
})

test('canonical map keys are own data on null-prototype maps at every depth', () => {
  const keys = ['', '__proto__', 'constructor', 'prototype', 'toString', '🍺']
  const entries = keys.map((key, i) => [key, i] as const)
  const frame = encodeCanonical({ nested: Object.fromEntries(entries) })
  const decoded = decodeCanonical(frame) as EpicMap
  const nested = decoded.nested as EpicMap
  assert.equal(Object.getPrototypeOf(decoded), null)
  assert.equal(Object.getPrototypeOf(nested), null)
  for (const [key, value] of entries) {
    assert.deepEqual(Object.getOwnPropertyDescriptor(nested, key), {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    })
  }
  assert.deepEqual(encodeCanonical(decoded), frame)
  assert.throws(() => decodeCanonical(raw('a20000')), /declared map exceeds remaining buffer/)
})
test('expiry, stages, asset quantities, mandatory unknowns and intrinsic grammar', () => {
  const tip = {
    ...p.p,
    profile: profileId('intrinsic-tip'),
    assets: ['bsv', '0'.repeat(64) + '_0']
  }
  validateTerms(tip, raw('0069'))
  assert.throws(() => validateTerms(tip, raw('51')))
  assert.throws(() => validateTerms({ ...tip, assets: ['bsv', 'bsv'] }, raw('0069')))
  assert.throws(() => validateTerms({ ...p.p, price: '7' }, suffix))
  const exp = { ...p.p, profile: profileId('expiring-pay'), expires: 100 }
  validateTerms(exp, suffix, { now: 99 })
  assert.throws(() => validateTerms(exp, suffix, { now: 100 }))
  const addr = Utils.toBase58Check(Array.from({ length: 20 }, () => 0))
  assert.equal(eligibleLegacyAddress(addr, 0), addr)
  assert.throws(() => eligibleLegacyAddress(addr, 1))
  assert.throws(() => eligibleLegacyAddress(addr, -1))
  assert.throws(
    () => new ProfileRegistry([{ uri: profileId('bsv-pay'), intrinsic: true, validate() {} }])
  )
})
test('TPNIL signed register binds exact scope and retains withdrawal across SQLite restarts', async t => {
  const fixture = JSON.parse(
    await readFile(new URL('./certification-fixtures/tpnil-register.json', import.meta.url), 'utf8')
  )
  assert.equal(fixture.claim, 'LAB_SELF_TEST_ONLY')
  const dir = await mkdtemp(join(tmpdir(), 'epic-register-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const db = join(dir, 'checkpoint.sqlite')
  const encode = (s: string) => new TextEncoder().encode(s)
  let envelope = fixture.active.envelope
  let time = fixture.now
  const scope = fixture.scope
  const first = new SqliteEpicStore(db)
  t.after(() => first.close())
  const options: SignedEpicRegisterOptions = {
    product: scope.product,
    artifactDigest: scope.artifactDigest,
    trust: fixture.anchor,
    now: () => time,
    load: async () => encode(envelope),
    checkpoint: new EpicJournalCertificationCheckpoint(first)
  }
  const gate = new SignedEpicCertificationGate(options)
  const run = (actual = gate) => requireScope(actual, 'epic', scope.profile, scope.role, scope.mode)
  await run()
  await assert.rejects(
    requireScope({ authorize: async () => true }, 'epic', scope.profile, scope.role, scope.mode)
  )
  await assert.rejects(requireScope(gate, 'epic', scope.profile, 'receiver', scope.mode))
  await assert.rejects(requireScope(gate, 'epic', scope.profile, scope.role, 'facilitated'))
  await assert.rejects(
    requireScope(gate, 'epic', profileId('expiring-pay'), scope.role, scope.mode)
  )
  await assert.rejects(
    run(new SignedEpicCertificationGate({ ...options, artifactDigest: 'dd'.repeat(32) }))
  )
  await assert.rejects(
    run(
      new SignedEpicCertificationGate({ ...options, trust: { ...options.trust, minimumEpoch: 42 } })
    )
  )
  time += 86_400
  await assert.rejects(run())
  time = fixture.now
  envelope = fixture.active.envelope.replace(/signature":"./, 'signature":"Z')
  await assert.rejects(run())
  envelope = ' ' + fixture.active.envelope
  await assert.rejects(run())
  envelope = fixture.withdrawn.envelope
  await assert.rejects(run())
  assert.equal(await options.checkpoint.observe({ epoch: 42, digest: '33'.repeat(32) }), false)
  assert.equal(await options.checkpoint.observe(fixture.withdrawn.checkpoint), true)
  const restored = new SqliteEpicStore(db)
  t.after(() => restored.close())
  const restarted = new SignedEpicCertificationGate({
    ...options,
    checkpoint: new EpicJournalCertificationCheckpoint(restored)
  })
  envelope = fixture.active.envelope
  await assert.rejects(run(restarted))
  await assert.rejects(requireScope(undefined, 'epic', scope.profile, scope.role, scope.mode))
  await requireScope(undefined, 'epic-unsafe', scope.profile, scope.role, scope.mode)
})

test('canonical strings retain Unicode scalar values and reject isolated UTF-16 surrogates', () => {
  for (const valid of ['a🍺b', String.fromCodePoint(0xfeff, 0x10ffff), '�']) {
    assert.equal(decodeCanonical(encodeCanonical(valid)), valid)
  }
  for (const invalid of [
    String.fromCharCode(0xd800),
    String.fromCharCode(0xdfff),
    String.fromCharCode(0xd800, 65)
  ]) {
    assert.throws(() => encodeCanonical(invalid), /invalid DAG-CBOR string/)
  }
})
