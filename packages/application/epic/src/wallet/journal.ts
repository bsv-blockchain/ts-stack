import { walletPages } from './pages.js'
import { eachInOrder } from '../core/sequence.js'
import { Utils } from '@bsv/sdk/primitives'
import type { WalletInterface } from '@bsv/sdk/wallet'
import {
  encodeLocalCanonical,
  decodeLocalCanonical,
  decodeCode,
  encodeCode,
  type EpicMap
} from '../core/index.js'
import type { EpicEventStore } from './storage.js'

export const activityKinds = [
  'created',
  'resolved',
  'prepared',
  'authorized',
  'signing',
  'signed',
  'submitted',
  'pending',
  'delivered',
  'accepted',
  'confirmed',
  'conflicted',
  'revoked',
  'expired',
  'reorganized',
  'declined',
  'reference',
  'interaction'
] as const
export type ActivityKind = (typeof activityKinds)[number]

export interface EpicActivity {
  revision: number
  kind: ActivityKind
  time: number
  attempt?: string
  txid?: string
  counterparty?: string
  facilitator?: string
  detail: EpicMap
}

/** The event already exists or another wallet worker advanced the same stream. Reload before retrying. */
export class EpicRevisionConflict extends Error {
  constructor() {
    super('EPIC journal revision conflict')
  }
}

function validateEvent(event: EpicActivity): void {
  if (
    !activityKinds.includes(event.kind) ||
    !Number.isSafeInteger(event.time) ||
    event.time < 0 ||
    !Number.isSafeInteger(event.revision) ||
    event.revision < 1
  )
    throw new Error('Invalid EPIC activity')
  if (event.attempt !== undefined && !/^[0-9a-f]{64}$/.test(event.attempt))
    throw new Error('Invalid attempt')
  if (event.txid !== undefined && !/^[0-9a-f]{64}$/.test(event.txid))
    throw new Error('Invalid transaction ID')
  if (event.counterparty !== undefined && !/^0[23][0-9a-f]{64}$/.test(event.counterparty))
    throw new Error('Invalid counterparty')
  if (event.facilitator !== undefined && !event.facilitator.startsWith('https://'))
    throw new Error('Invalid facilitator')
  if (
    !event.detail ||
    typeof event.detail !== 'object' ||
    Array.isArray(event.detail) ||
    event.detail instanceof Uint8Array
  )
    throw new Error('Invalid event detail')
}

function normalized(stream: string): string {
  if (!/^epic(?:-unsafe)?:/i.test(stream)) return stream
  const { scheme, digest } = decodeCode(stream)
  return encodeCode(digest, scheme)
}

/** A separate wallet encryption key binds every event to the caller scope, stream and revision. */
export class EpicActivityJournal {
  constructor(
    private readonly store: EpicEventStore,
    private readonly wallet: WalletInterface,
    private readonly scope: string,
    private readonly originator?: string
  ) {}

  private readonly indexes = new Map<string, string>()
  private async index(stream: string, attempt?: string): Promise<string> {
    const key = JSON.stringify([normalized(stream), attempt ?? null])
    const previous = this.indexes.get(key)
    if (previous !== undefined) return previous
    const { hmac } = await this.wallet.createHmac(
      {
        protocolID: [2, 'epic local journal index'],
        keyID: this.scope,
        counterparty: 'self',
        data: Array.from(new TextEncoder().encode(key))
      },
      this.originator
    )
    const id = Utils.toHex(hmac)
    if (this.indexes.size >= 128) this.indexes.delete(this.indexes.keys().next().value!)
    this.indexes.set(key, id)
    return id
  }

  private key(stream: string, revision: number) {
    return {
      protocolID: [2, 'epic local journal'] as [2, string],
      counterparty: 'self',
      keyID: JSON.stringify([this.scope, stream, revision])
    }
  }

  async append(
    stream: string,
    previous: number,
    record: Omit<EpicActivity, 'revision'>
  ): Promise<EpicActivity> {
    stream = normalized(stream)
    const event: EpicActivity = { ...record, revision: previous + 1 }
    validateEvent(event)
    const raw = encodeLocalCanonical(event as unknown as EpicMap)
    const { ciphertext } = await this.wallet.encrypt(
      { ...this.key(stream, event.revision), plaintext: Array.from(raw) },
      this.originator
    )
    if (
      !(await this.store.append(
        await this.index(stream),
        previous,
        Uint8Array.from(ciphertext),
        record.attempt ? await this.index(stream, record.attempt) : undefined
      ))
    ) {
      throw new EpicRevisionConflict()
    }
    return event
  }

  /** Atomically claim a transition against this attempt's latest event across workers. */
  async transition(
    stream: string,
    attempt: string,
    allowed: readonly (ActivityKind | undefined)[],
    record: Omit<EpicActivity, 'revision' | 'attempt'>,
    expectedAttemptRevision?: number
  ): Promise<EpicActivity> {
    const address = await this.index(stream)
    const attemptKey = await this.index(stream, attempt)
    const claim = async (retry: number): Promise<EpicActivity> => {
      const revision = await this.store.tail(address)
      const tail = await this.store.tail(address, attemptKey)
      const previous = tail ? (await this.page(stream, tail - 1, 1))[0] : undefined
      if (expectedAttemptRevision !== undefined && previous?.revision !== expectedAttemptRevision)
        throw new EpicRevisionConflict()
      if (!allowed.includes(previous?.kind)) throw new Error('EPIC attempt requires reconciliation')
      try {
        return await this.append(stream, revision, { ...record, attempt })
      } catch (error) {
        if (!(error instanceof EpicRevisionConflict) || retry === 15) throw error
        return claim(retry + 1)
      }
    }
    return claim(0)
  }

  async page(stream: string, after = 0, limit = 100): Promise<EpicActivity[]> {
    stream = normalized(stream)
    const rows = await this.store.read(await this.index(stream), after, limit)
    const events: EpicActivity[] = []
    await eachInOrder(rows, async (row, index) => {
      const revision = after + index + 1
      const { plaintext } = await this.wallet.decrypt(
        { ...this.key(stream, revision), ciphertext: Array.from(row) },
        this.originator
      )
      const event = decodeLocalCanonical(Uint8Array.from(plaintext)) as unknown as EpicActivity
      validateEvent(event)
      if (event.revision !== revision) throw new Error('EPIC journal sequence mismatch')
      events.push(event)
    })
    return events
  }

  async *forAttempt(stream: string, attempt: string): AsyncGenerator<EpicActivity> {
    const id = await this.index(stream),
      token = await this.index(stream, attempt)
    const pages = walletPages(async after => {
      const revisions = await this.store.revisions(id, token, after, 64)
      return { page: revisions, next: revisions.length === 64 ? revisions.at(-1) : undefined }
    })
    for await (const revisions of pages) {
      for (const revision of revisions) yield this.attemptEvent(stream, attempt, revision)
    }
  }

  private async attemptEvent(
    stream: string,
    attempt: string,
    revision: number
  ): Promise<EpicActivity> {
    const [event] = await this.page(stream, revision - 1, 1)
    if (event?.attempt !== attempt) throw new Error('Invalid journal attempt index')
    return event
  }

  async *history(stream: string): AsyncGenerator<EpicActivity> {
    const pages = walletPages(async cursor => {
      const page = await this.page(stream, cursor, 4)
      return { page, next: page.length === 4 ? cursor + page.length : undefined }
    })
    for await (const page of pages) yield* page
  }
}
