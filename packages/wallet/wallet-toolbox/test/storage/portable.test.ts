/* eslint-disable @typescript-eslint/triple-slash-reference */
/// <reference path="../../src/types/bsv-sdk-aesgcm.d.ts" />
/* eslint-enable @typescript-eslint/triple-slash-reference */

import { Utils } from '@bsv/sdk'
import { AESGCM } from '@bsv/sdk/primitives/AESGCM'
import { argon2id } from 'hash-wasm'
import {
  BRC38WalletData,
  decryptBRC39,
  encryptBRC39,
  exportBRC38,
  exportBRC38Json,
  exportBRC39,
  importBRC38,
  importBRC39,
  parseBRC38Json,
  verifyOne,
  verifyTruthy
} from '../../src/index.client'
import { StorageKnex } from '../../src/storage/StorageKnex'
import { createSyncMap } from '../../src/storage/schema/entities/EntityBase'
import { _tu, TestSetup1Wallet } from '../utils/TestUtilsWalletStorage'

const iso = '2026-01-02T03:04:05.006Z'
const remoteSyncStorageIdentityKey = 'remote-sync-storage-identity-key'
const remoteSyncStorageName = 'remote-sync-storage'

describe('BRC-38/39 portable wallet data', () => {
  jest.setTimeout(99999999)

  const destroyers: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (destroyers.length > 0) {
      await destroyers.pop()!()
    }
  })

  test('validates canonical BRC-38 shape, nulls, base64, JSON fields, and relationships', () => {
    const nullDoc = cloneDocument(minimalDocument())
    nullDoc.user.activeStorage = null as unknown as string
    expect(() => parseBRC38Json(JSON.stringify(nullDoc))).toThrow(/omit null values/)

    const badBase64 = cloneDocument(minimalDocument())
    badBase64.tables.transactions.push({
      created_at: iso,
      updated_at: iso,
      transactionId: 1,
      userId: 1,
      inputBEEF: 'abc'
    })
    expect(() => parseBRC38Json(JSON.stringify(badBase64))).toThrow(/padded base64/)

    const badJsonField = cloneDocument(minimalDocument())
    badJsonField.tables.syncStates.push({
      created_at: iso,
      updated_at: iso,
      syncStateId: 1,
      userId: 1,
      storageIdentityKey: 'storage',
      storageName: 'storage',
      syncMap: '{}'
    })
    expect(() => parseBRC38Json(JSON.stringify(badJsonField))).toThrow(/syncMap must be an object/)

    const badRelationship = cloneDocument(minimalDocument())
    badRelationship.tables.outputs.push({
      created_at: iso,
      updated_at: iso,
      outputId: 1,
      userId: 1,
      transactionId: 99
    })
    expect(() => parseBRC38Json(JSON.stringify(badRelationship))).toThrow(/output\.transactionId/)
  })

  test('exports BRC-38 canonical JSON with timestamps, base64 bytes, decoded JSON fields, and sorted arrays', async () => {
    const source = await createPortableSource('portable_export', '1'.repeat(64))
    const json = await exportBRC38Json(source.activeStorage, source.identityKey)
    const parsed = parseBRC38Json(json)

    expect(json.startsWith('{"brc":38,"exportedAt":"')).toBe(true)
    expect(json).not.toContain(':null')
    expect(json).not.toContain('monitor_events')
    expect(parsed.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(parsed.tables.transactions.map(row => row.transactionId)).toEqual(
      parsed.tables.transactions.map(row => row.transactionId).sort((a, b) => Number(a) - Number(b))
    )

    const txWithRaw = verifyTruthy(parsed.tables.transactions.find(row => row.rawTx != null))
    expect(txWithRaw.rawTx).toBe('AQID')
    expect(typeof parsed.tables.provenTxReqs[0].history).toBe('object')
    expect(parsed.tables.provenTxReqs[0].rawTx).toBe('BAUG')
    expect(parsed.tables.certificates.some(row => 'fields' in row)).toBe(false)
    expect(parsed.tables.syncStates.some(row => typeof row.syncMap === 'object')).toBe(true)
  })

  test('restores BRC-38 into empty SQLite storage while preserving semantic rows', async () => {
    const source = await createPortableSource('portable_restore_source', '2'.repeat(64))
    const document = await exportBRC38(source.activeStorage, source.identityKey)
    const target = await createEmptyStorage('portable_restore_target')
    const result = await importBRC38(target, document, { mode: 'restore' })
    const restored = await exportBRC38(target, source.identityKey)

    expect(result).toMatchObject({
      mode: 'restore',
      identityKey: source.identityKey,
      userId: document.user.userId
    })
    expect(restored.user).toEqual(document.user)
    expect(restored.tables).toEqual(document.tables)
    await expect(importBRC38(target, document, { mode: 'restore' })).rejects.toThrow(/empty target storage/)
  })

  test('canonical capture omits absent legacy JSON object fields without changing source history or array positions', async () => {
    const source = await createPortableSource('portable_nullable_history', '4'.repeat(64))
    const storage = source.activeStorage
    const original = await exportBRC38(storage, source.identityKey)
    const partial = { provenTxReqId: original.tables.provenTxReqs[0].provenTxReqId as number }
    const request = verifyOne(await storage.findProvenTxReqs({ partial }))
    const history = JSON.stringify({
      notes: [{ when: null, what: 'sent', optional: null, retained: false, zero: 0, text: '', ['__proto__']: 'own JSON property' }]
    })
    await storage.updateProvenTxReq(request.provenTxReqId, { history })
    const document = await exportBRC38(storage, source.identityKey)
    expect(document.tables.provenTxReqs[0].history).toEqual({
      notes: [{ what: 'sent', retained: false, zero: 0, text: '', ['__proto__']: 'own JSON property' }]
    })
    expect(verifyOne(await storage.findProvenTxReqs({ partial })).history).toBe(history)
    expect(parseBRC38Json(await exportBRC38Json(storage, source.identityKey)).tables.provenTxReqs[0].history)
      .toEqual(document.tables.provenTxReqs[0].history)
  })

  test('canonical capture refuses null required history fields instead of hiding them', async () => {
    const source = await createPortableSource('portable_null_required', '6'.repeat(64))
    const original = await exportBRC38(source.activeStorage, source.identityKey)
    const provenTxReqId = original.tables.provenTxReqs[0].provenTxReqId as number
    await source.activeStorage.updateProvenTxReq(provenTxReqId, { history: '{"notes":[{"what":null}]}' })
    await expect(exportBRC38(source.activeStorage, source.identityKey)).rejects.toThrow('must not contain null')
  })

  test.each(['labels', 'tags'])('capture refuses inconsistent %s relationships instead of omitting owned map rows', async kind => {
    const source = await createPortableSource(`portable_inconsistent_${kind}`, '8'.repeat(64))
    const setup = source.setup!
    if (kind === 'labels') {
      await _tu.insertTestTxLabelMap(source.activeStorage, setup.u2tx1, setup.u1label1)
      await expect(exportBRC38(source.activeStorage, source.identityKey)).rejects.toThrow('txLabelMap.transactionId')
      expect(await source.activeStorage.findTxLabelMaps({ partial: {
        transactionId: setup.u2tx1.transactionId, txLabelId: setup.u1label1.txLabelId
      } })).toHaveLength(1)
    } else {
      await _tu.insertTestOutputTagMap(source.activeStorage, setup.u2tx1o0, setup.u1tag1)
      await expect(exportBRC38(source.activeStorage, source.identityKey)).rejects.toThrow('outputTagMap.outputId')
      expect(await source.activeStorage.findOutputTagMaps({ partial: {
        outputId: setup.u2tx1o0.outputId, outputTagId: setup.u1tag1.outputTagId
      } })).toHaveLength(1)
    }
  })

  test('legacy optional sync/error fields normalize while checkpoint counts and ID mappings remain authoritative', async () => {
    const source = await createPortableSource('portable_nullable_checkpoint', '7'.repeat(64))
    const storage = source.activeStorage
    const original = await exportBRC38(storage, source.identityKey)
    const originalState = verifyTruthy(original.tables.syncStates.find(row => row.storageIdentityKey === remoteSyncStorageIdentityKey))
    const partial = { syncStateId: originalState.syncStateId as number }
    const state = verifyOne(await storage.findSyncStates({ partial }))
    const map = JSON.parse(state.syncMap)
    map.transaction.maxUpdated_at = null
    const syncMap = JSON.stringify(map)
    const errorLocal = '{"code":"retry","description":"synthetic checkpoint","stack":null}'
    await storage.updateSyncState(state.syncStateId, { syncMap, errorLocal })
    const captured = await exportBRC38(storage, source.identityKey)
    const row = verifyTruthy(captured.tables.syncStates.find(row => row.syncStateId === state.syncStateId))
    expect(row.errorLocal).toEqual({ code: 'retry', description: 'synthetic checkpoint' })
    delete map.transaction.maxUpdated_at
    expect(row.syncMap).toEqual(map)
    expect(verifyOne(await storage.findSyncStates({ partial })).syncMap).toBe(syncMap)
    map.transaction.idMap['999'] = null
    await storage.updateSyncState(state.syncStateId, { syncMap: JSON.stringify(map) })
    await expect(exportBRC38(storage, source.identityKey)).rejects.toThrow('must not contain null')
  })

  test('canonical capture rejects a null array entry instead of silently dropping it', async () => {
    const source = await createPortableSource('portable_null_array', '5'.repeat(64))
    const original = await exportBRC38(source.activeStorage, source.identityKey)
    const partial = { provenTxReqId: original.tables.provenTxReqs[0].provenTxReqId as number }
    const request = verifyOne(await source.activeStorage.findProvenTxReqs({ partial }))
    const history = '{"notes":[{"what":"before"},null,{"what":"after"}]}'
    await source.activeStorage.updateProvenTxReq(request.provenTxReqId, { history })
    await expect(exportBRC38(source.activeStorage, source.identityKey)).rejects.toThrow('must not contain null')
    expect(verifyOne(await source.activeStorage.findProvenTxReqs({ partial })).history).toBe(history)
  })

  test('normalizes an exact legacy managed-change default during BRC-38 restore', async () => {
    const document = minimalDocument()
    document.tables.outputBaskets.push(
      {
        created_at: iso,
        updated_at: iso,
        basketId: 1,
        userId: document.user.userId,
        name: 'default',
        numberOfDesiredUTXOs: 144,
        minimumDesiredUTXOValue: 32,
        isDeleted: false
      },
      {
        created_at: iso,
        updated_at: iso,
        basketId: 2,
        userId: document.user.userId,
        name: 'custom legacy-shaped basket',
        numberOfDesiredUTXOs: 144,
        minimumDesiredUTXOValue: 32,
        isDeleted: false
      }
    )
    const target = await createEmptyStorage('portable_restore_managed_change')

    await importBRC38(target, document, { mode: 'restore' })

    const baskets = await target.findOutputBaskets({ partial: { userId: document.user.userId as number } })
    expect(baskets.find(basket => basket.name === 'default')?.minimumDesiredUTXOValue).toBe(5_000)
    expect(baskets.find(basket => basket.name === 'custom legacy-shaped basket')?.minimumDesiredUTXOValue).toBe(32)
  })

  test('merges BRC-38 into non-empty SQLite storage with ID and sync-map remapping', async () => {
    const rootKeyHex = '3'.repeat(64)
    const source = await createPortableSource('portable_merge_source', rootKeyHex)
    const document = await exportBRC38(source.activeStorage, source.identityKey)
    const target = await createPortableSource('portable_merge_target', rootKeyHex)
    const targetUserBefore = verifyTruthy(await target.activeStorage.findUserByIdentityKey(source.identityKey))

    const result = await importBRC38(target.activeStorage, document, { mode: 'merge' })
    const targetUserAfter = verifyTruthy(await target.activeStorage.findUserByIdentityKey(source.identityKey))
    const importSyncState = verifyOne(
      await target.activeStorage.findSyncStates({
        partial: {
          userId: targetUserAfter.userId,
          storageIdentityKey: document.sourceStorage.storageIdentityKey as string,
          storageName: document.sourceStorage.storageName as string
        }
      })
    )
    const importMap = JSON.parse(importSyncState.syncMap)
    const sourceTransactionId = document.tables.transactions[0].transactionId as number
    const targetTransactionId = importMap.transaction.idMap[sourceTransactionId]
    const sourceOutput = verifyTruthy(document.tables.outputs.find(row => row.transactionId === sourceTransactionId))
    const targetOutputId = importMap.output.idMap[sourceOutput.outputId as number]
    const targetOutput = verifyOne(await target.activeStorage.findOutputs({ partial: { outputId: targetOutputId } }))
    const sourceLabelMap = verifyTruthy(
      document.tables.txLabelMaps.find(row => row.transactionId === sourceTransactionId)
    )
    const targetLabelId = importMap.txLabel.idMap[sourceLabelMap.txLabelId as number]
    const targetLabelMap = verifyOne(
      await target.activeStorage.findTxLabelMaps({
        partial: { transactionId: targetTransactionId, txLabelId: targetLabelId }
      })
    )
    const sourceTagMap = verifyTruthy(document.tables.outputTagMaps.find(row => row.outputId === sourceOutput.outputId))
    const targetTagId = importMap.outputTag.idMap[sourceTagMap.outputTagId as number]
    const targetTagMap = verifyOne(
      await target.activeStorage.findOutputTagMaps({
        partial: { outputId: targetOutputId, outputTagId: targetTagId }
      })
    )
    const sourceCommission = verifyTruthy(
      document.tables.commissions.find(row => row.transactionId === sourceTransactionId)
    )
    const targetCommissionId = importMap.commission.idMap[sourceCommission.commissionId as number]
    const targetCommission = verifyOne(
      await target.activeStorage.findCommissions({ partial: { commissionId: targetCommissionId } })
    )
    const sourceCertificate = document.tables.certificates[0]
    const targetCertificateId = importMap.certificate.idMap[sourceCertificate.certificateId as number]
    const targetCertificate = verifyOne(
      await target.activeStorage.findCertificates({ partial: { certificateId: targetCertificateId } })
    )
    const sourceProvenTxReq = document.tables.provenTxReqs[0]
    const targetProvenTxReqId = importMap.provenTxReq.idMap[sourceProvenTxReq.provenTxReqId as number]
    const targetProvenTxReq = verifyOne(
      await target.activeStorage.findProvenTxReqs({ partial: { provenTxReqId: targetProvenTxReqId } })
    )
    const sourceRemoteSyncTransaction = verifyTruthy(
      document.tables.transactions.find(row => row.provenTxId === sourceProvenTxReq.provenTxId)
    )
    const targetRemoteSyncTransactionId =
      importMap.transaction.idMap[sourceRemoteSyncTransaction.transactionId as number]
    const importedRemoteSyncState = verifyOne(
      await target.activeStorage.findSyncStates({
        partial: {
          userId: targetUserAfter.userId,
          storageIdentityKey: remoteSyncStorageIdentityKey,
          storageName: remoteSyncStorageName
        }
      })
    )
    const importedRemoteSyncMap = JSON.parse(importedRemoteSyncState.syncMap)

    expect(result.inserts).toBeGreaterThan(0)
    expect(targetUserAfter.activeStorage).toBe(targetUserBefore.activeStorage)
    expect(targetTransactionId).toBeGreaterThan(0)
    expect(targetTransactionId).not.toBe(sourceTransactionId)
    expect(targetOutput.transactionId).toBe(targetTransactionId)
    expect(targetOutput.basketId).toBe(importMap.outputBasket.idMap[sourceOutput.basketId as number])
    expect(targetLabelMap.isDeleted).toBe(sourceLabelMap.isDeleted)
    expect(targetTagMap.isDeleted).toBe(sourceTagMap.isDeleted)
    expect(targetCommission.transactionId).toBe(targetTransactionId)
    expect(targetCertificate.serialNumber).toBe(sourceCertificate.serialNumber)
    expect(targetProvenTxReq.provenTxId).toBe(importMap.provenTx.idMap[sourceProvenTxReq.provenTxId as number])
    expect(importedRemoteSyncMap.transaction.idMap[777]).toBe(targetRemoteSyncTransactionId)
    expect(importedRemoteSyncMap.output.idMap[778]).toBe(targetOutputId)
  })

  test('rolls back a BRC-38 merge if a later output contradicts its parent transaction', async () => {
    const key = '4'.repeat(64)
    const source = await createPortableSource('portable_conflict_source', key)
    const target = await createPortableSource('portable_conflict_target', key)
    const document = await exportBRC38(source.activeStorage, source.identityKey)
    const output = verifyTruthy(document.tables.outputs[1])
    const other = verifyTruthy(document.tables.transactions.find(row => row.transactionId !== output.transactionId))
    expect(other.txid).toBeDefined()
    expect(other.txid).not.toBe(output.txid)
    output.txid = other.txid

    // Establish the import checkpoint before comparing every persisted row.
    const storage = target.activeStorage
    await storage.findOrInsertSyncStateAuth(
      { identityKey: target.identityKey, userId: verifyTruthy(target.setup?.u1).userId },
      document.sourceStorage.storageIdentityKey as string,
      document.sourceStorage.storageName as string
    )
    const before = await exportBRC38(storage, target.identityKey)
    await expect(importBRC38(storage, document, { mode: 'merge' })).rejects.toThrow(/outpoint belongs to another/)
    const after = await exportBRC38(storage, target.identityKey)
    expect(after.user).toEqual(before.user)
    expect(after.tables).toEqual(before.tables)
  })

  test('encrypts and decrypts BRC-39 with the expected header and normalized password', async () => {
    const document = minimalDocument()
    const bytes = await encryptBRC39(document, 'Cafe\u0301')
    const decoded = await decryptBRC39(bytes, 'Caf\u00e9')

    expect(bytes.slice(0, 4)).toEqual([0x57, 0x44, 0x41, 0x54])
    expect(bytes[4]).toBe(1)
    expect(bytes[5]).toBe(1)
    expect(bytes[6]).toBe(38)
    expect(bytes[7]).toBe(1)
    expect(bytes[8]).toBe(0)
    expect(bytes[9]).toBe(32)
    expect(bytes[10]).toBe(32)
    expect(readUInt32BE(bytes, 11)).toBe(7)
    expect(readUInt32BE(bytes, 15)).toBe(131072)
    expect(bytes[19]).toBe(1)
    expect(bytes[20]).toBe(32)
    expect(bytes.slice(21, 33)).toEqual(Array.from({ length: 12 }).fill(0))
    expect(decoded).toEqual(document)
  })

  test('rejects invalid BRC-39 passwords, headers, parameters, tags, and plaintext', async () => {
    const document = minimalDocument()
    const bytes = await encryptBRC39(document, 'password')

    await expect(encryptBRC39(document, 'password', { iterations: 1 })).rejects.toThrow(/canonical default/)
    await expect(encryptBRC39(document, 'password', { memoryKiB: 64 })).rejects.toThrow(/canonical default/)
    await expect(decryptBRC39(bytes, 'wrong-password')).rejects.toThrow(/authentication failed/)
    await expect(decryptBRC39(withByte(bytes, 0, 0), 'password')).rejects.toThrow(/bad magic/)
    await expect(decryptBRC39(withByte(bytes, 4, 2), 'password')).rejects.toThrow(/format version/)
    await expect(decryptBRC39(withByte(bytes, 5, 2), 'password')).rejects.toThrow(/protector type/)
    await expect(decryptBRC39(withByte(bytes, 6, 39), 'password')).rejects.toThrow(/inner format/)
    await expect(decryptBRC39(withByte(bytes, 7, 2), 'password')).rejects.toThrow(/KDF type/)
    await expect(decryptBRC39(withByte(bytes, 8, 1), 'password')).rejects.toThrow(/flags/)
    await expect(decryptBRC39(withByte(bytes, 21, 1), 'password')).rejects.toThrow(/reserved/)
    await expect(decryptBRC39(withByte(bytes, 9, 0), 'password')).rejects.toThrow(/salt length/)
    await expect(decryptBRC39(withBytes(bytes, 11, [0, 0, 0, 0]), 'password')).rejects.toThrow(/iterations/)
    await expect(decryptBRC39(withByte(bytes, 20, 31), 'password')).rejects.toThrow(/hashLength/)
    await expect(
      decryptBRC39(withByte(bytes, bytes.length - 1, bytes[bytes.length - 1] ^ 1), 'password')
    ).rejects.toThrow(/authentication failed/)

    const nonBRC38 = await makeBRC39File('{"brc":37}', 'password')
    await expect(decryptBRC39(nonBRC38, 'password')).rejects.toThrow(/brc must equal 38/)
  })

  test('parseBRC38Json rejects malformed JSON', () => {
    expect(() => parseBRC38Json('{not-json')).toThrow(/Invalid BRC-38 JSON/)
  })

  test('importBRC38 rejects chain mismatch and unsupported mode', async () => {
    const source = await createPortableSource('portable_chain_source', '4'.repeat(64))
    const document = await exportBRC38(source.activeStorage, source.identityKey)
    const target = await createEmptyStorage('portable_chain_target')

    const wrongChain = cloneDocument(document)
    wrongChain.sourceStorage.chain = 'main'
    await expect(importBRC38(target, wrongChain, { mode: 'restore' })).rejects.toThrow(/chain mismatch/)

    await expect(importBRC38(target, document, { mode: 'bogus' as unknown as 'restore' })).rejects.toThrow(
      /Unsupported BRC-38 import mode/
    )
  })

  test('exportBRC39 + importBRC39 round-trip preserves user state', async () => {
    const source = await createPortableSource('portable_brc39_source', '5'.repeat(64))
    const original = await exportBRC38(source.activeStorage, source.identityKey)
    const bytes = await exportBRC39(source.activeStorage, source.identityKey, 'round-trip-pw')
    const target = await createEmptyStorage('portable_brc39_target')
    const result = await importBRC39(target, bytes, 'round-trip-pw', { mode: 'restore' })
    const restored = await exportBRC38(target, source.identityKey)

    expect(result).toMatchObject({
      mode: 'restore',
      identityKey: source.identityKey,
      userId: original.user.userId
    })
    expect(restored.user).toEqual(original.user)
    expect(restored.tables).toEqual(original.tables)
  })

  test('validates output.spentBy and provenTxReq.txid relationships', () => {
    const spentByDangling = cloneDocument(minimalDocument())
    spentByDangling.tables.transactions.push({
      created_at: iso,
      updated_at: iso,
      transactionId: 1,
      userId: 1
    })
    spentByDangling.tables.outputs.push({
      created_at: iso,
      updated_at: iso,
      outputId: 1,
      userId: 1,
      transactionId: 1,
      spentBy: 99
    })
    expect(() => parseBRC38Json(JSON.stringify(spentByDangling))).toThrow(/output\.spentBy/)

    const provenTxReqDangling = cloneDocument(minimalDocument())
    provenTxReqDangling.tables.provenTxReqs.push({
      created_at: iso,
      updated_at: iso,
      provenTxReqId: 1,
      txid: 'txid-without-matching-transaction'
    })
    expect(() => parseBRC38Json(JSON.stringify(provenTxReqDangling))).toThrow(/provenTxReq\.txid/)
  })

  async function createPortableSource(databaseName: string, rootKeyHex: string): Promise<TestSetup1Wallet> {
    const ctx = await _tu.createSQLiteTestSetup1Wallet({
      databaseName,
      chain: 'test',
      rootKeyHex
    })
    destroyers.push(async () => {
      await ctx.storage.destroy()
    })

    const storage = ctx.activeStorage
    const { u1: user, u1tx1, u1tx1o0, u1tx1o1 } = verifyTruthy(ctx.setup)
    // The generic fixture assigns unrelated random IDs to the parent and its outputs.
    // A portable wallet must describe the same transaction on both sides of each outpoint.
    for (const output of [u1tx1o0, u1tx1o1]) {
      await storage.updateOutput(output.outputId, { txid: u1tx1.txid })
    }
    const proven = await _tu.insertTestProvenTx(storage)
    const { tx } = await _tu.insertTestTransaction(storage, user, false, {
      txid: proven.txid,
      provenTxId: proven.provenTxId
    })
    const req = await _tu.insertTestProvenTxReq(storage, proven.txid, proven.provenTxId)
    const remoteSyncState = await _tu.insertTestSyncState(storage, user)
    const remoteSyncMap = createSyncMap()
    remoteSyncMap.transaction.idMap[777] = tx.transactionId
    remoteSyncMap.output.idMap[778] = ctx.setup!.u1tx1o0.outputId
    remoteSyncMap.outputBasket.idMap[779] = ctx.setup!.u1basket1.basketId
    remoteSyncMap.txLabel.idMap[780] = ctx.setup!.u1label1.txLabelId
    remoteSyncMap.outputTag.idMap[781] = ctx.setup!.u1tag1.outputTagId
    remoteSyncMap.certificate.idMap[782] = ctx.setup!.u1cert1.certificateId
    remoteSyncMap.commission.idMap[783] = ctx.setup!.u1comm1.commissionId
    remoteSyncMap.provenTx.idMap[784] = proven.provenTxId
    remoteSyncMap.provenTxReq.idMap[785] = req.provenTxReqId
    await storage.updateSyncState(remoteSyncState.syncStateId, {
      storageIdentityKey: remoteSyncStorageIdentityKey,
      storageName: remoteSyncStorageName,
      syncMap: JSON.stringify(remoteSyncMap)
    })
    return ctx
  }

  async function createEmptyStorage(databaseName: string): Promise<StorageKnex> {
    const localSQLiteFile = await _tu.newTmpFile(`${databaseName}.sqlite`, false, false, false)
    const storage = new StorageKnex({
      ...StorageKnex.defaultOptions(),
      chain: 'test',
      knex: _tu.createLocalSQLite(localSQLiteFile)
    })
    destroyers.push(async () => {
      await storage.destroy()
    })
    await storage.dropAllData()
    await storage.migrate(databaseName, '1'.repeat(64))
    await storage.makeAvailable()
    return storage
  }
})

function minimalDocument(): BRC38WalletData {
  return {
    brc: 38,
    title: 'User Wallet Data Format',
    formatVersion: 1,
    exportedAt: iso,
    sourceStorage: {
      created_at: iso,
      updated_at: iso,
      storageIdentityKey: 'source-storage',
      storageName: 'source-storage',
      chain: 'test'
    },
    user: {
      created_at: iso,
      updated_at: iso,
      userId: 1,
      identityKey: 'identity-key',
      activeStorage: 'source-storage'
    },
    tables: {
      provenTxs: [],
      provenTxReqs: [],
      outputBaskets: [],
      transactions: [],
      commissions: [],
      outputs: [],
      outputTags: [],
      outputTagMaps: [],
      txLabels: [],
      txLabelMaps: [],
      certificates: [],
      certificateFields: [],
      syncStates: []
    }
  }
}

function cloneDocument(document: BRC38WalletData): BRC38WalletData {
  return JSON.parse(JSON.stringify(document)) as BRC38WalletData
}

function withByte(bytes: number[], offset: number, value: number): number[] {
  const copy = bytes.slice()
  copy[offset] = value
  return copy
}

function withBytes(bytes: number[], offset: number, values: number[]): number[] {
  const copy = bytes.slice()
  copy.splice(offset, values.length, ...values)
  return copy
}

function readUInt32BE(bytes: number[], offset: number): number {
  return ((bytes[offset] << 24) >>> 0) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]
}

async function makeBRC39File(plaintext: string, password: string): Promise<number[]> {
  const iterations = 1
  const memoryKiB = 64
  const parallelism = 1
  const salt = new Uint8Array(32).fill(7)
  const nonce = new Uint8Array(32).fill(9)
  const key = new Uint8Array(
    await argon2id({
      password: new Uint8Array(Utils.toArray(password.normalize('NFC'), 'utf8')),
      salt,
      iterations,
      memorySize: memoryKiB,
      parallelism,
      hashLength: 32,
      outputType: 'binary'
    })
  )
  const encrypted = AESGCM(new Uint8Array(Utils.toArray(plaintext, 'utf8')), nonce, key)
  const header = new Uint8Array(97)
  header.set([0x57, 0x44, 0x41, 0x54], 0)
  header[4] = 1
  header[5] = 1
  header[6] = 38
  header[7] = 1
  header[9] = 32
  header[10] = 32
  writeUInt32BE(header, 11, iterations)
  writeUInt32BE(header, 15, memoryKiB)
  header[19] = parallelism
  header[20] = 32
  header.set(salt, 33)
  header.set(nonce, 65)
  return Array.from(concatBytes(header, encrypted.result, encrypted.authenticationTag))
}

function writeUInt32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff
  target[offset + 1] = (value >>> 16) & 0xff
  target[offset + 2] = (value >>> 8) & 0xff
  target[offset + 3] = value & 0xff
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, bytes) => sum + bytes.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const bytes of arrays) {
    out.set(bytes, offset)
    offset += bytes.length
  }
  return out
}
