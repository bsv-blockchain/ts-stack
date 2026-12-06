import { join } from 'node:path'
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
      summaries: Array<{ config: string; reusedChangeOutputs: number; changeOutputs: number }>
      runs: Array<{
        config: string
        transactions: Array<{
          kind: string
          label: string
          changeOutputCount: number
          status: string
          changeKeys: string[]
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
    expect(parsed.summaries.every(summary => summary.reusedChangeOutputs === 0)).toBe(true)
    const singleKeys = single?.transactions.flatMap(tx => tx.changeKeys) ?? []
    expect(new Set(singleKeys).size).toBe(singleKeys.length)
  }, 180_000)
}
