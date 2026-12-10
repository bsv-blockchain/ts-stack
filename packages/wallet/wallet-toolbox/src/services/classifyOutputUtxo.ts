import { runInSeries } from '../utility/runInSeries'
import { outpointBatches } from './outpointStatus'
import { toHex } from '@bsv/sdk/primitives/utils'
import type {
  GetUtxoStatusOutputFormat,
  GetUtxoStatusResult,
  ScriptUtxoLookup,
  WalletServices
} from '../sdk/WalletServices.interfaces'
import { WERR_INVALID_OPERATION, WERR_INVALID_PARAMETER } from '../sdk/WERR_errors'
import type { TableOutput } from '../storage/schema/tables/TableOutput'
import { validateUtxoStatusResult } from './validateUtxoStatusResult'

export type OutputUtxoVerdict = 'unspent' | 'spent' | 'unknown'

export interface OutputUtxoClassification {
  verdict: OutputUtxoVerdict
  provider: string
  error?: unknown
}

/** Minimal script lookup supplied by wallets predating exact-outpoint queries. */
export interface LegacyUtxoLookup {
  getUtxoStatus: ScriptUtxoLookup
}
/**
 * The services a classification needs. `getUtxoStatus` may accept the
 * `Services` cancellation signal in sixth position; other implementations,
 * including a {@link LegacyUtxoLookup}, ignore it.
 */
type UtxoServices = Pick<WalletServices, 'hashOutputScript' | 'getOutpointStatuses'> & {
  getUtxoStatus: (
    output: string,
    outputFormat?: GetUtxoStatusOutputFormat,
    outpoint?: string,
    useNext?: boolean,
    logger?: undefined,
    signal?: AbortSignal
  ) => Promise<GetUtxoStatusResult>
}

export const UTXO_PROVIDER_MAX_CONCURRENCY = 4

export async function mapWithConcurrency<T, R>(
  values: T[],
  maxConcurrency: number,
  worker: (value: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = Array.from<R>({ length: values.length })
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(maxConcurrency, values.length) }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex++
      results[index] = await worker(values[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

/** Page only exact coordinates. Preserve an unknown for each missing or mismatched item. */
export async function classifyKnownOutputs(
  getStatuses: NonNullable<WalletServices['getOutpointStatuses']>,
  outputs: Pick<TableOutput, 'txid' | 'vout'>[],
  timeoutMsecs = 10_000
): Promise<OutputUtxoClassification[]> {
  const results: OutputUtxoClassification[] = []
  await runInSeries(outpointBatches(outputs), async batch => {
    const points = batch.map(({ txid, vout }) => ({ txid: txid ?? '', vout }))
    let timer: ReturnType<typeof setTimeout> | undefined
    // The deadline also cancels the query, so an abandoned query starts no
    // further source request or payment behind the caller.
    const cancel = new AbortController()
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error('Exact-outpoint provider timed out')
          reject(error)
          cancel.abort(error)
        }, timeoutMsecs)
      })
      const rows = await Promise.race([getStatuses(points, cancel.signal), deadline])
      if (rows.length !== points.length) throw new Error('Incomplete outpoint response')
      const page = points.map((p, index): OutputUtxoClassification => {
        const row = rows[index]
        if (
          p.txid.toLowerCase() === row?.txid &&
          p.vout === row.vout &&
          ['spent', 'unspent', 'unknown'].includes(row.status) &&
          typeof row.source === 'string'
        )
          return { verdict: row.status, provider: row.source }
        return { verdict: 'unknown', provider: '<mismatched-outpoint>' }
      })
      results.push(...page)
    } catch (error) {
      results.push(
        ...points.map((): OutputUtxoClassification => ({ verdict: 'unknown', provider: '<outpoint-provider>', error }))
      )
    } finally {
      clearTimeout(timer)
    }
  })
  return results
}

/**
 * Classify an output without ever converting provider absence or failure into
 * positive spent evidence. This helper deliberately catches provider throws so
 * batch callers can finish classifying every candidate before deciding whether
 * a destructive operation is safe.
 */
export async function classifyOutputUtxo(
  services: UtxoServices,
  output: Pick<TableOutput, 'txid' | 'vout' | 'lockingScript'>,
  signal?: AbortSignal
): Promise<OutputUtxoClassification> {
  if (services.getOutpointStatuses != null)
    return (await classifyKnownOutputs(services.getOutpointStatuses.bind(services), [output]))[0]
  if (output.lockingScript == null || output.lockingScript.length === 0) {
    return {
      verdict: 'unknown',
      provider: '<no-locking-script>',
      error: new WERR_INVALID_PARAMETER('output.lockingScript', 'validated by storage provider validateOutputScript.')
    }
  }
  if (
    typeof output.txid !== 'string' ||
    !/^[0-9a-fA-F]{64}$/.test(output.txid) ||
    !Number.isSafeInteger(output.vout) ||
    output.vout < 0
  ) {
    return {
      verdict: 'unknown',
      provider: '<invalid-outpoint>',
      error: new WERR_INVALID_PARAMETER('output outpoint', 'a 32-byte transaction ID and non-negative vout')
    }
  }

  const outpoint = `${output.txid.toLowerCase()}.${output.vout}`
  let rawResult: unknown
  try {
    const hash = services.hashOutputScript(toHex(output.lockingScript))
    rawResult =
      signal === undefined
        ? await services.getUtxoStatus(hash, undefined, outpoint)
        : await services.getUtxoStatus(hash, undefined, outpoint, undefined, undefined, signal)
  } catch (error: unknown) {
    return {
      verdict: 'unknown',
      provider: '<provider-error>',
      error
    }
  }

  try {
    const result = validateUtxoStatusResult(rawResult, outpoint)
    const provider = result.name
    if (result.status !== 'success') {
      return {
        verdict: 'unknown',
        provider,
        error: result?.error
      }
    }
    return {
      verdict: result.isUtxo ? 'unspent' : 'spent',
      provider
    }
  } catch (error: unknown) {
    return {
      verdict: 'unknown',
      provider: '<invalid-provider-result>',
      error
    }
  }
}

/**
 * Convert an internal tri-state classification to the historical boolean
 * contract only when a provider supplied a conclusive answer.
 */
export function requireConclusiveUtxo(classification: OutputUtxoClassification): boolean {
  if (classification.verdict === 'unspent') return true
  if (classification.verdict === 'spent') return false
  if (classification.error instanceof Error) throw classification.error
  throw new WERR_INVALID_OPERATION(`UTXO provider ${classification.provider} did not return a conclusive result.`)
}
