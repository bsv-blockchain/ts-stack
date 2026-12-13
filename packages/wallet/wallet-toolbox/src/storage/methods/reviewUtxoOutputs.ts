import { retainedOutpointLookup } from './retainedOutpointLookup'
import { outpointServicesForUser } from '../../services/providers/paidOutpoints'
import { awaitFromSync } from '../../utility/promiseFromSync'
import type { StorageActiveWrite, StorageWriterAdmission } from '../StorageActiveWrite'
import { AuthId, TrxToken } from '../../sdk/WalletStorage.interfaces'
import { WERR_INVALID_OPERATION, WERR_INVALID_PARAMETER, WERR_UTXO_REVIEW_INCONCLUSIVE } from '../../sdk/WERR_errors'
import {
  classifyOutputUtxo,
  classifyKnownOutputs,
  mapWithConcurrency,
  type OutputUtxoClassification,
  UTXO_PROVIDER_MAX_CONCURRENCY
} from '../../services/classifyOutputUtxo'
import { verifyId } from '../../utility/utilityHelpers'
import { StorageProvider } from '../StorageProvider'
import { TableOutput } from '../schema/tables/TableOutput'

const MAX_AUDIT_PROVIDERS = 8
const MAX_PROVIDER_NAME_LENGTH = 128
const MAX_MONEY_SATOSHIS = 21e14
export const MAX_UTXO_REVIEW_CANDIDATES = 10_000
export const UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS = 5_000

export type UtxoReviewReleaseMode = 'none' | 'atomic' | 'conclusive'

export interface UtxoReviewClassification {
  output: TableOutput
  status: OutputUtxoClassification
}

export interface UtxoReviewDiagnostics {
  checked: number
  confirmedUnspent: number
  confirmedSpent: number
  unknown: number
  confirmedSpentSatoshis: number
  released: number
  releasedSatoshis: number
  providers: string[]
  providerCount: number
  providersTruncated: boolean
}

export interface ReviewUtxoOutputsResult {
  classifications: UtxoReviewClassification[]
  confirmedSpentOutputs: TableOutput[]
  unknownOutputs: TableOutput[]
  diagnostics: UtxoReviewDiagnostics
}

function requireSatoshis(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > MAX_MONEY_SATOSHIS) {
    throw new WERR_INVALID_PARAMETER(name, `an integer from 0 through ${MAX_MONEY_SATOSHIS}`)
  }
  return value as number
}

function sumSatoshis(outputs: TableOutput[], name: string): number {
  let total = 0
  for (const [index, output] of outputs.entries()) {
    const value = requireSatoshis(output.satoshis, `${name}[${index}].satoshis`)
    total += value
    if (!Number.isSafeInteger(total) || total > MAX_MONEY_SATOSHIS) {
      throw new WERR_INVALID_PARAMETER(name, `a total no greater than ${MAX_MONEY_SATOSHIS} satoshis`)
    }
  }
  return total
}

function validateCandidates(auth: AuthId, outputs: TableOutput[]): void {
  if (!Array.isArray(outputs) || outputs.length > MAX_UTXO_REVIEW_CANDIDATES) {
    throw new WERR_INVALID_PARAMETER(
      'outputs',
      `a bounded array of at most ${MAX_UTXO_REVIEW_CANDIDATES} UTXO candidates`
    )
  }
  const ids = new Set<number>()
  for (const [index, output] of outputs.entries()) {
    if (output == null || typeof output !== 'object') {
      throw new WERR_INVALID_PARAMETER(`outputs[${index}]`, 'an owned wallet output')
    }
    const outputId = verifyId(output.outputId)
    if (ids.has(outputId)) throw new WERR_INVALID_PARAMETER('outputs', 'unique output identifiers')
    ids.add(outputId)
    if (output.userId !== auth.userId) {
      throw new WERR_INVALID_PARAMETER(`outputs[${index}].userId`, `owned by user ${auth.userId}`)
    }
    requireSatoshis(output.satoshis, `outputs[${index}].satoshis`)
  }
}

function diagnosticsFor(
  classifications: UtxoReviewClassification[],
  releasedOutputIds: Set<number>
): UtxoReviewDiagnostics {
  const allProviders = [
    ...new Set(classifications.map(result => result.status.provider.slice(0, MAX_PROVIDER_NAME_LENGTH)))
  ]
  const providers = allProviders.slice(0, MAX_AUDIT_PROVIDERS)
  const confirmedSpent = classifications.filter(result => result.status.verdict === 'spent')
  const released = confirmedSpent.filter(result => releasedOutputIds.has(result.output.outputId))
  return {
    checked: classifications.length,
    confirmedUnspent: classifications.filter(result => result.status.verdict === 'unspent').length,
    confirmedSpent: confirmedSpent.length,
    unknown: classifications.filter(result => result.status.verdict === 'unknown').length,
    confirmedSpentSatoshis: sumSatoshis(
      confirmedSpent.map(result => result.output),
      'confirmedSpentOutputs'
    ),
    released: released.length,
    releasedSatoshis: sumSatoshis(
      released.map(result => result.output),
      'releasedOutputs'
    ),
    providers,
    providerCount: allProviders.length,
    providersTruncated: allProviders.length > providers.length
  }
}

function auditDetails(
  diagnostics: UtxoReviewDiagnostics,
  userId: number | undefined,
  releaseMode: Exclude<UtxoReviewReleaseMode, 'none'>,
  reason: 'inconclusive-provider-result' | 'provider-confirmed-spent'
): string {
  return JSON.stringify({
    operation: 'specOpInvalidChange',
    reason,
    releaseMode,
    userId,
    ...diagnostics
  })
}

/**
 * Unknown verdicts from local preconditions: a retry cannot change them, so the
 * second pass skips them.
 */
const LOCAL_PRECONDITION_PROVIDERS: ReadonlySet<string> = new Set([
  '<script-validation-error>',
  '<no-locking-script>',
  '<invalid-outpoint>'
])

type ClassificationServices = ReturnType<StorageProvider['getServices']>

async function classifyWithDeadline(
  services: ClassificationServices,
  output: TableOutput
): Promise<OutputUtxoClassification> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  // The deadline also cancels the lookup, so an abandoned lookup starts no
  // further requests, retries or public-rate waits behind the review.
  const cancel = new AbortController()
  const providerCall = classifyOutputUtxo(services, output, cancel.signal)
  const timedClassification = new Promise<OutputUtxoClassification>(resolve => {
    timeout = setTimeout(() => {
      const error = new Error(`UTXO classification exceeded ${UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS}ms`)
      resolve({ verdict: 'unknown', provider: '<review-timeout>', error })
      cancel.abort(error)
    }, UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS)
  })
  try {
    return await Promise.race([providerCall, timedClassification])
  } finally {
    if (timeout != null) clearTimeout(timeout)
    void providerCall.catch(() => undefined)
  }
}

/**
 * Classify candidates through the script lookup in two passes. The first pass
 * runs each lookup under {@link UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS}. A candidate
 * whose provider lookup timed out or failed (typically rate limiting: a 429, its
 * backoff and a slow retry can outlast the deadline) is retried once in a second
 * pass, after the first pass has drained, under the same deadline and
 * concurrency. The second pass covers only the first pass's unknowns, so the
 * whole review takes at most twice the single-pass bound. A retry can only
 * replace an unknown verdict with a provider's conclusive answer; it never
 * manufactures spent evidence. When the retry is still unknown, the first pass's
 * status and error remain.
 */
async function classifyByScriptLookup(
  storage: StorageProvider,
  services: ClassificationServices,
  candidates: TableOutput[]
): Promise<UtxoReviewClassification[]> {
  const classifications = await mapWithConcurrency(candidates, UTXO_PROVIDER_MAX_CONCURRENCY, async output => {
    try {
      await storage.validateOutputScript(output)
    } catch (error: unknown) {
      return {
        output,
        status: {
          verdict: 'unknown' as const,
          provider: '<script-validation-error>',
          error
        }
      }
    }
    return { output, status: await classifyWithDeadline(services, output) }
  })
  const retryIndexes = classifications.flatMap((result, index) =>
    result.status.verdict === 'unknown' && !LOCAL_PRECONDITION_PROVIDERS.has(result.status.provider) ? [index] : []
  )
  await mapWithConcurrency(retryIndexes, UTXO_PROVIDER_MAX_CONCURRENCY, async index => {
    const { output } = classifications[index]
    const status = await classifyWithDeadline(services, output)
    // Keep the first pass's cause (for example, a provider's rate-limit error)
    // unless the retry gives a conclusive answer.
    if (status.verdict !== 'unknown') classifications[index] = { output, status }
  })
  return classifications
}

/**
 * Exact-outpoint providers answer every candidate in bounded batches. Wallets
 * without one keep the two-pass script lookup.
 */
function classifyCandidates(
  storage: StorageProvider,
  outputs: TableOutput[],
  identity: string
): Promise<UtxoReviewClassification[]> {
  return awaitFromSync(() => {
    const services = outpointServicesForUser(storage.getServices(), identity)
    const candidates = outputs.filter(output => output.basketId != null)
    const lookup = retainedOutpointLookup(storage, services)
    if (lookup)
      return classifyKnownOutputs(lookup, candidates, UTXO_REVIEW_PROVIDER_TIMEOUT_MSECS).then(statuses =>
        candidates.map((output, index) => ({ output, status: statuses[index] }))
      )
    return classifyByScriptLookup(storage, services, candidates)
  })
}

async function releaseConfirmedSpent(
  storage: StorageProvider,
  auth: AuthId,
  classifications: UtxoReviewClassification[],
  releaseMode: Exclude<UtxoReviewReleaseMode, 'none'>,
  write?: StorageActiveWrite,
  admission?: StorageWriterAdmission
): Promise<Set<number>> {
  const confirmedSpent = classifications.filter(result => result.status.verdict === 'spent')
  const releasedOutputIds = new Set<number>()
  const release = async (trx: TrxToken): Promise<void> => {
    for (const { output } of confirmedSpent) {
      const current = await storage.findOutputById(output.outputId, trx, true)
      if (current == null || current.userId !== auth.userId) {
        throw new WERR_INVALID_PARAMETER('outputId', `owned by user ${auth.userId}`)
      }
      const sameOutpoint =
        typeof current.txid === 'string' &&
        typeof output.txid === 'string' &&
        current.txid.toLowerCase() === output.txid.toLowerCase() &&
        current.vout === output.vout
      if (
        current.spendable !== true ||
        current.spentBy != null ||
        !sameOutpoint ||
        current.satoshis !== output.satoshis ||
        current.basketId !== output.basketId
      ) {
        throw new WERR_INVALID_OPERATION(
          `Output ${output.outputId} changed state during UTXO review; no outputs were changed.`
        )
      }
      const updated = await storage.updateOutput(verifyId(output.outputId), { spendable: false }, trx)
      if (updated !== 1) {
        throw new WERR_INVALID_PARAMETER('outputId', `updated exactly once: ${output.outputId}`)
      }
      releasedOutputIds.add(output.outputId)
    }
    const now = new Date()
    const diagnostics = diagnosticsFor(classifications, releasedOutputIds)
    await storage.insertMonitorEvent(
      {
        created_at: now,
        updated_at: now,
        id: 0,
        event: releaseMode === 'atomic' ? 'InvalidChangeRelease' : 'InvalidChangeConclusiveRelease',
        details: auditDetails(diagnostics, auth.userId, releaseMode, 'provider-confirmed-spent')
      },
      trx
    )
  }
  const commit = () => awaitFromSync(() => (write == null ? storage.transaction(release) : write.transaction(release)))
  if (admission != null && write?.prepareOutsideManager === true) await admission(commit)
  else await commit()
  return releasedOutputIds
}

/**
 * Classify a bounded set of wallet outputs without treating provider failure as
 * proof that an output was spent. Read-only reviews always return their
 * conclusive and unknown partitions. Atomic release requires every verdict to
 * be conclusive; the operator-only conclusive mode releases the positively
 * spent subset while retaining and reporting unknowns.
 */
export async function reviewUtxoOutputs(
  storage: StorageProvider,
  auth: AuthId,
  outputs: TableOutput[],
  releaseMode: UtxoReviewReleaseMode = 'none',
  admission?: StorageWriterAdmission
): Promise<ReviewUtxoOutputsResult> {
  validateCandidates(auth, outputs)
  // Capture the actual role before script validation or external UTXO work.
  // Read-only reviews need no primary; old duck adapters retain their path.
  const write =
    releaseMode !== 'none' && typeof storage.activeWriteTransaction === 'function'
      ? await storage.activeWriteTransaction(auth)
      : undefined
  const classifications = await classifyCandidates(storage, outputs, auth.identityKey)
  const confirmedSpentOutputs = classifications
    .filter(result => result.status.verdict === 'spent')
    .map(result => result.output)
  const unknownOutputs = classifications
    .filter(result => result.status.verdict === 'unknown')
    .map(result => result.output)

  if (releaseMode === 'atomic' && unknownOutputs.length > 0) {
    const diagnostics = diagnosticsFor(classifications, new Set())
    const now = new Date()
    await storage.insertMonitorEvent({
      created_at: now,
      updated_at: now,
      id: 0,
      event: 'InvalidChangeReleaseBlocked',
      details: auditDetails(diagnostics, auth.userId, releaseMode, 'inconclusive-provider-result')
    })
    throw new WERR_UTXO_REVIEW_INCONCLUSIVE(diagnostics.checked, diagnostics.confirmedSpent, diagnostics.unknown)
  }

  const releasedOutputIds =
    releaseMode === 'none'
      ? new Set<number>()
      : await releaseConfirmedSpent(storage, auth, classifications, releaseMode, write, admission)
  for (const output of confirmedSpentOutputs) {
    if (releasedOutputIds.has(output.outputId)) output.spendable = false
  }

  return {
    classifications,
    confirmedSpentOutputs,
    unknownOutputs,
    diagnostics: diagnosticsFor(classifications, releasedOutputIds)
  }
}
