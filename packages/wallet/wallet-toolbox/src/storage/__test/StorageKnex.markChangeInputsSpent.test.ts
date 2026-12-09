import { StorageKnex } from '../StorageKnex'
import { _tu } from '../../../test/utils/TestUtilsWalletStorage'

/** Dependency order required by getSyncChunk. */
const syncOffsets = [
  'provenTx',
  'outputBasket',
  'outputTag',
  'txLabel',
  'transaction',
  'output',
  'txLabelMap',
  'outputTagMap',
  'certificate',
  'certificateField',
  'commission',
  'provenTxReq'
].map(name => ({ name, offset: 0 }))

const past = new Date('2020-01-01T00:00:00.000Z')

describe('StorageKnex.markChangeInputsSpent', () => {
  const storages: StorageKnex[] = []

  afterEach(async () => {
    await Promise.all(storages.splice(0).map(storage => storage.destroy()))
  })

  test('advances updated_at so a later sync chunk includes the reservation', async () => {
    const storage = (await _tu.createFreshSQLiteStorage({
      databasePrefix: 'markChangeInputsSpent',
      migrationName: 'mark change inputs spent'
    })) as StorageKnex
    storages.push(storage)

    const user = await _tu.insertTestUser(storage)
    const { tx: source } = await _tu.insertTestTransaction(storage, user)
    const { tx: spending } = await _tu.insertTestTransaction(storage, user)
    const change = await _tu.insertTestOutput(storage, source, 0, 500)
    const alreadyReserved = await _tu.insertTestOutput(storage, source, 1, 250)
    await storage.updateOutput(change.outputId, { updated_at: past })
    await storage.updateOutput(alreadyReserved.outputId, {
      spendable: false,
      spentBy: spending.transactionId,
      updated_at: past
    })

    const aged = (await storage.findOutputs({ partial: { outputId: change.outputId } }))[0]
    expect(aged.updated_at.getTime()).toBe(past.getTime())
    expect(aged.spendable).toBe(true)
    const createdAt = aged.created_at.getTime()
    const since = new Date(past.getTime() + 1)
    const before = await storage.findOutputs({ partial: { userId: user.userId }, since })
    expect(before.map(output => output.outputId)).not.toContain(change.outputId)

    expect(await storage.transaction(trx => storage.markChangeInputsSpent([], spending.transactionId, trx))).toBe(0)
    const updated = await storage.transaction(trx =>
      storage.markChangeInputsSpent([change.outputId, alreadyReserved.outputId], spending.transactionId, trx)
    )
    expect(updated).toBe(1)

    const reserved = (await storage.findOutputs({ partial: { outputId: change.outputId } }))[0]
    expect(reserved.spendable).toBe(false)
    expect(reserved.spentBy).toBe(spending.transactionId)
    expect(reserved.created_at.getTime()).toBe(createdAt)
    expect(reserved.updated_at.getTime()).toBeGreaterThan(past.getTime())

    const changed = await storage.findOutputs({ partial: { userId: user.userId }, since })
    expect(changed.map(output => output.outputId)).toEqual([change.outputId])

    const skipped = (await storage.findOutputs({ partial: { outputId: alreadyReserved.outputId } }))[0]
    expect(skipped.spendable).toBe(false)
    expect(skipped.spentBy).toBe(spending.transactionId)
    expect(skipped.updated_at.getTime()).toBe(past.getTime())

    const chunk = await storage.getSyncChunk({
      identityKey: user.identityKey,
      since,
      maxItems: 100,
      maxRoughSize: 1024 * 1024,
      offsets: syncOffsets,
      fromStorageIdentityKey: '11'.repeat(32),
      toStorageIdentityKey: '22'.repeat(32)
    })
    expect(chunk.outputs?.map(output => output.outputId)).toEqual([change.outputId])
    expect(chunk.outputs?.[0].spendable).toBe(false)
    expect(chunk.outputs?.[0].spentBy).toBe(spending.transactionId)
  })
})
