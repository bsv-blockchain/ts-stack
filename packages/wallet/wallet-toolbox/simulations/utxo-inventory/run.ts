import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { feeChart, multiInputChart, ratioChart, utxoCountChart } from './charts'
import { TOOLBOX_CONFIGS, runToolboxScenario, type ScenarioRun } from './engine'
import { summarize, transactionsToCsv, type ScenarioSummary } from './metrics'
import {
  BSV_USD,
  DEFAULT_MIX,
  FEE_RATES,
  HEADLINE_FEE_RATE,
  MIXES,
  SATS_PER_USD,
  SIMULATED_DAYS,
  buildMix,
  type MixId
} from './timeline'

export interface SimulationOutput {
  reference: {
    bsvUsd: number
    satsPerUsd: number
    simulatedDays: number
    feeModel: 'sat/kb'
    feeRates: number[]
    defaultMix: MixId
    headlineFeeRate: number
  }
  strategyMap: Array<{
    essay: number
    id: string
    toolboxConfig: 'single-change' | 'default-inventory'
    freshChangeKeys: true
    note: string
  }>
  baseline: {
    id: 'single-destination-baseline'
    label: string
    note: string
    rows: Array<{ mix: string; feeRate: number; changeOutputs: number; reusedChangeOutputsIfOneKey: number }>
  }
  summaries: ScenarioSummary[]
  runs: ScenarioRun[]
}

export interface WriteTargets {
  resultsDir: string
  chartsDir: string
}

function selection(profile: 'tiny' | 'full'): { mixes: MixId[]; fees: number[]; maxEvents?: number } {
  if (profile === 'tiny') return { mixes: [DEFAULT_MIX], fees: [HEADLINE_FEE_RATE], maxEvents: 4 }
  return { mixes: MIXES, fees: [...FEE_RATES] }
}

interface ScenarioJob {
  mix: MixId
  feeRate: number
  config: (typeof TOOLBOX_CONFIGS)[number]
  events: ReturnType<typeof buildMix>
}

function scenarioJobs(profile: 'tiny' | 'full'): ScenarioJob[] {
  const selected = selection(profile)
  return selected.mixes.flatMap(mix => {
    const events = buildMix(mix).slice(0, selected.maxEvents)
    return selected.fees.flatMap(feeRate => TOOLBOX_CONFIGS.map(config => ({ mix, feeRate, config, events })))
  })
}

async function runJobs(jobs: ScenarioJob[], index: number, runs: ScenarioRun[]): Promise<void> {
  const job = jobs[index]
  if (job == null) return
  runs.push(await runToolboxScenario(job.config, job.mix, job.feeRate, job.events))
  await runJobs(jobs, index + 1, runs)
}

export async function runSimulation(profile: 'tiny' | 'full', write?: WriteTargets): Promise<SimulationOutput> {
  const selected = selection(profile)
  const runs: ScenarioRun[] = []
  await runJobs(scenarioJobs(profile), 0, runs)
  const summaries = runs.map(summarize)
  const single = summaries.filter(summary => summary.config === 'single-change')
  const output: SimulationOutput = {
    reference: {
      bsvUsd: BSV_USD,
      satsPerUsd: SATS_PER_USD,
      simulatedDays: profile === 'tiny' ? 4 : SIMULATED_DAYS,
      feeModel: 'sat/kb',
      feeRates: selected.fees,
      defaultMix: DEFAULT_MIX,
      headlineFeeRate: HEADLINE_FEE_RATE
    },
    strategyMap: [
      {
        essay: 1,
        id: 'conventional-single-change',
        toolboxConfig: 'single-change',
        freshChangeKeys: true,
        note: 'Real wallet-toolbox with the default basket numberOfDesiredUTXOs set to 1. minimumDesiredUTXOValue stays 5000 and maxOutputsPerAction stays 8. The toolbox still derives a fresh BRC-29 change key for every change output.'
      },
      {
        essay: 2,
        id: 'fresh-keys-single-change',
        toolboxConfig: 'single-change',
        freshChangeKeys: true,
        note: 'The same real configuration as strategy 1. wallet-toolbox has no setting that reuses a change key, so fresh keys with one change output are not a second toolbox run.'
      },
      {
        essay: 3,
        id: 'default-inventory',
        toolboxConfig: 'default-inventory',
        freshChangeKeys: true,
        note: 'Unmodified default basket: 144 desired UTXOs, 5000 satoshi preferred value, at most 8 change outputs per action, surplus-only shaping.'
      }
    ],
    baseline: {
      id: 'single-destination-baseline',
      label: 'Baseline model, not wallet-toolbox',
      note: 'If every change output observed in the single-change toolbox run had paid the same destination key, reused change outputs would be one less than the change-output count. This counter does not select inputs, set fees, or build transactions.',
      rows: single.map(summary => ({
        mix: summary.mix,
        feeRate: summary.feeRate,
        changeOutputs: summary.changeOutputs,
        reusedChangeOutputsIfOneKey: Math.max(0, summary.changeOutputs - 1)
      }))
    },
    summaries,
    runs
  }
  if (write != null && profile === 'full') writeResults(output, write)
  return output
}

function writeResults(output: SimulationOutput, write: WriteTargets): void {
  mkdirSync(write.resultsDir, { recursive: true })
  mkdirSync(write.chartsDir, { recursive: true })
  const everyday = output.runs.filter(run => run.mix === DEFAULT_MIX && run.feeRate === HEADLINE_FEE_RATE)
  const everydaySummaries = output.summaries.filter(
    summary => summary.mix === DEFAULT_MIX && summary.feeRate === HEADLINE_FEE_RATE
  )
  const chartData = {
    utxoCount: everyday.map(run => ({
      config: run.config,
      points: run.utxoSeries.map(point => ({
        eventIndex: point.eventIndex,
        day: point.day,
        utxoCount: point.utxoCount,
        confirmedUtxoCount: point.confirmedUtxoCount
      }))
    })),
    summaries: everydaySummaries
  }
  writeFileSync(join(write.resultsDir, 'summary.json'), json(output.summaries))
  writeFileSync(
    join(write.resultsDir, 'manifest.json'),
    json({
      reference: output.reference,
      strategyMap: output.strategyMap,
      baseline: output.baseline,
      summaries: output.summaries
    })
  )
  writeFileSync(join(write.resultsDir, 'transactions.csv'), transactionsToCsv(output.runs))
  writeFileSync(join(write.resultsDir, 'chart-data.json'), json(chartData))
  writeFileSync(join(write.chartsDir, 'utxo-count-everyday-100.svg'), utxoCountChart(everyday))
  writeFileSync(join(write.chartsDir, 'ratio-everyday-100.svg'), ratioChart(everydaySummaries))
  writeFileSync(join(write.chartsDir, 'fees-everyday-100.svg'), feeChart(everydaySummaries))
  writeFileSync(join(write.chartsDir, 'multi-input-everyday-100.svg'), multiInputChart(everydaySummaries))
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

export function simulationJson(output: SimulationOutput): string {
  return json(output)
}
