import {
  journalArchiveIdentity as identityKey,
  snapshotJournalArchiveFixture
} from '../../../../test/utils/snapshotJournalArchiveFixture'
import { KnexSnapshotArchiveService } from '../archive/KnexSnapshotArchiveService'
import { runInSeries } from '../../../utility/runInSeries'
import {
  parseSnapshotJournalArchiveBinding,
  parseSnapshotJournalFieldArchiveBinding
} from './SnapshotJournalArchiveBinding'
import {
  decodeSnapshotJournalArchivePacket,
  decodeSnapshotJournalFieldArchivePacket
} from './SnapshotJournalArchivePacket'
import type { SnapshotJournalArchivePosition } from './SnapshotJournalReceiptData'

async function verifyArchive(
  service: KnexSnapshotArchiveService,
  fields: boolean,
  position?: SnapshotJournalArchivePosition
) {
  const options = { lifetimeMs: 300000, maxBytes: 262144 }
  const issued = fields
    ? await service.offerJournalFieldsReader(identityKey, options, position)
    : await service.offerJournalReader(identityKey, options, position)
  if (!issued) throw new Error('Journal offer unavailable')
  const { request } = issued
  const admission = fields
    ? await service.admitJournalFieldsReader(identityKey, request)
    : await service.admitJournalReader(identityKey, request)
  expect(admission.outcome).toBe('accepted')
  const status = () =>
    fields ? service.journalFieldsStatus(identityKey, request) : service.journalStatus(identityKey, request)
  const deadline = performance.now() + 15000
  let ready = await status()
  while (ready.state === 'building' && performance.now() < deadline) {
    await new Promise<void>(done => setTimeout(done, 5))
    ready = await status()
  }
  expect(ready.state).toBe('ready')
  const { archiveId } = ready
  if (!archiveId) throw new Error('Missing archive ID')
  const directory = fields
    ? await service.journalFieldsDirectory(identityKey, archiveId)
    : await service.journalDirectory(identityKey, archiveId)
  const parse = fields ? parseSnapshotJournalFieldArchiveBinding : parseSnapshotJournalArchiveBinding
  const { journal } = parse(JSON.parse(directory.bindingJson))
  expect(journal.bootstrap).toBe(position === undefined)
  expect(journal.low).toBe(position?.highWater ?? '0')
  expect(directory.receipts.length).toBeLessThan(128)
  const decode = fields ? decodeSnapshotJournalFieldArchivePacket : decodeSnapshotJournalArchivePacket
  const frames = directory.receipts.filter(page => page.stream === 'physical' && page.packet === 'frame')
  expect(frames.map(frame => frame.table)).toEqual(['provenTxs', 'provenTxReqs'])
  // The profile references proof 1 by ID and proof 3 via a request matching its transaction hash.
  const expected = position ? [3] : [1, 3]
  await runInSeries(frames, async ({ sequence, tableId }) => {
    if (tableId === undefined) throw new Error('Missing physical table ID')
    const page = fields
      ? await service.readJournalFields(identityKey, archiveId, sequence)
      : await service.readJournal(identityKey, archiveId, sequence)
    const packet = decode(page.bytes, { stream: 'physical', tableId }, journal.receipt.highWater)
    if (packet.kind !== 'frame' && packet.kind !== 'field-frame') throw new Error('Expected a physical frame')
    expect(packet.page.examined).toBe(expected.length)
    expect(packet.page.changes.map(change => change.present && change.metadata.id1)).toEqual(expected)
  })
  if (fields) await service.cancelJournalFieldsReader(identityKey, request)
  else await service.cancelJournalReader(identityKey, request)
}

test.each([false, true])(
  'shared-store bootstrap and resume visit only proofs and requests in this profile (fields=%s)',
  async fields => {
    const f = await snapshotJournalArchiveFixture(true)
    const service = new KnexSnapshotArchiveService(f.storage)
    const db = f.storage.knex
    try {
      // Both wallets reference proof/request 1. Only the other wallet references pair 2.
      const shared = await db('transactions').where({ transactionId: 1 }).first()
      await db('transactions').insert({
        ...shared,
        transactionId: 4,
        userId: f.foreign.userId,
        reference: 'shared-proof'
      })
      const previous = await f.open()
      const { binding, highWater } = previous.receipt
      await previous.close()
      await previous.closed
      // At eight rows per frame, a global scan would exceed the 4,096-page archive limit.
      // Seed only the unrelated journal metadata in bulk. Both profiles use real source rows.
      const unrelated = 33024
      await db.raw(
        `WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < ?)
         INSERT INTO snapshot_journal_physical (tableId, id1, id2, exactText, revision, generation, present)
         SELECT 8 + n % 2, 3 + n, 0, '', revision + n, revision + n, 1 FROM ids CROSS JOIN snapshot_journal_clock`,
        [unrelated]
      )
      await db('snapshot_journal_clock').where({ id: 1 }).increment('revision', unrelated)
      await db('proven_txs')
        .where({ provenTxId: 3 })
        .update({ merklePath: Buffer.from([9, 0, 255]) })
      await db('proven_tx_reqs').where({ provenTxReqId: 3 }).update({ history: '{"notes":[]}' })
      await verifyArchive(service, fields)
      await verifyArchive(service, fields, { binding, highWater })
      expect(await db('snapshot_archive_owners')).toHaveLength(0)
      expect(await db('snapshot_archive_capacity').first()).toMatchObject({ archives: 0, reservedBytes: 0 })
    } finally {
      await service.close()
      await f.close()
    }
  }
)
