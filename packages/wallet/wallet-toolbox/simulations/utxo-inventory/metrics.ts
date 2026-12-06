import { type ScenarioRun, type TxRecord } from './engine'

export interface RatioSummary {
  median: number
  p90: number
  max: number
}

export interface ScenarioSummary {
  config: ScenarioRun['config']
  mix: string
  feeRate: number
  outgoingPayments: number
  ratio: RatioSummary
  multiInputPayments: number
  multiInputPercent: number
  changeOutputs: number
  uniqueChangeKeys: number
  reusedChangeOutputs: number
  keysUsedMoreThanOnce: number
  totalFees: number
  inventoryCreationFees: number
  inventorySpendFees: number
  marginalInventoryInputFees: number
  shapingTransactions: number
  replenishPercent: number
  averageTxBytes: number
  finalUtxoCount: number
  finalConfirmedUtxoCount: number
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

/** Nearest-rank percentile. `sorted` must already be ascending. */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

export function summarize(run: ScenarioRun): ScenarioSummary {
  const outgoing = run.transactions.filter(tx => tx.kind === 'out')
  const ratios = outgoing.map(tx => tx.ratio ?? 0).sort((left, right) => left - right)
  const changeOutputs = outgoing.reduce((sum, tx) => sum + tx.changeOutputCount, 0)
  const counts = new Map<string, number>()
  for (const tx of outgoing) {
    for (const key of tx.changeKeys) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let reusedChangeOutputs = 0
  let keysUsedMoreThanOnce = 0
  for (const count of counts.values()) {
    if (count > 1) {
      keysUsedMoreThanOnce++
      reusedChangeOutputs += count - 1
    }
  }
  const totalFees = outgoing.reduce((sum, tx) => sum + tx.feeSatoshis, 0)
  const inventoryCreationFees = outgoing.reduce((sum, tx) => sum + tx.inventoryCreationFeeSatoshis, 0)
  const shapingTransactions = outgoing.filter(tx => tx.changeOutputCount > 1).length
  const multiInputPayments = outgoing.filter(tx => tx.inputCount > 1).length
  const last = run.utxoSeries[run.utxoSeries.length - 1]
  const averageTxBytes = outgoing.length === 0 ? 0 : outgoing.reduce((sum, tx) => sum + tx.txBytes, 0) / outgoing.length
  return {
    config: run.config,
    mix: run.mix,
    feeRate: run.feeRate,
    outgoingPayments: outgoing.length,
    ratio: {
      median: round6(percentile(ratios, 50)),
      p90: round6(percentile(ratios, 90)),
      max: round6(percentile(ratios, 100))
    },
    multiInputPayments,
    multiInputPercent: outgoing.length === 0 ? 0 : round2((100 * multiInputPayments) / outgoing.length),
    changeOutputs,
    uniqueChangeKeys: run.uniqueChangeKeys.length,
    reusedChangeOutputs,
    keysUsedMoreThanOnce,
    totalFees,
    inventoryCreationFees,
    inventorySpendFees: totalFees - inventoryCreationFees,
    marginalInventoryInputFees: outgoing.reduce((sum, tx) => sum + tx.inventoryInputMarginalFee, 0),
    shapingTransactions,
    replenishPercent: outgoing.length === 0 ? 0 : round2((100 * shapingTransactions) / outgoing.length),
    averageTxBytes: round2(averageTxBytes),
    finalUtxoCount: last?.utxoCount ?? 0,
    finalConfirmedUtxoCount: last?.confirmedUtxoCount ?? 0
  }
}

export function transactionsToCsv(runs: ScenarioRun[]): string {
  const header = [
    'config',
    'mix',
    'feeRate',
    'eventIndex',
    'day',
    'kind',
    'label',
    'recipient',
    'paidSatoshis',
    'inputSatoshis',
    'inputCount',
    'changeOutputCount',
    'feeSatoshis',
    'inventoryCreationFeeSatoshis',
    'txBytes',
    'status',
    'ratio',
    'txid'
  ]
  const lines = [header.join(',')]
  for (const run of runs) {
    for (const tx of run.transactions) lines.push(csvRow(run, tx))
  }
  return `${lines.join('\n')}\n`
}

function csvRow(run: ScenarioRun, tx: TxRecord): string {
  const cells = [
    run.config,
    run.mix,
    String(run.feeRate),
    String(tx.eventIndex),
    String(tx.day),
    tx.kind,
    tx.label,
    tx.recipient,
    String(tx.paidSatoshis),
    String(tx.inputSatoshis),
    String(tx.inputCount),
    String(tx.changeOutputCount),
    String(tx.feeSatoshis),
    String(tx.inventoryCreationFeeSatoshis),
    String(tx.txBytes),
    tx.status,
    tx.ratio == null ? '' : String(round6(tx.ratio)),
    tx.txid
  ]
  return cells.map(csvCell).join(',')
}

function csvCell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`
  return value
}
