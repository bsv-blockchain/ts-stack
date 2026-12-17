import { eachInOrder } from '../core/sequence.js'
import { canonicalOutputJSON, TransactionEvidenceCoordinator } from '@bsv/sdk'
import type { ChainTracker, Transaction } from '@bsv/sdk'
import type { ChainView, ChainViewResolver, VerificationContext } from '@bsv/output-knowledge'
import {
  epicLookupQuestion,
  epicSubject,
  parseEpicMarker,
  type EpicMarkerParser
} from './registration.js'
import type { EpicLookupResult } from './resolver.js'

/** Local synchronized validation/index authority under BRC-265 §3. Never implement the currentness
 * methods with an unverified peer claim, a cached inclusion proof or the absence of spend events. */
export interface EpicVerifiedIndex {
  candidates(digest: string, view: ChainView, signal: AbortSignal): Promise<readonly Uint8Array[]>
  /** Includes pending double spends, branch/replay policy, finality, relative locks and conflicts in unmined ancestry. */
  state(
    marker: Transaction,
    intrinsic: boolean,
    view: ChainView,
    signal: AbortSignal
  ): Promise<'current' | 'conflicting' | 'unavailable'>
  /** Rechecks the spend-index epoch and chain view after async verification. */
  isCurrent(view: ChainView, signal: AbortSignal): Promise<boolean>
}

interface CandidateEvidence {
  candidates: readonly Uint8Array[]
  digest: string
  parse: EpicMarkerParser
  tracker: ChainTracker
  verifier: TransactionEvidenceCoordinator
  index: EpicVerifiedIndex
  expected: ChainView
  signal: AbortSignal
}

async function verifyCandidate(
  item: Uint8Array,
  { digest, parse, tracker, verifier, index, expected, signal }: CandidateEvidence
): Promise<EpicLookupResult> {
  signal.throwIfAborted()
  const beef = item.slice(),
    tx = epicSubject(beef),
    marker = parse(tx)
  if (marker.digest !== digest) return { state: 'indeterminate' }
  if (tx.merklePath) {
    if (!(await tx.merklePath.verify(tx.id('hex'), tracker))) return { state: 'indeterminate' }
  } else {
    await verifier.verify(
      { txid: tx.id('hex'), outputIndex: 0, beef: Array.from(beef) },
      { signal }
    )
  }
  const state = await index.state(tx, marker.intrinsic, expected, signal)
  if (state === 'conflicting') return { state: 'conflicted' }
  if (state !== 'current') return { state: 'indeterminate' }
  return {
    state: 'resolved',
    transaction: tx,
    beef,
    included: !!tx.merklePath,
    intrinsic: marker.intrinsic,
    providers: []
  }
}
async function checkCandidates(evidence: CandidateEvidence): Promise<EpicLookupResult> {
  const selection: { result?: EpicLookupResult } = {}
  await eachInOrder(evidence.candidates, async item => {
    if (selection.result && selection.result.state !== 'resolved') return
    const candidate = await verifyCandidate(item, evidence)
    if (
      candidate.state === 'resolved' &&
      selection.result?.state === 'resolved' &&
      candidate.transaction.id('hex') !== selection.result.transaction.id('hex')
    ) {
      selection.result = { state: 'conflicted' }
    } else selection.result = candidate
  })
  return selection.result ?? { state: 'indeterminate' }
}

/** Full-size verification via independent local knowledge when journal/transport budgets are exhausted. */
export async function verifyIndexedEpic(
  digest: string,
  context: VerificationContext,
  chains: ChainViewResolver,
  index: EpicVerifiedIndex,
  parse: EpicMarkerParser = parseEpicMarker,
  signal = new AbortController().signal
): Promise<EpicLookupResult> {
  epicLookupQuestion(digest)
  const expected = structuredClone(context.view)
  const now = () => BigInt(Math.floor(Date.now() / 1000))
  const deadline = BigInt(context.limits.deadline)
  if (deadline <= now()) return { state: 'indeterminate' }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timer = setTimeout(cancel, Math.min(60000, Number(deadline - now()) * 1000))
  signal.addEventListener('abort', cancel, { once: true })
  if (signal.aborted) cancel()
  try {
    const view = await chains.resolve(expected, controller.signal)
    if (canonicalOutputJSON(view.view) !== canonicalOutputJSON(expected))
      return { state: 'indeterminate' }
    const candidates = await index.candidates(digest, expected, controller.signal)
    if (candidates.length > 64 || candidates.reduce((n, c) => n + c.length, 0) > 32_000_000)
      return { state: 'indeterminate' }
    const tracker: ChainTracker = {
      async currentHeight() {
        const height = await view.tracker.currentHeight(controller.signal)
        if (BigInt(height) !== BigInt(expected.tipHeight)) throw new Error('Chain view changed')
        return height
      },
      async isValidRootForHeight(root, height) {
        if (BigInt(height) > BigInt(expected.tipHeight)) return false
        const header = await view.header(height, controller.signal)
        return (
          header.merkleRoot === root &&
          (await view.tracker.isValidRootForHeight(root, height, controller.signal))
        )
      }
    }
    const verifier = new TransactionEvidenceCoordinator({
      chainNamespace: canonicalOutputJSON(expected.chain),
      policyId: context.policyDigest,
      chainTracker: tracker,
      limits: {
        candidateBytes: 32_000_000,
        retainedBytes: 64_000_000,
        transactions: 4096,
        inputs: 16384,
        scriptBytes: 32_000_000,
        requestTimeoutMs: 60_000,
        attemptTimeoutMs: 60_000
      }
    })
    try {
      const result = await checkCandidates({
        candidates,
        digest,
        parse,
        tracker,
        verifier,
        index,
        expected,
        signal: controller.signal
      })
      if (!(await index.isCurrent(expected, controller.signal)) || deadline <= now())
        return { state: 'indeterminate' }
      controller.signal.throwIfAborted()
      return result
    } finally {
      verifier.dispose()
    }
  } catch {
    signal.throwIfAborted()
    return { state: 'indeterminate' }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}
