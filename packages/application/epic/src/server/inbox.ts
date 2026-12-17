import { ProtoWallet, Utils } from '@bsv/sdk'
import { check, compare, encodeCanonical, isMap, MAX_BODY, type EpicMap } from '../core/index.js'
import { bytes, exact, pubkey } from '../profiles/index.js'
import { digest, hex, verifyRecord } from '../protocol/invoices.js'
import { inboxId } from '../protocol/client.js'
import { type AttemptStore, type AttemptTransaction } from './store.js'

interface Delivery {
  chain: Uint8Array
  code: Uint8Array
  attempt: Uint8Array
  profile: string
  txid: Uint8Array
  vout: number
  beneficiary: string
  delivery: Uint8Array
  /** Checkout already retains this exact signed artifact in its durable claim. */
  retainInClaim?: boolean
}
function queueKey(namespace: string, code: Uint8Array, peer: string) {
  return namespace + '/inbox/' + hex(code) + '/' + peer
}
export function saveDelivery(
  t: AttemptTransaction,
  namespace: string,
  attemptKey: string,
  d: Delivery
): void {
  const h = digest(d.delivery),
    id = inboxId(d.chain, d.code, d.attempt, d.profile, d.txid, d.vout, h)
  const queue = queueKey(namespace, d.code, d.beneficiary),
    key = queue + '/' + hex(id)
  const deliveryKey = d.retainInClaim ? 'delivery/' + attemptKey : key
  const prior = t.get(key)
  if (prior) {
    check(
      prior.attemptKey === attemptKey && compare(bytes(prior.hash, 32), h) === 0,
      'conflicting delivery'
    )
    if (d.retainInClaim && prior.deliveryKey !== deliveryKey) {
      check(
        compare(digest(t.getBytes(deliveryKey) ?? new Uint8Array()), h) === 0,
        'missing claimed delivery'
      )
      prior.deliveryKey = deliveryKey
      t.put(key, prior)
      t.deleteBytes(key)
    }
    // A new admission after a reorganization requires fresh wallet acceptance.
    // Keep its original cursor and make it discoverable from null again.
    if (prior.acked === true && t.get(attemptKey)?.phase === 'pending') {
      prior.acked = false
      t.put(key, prior)
    }
    return
  }
  const seq = Number(t.get(queue)?.seq ?? 0) + 1
  const item = { id, attempt: d.attempt, profile: d.profile, txid: d.txid, vout: d.vout }
  t.put(key, { item, hash: h, seq, attemptKey, deliveryKey })
  t.put(queue, { seq })
  t.put(queue + '/seq/' + seq, { id })
  if (!d.retainInClaim) t.putBytes(key, d.delivery)
}
function appendDelivery(
  t: AttemptTransaction,
  key: string,
  summary: EpicMap,
  id: Uint8Array,
  items: EpicMap[]
): boolean {
  const delivery = t.getBytes(key)
  check(delivery, 'incomplete inbox storage')
  const item = { ...summary, delivery }
  try {
    encodeCanonical({ items: [...items, item], next: id }, MAX_BODY)
  } catch {
    if (items.length) return false
    items.push({ ...summary, partial: true })
    return true
  }
  items.push(item)
  return true
}
export async function inboxRequest(
  store: AttemptStore,
  ns: string,
  chain: Uint8Array,
  peer: string,
  m: EpicMap
): Promise<EpicMap | Uint8Array> {
  const code = bytes(m.code, 20),
    queue = queueKey(ns, code, peer)
  if (m.op === 'collect') {
    exact(m, ['op', 'code', 'cursor'])
    const cursor = m.cursor === null ? null : bytes(m.cursor, 32)
    return store.transaction(t => {
      const rows = t.get(queue),
        prior = cursor ? t.get(queue + '/' + hex(cursor)) : undefined
      check(!cursor || prior, 'invalid cursor')
      let seq = Number(prior?.seq ?? 0)
      const total = Number(rows?.seq ?? 0)
      const items: EpicMap[] = []
      let seen = 0
      let last = cursor
      while (seq < total && seen++ < 64) {
        const id = bytes(t.get(queue + '/seq/' + ++seq)?.id, 32),
          key = queue + '/' + hex(id),
          row = t.get(key)
        check(row && isMap(row.item), 'invalid inbox index')
        if (
          row.seq === seq &&
          row.acked !== true &&
          ['delivered', 'accepted'].includes(String(t.get(String(row.attemptKey))?.phase))
        ) {
          if (
            !appendDelivery(
              t,
              typeof row.deliveryKey === 'string' ? row.deliveryKey : key,
              row.item,
              id,
              items
            )
          )
            break
        }
        last = id
      }
      return {
        items,
        next:
          seq === total &&
          (!last || !total || compare(bytes(t.get(queue + '/seq/' + total)?.id, 32), last) === 0)
            ? null
            : last
      }
    })
  }
  const id = bytes(m.id, 32),
    key = queue + '/' + hex(id)
  if (m.op === 'read') {
    exact(m, ['op', 'code', 'id'])
    return store.transaction(t => {
      const row = t.get(key),
        blob = t.getBytes(typeof row?.deliveryKey === 'string' ? row.deliveryKey : key)
      check(
        row &&
          blob &&
          ['delivered', 'accepted'].includes(String(t.get(String(row.attemptKey))?.phase)),
        'unknown or inactive item'
      )
      return blob
    })
  }
  exact(m, ['op', 'code', 'id', 'sig'])
  check(m.op === 'ack', 'invalid inbox operation')
  const row = await store.transaction(t => t.get(key))
  check(row && isMap(row.item), 'unknown item')
  const it = row.item
  const signed = encodeCanonical([
    'EPIC accepted v1',
    chain,
    code,
    it.attempt,
    it.profile,
    id,
    it.txid,
    it.vout
  ])
  await verifyRecord(
    new ProtoWallet('anyone'),
    'epic delivery ack',
    id,
    signed,
    pubkey(Uint8Array.from(Utils.toArray(peer, 'hex'))),
    m.sig
  )
  return store.transaction(t => recordAcknowledgment(t, key, id, it, m.sig))
}
function recordAcknowledgment(
  t: AttemptTransaction,
  key: string,
  id: Uint8Array,
  it: EpicMap,
  sig: EpicMap['sig']
) {
  const current = t.get(key)
  check(current, 'inbox item disappeared')
  const attemptKey = String(current.attemptKey),
    record = t.get(attemptKey)
  check(
    record && isMap(record.reply) && ['delivered', 'accepted'].includes(String(record.phase)),
    'acceptance requires current delivery evidence'
  )
  if (current.acked !== true) {
    const rev = Number(record.rev) + 1
    if (it.profile !== 'https://brc.dev/epic/v1/swap-offer' || it.vout === 1) {
      record.reply = {
        ...record.reply,
        state: 'accepted',
        rev,
        proof: { id, sig, deliveryHash: current.hash }
      }
      record.phase = 'accepted'
      record.rev = rev
      t.put(attemptKey, record)
    }
    current.acked = true
    t.put(key, current)
  }
  return { id, state: 'accepted' }
}
