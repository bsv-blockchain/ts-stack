import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createPool, type RowDataPacket } from 'mysql2/promise'
import { deriveLegacyJournalKeys, MySqlAttemptStore } from '../src/server/mysql.js'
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
    const rootPassword = randomBytes(24).toString('hex')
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
      'MYSQL_ROOT_PASSWORD=' + rootPassword,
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
    assert.deepEqual(await servers[1].recoverPending(), { checked: 1, failed: 0 })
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

    const { indexKey, legacyDataKey } = deriveLegacyJournalKeys(key)
    const dataKey = randomBytes(32),
      keys = new Map([
        [0, legacyDataKey],
        [1, dataKey]
      ])
    const prepared = { indexKey, dataKeys: keys, initialVersion: 1, legacySecret: key }
    const rotator = await MySqlAttemptStore.open(pools[0], prepared, false)
    t.after(() => rotator.close())
    await rotator.activateDataKey(1)
    await assert.rejects(rotator.activateDataKey(1), /must increase/)
    await assert.rejects(stores[0].transaction(tx => tx.put('stale-writer', { invalid: true })))
    let next: Uint8Array | undefined,
      rewritten = 0
    do {
      const page = await rotator.rekeyPage(next, 2)
      rewritten += page.rewritten
      next = page.next
    } while (next)
    assert.ok(rewritten > 0)
    const retired = { indexKey, dataKeys: new Map([[1, dataKey]]), initialVersion: 1 }
    const verified = await rotator.verifySnapshot()
    assert.ok(verified.rows > 1)

    // Export the real encrypted table and restore it to an independent database namespace.
    const mysql = (args: string[], input?: string) =>
      execFileSync('docker', ['exec', '-i', '-e', 'MYSQL_PWD=' + rootPassword, id, ...args], {
        input,
        encoding: 'utf8',
        timeout: 30_000
      })
    const dump = mysql([
      'mysqldump',
      '-uroot',
      '--single-transaction',
      '--no-tablespaces',
      '--set-gtid-purged=OFF',
      '--hex-blob',
      'epic',
      'epic_checkout_v1'
    ])
    mysql([
      'mysql',
      '-uroot',
      '-e',
      "CREATE DATABASE epic_restore; GRANT SELECT,INSERT,UPDATE,DELETE ON epic_restore.* TO 'epic'@'%'"
    ])
    mysql(['mysql', '-uroot', 'epic_restore'], dump)
    const restoredPool = createPool({ ...config, database: 'epic_restore' })
    t.after(async () => {
      await restoredPool.end()
    })
    await assert.rejects(
      MySqlAttemptStore.open(restoredPool, { ...retired, indexKey: randomBytes(32) }, false)
    )
    const restored = await MySqlAttemptStore.open(restoredPool, retired, false)
    t.after(() => restored.close())
    assert.deepEqual(await restored.verifySnapshot(verified.sha256), verified)
    const restoredServer = new EpicCheckout({ ...servers[0].options, store: restored })
    assert.deepEqual(await restoredServer.recoverPending(), { checked: 1, failed: 0 })
    assert.equal((await restoredServer.process(payer, signed)).state, 'accepted')
    assert.equal(processorActions, 1)
    await assert.rejects(restored.verifySnapshot(verified.sha256), /fingerprint mismatch/)
  }
)
