import { LockingScript, Transaction, type LookupAnswer } from '@bsv/sdk'
import { Bsv21Binary, Bsv21Token, isTokenShaped, tokenIdToString } from '@bsv/templates'

export interface ColorCoin {
  assetId: string
  amount: bigint
  role: 'authority' | 'value' | 'burn'
}
export interface ColorOutput extends ColorCoin {
  index: number
}
type Candidate = ColorOutput & { deploy: boolean; binary: boolean; mint: boolean }

function canonical(id: string, separator: string): boolean {
  return (
    /^[0-9a-f]{64}[._](0|[1-9]\d{0,9})$/.test(id) &&
    id[64] === separator &&
    Number(id.slice(65)) <= 0xffffffff
  )
}

function legacy(script: LockingScript, txid: string, index: number): Candidate | undefined {
  let data
  try {
    data = Bsv21Token.decode(script)
  } catch {
    return undefined // No valid BRC-160 envelope
  }
  const { op, id, amt } = data
  if (!['deploy+auth', 'deploy+mint', 'mint', 'auth', 'transfer', 'burn'].includes(op)) return
  const deploy = op === 'deploy+auth' || op === 'deploy+mint'
  if (!deploy && !canonical(id, '_')) return
  const digits = amt.replace(/^0+/, '') || '0'
  if (digits.length > 20 || BigInt(digits) > 0xffffffffffffffffn) return
  let role: ColorCoin['role'] = 'value'
  if (op === 'auth' || op === 'deploy+auth') role = 'authority'
  if (op === 'burn') role = 'burn'
  // A BRC-161 value output must be usable by a BRC-207 wallet. Binary
  // zero is an authority marker and is handled separately in binary().
  if (role === 'value' && digits === '0') return
  return {
    index,
    assetId: deploy ? txid + '_' + index : id,
    role,
    amount: BigInt(digits),
    deploy,
    binary: false,
    mint: op === 'mint'
  }
}

// The templates decoder accepts 32-byte asset IDs. Normalize only the prefix
// of a legacy 36-byte reference for decoding, never the signed transaction.
function binary(script: LockingScript, txid: string, index: number): Candidate | undefined {
  const first = script.chunks[0]
  let vout = 0
  if (first.op === 36 && first.data?.length === 36) {
    vout = new DataView(Uint8Array.from(first.data).buffer).getUint32(32, true)
    if (vout === 0 || first.invalidLength) return
    script = new LockingScript([
      { op: 32, data: first.data.slice(0, 32) },
      ...script.chunks.slice(1)
    ])
  }
  let decoded
  try {
    decoded = Bsv21Binary.decode(script)
  } catch {
    return undefined
  }
  const { tokenId, amount } = decoded
  if (!tokenId && index !== 0) return
  const assetId = tokenId ? tokenIdToString(tokenId).slice(0, 64) + '_' + vout : txid + '_0'
  return {
    index,
    assetId,
    role: amount === 0n ? 'authority' : 'value',
    amount,
    deploy: !tokenId,
    binary: true,
    mint: false
  }
}

function readCandidate(script: LockingScript, txid: string, index: number) {
  return isTokenShaped(script) ? binary(script, txid, index) : legacy(script, txid, index)
}

type Balance = { value: bigint; authority: boolean }

function select(group: Candidate[], balance: Balance): ColorOutput[] {
  // BRC-161 transfers and burns always need value coverage, even with an
  // authority. BRC-162 value outputs with an authority are mintable.
  const covered = group.filter(
    c => !c.deploy && c.role !== 'authority' && !c.mint && !(balance.authority && c.binary)
  )
  const enough = covered.reduce((n, c) => n + c.amount, 0n) <= balance.value
  return group
    .filter(c => {
      if (c.deploy) return true
      if (c.role === 'authority' || c.mint) return balance.authority
      return (balance.authority && c.binary) || enough
    })
    .map(({ index, assetId, amount, role }) => ({ index, assetId, amount, role }))
}

export interface ColorAdmission {
  inputs: string[]
  outputs: ColorOutput[]
  receipt: Record<string, { outputsToAdmit: number[]; coinsToRetain: number[] }>
}

function inputBalances(inputs: string[], prior: ReadonlyMap<string, ColorCoin>) {
  const balances = new Map<string, Balance>()
  for (const point of inputs) {
    const coin = prior.get(point)
    if (!coin || coin.role === 'burn') continue
    const balance = balances.get(coin.assetId) ?? { value: 0n, authority: false }
    if (coin.role === 'authority') balance.authority = true
    else balance.value += coin.amount
    balances.set(coin.assetId, balance)
  }
  return balances
}

function outputGroups(tx: Transaction) {
  const id = tx.id('hex')
  const groups = new Map<string, Candidate[]>()
  for (const [index, out] of tx.outputs.entries()) {
    const candidate = readCandidate(out.lockingScript, id, index)
    if (!candidate) continue
    const group = groups.get(candidate.assetId) ?? []
    group.push(candidate)
    groups.set(candidate.assetId, group)
  }
  return groups
}

function checkTopics(topics: readonly string[], expected: Set<string>, scoped: boolean) {
  if (
    topics.length === 0 ||
    (!scoped && topics.length !== expected.size) ||
    new Set(topics).size !== topics.length ||
    topics.some(t => !expected.has(t))
  )
    throw new Error('Mismatched color topics')
}

/**
 * Call inside a serializable write after authenticating BEEF. The map must be
 * populated only from the provider's unspent index, never caller metadata.
 * Consume every input even on imbalance (implicit burn). Record all admitted
 * outputs for history, excluding explicit burns from the spendable index.
 * For independently routed topics, use requested scope with a stable snapshot
 * of the inputs. All inputs are reserved for the same transaction, while
 * outputs and receipts belong only to the requested topics.
 */
export function admitColor(
  tx: Transaction,
  topics: readonly string[],
  prior: ReadonlyMap<string, ColorCoin>,
  options?: { scope: 'requested' }
): ColorAdmission {
  const inputs = tx.inputs.map(
    i => (i.sourceTXID ?? i.sourceTransaction?.id('hex')) + '.' + i.sourceOutputIndex
  )
  if (
    !inputs.length ||
    inputs.some(p => !canonical(p, '.')) ||
    new Set(inputs).size !== inputs.length
  )
    throw new Error('Invalid color inputs')
  const balances = inputBalances(inputs, prior)
  const groups = outputGroups(tx)
  const scoped = options?.scope === 'requested'
  const requested = new Set(topics)
  const receipt: ColorAdmission['receipt'] = {}
  const outputs: ColorOutput[] = []
  const expected = new Set([...balances.keys()].map(asset => 'tm_color_' + asset))
  for (const [asset, group] of groups) {
    const balance = balances.get(asset)
    if (!balance && !group.some(c => c.deploy)) continue
    const topic = balance ? 'tm_color_' + asset : 'tm_color'
    expected.add(topic)
    if (scoped && !requested.has(topic)) continue
    const admitted = select(group, balance ?? { value: 0n, authority: false })
    outputs.push(...admitted)
    const entry = receipt[topic] ?? { outputsToAdmit: [], coinsToRetain: [] }
    entry.outputsToAdmit.push(...admitted.map(c => c.index))
    receipt[topic] = entry
  }
  checkTopics(topics, expected, scoped)
  for (const t of topics) receipt[t] ??= { outputsToAdmit: [], coinsToRetain: [] }
  return { inputs, outputs, receipt }
}

export interface ColorQuery {
  assetId: string
  history: boolean
  outpoints: string[]
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Validate the BRC-207 service and query together before consulting the index. */
export function readColorQuestion(question: unknown): ColorQuery {
  if (!record(question) || !record(question.query)) throw new Error('Invalid color question')
  const { service, query } = question
  const { assetId, type, topic, version, outpoints } = query
  if (
    typeof assetId !== 'string' ||
    !canonical(assetId, '_') ||
    service !== 'ls_color_' + assetId ||
    topic !== 'tm_color_' + assetId ||
    version !== 1 ||
    (type !== 'color-admission' && type !== 'color-spendability') ||
    !Array.isArray(outpoints) ||
    outpoints.some(p => typeof p !== 'string' || !canonical(p, '.')) ||
    new Set(outpoints).size !== outpoints.length
  )
    throw new Error('Invalid color question')
  return { assetId, history: type === 'color-admission', outpoints: [...outpoints] }
}

/** Read one consistent snapshot. Bind each proof to the exact indexed outpoint. */
export function answerColor(
  query: ColorQuery,
  rows: ReadonlyMap<string, { assetId: string; spent: boolean; beef: number[] }>
): LookupAnswer {
  const outputs: LookupAnswer['outputs'] = []
  for (const point of query.outpoints) {
    const row = rows.get(point)
    if (row?.assetId !== query.assetId || (!query.history && row.spent !== false)) continue
    const txid = point.slice(0, 64)
    const outputIndex = Number(point.slice(65))
    const tx = Transaction.fromBEEF(row.beef, txid)
    const output = tx.outputs[outputIndex]
    if (tx.id('hex') !== txid || !output) throw new Error('Corrupt color index')
    const candidate = readCandidate(output.lockingScript, txid, outputIndex)
    if (candidate?.assetId !== query.assetId) throw new Error('Corrupt color index')
    if (candidate.role === 'burn' && !query.history) continue
    outputs.push({ txid, outputIndex, beef: row.beef })
  }
  return { type: 'output-list', outputs }
}
