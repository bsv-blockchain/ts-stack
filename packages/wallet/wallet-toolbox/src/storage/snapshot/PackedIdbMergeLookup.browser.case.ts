import { deleteDB } from 'idb'
import { SHA256 } from '@bsv/sdk/primitives/Hash'
import { StorageIdb } from '../StorageIdb'
import { StorageProvider } from '../StorageProvider'
import { getPackedIdbConnection } from '../idbPackedConnection'
import { readPackedIdbCurrentMetadata } from '../idbPackedCurrentMetadata'
import { findPackedIdbMergeMetadata, type PackedIdbMergeIdentity } from '../idbPackedMergeLookup'
import { readPackedIdbClock } from '../idbPackedFields'
import { createSyncMap, type SyncMap } from '../schema/entities/EntityBase'

function same(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error('Independent natural identity oracle differs')
}
async function refused(action: () => Promise<unknown>): Promise<void> {
  let failed = false
  try {
    await action()
  } catch {
    failed = true
  }
  if (!failed) throw new Error('Natural identity accepted an ambiguous or foreign destination')
}
/** Authored UNRUN actual-browser lookup component. Synthetic rows independently
 * exercise native indexes/current MVCC and profile ownership, not complete
 * entity/proof semantics or the unfinished field-aware destination. */
export async function verifyPackedIdbBoundedNaturalMergeLookup(expiresAt: number): Promise<void> {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 120000)
    throw new Error('Original finite natural lookup deadline is required')
  const monotonic = performance.now() + expiresAt - Date.now(),
    check = () => {
      if (Date.now() >= expiresAt || performance.now() >= monotonic)
        throw new Error('Original natural lookup deadline ended')
    },
    storage = new StorageIdb({
      ...StorageProvider.createStorageBaseOptions('test'),
      packed: {
        maximumLogicalBytes: 16777216,
        maximumRecords: 10000
      }
    }),
    dates = {
      created_at: new Date('2026-01-01'),
      updated_at: new Date('2026-01-01')
    },
    bytes = new Uint8Array(131089).fill(41),
    map = createSyncMap()
  storage.dbName = 'packed-natural-lookup-' + crypto.randomUUID()
  map.transaction.idMap[101] = 11
  map.output.idMap[102] = 12
  map.outputTag.idMap[103] = 13
  map.txLabel.idMap[104] = 14
  map.certificate.idMap[105] = 15
  let staged: Awaited<ReturnType<StorageIdb['beginPackedStorageField']>> | undefined
  try {
    check()
    await storage.migrate('Independent natural lookup fixture', 'target')
    staged = await storage.beginPackedStorageField({
      kind: 'typed',
      bytes: bytes.length,
      sha256: new SHA256().update(bytes).digestHex(),
      expiresAt,
      lifetimeMs: Math.max(1, expiresAt - Date.now())
    })
    for (let offset = 0; offset < bytes.length; offset += 65536)
      await staged.append(offset, bytes.subarray(offset, offset + 65536))
    const descriptor = await staged.finish()
    await storage.writeStagedStorageRow(
      'proven_txs',
      { ...dates, provenTxId: 7, txid: 'proof' },
      { rawTx: staged },
      'add'
    )
    const rows: Array<[string, Record<string, unknown>]> = [
      ['proven_tx_reqs', { provenTxReqId: 8, txid: 'request' }],
      ['output_baskets', { basketId: 9, userId: 1, name: 'basket' }],
      ['transactions', { transactionId: 11, userId: 1, txid: 'same-tx', reference: 'first-reference' }],
      ['transactions', { transactionId: 21, userId: 2, txid: 'same-tx', reference: 'foreign-reference' }],
      ['transactions', { transactionId: 31, userId: 1, txid: 'other-tx', reference: 'incoming-reference' }],
      ['outputs', { outputId: 12, userId: 1, transactionId: 11, vout: 0 }],
      ['output_tags', { outputTagId: 13, userId: 1, tag: 'tag', isDeleted: true }],
      ['tx_labels', { txLabelId: 14, userId: 1, label: 'label' }],
      ['tx_labels_map', { txLabelId: 14, transactionId: 11, isDeleted: true }],
      ['output_tags_map', { outputTagId: 13, outputId: 12 }],
      [
        'certificates',
        { certificateId: 15, userId: 1, type: 'type-a', certifier: 'certifier', serialNumber: 'serial' }
      ],
      ['certificate_fields', { certificateId: 15, userId: 1, fieldName: 'name', fieldValue: 'value' }],
      ['commissions', { commissionId: 16, userId: 1, transactionId: 11 }]
    ]
    for (const [store, row] of rows) {
      check()
      await storage.writeStagedStorageRow(store, { ...dates, ...row }, {}, 'add')
    }
    const owner = getPackedIdbConnection(storage.db!)!,
      lookup = async (selector: PackedIdbMergeIdentity, selectedMap: SyncMap = map, userId = 1, limit = 65536) => {
        const { wallet, journal: tx } = owner.operationalTransaction(['settings', ...storage.allStores], 'readonly')
        try {
          const before = await readPackedIdbClock(tx),
            result = await findPackedIdbMergeMetadata(storage, wallet, selector, userId, selectedMap, limit)
          same(await readPackedIdbClock(tx), before)
          await owner.sealOperationalEffects(wallet)
          await tx.done
          return result
        } catch (cause) {
          try {
            tx.abort()
          } catch {
            /* settled */
          }
          await tx.done.catch(() => undefined)
          throw cause
        }
      },
      cases: Array<[PackedIdbMergeIdentity, IDBValidKey]> = [
        [{ table: 'provenTxs', txid: 'proof' }, 7],
        [{ table: 'provenTxReqs', txid: 'request' }, 8],
        [{ table: 'outputBaskets', name: 'basket' }, 9],
        [{ table: 'outputTags', tag: 'tag' }, 13],
        [{ table: 'txLabels', label: 'label' }, 14],
        [{ table: 'transactions', txid: 'same-tx', reference: 'incoming-reference' }, 11],
        [{ table: 'outputs', transactionId: 101, vout: 0 }, 12],
        [{ table: 'txLabelMaps', transactionId: 101, txLabelId: 104 }, [14, 11]],
        [{ table: 'outputTagMaps', outputId: 102, outputTagId: 103 }, [13, 12]],
        [{ table: 'certificates', certifier: 'certifier', serialNumber: 'serial' }, 15],
        [{ table: 'certificateFields', certificateId: 105, fieldName: 'name' }, [15, 'name']],
        [{ table: 'commissions', transactionId: 101 }, 16]
      ]
    for (const [selector, key] of cases) {
      check()
      same((await lookup(selector))?.key, key)
    }
    const proof = await lookup({ table: 'provenTxs', txid: 'proof' }, map, 2)
    same(proof?.extents.rawTx, descriptor)
    same(proof?.fields.rawTx, undefined)
    same((await lookup({ table: 'transactions', txid: 'missing', reference: 'incoming-reference' }))?.key, 31)
    same(await lookup({ table: 'transactions', reference: 'foreign-reference' }), undefined)
    same(await lookup({ table: 'transactions', txid: '', reference: '' }), undefined)
    same((await lookup({ table: 'outputTags', tag: 'tag' }))?.fields.isDeleted, true)
    await refused(() => lookup({ table: 'provenTxs', txid: 'proof' }, map, 1, 1))
    await refused(() => lookup({ table: 'outputs', transactionId: 101, vout: -1 }))
    const missingMap = createSyncMap()
    await refused(() => lookup({ table: 'outputs', transactionId: 101, vout: 0 }, missingMap))
    const foreignMap = createSyncMap()
    foreignMap.transaction.idMap[101] = 21
    await refused(() => lookup({ table: 'outputs', transactionId: 101, vout: 0 }, foreignMap))
    await storage.writeStagedStorageRow(
      'transactions',
      { ...dates, transactionId: 32, userId: 1, txid: 'same-tx', reference: 'ambiguous' },
      {},
      'add'
    )
    await refused(() => lookup({ table: 'transactions', txid: 'same-tx', reference: 'first-reference' }))
    // A legacy selector without a source row ID still cannot disambiguate.
    // A first copy can prove an exact reference even beyond the two-key probe.
    await storage.writeStagedStorageRow(
      'transactions',
      { ...dates, transactionId: 33, userId: 1, txid: 'same-tx', reference: 'third-reference' },
      {},
      'add'
    )
    const exact = { table: 'transactions', transactionId: 101, txid: 'same-tx', reference: 'first-reference' } as const
    same((await lookup(exact))?.key, 11)
    same((await lookup({ ...exact, transactionId: 103, reference: 'third-reference' }))?.key, 33)
    for (const reference of ['', undefined, 'absent', 'FIRST-reference', 'foreign-reference', 'incoming-reference'])
      await refused(() => lookup({ ...exact, reference }))
    await refused(() => lookup({ ...exact, reference: 'ambiguous' }))
    await refused(() => lookup(exact, foreignMap))
    await refused(() => lookup(exact, map, 1, 1))
    await storage.writeStagedStorageRow(
      'transactions',
      { ...dates, transactionId: 34, userId: 1, txid: 'origin', reference: 'held', noSendExpiryReclaimTxid: 'reclaim' },
      {},
      'add'
    )
    const reclaimMap = createSyncMap()
    reclaimMap.transaction.idMap[101] = 34
    same(await lookup({ table: 'outputs', transactionId: 101, txid: 'reclaim', vout: 0 }, reclaimMap), undefined)
    await storage.writeStagedStorageRow(
      'outputs',
      { ...dates, outputId: 45, transactionId: 34, userId: 1, txid: 'reclaim', vout: 0 },
      {},
      'add'
    )
    same((await lookup({ table: 'outputs', transactionId: 101, txid: 'reclaim', vout: 0 }, reclaimMap))?.key, 45)
    await refused(() => lookup({ table: 'outputs', transactionId: 101, txid: 'origin', vout: 0 }, reclaimMap))
    // A reclaim can have its own parent as well as an explicit outpoint on
    // the original transaction. Neither representation can create a second credit.
    await storage.writeStagedStorageRow(
      'transactions',
      { ...dates, transactionId: 35, userId: 1, txid: 'reclaim', reference: 'reclaim-row' },
      {},
      'add'
    )
    const otherParent = createSyncMap()
    otherParent.transaction.idMap[101] = 35
    await refused(() => lookup({ table: 'outputs', transactionId: 101, vout: 0 }, otherParent))
    await refused(() => lookup({ table: 'outputs', transactionId: 101, txid: 'reclaim', vout: 0 }, otherParent))
    same(await lookup({ table: 'outputs', transactionId: 101, vout: 1 }, otherParent), undefined)
    same((await lookup({ table: 'outputs', transactionId: 101, txid: 'reclaim', vout: 0 }, reclaimMap))?.key, 45)
    await storage.db!.delete('transactions', 35)
    await storage.db!.delete('outputs', 45)
    await storage.db!.delete('transactions', 34)
    const siblingMap = createSyncMap()
    siblingMap.transaction.idMap[101] = 33
    // The existing output at index zero has no txid of its own. Its parent
    // still proves another row already holds this outpoint.
    await refused(() => lookup({ table: 'outputs', transactionId: 101, vout: 0 }, siblingMap))
    await refused(() => lookup({ table: 'outputs', transactionId: 101, txid: 'other-tx', vout: 0 }))
    same((await lookup({ table: 'outputs', transactionId: 101, txid: 'same-tx', vout: 0 }))?.key, 12)
    same(await lookup({ table: 'outputs', transactionId: 101, vout: 1 }, siblingMap), undefined)
    await storage.db!.delete('transactions', 33)
    await storage.db!.delete('transactions', 32)
    const lower = 'cd12'.repeat(16),
      mixed = 'cD12'.repeat(16)
    for (const [transactionId, txid] of [
      [61, lower],
      [62, mixed]
    ] as const)
      await storage.writeStagedStorageRow(
        'transactions',
        { ...dates, transactionId, userId: 1, txid, reference: 'spelling-' + transactionId },
        {},
        'add'
      )
    await storage.writeStagedStorageRow(
      'outputs',
      { ...dates, outputId: 63, transactionId: 62, userId: 1, vout: 0 },
      {},
      'add'
    )
    const caseMap = createSyncMap()
    caseMap.transaction.idMap[101] = 61
    const caseOutput = { table: 'outputs', transactionId: 101, txid: lower, vout: 0 } as const
    await refused(() => lookup(caseOutput, caseMap))
    same(await lookup({ ...caseOutput, vout: 1 }, caseMap), undefined)
    await storage.writeStagedStorageRow(
      'transactions',
      { ...dates, transactionId: 64, userId: 1, txid: lower.toUpperCase(), reference: 'spelling-64' },
      {},
      'add'
    )
    await refused(() => lookup({ ...caseOutput, vout: 1 }, caseMap))
    await storage.writeStagedStorageRow(
      'transactions',
      { ...dates, transactionId: 65, userId: 1, txid: 'Cd12'.repeat(16), reference: 'spelling-65' },
      {},
      'add'
    )
    await refused(() => lookup({ ...caseOutput, vout: 1 }, caseMap))
    for (const id of [61, 62, 64, 65]) await storage.db!.delete('transactions', id)
    await storage.db!.delete('outputs', 63)
    const reclaimId = 'ab12'.repeat(16)
    await storage.writeStagedStorageRow(
      'transactions',
      { ...dates, transactionId: 71, userId: 1, txid: reclaimId, reference: 'ordinary71' },
      {},
      'add'
    )
    await storage.writeStagedStorageRow(
      'transactions',
      {
        ...dates,
        transactionId: 72,
        userId: 1,
        txid: 'ef'.repeat(32),
        reference: 'reclaim72',
        noSendExpiryReclaimTxid: reclaimId.toUpperCase(),
        noSendExpiryState: 'reclaimed'
      },
      {},
      'add'
    )
    const firstMap = createSyncMap(),
      reclaimOwner = createSyncMap()
    firstMap.transaction.idMap[101] = 71
    reclaimOwner.transaction.idMap[101] = 72
    await storage.writeStagedStorageRow(
      'outputs',
      { ...dates, outputId: 73, transactionId: 72, userId: 1, txid: reclaimId.toUpperCase(), vout: 0 },
      {},
      'add'
    )
    await refused(() => lookup({ table: 'outputs', transactionId: 101, txid: reclaimId, vout: 0 }, firstMap))
    same(await lookup({ table: 'outputs', transactionId: 101, txid: reclaimId, vout: 1 }, firstMap), undefined)
    await storage.db!.delete('outputs', 73)
    await storage.writeStagedStorageRow(
      'outputs',
      { ...dates, outputId: 74, transactionId: 71, userId: 1, txid: reclaimId, vout: 0 },
      {},
      'add'
    )
    await refused(() =>
      lookup({ table: 'outputs', transactionId: 101, txid: reclaimId.toUpperCase(), vout: 0 }, reclaimOwner)
    )
    same(
      await lookup({ table: 'outputs', transactionId: 101, txid: reclaimId.toUpperCase(), vout: 1 }, reclaimOwner),
      undefined
    )
    await storage.db!.delete('outputs', 74)
    await storage.db!.delete('transactions', 71)
    await storage.db!.delete('transactions', 72)
    await storage.writeStagedStorageRow(
      'certificates',
      { ...dates, certificateId: 55, userId: 1, type: 'type-b', certifier: 'certifier', serialNumber: 'serial' },
      {},
      'add'
    )
    await refused(() => lookup({ table: 'certificates', certifier: 'certifier', serialNumber: 'serial' }))
    await storage.db!.delete('certificates', 55)
    const { wallet, journal: tx } = owner.operationalTransaction(['settings', ...storage.allStores], 'readonly')
    try {
      const selector: PackedIdbMergeIdentity = { table: 'outputs', transactionId: 101, vout: 0 },
        changingMap = createSyncMap()
      changingMap.transaction.idMap[101] = 11
      const pending = findPackedIdbMergeMetadata(storage, wallet, selector, 1, changingMap, 65536)
      // Caller mutations after invocation cannot change the captured source
      // relationships or output index used by the pending native view.
      Object.assign(selector, { transactionId: 999, vout: 9 })
      changingMap.transaction.idMap[101] = 21
      same((await pending)?.key, 12)
      same((await readPackedIdbCurrentMetadata(storage, wallet, 'output_tags_map', [13, 12], 1, 65536))?.key, [13, 12])
      same(await readPackedIdbCurrentMetadata(storage, wallet, 'output_tags_map', [13, 12], 2, 65536), undefined)
      await owner.sealOperationalEffects(wallet)
      await tx.done
    } catch (cause) {
      try {
        tx.abort()
      } catch {
        /* settled */
      }
      await tx.done.catch(() => undefined)
      throw cause
    }
    check()
  } finally {
    bytes.fill(0)
    try {
      await staged?.close()
      await storage.destroy()
    } finally {
      await deleteDB(storage.dbName)
    }
  }
}
