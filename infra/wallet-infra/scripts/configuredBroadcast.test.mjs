import { test } from 'node:test'
import assert from 'node:assert/strict'
import { configureNetworkAcceptance } from '../out/src/configuredBroadcast.js'

test('default policy preserves provider options including absent providers', () => {
  const options = { arcConfig: { apiKey: 'sample' } }
  const before = structuredClone(options)
  configureNetworkAcceptance(options, false)
  assert.deepEqual(options, before)
})

test('network acceptance covers Arcade and both ARC fallbacks without changing credentials', () => {
  const options = {
    arcConfig: { apiKey: 'first' },
    arcadeConfig: { callbackToken: 'example', apiKey: 'second' }
  }
  const before = structuredClone(options)
  configureNetworkAcceptance(options, true)
  for (const key of ['arcConfig', 'arcGorillaPoolConfig', 'arcadeConfig']) {
    assert.deepEqual(options[key], {
      ...before[key],
      requireNetworkAcceptance: true
    })
  }
})

import { Services } from '@bsv/wallet-toolbox'
import { createBroadcastServices } from '../out/src/configuredBroadcast.js'

for (const chain of ['main', 'test', 'ttn']) {
  test(
    chain +
      ' requires evidence on every fallback without removing explorer reads',
    () => {
      const options = Services.createDefaultOptions(chain)
      const providers = services =>
        services.postBeefServices.services.map(s => s.name)
      const reads = services =>
        services.getScriptHashHistoryServices.services.map(s => s.name)
      const original = new Services(options)
      assert.deepEqual(
        providers(createBroadcastServices(options, false)),
        providers(original)
      )
      const strict = createBroadcastServices(options, true)
      assert.deepEqual(
        providers(strict),
        providers(original).filter(
          name => !['Bitails', 'WhatsOnChain'].includes(name)
        )
      )
      assert.ok(strict.postBeefServicesCount > 0)
      assert.deepEqual(reads(strict), reads(original))
    }
  )
}

test('strict startup fails when only explorers are configured', () => {
  const options = Services.createDefaultOptions('main')
  options.arcUrl = ''
  options.arcGorillaPoolUrl = undefined
  options.arcadeUrl = undefined
  assert.throws(
    () => createBroadcastServices(options, true),
    /requires Arcade or ARC/
  )
})
