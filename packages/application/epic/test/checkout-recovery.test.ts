import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { EpicCheckout } from '../src/server/index.js'
import { SqliteAttemptStore } from '../src/server/sqlite.js'

const fixture = fileURLToPath(new URL('./fixtures/checkout-crash.ts', import.meta.url))
function run(dir: string, action: string, boundary?: string) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', fixture, dir, action, ...(boundary ? [boundary] : [])],
    { timeout: 15_000, encoding: 'utf8' }
  )
  assert.ifError(result.error)
  assert.equal(result.signal, boundary ? 'SIGKILL' : null, result.stderr)
  if (!boundary) assert.equal(result.status, 0, result.stderr)
}
const attemptKey = [
  'epic-unsafe',
  '07'.repeat(32),
  '05'.repeat(20),
  '02' + '24'.repeat(32),
  '06'.repeat(32)
].join('/')
function recorded(dir: string) {
  const store = new SqliteAttemptStore(join(dir, 'claims.sqlite'), new Uint8Array(32).fill(3))
  try {
    return store.transaction(t => ({
      attempt: t.get(attemptKey),
      guard: t.get('epic-unsafe/' + '07'.repeat(32) + '/credit/' + '08'.repeat(32) + '/1'),
      signed: t.getBytes('delivery/' + attemptKey),
      redundantAuthorization: t.getBytes('auth/' + attemptKey)
    }))
  } finally {
    store.close()
  }
}

test('checkout survives SIGKILL at the claim, processor, both topics, credit and recorded boundaries without a client retry', t => {
  const dir = mkdtempSync(join(tmpdir(), 'epic-process-recovery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  run(dir, 'submit', 'claimed')
  for (const boundary of ['processor', 'registration-topic', 'asset-topic', 'wallet', 'recorded']) {
    assert.equal(recorded(dir).attempt?.phase, 'pending')
    run(dir, 'worker', boundary)
  }
  assert.equal(recorded(dir).attempt?.phase, 'accepted')
  run(dir, 'worker')
  const journal = recorded(dir)
  assert.equal(journal.attempt?.rev, 4)
  assert.deepEqual({ ...journal.guard }, { claimed: true })
  assert.deepEqual(journal.signed, Uint8Array.of(17, 23, 42))
  assert.equal(journal.redundantAuthorization, undefined)
  const effects = new DatabaseSync(join(dir, 'effects.sqlite'))
  try {
    assert.deepEqual(
      effects
        .prepare('SELECT stage FROM effects ORDER BY stage')
        .all()
        .map(row => row.stage),
      ['asset-topic', 'processor', 'registration-topic', 'wallet']
    )
  } finally {
    effects.close()
  }
})

test('restart after the publication deadline does not dispatch a previously unobserved claim', t => {
  const dir = mkdtempSync(join(tmpdir(), 'epic-process-expired-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  run(dir, 'submit', 'claimed')
  run(dir, 'expired')
  assert.equal(recorded(dir).attempt?.phase, 'pending')
  const effects = new DatabaseSync(join(dir, 'effects.sqlite'))
  try {
    assert.equal(effects.prepare('SELECT count(*) AS total FROM effects').get()?.total, 0)
  } finally {
    effects.close()
  }
})

test('retention compacts expired legacy evidence and keeps the pending claim and credit guard', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'epic-process-retention-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  run(dir, 'submit', 'claimed')
  const store = new SqliteAttemptStore(join(dir, 'claims.sqlite'), new Uint8Array(32).fill(3))
  t.after(() => store.close())
  const checkout = new EpicCheckout({
    store,
    chain: new Uint8Array(32).fill(7),
    scheme: 'epic-unsafe',
    now: () => 1000,
    backend: {
      resolve: async () => {
        throw Error('unexpected resolve')
      },
      authorize: async () => {
        throw Error('unexpected authorize')
      },
      preflight: async () => {
        throw Error('unexpected preflight')
      },
      publishOrRecover: async claim => {
        assert.ok(claim.reconcileOnly)
        return 'pending'
      }
    }
  })
  const namespace = 'epic-unsafe/' + '07'.repeat(32)
  store.transaction(t => {
    // Reconstruct a pre-index claim with its legacy credit guard and revision copies.
    const legacy = t.get(attemptKey)!
    delete legacy.recoveryLane
    delete legacy.recoveryEpoch
    delete legacy.retentionIndexed
    t.put(attemptKey, legacy)
    for (const queue of ['recovery/pending', 'retention']) {
      t.delete(namespace + '/' + queue)
      t.delete(namespace + '/' + queue + '/1')
    }
    t.put(namespace + '/credit/' + '08'.repeat(32) + '/1', { owner: attemptKey })
    t.putBytes('auth/' + attemptKey, Uint8Array.of(99))
    t.put(attemptKey + '/revision/1', { state: 'ready', rev: 1 })
    t.put(attemptKey + '/revision/2', { state: 'authorized', rev: 2 })
  })
  assert.deepEqual(await checkout.recoverPending(), { checked: 0, failed: 0 })
  const payer = '02' + '24'.repeat(32),
    code = new Uint8Array(20).fill(5),
    attempt = new Uint8Array(32).fill(6)
  await assert.rejects(
    checkout.indexLegacyAttempt(payer, code, new Uint8Array(32)),
    /missing legacy attempt/
  )
  await checkout.indexLegacyAttempt(payer, code, attempt)
  await checkout.indexLegacyAttempt(payer, code, attempt)
  assert.equal(await checkout.pruneEvidence(399), 0)
  assert.equal(await checkout.pruneEvidence(400), 1)
  const state = store.transaction(t => ({
    auth: t.getBytes('auth/' + attemptKey),
    history: t.get(attemptKey + '/revision/1')
  }))
  assert.equal(state.auth, undefined)
  assert.equal(state.history, undefined)
  assert.deepEqual(await checkout.recoverPending(), { checked: 1, failed: 0 })
  const journal = recorded(dir)
  assert.equal(journal.attempt?.phase, 'pending')
  assert.equal(journal.guard?.claimed, true)
  assert.deepEqual(journal.signed, Uint8Array.of(17, 23, 42))
})

test(
  'supervised recovery repeats and drains an in-flight cycle before shutdown',
  { timeout: 2_000 },
  async t => {
    const store = new SqliteAttemptStore(':memory:')
    t.after(() => store.close())
    const checkout = new EpicCheckout({
      store,
      scheme: 'epic-unsafe',
      chain: new Uint8Array(32),
      now: () => 100,
      backend: {
        resolve: async () => {
          throw Error('unexpected resolve')
        },
        authorize: async () => {
          throw Error('unexpected authorize')
        },
        preflight: async () => {
          throw Error('unexpected preflight')
        },
        publishOrRecover: async () => {
          throw Error('unexpected publish')
        }
      }
    })
    const clock = new AbortController()
    let enter!: () => void, release!: () => void
    const entered = new Promise<void>(resolve => {
        enter = resolve
      }),
      running = new Promise<void>(resolve => {
        release = resolve
      })
    let cycles = 0,
      stopped = false
    checkout.recoverPending = async () => {
      if (++cycles === 2) {
        enter()
        await running
      }
      return { checked: 0, failed: 0 }
    }
    const done = checkout
      .runRecovery({
        signal: clock.signal,
        onError: error => {
          throw error
        },
        intervalMs: 5,
        retentionCutoff: () => 99
      })
      .then(() => {
        stopped = true
      })
    await entered
    clock.abort()
    await Promise.resolve()
    assert.equal(stopped, false)
    release()
    await done
    assert.equal(cycles, 2)
  }
)
