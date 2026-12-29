import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { PrivateKey } from '@bsv/sdk'
import { StorageIdb } from '../StorageIdb'
import { StorageProvider } from '../StorageProvider'
import { WalletStorageManager } from '../WalletStorageManager'
import type { SyncSessionProgress } from './syncSession'
import { StorageAccessQueueLimitError } from './StorageAccessQueueLimitError'

const stores: StorageIdb[] = []
const identityKey = PrivateKey.fromRandom().toPublicKey().toString()

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => {
    resolve = done
  })
  return { promise, resolve }
}

test('request admission is bounded before an unresolved availability call can accumulate more manager work', async () => {
  const { manager } = await fixture(0),
    gate = deferred(),
    original = manager.makeAvailable.bind(manager)
  const availability = jest.spyOn(manager, 'makeAvailable').mockImplementation(async () => {
    await gate.promise
    return await original()
  })
  const requests = Array.from({ length: 1032 }, () => manager.runAsReader(async () => 'admitted'))
  // Observe every original rejection immediately; no source operation has begun.
  const completion = Promise.allSettled(requests)
  try {
    await expect(manager.runAsReader(async () => 'overflow')).rejects.toBeInstanceOf(StorageAccessQueueLimitError)
    expect(availability).toHaveBeenCalledTimes(1032)
  } finally {
    gate.resolve()
  }
  const results = await completion
  expect(results.some(value => value.status === 'fulfilled')).toBe(true)
  for (const value of results) {
    if (value.status === 'fulfilled') expect(value.value).toBe('admitted')
    else expect(value.reason).toBeInstanceOf(StorageAccessQueueLimitError)
  }
  availability.mockRestore()
  expect(await manager.runAsReader(async () => 'reused')).toBe('reused')
})

async function makeStorage(dbName?: string): Promise<StorageIdb> {
  const storage = new StorageIdb(StorageProvider.createStorageBaseOptions('test'))
  storage.dbName = dbName ?? `sync-session-${randomUUID()}`
  stores.push(storage)
  await storage.migrate('sync session fixture', PrivateKey.fromRandom().toPublicKey().toString())
  await storage.makeAvailable()
  return storage
}

async function fixture(rows = 25) {
  const reader = await makeStorage()
  const writer = await makeStorage()
  const { user } = await reader.findOrInsertUser(identityKey)
  for (let i = 0; i < rows; i++) await reader.findOrInsertTxLabel(user.userId, `source label ${i}`)
  const manager = new WalletStorageManager(identityKey, writer)
  await manager.makeAvailable()
  return { reader, writer, manager }
}

afterEach(async () => {
  jest.restoreAllMocks()
  for (const storage of stores) await storage.destroy()
  for (const storage of stores.splice(0)) await storage.dropAllData()
})

test('foreground reads and writes complete while source I/O waits, with bounded pages and durable progress', async () => {
  const { reader, writer, manager } = await fixture()
  const entered = deferred()
  const release = deferred()
  const read = reader.getSyncChunk.bind(reader)
  const reads = jest.spyOn(reader, 'getSyncChunk').mockImplementationOnce(async args => {
    const chunk = await read(args)
    entered.resolve()
    await release.promise
    return chunk
  })
  const events: SyncSessionProgress[] = []
  const sync = manager.syncFromReaderResumable(identityKey, reader, {
    maxItems: 3,
    maxRoughSize: 4096,
    onProgress: event => events.push(event)
  })
  await entered.promise
  try {
    const userId = await manager.getUserId()
    await manager.runAsWriter(async () => {
      await writer.findOrInsertTxLabel(userId, 'foreground write')
    })
    expect(await manager.runAsReader(async () => await writer.countTxLabels({ partial: { userId } }))).toBe(1)
  } finally {
    release.resolve()
  }
  const result = await sync
  expect(result).toMatchObject({ status: 'completed', mode: 'paged' })
  expect(result.pages).toBeGreaterThan(8)
  expect(reads.mock.calls.every(([args]) => args.maxItems <= 3 && args.maxRoughSize <= 4096)).toBe(true)
  expect(events.filter(event => event.state === 'committed')).toHaveLength(result.pages)
  expect(events.every(event => event.mode === 'paged')).toBe(true)
  expect(await writer.countTxLabels({ partial: {} })).toBe(26)
  expect((await manager.syncFromReaderResumable(identityKey, reader)).inserts).toBe(0)
})

test.each(['earlier timestamp', 'missing timestamp', 'foreign state', 'partial reset'])(
  'rejects a terminal %s reply and resumes from the actual durable checkpoint',
  async invalid => {
    const { reader, writer, manager } = await fixture(3)
    await manager.syncFromReaderResumable(identityKey, reader, { maxItems: 2 })
    const prepare = writer.prepareSyncChunk.bind(writer)
    let terminalReplies = 0
    const events: SyncSessionProgress[] = []
    const altered = jest.spyOn(writer, 'prepareSyncChunk').mockImplementation(async (args, chunk) => {
      const apply = await prepare(args, chunk)
      return async () => {
        const result = await apply()
        if (result.done) {
          terminalReplies++
          const checkpoint = result.nextCheckpoint!
          expect(args.since).toBeDefined()
          expect(checkpoint.since).toEqual(args.since)
          if (invalid === 'earlier timestamp') checkpoint.since = new Date(args.since!.getTime() - 1)
          if (invalid === 'missing timestamp') checkpoint.since = undefined
          if (invalid === 'foreign state') checkpoint.syncStateId++
          if (invalid === 'partial reset') checkpoint.offsets[0].offset = 1
        }
        return result
      }
    })
    await expect(
      manager.syncFromReaderResumable(identityKey, reader, {
        maxItems: 2,
        onProgress: event => events.push(event)
      })
    ).rejects.toThrow('Invalid sync checkpoint')
    expect(terminalReplies).toBe(1)
    expect(events.some(event => event.state === 'completed')).toBe(false)
    altered.mockRestore()
    const settings = reader.getSettings()
    const durable = await writer.getSyncCheckpoint({ identityKey }, settings.storageIdentityKey, settings.storageName)
    expect(durable.since).toBeDefined()
    expect(durable.offsets.every(entry => entry.offset === 0)).toBe(true)
    await expect(manager.syncFromReaderResumable(identityKey, reader, { maxItems: 2 })).resolves.toMatchObject({
      status: 'completed',
      inserts: 0,
      updates: 0,
      checkpoint: durable
    })
    expect(await writer.countTxLabels({ partial: {} })).toBe(3)
  }
)

test('cancellation during a read discards the late page without starting a write', async () => {
  const { reader, writer, manager } = await fixture()
  const entered = deferred()
  const release = deferred()
  const read = reader.getSyncChunk.bind(reader)
  jest.spyOn(reader, 'getSyncChunk').mockImplementationOnce(async args => {
    const chunk = await read(args)
    entered.resolve()
    await release.promise
    return chunk
  })
  const process = jest.spyOn(writer, 'prepareSyncChunk')
  const controller = new AbortController()
  const sync = manager.syncFromReaderResumable(identityKey, reader, { signal: controller.signal })
  await entered.promise
  controller.abort()
  release.resolve()
  expect(await sync).toMatchObject({ status: 'cancelled', pages: 0, inserts: 0 })
  expect(process).not.toHaveBeenCalled()
  expect(await writer.countTxLabels({ partial: {} })).toBe(0)
})

test('cancellation waits for a committed page acknowledgement and a reopened manager resumes it', async () => {
  const { reader, writer, manager } = await fixture()
  const entered = deferred()
  const release = deferred()
  const prepare = writer.prepareSyncChunk.bind(writer)
  const spy = jest.spyOn(writer, 'prepareSyncChunk').mockImplementationOnce(async (args, chunk) => {
    const commit = await prepare(args, chunk)
    return async () => {
      const result = await commit()
      entered.resolve()
      await release.promise
      return result
    }
  })
  const controller = new AbortController()
  const states: string[] = []
  let settled = false
  const sync = manager
    .syncFromReaderResumable(identityKey, reader, {
      maxItems: 3,
      signal: controller.signal,
      onProgress: event => states.push(event.state)
    })
    .then(result => {
      settled = true
      return result
    })
  await entered.promise
  controller.abort()
  await Promise.resolve()
  expect(settled).toBe(false)
  release.resolve()
  const stopped = await sync
  expect(stopped).toMatchObject({ status: 'cancelled', pages: 1 })
  expect(stopped.checkpoint?.offsets.some(entry => entry.offset > 0)).toBe(true)
  expect(states.slice(-3)).toEqual(['committed', 'cancelling', 'cancelled'])
  spy.mockRestore()
  await writer.destroy()
  const reopened = await makeStorage(writer.dbName)
  const resumed = new WalletStorageManager(identityKey, reopened)
  expect(await resumed.syncFromReaderResumable(identityKey, reader, { maxItems: 3 })).toMatchObject({
    status: 'completed'
  })
  expect(await reopened.countTxLabels({ partial: {} })).toBe(25)
  expect(await resumed.syncFromReaderResumable(identityKey, reader)).toMatchObject({ inserts: 0, updates: 0 })
})

test('a lost acknowledgement is not retried; restart loads the committed destination checkpoint', async () => {
  const { reader, writer, manager } = await fixture()
  const prepare = writer.prepareSyncChunk.bind(writer)
  const lost = new Error('lost acknowledgement after commit')
  const spy = jest.spyOn(writer, 'prepareSyncChunk').mockImplementationOnce(async (args, chunk) => {
    const commit = await prepare(args, chunk)
    return async () => {
      await commit()
      throw lost
    }
  })
  await expect(manager.syncFromReaderResumable(identityKey, reader, { maxItems: 3 })).rejects.toBe(lost)
  expect(spy).toHaveBeenCalledTimes(1)
  spy.mockRestore()
  const resumed = new WalletStorageManager(identityKey, writer)
  await resumed.syncFromReaderResumable(identityKey, reader, { maxItems: 3 })
  expect(await writer.countTxLabels({ partial: {} })).toBe(25)
})

test('primary replacement fences a late source reply before it mutates the old writer', async () => {
  const { reader, writer } = await fixture()
  const replacement = await makeStorage()
  const manager = new WalletStorageManager(identityKey, writer, [replacement])
  await manager.makeAvailable()
  await manager.setActive(writer.getSettings().storageIdentityKey)
  const entered = deferred()
  const release = deferred()
  const read = reader.getSyncChunk.bind(reader)
  jest.spyOn(reader, 'getSyncChunk').mockImplementationOnce(async args => {
    const chunk = await read(args)
    entered.resolve()
    await release.promise
    return chunk
  })
  const prepare = writer.prepareSyncChunk.bind(writer)
  const process = jest.fn()
  jest.spyOn(writer, 'prepareSyncChunk').mockImplementation(async (args, chunk) => {
    const commit = await prepare(args, chunk)
    return async () => {
      process()
      return await commit()
    }
  })
  const sync = manager.syncFromReaderResumable(identityKey, reader)
  const rejected = expect(sync).rejects.toThrow('destination generation changed')
  await entered.promise
  try {
    await manager.setActive(replacement.getSettings().storageIdentityKey)
  } finally {
    release.resolve()
  }
  await rejected
  expect(process).not.toHaveBeenCalled()
  expect(await writer.countTxLabels({ partial: {} })).toBe(0)
  expect(await replacement.countTxLabels({ partial: {} })).toBe(0)
})

test('concurrent sessions cannot commit the same checkpoint twice', async () => {
  const { reader, writer, manager } = await fixture()
  const entered = deferred()
  const release = deferred()
  const read = reader.getSyncChunk.bind(reader)
  let reads = 0
  jest.spyOn(reader, 'getSyncChunk').mockImplementation(async args => {
    const chunk = await read(args)
    if (++reads <= 2) {
      if (reads === 2) entered.resolve()
      await release.promise
    }
    return chunk
  })
  const copies = Promise.allSettled([
    manager.syncFromReaderResumable(identityKey, reader, { maxItems: 3 }),
    manager.syncFromReaderResumable(identityKey, reader, { maxItems: 3 })
  ])
  await entered.promise
  release.resolve()
  const outcomes = await copies
  expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  const failure = outcomes.find(result => result.status === 'rejected') as PromiseRejectedResult
  expect(failure.reason.message).toContain('checkpoint changed')
  expect(await writer.countTxLabels({ partial: {} })).toBe(25)
})

test('legacy destination capabilities retain exclusive execution and checkpoint fallback', async () => {
  const { reader, writer } = await fixture()
  jest.spyOn(writer, 'getCapabilities').mockResolvedValue({})
  jest.spyOn(writer, 'getSyncCheckpoint').mockResolvedValue(undefined as never)
  const process = writer.processSyncChunk.bind(writer)
  jest.spyOn(writer, 'processSyncChunk').mockImplementation(async (args, chunk) => {
    const { nextCheckpoint: _, ...result } = await process({ ...args, includeNextCheckpoint: false }, chunk)
    return result
  })
  const manager = new WalletStorageManager(identityKey, writer)
  const entered = deferred()
  const release = deferred()
  const read = reader.getSyncChunk.bind(reader)
  jest.spyOn(reader, 'getSyncChunk').mockImplementationOnce(async args => {
    entered.resolve()
    await release.promise
    return await read(args)
  })
  const sync = manager.syncFromReaderResumable(identityKey, reader, { maxItems: 4 })
  await entered.promise
  let foreground = false
  const queued = manager.runAsReader(async () => {
    foreground = true
  })
  await Promise.resolve()
  expect(foreground).toBe(false)
  release.resolve()
  expect(await sync).toMatchObject({ status: 'completed', mode: 'exclusive' })
  await queued
  expect(foreground).toBe(true)
  expect(await writer.countTxLabels({ partial: {} })).toBe(25)
})

test('progress observers cannot corrupt checkpoint state and unfinished zero-progress pages terminate', async () => {
  const { reader, writer, manager } = await fixture()
  await manager.syncFromReaderResumable(identityKey, reader, {
    maxItems: 3,
    onProgress: event => {
      if (event.checkpoint != null) event.checkpoint.offsets[0].offset = 999999
    }
  })
  expect(await writer.countTxLabels({ partial: {} })).toBe(25)
  const process = jest
    .spyOn(writer, 'prepareSyncChunk')
    .mockResolvedValue(async () => ({ done: false, inserts: 0, updates: 0, maxUpdated_at: undefined }))
  await expect(manager.syncFromReaderResumable(identityKey, reader)).rejects.toThrow('without advancing')
  expect(process).toHaveBeenCalledTimes(1)
})

test.each([true, false])('manager concurrent reads follow the provider promise (%s)', async concurrent => {
  const { writer } = await fixture(0)
  const capabilities = writer.getCapabilities.bind(writer)
  jest.spyOn(writer, 'getCapabilities').mockImplementation(async () => ({
    ...(await capabilities()),
    storageAccess: { version: 1, concurrentReads: concurrent, atomicSyncPages: true }
  }))
  const manager = new WalletStorageManager(identityKey, writer)
  await manager.makeAvailable()
  const entered = deferred()
  const release = deferred()
  const first = manager.runAsReader(async () => {
    entered.resolve()
    await release.promise
  })
  await entered.promise
  let secondEntered = false
  const second = manager.runAsReader(async () => {
    secondEntered = true
  })
  await new Promise(resolve => setImmediate(resolve))
  expect(secondEntered).toBe(concurrent)
  release.resolve()
  await Promise.all([first, second])
})

test('a queued page cancelled behind foreground work never starts its commit', async () => {
  const { reader, writer, manager } = await fixture()
  const locked = deferred()
  const release = deferred()
  const controller = new AbortController()
  const prepare = writer.prepareSyncChunk.bind(writer)
  const applied = jest.fn()
  jest.spyOn(writer, 'prepareSyncChunk').mockImplementation(async (args, chunk) => {
    const apply = await prepare(args, chunk)
    return async () => {
      applied()
      return await apply()
    }
  })
  let foreground: Promise<void> | undefined
  const sync = manager.syncFromReaderResumable(identityKey, reader, {
    signal: controller.signal,
    onProgress: event => {
      if (event.state === 'committing')
        foreground = manager.runAsWriter(async () => {
          locked.resolve()
          await release.promise
        })
    }
  })
  await locked.promise
  controller.abort()
  try {
    // Cancellation settles without waiting for the unrelated foreground owner.
    expect(await sync).toMatchObject({ status: 'cancelled', pages: 0 })
  } finally {
    release.resolve()
    await foreground
  }
  expect(applied).not.toHaveBeenCalled()
  expect(await writer.countTxLabels({ partial: {} })).toBe(0)
})

test.each(['fromStorageIdentityKey', 'toStorageIdentityKey', 'userIdentityKey'] as const)(
  'rejects a page with the wrong %s before preparation',
  async key => {
    const { reader, writer, manager } = await fixture()
    const get = reader.getSyncChunk.bind(reader)
    jest
      .spyOn(reader, 'getSyncChunk')
      .mockImplementation(async args => ({ ...(await get(args)), [key]: 'wrong identity' }))
    const prepare = jest.spyOn(writer, 'prepareSyncChunk')
    await expect(manager.syncFromReaderResumable(identityKey, reader)).rejects.toThrow('bound to this sync')
    expect(prepare).not.toHaveBeenCalled()
    expect(await writer.countTxLabels({ partial: {} })).toBe(0)
  }
)

test.each([{ maxItems: 0 }, { maxItems: 1001 }, { maxRoughSize: Infinity }, { maxRoughSize: 1.5 }])(
  'rejects invalid bounds before fetching a page: %o',
  async options => {
    const { reader, writer, manager } = await fixture()
    const read = jest.spyOn(reader, 'getSyncChunk')
    await expect(manager.syncFromReaderResumable(identityKey, reader, options)).rejects.toThrow('an integer from')
    expect(read).not.toHaveBeenCalled()
    expect(await writer.countSyncStates({ partial: {} })).toBe(0)
  }
)

test('IndexedDB indexed paging retains filtered offset and timestamp semantics', async () => {
  const { reader } = await fixture(100)
  const { user } = await reader.findOrInsertUser(identityKey)
  const all = await reader.findTxLabels({ partial: { userId: user.userId } })
  const page = await reader.findTxLabels({ partial: { userId: user.userId }, paged: { offset: 80, limit: 5 } })
  expect(page).toEqual(all.slice(80, 85))
  await reader.updateTxLabel(all[85].txLabelId, { isDeleted: true, updated_at: new Date('2099-01-01') })
  expect(
    await reader.findTxLabels({ partial: { userId: user.userId, isDeleted: true }, paged: { offset: 1, limit: 5 } })
  ).toEqual([])
  expect(
    await reader.findTxLabels({
      partial: { userId: user.userId },
      since: new Date('2098-01-01'),
      paged: { offset: 1, limit: 5 }
    })
  ).toEqual([])
  expect(
    await reader.findTxLabels({
      partial: { userId: user.userId },
      since: new Date('2098-01-01'),
      paged: { offset: 0, limit: 5 }
    })
  ).toMatchObject([{ txLabelId: all[85].txLabelId }])
})

test.each([undefined, 10000000])(
  'uses a bounded new default without narrowing the explicit legacy ceiling (%s)',
  async maximum => {
    const { reader, manager } = await fixture(3)
    const calls = jest.spyOn(reader, 'getSyncChunk')
    await manager.syncFromReaderResumable(identityKey, reader, { maxRoughSize: maximum })
    expect(calls.mock.calls.length).toBeGreaterThan(0)
    expect(calls.mock.calls.every(([args]) => args.maxRoughSize === (maximum ?? 262144))).toBe(true)
  }
)

test.each([false, true])(
  'queued primary reselection waits for the earlier switch, including failure=%s',
  async failEarlier => {
    const first = await makeStorage(),
      second = await makeStorage()
    const manager = new WalletStorageManager(identityKey, first, [second])
    await manager.makeAvailable()
    const firstKey = first.getSettings().storageIdentityKey,
      secondKey = second.getSettings().storageIdentityKey
    await manager.setActive(firstKey)
    const entered = deferred(),
      release = deferred(),
      failure = new Error('synthetic primary switch failure')
    const update = first.compareAndSetActive.bind(first)
    jest.spyOn(first, 'compareAndSetActive').mockImplementationOnce(async (...args) => {
      entered.resolve()
      await release.promise
      if (failEarlier) throw failure
      return await update(...args)
    })
    const switching = manager.setActive(secondKey)
    const checkedSwitch = failEarlier ? expect(switching).rejects.toBe(failure) : switching
    await entered.promise
    let settled = false
    const reselecting = manager.setActive(firstKey).then(log => {
      settled = true
      return log
    })
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(settled).toBe(false)
    } finally {
      release.resolve()
      await checkedSwitch
      await reselecting
    }
    expect(manager.getActiveStore()).toBe(firstKey)
    expect(manager.isActiveEnabled).toBe(true)
    expect((await first.findUserByIdentityKey(identityKey))!.activeStorage).toBe(firstKey)
    expect((await second.findUserByIdentityKey(identityKey))!.activeStorage).toBe(firstKey)
  }
)

test('a failed primary-switch prelude leaves an in-flight sync on the same primary usable', async () => {
  const { reader, writer } = await fixture(3),
    replacement = await makeStorage()
  const manager = new WalletStorageManager(identityKey, writer, [replacement])
  await manager.makeAvailable()
  const current = writer.getSettings().storageIdentityKey
  await manager.setActive(current)
  const entered = deferred(),
    release = deferred(),
    failure = new Error('synthetic primary progress observer failure')
  const read = reader.getSyncChunk.bind(reader)
  jest.spyOn(reader, 'getSyncChunk').mockImplementationOnce(async args => {
    const chunk = await read(args)
    entered.resolve()
    await release.promise
    return chunk
  })
  const copying = manager.syncFromReaderResumable(identityKey, reader, { maxItems: 2 })
  const checkedCopy = expect(copying).resolves.toMatchObject({ status: 'completed', mode: 'paged' })
  await entered.promise
  try {
    await expect(
      manager.setActive(replacement.getSettings().storageIdentityKey, message => {
        if (message === '\n') throw failure
        return message
      })
    ).rejects.toBe(failure)
    expect(manager.getActiveStore()).toBe(current)
  } finally {
    release.resolve()
    await checkedCopy
  }
  expect(await writer.countTxLabels({ partial: {} })).toBe(3)
})

test.each(['', 'unregistered'])(
  'an invalid primary %s initializes safely and refuses before provider mutation',
  async key => {
    const first = await makeStorage()
    const manager = new WalletStorageManager(identityKey, first)
    const update = jest.spyOn(first, 'compareAndSetActive')
    const format = jest.fn((message: string) => message)
    expect(manager.isAvailable()).toBe(false)
    await expect(manager.setActive(key, format)).rejects.toMatchObject({ code: 'WERR_INVALID_PARAMETER' })
    expect(manager.getActiveStore()).toBe(first.getSettings().storageIdentityKey)
    expect(manager.isActiveEnabled).toBe(true)
    expect(update).not.toHaveBeenCalled()
    expect(format).not.toHaveBeenCalled()
    expect(await manager.setActive(first.getSettings().storageIdentityKey)).toContain(' unchanged\n')
  }
)

test('a partial primary propagation failure reloads persisted selection before authorizing or retrying', async () => {
  const first = await makeStorage(),
    second = await makeStorage()
  const manager = new WalletStorageManager(identityKey, first, [second])
  await manager.makeAvailable()
  const firstKey = first.getSettings().storageIdentityKey,
    secondKey = second.getSettings().storageIdentityKey
  await manager.setActive(firstKey)
  const failure = new Error('synthetic partial propagation failure')
  jest.spyOn(second, 'processSyncChunk').mockRejectedValueOnce(failure)
  await expect(manager.setActive(secondKey)).rejects.toBe(failure)
  expect((await first.findUserByIdentityKey(identityKey))!.activeStorage).toBe(secondKey)
  expect((await second.findUserByIdentityKey(identityKey))!.activeStorage).toBe(firstKey)
  await expect(manager.getAuth(true)).rejects.toMatchObject({ code: 'WERR_NOT_ACTIVE' })
  expect(manager.isActiveEnabled).toBe(false)
  await manager.setActive(firstKey)
  expect(manager.isActiveEnabled).toBe(true)
  expect((await first.findUserByIdentityKey(identityKey))!.activeStorage).toBe(firstKey)
  expect((await second.findUserByIdentityKey(identityKey))!.activeStorage).toBe(firstKey)
})

test('a queued request releases ownership after a failed primary recovery reload', async () => {
  const first = await makeStorage(),
    second = await makeStorage()
  const manager = new WalletStorageManager(identityKey, first, [second])
  await manager.makeAvailable()
  const firstKey = first.getSettings().storageIdentityKey,
    secondKey = second.getSettings().storageIdentityKey
  await manager.setActive(firstKey)
  const entered = deferred(),
    release = deferred()
  const failure = new Error('synthetic partial propagation failure'),
    reloadFailure = new Error('synthetic recovery reload failure')
  jest.spyOn(second, 'processSyncChunk').mockImplementationOnce(async () => {
    entered.resolve()
    await release.promise
    throw failure
  })
  const switching = expect(manager.setActive(secondKey)).rejects.toBe(failure)
  await entered.promise
  jest.spyOn(first, 'findOrInsertUser').mockRejectedValueOnce(reloadFailure)
  const operation = jest.fn(async () => undefined)
  const queued = expect(manager.runAsWriter(operation)).rejects.toBe(reloadFailure)
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(operation).not.toHaveBeenCalled()
  } finally {
    release.resolve()
    await switching
    await queued
  }
  expect(operation).not.toHaveBeenCalled()
  expect(await manager.runAsReader(async provider => provider.getSettings().storageIdentityKey)).toBe(firstKey)
  await expect(manager.getAuth(true)).rejects.toMatchObject({ code: 'WERR_NOT_ACTIVE' })
  await manager.setActive(firstKey)
  expect((await manager.getAuth(true)).isActive).toBe(true)
})

async function legacyPrimaryPair() {
  const first = await makeStorage()
  const second = await makeStorage()
  const firstKey = first.getSettings().storageIdentityKey
  const secondKey = second.getSettings().storageIdentityKey
  const manager = new WalletStorageManager(identityKey, first, [second])
  await manager.makeAvailable()
  await manager.setActive(firstKey)
  const { user } = await second.findOrInsertUser(identityKey)
  await second.updateUser(user.userId, { updated_at: new Date(Date.now() + 60_000) })
  return { first, second, firstKey, secondKey, manager, user }
}

test('legacy selection persists on a backup with a newer user timestamp and survives reopen', async () => {
  const { first, second, firstKey, secondKey, manager, user } = await legacyPrimaryPair()
  const repair = jest.spyOn(second, 'compareAndSetActive')
  await manager.setActive(secondKey)
  expect(repair).toHaveBeenCalledWith({ identityKey, userId: user.userId }, firstKey, secondKey)
  expect((await second.findUserByIdentityKey(identityKey))?.activeStorage).toBe(secondKey)
  expect((await first.findUserByIdentityKey(identityKey))?.activeStorage).toBe(secondKey)
  const reopened = new WalletStorageManager(identityKey, first, [second])
  await reopened.makeAvailable()
  expect(reopened.getActiveStore()).toBe(secondKey)
  expect(reopened.isActiveEnabled).toBe(true)
})

test('a legacy provider acknowledging without persisting cannot enable the new primary', async () => {
  const { second, manager, secondKey } = await legacyPrimaryPair()
  jest.spyOn(second, 'compareAndSetActive').mockResolvedValueOnce(true)
  await expect(manager.setActive(secondKey)).rejects.toMatchObject({ code: 'WERR_INVALID_OPERATION' })
  await expect(manager.getAuth(true)).rejects.toMatchObject({ code: 'WERR_NOT_ACTIVE' })
  await manager.setActive(secondKey)
  expect((await second.findUserByIdentityKey(identityKey))?.activeStorage).toBe(secondKey)
})

test('legacy preflight invalidates stale authorization until the conflicting selection is reconciled', async () => {
  const { first, second, manager, firstKey, secondKey, user } = await legacyPrimaryPair()
  const foreign = 'f'.repeat(64)
  const write = jest.spyOn(first, 'compareAndSetActive')
  expect(manager.isActiveEnabled).toBe(true)
  await second.updateUser(user.userId, { activeStorage: foreign, updated_at: new Date(Date.now() + 60_000) })
  await expect(manager.setActive(secondKey)).rejects.toMatchObject({ code: 'WERR_INVALID_OPERATION' })
  expect(manager.isAvailable()).toBe(false)
  expect(manager.isActiveEnabled).toBe(false)
  expect(write).not.toHaveBeenCalled()
  expect((await second.findUserByIdentityKey(identityKey))?.activeStorage).toBe(foreign)

  await manager.makeAvailable()
  expect(manager.getActiveStore()).toBe(firstKey)
  expect(manager.getConflictingStores()).toEqual([secondKey])
  expect(manager.isActiveEnabled).toBe(false)
  await expect(manager.getAuth(true)).rejects.toMatchObject({ code: 'WERR_NOT_ACTIVE' })

  await manager.setActive(firstKey)
  expect(manager.getConflictingStores()).toEqual([])
  expect(manager.isActiveEnabled).toBe(true)
  expect((await manager.getAuth(true)).isActive).toBe(true)
  expect((await second.findUserByIdentityKey(identityKey))?.activeStorage).toBe(firstKey)
})

async function sharedLegacyStores() {
  const handles = await Promise.all([makeStorage(), makeStorage(), makeStorage()])
  const [a, b, c] = handles.map(store => store.getSettings().storageIdentityKey)
  // Seed a common selection without a previous sync checkpoint that could skip the user row.
  for (const store of handles) {
    const { user } = await store.findOrInsertUser(identityKey)
    await store.updateUser(user.userId, { activeStorage: a })
  }
  async function connect([first, ...backups]: StorageIdb[]) {
    const manager = new WalletStorageManager(identityKey, first, backups)
    await manager.makeAvailable()
    return manager
  }
  const openHandles = () => Promise.all(handles.map(store => makeStorage(store.dbName)))
  const others = await openHandles()
  for (const [index, store] of handles.entries()) expect(store.db).not.toBe(others[index].db)
  const manager = await connect(handles)
  const competitor = await connect(others)
  for (const current of [manager, competitor]) {
    expect(current.getActiveStore()).toBe(a)
    expect(current.isActiveEnabled).toBe(true)
  }
  async function reopen() {
    await Promise.all([...handles, ...others].map(store => store.destroy()))
    const reopened = await openHandles()
    return { reopened, current: await connect(reopened) }
  }
  return { handles, others, manager, competitor, b, c, reopen }
}

test('a stale primary switch cannot overwrite another manager’s completed switch on any store', async () => {
  const { handles, manager, competitor, b, c, reopen } = await sharedLegacyStores()
  const source = handles[0]
  const compare = source.compareAndSetActive.bind(source)
  const write = jest.spyOn(source, 'compareAndSetActive').mockImplementationOnce(async (...args) => {
    // The first manager has finished its reads but has not yet written A → B.
    await competitor.setActive(c)
    expect(competitor.getActiveStore()).toBe(c)
    expect(competitor.isActiveEnabled).toBe(true)
    for (const store of handles) expect((await store.findUserByIdentityKey(identityKey))?.activeStorage).toBe(c)
    return await compare(...args)
  })

  await expect(manager.setActive(b)).rejects.toMatchObject({ code: 'WERR_INVALID_OPERATION' })
  expect(write).toHaveBeenCalledTimes(1)
  expect(manager.isAvailable()).toBe(false)
  expect(manager.isActiveEnabled).toBe(false)
  const { reopened, current } = await reopen()
  for (const store of reopened) expect((await store.findUserByIdentityKey(identityKey))?.activeStorage).toBe(c)
  expect(current.getActiveStore()).toBe(c)
  expect(current.isActiveEnabled).toBe(true)
})

test('a newer source user cannot overwrite a competing backup selection during the copy', async () => {
  const { handles, others, manager, b, c, reopen } = await sharedLegacyStores()
  const backup = handles[1]
  const competingBackup = others[1]
  const copy = backup.processSyncChunk.bind(backup)
  jest.spyOn(backup, 'processSyncChunk').mockImplementationOnce(async (...args) => {
    const { user } = await competingBackup.findOrInsertUser(identityKey)
    const source = await handles[0].findUserByIdentityKey(identityKey)
    expect(source?.activeStorage).toBe(b)
    await competingBackup.updateUser(user.userId, {
      activeStorage: c,
      updated_at: new Date(source!.updated_at.getTime() - 60_000)
    })
    return await copy(...args)
  })

  await expect(manager.setActive(b)).rejects.toMatchObject({ code: 'WERR_INVALID_OPERATION' })
  expect(manager.isAvailable()).toBe(false)
  expect(manager.isActiveEnabled).toBe(false)
  expect((await backup.findUserByIdentityKey(identityKey))?.activeStorage).toBe(c)
  const { reopened, current } = await reopen()
  expect((await reopened[1].findUserByIdentityKey(identityKey))?.activeStorage).toBe(c)
  expect(current.isActiveEnabled).toBe(false)
  await expect(current.getAuth(true)).rejects.toMatchObject({ code: 'WERR_NOT_ACTIVE' })
})

test('IndexedDB admits only one matching primary repair for the original user', async () => {
  const { second, firstKey, secondKey, user } = await legacyPrimaryPair()
  const auth = { identityKey, userId: user.userId }
  const wrongUser = { ...auth, identityKey: firstKey }
  await expect(second.compareAndSetActive(wrongUser, firstKey, secondKey)).resolves.toBe(false)

  const foreign = 'f'.repeat(64)
  const results = await Promise.all([
    second.compareAndSetActive(auth, firstKey, secondKey),
    second.compareAndSetActive(auth, firstKey, foreign)
  ])
  expect(results.filter(Boolean)).toHaveLength(1)
  expect((await second.findUserByIdentityKey(identityKey))?.activeStorage).toBe(results[0] ? secondKey : foreign)
})

test('legacy repair preserves a foreign selection made just after the final backup read', async () => {
  const { second, manager, firstKey, secondKey, user } = await legacyPrimaryPair()
  const foreign = 'f'.repeat(64)
  const write = jest.spyOn(second, 'setActive')
  const compare = second.compareAndSetActive.bind(second)
  const repair = jest.spyOn(second, 'compareAndSetActive').mockImplementationOnce(async (...args) => {
    await second.updateUser(user.userId, { activeStorage: foreign })
    return await compare(...args)
  })

  await expect(manager.setActive(secondKey)).rejects.toMatchObject({ code: 'WERR_INVALID_OPERATION' })
  expect(repair).toHaveBeenCalledTimes(1)
  expect(repair).toHaveBeenCalledWith({ identityKey, userId: user.userId }, firstKey, secondKey)
  expect(write).not.toHaveBeenCalled()
  expect((await second.findUserByIdentityKey(identityKey))?.activeStorage).toBe(foreign)
  await expect(manager.getAuth(true)).rejects.toMatchObject({ code: 'WERR_NOT_ACTIVE' })
})

test('legacy repair refuses a stale backup without conditional write support', async () => {
  const { second, manager, firstKey, secondKey } = await legacyPrimaryPair()
  Object.defineProperty(second, 'compareAndSetActive', { value: undefined })
  const write = jest.spyOn(second, 'setActive')
  await expect(manager.setActive(secondKey)).rejects.toMatchObject({ code: 'WERR_INVALID_OPERATION' })
  expect(write).not.toHaveBeenCalled()
  expect((await second.findUserByIdentityKey(identityKey))?.activeStorage).toBe(firstKey)
  await expect(manager.getAuth(true)).rejects.toMatchObject({ code: 'WERR_NOT_ACTIVE' })
})

test('legacy repair propagates a failed conditional write without retrying unconditionally', async () => {
  const { second, manager, firstKey, secondKey } = await legacyPrimaryPair()
  const failure = new Error('synthetic conditional write failure')
  jest.spyOn(second, 'compareAndSetActive').mockRejectedValueOnce(failure)
  const write = jest.spyOn(second, 'setActive')
  await expect(manager.setActive(secondKey)).rejects.toBe(failure)
  expect(write).not.toHaveBeenCalled()
  expect((await second.findUserByIdentityKey(identityKey))?.activeStorage).toBe(firstKey)
  await expect(manager.getAuth(true)).rejects.toMatchObject({ code: 'WERR_NOT_ACTIVE' })
})

test('a legacy source that ignores the primary switch cannot promote its backup', async () => {
  const { first, second, firstKey, secondKey, manager } = await legacyPrimaryPair()
  jest.spyOn(first, 'compareAndSetActive').mockResolvedValueOnce(true)
  const write = jest.spyOn(second, 'compareAndSetActive')
  await expect(manager.setActive(secondKey)).rejects.toMatchObject({ code: 'WERR_INVALID_OPERATION' })
  expect(write).not.toHaveBeenCalled()
  expect((await second.findUserByIdentityKey(identityKey))?.activeStorage).toBe(firstKey)
  expect((await first.findUserByIdentityKey(identityKey))?.activeStorage).toBe(firstKey)
})

test('legacy sync rechecks its source before repairing a stale backup', async () => {
  const { first, second, firstKey, secondKey, manager } = await legacyPrimaryPair()
  const copy = second.processSyncChunk.bind(second)
  const write = jest.spyOn(second, 'compareAndSetActive')
  jest.spyOn(second, 'processSyncChunk').mockImplementationOnce(async (...args) => {
    const result = await copy(...args)
    const { user } = await first.findOrInsertUser(identityKey)
    await first.updateUser(user.userId, { activeStorage: firstKey })
    return result
  })
  await expect(manager.setActive(secondKey)).rejects.toMatchObject({ code: 'WERR_INVALID_OPERATION' })
  expect(write).not.toHaveBeenCalled()
  expect((await second.findUserByIdentityKey(identityKey))?.activeStorage).toBe(firstKey)
})
