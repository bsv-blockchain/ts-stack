import assert from 'node:assert/strict'
import test from 'node:test'
import { configureWalletServiceOptions } from '../infra/wallet-infra/src/outpointProviders.ts'

class CaptureProvider {
  constructor(name, url, transport, mode) {
    Object.assign(this, { name, url, transport, mode })
  }
}
const toolbox = { TeranodeOutpointProvider: CaptureProvider }
const defaults = (chain = 'main') => ({
  chain,
  arcConfig: {},
  arcadeUrl: 'https://broadcaster.example'
})
const config = (entries, extra = {}) => ({
  WALLET_STORAGE_OUTPOINT_CONNECTIONS: JSON.stringify(entries),
  ...extra
})
const primary = {
  name: 'primary',
  url: 'https://one.example/api/v1',
  mode: 'anchored',
  bearerToken: 'first-fixture-token'
}
const recovery = {
  name: 'recovery',
  url: 'https://two.example/api/v1',
  bearerToken: 'second-fixture-token'
}

test('Wallet Storage dispatches primary/recovery in configured order, with bearer tokens confined to each origin', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    calls.push({ input, init })
    return new Response(null, { status: 204 })
  })
  const opts = configureWalletServiceOptions(defaults(), toolbox, config([primary, recovery]))
  const [one, two] = opts.outpointProviders
  assert.deepEqual(
    opts.outpointProviders.map(({ name, url, mode }) => ({ name, url, mode })),
    [
      { name: primary.name, url: primary.url, mode: 'anchored' },
      { name: recovery.name, url: recovery.url, mode: 'bulk' }
    ]
  )
  await one.transport(primary.url + '/utxos/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    redirect: 'follow'
  })
  const request = new Request(recovery.url + '/utxos', { headers: { 'X-Request-Id': 'test' } })
  await two.transport(request)
  assert.deepEqual(
    calls.map(({ init }) => [init.headers.get('authorization'), init.redirect]),
    [
      ['Bearer ' + primary.bearerToken, 'error'],
      ['Bearer ' + recovery.bearerToken, 'error']
    ]
  )
  assert.equal(calls[0].init.headers.get('content-type'), 'application/octet-stream')
  assert.equal(calls[1].init.headers.get('x-request-id'), 'test')
  for (const target of [
    recovery.url,
    'http://one.example/api/v1',
    'https://one.example:444/api/v1'
  ])
    await assert.rejects(one.transport(target), /origin/)
  assert.equal(calls.length, 2)
})

test('a missing provider constructor leaves ordinary defaults usable and fails explicitly on configured deployments', () => {
  for (const value of [undefined, '', '  ']) {
    const options = configureWalletServiceOptions(
      defaults(),
      {},
      { WALLET_STORAGE_OUTPOINT_CONNECTIONS: value }
    )
    assert.equal(options.outpointProviders, undefined)
  }
  assert.throws(
    () => configureWalletServiceOptions(defaults(), {}, config([primary])),
    /Upgrade Wallet Toolbox/
  )
})

test('Wallet Storage accepts bounded operator configuration and rejects malformed credentials and roots without echoing them', () => {
  const apply = setting =>
    configureWalletServiceOptions(defaults(), toolbox, {
      WALLET_STORAGE_OUTPOINT_CONNECTIONS: setting
    })
  assert.throws(() => apply(' '.repeat(32769)), /too large/)
  assert.throws(() => apply('{'), /Expected JSON/)
  for (const entries of [[], null, Array(5).fill(primary)])
    assert.throws(() => apply(JSON.stringify(entries)), /one to four/)
  for (const entries of [
    [primary, primary],
    [{ ...primary, mode: 'auto' }],
    [{ ...primary, name: 'x'.repeat(129) }],
    [{ ...primary, name: 'test\n' }],
    [{ ...primary, bearerToken: 'bad\ncredential' }],
    [{ ...primary, url: 'https://credential@one.example/api/v1' }],
    [{ ...primary, url: 'http://one.example/api/v1' }],
    [{ ...primary, url: 'not-an-url-with-credential' }]
  ])
    assert.throws(
      () => apply(JSON.stringify(entries)),
      error => !error.message.includes('credential')
    )
  const four = [0, 1, 2, 3].map(i => ({
    name: 'source-' + i,
    url: 'http://127.0.0.1:' + (3000 + i)
  }))
  assert.equal(apply(JSON.stringify(four)).outpointProviders.length, 4)
})

test('explorer, legacy ARC, and rate credentials require explicit options and retain existing environment aliases and precedence', () => {
  const disabled = configureWalletServiceOptions(defaults(), toolbox, {})
  for (const field of [
    'arcUrl',
    'arcGorillaPoolUrl',
    'taalApiKey',
    'whatsOnChainApiKey',
    'bitailsApiKey',
    'exchangeratesapiKey'
  ])
    assert.equal(disabled[field], undefined, field)
  const legacy = configureWalletServiceOptions(defaults('test'), toolbox, {
    TAAL_API_KEY: 'fixture-taal',
    WHATSONCHAIN_API_KEY: 'old-woc',
    WALLET_STORAGE_WHATSONCHAIN_API_KEY: 'configured-woc',
    BITAILS_API_KEY: 'fixture-bitails',
    EXCHANGERATESAPI_KEY: 'fixture-rate',
    GORILLAPOOL_ARC_ENABLED: 'true',
    WALLET_STORAGE_GORILLAPOOL_ARC_ENABLED: 'false',
    WALLET_STORAGE_ARCADE_URL: 'https://broadcast.example'
  })
  assert.equal(legacy.arcUrl, 'https://arc-test.taal.com')
  assert.equal(legacy.arcConfig.apiKey, 'fixture-taal')
  assert.equal(legacy.whatsOnChainApiKey, 'configured-woc')
  assert.equal(legacy.bitailsApiKey, 'fixture-bitails')
  assert.equal(legacy.exchangeratesapiKey, 'fixture-rate')
  assert.equal(legacy.arcGorillaPoolUrl, undefined)
  assert.equal(legacy.arcadeUrl, 'https://broadcast.example')
  assert.equal(
    configureWalletServiceOptions(defaults(), toolbox, { GORILLAPOOL_ARC_ENABLED: 'true' })
      .arcGorillaPoolUrl,
    'https://arc.gorillapool.io'
  )
  assert.throws(
    () =>
      configureWalletServiceOptions(defaults(), toolbox, {
        WALLET_STORAGE_GORILLAPOOL_ARC_ENABLED: 'invalid'
      }),
    /must be true or false/
  )
})
