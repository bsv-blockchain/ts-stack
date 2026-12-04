import {
  Hash,
  canonicalOutputBase,
  canonicalOutputJSON,
  HTTPSOverlayLookupFacilitator,
  outputPacketDigest,
  Transaction,
  Utils,
  type OverlayLookupFacilitator,
  type OutputScope
} from '@bsv/sdk'
import {
  BitcoinKnowledge,
  KnowledgeStore,
  OutputKnowledge,
  SDKEvidenceVerifier,
  type AcceptedInput,
  type ChainViewResolver,
  type JournalStorage,
  type VerificationContext
} from '@bsv/output-knowledge'
import { verifyIndexedEpic, type EpicVerifiedIndex } from './verified-index.js'
import { eachInOrder } from '../core/sequence.js'
import { decodeCode } from '../core/index.js'
import { LookupOutputSource, lookupOutputQueryDigest } from '@bsv/output-knowledge/sources'
import {
  epicLookupQuestion,
  epicSubject,
  EPIC_LOOKUP,
  parseEpicMarker,
  type EpicMarkerParser
} from './registration.js'

export interface EpicLookupOptions {
  digest: string
  /** Explicitly selected trusted services. SHIP/SLAP discovery may supply these before construction. */
  hosts: readonly string[]
  journal: JournalStorage
  context: VerificationContext
  chains: ChainViewResolver
  /** Exclusive lifetime of a configured active-list report, in seconds. */
  maximumAgeSeconds: number
  facilitator?: OverlayLookupFacilitator
  parseMarker?: EpicMarkerParser
  verifiedIndex?: EpicVerifiedIndex
  /** For an explicitly isolated test deployment. */
  allowLocalHTTP?: boolean
}
export type EpicLookupResult =
  | {
      state: 'resolved'
      transaction: Transaction
      included: boolean
      intrinsic: boolean
      beef: Uint8Array
      providers: string[]
    }
  | { state: 'not-found' | 'indeterminate' | 'conflicted' }

const rulesDigest = outputPacketDigest('service-rules', {
  profile: 'BRC-265',
  service: EPIC_LOOKUP,
  version: 1
})
const strictTransport = (inner: OverlayLookupFacilitator): OverlayLookupFacilitator => ({
  async lookup(host, question, timeout, signal, options) {
    const response = await inner.lookup(host, question, timeout, signal, {
      ...options,
      wholeBeef: true
    })
    if (
      response.type !== 'output-list' ||
      response.outputs.some(
        row =>
          row.outputIndex !== 0 || Object.keys(row).some(k => k !== 'beef' && k !== 'outputIndex')
      )
    ) {
      throw new Error('Noncanonical ls_epic response')
    }
    return response
  }
})

interface ObservedHost {
  provider: string
  complete: boolean
  targets: Set<string>
}
function verifiedObservation(
  input: AcceptedInput,
  hosts: ObservedHost[],
  txid: string,
  generation: string,
  marker: ReturnType<EpicMarkerParser>,
  assessment: AcceptedInput['reconciled']['transactions'][number]
):
  | { state: 'indeterminate' | 'conflicted' }
  | { current: boolean; result: Extract<EpicLookupResult, { state: 'resolved' }> } {
  const providers = input.reconciled.memberships
    .filter(
      m =>
        m.outpoint.txid === txid &&
        m.outpoint.outputIndex === 0 &&
        m.generation === generation &&
        m.present &&
        hosts.some(h => h.provider === m.scope.provider && h.targets.has(txid))
    )
    .map(m => m.scope.provider)
  const assessments = input.assessments.filter(
    a => a.outpoint.txid === txid && a.outpoint.outputIndex === 0
  )
  if (assessments.some(a => a.state === 'conflicted' || a.state === 'spent'))
    return { state: 'conflicted' }
  const now = BigInt(Math.floor(Date.now() / 1000))
  const current =
    marker.intrinsic ||
    assessments.some(
      a =>
        a.contextId === input.context.id &&
        a.origin.kind === 'source' &&
        providers.includes(a.origin.scope.provider) &&
        a.state === 'reported-unspent' &&
        a.expiresAt !== undefined &&
        BigInt(a.expiresAt) > now
    )
  const observation = input.observations.find(
    o =>
      o.kind === 'output' &&
      providers.includes(o.scope.provider) &&
      o.payload.evidence.txid === txid &&
      o.payload.evidence.outputIndex === 0 &&
      assessment.evidenceIds.includes(
        Utils.toHex(Hash.sha256(Utils.toArray(o.payload.evidence.beef, 'base64')))
      ) &&
      // Select the actual fresh source's evidence variant that qualified in this verification view.
      input.reconciled.memberships.some(
        m =>
          m.generation === generation &&
          m.present &&
          m.observationId === o.id &&
          canonicalOutputJSON(m.scope) === canonicalOutputJSON(o.scope)
      )
  )
  if (observation?.kind !== 'output') return { state: 'indeterminate' }
  const evidence = Uint8Array.from(Utils.toArray(observation.payload.evidence.beef, 'base64'))
  // Return the complete selected subject and its verified ancestry to wallet builders.
  return {
    current,
    result: {
      state: 'resolved',
      transaction: epicSubject(evidence),
      included: assessment.status === 'included',
      intrinsic: marker.intrinsic,
      beef: evidence,
      providers: [...new Set(providers)]
    }
  }
}

/** Reuses verified facts and durable receipts across finite per-provider BRC-24 queries. */
export class EpicKnowledgeResolver {
  private readonly worker: BitcoinKnowledge
  readonly store: KnowledgeStore
  readonly runtime: OutputKnowledge
  private readonly scopes: OutputScope[]
  private readonly options: EpicLookupOptions
  private readonly transport: OverlayLookupFacilitator
  private inFlight = false

  constructor(options: EpicLookupOptions) {
    const question = epicLookupQuestion(options.digest)
    if (!Number.isSafeInteger(options.maximumAgeSeconds) || options.maximumAgeSeconds < 1) {
      throw new Error('Expected an explicit maximum listing age')
    }
    const hosts = options.hosts.map(h => canonicalOutputBase(h, options.allowLocalHTTP))
    if (hosts.length > 64 || hosts.length !== new Set(hosts).size)
      throw new Error('Invalid EPIC hosts')
    this.options = { ...options, context: structuredClone(options.context), hosts }
    this.scopes = hosts.map(provider => ({
      chain: this.options.context.view.chain,
      provider,
      service: EPIC_LOOKUP,
      queryDigest: lookupOutputQueryDigest(question),
      rulesDigest,
      access: options.context.partition.access,
      epoch: 'epic-v1'
    }))
    this.worker = new BitcoinKnowledge({
      partition: this.options.context.partition,
      journalId: options.journal.namespace,
      nonFinal: false,
      verifier: new SDKEvidenceVerifier(options.chains),
      sourceCurrentness: this.scopes.map(({ epoch: _epoch, ...source }) => ({
        source,
        maximumAgeSeconds: String(options.maximumAgeSeconds)
      }))
    })
    this.store = new KnowledgeStore(options.journal, this.worker, {
      partition: this.options.context.partition
    })
    this.runtime = new OutputKnowledge({ store: this.store, worker: this.worker })
    this.transport = strictTransport(
      options.facilitator ?? new HTTPSOverlayLookupFacilitator(undefined, options.allowLocalHTTP)
    )
  }

  get digest(): string {
    return this.options.digest
  }

  async refresh(context = this.options.context, signal?: AbortSignal): Promise<EpicLookupResult> {
    if (this.inFlight) throw new Error('EPIC lookup already in progress')
    context = structuredClone(context)
    if (
      canonicalOutputJSON(context.view.chain) !==
        canonicalOutputJSON(this.options.context.view.chain) ||
      canonicalOutputJSON(context.partition) !== canonicalOutputJSON(this.options.context.partition)
    ) {
      throw new Error('EPIC lookup chain or access partition changed')
    }
    this.inFlight = true
    try {
      signal?.throwIfAborted()
      await this.runtime.setContext(context)
      const generation = String(BigInt((await this.store.revision()).received) + 1n)
      const receipts: ObservedHost[] = []
      const { limits } = this.runtime
      const capacity = Math.min(4, Math.floor(limits.pendingBytes / limits.batchBytes))
      const batches: OutputScope[][] = []
      for (let n = 0; n < this.scopes.length; n += capacity)
        batches.push(this.scopes.slice(n, n + capacity))
      await eachInOrder(batches, async batch => {
        await Promise.all(
          batch.map(async scope => {
            signal?.throwIfAborted()
            const source = new LookupOutputSource({
              id: scope.provider,
              host: scope.provider,
              scope,
              question: epicLookupQuestion(this.options.digest),
              facilitator: this.transport,
              allowLocalHTTP: this.options.allowLocalHTTP
            })
            const host: ObservedHost = {
              provider: scope.provider,
              complete: false,
              targets: new Set()
            }
            receipts.push(host)
            // The observer only records provenance. BitcoinKnowledge verifies evidence before projection below.
            const subscription = this.runtime.attach(
              {
                id: source.id,
                async *open(request, abort) {
                  for await (const row of source.open(request, abort)) {
                    for (const group of row.groups)
                      for (const observed of group.observations) {
                        if (observed.kind === 'output')
                          host.targets.add(observed.payload.evidence.txid)
                      }
                    yield row
                    host.complete = row.coverage.status === 'complete'
                  }
                }
              },
              { partition: context.partition, generation, scope, limits }
            )
            const stop = () => subscription.close()
            signal?.addEventListener('abort', stop, { once: true })
            if (signal?.aborted === true) stop()
            try {
              await subscription.done
            } catch {
              host.complete = false
            } finally {
              signal?.removeEventListener('abort', stop)
            }
          })
        )
      })
      await this.runtime.flush()
      signal?.throwIfAborted()
      const input = await this.store.read(undefined, signal)
      if (
        input.context.id !== context.id ||
        BigInt(context.limits.deadline) <= BigInt(Math.floor(Date.now() / 1000))
      ) {
        return { state: 'indeterminate' }
      }
      const answer = this.assess(input, receipts, generation)
      if (answer.state === 'indeterminate' && this.options.verifiedIndex) {
        return await verifyIndexedEpic(
          this.digest,
          context,
          this.options.chains,
          this.options.verifiedIndex,
          this.options.parseMarker,
          signal
        )
      }
      return answer
    } finally {
      this.inFlight = false
    }
  }

  private markerForDigest(tx: Transaction, txid: string) {
    try {
      const marker = (this.options.parseMarker ?? parseEpicMarker)(tx)
      if (marker.digest === this.options.digest && tx.id('hex') === txid) return marker
    } catch {
      // A malformed or unknown registration cannot qualify as a positive lookup.
    }
    return undefined
  }

  private candidate(
    input: AcceptedInput,
    hosts: ObservedHost[],
    generation: string,
    txid: string,
    fact: AcceptedInput['facts'][number] | undefined,
    assessment: AcceptedInput['reconciled']['transactions'][number] | undefined
  ) {
    if (!fact) return undefined
    const tx = Transaction.fromBinary(Utils.toArray(fact.rawTransaction, 'base64'))
    const marker = this.markerForDigest(tx, txid)
    if (!marker) return undefined
    const state = assessment?.status
    if (state === 'conflicting' || state === 'dependent-conflict')
      return { state: 'conflicted' as const }
    if (!assessment || (state !== 'included' && state !== 'selected-final')) return undefined
    return verifiedObservation(input, hosts, txid, generation, marker, assessment)
  }

  private assess(
    input: AcceptedInput,
    hosts: ObservedHost[],
    generation: string
  ): EpicLookupResult {
    const seen = new Set(hosts.flatMap(h => [...h.targets]))
    const facts = new Map(input.facts.map(f => [f.txid, f]))
    const states = new Map(input.reconciled.transactions.map(t => [t.txid, t]))
    const verified: (EpicLookupResult & { state: 'resolved' })[] = []
    let invalidState = false
    for (const txid of seen) {
      const candidate = this.candidate(
        input,
        hosts,
        generation,
        txid,
        facts.get(txid),
        states.get(txid)
      )
      if (!candidate) continue
      if ('state' in candidate) {
        if (candidate.state === 'conflicted') return { state: 'conflicted' }
        invalidState = true
        continue
      }
      if (!candidate.current) invalidState = true
      verified.push(candidate.result)
    }
    if (verified.length > 1) return { state: 'conflicted' }
    if (invalidState) return { state: 'indeterminate' }
    if (verified.length === 1) return verified[0]
    return {
      state:
        hosts.length && hosts.every(h => h.complete && !h.targets.size)
          ? 'not-found'
          : 'indeterminate'
    }
  }

  async close(): Promise<void> {
    await this.runtime.close()
    await this.store.close()
  }
}

/** Independently recheck a confirmed intrinsic record saved in a local wallet basket. */
export async function verifyCachedEpic(
  digest: string,
  beef: Uint8Array,
  context: VerificationContext,
  chains: ChainViewResolver,
  parse: EpicMarkerParser = parseEpicMarker,
  signal = new AbortController().signal
): Promise<EpicLookupResult> {
  epicLookupQuestion(digest)
  if (beef.length > context.limits.bytes) return { state: 'indeterminate' }
  const owned = beef.slice()
  try {
    const tx = epicSubject(owned)
    const marker = parse(tx)
    if (!marker.intrinsic || marker.digest !== digest) return { state: 'indeterminate' }
    const bytes = Array.from(owned)
    const verdict = await new SDKEvidenceVerifier(chains).verify(
      {
        chain: context.view.chain,
        variantId: Utils.toHex(Hash.sha256(bytes)),
        evidence: { txid: tx.id('hex'), outputIndex: 0, beef: Utils.toBase64(bytes) }
      },
      context,
      signal
    )
    if (verdict.status === 'verified' && verdict.placement) {
      return {
        state: 'resolved',
        transaction: tx,
        beef: owned,
        included: true,
        intrinsic: true,
        providers: []
      }
    }
  } catch {
    // A cache is a candidate. An orphaned, truncated or foreign record needs discovery again.
  }
  signal.throwIfAborted()
  return { state: 'indeterminate' }
}

/** Adapter for EpicWalletClient's resolve option. The owner decides journal lifetime and host trust. */
export function epicWalletResolver(
  open: (digest: string, scheme: 'epic' | 'epic-unsafe') => Promise<EpicKnowledgeResolver>,
  freshContext: () => Promise<VerificationContext>
) {
  return async (code: string): Promise<Transaction> => {
    const { digest, scheme } = decodeCode(code),
      expected = Utils.toHex(Array.from(digest))
    const resolver = await open(expected, scheme)
    const answer = await resolver.refresh(await freshContext())
    if (answer.state !== 'resolved') throw new Error('EPIC resolution ' + answer.state)
    if (resolver.digest !== expected) throw new Error('EPIC lookup digest mismatch')
    return answer.transaction
  }
}
