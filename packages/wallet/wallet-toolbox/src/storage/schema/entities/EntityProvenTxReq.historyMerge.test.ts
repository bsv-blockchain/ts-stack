import type { ReqHistoryNote } from '../../../sdk/types'
import { EntityProvenTxReq } from './EntityProvenTxReq'

const request = (notes: ReqHistoryNote[]) => {
  const row = EntityProvenTxReq.fromTxid('a'.repeat(64), [1])
  row.history = { notes }
  return row
}

test.each(['ordered', 'tied', 'concurrent'])('proof replay avoids repeated full scans of a long %s history', layout => {
  const notes = Array.from({ length: 512 }, (_, index) => ({
    what: 'proof poll',
    when: new Date(layout === 'tied' ? 0 : index).toISOString(),
    attempt: index
  }))
  const observation = request([...notes, { what: 'new', when: new Date(notes.length).toISOString() }])
  // Count reads instead of using a timing threshold on shared CI runners.
  let reads = 0
  const current = request(
    notes.map(note => ({
      ...note,
      get when() {
        reads++
        return note.when
      }
    }))
  )
  const concurrent = { when: new Date(-1).toISOString(), what: 'concurrent update' }
  if (layout === 'concurrent') current.history.notes!.unshift(concurrent)
  current.mergeHistory(observation.toApi(), undefined, true)
  current.mergeHistory(observation.toApi(), undefined, true)
  expect(reads).toBeLessThan(32 * notes.length)
  const expected = observation.history.notes!
  expect(current.history.notes).toEqual(layout === 'concurrent' ? [concurrent, ...expected] : expected)
})

test('merge preserves local notes, directional subset matching and stable ordering across ties', () => {
  const when = new Date(0).toISOString()
  const local = [
    { when, what: 'status', value: 1 },
    { when, what: 'status', value: 1 },
    { what: 'untimed' },
    { when, what: 'later' }
  ]
  const current = request([...local])
  const earlier = { when: '1969-12-31T23:59:59.999Z', what: 'before' }
  const one = { when, what: 'status', value: 2 }
  const two = { when, what: 'status' }
  const observed = request([
    { when, what: 'untimed', detail: 'added' },
    { when, what: 'status', value: 1, detail: 'added' },
    one,
    { ...one, detail: 'added' },
    two,
    earlier
  ])
  current.mergeHistory(observed.toApi(), undefined, true)
  expect(current.history.notes).toEqual([earlier, local[3], local[0], local[1], one, two, local[2]])
})

test('merging duplicates alone leaves existing order and same-time duplicates intact', () => {
  const notes = [
    { when: 'b', what: 'z' },
    { when: 'a', what: 'x' },
    { when: 'a', what: 'x' }
  ]
  const current = request([...notes])
  current.mergeHistory(request(notes).toApi())
  expect(current.history.notes).toEqual(notes)
})

test.each([true, false, undefined])('merging history keeps distinct events with noDupes=%s', noDupes => {
  const earlier = { when: 'a', what: 'poll' }
  const later = { when: 'b', what: 'poll' }
  const current = request([earlier])
  current.mergeHistory(request([later, later]).toApi(), undefined, noDupes)
  expect(current.history.notes).toEqual([earlier, later])
  // Only an explicit single-note update opts into collapsing old events.
  const latest = { when: 'c', what: 'poll' }
  current.addHistoryNote(latest, noDupes)
  expect(current.history.notes).toEqual(noDupes ? [latest] : [earlier, later, latest])
})

test('an untimed observation is dated on arrival and deduplicated against the latest row', () => {
  const when = '2026-01-01T00:00:00.000Z'
  jest.useFakeTimers().setSystemTime(new Date(when))
  try {
    const current = request([])
    const observed = request([{ what: 'poll' }, { what: 'poll' }]).toApi()
    current.mergeHistory(observed)
    current.mergeHistory(observed)
    expect(current.history.notes).toEqual([{ when, what: 'poll' }])
    expect(JSON.parse(observed.history).notes).toEqual([{ what: 'poll' }, { what: 'poll' }])
  } finally {
    jest.useRealTimers()
  }
})

test.each(
  [{}, { length: 0 }, false, 1, 'not an array', [{ what: 'valid' }, null], [{ what: 'valid' }, 1]].map(notes => ({
    notes
  }))
)('malformed notes fail before changing the request: %j', ({ notes }) => {
  const current = request([{ when: 'a', what: 'existing' }])
  const original = current.apiHistory
  const incoming = { ...request([]).toApi(), history: JSON.stringify({ notes }) }
  expect(() => current.mergeHistory(incoming)).toThrow(TypeError)
  expect(current.apiHistory).toBe(original)
})
