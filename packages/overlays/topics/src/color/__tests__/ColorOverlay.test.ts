import { LockingScript, OP, P2PKH, Transaction, UnlockingScript, Utils } from '@bsv/sdk'
import { Bsv21Binary } from '@bsv/templates'
import { admitColor, answerColor, readColorQuestion, type ColorCoin } from '../ColorOverlay.js'

const owner = Array(20).fill(1)
const codec = new Bsv21Binary()
const parent = '01'.repeat(32)
const assetId = parent + '_0'
const topic = 'tm_color_' + assetId
const point = parent + '.0'
const prior = new Map<string, ColorCoin>([[point, { assetId, amount: 100n, role: 'value' }]])
function make(...scripts: LockingScript[]) {
  const tx = new Transaction()
  tx.addInput({ sourceTXID: parent, sourceOutputIndex: 0, unlockingScript: new UnlockingScript() })
  for (const lockingScript of scripts) tx.addOutput({ satoshis: 7, lockingScript })
  return tx
}
function json(op: string, params: Record<string, string>) {
  const script = new LockingScript()
  script
    .writeOpCode(OP.OP_FALSE)
    .writeOpCode(OP.OP_IF)
    .writeBin(Utils.toArray('ord', 'utf8'))
    .writeOpCode(OP.OP_1)
    .writeBin(Utils.toArray('application/bsv-20', 'utf8'))
    .writeOpCode(OP.OP_0)
    .writeBin(Utils.toArray(JSON.stringify({ p: 'bsv-20', op, ...params }), 'utf8'))
    .writeOpCode(OP.OP_ENDIF)
  return new LockingScript([...script.chunks, ...new P2PKH().lock(owner).chunks])
}
const lock = (amount: bigint) => codec.lock(assetId, amount, owner)

test('deploy derives ID, independent of carrier value and caller metadata', () => {
  const tx = make(codec.lock(null, 100n, owner))
  const result = admitColor(tx, ['tm_color'], new Map())
  expect(result.outputs).toEqual([
    { assetId: tx.id('hex') + '_0', index: 0, role: 'value', amount: 100n }
  ])
  expect(result.receipt.tm_color.outputsToAdmit).toEqual([0])
  expect(() => admitColor(tx, [topic], new Map())).toThrow()
  expect(() =>
    admitColor(make(lock(1n), codec.lock(null, 100n, owner)), ['tm_color'], new Map())
  ).toThrow()
})
test('balances, burns and authority are independent', () => {
  const tx = make(lock(71n), lock(29n), lock(0n))
  expect(admitColor(tx, [topic], prior).receipt[topic].outputsToAdmit).toEqual([0, 1])
  expect(admitColor(make(lock(101n)), [topic], prior).outputs).toEqual([])
  expect(
    admitColor(
      make(lock(90n), json('burn', { id: assetId, amt: '10' })),
      [topic],
      prior
    ).outputs.map(c => c.role)
  ).toEqual(['value', 'burn'])
  expect(
    admitColor(make(lock(90n), json('transfer', { id: assetId, amt: '11' })), [topic], prior)
      .outputs
  ).toEqual([])
  expect(
    admitColor(
      make(lock(111n), lock(0n)),
      [topic],
      new Map([[point, { assetId, role: 'authority', amount: 0n }]])
    ).outputs
  ).toHaveLength(2)
  expect(() => admitColor(tx, [topic], new Map())).toThrow()
  tx.inputs.push(tx.inputs[0])
  expect(() => admitColor(tx, [topic], prior)).toThrow()
})
test('nonzero legacy deploy and canonical little-endian 36-byte reference', () => {
  const deploy = make(new P2PKH().lock(owner), json('deploy+mint', { amt: '22' }))
  expect(admitColor(deploy, ['tm_color'], new Map()).outputs[0].assetId).toBe(
    deploy.id('hex') + '_1'
  )
  const id = parent + '_257'
  const legacy = new Map<string, ColorCoin>([[point, { assetId: id, role: 'value', amount: 22n }]])
  const ref = new LockingScript([
    { op: 36, data: [...Array(32).fill(1), 1, 1, 0, 0] },
    ...lock(22n).chunks.slice(1)
  ])
  expect(admitColor(make(ref), ['tm_color_' + id], legacy).outputs[0].assetId).toBe(id)
  const zero = new LockingScript([
    { op: 36, data: [...Array(32).fill(1), 0, 0, 0, 0] },
    ...lock(22n).chunks.slice(1)
  ])
  expect(admitColor(make(zero), [topic], prior).outputs).toEqual([])
})
test('queries bind service, topic, outpoints and spent visibility', () => {
  const tx = make(lock(1n))
  const p = tx.id('hex') + '.0'
  const question = {
    service: 'ls_color_' + assetId,
    query: { assetId, topic, type: 'color-admission', version: 1, outpoints: [p] }
  }
  const query = readColorQuestion(question)
  const rows = new Map([[p, { assetId, beef: tx.toAtomicBEEF(true), spent: true }]])
  expect(answerColor(query, rows).outputs).toHaveLength(1)
  question.query.type = 'color-spendability'
  expect(answerColor(readColorQuestion(question), rows).outputs).toHaveLength(0)
  expect(() => readColorQuestion({ ...question, service: 'ls_other' })).toThrow()
  question.query.outpoints.push(p)
  expect(() => readColorQuestion(question)).toThrow()
})

// Replay the token amounts and input positions from the desktop TTN run with
// synthetic outpoints. No account data, private receipts or network access.
test('an invoice payment spends a marker, a 71-unit coin and fee funding exactly once', () => {
  const deploy = make(codec.lock(null, 100n, owner))
  const [coin] = admitColor(deploy, ['tm_color'], new Map()).outputs
  const asset = coin.assetId
  const service = 'ls_color_' + asset
  const name = 'tm_color_' + asset
  const value = (n: bigint) => codec.lock(asset, n, owner)
  const split = new Transaction()
  split.addInput({
    sourceTransaction: deploy,
    sourceOutputIndex: 0,
    unlockingScript: new UnlockingScript()
  })
  for (const n of [29n, 71n]) split.addOutput({ satoshis: 1, lockingScript: value(n) })
  const start = deploy.id('hex') + '.0'
  const transfer = admitColor(split, [name], new Map([[start, coin]]))
  expect(transfer.inputs).toEqual([start])
  const spent = split.id('hex') + '.1'
  const payment = make(value(29n), value(42n), new P2PKH().lock(owner))
  payment.addInput({
    sourceTransaction: split,
    sourceOutputIndex: 1,
    unlockingScript: new UnlockingScript()
  })
  const funding = '02'.repeat(32)
  payment.addInput({
    sourceTXID: funding,
    sourceOutputIndex: 1,
    unlockingScript: new UnlockingScript()
  })
  const result = admitColor(payment, [name], new Map([[spent, transfer.outputs[1]]]))
  expect(result.inputs).toEqual([point, spent, funding + '.1'])
  expect(result.receipt).toEqual({ [name]: { outputsToAdmit: [0, 1], coinsToRetain: [] } })
  expect(result.outputs.map(o => o.amount)).toEqual([29n, 42n])
  const paid = payment.id('hex') + '.0'
  const change = payment.id('hex') + '.1'
  const rows = new Map([
    [start, { assetId: asset, spent: true, beef: deploy.toAtomicBEEF(true) }],
    [spent, { assetId: asset, spent: true, beef: split.toAtomicBEEF(true) }],
    ...[paid, change].map(
      p => [p, { assetId: asset, spent: false, beef: payment.toAtomicBEEF(true) }] as const
    )
  ] as const)
  function lookup(type: string) {
    const query = {
      type,
      assetId: asset,
      topic: name,
      version: 1,
      outpoints: [start, spent, paid, change, point]
    }
    return answerColor(readColorQuestion({ service, query }), rows).outputs?.map(
      o => o.txid + '.' + o.outputIndex
    )
  }
  expect(lookup('color-spendability')).toEqual([paid, change])
  expect(lookup('color-admission')).toEqual([start, spent, paid, change])
})

test('admission isolates assets, sums inputs and records even a complete implicit burn', () => {
  const other = 'ab'.repeat(32) + '_0'
  const name = 'tm_color_' + other
  const tx = make(lock(105n), codec.lock(other, 11n, owner), lock(2n))
  const coins = new Map(prior)
  for (const [n, asset, amount] of [
    [1, assetId, 7n],
    [2, other, 10n]
  ] as const) {
    tx.addInput({
      sourceTXID: parent,
      sourceOutputIndex: n,
      unlockingScript: new UnlockingScript()
    })
    coins.set(parent + '.' + n, { assetId: asset, amount, role: 'value' })
  }
  expect(() => admitColor(tx, [topic], coins)).toThrow(/topics/)
  expect(() => admitColor(tx, [topic, topic], coins)).toThrow(/topics/)
  const result = admitColor(tx, [name, topic], coins)
  expect(result.receipt[topic].outputsToAdmit).toEqual([0, 2])
  expect(result.receipt[name].outputsToAdmit).toEqual([])
  expect(result.inputs).toHaveLength(3)
  const burn = admitColor(make(new P2PKH().lock(owner)), [topic], prior)
  expect(burn.receipt[topic]).toEqual({ outputsToAdmit: [], coinsToRetain: [] })
  expect(burn.inputs).toEqual([point])
})

test('authority permits minting, never an unfunded legacy transfer or replaying a burn', () => {
  const auth = make(json('deploy+auth', {}))
  expect(admitColor(auth, ['tm_color'], new Map()).outputs[0]).toMatchObject({
    role: 'authority',
    amount: 0n
  })
  const tx = make(
    json('auth', { id: assetId }),
    json('mint', { id: assetId, amt: '5' }),
    json('transfer', { id: assetId, amt: '1' })
  )
  const coins = new Map<string, ColorCoin>([[point, { assetId, amount: 0n, role: 'authority' }]])
  expect(admitColor(tx, [topic], coins).outputs.map(o => o.index)).toEqual([0, 1])
  expect(admitColor(tx, [topic], prior).outputs.map(o => o.index)).toEqual([2])
  coins.set(point, { assetId, amount: 100n, role: 'burn' })
  expect(() => admitColor(tx, [topic], coins)).toThrow(/topics/)
})

test('ignores malformed prefixes, unknown operations and out-of-range amounts alongside valid outputs', () => {
  const oversized = '18446744073709551616'
  const bad = new LockingScript([{ op: 1, data: [1] }, ...lock(5n).chunks.slice(1)])
  const tx = make(
    bad,
    json('send', { id: assetId, amt: '1' }),
    json('transfer', { id: 'bad', amt: '1' }),
    json('transfer', { id: assetId, amt: oversized }),
    json('transfer', { id: assetId, amt: '000100' })
  )
  expect(admitColor(tx, [topic], prior).outputs).toEqual([
    { index: 4, role: 'value', amount: 100n, assetId }
  ])
  const max = make(json('deploy+mint', { amt: '18446744073709551615' }))
  expect(admitColor(max, ['tm_color'], new Map()).outputs[0].amount).toBe(0xffffffffffffffffn)
})

const query = { type: 'color-spendability', version: 1, assetId, topic, outpoints: [point] }
const service = 'ls_color_' + assetId
test.each([
  null,
  {},
  { service, query: null },
  ...[
    { version: 2 },
    { topic: 'tm_color' },
    { type: 'color' },
    { assetId: parent + '_00' },
    { outpoints: null },
    { outpoints: [parent + '.01'] },
    { outpoints: [parent + '.4294967296'] },
    { outpoints: [0] }
  ].map(patch => ({ service, query: { ...query, ...patch } }))
])('rejects malformed lookup %#', question => {
  expect(() => readColorQuestion(question)).toThrow(/Invalid color question/)
})

test('a missing row is a negative answer and mismatched asset evidence fails closed', () => {
  const tx = make(lock(5n), new P2PKH().lock(owner))
  const beef = tx.toAtomicBEEF(true)
  const other = '03'.repeat(32) + '_0'
  const out = tx.id('hex') + '.0'
  const check = (vout: number, asset: string, rowAsset: string) => {
    const p = tx.id('hex') + '.' + vout
    return answerColor(
      { assetId: asset, history: false, outpoints: [p] },
      new Map([[p, { assetId: rowAsset, spent: false, beef }]])
    )
  }
  expect(answerColor({ assetId, history: true, outpoints: [out] }, new Map()).outputs).toEqual([])
  expect(check(0, assetId, other).outputs).toEqual([])
  expect(() => check(2, assetId, assetId)).toThrow(/Corrupt/)
  expect(() => check(0, other, other)).toThrow(/Corrupt/)
  expect(() => check(1, assetId, assetId)).toThrow(/Corrupt/)
})

test('burns are historical only even if the index has no later spend', () => {
  const tx = make(json('burn', { id: assetId, amt: '100' }))
  const burn = tx.id('hex') + '.0'
  const rows = new Map([[burn, { assetId, spent: false, beef: tx.toAtomicBEEF(true) }]])
  const lookup = { assetId, history: false, outpoints: [burn] }
  expect(answerColor(lookup, rows).outputs).toEqual([])
  expect(answerColor({ ...lookup, history: true }, rows).outputs).toHaveLength(1)
})

test('admission rejects absent inputs and unknown assets cannot add a topic', () => {
  expect(() => admitColor(new Transaction(), ['tm_color'], new Map())).toThrow(/inputs/)
  expect(() => admitColor(make(lock(7n)), [topic], new Map())).toThrow(/topics/)
  const tx = make(lock(2n), codec.lock('fe'.repeat(32) + '_0', 1n, owner))
  expect(admitColor(tx, [topic], prior).outputs.map(o => o.index)).toEqual([0])
})

test('questions snapshot canonical outpoints without retaining the caller array', () => {
  const outpoints = [parent + '.4294967295']
  const parsed = readColorQuestion({ service, query: { ...query, outpoints } })
  outpoints.push(point)
  expect(parsed.outpoints).toEqual([parent + '.4294967295'])
})

test('one provider can receive independent topic calls for the same signed transaction', () => {
  const other = '02'.repeat(32) + '_0'
  const second = 'tm_color_' + other
  const tx = make(lock(60n), codec.lock(other, 90n, owner))
  tx.addInput({ sourceTXID: parent, sourceOutputIndex: 1, unlockingScript: new UnlockingScript() })
  const coins = new Map(prior)
  coins.set(parent + '.1', { assetId: other, amount: 90n, role: 'value' })
  const both = admitColor(tx, [topic, second], coins)
  const split = (names: string[]) => admitColor(tx, names, coins, { scope: 'requested' })
  const first = split([topic])
  const next = split([second])
  expect(first.inputs).toEqual(both.inputs)
  expect(next.inputs).toEqual(both.inputs)
  expect(first.outputs).toEqual([both.outputs[0]])
  expect(next.outputs).toEqual([both.outputs[1]])
  expect(first.receipt).toEqual({ [topic]: both.receipt[topic] })
  expect(next.receipt).toEqual({ [second]: both.receipt[second] })
  expect(split([topic])).toEqual(first)
  expect(() => admitColor(tx, [topic], coins)).toThrow(/topics/)
  for (const names of [[], [topic, topic], [second, 'tm_color'], ['tm_color_unknown']]) {
    expect(() => split(names)).toThrow(/topics/)
  }
})

test('requested scope separates deployment from consumption including an implicit burn', () => {
  const tx = make(json('deploy+mint', { amt: '5' }))
  const opts = { scope: 'requested' } as const
  const consumed = admitColor(tx, [topic], prior, opts)
  expect(consumed.outputs).toEqual([])
  expect(consumed.receipt).toEqual({ [topic]: { outputsToAdmit: [], coinsToRetain: [] } })
  const deployed = admitColor(tx, ['tm_color'], prior, opts)
  expect(deployed.outputs.map(o => o.index)).toEqual([0])
  expect(Object.keys(deployed.receipt)).toEqual(['tm_color'])
})

test('zero-value legacy outputs do not become wallet coins or deployment seeds', () => {
  expect(() =>
    admitColor(make(json('deploy+mint', { amt: '0' })), ['tm_color'], new Map())
  ).toThrow(/topics/)
  const tx = make(
    json('transfer', { id: assetId, amt: '0' }),
    json('mint', { id: assetId, amt: '0000' }),
    json('auth', { id: assetId })
  )
  const coins = new Map<string, ColorCoin>([[point, { assetId, amount: 0n, role: 'authority' }]])
  expect(admitColor(tx, [topic], coins).outputs.map(o => o.index)).toEqual([2])
  const out = tx.id('hex') + '.0'
  const rows = new Map([[out, { assetId, spent: false, beef: tx.toAtomicBEEF(true) }]])
  expect(() => answerColor({ assetId, history: false, outpoints: [out] }, rows)).toThrow(/Corrupt/)
})

test('spendability requires an explicit unspent observation', () => {
  const tx = make(lock(3n))
  const out = tx.id('hex') + '.0'
  for (const spent of [null, undefined, 0, 'false']) {
    const rows = new Map([
      [out, { assetId, spent: spent as unknown as boolean, beef: tx.toAtomicBEEF(true) }]
    ])
    expect(answerColor({ assetId, history: false, outpoints: [out] }, rows).outputs).toEqual([])
  }
})
