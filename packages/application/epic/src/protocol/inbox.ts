import { eachInOrder } from '../core/sequence.js'
import { Beef, type WalletInterface } from '@bsv/sdk'
import {
  check,
  compare,
  decodeCanonical,
  encodeCanonical,
  isMap,
  profileUri,
  requireScope,
  type EpicCertificationGate,
  type EpicMap,
  type EpicScheme
} from '../core/index.js'
import { bytes, exact, pubkey } from '../profiles/terms.js'
import { EpicEndpointClient, inboxId } from './client.js'
import { digest, hex, signRecord, verifyRecord } from './invoices.js'
export interface InboxItem {
  id: Uint8Array
  attempt: Uint8Array
  profile: string
  txid: Uint8Array
  vout: number
  delivery: Uint8Array
}
export interface BeneficiaryInboxPorts {
  /** Recompute BRC-232 and independently verify source proofs, intended destination,
   * confirmation/processor status and topic admission. Durably credit this output once. */
  verifyAndCredit(item: InboxItem): Promise<void>
  /** Atomically retain the first signed acknowledgment for this ID before sending it. */
  recordProof(id: Uint8Array, signature: Uint8Array): Promise<Uint8Array>
  /** Retrieve the exact previously authorized proof on retry. */
  proof(id: Uint8Array): Promise<Uint8Array | undefined>
}
export class BeneficiaryInbox {
  constructor(
    readonly transport: Pick<EpicEndpointClient, 'exchange' | 'exchangeBytes'>,
    readonly wallet: WalletInterface,
    readonly chain: Uint8Array,
    readonly code: Uint8Array,
    readonly beneficiary: Uint8Array,
    readonly scheme: EpicScheme,
    readonly ports: BeneficiaryInboxPorts,
    readonly gate?: EpicCertificationGate
  ) {
    bytes(chain, 32)
    bytes(code, 20)
    pubkey(beneficiary)
  }
  async collect(cursor: Uint8Array | null = null) {
    if (cursor) check(cursor.length >= 1 && cursor.length <= 128, 'invalid inbox cursor')
    check(
      (await this.wallet.getPublicKey({ identityKey: true })).publicKey === hex(this.beneficiary),
      'wrong inbox beneficiary wallet'
    )
    const page = await this.transport.exchange({ op: 'collect', code: this.code, cursor })
    exact(page, ['items', 'next'])
    check(
      Array.isArray(page.items) &&
        (page.next === null ||
          (page.next instanceof Uint8Array && page.next.length >= 1 && page.next.length <= 128)),
      'invalid inbox response'
    )
    const items: InboxItem[] = []
    const ids = new Set<string>()
    await eachInOrder(page.items, async value => {
      check(isMap(value), 'invalid inbox item')
      const required = ['id', 'attempt', 'profile', 'txid', 'vout']
      if (value.partial === true) exact(value, [...required, 'partial'])
      else exact(value, [...required, 'delivery'])
      const id = bytes(value.id, 32),
        attempt = bytes(value.attempt, 32),
        txid = bytes(value.txid, 32),
        vout = value.vout,
        profile = value.profile
      profileUri(profile)
      check(
        typeof vout === 'number' && Number.isInteger(vout) && vout >= 0 && vout <= 0xffffffff,
        'invalid output index'
      )
      const delivery =
        value.partial === true
          ? await this.transport.exchangeBytes({ op: 'read', code: this.code, id })
          : value.delivery
      check(
        delivery instanceof Uint8Array &&
          compare(
            id,
            inboxId(this.chain, this.code, attempt, profile, txid, vout, digest(delivery))
          ) === 0,
        'invalid inbox commitment'
      )
      check(!ids.has(hex(id)), 'duplicate inbox delivery')
      ids.add(hex(id))
      items.push({ id, attempt, profile, txid, vout, delivery })
    })
    return { items, next: page.next }
  }
  async accept(item: InboxItem) {
    const { id, attempt, profile, txid, vout, delivery } = item
    check(
      (await this.wallet.getPublicKey({ identityKey: true })).publicKey === hex(this.beneficiary) &&
        compare(
          id,
          inboxId(this.chain, this.code, attempt, profile, txid, vout, digest(delivery))
        ) === 0,
      'wrong inbox commitment'
    )
    profileUri(profile)
    check(Number.isInteger(vout) && vout >= 0 && vout <= 0xffffffff, 'invalid output index')
    const body = decodeCanonical(delivery)
    check(isMap(body), 'invalid beneficiary delivery')
    const swap = profile === 'https://brc.dev/epic/v1/swap-offer'
    exact(
      body,
      ['version', 'txid', 'beef', 'outputs', 'lifecycles'],
      swap ? [] : ['memo', 'profileData']
    )
    check(
      body.version === 1 &&
        compare(bytes(body.txid, 32), txid) === 0 &&
        body.beef instanceof Uint8Array &&
        Array.isArray(body.outputs) &&
        body.outputs.length === 1 &&
        isMap(body.outputs[0]) &&
        body.outputs[0].outputIndex === vout &&
        Array.isArray(body.lifecycles) &&
        (!swap || body.lifecycles.length === 0),
      'delivery subject or receipt mismatch'
    )
    const proof = Beef.fromBinaryStrict(body.beef),
      tx = proof.findTxid(hex(txid))?.tx
    check(
      !proof.atomicTxid && tx?.id('hex') === hex(txid) && tx.outputs[vout],
      'missing beneficiary subject output'
    )
    let sig = await this.ports.proof(id)
    if (!sig) await requireScope(this.gate, this.scheme, profile, 'receiver', 'facilitated')
    await this.ports.verifyAndCredit(item)
    const data = encodeCanonical([
      'EPIC accepted v1',
      this.chain,
      this.code,
      attempt,
      profile,
      id,
      txid,
      vout
    ])
    if (!sig) {
      await requireScope(this.gate, this.scheme, profile, 'receiver', 'facilitated')
      sig = await this.ports.recordProof(
        id,
        await signRecord(this.wallet, 'epic delivery ack', id, data, 'anyone')
      )
    }
    await verifyRecord(this.wallet, 'epic delivery ack', id, data, this.beneficiary, sig)
    const ack: EpicMap = await this.transport.exchange({ op: 'ack', code: this.code, id, sig })
    exact(ack, ['id', 'state'])
    check(
      ack.state === 'accepted' && compare(id, bytes(ack.id, 32)) === 0,
      'invalid acknowledgment'
    )
    return ack
  }
}
