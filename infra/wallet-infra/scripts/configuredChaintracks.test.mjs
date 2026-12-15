import { test } from 'node:test'
import assert from 'node:assert/strict'
import { configuredChaintracks } from '../out/src/configuredChaintracks.js'

test('only a configured mainnet v2 header service changes the provider', () => {
  const target = 'https://headers.example/chaintracks/v2'
  assert.equal(configuredChaintracks('main'), undefined)
  assert.equal(configuredChaintracks('main', target).supportsReorgEvents, true)
  assert.throws(() => configuredChaintracks('ttn', target))
  for (const url of [
    '',
    'http://headers.example/v2',
    'https://user@headers.example/v2',
    target + '?key=demo',
    target + '#demo',
    'https://headers.example/v1'
  ]) {
    assert.throws(
      () => configuredChaintracks('main', url),
      /WALLET_STORAGE_CHAINTRACKS_URL/
    )
  }
})
