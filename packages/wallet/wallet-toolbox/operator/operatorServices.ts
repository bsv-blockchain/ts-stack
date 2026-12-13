import type { Chain, KnownOutpoint, OutpointStatus, Services } from '../out/src'
import type { OperatorPlan } from './contracts'

/** Supplying a legacy option explicitly is the compatibility opt-in. An inherited secret alone is inert. */
export function legacyKey(
  options: ReadonlyMap<string, string | true>,
  flag: string,
  variable: string
): string | undefined {
  return options.has(flag) ? process.env[variable] || undefined : undefined
}

export async function operatorServiceOptions(
  chain: Chain,
  options: ReadonlyMap<string, string | true>,
  plan: OperatorPlan
) {
  const toolbox = await import('../out/src/index.js')
  const config = toolbox.Services.createDefaultOptions(chain)
  const setting = process.env.WALLET_STORAGE_OUTPOINT_CONNECTIONS
  if (setting) config.outpointProviders = toolbox.configuredOutpointProviders(setting, toolbox.TeranodeOutpointProvider)
  config.whatsOnChainApiKey = legacyKey(
    options,
    'whatsonchain-api-key-env',
    String(plan.parameters.whatsonchainApiKeyEnvironment)
  )
  return config
}

/** The service verifies the current tip and evidence. Bind its ordered answers to this exact request. */
export async function inspectOutpoints(services: Services, points: KnownOutpoint[]): Promise<OutpointStatus[]> {
  const { runInSeries } = await import('../out/src/utility/runInSeries.js')
  const { outpointBatches } = await import('../out/src/services/outpointStatus.js')
  const results: OutpointStatus[] = []
  await runInSeries(outpointBatches(points), async batch => {
    const statuses = await services.getOutpointStatuses(batch)
    if (
      statuses.length !== batch.length ||
      statuses.some((row, i) => row.txid !== batch[i].txid || row.vout !== batch[i].vout)
    )
      throw new Error('Incomplete or mismatched outpoint status response')
    results.push(...statuses)
  })
  return results
}
