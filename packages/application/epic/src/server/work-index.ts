import { check, type EpicMap } from '../core/index.js'
import type { AttemptTransaction } from './store.js'

/** An encrypted, namespace-scoped FIFO with bounded reads and a durable scan position. */
export function enqueue(t: AttemptTransaction, key: string, item: EpicMap): void {
  const index = t.get(key) ?? { head: 0, tail: 0 }
  const tail = Number(index.tail) + 1
  check(Number.isSafeInteger(tail), 'journal index exhausted')
  t.put(key + '/' + tail, item)
  t.put(key, { head: index.head, tail })
}

/** Retained entries rotate in the same transaction as the scan, so a crash cannot dequeue work. */
export function visitWork(
  t: AttemptTransaction,
  key: string,
  limit: number,
  retain: (item: EpicMap) => boolean
): number {
  check(Number.isInteger(limit) && limit > 0 && limit <= 64, 'invalid journal batch size')
  const index = t.get(key)
  if (!index) return 0
  let head = Number(index.head),
    tail = Number(index.tail)
  const count = Math.min(limit, tail - head)
  for (let i = 0; i < count; i++) {
    const old = key + '/' + ++head
    const item = t.get(old)
    check(item, 'missing journal work item')
    t.delete(old)
    if (retain(item)) {
      check(Number.isSafeInteger(++tail), 'journal index exhausted')
      t.put(key + '/' + tail, item)
    }
  }
  if (head === tail) t.delete(key)
  else t.put(key, { head, tail })
  return count
}
