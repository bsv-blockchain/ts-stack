// Exercise the built Toolbox against independent, disposable HTTP origins. The
// fixture supplies accepted headers locally so it costs no funds or public calls.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(
  new URL('../../packages/wallet/wallet-toolbox/package.json', import.meta.url)
)
const {
  Services,
  TeranodeOutpointProvider,
  configuredOutpointProviders,
  toBinaryBaseBlockHeader
} = require('.')
const { MerklePath, Transaction, UnlockingScript, LockingScript } = require('@bsv/sdk')
const sha = bytes => createHash('sha256').update(bytes).digest()
const hash = bytes =>
  sha(sha(Buffer.from(bytes)))
    .reverse()
    .toString('hex')
const headers = new Map()
const records = new Map()
const lag = Number(process.env.EVIDENCE_LATENCY_MS ?? 40)
assert.ok(Number.isSafeInteger(lag) && lag >= 0 && lag <= 1000)
let previousHash = '00'.repeat(32)
for (let height = 1; height <= 64; height++) {
  const tx = new Transaction()
  tx.addInput({
    sourceTXID: 'ab'.repeat(32),
    sourceOutputIndex: height,
    unlockingScript: new UnlockingScript()
  })
  const script = Buffer.from([0x51])
  tx.addOutput({ lockingScript: LockingScript.fromBinary(Array.from(script)), satoshis: 20 })
  const txid = tx.id('hex')
  const header = {
    version: 1,
    previousHash,
    merkleRoot: txid,
    time: 1700000000 + height,
    bits: 0x207fffff,
    nonce: 0
  }
  let blockHash = hash(toBinaryBaseBlockHeader(header))
  while (blockHash >= '7fffff' + '00'.repeat(29)) {
    header.nonce++
    blockHash = hash(toBinaryBaseBlockHeader(header))
  }
  headers.set(height, { ...header, height, hash: blockHash })
  previousHash = blockHash
  records.set(txid, {
    tx: Buffer.from(tx.toBinary()),
    merkle_proof: Buffer.from(MerklePath.fromCoinbaseTxidAndHeight(txid, height).toBinary()),
    row: {
      txid,
      vout: 0,
      status: 'unspent',
      satoshis: 20,
      lockingScriptSha256: sha(script).toString('hex'),
      funding: { mined: true, unconfirmed: false, blockHeight: height, blockHash }
    }
  })
}
const bestBlock = { height: headers.size, hash: previousHash }
const points = [...records.keys()].map(txid => ({ txid, vout: 0 }))
const faults = []
const servers = []
async function operator(name) {
  const counts = { status: 0, tx: 0, merkle_proof: 0 }
  const state = { online: true, counts }
  const server = createServer((req, res) => {
    handle(req, res).catch(err => {
      faults.push(err)
      res.writeHead(500).end()
    })
  })
  async function handle(req, res) {
    const [, category, id] = req.url.split('/')
    if (category === 'tracked') {
      assert.equal(req.headers.authorization, undefined)
      res.writeHead(404).end()
      return
    }
    assert.equal(req.headers.authorization, 'Bearer fixture-' + name)
    if (category === 'utxos') {
      assert.equal(req.method, 'POST')
      assert.equal(id, 'status')
      counts.status++
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      assert.ok(body.length > 0 && body.length <= 64 * 36 && body.length % 36 === 0)
      if (!state.online) {
        res.writeHead(503).end()
        return
      }
      const results = []
      for (let start = 0; start < body.length; start += 36) {
        const txid = Buffer.from(body.subarray(start, start + 32))
          .reverse()
          .toString('hex')
        const vout = body.readUInt32LE(start + 32)
        results.push(records.get(txid)?.row ?? { txid, vout, status: 'unknown' })
      }
      res.end(JSON.stringify({ bestBlock, bestBlockChanged: false, results }))
      return
    }
    assert.equal(req.method, 'GET')
    const record = records.get(id)
    let bytes
    if (category === 'tx') {
      counts.tx++
      bytes = record?.tx
    } else {
      assert.equal(category, 'merkle_proof')
      counts.merkle_proof++
      bytes = record?.merkle_proof
    }
    if (!state.online || !bytes) {
      res.writeHead(404).end()
      return
    }
    await delay(lag)
    res.end(bytes)
  }
  server.listen(0, '127.0.0.1')
  servers.push(server)
  await once(server, 'listening')
  state.config = {
    name,
    url: 'http://127.0.0.1:' + server.address().port,
    mode: 'anchored',
    bearerToken: 'fixture-' + name
  }
  return state
}

try {
  const primary = await operator('primary')
  const backup = await operator('backup')
  const currentHeight = async () => headers.size
  process.env.REGTEST_ARCADE_URL = primary.config.url
  const options = Services.createDefaultOptions('regtest')
  options.arcadeUrl = primary.config.url + '/tracked'
  options.chaintracks = {
    currentHeight,
    findHeaderForHeight: async height => headers.get(height),
    findHeaderForBlockHash: async value => [...headers.values()].find(h => h.hash === value)
  }
  options.chainTracker = {
    currentHeight,
    isValidRootForHeight: async (root, height) => headers.get(height)?.merkleRoot === root
  }
  options.outpointProviders = configuredOutpointProviders(
    JSON.stringify([primary.config, backup.config]),
    TeranodeOutpointProvider
  )
  const services = new Services(options)
  primary.online = false
  const started = Date.now()
  const cold = await services.getOutpointStatuses(points)
  const elapsed = Date.now() - started
  assert.deepEqual(
    cold.map(x => [x.txid, x.status, x.source]),
    points.map(x => [x.txid, 'unspent', 'backup'])
  )
  assert.deepEqual(backup.counts, { status: 1, tx: 64, merkle_proof: 64 })
  const warm = await services.getOutpointStatuses(points)
  assert.ok(warm.every(x => x.status === 'unspent'))
  assert.deepEqual(backup.counts, { status: 2, tx: 64, merkle_proof: 64 })
  backup.online = false
  assert.ok((await services.getOutpointStatuses(points)).every(x => x.status === 'unknown'))
  primary.online = true
  const retry = await services.getOutpointStatuses(points)
  assert.ok(retry.every(x => x.status === 'unspent' && x.source === 'primary'))
  const unknown = await services.getOutpointStatuses([{ txid: 'ff'.repeat(32), vout: 0 }])
  assert.equal(unknown[0].status, 'unknown')

  // Recreate the client with neither its cache nor its original evidence provider.
  const fresh = new Services({
    ...options,
    outpointProviders: options.outpointProviders.slice(0, 1)
  })
  const { txid } = points[0]
  assert.deepEqual((await fresh.getRawTx(txid)).rawTx, Array.from(records.get(txid).tx))
  assert.equal((await fresh.getMerklePath(txid)).merklePath.computeRoot(txid), txid)
  assert.deepEqual(faults, [])
  console.log(
    `PASS 64 distinct outputs in ${elapsed} ms at ${lag} ms/read. Warm replay used one status request per available source and no evidence downloads. Independent recovery, outage and rollback passed.`
  )
} finally {
  for (const server of servers) {
    server.closeAllConnections()
    server.close()
  }
}
