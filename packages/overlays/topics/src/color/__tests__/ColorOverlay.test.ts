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
