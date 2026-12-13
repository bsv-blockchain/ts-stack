import assert from 'node:assert/strict'
import test from 'node:test'
import { PrivateKey } from '@bsv/sdk'
import {
  readBooleanEnv,
  readMandalaRuntimeConfiguration,
  readPropagationConfig,
  configureProofRecovery
} from './securityConfig.js'

const key = (value: number): string => value.toString(16).padStart(64, '0')

test('boolean configuration rejects ambiguous values instead of weakening a true default', () => {
  assert.equal(readBooleanEnv({}, 'STRICT_MODE', true), true)
  assert.equal(readBooleanEnv({ STRICT_MODE: 'false' }, 'STRICT_MODE', true), false)
  assert.equal(readBooleanEnv({ STRICT_MODE: '0' }, 'STRICT_MODE', true), false)
  assert.throws(
    () => readBooleanEnv({ STRICT_MODE: 'treu' }, 'STRICT_MODE', true),
    /must be one of/
  )
})

test('Mandala remains disabled without privileged configuration', () => {
  assert.deepEqual(readMandalaRuntimeConfiguration({}, key(1)), { enabled: false })
})

test('Mandala requires independent authority roots and explicit screening data', () => {
  assert.throws(
    () =>
      readMandalaRuntimeConfiguration(
        {
          MANDALA_ENABLED: 'true',
          MANDALA_VERIFIER_PRIVATE_KEY: key(1),
          MANDALA_ADMIN_PRIVATE_KEY: key(2),
          MANDALA_STATIC_DENYLIST_JSON: '[]'
        },
        key(1)
      ),
    /must be independent/
  )
  assert.throws(
    () =>
      readMandalaRuntimeConfiguration(
        {
          MANDALA_ENABLED: 'true',
          MANDALA_VERIFIER_PRIVATE_KEY: key(2),
          MANDALA_ADMIN_PRIVATE_KEY: key(3)
        },
        key(1)
      ),
    /MANDALA_STATIC_DENYLIST_JSON/
  )
})

test('Mandala validates and canonicalizes its explicit static denylist', () => {
  const sanctioned = PrivateKey.fromHex(key(4)).toPublicKey().toString().toUpperCase()
  const config = readMandalaRuntimeConfiguration(
    {
      MANDALA_ENABLED: 'true',
      MANDALA_VERIFIER_PRIVATE_KEY: key(2),
      MANDALA_ADMIN_PRIVATE_KEY: key(3),
      MANDALA_STATIC_DENYLIST_JSON: JSON.stringify([sanctioned])
    },
    key(1)
  )
  assert.equal(config.enabled, true)
  if (config.enabled) {
    assert.deepEqual(config.sanctionedIdentityKeys, [sanctioned.toLowerCase()])
  }

  assert.throws(
    () =>
      readMandalaRuntimeConfiguration(
        {
          MANDALA_ENABLED: 'true',
          MANDALA_VERIFIER_PRIVATE_KEY: key(2),
          MANDALA_ADMIN_PRIVATE_KEY: key(3),
          MANDALA_STATIC_DENYLIST_JSON: '["not-a-key"]'
        },
        key(1)
      ),
    /compressed secp256k1/
  )
})

test('public broadcasts and headers default to the same network without ARC credentials', () => {
  for (const network of ['main', 'test', 'ttn'] as const) {
    const part = { main: '', test: 'testnet-', ttn: 'ttn-' }[network]
    const expected = `https://arcade-v2-${part}us-1.bsvblockchain.tech`
    assert.deepEqual(readPropagationConfig({}, network), {
      arcadeUrl: expected,
      chaintracksUrl: expected,
      arcApiKey: undefined
    })
  }
  const env = {
    ARCADE_URL: 'https://primary.example',
    CHAINTRACKS_URL: 'https://headers.example',
    ARC_API_KEY: 'unused'
  }
  assert.deepEqual(readPropagationConfig(env, 'test'), {
    arcadeUrl: env.ARCADE_URL,
    chaintracksUrl: env.CHAINTRACKS_URL,
    arcApiKey: undefined
  })
  assert.equal(
    readPropagationConfig({ ARCADE_URL: env.ARCADE_URL, USE_ARCADE_CHAINTRACKS: 'false' }, 'test')
      .chaintracksUrl,
    'https://arcade-v2-testnet-us-1.bsvblockchain.tech'
  )
})

test('legacy ARC requires explicit authorization and cannot transfer old credentials to a new provider', () => {
  const legacy = { ARC_API_KEY: 'legacy-key', OVERLAY_LEGACY_PROVIDERS_ENABLED: 'true' }
  assert.throws(() => readPropagationConfig({ ARC_API_KEY: 'old' }, 'main'), /rotate/)
  assert.throws(() => readPropagationConfig({ ARCADE_API_KEY: 'old' }, 'main'), /ARCADE_URL/)
  assert.throws(() => readPropagationConfig(legacy, 'ttn'), /main or test/)
  assert.equal(readPropagationConfig(legacy, 'main').arcadeUrl, undefined)
  assert.equal(
    readPropagationConfig({ ...legacy, ARCADE_URL: 'https://primary.example' }, 'main').arcApiKey,
    'legacy-key'
  )
})

test('scheduled recovery uses only safe peers and refuses accidental legacy eviction on old releases', () => {
  const calls: unknown[] = []
  const host = {
    configureProofRecovery: (config: unknown) => {
      calls.push(config)
    }
  }
  const warn = (message: string) => {
    calls.push(message)
  }
  assert.equal(configureProofRecovery(host, true, undefined, undefined, warn), 60000)
  assert.deepEqual(calls.shift(), { intervalMs: 60000, fallbackUrl: undefined })
  assert.equal(configureProofRecovery({}, true, undefined, undefined, warn), 0)
  assert.match(String(calls.shift()), /unavailable/)
  assert.throws(() => configureProofRecovery({}, true, 1000, undefined, warn), /Upgrade/)
  assert.throws(
    () => configureProofRecovery({}, true, undefined, 'https://recovery.example', warn),
    /Upgrade/
  )
  assert.throws(() => configureProofRecovery(host, false, 1000, undefined, warn), /needs/)
  assert.equal(configureProofRecovery(host, false, 1000, 'https://recovery.example', warn), 1000)
  assert.deepEqual(calls.shift(), { intervalMs: 1000, fallbackUrl: 'https://recovery.example' })
  assert.equal(configureProofRecovery({}, true, 0, undefined, warn), 0)
  assert.deepEqual(calls, [])
})
