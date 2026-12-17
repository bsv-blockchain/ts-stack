import { eachInOrder } from '../core/sequence.js'
import { LocalKVStore } from '@bsv/sdk/kvstore'
import { Utils } from '@bsv/sdk/primitives'
import { validateWalletResult, type WalletInterface } from '@bsv/sdk/wallet'
import { decodeCode, encodeCode } from '../core/index.js'

export const EPIC_WALLET_BASKET = 'admin epic'
export const EPIC_APP_BASKET = 'epic codes'

export interface EpicCodeReference {
  code: string
  issuerTxid: string
  profile: string
}

/**
 * Stores a small encrypted reference in a wallet-owned output independent of marker vout 0.
 * LocalKVStore authenticates the reference script and outpoint before decrypting it.
 */
export class EpicBasket {
  private readonly kv: LocalKVStore
  private readonly prefix: string

  constructor(
    private readonly wallet: WalletInterface,
    readonly name: string,
    chainKey: string,
    private readonly originator?: string
  ) {
    this.kv = new LocalKVStore(wallet, name, true, originator)
    this.prefix = 'epic ' + chainKey + ' '
  }

  private key(code: string): string {
    const { scheme, digest } = decodeCode(code)
    return this.prefix + scheme + ' ' + Utils.toHex(digest)
  }

  async save(reference: EpicCodeReference, selectProfile = false): Promise<string> {
    const { digest, scheme } = decodeCode(reference.code)
    const normal = {
      code: encodeCode(digest, scheme),
      issuerTxid: reference.issuerTxid,
      profile: reference.profile
    }
    if (!/^[0-9a-f]{64}$/.test(normal.issuerTxid)) throw new Error('Invalid EPIC issuance TXID')
    const key = this.key(normal.code)
    const previous = await this.kv.get(key)
    const serialized = JSON.stringify(normal)
    if (previous !== undefined && previous !== serialized) {
      const saved = JSON.parse(previous) as EpicCodeReference
      if (!selectProfile || saved.code !== normal.code || saved.issuerTxid !== normal.issuerTxid)
        throw new Error('Conflicting saved EPIC reference')
    }
    return await this.kv.set(key, serialized)
  }

  async find(code: string): Promise<EpicCodeReference | undefined> {
    const key = this.key(code)
    const raw = await this.kv.get(key)
    if (raw === undefined) return undefined
    const value = JSON.parse(raw) as EpicCodeReference
    if (
      !value ||
      typeof value.profile !== 'string' ||
      !/^[0-9a-f]{64}$/.test(value.issuerTxid) ||
      this.key(value.code) !== key
    )
      throw new Error('Mismatched EPIC basket reference')
    return value
  }

  async page(offset = 0, limit = 50): Promise<{ references: EpicCodeReference[]; next?: number }> {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 1000
    )
      throw new RangeError('Invalid basket page')
    const args = { basket: this.name, includeTags: true, offset, limit }
    const page = validateWalletResult(
      'listOutputs',
      await this.wallet.listOutputs(args, this.originator),
      args
    )
    const references: EpicCodeReference[] = []
    const seen = new Set<string>()
    const codes: string[] = []
    for (const output of page.outputs) {
      for (const tag of output.tags ?? []) {
        if (!tag.startsWith(this.prefix) || seen.has(tag)) continue
        const match = /^(epic(?:-unsafe)?) ([0-9a-f]{40})$/.exec(tag.slice(this.prefix.length))
        if (!match) continue
        seen.add(tag)
        const code = encodeCode(
          Uint8Array.from(Utils.toArray(match[2], 'hex')),
          match[1] as 'epic' | 'epic-unsafe'
        )
        codes.push(code)
      }
    }
    await eachInOrder(codes, async code => {
      const value = await this.find(code)
      if (value) references.push(value)
    })
    const consumed = offset + page.outputs.length
    return consumed < page.totalOutputs && consumed > offset
      ? { references, next: consumed }
      : { references }
  }

  /** Removes the wallet's private reference, independent of chain revocation and settlement. */
  async forget(code: string): Promise<void> {
    await this.kv.remove(this.key(code))
  }
}
