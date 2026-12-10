/** Controlled engineering smoke. Run pnpm exec tsx --test test/qualification.regtest.ts
 * from packages/application/epic with the pinned images and built workspace dependencies. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine, KnexStorage, KnexStorageMigrations } from '@bsv/overlay'
import {
  Hash,
  LockingScript,
  MerklePath,
  P2PKH,
  PrivateKey,
  ProtoWallet,
  Transaction,
  Utils,
  type ChainTracker
} from '@bsv/sdk'
import { Setup, StorageKnex, Wallet, WalletStorageManager, type sdk } from '@bsv/wallet-toolbox'
import { createPool } from 'mysql2/promise'
import {
  encodeCanonical,
  outpoint,
  readRegistration,
  registrationScript
} from '../src/core/index.js'
import { profileId, reusableCancellationSuffix } from '../src/profiles/index.js'
import { EPIC_LOOKUP, EPIC_TOPIC, epicLookupQuestion } from '../src/overlay/registration.js'
import { EpicLookupService, EpicTopicManager } from '../src/overlay/service.js'
import { SQLiteEpicArchive } from '../src/overlay/sqlite.js'
import { EpicCheckout } from '../src/server/index.js'
import { MySqlAttemptStore } from '../src/server/mysql.js'
import { EpicReceiverBackend, type ReceiverPorts } from '../src/server/receiver.js'

const nodeImage =
  'bitcoinsv/bitcoin-sv@sha256:d96fe4786a00e5fc10bc9e0e76a6006376f9472d4eb74d07e4c1e0d019493d33'
const mysqlImage = 'mysql@sha256:869218921e61d6c3c89820955d63cca42971f0e3e6c1e2792247bbd944ebc6e9'
const hex = (bytes: Uint8Array) => Utils.toHex(Array.from(bytes))
const bytes = (str: string) => Uint8Array.from(Utils.toArray(str, 'hex'))
const docker = (...args: string[]) =>
  execFileSync('docker', args, {
    timeout: 65_000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
const walletSdk: typeof import('@bsv/sdk', { with: { 'resolution-mode': 'require' } }) =
  createRequire(import.meta.url)('@bsv/sdk')
function lock(key: string) {
  return new P2PKH().lock(Hash.hash160(Utils.toArray(key, 'hex')))
}
type RemoteTransaction = {
  hex: string
  blockhash?: string
  confirmations?: number
  vin: { txid?: string; vout?: number }[]
}
type Block = { height: number; tx: string[] }

test(
  'direct BSV checkout recovers one credit through a lost processor reply, conflicting spend and re-inclusion',
  {
    timeout: 240_000
  },
  async t => {
    const directory = mkdtempSync(join(tmpdir(), 'epic-isolated-regtest-'))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const node = docker(
      'run',
      '--rm',
      '--pull=never',
      '--platform',
      'linux/amd64',
      '-d',
      '--network',
      'none',
      '--tmpfs',
      '/data:rw,size=256m',
      '--entrypoint',
      'bitcoind',
      nodeImage,
      '-datadir=/data',
      '-regtest',
      '-listen=0',
      '-dnsseed=0',
      '-discover=0',
      '-server=1',
      '-txindex=1',
      '-excessiveblocksize=20000000',
      '-maxstackmemoryusageconsensus=100000000',
      '-par=2',
      '-maxparallelblocks=1',
      '-maxparallelblocksperpeer=1',
      '-minminingtxfee=0.00000500',
      '-genesisactivationheight=1',
      '-chronicleactivationheight=2'
    )
    t.after(() => docker('rm', '-f', node))
    for (let i = 0; ; i++) {
      try {
        docker('exec', node, 'test', '-s', '/data/regtest/.cookie')
        break
      } catch (error) {
        if (i === 120) throw error
        await delay(250)
      }
    }
    const rpc = (name: string, ...args: (string | number)[]) =>
      docker(
        'exec',
        node,
        'bitcoin-cli',
        '-datadir=/data',
        '-regtest',
        '-rpcwait',
        name,
        ...args.map(String)
      )
    const json = <T>(name: string, ...args: (string | number)[]): T =>
      JSON.parse(rpc(name, ...args)) as T
    assert.equal(json<{ chain: string }>('getblockchaininfo').chain, 'regtest')
    rpc('generate', 105)
    const chain = rpc('getblockhash', 0)
    const tracker: ChainTracker = {
      async currentHeight() {
        return Number(rpc('getblockcount'))
      },
      async isValidRootForHeight(root, height) {
        if (height > (await this.currentHeight())) return false
        return (
          json<{ merkleroot: string }>('getblockheader', rpc('getblockhash', height)).merkleroot ===
          root
        )
      }
    }
    function observedTransaction(txid: string): RemoteTransaction | undefined {
      try {
        const tx = json<RemoteTransaction>('getrawtransaction', txid, 1)
        assert.equal(Transaction.fromHex(tx.hex).id('hex'), txid)
        return tx
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'stderr' in error &&
          typeof error.stderr === 'string' &&
          /error code: -5\b/.test(error.stderr)
        )
          return undefined
        throw error
      }
    }
    function inclusion(txid: string) {
      const tx = observedTransaction(txid)
      if (!tx?.blockhash || !(tx.confirmations && tx.confirmations > 0)) return
      const block = json<Block>('getblock', tx.blockhash)
      assert.deepEqual(block.tx.slice(1), [txid], 'one fixture transaction per mined block')
      return new MerklePath(block.height, [
        [
          { offset: 0, hash: block.tx[0] },
          { offset: 1, hash: txid, txid: true }
        ]
      ])
    }
    const payerKey = new PrivateKey(9)
    const merchantKey = new PrivateKey(7)
    const payer = payerKey.toPublicKey().toString()
    const merchant = merchantKey.toPublicKey().toString()
    const payerWallet = new ProtoWallet(payerKey)
    function fund() {
      const id = rpc('sendtoaddress', payerKey.toAddress('testnet'), '0.01000000')
      rpc('generate', 1)
      const tx = Transaction.fromHex(rpc('getrawtransaction', id))
      tx.merklePath = inclusion(id)
      assert(tx.merklePath)
      const vout = tx.outputs.findIndex(
        x => x.satoshis === 1_000_000 && x.lockingScript.toHex() === lock(payer).toHex()
      )
      assert(vout >= 0)
      return { tx, vout }
    }
    const funds = fund()
    const issueFunds = fund()
    const profile = profileId('bsv-pay')
    const c = outpoint(issueFunds.tx.id('hex'), issueFunds.vout)
    const p = { profile, payee: bytes(merchant), url: 'https://merchant.example/pay' }
    const issuance = new Transaction(
      1,
      [
        {
          sourceTransaction: issueFunds.tx,
          sourceOutputIndex: issueFunds.vout,
          sequence: 0xffffffff,
          unlockingScriptTemplate: new P2PKH().unlock(payerKey)
        }
      ],
      [
        {
          satoshis: 1,
          lockingScript: LockingScript.fromBinary(
            registrationScript({ c, p }, reusableCancellationSuffix(p.payee, c))
          )
        },
        { satoshis: 999_999 - 1_000, lockingScript: lock(payer) }
      ],
      0
    )
    await issuance.sign()
    const issuanceId = issuance.id('hex')
    assert.equal(rpc('sendrawtransaction', issuance.toHex(), 'true'), issuanceId)
    rpc('generate', 1)
    issuance.merklePath = inclusion(issuanceId)
    assert(issuance.merklePath)
    const code = readRegistration(issuance).digest

    const password = randomBytes(24).toString('hex')
    const rootPassword = randomBytes(24).toString('hex')
    const mysql = docker(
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
      'MYSQL_DATABASE=epic_wallet',
      '-e',
      'MYSQL_USER=epic',
      '-e',
      'MYSQL_PASSWORD=' + password,
      mysqlImage,
      '--log-bin-trust-function-creators=1'
    )
    t.after(() => docker('rm', '-f', mysql))
    const port = Number(docker('port', mysql, '3306/tcp').split(':').at(-1))
    const config = { host: '127.0.0.1', port, user: 'epic', password, database: 'epic_wallet' }
    const pool = createPool(config)
    t.after(() => pool.end())
    for (let i = 0; ; i++) {
      try {
        await pool.query('SELECT 1')
        break
      } catch (error) {
        if (i === 120) throw error
        await delay(500)
      }
    }
    docker(
      'exec',
      '-e',
      'MYSQL_PWD=' + rootPassword,
      mysql,
      'mysql',
      '-uroot',
      '-e',
      "CREATE DATABASE epic_overlay; GRANT ALL ON epic_overlay.* TO 'epic'@'%'"
    )
    const overlayKnex = Setup.createMySQLKnex(JSON.stringify(config), 'epic_overlay')
    t.after(() => overlayKnex.destroy())
    for (const migration of KnexStorageMigrations.default) await migration.up(overlayKnex)
    const archive = new SQLiteEpicArchive(join(directory, 'overlay.db'), chain)
    t.after(() => archive.close())
    const view = async () => rpc('getbestblockhash')
    const lookup = new EpicLookupService(archive, view)
    const overlay = new Engine(
      { [EPIC_TOPIC]: new EpicTopicManager() },
      { [EPIC_LOOKUP]: lookup },
      new KnexStorage(overlayKnex),
      tracker,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { [EPIC_TOPIC]: false }
    )
    const admitted = await overlay.submit({ beef: issuance.toAtomicBEEF(), topics: [EPIC_TOPIC] })
    assert.deepEqual(admitted[EPIC_TOPIC].outputsToAdmit, [0])
    archive.synchronize(archive.revision(), await view(), [])
    const answer = await lookup.answer(epicLookupQuestion(hex(code)))
    assert(answer.type === 'output-list')
    assert.equal(Transaction.fromAtomicBEEF(answer.outputs[0].beef).id('hex'), issuanceId)

    const regtestServices: Pick<
      sdk.WalletServices,
      'chain' | 'getChainTracker' | 'getHeight' | 'getHeaderForHeight'
    > = {
      chain: 'regtest',
      getChainTracker: async () => tracker,
      getHeight: () => tracker.currentHeight(),
      getHeaderForHeight: async height =>
        Array.from(bytes(rpc('getblockheader', rpc('getblockhash', height), 'false')))
    }
    const services = new Proxy(regtestServices, {
      get(target, key) {
        assert(
          Reflect.has(target, key),
          'No external wallet service is configured in the isolated test: ' + String(key)
        )
        return Reflect.get(target, key)
      }
    }) as sdk.WalletServices
    const walletKnex = Setup.createMySQLKnex(JSON.stringify(config))
    const active = new StorageKnex({
      knex: walletKnex,
      chain: 'regtest',
      commissionSatoshis: 0,
      feeModel: { model: 'sat/kb', value: 100 }
    })
    const storage = new WalletStorageManager(merchant, active)
    const wallet = new Wallet({
      chain: 'regtest',
      keyDeriver: new walletSdk.KeyDeriver(walletSdk.PrivateKey.fromHex(merchantKey.toHex())),
      storage,
      services
    })
    t.after(() => wallet.destroy())
    await active.migrate('epic_wallet', randomBytes(33).toString('hex'))
    await storage.makeAvailable()

    const prefix = 'AQ==',
      suffix = 'Ag=='
    const child = (
      await payerWallet.getPublicKey({
        protocolID: [2, '3241645161d8'],
        keyID: prefix + ' ' + suffix,
        counterparty: merchant,
        forSelf: false
      })
    ).publicKey
    const payment = new Transaction(
      1,
      [
        {
          sourceTransaction: funds.tx,
          sourceOutputIndex: funds.vout,
          sequence: 0xffffffff,
          unlockingScriptTemplate: new P2PKH().unlock(payerKey)
        }
      ],
      [{ satoshis: 950_000, lockingScript: lock(child) }],
      0
    )
    await payment.sign()
    const txid = payment.id('hex')
    const now = () => 1_800_000_000
    const statement = {
      version: 1,
      network: 'testnet',
      rootTXID: txid,
      anchor: funds.tx.id('hex') + '.' + funds.vout,
      mode: 'timestamp',
      value: now() + 3600
    }
    const signature = await payerWallet.createSignature({
      protocolID: [2, 'p nosend lifecycle'],
      keyID: '1',
      counterparty: 'anyone',
      data: Array.from(
        new TextEncoder().encode('BRC177-LIFECYCLE-V1\n' + JSON.stringify(statement))
      )
    })
    const delivery = encodeCanonical({
      version: 1,
      txid: bytes(txid),
      beef: Uint8Array.from(payment.toBEEF()),
      outputs: [
        {
          outputIndex: 0,
          protocol: 'wallet payment',
          paymentRemittance: {
            derivationPrefix: prefix,
            derivationSuffix: suffix,
            senderIdentityKey: bytes(payer)
          }
        }
      ],
      lifecycles: [{ statement, signer: payer, signature: Utils.toHex(signature.signature) }]
    })
    const terms = {
      profile,
      mode: 'direct' as const,
      option: false,
      registration: issuanceId + '.0',
      asset: 'bsv',
      beneficiary: merchant
    }
    let dispatches = 0
    const ports: ReceiverPorts = {
      wallet,
      now,
      chain: tracker,
      lifecycleNetwork: 'testnet',
      async resolveTerms(digest) {
        assert.deepEqual(digest, code)
        assert.equal(
          await tracker.isValidRootForHeight(
            issuance.merklePath!.computeRoot(issuanceId),
            issuance.merklePath!.blockHeight
          ),
          true
        )
        archive.synchronize(archive.revision(), await view(), [])
        const resolved = await lookup.answer(epicLookupQuestion(hex(digest)))
        assert(resolved.type === 'output-list' && resolved.outputs.length === 1)
        assert.equal(Transaction.fromAtomicBEEF(resolved.outputs[0].beef).id('hex'), issuanceId)
        return terms
      },
      async assertActive(digest, registration, identity, selectedProfile) {
        assert.deepEqual(digest, code)
        assert.equal(registration, terms.registration)
        assert.equal(identity, payer)
        assert.equal(selectedProfile, profile)
        assert(await rpc('gettxout', issuanceId, 0))
      },
      async assertFinal(tx) {
        assert.equal(tx.lockTime, 0)
      },
      async spend(id, vout) {
        if (rpc('gettxout', id, vout)) return 'unspent'
        // The fixture only puts its payment in the current block or mempool.
        const block = json<Block>('getblock', await view())
        for (const candidate of [...block.tx.slice(1), ...json<string[]>('getrawmempool')]) {
          const actual = json<RemoteTransaction>('getrawtransaction', candidate, 1)
          if (actual.vin.some(input => input.txid === id && input.vout === vout))
            return { spender: candidate }
        }
        return 'unknown'
      },
      async inclusion(id) {
        return inclusion(id)
      },
      processor: {
        async status(id) {
          assert.equal(id, txid)
          const tx = observedTransaction(id)
          return tx && (tx.blockhash === undefined || (tx.confirmations ?? 0) > 0)
            ? { accepted: id }
            : 'absent'
        },
        async publish(tx, until) {
          assert(now() < until)
          dispatches++
          assert.equal(rpc('sendrawtransaction', tx.toHex(), 'true'), txid)
          throw Error('controlled loss of processor reply after exact acceptance')
        }
      },
      async registrationSpend() {
        throw Error('direct reusable payment cannot spend its code')
      },
      async review(_tx, fee) {
        assert.equal(fee, 50_000n)
      }
    }
    const key = randomBytes(32)
    const store = await MySqlAttemptStore.open(pool, key)
    const backend = new EpicReceiverBackend(ports)
    const options = {
      chain: bytes(chain),
      branch: 'isolated-regtest',
      scheme: 'epic-unsafe' as const,
      backend,
      now
    }
    const checkout = new EpicCheckout({ ...options, store })
    const attempt = new Uint8Array(32).fill(1)
    try {
      assert.equal(
        (await checkout.process(payer, { op: 'prepare', code, attempt, amount: '950000' })).state,
        'ready'
      )
      assert.equal(
        (await checkout.process(payer, { op: 'submit', code, attempt, delivery })).state,
        'pending'
      )
    } finally {
      store.close()
    }
    assert.equal(dispatches, 1)
    assert.equal((await wallet.listOutputs({ basket: 'default' })).totalOutputs, 0)
    rpc('generate', 1)

    const recoveredStore = await MySqlAttemptStore.open(pool, key, false)
    t.after(() => recoveredStore.close())
    const recovered = new EpicCheckout({ ...options, store: recoveredStore })
    assert.deepEqual(await recovered.recoverPending(), { checked: 1, failed: 0 })
    const after = await wallet.listOutputs({ basket: 'default' })
    assert.equal(after.totalOutputs, 1)
    assert.equal(after.outputs[0].outpoint, txid + '.0')
    assert.equal(after.outputs[0].satoshis, 950_000)
    assert.deepEqual(await recovered.recoverPending(), { checked: 1, failed: 0 })
    assert.equal((await wallet.listOutputs({ basket: 'default' })).totalOutputs, 1)
    assert.equal(dispatches, 1)
    assert.equal(
      (await recovered.process(payer, { op: 'status', code, attempt })).state,
      'accepted'
    )
    const originalBlock = rpc('getbestblockhash')
    const originalTime = json<{ time: number }>('getblockheader', originalBlock).time
    const proof = inclusion(txid)
    assert(proof && (await proof.verify(txid, tracker)))
    rpc('invalidateblock', originalBlock)
    assert.equal(await proof.verify(txid, tracker), false)
    assert.equal(inclusion(txid), undefined)
    assert.deepEqual(await ports.processor.status(txid), { accepted: txid })

    const competing = new Transaction(
      1,
      [
        {
          sourceTransaction: funds.tx,
          sourceOutputIndex: funds.vout,
          sequence: 0xffffffff,
          unlockingScriptTemplate: new P2PKH().unlock(payerKey)
        }
      ],
      [{ satoshis: 949_999, lockingScript: lock(child) }],
      0
    )
    await competing.sign()
    assert.throws(
      () => rpc('sendrawtransaction', competing.toHex(), 'true'),
      (error: NodeJS.ErrnoException & { stderr?: string }) =>
        /txn-mempool-conflict|missing inputs|bad-txns-inputs-spent/i.test(
          error.stderr ?? error.message
        )
    )
    assert.equal(observedTransaction(competing.id('hex')), undefined)
    assert.deepEqual(
      await recovered.recoverPending(16, error => {
        throw error
      }),
      { checked: 1, failed: 0 }
    )
    assert.equal((await wallet.listOutputs({ basket: 'default' })).totalOutputs, 1)

    rpc('setmocktime', originalTime + 1)
    rpc('generate', 1)
    assert.notEqual(rpc('getbestblockhash'), originalBlock)
    const replacement = inclusion(txid)
    assert(replacement && (await replacement.verify(txid, tracker)))
    assert.deepEqual(
      await recovered.recoverPending(16, error => {
        throw error
      }),
      { checked: 1, failed: 0 }
    )
    assert.equal((await wallet.listOutputs({ basket: 'default' })).totalOutputs, 1)
    assert.equal(dispatches, 1)
  }
)
