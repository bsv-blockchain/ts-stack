const assert = require('node:assert/strict')
const { test } = require('node:test')
const { StorageUtils } = require('@bsv/sdk')
const { Storage } = require('@google-cloud/storage')
const { PassThrough, Readable } = require('node:stream')
const axios = require('axios')
process.env.HOSTING_DOMAIN = 'https://uhrp.example'
process.env.ADMIN_TOKEN = 'a'.repeat(32)
const { buildAdvertiseRequest, hashToUhrpUrl, notifier } = require('./notifier')

test('hashToUhrpUrl uses the maintained SDK Base58Check implementation', () => {
  const hash = Buffer.from(Array.from({ length: 32 }, (_, index) => index))
  assert.equal(
    hashToUhrpUrl(hash),
    StorageUtils.getURLForHash([...hash])
  )
})

test('advertise requests keep the admin token out of the body', () => {
  const token = 'a'.repeat(32)
  const request = buildAdvertiseRequest({
    hostingDomain: 'https://uhrp.example',
    adminToken: token,
    uhrpUrl: 'uhrp://example',
    uploaderIdentityKey: 'identity',
    objectIdentifier: 'object',
    expiryTime: 123,
    fileSize: 456
  })

  assert.equal(request.url, 'https://uhrp.example/advertise')
  assert.equal(request.config.headers.Authorization, `Bearer ${token}`)
  assert.equal(request.config.maxRedirects, 0)
  assert.equal(request.config.timeout, 15_000)
  assert.equal(Object.hasOwn(request.body, 'adminToken'), false)
})

test('advertise requests reject short admin tokens', () => {
  assert.throws(
    () => buildAdvertiseRequest({
      hostingDomain: 'https://uhrp.example',
      adminToken: 'short',
      uhrpUrl: 'uhrp://example',
      uploaderIdentityKey: 'identity',
      objectIdentifier: 'object',
      expiryTime: 123,
      fileSize: 456
    }),
    /at least 32/
  )
})

test('advertise requests reject unsafe callback origins', () => {
  assert.throws(
    () => buildAdvertiseRequest({
      hostingDomain: 'https://user:secret@uhrp.example/path',
      adminToken: 'a'.repeat(32),
      uhrpUrl: 'uhrp://example',
      uploaderIdentityKey: 'identity',
      objectIdentifier: 'object',
      expiryTime: 123,
      fileSize: 456
    }),
    /credential-free HTTPS origin/
  )
})

const event = { name: 'cdn/abc', bucket: 'fixture-bucket', generation: '9007199254740997', size: '3' }
const metadata = {
  ...event, metadata: { uploaderidentitykey: 'identity' }, customTime: '2030-01-01T00:00:00Z'
}

function fixture (t, file) {
  t.mock.method(console, 'log', () => {})
  t.mock.method(Storage.prototype, 'bucket', () => ({ file: () => file }))
  return t.mock.method(axios, 'post', async () => {})
}

test('generation-aware and legacy events keep the expected callback shape', async t => {
  const post = fixture(t, {
    interceptors: [],
    getMetadata: async () => [metadata],
    createReadStream: () => Readable.from(['abc'])
  })
  await notifier(event, {})
  await notifier({ ...event, generation: undefined }, {})
  const [current, legacy] = post.mock.calls.map(call => call.arguments[1])
  assert.deepEqual(current, { ...legacy, objectGeneration: event.generation })
  assert.equal(Object.hasOwn(legacy, 'objectGeneration'), false)
  assert.equal(current.expiryTime, Date.parse(metadata.customTime) / 1000)
})

test('stale, malformed or changed objects cannot trigger an advertisement', async t => {
  const file = {
    interceptors: [],
    getMetadata: async () => [metadata],
    createReadStream: () => Readable.from(['abc'])
  }
  const post = fixture(t, file)
  for (const generation of [0, '0', '9e9', Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(notifier({ ...event, generation }, {}), /Invalid finalized object generation/)
  }
  await assert.rejects(notifier({ ...event, generation: '7' }, {}), /generation changed/)
  await assert.rejects(notifier({ ...event, size: '4' }, {}), /size changed/)
  const complete = file.createReadStream
  file.createReadStream = () => Readable.from(['a'])
  await assert.rejects(notifier(event, {}), /Incomplete finalized object read/)
  file.createReadStream = () => Readable.from(['abcd'])
  await assert.rejects(notifier(event, {}), /size changed while reading/)
  file.createReadStream = complete
  for (const delta of [{ generation: '8' }, { size: '4' }, { metadata: { uploaderidentitykey: 'other' } }]) {
    let first = true
    file.getMetadata = async () => {
      if (!first) return [{ ...metadata, ...delta }]
      first = false
      return [metadata]
    }
    await assert.rejects(notifier(event, {}), /changed while reading/)
  }
  assert.equal(post.mock.callCount(), 0)
})

test('the installed storage client pins metadata and media to the exact event generation', async t => {
  const client = new Storage({ projectId: 'offline-fixture' })
  const file = client.bucket(event.bucket).file(event.name)
  const requests = []
  client.makeAuthenticatedRequest = (options, callback) => {
    requests.push(options.qs)
    if (!options.shouldReturnStream) return callback(null, structuredClone(metadata), {})
    const stream = new PassThrough()
    queueMicrotask(() => stream.destroy(new Error('interrupted media read')))
    return stream
  }
  const post = fixture(t, file)
  await assert.rejects(notifier(event, {}), /interrupted media read/)
  assert.deepEqual(requests.map(q => [q.alt, q.ifGenerationMatch]), [
    [undefined, event.generation], ['media', event.generation]
  ])
  assert.equal(post.mock.callCount(), 0)
})
