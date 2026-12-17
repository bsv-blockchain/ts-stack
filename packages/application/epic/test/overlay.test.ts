import {
  reusableCancellationKeyId,
  reusableCancellationProtocol,
  reusableCancellationSuffix
} from '../src/profiles/index.js'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { Engine, KnexStorage, KnexStorageMigrations } from '@bsv/overlay'
import { Setup } from '@bsv/wallet-toolbox'
import {
  LockingScript,
  MerklePath,
  PrivateKey,
  ProtoWallet,
  PushDrop,
  Transaction,
  UnlockingScript,
  type WalletInterface
} from '@bsv/sdk'
import {
  MemoryJournal,
  type ChainViewResolver,
  type VerificationContext
} from '@bsv/output-knowledge'
import {
  encodeCanonical,
  registrationScript,
  outpoint,
  readRegistration,
  MAX_PAYLOAD
} from '../src/core/index.js'
import {
  EPIC_TOPIC,
  epicArchiveEntry,
  EpicKnowledgeResolver,
  EpicLookupService,
  epicLookupHandler,
  epicLookupQuestion,
  EpicTopicManager,
  verifyIndexedEpic,
  verifyCachedEpic
} from '../src/overlay/index.js'
import { SQLiteEpicArchive } from '../src/overlay/sqlite.js'

function issue(intrinsic = false, parent?: Transaction) {
  const source = parent?.id('hex') ?? '31'.repeat(32)
  const index = parent ? 0 : 1
  const key = Uint8Array.from(new PrivateKey(5).toPublicKey().encode(true) as number[])
  const basic = { url: 'https://merchant.example/pay', payee: key }
  const p = intrinsic
    ? { profile: 'https://brc.dev/epic/v1/intrinsic-tip', ...basic, assets: ['bsv'] }
    : { profile: 'https://brc.dev/epic/v1/bsv-pay', ...basic }
  const locking = registrationScript(
    { c: outpoint(source, index), p },
    intrinsic ? Uint8Array.of(0, 105) : reusableCancellationSuffix(key, outpoint(source, index))
  )
  const tx = new Transaction(
    1,
    [
      {
        sourceTransaction: parent,
        sourceTXID: source,
        sourceOutputIndex: index,
        unlockingScript: new UnlockingScript()
      }
    ],
    [{ lockingScript: LockingScript.fromBinary(Array.from(locking)), satoshis: 1 }],
    0
  )
  if (!parent)
    tx.merklePath = new MerklePath(2, [
      [
        { offset: 0, hash: 'ab'.repeat(32) },
        { offset: 1, hash: tx.id('hex'), txid: true }
      ]
    ])
  return tx
}

async function cancel(parent: Transaction): Promise<Transaction> {
  const tx = new Transaction(
    1,
    [{ sourceTransaction: parent, sourceOutputIndex: 0 }],
    [{ satoshis: 1, lockingScript: LockingScript.fromBinary([81]) }],
    0
  )
  const wallet = new ProtoWallet(new PrivateKey(5)) as WalletInterface
  const { payload } = readRegistration(parent)
  const signer = new PushDrop(wallet).unlock(
    reusableCancellationProtocol(),
    reusableCancellationKeyId(payload.c),
    'anyone',
    'all',
    false,
    1,
    parent.outputs[0].lockingScript
  )
  tx.inputs[0].unlockingScript = await signer.sign(tx, 0)
  return tx
}

test('topic admission, archival discovery, pending-spend withdrawal, reorg, durable restart and eviction', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'epic-lookup-'))
  const file = join(dir, 'epic.sqlite')
  let archive = new SQLiteEpicArchive(file, 'local-test-chain'),
    tip = 'a'
  let service = new EpicLookupService(archive, async () => tip)
  try {
    const manager = new EpicTopicManager()
    const pay = issue(),
      tipTx = issue(true)
    const payReg = epicArchiveEntry(Uint8Array.from(pay.toAtomicBEEF()))
    const intrinsic = epicArchiveEntry(Uint8Array.from(tipTx.toAtomicBEEF()))
    const question = epicLookupQuestion(payReg.digest)
    await assert.rejects(service.answer(question), /incomplete/)
    for (const tx of [pay, tipTx]) {
      const beef = tx.toAtomicBEEF()
      assert.deepEqual(await manager.identifyAdmissibleOutputs(beef), {
        outputsToAdmit: [0],
        coinsToRetain: []
      })
      await service.outputAdmittedByTopic({
        mode: 'whole-tx',
        topic: EPIC_TOPIC,
        outputIndex: 0,
        atomicBEEF: beef
      })
    }
    archive.synchronize(archive.revision(), tip, [])
    assert.deepEqual(await service.lookup(question), [{ txid: payReg.txid, outputIndex: 0 }])
    assert.deepEqual(Object.keys((await service.answer(question)).outputs[0]).sort(), [
      'beef',
      'outputIndex'
    ])
    const rev = archive.revision()
    const spend = await cancel(pay)
    const spendBeef = spend.toAtomicBEEF()
    assert.deepEqual(await manager.identifyAdmissibleOutputs(spendBeef), {
      outputsToAdmit: [],
      coinsToRetain: []
    })
    await service.outputSpent({
      mode: 'whole-tx',
      topic: EPIC_TOPIC,
      txid: payReg.txid,
      outputIndex: 0,
      spendingAtomicBEEF: spendBeef
    })
    assert.throws(() => archive.synchronize(rev, 'b', []), /revision changed/)
    await assert.rejects(service.lookup(question), /incomplete/)
    archive.synchronize(archive.revision(), (tip = 'b'), [])
    assert.deepEqual((await service.answer(question)).outputs, [])
    await assert.rejects(
      service.outputSpent({
        mode: 'whole-tx',
        topic: EPIC_TOPIC,
        txid: intrinsic.txid,
        outputIndex: 0,
        spendingAtomicBEEF: spendBeef
      })
    )
    archive.close()
    assert.throws(() => new SQLiteEpicArchive(file, 'wrong-chain'), /another chain/)
    archive = new SQLiteEpicArchive(file, 'local-test-chain')
    service = new EpicLookupService(archive, async () => tip)
    assert.equal((await service.answer(epicLookupQuestion(intrinsic.digest))).outputs.length, 1)
    tip = 'fork'
    await assert.rejects(service.lookup(question), /incomplete/)
    archive.synchronize(archive.revision(), tip, [
      { kind: 'unspend', txid: payReg.txid, spendingTxid: spend.id('hex') }
    ])
    assert.equal((await service.lookup(question)).length, 1)
    const before = archive.revision()
    assert.throws(() =>
      archive.synchronize(before, 'bad', [
        { kind: 'orphan', txid: payReg.txid },
        { kind: 'admit', entry: { ...intrinsic, txid: payReg.txid } }
      ])
    )
    assert.equal(archive.revision(), before)
    assert.equal((await service.lookup(question)).length, 1)
    for (const entry of [payReg, intrinsic]) {
      await service.outputEvicted(entry.txid, 0)
      const query = epicLookupQuestion(entry.digest)
      await assert.rejects(service.answer(query), /incomplete/)
      archive.synchronize(archive.revision(), tip, [])
      assert.deepEqual((await service.answer(query)).outputs, [])
      archive.synchronize(archive.revision(), tip, [{ kind: 'admit', entry }])
      assert.equal((await service.answer(query)).outputs.length, 1)
    }
  } finally {
    archive.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('overlay Engine admits verified issuance and applies a spend-only transaction to the lookup archive', async () => {
  const db = Setup.createSQLiteKnex(':memory:')
  const archive = new SQLiteEpicArchive(':memory:', 'engine-test')
  try {
    for (const migration of KnexStorageMigrations.default) await migration.up(db)
    const tx = issue()
    const root = tx.merklePath!.computeRoot(tx.id('hex'))
    const tracker = {
      async currentHeight() {
        return 2
      },
      async isValidRootForHeight(hash: string, height: number) {
        return hash === root && height === 2
      }
    }
    const service = new EpicLookupService(archive, async () => 'engine-current')
    const engine = new Engine(
      { [EPIC_TOPIC]: new EpicTopicManager() },
      { ls_epic: service },
      new KnexStorage(db),
      tracker
    )
    const tag = (transaction: Transaction) => ({ beef: transaction.toBEEF(), topics: [EPIC_TOPIC] })
    const admissions = await engine.submit(tag(tx))
    assert.deepEqual(admissions[EPIC_TOPIC].outputsToAdmit, [0])
    const entry = epicArchiveEntry(Uint8Array.from(tx.toAtomicBEEF()))
    const question = epicLookupQuestion(entry.digest)
    archive.synchronize(archive.revision(), 'engine-current', [])
    assert.equal((await service.answer(question)).outputs.length, 1)
    const spend = await cancel(tx)
    const spent = await engine.submit(tag(spend))
    assert.deepEqual(spent[EPIC_TOPIC].coinsRemoved, [0])
    archive.synchronize(archive.revision(), 'engine-current', [])
    assert.deepEqual((await service.answer(question)).outputs, [])
  } finally {
    archive.close()
    await db.destroy()
  }
})

test('real HTTP BRC-24 provider, pinned SPV verifier and Output Knowledge with subsequent empty and outage', async () => {
  const issuance = issue(true),
    body = Uint8Array.from(issuance.toAtomicBEEF())
  const reg = epicArchiveEntry(body)
  const merkleRoot = issuance.merklePath!.computeRoot(reg.txid)
  const archive = new SQLiteEpicArchive(':memory:', 'fixture')
  const service = new EpicLookupService(archive, async () => 'view1')
  archive.synchronize(archive.revision(), 'view1', [{ kind: 'admit', entry: reg }])
  const handler = epicLookupHandler(service)
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const chunk of req) parts.push(Buffer.from(chunk))
    const result = await handler(
      new Request('http://localhost/lookup', {
        method: 'POST',
        headers: { 'content-type': req.headers['content-type'] ?? '' },
        body: Buffer.concat(parts)
      })
    )
    res.writeHead(result.status, Object.fromEntries(result.headers))
    res.end(await result.text())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert(addr && typeof addr !== 'string')
  const host = 'http://127.0.0.1:' + String(addr.port)
  const chain = { network: 'epic-test', genesisHash: '75'.repeat(32) }
  const view = {
    chain,
    id: 'test-view',
    tipHash: '76'.repeat(32),
    tipHeight: '2',
    medianTimePast: '1800000000',
    chainPolicyDigest: '80'.repeat(32)
  }
  const context: VerificationContext = {
    id: 'test-context',
    partition: { application: 'epic-suite', account: 'customer', access: 'public' },
    generation: '0',
    view,
    policyDigest: '49'.repeat(32),
    now: String(Math.floor(Date.now() / 1000)),
    limits: {
      bytes: 4_194_304,
      transactions: 4096,
      dependencies: 16384,
      deadline: String(Math.floor(Date.now() / 1000) + 60)
    }
  }
  const chains: ChainViewResolver = {
    async resolve(requested) {
      assert.equal(requested.tipHash, view.tipHash)
      return {
        view,
        tracker: {
          async isValidRootForHeight(root, h) {
            return h === 2 && root === merkleRoot
          },
          async currentHeight() {
            return 2
          }
        },
        async header(h) {
          assert.equal(h, 2)
          return { hash: view.tipHash, merkleRoot }
        }
      }
    }
  }
  const resolver = new EpicKnowledgeResolver({
    digest: reg.digest,
    hosts: [host],
    journal: new MemoryJournal('epic-overlay-test'),
    context,
    chains,
    allowLocalHTTP: true,
    maximumAgeSeconds: 60
  })
  try {
    const first = await resolver.refresh()
    assert.equal(first.state, 'resolved')
    assert.equal(first.transaction.id('hex'), reg.txid)
    assert.equal(first.included, true)
    assert.deepEqual(first.providers, [host])
    assert.equal((await resolver.store.read()).facts.length, 1)
    assert.equal((await verifyCachedEpic(reg.digest, body, context, chains)).state, 'resolved')
    assert.equal(
      (
        await verifyCachedEpic(
          reg.digest,
          body,
          { ...context, view: { ...view, tipHash: '12'.repeat(32) } },
          chains
        )
      ).state,
      'indeterminate'
    )
    const none = new EpicKnowledgeResolver({
      digest: reg.digest,
      hosts: [],
      journal: new MemoryJournal('without-hosts'),
      context,
      chains,
      maximumAgeSeconds: 60
    })
    try {
      assert.equal((await none.refresh()).state, 'indeterminate')
    } finally {
      await none.close()
    }
    const replica = 'https://replica.example'
    let firstMode: 'present' | 'empty' = 'present'
    let replicaOnline = true
    const federated = new EpicKnowledgeResolver({
      digest: reg.digest,
      hosts: [host, replica],
      journal: new MemoryJournal('replicated-overlay'),
      context,
      chains,
      allowLocalHTTP: true,
      maximumAgeSeconds: 60,
      facilitator: {
        async lookup(provider, question) {
          if (provider === host && firstMode === 'present') return service.answer(question)
          if (provider === replica && !replicaOnline) throw new Error('replica unavailable')
          return { type: 'output-list', outputs: [] }
        }
      }
    })
    try {
      const qualified = await federated.refresh()
      assert.equal(qualified.state, 'resolved')
      assert.deepEqual(qualified.providers, [host])
      firstMode = 'empty'
      assert.equal((await federated.refresh()).state, 'not-found')
      replicaOnline = false
      assert.equal((await federated.refresh()).state, 'indeterminate')
      firstMode = 'present'
      assert.equal((await federated.refresh()).state, 'resolved')
    } finally {
      await federated.close()
    }
    const parent = new Transaction(
      1,
      [
        {
          sourceTXID: '99'.repeat(32),
          sourceOutputIndex: 0,
          unlockingScript: new UnlockingScript()
        }
      ],
      [{ satoshis: 17, lockingScript: LockingScript.fromBinary([81]) }],
      0
    )
    parent.merklePath = new MerklePath(2, [
      [
        { offset: 0, hash: '11'.repeat(32) },
        { offset: 1, hash: parent.id('hex'), txid: true }
      ]
    ])
    const provisional = issue(false, parent),
      root = parent.merklePath.computeRoot(parent.id('hex'))
    const record = epicArchiveEntry(Uint8Array.from(provisional.toAtomicBEEF()))
    archive.synchronize(archive.revision(), 'view1', [{ kind: 'admit', entry: record }])
    const direct = new EpicKnowledgeResolver({
      digest: record.digest,
      hosts: [host],
      allowLocalHTTP: true,
      journal: new MemoryJournal('unconfirmed'),
      context,
      maximumAgeSeconds: 60,
      chains: {
        async resolve() {
          return {
            view,
            tracker: {
              async currentHeight() {
                return 2
              },
              async isValidRootForHeight(r, h) {
                return h === 2 && r === root
              }
            },
            async header() {
              return { hash: view.tipHash, merkleRoot: root }
            }
          }
        }
      }
    })
    try {
      const result = await direct.refresh()
      assert.equal(result.state, 'resolved')
      assert.equal(result.included, false)
    } finally {
      await direct.close()
    }
    archive.synchronize(archive.revision(), 'view1', [{ kind: 'orphan', txid: reg.txid }])
    assert.equal((await resolver.refresh()).state, 'not-found')
    archive.synchronize(archive.revision(), 'other-tip', [])
    assert.equal((await resolver.refresh()).state, 'indeterminate')
    const bad = await handler(
      new Request(host, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ service: 'ls_epic', query: { hash: reg.digest, net: 'fixture' } })
      })
    )
    assert.equal(bad.status, 400)
    await assert.rejects(
      resolver.refresh({ ...context, partition: { ...context.partition, account: 'other' } }),
      /partition/
    )
  } finally {
    await resolver.close()
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) =>
      server.close(err => (err ? reject(err) : resolve()))
    )
    archive.close()
  }
})

test('independent index verifies the 8,000,000 byte registration limit and refuses changed currentness', async () => {
  const source = 'a1'.repeat(32)
  const key = Uint8Array.from(new PrivateKey(5).toPublicKey().encode(true) as number[])
  const payload = {
    c: outpoint(source, 1),
    p: {
      profile: 'https://brc.dev/epic/v1/bsv-pay',
      url: 'https://merchant.example/pay',
      payee: key
    },
    i: { padding: new Uint8Array(65536) }
  }
  payload.i.padding = new Uint8Array(MAX_PAYLOAD - (encodeCanonical(payload).length - 65536))
  const script = registrationScript(payload, reusableCancellationSuffix(key, payload.c))
  const tx = new Transaction(
    1,
    [{ sourceTXID: source, sourceOutputIndex: 1, unlockingScript: new UnlockingScript() }],
    [{ satoshis: 1, lockingScript: LockingScript.fromBinary(script) }],
    0
  )
  const id = tx.id('hex')
  tx.merklePath = new MerklePath(2, [
    [
      { offset: 0, hash: 'ac'.repeat(32) },
      { offset: 1, hash: id, txid: true }
    ]
  ])
  const root = tx.merklePath.computeRoot(id),
    beef = Uint8Array.from(tx.toAtomicBEEF()),
    reg = epicArchiveEntry(beef)
  assert(beef.length > MAX_PAYLOAD)
  const view = {
    chain: { network: 'size-test', genesisHash: '01'.repeat(32) },
    id: 'large-view',
    tipHash: '02'.repeat(32),
    tipHeight: '3',
    medianTimePast: '1800000000',
    chainPolicyDigest: '03'.repeat(32)
  }
  const chains: ChainViewResolver = {
    async resolve() {
      return {
        view,
        tracker: {
          async currentHeight() {
            return 3
          },
          async isValidRootForHeight(r, h) {
            return r === root && h === 2
          }
        },
        async header() {
          return { hash: view.tipHash, merkleRoot: root }
        }
      }
    }
  }
  const now = Math.floor(Date.now() / 1000)
  const context: VerificationContext = {
    id: 'large-context',
    generation: '1',
    partition: { application: 'suite', account: 'alice', access: 'private' },
    view,
    policyDigest: '04'.repeat(32),
    now: String(now),
    limits: {
      bytes: 4_194_304,
      transactions: 4096,
      dependencies: 16384,
      deadline: String(now + 60)
    }
  }
  const index = {
    async candidates() {
      return [beef]
    },
    async state() {
      return 'current' as const
    },
    async isCurrent() {
      return true
    }
  }
  const answer = await verifyIndexedEpic(reg.digest, context, chains, index)
  assert.equal(answer.state, 'resolved')
  assert.equal(answer.transaction.id('hex'), id)
  assert.equal(
    (
      await verifyIndexedEpic(reg.digest, context, chains, {
        ...index,
        async candidates() {
          return []
        },
        async isCurrent() {
          return false
        }
      })
    ).state,
    'indeterminate'
  )
})
