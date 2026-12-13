import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import {
  configureWalletServiceOptions,
  readMonitorStartupTaskMode,
  readWalletProviderConfig
} from '../infra/wallet-infra/src/outpointProviders.ts'

// The Toolbox is compiled to CommonJS during release. Exercise its source in
// this pre-build contract, using Node's TypeScript erasure for this ESM test.
const parser = new URL(
  '../packages/wallet/wallet-toolbox/src/utility/configuredOutpointProviders.ts',
  import.meta.url
)
const source = stripTypeScriptTypes(readFileSync(parser, 'utf8'))
const { configuredOutpointProviders } = await import(
  'data:text/javascript,' + encodeURIComponent(source)
)

class CaptureProvider {
  constructor(name, url, transport, mode) {
    Object.assign(this, { name, url, transport, mode })
  }
}
const toolbox = {
  TeranodeOutpointProvider: CaptureProvider,
  configuredOutpointProviders,
  StorageKnex: { prototype: { reviewExternalSpendBatch: async () => undefined } }
}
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
    WALLET_STORAGE_LEGACY_PROVIDERS_ENABLED: 'true',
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

test('hosted storage schedules external reconciliation by default and preserves explicit profiles', () => {
  assert.equal(readMonitorStartupTaskMode({}), 'multiuser')
  assert.equal(readMonitorStartupTaskMode({ MONITOR_STARTUP_TASK_MODE: 'none' }), 'none')
  assert.equal(
    readMonitorStartupTaskMode({
      MONITOR_STARTUP_TASK_MODE: 'none',
      WALLET_STORAGE_MONITOR_STARTUP_TASK_MODE: 'default'
    }),
    'default'
  )
  assert.throws(
    () => readMonitorStartupTaskMode({ WALLET_STORAGE_MONITOR_STARTUP_TASK_MODE: 'wrong' }),
    /must be/
  )
})

test('an inherited explorer credential alone cannot enable a deprecated provider', () => {
  const env = {
    TAAL_API_KEY: 'test-taal',
    WALLET_STORAGE_BITAILS_API_KEY: 'test-bitails',
    WHATSONCHAIN_API_KEY: 'test-woc',
    WALLET_STORAGE_ARCADE_URL: 'https://broadcast.example',
    WALLET_STORAGE_ARCADE_CALLBACK_TOKEN: 'callback'
  }
  const configured = readWalletProviderConfig(env)
  assert.equal(configured.hasLegacyKeys, true)
  assert.equal(configured.legacyEnabled, false)
  const opts = configureWalletServiceOptions(defaults(), toolbox, env)
  for (const field of ['arcUrl', 'taalApiKey', 'whatsOnChainApiKey', 'bitailsApiKey'])
    assert.equal(opts[field], undefined)
  assert.equal(opts.arcadeConfig.callbackToken, 'callback')
  assert.throws(
    () => readWalletProviderConfig({ WALLET_STORAGE_LEGACY_PROVIDERS_ENABLED: 'typo' }),
    /must be/
  )
})

test('a scanner-free deployment rejects an older Toolbox before starting instead of silently retaining legacy defaults', () => {
  const env = {
    WALLET_STORAGE_LEGACY_PROVIDERS_ENABLED: 'false',
    WALLET_STORAGE_TAAL_ARC_URL: 'https://old.example',
    WALLET_STORAGE_GORILLAPOOL_ARC_URL: 'https://old.example',
    GORILLAPOOL_ARC_ENABLED: 'true'
  }
  for (const peer of [
    {},
    { TeranodeOutpointProvider: CaptureProvider },
    { configuredOutpointProviders },
    { configuredOutpointProviders, TeranodeOutpointProvider: CaptureProvider }
  ]) {
    assert.throws(
      () => configureWalletServiceOptions(defaults(), peer, env),
      /Upgrade Wallet Toolbox/
    )
  }
  const options = configureWalletServiceOptions(defaults(), toolbox, env)
  assert.equal(options.arcUrl, undefined)
  assert.equal(options.arcGorillaPoolUrl, undefined)
  assert.equal(options.arcadeUrl, 'https://broadcaster.example')
})
