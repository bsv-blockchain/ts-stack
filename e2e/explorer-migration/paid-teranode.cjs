// Invoked by Teranode's TestPaidUTXOStatusAuthFetch with an isolated on-chain fixture.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')

const [
  origin,
  payee,
  pointHex,
  fundingHex,
  fundingHeaderHex,
  tipHeaderHex,
  fundingHeightText,
  tipHeightText
] = process.argv.slice(2)
const local = new URL(origin)
assert.ok(local.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(local.hostname))
assert.equal(local.href, local.origin + '/')
const httpsOrigin = 'https://paid-asset.example'
const fundingHeight = Number(fundingHeightText)
const tipHeight = Number(tipHeightText)
const pointBytes = Buffer.from(pointHex, 'hex')
assert.equal(pointBytes.length, 36)
const point = {
  txid: Buffer.from(pointBytes.subarray(0, 32)).reverse().toString('hex'),
  vout: pointBytes.readUInt32LE(32)
}
const headers = new Map([
  [fundingHeight, Buffer.from(fundingHeaderHex, 'hex')],
  [tipHeight, Buffer.from(tipHeaderHex, 'hex')]
])
for (const header of headers.values()) assert.equal(header.length, 80)
const fundingRaw = Buffer.from(fundingHex, 'hex')
const sha256 = bytes => createHash('sha256').update(bytes).digest()
assert.equal(sha256(sha256(fundingRaw)).reverse().toString('hex'), point.txid)

const wire = globalThis.fetch.bind(globalThis)
let proof
const evidenceReads = []
const posted = []
// AuthFetch binds its default fetch at module initialization. Map only the fixture's
// exact origin, auth handshake and status path. Signed messages pass through unchanged.
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  assert.equal(url.origin, httpsOrigin)
  assert.equal(url.search, '')
  if (url.pathname === '/.well-known/auth' || url.pathname === '/api/v1/utxos/status') {
    assert.equal(init?.method, 'POST')
    assert.equal(init.redirect, 'error')
    if (new Headers(init.headers).has('x-bsv-payment')) posted.push(url.pathname)
    return await wire(new URL(url.pathname, local), init)
  }
  assert.equal(init?.method, 'GET')
  assert.equal(init.credentials, 'omit')
  assert.equal(init.redirect, 'error')
  evidenceReads.push(url.pathname)
  if (url.pathname === '/api/v1/tx/' + point.txid) return new Response(fundingRaw)
  if (url.pathname === '/api/v1/merkle_proof/' + point.txid)
    return new Response(Uint8Array.from(proof.toBinary()))
  throw new Error('Unexpected fixture route: ' + url.pathname)
}

const { MerklePath, PrivateKey, ProtoWallet, Script, Transaction } = require('../../packages/sdk')
const { Services } = require('../../packages/wallet/wallet-toolbox')
proof = MerklePath.fromCoinbaseTxidAndHeight(point.txid, fundingHeight)
const committedRoot = Buffer.from(headers.get(fundingHeight).subarray(36, 68))
  .reverse()
  .toString('hex')
assert.equal(proof.computeRoot(point.txid), committedRoot)
const tipHash = sha256(sha256(headers.get(tipHeight)))
  .reverse()
  .toString('hex')

async function main() {
  const payer = new ProtoWallet(PrivateKey.fromRandom())
  payer.getNetwork = async () => ({ network: 'mainnet' })
  payer.abortAction = async () => ({ aborted: true })
  let permit = false
  let prompts = 0
  let submitted = 0
  payer.createAction = async ({ outputs, options }, originator) => {
    assert.equal(originator, new URL(httpsOrigin).hostname)
    if (options.sendWith) {
      submitted++
      return { sendWithResults: options.sendWith.map(txid => ({ txid, status: 'unproven' })) }
    }
    assert.equal(options.noSend, true)
    assert.equal(outputs.length, 1)
    assert.equal(outputs[0].satoshis, 7)
    prompts++
    if (!permit) throw new Error('Payment declined by the fixture wallet')
    const previous = new Transaction()
    previous.addOutput({ satoshis: 1000, lockingScript: Script.fromASM('OP_TRUE') })
    const tx = new Transaction()
    tx.addInput({
      sourceTransaction: previous,
      sourceOutputIndex: 0,
      unlockingScript: Script.fromASM('OP_TRUE')
    })
    tx.addOutput({
      satoshis: outputs[0].satoshis,
      lockingScript: Script.fromHex(outputs[0].lockingScript)
    })
    return { txid: tx.id('hex'), tx: tx.toAtomicBEEF() }
  }
  const services = new Services({
    ...Services.createDefaultOptions('main'),
    paidOutpointSources: [
      { name: 'fixture', chain: 'main', url: httpsOrigin + '/api/v1', identityKey: payee }
    ]
  })
  services.getHeight = async () => tipHeight
  services.getHeaderForHeight = async height => Array.from(headers.get(height) ?? [])
  services.getChainTracker = async () => ({
    currentHeight: async () => tipHeight,
    isValidRootForHeight: async (root, height) => height === fundingHeight && root === committedRoot
  })
  const client = services.withOutpointPayments(payer)
  const [declined] = await client.getOutpointStatuses([point])
  assert.equal(declined.status, 'unknown')
  assert.equal(prompts, 1)
  assert.equal(submitted, 0)
  assert.deepEqual(posted, [])
  assert.deepEqual(evidenceReads, [])
  permit = true
  const [accepted] = await client.getOutpointStatuses([point])
  assert.equal(accepted.status, 'unspent')
  assert.equal(accepted.txid, point.txid)
  assert.equal(accepted.vout, point.vout)
  assert.equal(accepted.blockHeight, fundingHeight)
  assert.deepEqual(accepted.tip, { height: tipHeight, hash: tipHash })
  assert.equal(accepted.source, 'fixture')
  assert.ok(Date.now() - accepted.observedAt >= 0 && Date.now() - accepted.observedAt < 10000)
  assert.deepEqual(posted, ['/api/v1/utxos/status'])
  assert.deepEqual(evidenceReads, [
    '/api/v1/tx/' + point.txid,
    '/api/v1/merkle_proof/' + point.txid
  ])
  assert.equal(prompts, 2)
  assert.equal(submitted, 1)
  console.log(
    'Wallet Toolbox verified a 7-satoshi Go quote, BRC-100 refusal, paid outpoint and canonical funding proof.'
  )
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
