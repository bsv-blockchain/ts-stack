import { join } from 'node:path'
import { OUTPUT_ORDER, scoreTransactions } from './adversary'
import { runSimulation, simulationJson } from './run'

const profile = process.env.UTXO_INVENTORY_PROFILE === 'full' ? 'full' : 'tiny'

if (profile === 'full') {
  test(
    'utxo inventory simulation writes the committed measurement',
    async () => {
      const output = await runSimulation('full', {
        resultsDir: join(process.cwd(), 'simulations/utxo-inventory/results'),
        chartsDir: join(process.cwd(), '../../../docs/assets/diagrams/utxo-inventory')
      })
      expect(output.summaries).toHaveLength(18)
      expect(output.runs).toHaveLength(18)
      expect(output.summaries.every(summary => summary.outgoingPayments > 0)).toBe(true)
    },
    60 * 60 * 1000
  )
} else {
  test('tiny utxo inventory simulation is byte-identical and uses both toolbox configs', async () => {
    const first = simulationJson(await runSimulation('tiny'))
    const second = simulationJson(await runSimulation('tiny'))
    expect(first).toBe(second)
    const parsed = JSON.parse(first) as {
      privacy: { outputOrder: { shuffled: boolean } }
      runs: Array<{
        config: string
        transactions: Array<{
          kind: 'in' | 'out'
          label: string
          changeOutputCount: number
          status: string
          inputValues: number[]
          outputValues: number[]
          paymentOutputIndex: number
        }>
      }>
    }
    const single = parsed.runs.find(run => run.config === 'single-change')
    const inventory = parsed.runs.find(run => run.config === 'default-inventory')
    const singleRent = single?.transactions.find(tx => tx.kind === 'out' && tx.label === 'monthly rent')
    const inventoryRent = inventory?.transactions.find(tx => tx.kind === 'out' && tx.label === 'monthly rent')
    expect(singleRent?.status).toBe('completed')
    expect(inventoryRent?.status).toBe('completed')
    expect(singleRent?.changeOutputCount).toBe(1)
    expect(inventoryRent?.changeOutputCount).toBeGreaterThan(1)
    expect(OUTPUT_ORDER.shuffled).toBe(true)
    expect(parsed.privacy.outputOrder.shuffled).toBe(true)
    expect(OUTPUT_ORDER.citations.some(citation => citation.includes('randomizeOutputs'))).toBe(true)
    const outgoing = (single?.transactions ?? []).filter(tx => tx.kind === 'out')
    expect(new Set(outgoing.map(tx => tx.paymentOutputIndex)).size).toBeGreaterThan(1)
    for (const run of parsed.runs) {
      const privacy = scoreTransactions(run.transactions)
      for (const score of privacy.outgoing) {
        expect(score.correctRate).toBeGreaterThanOrEqual(0)
        expect(score.correctRate).toBeLessThanOrEqual(1)
        expect(score.abstainRate).toBeGreaterThanOrEqual(0)
        expect(score.abstainRate).toBeLessThanOrEqual(1)
      }
    }
  }, 180_000)
}
