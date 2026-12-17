import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { EpicMap } from '../../src/core/index.js'
import { profileId } from '../../src/profiles/index.js'
import { EpicCheckout, type CheckoutBackend } from '../../src/server/index.js'
import { SqliteAttemptStore } from '../../src/server/sqlite.js'

const [directory, operation, boundary] = process.argv.slice(2)
const payer = '02' + '24'.repeat(32)
const code = new Uint8Array(20).fill(5),
  attempt = new Uint8Array(32).fill(6),
  chain = new Uint8Array(32).fill(7),
  txid = new Uint8Array(32).fill(8),
  delivery = Uint8Array.of(17, 23, 42)
const store = new SqliteAttemptStore(join(directory, 'claims.sqlite'), new Uint8Array(32).fill(3))
const effects = new DatabaseSync(join(directory, 'effects.sqlite'))
effects.exec(
  'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS effects(stage TEXT, outpoint TEXT, PRIMARY KEY (stage, outpoint))'
)
const kill = (stage: string) => {
  if (boundary === stage) process.kill(process.pid, 'SIGKILL')
}
const subject = Buffer.from(txid).toString('hex') + '.1'
function effect(stage: string) {
  effects.prepare('INSERT OR IGNORE INTO effects(stage,outpoint) VALUES (?,?)').run(stage, subject)
  kill(stage)
}

const backend: CheckoutBackend = {
  async resolve() {
    return {
      profile: profileId('1color-invoice'),
      registration: 'marker',
      asset: '9'.repeat(64) + '_0',
      option: false,
      mode: 'direct'
    }
  },
  async authorize() {},
  async preflight() {
    return { txid, vout: 1 }
  },
  async publishOrRecover(claim) {
    assert.deepEqual(claim.delivery, delivery)
    assert.deepEqual(claim.txid, txid)
    assert.equal(claim.vout, 1)
    assert.equal(claim.payer, payer)
    assert.deepEqual(claim.code, code)
    assert.deepEqual(claim.attempt, attempt)
    kill('claimed')
    const prior = effects.prepare("SELECT outpoint FROM effects WHERE stage='processor'").get()
    if (!prior && claim.reconcileOnly) return 'pending'
    if (!prior) effect('processor')
    effect('registration-topic')
    effect('asset-topic')
    effect('wallet')
    return 'accepted'
  }
}
try {
  const checkout = new EpicCheckout({
    store,
    backend,
    chain,
    scheme: 'epic-unsafe',
    now: () => (operation === 'expired' ? 1000 : 100)
  })
  const frame: EpicMap = { code, attempt }
  if (operation === 'submit') {
    assert.equal(
      (await checkout.process(payer, { ...frame, op: 'prepare', amount: '12' })).state,
      'ready'
    )
    const authorization = {
      ...frame,
      op: 'authorize',
      tx: delivery,
      sources: delivery,
      receipt: {}
    }
    assert.equal((await checkout.process(payer, authorization)).state, 'authorized')
    await checkout.process(payer, { ...frame, op: 'submit', delivery })
    kill('recorded')
  } else if (operation === 'worker') {
    const abort = new AbortController()
    const original = checkout.recoverPending.bind(checkout)
    checkout.recoverPending = async (...args) => {
      const result = await original(...args)
      abort.abort()
      return result
    }
    await checkout.runRecovery({
      signal: abort.signal,
      onError: error => {
        throw error
      }
    })
    kill('recorded')
  } else {
    const result = await checkout.recoverPending()
    assert.deepEqual(result, { checked: 1, failed: 0 })
    kill('recorded')
  }
} finally {
  effects.close()
  store.close()
}
