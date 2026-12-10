/** Explicit native qualification: tsx --test test/advanced.regtest.ts.
 * Requires Docker with the pinned SV Node image, and mines only in a transient network-isolated container. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  Beef,
  BigNumber,
  ECDSA,
  MerklePath,
  PrivateKey,
  Transaction,
  type TransactionInput
} from '@bsv/sdk'
import { encodeCanonical, payloadDigest } from '../src/core/index.js'
import {
  prepareAuctionFunding,
  auctionOutputs,
  buildAuctionBid,
  buildAuctionMaturity,
  closeAuction,
  assemblePledges,
  buildFixedInvoicePayment,
  campaignGuard,
  campaignOutputs,
  createPledge,
  encodePledge,
  fixedInvoiceOutputs,
  verifyInput,
  type AuctionEvidence,
  type CampaignEvidence
} from '../src/advanced/index.js'
import {
  bytes,
  hash160,
  hash256,
  hex,
  hexOf,
  input,
  numberPush,
  op,
  outpoint,
  output,
  outputBytes,
  p2pkh,
  preimage,
  same,
  tokenPrefix,
  uint,
  witness,
  type Bytes
} from '../src/advanced/bitcoin.js'

test(
  'SV Node mines an unconfirmed checkout, native and guarded assurances, and a 1Color auction with displaced-bid refund',
  { timeout: 240000 },
  async t => {
    const docker = (...args: string[]) =>
      execFileSync('docker', args, {
        encoding: 'utf8',
        timeout: 65000,
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim()
    const pinned =
      'bitcoinsv/bitcoin-sv@sha256:d96fe4786a00e5fc10bc9e0e76a6006376f9472d4eb74d07e4c1e0d019493d33'
    const container = docker(
      'run',
      '--pull=never',
      '--platform',
      'linux/amd64',
      '--rm',
      '-d',
      '--network',
      'none',
      '--tmpfs',
      '/data:rw,size=256m',
      '--entrypoint',
      'bitcoind',
      pinned,
      '-datadir=/data',
      '-regtest',
      '-listen=0',
      '-dnsseed=0',
      '-discover=0',
      '-server=1',
      '-txindex=1',
      '-excessiveblocksize=20000000',
      '-maxstackmemoryusageconsensus=100000000',
      '-minminingtxfee=0.00000500',
      '-genesisactivationheight=1',
      '-chronicleactivationheight=2',
      '-maxstdtxvalidationduration=300',
      '-maxnonstdtxvalidationduration=1000',
      '-par=2',
      '-maxparallelblocks=1',
      '-maxparallelblocksperpeer=1'
    )
    t.after(() => docker('rm', '-f', container))
    for (let attempt = 0; attempt < 120; attempt++) {
      try {
        docker('exec', container, 'test', '-s', '/data/regtest/.cookie')
        break
      } catch (err) {
        if (attempt === 119) throw err
        await new Promise(r => setTimeout(r, 250))
      }
    }
    const rpc = (command: string, ...args: (string | number)[]) =>
      docker(
        'exec',
        container,
        'bitcoin-cli',
        '-datadir=/data',
        '-regtest',
        '-rpcwait',
        command,
        ...args.map(String)
      )
    const json = (command: string, ...args: (string | number)[]) =>
      JSON.parse(rpc(command, ...args))
    assert.equal(json('getblockchaininfo').chain, 'regtest')
    rpc('generate', 105)
    const priv = (n: number) => new PrivateKey(n),
      pk = (n: number) => hex(priv(n).toPublicKey().toString()),
      owner = (n: number) => hash160(pk(n)),
      plain = (n: number) => p2pkh(owner(n))
    function der(d: Bytes, n: number) {
      return Uint8Array.from(
        ECDSA.sign(new BigNumber(Array.from(d)), priv(n), true).toDER() as number[]
      )
    }
    function sign(tx: Transaction, n: number, k: number) {
      tx.inputs[n].unlockingScript = witness(bytes(der(hash256(preimage(tx, n)), k), [65]), pk(k))
    }
    function funded(k: number) {
      const txid = rpc('sendtoaddress', priv(k).toAddress('testnet'), '0.01000000')
      rpc('generate', 1)
      const parent = Transaction.fromHex(json('gettransaction', txid).hex)
      const ix = parent.outputs.findIndex(
        o => same(o.lockingScript.toBinary(), plain(k)) && o.satoshis === 1000000
      )
      assert.ok(ix >= 0)
      return input(parent, ix)
    }
    function submit(tx: Transaction, mine = true) {
      tx.inputs.forEach((_, n) => verifyInput(tx, n))
      assert.equal(rpc('sendrawtransaction', tx.toHex(), 'true'), tx.id('hex'))
      if (mine) {
        rpc('generate', 1)
        assert.ok(json('getrawtransaction', tx.id('hex'), 1).confirmations > 0)
      }
    }
    function confirmed(tx: Transaction) {
      const proof = json('getrawtransaction', tx.id('hex'), 1)
      assert.ok(proof.confirmations > 0)
      assert.equal(proof.hex, tx.toHex())
      return proof.blockhash
    }
    function live(i: TransactionInput) {
      assert.ok(rpc('gettxout', i.sourceTXID!, i.sourceOutputIndex), 'spent or missing outpoint')
    }
    function withBump(tx: Transaction) {
      const block = json('getblock', confirmed(tx))
      assert.equal(block.tx.length, 2)
      assert.equal(block.tx[1], tx.id('hex'))
      tx.merklePath = new MerklePath(block.height, [
        [
          { offset: 0, hash: block.tx[0] },
          { offset: 1, hash: block.tx[1], txid: true }
        ]
      ])
      assert.equal(
        tx.merklePath.computeRoot(tx.id('hex')),
        json('getblockheader', rpc('getblockhash', block.height)).merkleroot
      )
      return Uint8Array.from(tx.toBEEF())
    }
    const chain = hex(rpc('getblockhash', 0)),
      base = 'https://brc.dev/epic/v1/'
    const first = funded(20),
      raw = encodeCanonical({
        c: outpoint(first),
        p: { profile: base + 'fixed-key-invoice', amount: '10000', key: pk(21) }
      })
    const issue = new Transaction(
      1,
      [first],
      [...fixedInvoiceOutputs(raw), output(980000, plain(20))],
      0
    )
    sign(issue, 0, 20)
    submit(issue, false)
    const paid = buildFixedInvoicePayment(
      issue,
      payloadDigest(raw),
      [input(issue, 1)],
      [output(950000, plain(20))],
      21000
    )
    sign(paid, 1, 20)
    submit(paid, false)
    const block = json('getblock', json('generate', 1)[0])
    assert.ok(block.tx.includes(issue.id('hex')) && block.tx.includes(paid.id('hex')))
    assert.equal(json('gettxout', paid.id('hex'), 0).scriptPubKey.hex, hexOf(plain(21)))
    assert.equal(rpc('gettxout', issue.id('hex'), 0), '')
    t.diagnostic('Fixed-key same-block settlement ' + paid.id('hex'))
    for (const mode of ['basic', 'once', 'color']) {
      const once = mode !== 'basic',
        color = mode === 'color'
      let asset = 'bsv',
        deployment: Transaction | undefined
      if (color) {
        const supplyInput = funded(30)
        deployment = new Transaction(
          1,
          [supplyInput],
          [
            output(1, bytes(op('0'), numberPush(100000), op('2DROP'), plain(30))),
            output(980000, plain(30))
          ],
          0
        )
        sign(deployment, 0, 30)
        submit(deployment)
        asset = deployment.id('hex') + '_0'
      }
      const depInputs = deployment ? [input(deployment, 0), input(deployment, 1)] : [funded(30)],
        units = [40000, once ? 60000 : 75000]
      const deposits = new Transaction(
        1,
        depInputs,
        [
          ...units.map((n, i) =>
            output(
              color ? 1 : n,
              once ? campaignGuard(pk(31 + i), asset, BigInt(n)) : plain(31 + i)
            )
          ),
          output(850000, plain(30))
        ],
        0
      )
      deposits.inputs.forEach((_, n) => sign(deposits, n, 30))
      submit(deposits)
      const funding = funded(30),
        coins = units.map((n, i) => [outpoint(input(deposits, i)), String(n)])
      const reg = encodeCanonical({
        c: outpoint(funding),
        p: {
          profile: base + 'crowdfund',
          asset,
          goal: '100000',
          fee: '20000',
          expires: 2000000000,
          key: pk(30),
          script: plain(30),
          ...(once ? { mode: 'once', coins } : {})
        }
      })
      const issuance = new Transaction(
        1,
        [funding],
        [...campaignOutputs(reg), output(950000, plain(30))],
        0
      )
      sign(issuance, 0, 30)
      submit(issuance)
      const code = payloadDigest(reg),
        now = 1900000000
      const evidence: CampaignEvidence = {
        async approveSettlement(tx) {
          tx.inputs.forEach((_, n) => verifyInput(tx, n))
          assert.ok(tx.toUint8Array().length < 16000000)
        },
        async assertActive(parent) {
          confirmed(parent)
          live(input(parent, 0))
        },
        async approveDestination(o) {
          assert.ok(
            same(
              outputBytes(o),
              outputBytes(
                output(
                  color ? 1 : 100000,
                  color ? bytes(tokenPrefix(asset, 100000n), plain(30)) : plain(30)
                )
              )
            )
          )
        },
        async source(ref, _asset, current, offered) {
          const n = Number(uint(ref.slice(32))),
            proof = withBump(deposits)
          const parent = Transaction.fromBEEF(offered?.beef ?? proof, deposits.id('hex'))
          withBump(parent)
          let colorProof: Bytes | undefined
          if (deployment) {
            const lineage = new Beef()
            lineage.mergeBeef(withBump(deployment))
            lineage.mergeBeef(proof)
            colorProof = Uint8Array.from(lineage.toBinary())
            const packet = Beef.fromBinaryStrict(offered?.colorProof ?? colorProof)
            const deploy = packet.findAtomicTransaction(deployment.id('hex')),
              transfer = packet.findAtomicTransaction(parent.id('hex'))
            assert.ok(deploy && transfer)
            confirmed(deploy)
            confirmed(transfer)
            assert.equal(transfer.inputs[0].sourceTXID, deploy.id('hex'))
            assert.equal(transfer.inputs[0].sourceOutputIndex, 0)
            assert.ok(
              same(
                deploy.outputs[0].lockingScript.toBinary(),
                bytes(op('0'), numberPush(100000), op('2DROP'), plain(30))
              )
            )
            for (const [j, v] of units.entries())
              assert.ok(
                same(
                  transfer.outputs[j].lockingScript.toBinary(),
                  campaignGuard(pk(31 + j), asset, BigInt(v))
                )
              )
            assert.equal(
              units.reduce((a, b) => a + b, 0),
              100000
            )
          }
          if (current) live(input(parent, n))
          return { parent, units: BigInt(units[n]), owner: pk(31 + n), beef: proof, colorProof }
        }
      }
      const offers = await Promise.all(
        units.map(async (_u, i) =>
          encodePledge(
            await createPledge({
              issuance,
              code,
              chain,
              source: outpoint(input(deposits, i)),
              now,
              evidence,
              sign: async d => der(d, 31 + i)
            })
          )
        )
      )
      const settlement = await assemblePledges({ issuance, code, chain, offers, now, evidence })
      submit(settlement)
      assert.equal(json('gettxout', settlement.id('hex'), 0).value, color ? 0.00000001 : 0.001)
      assert.equal(Boolean(rpc('gettxout', issuance.id('hex'), 0)), !once)
      t.diagnostic(mode + ' assurance settlement ' + settlement.id('hex'))
    }
    const seller = 40,
      origin = funded(seller),
      deploy = new Transaction(
        1,
        [origin],
        [
          output(1, bytes(op('0'), numberPush(50), op('2DROP'), plain(seller))),
          output(980000, plain(seller))
        ],
        0
      )
    sign(deploy, 0, seller)
    submit(deploy)
    const supply = 50n,
      asset = deploy.id('hex') + '_0',
      amount = '50',
      height = Number(rpc('getblockcount')) + 15
    const reg = encodeCanonical({
      c: outpoint(input(deploy, 0)),
      p: {
        profile: base + 'auction',
        asset,
        amount,
        reserve: '80000',
        tick: '10000',
        sellerPKH: owner(seller),
        closeFee: '50000',
        closeHeight: height
      }
    })
    const issuance = new Transaction(
      1,
      [input(deploy, 0), input(deploy, 1)],
      [...auctionOutputs(reg), output(810000, plain(seller))],
      0
    )
    issuance.inputs.forEach((_, n) => sign(issuance, n, seller))
    submit(issuance)
    const h = { issuance, digest: payloadDigest(reg), raises: [] as Transaction[] }
    const e: AuctionEvidence = {
      async confirm(tx) {
        confirmed(tx)
      },
      async live(i) {
        live(i)
      },
      async approveLot(head, vout, id, units) {
        assert.equal(id, asset)
        assert.equal(units, supply)
        confirmed(deploy)
        assert.ok(
          same(
            deploy.outputs[0].lockingScript.toBinary(),
            bytes(op('0'), numberPush(supply), op('2DROP'), plain(seller))
          )
        )
        assert.ok(same(issuance.inputs[0].sourceTransaction!.toBinary(), deploy.toBinary()))
        assert.ok(
          same(
            head.outputs[vout].lockingScript.toBinary().slice(0, tokenPrefix(asset, supply).length),
            tokenPrefix(asset, supply)
          )
        )
      }
    }
    for (const [i, price] of [80000n, 110000n].entries()) {
      const k = 41 + i,
        coin = funded(k),
        dep = await prepareAuctionFunding({
          source: coin,
          fundingPKH: owner(k),
          fee: 20000,
          approve: async i => live(i),
          sign: async tx => {
            sign(tx, 0, k)
            return tx.inputs[0].unlockingScript!
          }
        })
      submit(dep)
      const bid = await buildAuctionBid(h, e, {
        deposit: dep,
        price,
        receivePKH: owner(k),
        refundPKH: owner(k),
        fundingPKH: owner(k),
        minerFee: 20000
      })
      sign(bid, 2, k)
      submit(bid)
      h.raises.push(bid)
    }
    assert.equal(json('gettxout', h.raises[1].id('hex'), 0).scriptPubKey.hex, hexOf(plain(41)))
    const toGo = height - Number(rpc('getblockcount'))
    if (toGo > 0) rpc('generate', toGo)
    const permit = await buildAuctionMaturity(h, e)
    submit(permit)
    const sale = await closeAuction(h, e, permit)
    submit(sale)
    assert.equal(
      json('gettxout', sale.id('hex'), 0).scriptPubKey.hex,
      hexOf(bytes(tokenPrefix(asset, supply), plain(42)))
    )
    assert.equal(json('gettxout', sale.id('hex'), 1).value, 0.0011)
    t.diagnostic('Mined token auction award ' + sale.id('hex'))
  }
)
