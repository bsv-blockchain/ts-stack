import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMBINED_RULE, DENOMINATION_SATOSHIS, OUTPUT_ORDER, scoreTransactions, type PrivacyReport } from './adversary'
import { feeChart, multiInputChart, privacyChart, ratioChart, utxoCountChart } from './charts'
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
    id: 'single-change' | 'default-inventory'
    note: string
  }>
  privacy: PrivacyReport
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
  const privacy = privacyReport(runs)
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
        id: 'single-change',
        note: 'Real wallet-toolbox with numberOfDesiredUTXOs set to 1. minimumDesiredUTXOValue stays 5000 and maxOutputsPerAction stays 8. Each change output still uses a fresh BRC-29 key; that fact is not a separate strategy.'
      },
      {
        id: 'default-inventory',
        note: 'Unmodified default basket: 144 desired UTXOs, 5000 satoshi preferred value, at most 8 change outputs per action, surplus-only shaping.'
      }
    ],
    privacy,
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
  const privacyHeadline = output.privacy.byScenario.filter(
    scenario => scenario.mix === DEFAULT_MIX && scenario.feeRate === HEADLINE_FEE_RATE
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
    summaries: everydaySummaries,
    privacy: privacyHeadline
  }
  writeFileSync(join(write.resultsDir, 'summary.json'), json(output.summaries))
  writeFileSync(
    join(write.resultsDir, 'manifest.json'),
    json({
      reference: output.reference,
      strategyMap: output.strategyMap,
      privacy: output.privacy,
      summaries: output.summaries
    })
  )
  writeFileSync(join(write.resultsDir, 'privacy.json'), json(output.privacy))
  writeFileSync(join(write.resultsDir, 'transactions.csv'), transactionsToCsv(output.runs))
  writeFileSync(join(write.resultsDir, 'chart-data.json'), json(chartData))
  writeFileSync(join(write.chartsDir, 'utxo-count-everyday-100.svg'), utxoCountChart(everyday))
  writeFileSync(join(write.chartsDir, 'ratio-everyday-100.svg'), ratioChart(everydaySummaries))
  writeFileSync(join(write.chartsDir, 'fees-everyday-100.svg'), feeChart(everydaySummaries))
  writeFileSync(join(write.chartsDir, 'multi-input-everyday-100.svg'), multiInputChart(everydaySummaries))
  writeFileSync(join(write.chartsDir, 'privacy-everyday-100.svg'), privacyChart(privacyHeadline))
}

function privacyReport(runs: ScenarioRun[]): PrivacyReport {
  return {
    outputOrder: OUTPUT_ORDER,
    denominationSatoshis: DENOMINATION_SATOSHIS,
    combinedRule: COMBINED_RULE,
    byScenario: runs.map(run => ({
      config: run.config,
      mix: run.mix,
      feeRate: run.feeRate,
      ...scoreTransactions(run.transactions)
    }))
  }
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

export function simulationJson(output: SimulationOutput): string {
  return json(output)
}
