import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Monitor } from '@bsv/wallet-toolbox'
import { scheduledPolicy } from '../out/src/scheduledPolicy.js'

test('an unsupported dependency cannot silently disable a requested monitor policy', () => {
  for (const role of ['all', 'monitor']) {
    assert.deepEqual(scheduledPolicy(role, false, {}), {})
    assert.throws(
      () => scheduledPolicy(role, true, {}),
      /compatible wallet-toolbox/
    )
    assert.deepEqual(
      scheduledPolicy(role, true, { supportsProvenAncestorPolicy: true }),
      { requireProvenAncestors: true }
    )
  }
  assert.deepEqual(scheduledPolicy('api', true, {}), {})
})

test('the installed package must advertise the policy before it can be requested', () => {
  assert.deepEqual(scheduledPolicy('all', false, Monitor), {})
  if (Monitor.supportsProvenAncestorPolicy === true) {
    assert.equal(
      scheduledPolicy('all', true, Monitor).requireProvenAncestors,
      true
    )
  } else {
    assert.throws(
      () => scheduledPolicy('all', true, Monitor),
      /WALLET_STORAGE_MONITOR_REQUIRE_PROVEN_ANCESTORS/
    )
  }
})
