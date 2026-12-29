import type { WalletInterface } from '@bsv/sdk'
import { encryptMetadata, maybeDecryptMetadata } from '@bsv/wallet-toolbox-client'
import type { ColorModuleStore } from './types.js'
import { STORE_PREFIX } from './store.js'

/** Everything needed to repeat submission without repeating creation or signing. */
export interface Deployment {
  txid: string
  beef: string
  reference?: string
  originator: string
  assets: string[]
  profileData: Array<[string, number[]]>
  phase: 'prepared' | 'submitted' | 'crediting' | 'complete'
  owned: boolean
  customInstructions?: string
}

const txidPattern = /^[a-f0-9]{64}$/

/** A host may supply durable storage. Keep the same retry API for session-only wallets. */
export class Deployments {
  private readonly session = new Map<string, Deployment>()
  private readonly running = new Map<string, Promise<void>>()

  constructor(
    private readonly wallet: WalletInterface,
    private readonly identity: () => Promise<string>,
    private readonly store?: ColorModuleStore
  ) {}

  private async prefix(): Promise<string> {
    return STORE_PREFIX + 'issuance.' + (await this.identity()) + '.'
  }

  async pending(): Promise<string[]> {
    const prefix = await this.prefix()
    const keys = this.store ? await this.store.keys(prefix) : []
    return [
      ...new Set(
        [...this.session.keys(), ...keys]
          .filter(key => key.startsWith(prefix))
          .map(key => key.slice(prefix.length))
          .filter(id => txidPattern.test(id))
      )
    ].sort((a, b) => a.localeCompare(b))
  }

  async retain(record: Deployment): Promise<void> {
    const key = (await this.prefix()) + record.txid
    this.session.set(key, record)
    if (this.store) {
      try {
        const sealed = await encryptMetadata(this.wallet, JSON.stringify({ key, record }))
        await this.store.set(key, sealed)
      } catch (cause) {
        if (record.phase === 'complete') {
          throw new Error(
            'BRC-207: Deployment complete. Keep this session open to retry cleanup.',
            { cause }
          )
        }
        throw new Error(
          'BRC-207: Signed deployment remains in this session. Storage failed. Retry before closing, do not issue again.',
          { cause }
        )
      }
    }
  }

  private async read(key: string): Promise<Deployment | undefined> {
    const local = this.session.get(key)
    if (local?.phase === 'complete') return local
    const saved = await this.store?.get(key)
    if (saved === undefined) return local
    const opened = await maybeDecryptMetadata(this.wallet, saved)
    if (opened !== saved) {
      const value = JSON.parse(opened) as { key?: string; record?: Deployment }
      if (value?.key === key && value.record != null) return value.record
    }
    throw new Error('BRC-207: invalid pending deployment')
  }

  async resume(txid: string, submit: (record: Deployment) => Promise<void>): Promise<void> {
    if (!txidPattern.test(txid)) throw new TypeError('BRC-207: invalid deployment txid')
    const key = (await this.prefix()) + txid
    const active = this.running.get(key)
    if (active) return await active
    const work = this.complete(key, submit)
    this.running.set(key, work)
    try {
      await work
    } finally {
      this.running.delete(key)
    }
  }

  private async complete(
    key: string,
    submit: (record: Deployment) => Promise<void>
  ): Promise<void> {
    const record = await this.read(key)
    if (!record) return
    if (record.phase !== 'complete') {
      await submit(record)
      await this.retain({ ...record, phase: 'complete' })
    }
    try {
      await this.store?.delete(key)
    } catch (cause) {
      throw new Error('BRC-207: Deployment complete. Cleanup pending, do not issue again.', {
        cause
      })
    }
    this.session.delete(key)
  }
}
