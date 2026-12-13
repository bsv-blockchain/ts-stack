// Run a built Wallet Storage service against a disposable loopback MySQL 8 server.
// Usage: MYSQL_PORT=3306 node e2e/explorer-migration/mysql-proof-recovery.mjs [compiled service directory]
// The service directory supplies its own compiled entrypoint, Toolbox and SDK. The
// account (MYSQL_USER / MYSQL_PASSWORD) must be able to create a temporary database.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const serviceDirectory = resolve(
  process.argv[2] ?? fileURLToPath(new URL('../../infra/wallet-infra', import.meta.url))
)
const requireService = createRequire(resolve(serviceDirectory, 'package.json'))
const { Beef, CachedKeyDeriver, PrivateKey, Script, Transaction, Utils } =
  requireService('@bsv/sdk')
const {
  MockServices,
  Monitor,
  ScriptTemplateBRC29,
  StorageClient,
  StorageKnex,
  Wallet,
  WalletStorageManager
} = requireService('@bsv/wallet-toolbox')
assert.equal(
  typeof StorageKnex.prototype.reviewExternalSpendBatch,
  'function',
  'Rebuild the service with the candidate Wallet Toolbox'
)
const { knex } = requireService('knex')
const connection = {
  host: '127.0.0.1',
  port: Number(process.env.MYSQL_PORT ?? 3306),
  user: process.env.MYSQL_USER ?? 'root',
  password: process.env.MYSQL_PASSWORD ?? ''
}
const database = `proof_recovery_${randomUUID().replaceAll('-', '')}`
const admin = knex({ client: 'mysql2', connection, pool: { min: 0, max: 1 } })
const db = knex({
  client: 'mysql2',
  connection: { ...connection, database },
  pool: { min: 0, max: 4 }
})
const serverKey = PrivateKey.fromRandom()
const serverIdentityKey = serverKey.toPublicKey().toString()
const workDirectory = await mkdtemp(resolve(tmpdir(), 'wallet-storage-proof-'))
let child
let created = false

async function serve() {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  await new Promise(resolve => socket.close(resolve))
  child = spawn(
    process.execPath,
    [
      '--import',
      pathToFileURL(resolve(serviceDirectory, 'out/src/telemetry.js')).href,
      resolve(serviceDirectory, 'out/src/index.js')
    ],
    {
      cwd: workDirectory,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: {
        PATH: process.env.PATH,
        ...(process.env.TS_STACK_LEGACY_LOG
          ? {
              NODE_OPTIONS: process.env.NODE_OPTIONS,
              TS_STACK_LEGACY_LOG: process.env.TS_STACK_LEGACY_LOG
            }
          : {}),
        NODE_ENV: 'test',
        OTEL_SDK_DISABLED: 'true',
        HTTP_PORT: String(port),
        SERVER_PRIVATE_KEY: serverKey.toHex(),
        BSV_NETWORK: 'mock',
        WALLET_INFRA_ROLE: 'api',
        ENABLE_NGINX: 'false',
        WALLET_STORAGE_BIND_HOST: '127.0.0.1',
        KNEX_DB_CONNECTION: JSON.stringify({ ...connection, database }),
        WALLET_STORAGE_LOG_RPC_REQUESTS: 'false'
      }
    }
  )
  const url = `http://127.0.0.1:${port}`
  async function waitUntilReady(attempt) {
    assert.equal(child.exitCode, null, 'Wallet Storage exited during startup')
    const ready = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(500) }).catch(
      () => undefined
    )
    if (ready?.ok) return url
    if (attempt >= 299) throw new Error('Wallet Storage did not become ready')
    await delay(100)
    return waitUntilReady(attempt + 1)
  }
  return waitUntilReady(0)
}

// Mine a wallet payment and deliver its BRC-29 receipt through the authenticated API.
async function fund(wallet, network) {
  const height = await network.getHeight()
  async function mineRemaining(count) {
    if (count <= 0) return
    await network.mineBlock()
    return mineRemaining(count - 1)
  }
  await mineRemaining(105 - height)
  const coinbase = await db('mockchain_utxos')
    .where({ isCoinbase: true, spentByTxid: null })
    .where('blockHeight', '<=', (await network.getHeight()) - 100)
    .orderBy('blockHeight')
    .first()
  const source = Transaction.fromBinary(
    Array.from((await network.storage.getTransaction(coinbase.txid)).rawTx)
  )
  const derivationPrefix = Utils.toBase64(new Uint8Array(16).fill(21)),
    derivationSuffix = Utils.toBase64(new Uint8Array(16).fill(22))
  const keys = wallet.getClientChangeKeyPair()
  const template = new ScriptTemplateBRC29({
    derivationPrefix,
    derivationSuffix,
    keyDeriver: wallet.keyDeriver
  })
  const payment = new Transaction()
  payment.addInput({
    sourceTransaction: source,
    sourceOutputIndex: 0,
    unlockingScript: new Script(),
    sequence: 0xffffffff
  })
  payment.addOutput({
    satoshis: 1000000,
    lockingScript: template.lock(keys.privateKey, keys.publicKey)
  })
  const txid = payment.id('hex')
  const submission = new Beef()
  submission.mergeRawTx(
    source.toUint8Array(),
    submission.mergeBump((await network.getMerklePath(coinbase.txid)).merklePath)
  )
  submission.mergeRawTx(payment.toUint8Array())
  assert.equal((await network.postBeef(submission, [txid]))[0].status, 'success')
  await network.mineBlock()
  const proof = (await network.getMerklePath(txid)).merklePath
  const receipt = new Beef()
  receipt.mergeRawTx(payment.toUint8Array(), receipt.mergeBump(proof))
  const result = await wallet.internalizeAction({
    tx: receipt.toBinaryAtomic(txid),
    description: 'Receive MySQL reorg test payment',
    outputs: [
      {
        outputIndex: 0,
        protocol: 'wallet payment',
        paymentRemittance: {
          derivationPrefix,
          derivationSuffix,
          senderIdentityKey: wallet.identityKey
        }
      }
    ]
  })
  assert.equal(result.accepted, true)
  return { txid, height: proof.blockHeight, payment, template, keys }
}

// Spend a new receipt completely outside Wallet Storage. No callback, action or
// local transaction row tells the monitor who spent it.
async function externalSpend(wallet, network, monitorOptions) {
  const { txid, payment, template, keys } = await fund(wallet, network)
  const original = await db('outputs').where({ txid, vout: 0 }).first()
  assert.equal(Boolean(original.spendable), true)
  const external = new Transaction()
  external.addInput({
    sourceTransaction: payment,
    sourceOutputIndex: 0,
    unlockingScriptTemplate: template.unlock(keys.privateKey, keys.publicKey),
    sequence: 0xffffffff
  })
  external.addOutput({ satoshis: 990000, lockingScript: Script.fromHex('51') })
  await external.sign()
  const spender = external.id('hex')
  const submission = new Beef()
  submission.mergeRawTx(
    payment.toUint8Array(),
    submission.mergeBump((await network.getMerklePath(txid)).merklePath)
  )
  submission.mergeRawTx(external.toUint8Array())
  assert.equal((await network.postBeef(submission, [spender]))[0].status, 'success')
  await network.mineBlock()
  assert.equal(await db('transactions').where({ txid: spender }).first(), undefined)
  async function review() {
    const monitor = new Monitor({ ...monitorOptions, startupTaskMode: 'multiuser' })
    monitor.lastNewHeader = await network.storage.getChainTip()
    return await monitor.runTask('ReviewConfirmedSpends')
  }
  const first = await review()
  assert.match(first, /external=complete/)
  assert.ok(await db('proven_txs').where({ txid: spender }).first(), 'retain proof before pruning')
  const readCoin = () => db('outputs').where({ outputId: original.outputId }).first()
  assert.equal(Boolean((await readCoin()).spendable), true, 'respect the confirmation horizon')
  for (let count = 0; count < 100; count++) await network.mineBlock()
  // The restarted monitor must reconcile its local proof without asking for it again.
  const lookup = network.getOutpointStatuses
  network.getOutpointStatuses = async () => {
    throw new Error('original operator offline')
  }
  try {
    await review()
    const final = await readCoin()
    assert.equal(Boolean(final.spendable), false)
    assert.equal(final.userId, original.userId)
    assert.equal(final.basketId, original.basketId)
  } finally {
    network.getOutpointStatuses = lookup
  }
  console.log(
    'PASS: retained an external spender while the wallet was offline and reconciled after restart without the original provider.'
  )
}

try {
  await copyFile(resolve(serviceDirectory, 'package.json'), resolve(workDirectory, 'package.json'))
  await admin.raw('CREATE DATABASE ??', [database])
  created = true
  const url = await serve()
  const network = new MockServices(db)
  await network.initialize()
  const key = PrivateKey.fromRandom()
  async function connect() {
    const storage = new WalletStorageManager(key.toPublicKey().toString())
    const wallet = new Wallet({
      chain: 'mock',
      keyDeriver: new CachedKeyDeriver(key),
      storage,
      services: network
    })
    await storage.addWalletStorageProvider(new StorageClient(wallet, url, { serverIdentityKey }))
    await storage.makeAvailable()
    return wallet
  }
  const wallet = await connect()
  const { txid, height } = await fund(wallet, network)
  const coin = await db('outputs')
    .where({ txid, vout: 0, userId: await wallet.storage.getUserId() })
    .first()
  assert.equal(coin.purpose, 'change')
  assert.equal((await db('proven_txs').where({ txid }).first()).height, height)
  const spend = {
    description: 'Spend re-mined receipt',
    outputs: [{ satoshis: 5000, lockingScript: '51', outputDescription: 'recipient' }],
    options: { randomizeOutputs: false, acceptDelayedBroadcast: false }
  }
  const orphaned = { code: 'WERR_INVALID_MERKLE_ROOT', txid }
  await network.reorg(height, 1)
  await assert.rejects(
    wallet.createAction({ ...spend, options: { ...spend.options, returnTXIDOnly: true } }),
    orphaned
  )
  const failed = await db('transactions')
    .where({ userId: coin.userId, status: 'unprocessed' })
    .first()
  assert.equal(
    (await db('proven_tx_reqs').where({ txid: failed.txid }).first()).status,
    'unprocessed'
  )

  // Run the real monitor task over the same store without time-shifting or repairing SQL rows.
  const storage = new StorageKnex({
    chain: 'mock',
    knex: db,
    feeModel: { model: 'sat/kb', value: 1 },
    commissionSatoshis: 0
  })
  await storage.makeAvailable()
  const manager = new WalletStorageManager(serverIdentityKey, storage)
  await manager.makeAvailable()
  manager.setServices(network)
  const monitorOptions = {
    chain: 'mock',
    storage: manager,
    services: network,
    chaintracks: network.tracker,
    abandonedMsecs: 0,
    taskRunWaitMsecs: 5000,
    msecsWaitPerMerkleProofServiceReq: 0,
    unprovenAttemptsLimitTest: 100,
    unprovenAttemptsLimitMain: 144,
    maxRebroadcastAttempts: 0,
    startupTaskMode: 'default'
  }
  const monitor = new Monitor(monitorOptions)
  await monitor.runTask('FailAbandoned')
  assert.equal(
    (await db('transactions').where({ transactionId: failed.transactionId }).first()).status,
    'failed'
  )
  assert.equal((await db('proven_tx_reqs').where({ txid: failed.txid }).first()).status, 'invalid')
  const held = await db('outputs').where({ outputId: coin.outputId }).first()
  assert.equal(held.purpose, 'change-proof-hold')
  assert.equal(held.basketId, coin.basketId)
  assert.equal(held.userId, coin.userId)

  const reopened = await connect()
  const list = { basket: 'default', include: 'entire transactions' }
  await assert.rejects(reopened.createAction(spend), orphaned)
  await assert.rejects(reopened.listOutputs(list), orphaned)
  await network.reorg(height, 2, { [txid]: 1 })
  const listed = await reopened.listOutputs(list)
  assert.equal(listed.totalOutputs, 1)
  assert.equal(listed.outputs[0].outpoint, `${txid}.0`)
  assert.equal(listed.outputs[0].spendable, false)
  assert.equal((await db('proven_txs').where({ txid }).first()).height, height + 1)
  assert.equal(await Beef.fromBinary(listed.BEEF).verify(network.tracker), true)
  const spent = await reopened.createAction(spend)
  assert.match(spent.txid, /^[0-9a-f]{64}$/)
  assert.equal(await Beef.fromBinary(spent.tx).verify(network.tracker), true)
  const final = await db('outputs').where({ outputId: coin.outputId }).first()
  assert.equal(final.purpose, 'change')
  assert.equal(Boolean(final.spendable), false)
  console.log(
    `PASS: authenticated MySQL Wallet Storage rejected the orphan, retained the hold through cleanup, recovered the proof at ${height + 1} and spent it.`
  )
  await externalSpend(reopened, network, monitorOptions)
} finally {
  if (child?.exitCode === null && child.signalCode === null) {
    const stopped = once(child, 'exit')
    child.kill('SIGTERM')
    const kill = setTimeout(() => child.kill('SIGKILL'), 3000)
    try {
      await stopped
    } finally {
      clearTimeout(kill)
    }
  }
  await db.destroy()
  try {
    if (created) await admin.raw('DROP DATABASE ??', [database])
  } finally {
    await admin.destroy()
    await rm(workDirectory, { recursive: true, force: true })
  }
}
