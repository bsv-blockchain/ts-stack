import { inspectOutpoints, operatorServiceOptions } from '../operatorServices'
import type { Chain, OutpointStatus } from '../../out/src'
import { OperatorCommand, OperatorEvidence } from '../contracts'
import { findOutputWithoutScript } from '../outputLookup'
import { booleanOption, environmentName, optionInteger, optionString, parseChain, requiredEnvironment } from '../safety'

type WalletModule = typeof import('../../out/src/index.js')
type StorageInstance = InstanceType<WalletModule['StorageKnex']>
type ServicesInstance = InstanceType<WalletModule['Services']>
type CustomOutputOutcome = 'unknown' | 'spent' | 'changed' | 'restored' | 'unavailable-script' | 'verified-utxo'

interface CustomOutputCounts {
  recoveredScripts: number
  restored: number
  reviewed: number
  unavailableScripts: number
  verifiedUtxos: number
  unknown: number
  spent: number
  changed: number
}

export async function reviewCustomOutput(
  storage: StorageInstance,
  services: ServicesInstance,
  outputId: number,
  restore: boolean,
  observed?: OutpointStatus
): Promise<{ outcome: CustomOutputOutcome; recoveredScript: boolean }> {
  const output = await storage.findOutputById(outputId)
  if (output === undefined || output.txid === undefined) {
    return { outcome: 'unavailable-script', recoveredScript: false }
  }
  let lockingScript = output.lockingScript
  let recoveredScript = false
  if (lockingScript === undefined || lockingScript.length === 0) {
    lockingScript = await storage.getRawTxOfKnownValidTransaction(output.txid, output.scriptOffset, output.scriptLength)
    if (lockingScript === undefined || lockingScript.length === 0) {
      return { outcome: 'unavailable-script', recoveredScript: false }
    }
    recoveredScript = true
  }
  const { txid, vout } = output
  const row = observed ?? (await inspectOutpoints(services, [{ txid, vout }]))[0]
  if (row.txid !== txid || row.vout !== vout) return { outcome: 'changed', recoveredScript }
  if (row.status !== 'unspent') return { outcome: row.status, recoveredScript }
  if (!restore) return { outcome: 'verified-utxo', recoveredScript }

  // Recheck after remote I/O. Never overwrite a concurrent spend, reservation or reassignment.
  const restored = await storage.transaction(async trx => {
    const candidate = await storage
      .toDb(trx)('outputs as o')
      .join('transactions as t', 'o.transactionId', 't.transactionId')
      .where({
        'o.outputId': outputId,
        'o.txid': txid,
        'o.vout': vout,
        'o.userId': output.userId,
        'o.transactionId': output.transactionId,
        'o.satoshis': output.satoshis,
        'o.type': 'custom',
        'o.spendable': false,
        't.status': 'completed',
        't.txid': txid,
        't.userId': output.userId
      })
      .whereNull('o.spentBy')
      .forUpdate()
      .first('o.outputId')
    const age = Date.now() - row.observedAt
    if (!candidate || !Number.isSafeInteger(row.observedAt) || age < 0 || age >= 10_000) return false
    return (await storage.updateOutput(outputId, { spendable: true }, trx)) === 1
  })
  if (!restored) return { outcome: 'changed', recoveredScript }
  const persisted = await findOutputWithoutScript(storage, output.outputId)
  if (persisted?.spendable !== true) {
    throw new Error(`Restored output ${output.outputId} did not persist as spendable`)
  }
  return { outcome: 'restored', recoveredScript }
}

function recordCustomOutput(counts: CustomOutputCounts, result: Awaited<ReturnType<typeof reviewCustomOutput>>): void {
  counts.reviewed++
  if (result.recoveredScript) counts.recoveredScripts++
  if (result.outcome === 'changed' || result.outcome === 'unknown' || result.outcome === 'spent')
    counts[result.outcome]++
  if (result.outcome === 'unavailable-script') counts.unavailableScripts++
  if (result.outcome === 'verified-utxo' || result.outcome === 'restored') counts.verifiedUtxos++
  if (result.outcome === 'restored') counts.restored++
}

async function reviewCustomOutputPages(
  storage: StorageInstance,
  services: ServicesInstance,
  initialAfterOutputId: number,
  pageSize: number,
  maxRecords: number,
  restore: boolean
): Promise<{ counts: CustomOutputCounts; finalOutputId: number }> {
  const counts: CustomOutputCounts = {
    recoveredScripts: 0,
    restored: 0,
    reviewed: 0,
    unavailableScripts: 0,
    verifiedUtxos: 0,
    unknown: 0,
    spent: 0,
    changed: 0
  }
  const { runInSeries } = await import('../../out/src/utility/runInSeries.js')
  const { MAX_OUTPOINT_BATCH } = await import('../../out/src/services/outpointStatus.js')
  let afterOutputId = initialAfterOutputId
  while (counts.reviewed < maxRecords) {
    const limit = Math.min(MAX_OUTPOINT_BATCH, pageSize, maxRecords - counts.reviewed)
    const rows = await storage
      .toDb()<{ outputId: number; txid: string; vout: number }>('outputs as o')
      .join('transactions as t', 'o.transactionId', 't.transactionId')
      .where('o.outputId', '>', afterOutputId)
      .where('o.type', 'custom')
      .whereNull('o.spentBy')
      .where('o.spendable', false)
      .where('t.status', 'completed')
      .orderBy('o.outputId', 'asc')
      .limit(limit)
      .whereNotNull('o.txid')
      .select('o.outputId', 'o.txid', 'o.vout')

    const statuses = await inspectOutpoints(
      services,
      rows.map(({ txid, vout }) => ({ txid, vout }))
    )
    await runInSeries(rows.entries(), async ([i, row]) => {
      afterOutputId = row.outputId
      const result = await reviewCustomOutput(storage, services, row.outputId, restore, statuses[i])
      recordCustomOutput(counts, result)
    })
    if (rows.length < limit) break
  }
  return { counts, finalOutputId: afterOutputId }
}

export const walletReviewCustomOutputsCommand: OperatorCommand = {
  name: 'wallet-review-custom-outputs',
  description: 'Review completed custom outputs marked unspendable and optionally restore verified UTXOs.',
  allowedOptions: new Set([
    'after-output-id',
    'chain',
    'database-env',
    'max-records',
    'page-size',
    'restore',
    'whatsonchain-api-key-env'
  ]),
  plan(options) {
    const chain = parseChain(optionString(options, 'chain', 'main'))
    const prefix = chain === 'main' ? 'MAIN' : 'TEST'
    const databaseEnvironment = environmentName(
      optionString(options, 'database-env', `${prefix}_CLOUD_MYSQL_CONNECTION`),
      'database-env'
    )
    const whatsonchainApiKeyEnvironment = environmentName(
      optionString(options, 'whatsonchain-api-key-env', `${prefix}_WHATSONCHAIN_API_KEY`),
      'whatsonchain-api-key-env'
    )
    const afterOutputId = optionInteger(options, 'after-output-id', 0, {
      min: 0,
      max: Number.MAX_SAFE_INTEGER
    })
    const pageSize = optionInteger(options, 'page-size', 100, {
      min: 1,
      max: 500
    })
    const maxRecords = optionInteger(options, 'max-records', 1_000, {
      min: 1,
      max: 100_000
    })
    const restore = booleanOption(options, 'restore')

    return {
      command: 'wallet-review-custom-outputs',
      description: restore
        ? 'Verify candidate custom outputs against chain services and restore confirmed UTXOs.'
        : 'Review candidate custom outputs without changing wallet state.',
      effect: restore ? 'remote-write' : 'read-only',
      requiresProductionApproval: chain === 'main' || restore,
      parameters: {
        chain,
        databaseEnvironment,
        databaseConfigured: Boolean(process.env[databaseEnvironment]),
        whatsonchainApiKeyEnvironment,
        whatsonchainApiKeyConfigured: Boolean(process.env[whatsonchainApiKeyEnvironment]),
        afterOutputId,
        pageSize,
        maxRecords,
        restore
      }
    }
  },
  async execute(_options, plan): Promise<OperatorEvidence> {
    const { Services, Setup, StorageKnex } = await import('../../out/src/index.js')
    const startedAt = new Date().toISOString()
    const chain = plan.parameters.chain as Chain
    const databaseEnvironment = plan.parameters.databaseEnvironment as string
    const initialAfterOutputId = plan.parameters.afterOutputId as number
    const pageSize = plan.parameters.pageSize as number
    const maxRecords = plan.parameters.maxRecords as number
    const restore = plan.parameters.restore as boolean

    const storage = new StorageKnex({
      ...StorageKnex.defaultOptions(),
      chain,
      knex: Setup.createMySQLKnex(requiredEnvironment(databaseEnvironment))
    })
    const services = new Services(await operatorServiceOptions(chain, _options, plan))
    storage.setServices(services)

    let review: Awaited<ReturnType<typeof reviewCustomOutputPages>>
    try {
      await storage.makeAvailable()
      review = await reviewCustomOutputPages(storage, services, initialAfterOutputId, pageSize, maxRecords, restore)
    } finally {
      await storage.destroy()
    }

    return {
      command: 'wallet-review-custom-outputs',
      startedAt,
      completedAt: new Date().toISOString(),
      result: {
        chain,
        restore,
        initialAfterOutputId,
        finalOutputId: review.finalOutputId,
        ...review.counts
      }
    }
  }
}
