import assert from 'node:assert/strict'
import test from 'node:test'
import { LockingScript, PrivateKey, Transaction } from '@bsv/sdk'
import {
  decodeCode,
  encodeCode,
  outpoint,
  readRegistration,
  registrationScript
} from '../src/core/index.js'
import { profileId, ProfileRegistry, reusableCancellationSuffix } from '../src/profiles/index.js'
import {
  createNodeEpicFetch,
  createPlatformEpicFetch,
  requireEpicPublicTransport
} from '../src/protocol/index.js'
import { verifyEpicBeneficiary } from '../src/wallet/beneficiary.js'

const target = new URL('https://merchant.example/checkout')

test('the platform transport pins every connection to a fresh public DNS result and rejects redirects', async () => {
  let addresses = ['1.1.1.1'],
    peer = addresses[0],
    status = 200,
    redirected = false,
    lookups = 0,
    connections = 0
  const transport = createPlatformEpicFetch({
    async resolve(hostname) {
      assert.equal(hostname, target.hostname)
      lookups++
      return addresses
    },
    async connect(url, approved, init) {
      assert.equal(url.href, target.href)
      assert.ok(Object.isFrozen(approved))
      assert.deepEqual([...approved], addresses)
      assert.equal(init.redirect, 'error')
      assert.equal(init.credentials, 'omit')
      assert.equal(init.method, 'POST')
      assert.equal(init.body, 'fixture')
      connections++
      const response = new Response('checked', { status })
      Object.defineProperty(response, 'redirected', { value: redirected })
      return { address: peer, response }
    }
  })
  const send = () =>
    transport(target, {
      method: 'POST',
      body: 'fixture',
      redirect: 'follow',
      credentials: 'include'
    })
  requireEpicPublicTransport(transport)
  assert.throws(() => requireEpicPublicTransport(fetch), /public-only socket transport/)
  assert.equal(await (await send()).text(), 'checked')
  addresses = ['8.8.8.8']
  await assert.rejects(send(), /address was not approved/)
  peer = addresses[0]
  assert.equal(await (await send()).text(), 'checked')
  for (const unapproved of [[], ['1.1.1.1', '127.0.0.1'], ['::1'], Array(33).fill('1.1.1.1')]) {
    addresses = unapproved
    await assert.rejects(send(), /non-public DNS answer/)
  }
  assert.equal(connections, 3)
  addresses = [peer]
  status = 307
  await assert.rejects(send(), /refused a redirect/)
  status = 200
  redirected = true
  await assert.rejects(send(), /refused a redirect/)
  assert.equal(lookups, 9)
  assert.equal(connections, 5)
  await assert.rejects(
    transport(new Request(target, { method: 'POST', body: 'fixture' })),
    /requires a URL and explicit request options/
  )
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(transport(target, { signal: aborted.signal }), { name: 'AbortError' })
  assert.equal(lookups, 9)
})

test('the Node transport rejects IP literals and insecure endpoints before opening a connection', async () => {
  const transport = createNodeEpicFetch()
  requireEpicPublicTransport(transport)
  await assert.rejects(transport('https://127.0.0.1/checkout'), /invalid endpoint host/)
  await assert.rejects(transport('http://merchant.example/checkout'), /invalid HTTPS URL/)
})

test('a valid replacement QR cannot change the intended beneficiary or independent route', () => {
  const recipient = new PrivateKey(13).toPublicKey(),
    attacker = new PrivateKey(14).toPublicKey()
  const intended = {
    identityKey: recipient.toString(),
    displayName: 'Test Merchant',
    origins: [target.origin]
  }
  // Model the scanner input as the canonical EPIC URI for a valid reusable registration.
  const scanned = (owner: string, endpoint: string) => {
    const txid = '66'.repeat(32)
    const point = outpoint(txid, 0)
    const payee = Uint8Array.from(Buffer.from(owner, 'hex'))
    const terms = { payee, url: endpoint, profile: profileId('bsv-pay') }
    const tx = new Transaction()
    tx.addInput({ sourceTXID: txid, sourceOutputIndex: 0 })
    tx.addOutput({
      satoshis: 1,
      lockingScript: LockingScript.fromBinary(
        registrationScript({ c: point, p: terms }, reusableCancellationSuffix(payee, point))
      )
    })
    const registration = readRegistration(tx)
    new ProfileRegistry().validate(tx, registration)
    const qr = encodeCode(registration.digest, 'epic')
    assert.deepEqual(decodeCode(qr).digest, registration.digest)
    return { qr, payee, endpoint }
  }
  const legitimate = scanned(recipient.toString(), target.href)
  const approved = verifyEpicBeneficiary(intended, legitimate.payee, legitimate.endpoint)
  assert.deepEqual(approved, intended)
  intended.origins[0] = 'https://changed.example'
  assert.deepEqual(approved.origins, [target.origin])
  for (const substitution of [
    scanned(attacker.toString(), target.href),
    scanned(recipient.toString(), 'https://replacement.example/checkout')
  ]) {
    assert.notEqual(substitution.qr, legitimate.qr)
    assert.throws(
      () => verifyEpicBeneficiary(approved, substitution.payee, substitution.endpoint),
      /unrecognized EPIC beneficiary/
    )
  }
  assert.throws(() => verifyEpicBeneficiary(undefined, legitimate.payee, legitimate.endpoint))
})
