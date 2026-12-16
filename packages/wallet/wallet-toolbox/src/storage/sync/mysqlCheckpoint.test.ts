import { EntitySyncState } from '../schema/entities/EntitySyncState'
import { decodeMysqlCheckpoint, encodeMysqlCheckpoint } from './mysqlCheckpoint'

const second = Date.UTC(2026, 0, 1)
function state(maxMs: number, count = 0) {
  const value = new EntitySyncState()
  value.id = 1
  value.when = new Date(second + 1000)
  value.syncMap.transaction.maxUpdated_at = new Date(second + maxMs)
  value.syncMap.transaction.count = count
  return value.toApi()
}

test('restores a completed rounded-up checkpoint without skipping the next sub-second update', () => {
  const row = state(600)
  const cursor = new EntitySyncState(decodeMysqlCheckpoint(row)).makeSyncCheckpoint()
  expect(cursor.since).toEqual(new Date(second + 600))
  expect([599, 600, 622, 999, 1000].filter(ms => second + ms >= +cursor.since!)).toEqual([600, 622, 999, 1000])
  expect(row.when).toEqual(new Date(second + 1000))
})

test.each([1000, 0, 600])('recovers the same lower bound after interrupted pages, physical offset %i', offset => {
  let value = decodeMysqlCheckpoint(state(600))
  for (const page of [1, 2, 3]) {
    const cursor = new EntitySyncState(value)
    cursor.syncMap.transaction.count = page
    cursor.syncMap.transaction.maxUpdated_at = new Date(second + page * 1000 + 800)
    const logical = cursor.toApi()
    const encoded = encodeMysqlCheckpoint(logical)
    expect(encoded.syncMap).not.toEqual(logical.syncMap)
    value = decodeMysqlCheckpoint({ ...encoded, when: new Date(second + offset) })
    expect(value.syncMap).toBe(logical.syncMap)
    expect(new EntitySyncState(value).makeSyncCheckpoint()).toEqual(cursor.makeSyncCheckpoint())
  }
  const complete = state(3800)
  complete.when = new Date(second + 4000)
  expect(encodeMysqlCheckpoint(complete)).toBe(complete)
  expect(decodeMysqlCheckpoint(complete).when).toEqual(new Date(second + 3800))
})

test('leaves legacy partial, precise, and unrelated checkpoint values unchanged', () => {
  const rows = [
    state(700, 1),
    state(499),
    state(1000),
    state(1100),
    { ...state(600), syncMap: '{}' },
    { ...state(600), when: new Date(second + 956) },
    { ...state(600), when: undefined }
  ]
  for (const row of rows) expect(decodeMysqlCheckpoint(row)).toBe(row)
})

test('refuses inconsistent in-flight progress and removes a stale marker after completion', () => {
  const partial = state(1800, 1)
  const bad = {
    ...partial,
    syncMap: JSON.stringify({ ...JSON.parse(partial.syncMap), partialSinceMsV1: second + 2500 })
  }
  expect(() => decodeMysqlCheckpoint(bad)).toThrow('Inconsistent MySQL sync checkpoint')
  const completed = state(600)
  const stale = {
    ...completed,
    syncMap: JSON.stringify({ ...JSON.parse(completed.syncMap), partialSinceMsV1: second - 800 })
  }
  expect(decodeMysqlCheckpoint(stale)).toEqual(decodeMysqlCheckpoint(completed))
})
