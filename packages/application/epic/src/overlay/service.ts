import {
  Transaction,
  type AdmittanceInstructions,
  type LookupAnswer,
  type LookupQuestion
} from '@bsv/sdk'
import type {
  LookupService,
  LookupFormula,
  TopicManager,
  OutputSpent,
  OutputAdmittedByTopic
} from '@bsv/overlay'
import {
  EPIC_TOPIC,
  epicSubject,
  parseEpicMarker,
  readEpicQuestion,
  type EpicMarkerParser
} from './registration.js'

/** An authoritative view token covers best chain, pending spends and index completeness. */
export type EpicArchiveView = () => Promise<string>
export interface EpicArchiveEntry {
  txid: string
  digest: string
  intrinsic: boolean
  beef: Uint8Array
}
export type EpicArchiveChange =
  | { kind: 'admit'; entry: EpicArchiveEntry }
  | { kind: 'spend' | 'unspend'; txid: string; spendingTxid: string }
  | { kind: 'orphan'; txid: string }

export interface EpicArchiveStore {
  /** Monotone local CAS revision, including newly observed unconfirmed changes. */
  revision(): number
  /** Genuine new observations suspend serving until the authoritative stream catches up. */
  observe(change: EpicArchiveChange): void
  /** Atomically replay a validated chain/mempool delta and certify completeness at this token. */
  synchronize(expectedRevision: number, view: string, changes: readonly EpicArchiveChange[]): void
  /** Throws when stale or incomplete. Each returned BEEF is owned by its caller. */
  find(digest: string, view: string): EpicArchiveEntry[]
}

export function epicArchiveEntry(
  beef: Uint8Array,
  parse: EpicMarkerParser = parseEpicMarker
): EpicArchiveEntry {
  const tx = epicSubject(beef)
  const marker = parse(tx)
  if (typeof marker.intrinsic !== 'boolean' || !/^[0-9a-f]{40}$/.test(marker.digest))
    throw new Error('Invalid EPIC marker')
  return { ...marker, txid: tx.id('hex'), beef: beef.slice() }
}

/** The Engine performs Bitcoin validation. This pure manager only judges topical registration. */
export class EpicTopicManager implements TopicManager {
  constructor(private readonly parse: EpicMarkerParser = parseEpicMarker) {}
  identifyAdmissibleOutputs(beef: number[]): Promise<AdmittanceInstructions> {
    try {
      const tx = epicSubject(beef)
      this.parse(tx)
      return Promise.resolve({ outputsToAdmit: [0], coinsToRetain: [] })
    } catch {
      // A spend need not issue another registration. Engine still processes its previous coins.
      return Promise.resolve({ outputsToAdmit: [], coinsToRetain: [] })
    }
  }
  getDocumentation(): Promise<string> {
    return Promise.resolve(
      'BRC-265 EPIC registration at one-satoshi vout 0 and all registration spends.'
    )
  }
  getMetaData() {
    return Promise.resolve({
      name: 'EPIC registrations',
      shortDescription: 'BRC-265 topic manager'
    })
  }
}

export class EpicLookupService implements LookupService {
  readonly admissionMode = 'whole-tx' as const
  readonly spendNotificationMode = 'whole-tx' as const
  constructor(
    readonly archive: EpicArchiveStore,
    private readonly view: EpicArchiveView,
    private readonly parse: EpicMarkerParser = parseEpicMarker
  ) {}

  outputAdmittedByTopic(event: OutputAdmittedByTopic): Promise<void> {
    return Promise.resolve().then(() => {
      if (event.topic !== EPIC_TOPIC) return
      if (event.mode !== 'whole-tx' || event.outputIndex !== 0)
        throw new Error('Expected an EPIC issuance BEEF')
      this.archive.observe({
        kind: 'admit',
        entry: epicArchiveEntry(Uint8Array.from(event.atomicBEEF), this.parse)
      })
    })
  }
  outputSpent(event: OutputSpent): Promise<void> {
    return Promise.resolve().then(() => {
      if (event.topic !== EPIC_TOPIC) return
      if (event.mode !== 'whole-tx' || event.outputIndex !== 0)
        throw new Error('Expected an EPIC spend BEEF')
      const spend = Transaction.fromAtomicBEEF(event.spendingAtomicBEEF)
      const matches = spend.inputs.filter(
        i =>
          i.sourceOutputIndex === 0 &&
          (i.sourceTXID ?? i.sourceTransaction?.id('hex')) === event.txid
      )
      if (matches.length !== 1) throw new Error('Registration absent from spending transaction')
      this.archive.observe({ kind: 'spend', txid: event.txid, spendingTxid: spend.id('hex') })
    })
  }
  outputEvicted(txid: string, index: number): Promise<void> {
    return Promise.resolve().then(() => {
      // Engine uses this notification for stale, unproven outputs as well. Retain
      // the evidence and allow a later authoritative re-admission after confirmation.
      if (index === 0) this.archive.observe({ kind: 'orphan', txid })
    })
  }
  private async rows(question: LookupQuestion): Promise<EpicArchiveEntry[]> {
    const hash = readEpicQuestion(question)
    const view = await this.view()
    return this.archive.find(hash, view)
  }
  async lookup(question: LookupQuestion): Promise<LookupFormula> {
    return (await this.rows(question)).map(({ txid }) => ({ txid, outputIndex: 0 }))
  }
  /** Native BRC-24 answer, including archival BEEF independent of Engine hydration. */
  async answer(question: LookupQuestion): Promise<LookupAnswer> {
    return {
      type: 'output-list',
      outputs: (await this.rows(question)).map(row => ({
        beef: Array.from(row.beef),
        outputIndex: 0
      }))
    }
  }
  getDocumentation(): Promise<string> {
    return Promise.resolve('Query ls_epic with the exact expanded lowercase digest in {hash}.')
  }
  getMetaData() {
    return Promise.resolve({
      name: 'EPIC lookup',
      shortDescription: 'Verified current and archived intrinsic registrations'
    })
  }
}
