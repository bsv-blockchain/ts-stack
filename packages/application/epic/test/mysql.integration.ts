import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createPool, type RowDataPacket } from 'mysql2/promise'
import { MySqlAttemptStore } from '../src/server/mysql.js'
import { EpicCheckout, type CheckoutBackend } from '../src/server/index.js'
import { profileId } from '../src/profiles/index.js'
import { PrivateKey } from '@bsv/sdk/primitives'
const image = 'mysql@sha256:869218921e61d6c3c89820955d63cca42971f0e3e6c1e2792247bbd944ebc6e9'
const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000 }).trim()
test(
  'two independent checkout servers serialize invoice claims and recover one encrypted credit in InnoDB',
  { timeout: 150_000 },
  async t => {
    const password = randomBytes(24).toString('hex')
    const id = docker(
      'run',
      '--rm',
      '--pull=never',
      '-d',
      '-p',
      '127.0.0.1::3306',
      '--tmpfs',
      '/var/lib/mysql:rw,size=1200m',
      '-e',
      'MYSQL_ROOT_PASSWORD=' + randomBytes(24).toString('hex'),
      '-e',
      'MYSQL_DATABASE=epic',
      '-e',
      'MYSQL_USER=epic',
      '-e',
      'MYSQL_PASSWORD=' + password,
      image,
      '--max-allowed-packet=96M'
    )
    t.after(() => {
      docker('rm', '-f', id)
    })
    const port = Number(docker('port', id, '3306/tcp').split(':').at(-1))
    const config = {
      host: '127.0.0.1',
      port,
      user: 'epic',
      password,
      database: 'epic',
      connectionLimit: 8
    }
    const pools = [createPool(config), createPool(config)]
    t.after(async () => {
      await Promise.all(pools.map(p => p.end()))
    })
    for (let i = 0; ; i++) {
      try {
        await pools[0].execute('SELECT 1')
        break
      } catch (error) {
        if (i >= 180) throw error
        await delay(500)
      }
    }
    const key = randomBytes(32),
      stores = await Promise.all(pools.map(pool => MySqlAttemptStore.open(pool, key)))
    t.after(() => {
      stores.forEach(s => s.close())
    })
    const payer = new PrivateKey(2).toPublicKey().toString(),
      chain = new Uint8Array(32),
      code = new Uint8Array(20).fill(3)
    const profile = profileId('bsv-invoice'),
      txid = new Uint8Array(32).fill(7),
      release = Uint8Array.of(24)
    let processorActions = 0
    const backend: CheckoutBackend = {
      resolve: async () => ({
        profile,
        mode: 'direct',
        option: false,
        registration: 'test-marker',
        asset: 'bsv',
        amount: '15'
      }),
      authorize: async () => {},
      preflight: async () => ({ txid, vout: 0 }),
      publishOrRecover: async ({ reconcileOnly }) => {
        if (!reconcileOnly && processorActions === 0) {
          processorActions++
          throw Error('lost reply after acceptance')
        }
        return processorActions === 1 ? 'accepted' : 'pending'
      }
    }
    const servers = stores.map(
      store =>
        new EpicCheckout({
          store,
          chain,
          branch: 'local regtest',
          scheme: 'epic-unsafe',
          backend,
          now: () => 100
        })
    )
    const frames = Array.from({ length: 12 }, (_, n) => ({
      op: 'prepare',
      attempt: new Uint8Array(32).fill(n + 1),
      amount: '15',
      code
    }))
    const replies = await Promise.all(frames.map((f, i) => servers[i % 2].process(payer, f)))
    assert.equal(replies.filter(r => r.state === 'ready').length, 1)
    assert.equal(replies.filter(r => r.reason === 'invoice-busy').length, 11)
    const attempt = frames[replies.findIndex(r => r.state === 'ready')].attempt
    assert.equal(
      (
        await servers[0].process(payer, {
          op: 'authorize',
          attempt,
          code,
          tx: release,
          sources: release,
          receipt: {}
        })
      ).state,
      'authorized'
    )
    const signed = { op: 'submit', attempt, code, delivery: release }
    assert.equal((await servers[0].process(payer, signed)).state, 'pending')
    assert.equal(
      (await servers[1].process(payer, { op: 'status', attempt, code })).state,
      'accepted'
    )
    assert.equal((await servers[1].process(payer, signed)).state, 'accepted')
    assert.equal(processorActions, 1)
    const [rows] = await pools[0].execute<RowDataPacket[]>(
      'SELECT ciphertext FROM epic_checkout_v1'
    )
    assert.ok(
      Array.isArray(rows) &&
        rows.every(row => !Buffer.from(row.ciphertext).includes(Buffer.from(payer)))
    )
    await assert.rejects(MySqlAttemptStore.open(pools[1], randomBytes(32), false))
  }
)
