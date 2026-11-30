import type { Knex } from 'knex'

import type { ChaintracksFetchApi } from '../Api/ChaintracksFetchApi'
import type { ChaintracksClientApi } from '../Api/ChaintracksClientApi'
import { Chaintracks } from '../Chaintracks'
import {
  createAndStartDefaultChaintracks,
  createDefaultChaintracksStorageOptions,
  resolveDefaultChaintracksArguments,
  startChaintracks,
  toDefaultChaintracksArguments
} from '../configureChaintracksIngestors'
import {
  createAndStartDefaultKnexChaintracks,
  resolveDefaultKnexChaintracksArguments,
  toDefaultKnexChaintracksArguments
} from '../configureKnexChaintracks'
import { createDefaultIdbChaintracksOptions } from '../createDefaultIdbChaintracksOptions'
import { createDefaultKnexChaintracksOptions } from '../createDefaultKnexChaintracksOptions'
import { createDefaultNoDbChaintracksOptions } from '../createDefaultNoDbChaintracksOptions'
import { createIdbChaintracks } from '../createIdbChaintracks'
import { createKnexChaintracks } from '../createKnexChaintracks'
import { createNoDbChaintracks } from '../createNoDbChaintracks'
import { ChaintracksStorageIdb } from '../Storage/ChaintracksStorageIdb'
import { ChaintracksStorageKnex } from '../Storage/ChaintracksStorageKnex'
import { ChaintracksStorageNoDb } from '../Storage/ChaintracksStorageNoDb'

const fetchApi = {
  httpClient: {},
  download: jest.fn(),
  fetchJson: jest.fn(),
  pathJoin: (baseUrl: string, subpath: string) => `${baseUrl}${subpath}`
} as unknown as ChaintracksFetchApi

const customTail = ['api-key', 50, 7, fetchApi, 'https://cdn.example/', 25, 8, 12, 13, 14] as const

describe('Chaintracks configuration compatibility', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('resolves stable defaults and preserves custom positional arguments', () => {
    const defaults = resolveDefaultChaintracksArguments(['main'])
    expect(defaults).toMatchObject({
      chain: 'main',
      whatsonchainApiKey: '',
      maxPerFile: 100000,
      maxRetained: 2,
      cdnUrl: 'https://cdn.projectbabbage.com/blockheaders/',
      liveHeightThreshold: 2000,
      reorgHeightThreshold: 400,
      bulkMigrationChunkSize: 500,
      batchInsertLimit: 400,
      addLiveRecursionLimit: 36
    })
    expect(defaults.fetch).toEqual(
      expect.objectContaining({
        download: expect.any(Function),
        fetchJson: expect.any(Function),
        pathJoin: expect.any(Function)
      })
    )

    const custom = resolveDefaultChaintracksArguments(['test', ...customTail])
    expect(toDefaultChaintracksArguments(custom)).toEqual(['test', ...customTail])

    const storageOptions = createDefaultChaintracksStorageOptions(custom)
    expect(storageOptions).toMatchObject({
      chain: 'test',
      liveHeightThreshold: 25,
      reorgHeightThreshold: 8,
      bulkMigrationChunkSize: 12,
      batchInsertLimit: 13
    })
    expect(storageOptions.bulkFileDataManager).toMatchObject({
      chain: 'test',
      maxPerFile: 50,
      maxRetained: 7,
      fetch: fetchApi,
      fromKnownSourceUrl: 'https://cdn.example/'
    })
  })

  test('preserves Knex-specific arguments around the shared positional tail', () => {
    const knexConfig: Knex.Config = {
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true
    }
    const defaults = resolveDefaultKnexChaintracksArguments(['main'])
    expect(defaults).toMatchObject({ chain: 'main', rootFolder: './data/' })
    expect(defaults.knexConfig).toBeUndefined()

    const custom = resolveDefaultKnexChaintracksArguments(['test', '/tmp/chaintracks/', knexConfig, ...customTail])
    expect(toDefaultKnexChaintracksArguments(custom)).toEqual(['test', '/tmp/chaintracks/', knexConfig, ...customTail])
  })

  test('builds each storage backend without starting network ingestion', async () => {
    const noDb = createDefaultNoDbChaintracksOptions('main', ...customTail)
    const idb = createDefaultIdbChaintracksOptions('test', ...customTail)
    const knexOptions = createDefaultKnexChaintracksOptions(
      'main',
      './unused/',
      {
        client: 'better-sqlite3',
        connection: { filename: ':memory:' },
        useNullAsDefault: true
      },
      ...customTail
    )

    expect(noDb.storage).toBeInstanceOf(ChaintracksStorageNoDb)
    expect(idb.storage).toBeInstanceOf(ChaintracksStorageIdb)
    expect(knexOptions.storage).toBeInstanceOf(ChaintracksStorageKnex)
    expect(noDb).toMatchObject({ chain: 'main', addLiveRecursionLimit: 14 })
    expect(idb).toMatchObject({ chain: 'test', addLiveRecursionLimit: 14 })
    expect(knexOptions).toMatchObject({ chain: 'main', addLiveRecursionLimit: 14 })

    const defaultKnexOptions = createDefaultKnexChaintracksOptions('main')
    await (knexOptions.storage as ChaintracksStorageKnex).shutdown()
    await (defaultKnexOptions.storage as ChaintracksStorageKnex).shutdown()
  })

  test('rejects unsafe core limits and malformed ingestor collections without logging by default', () => {
    const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {})
    const valid = createDefaultNoDbChaintracksOptions('main', ...customTail)

    expect(() => new Chaintracks(valid)).not.toThrow()
    expect(consoleLog).not.toHaveBeenCalled()

    for (const addLiveRecursionLimit of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => new Chaintracks({ ...valid, addLiveRecursionLimit })).toThrow(
        'addLiveRecursionLimit must be an integer between 0 and 10000'
      )
    }
    expect(() => new Chaintracks({ ...valid, chain: 'invalid' as never })).toThrow(
      'chain must be a supported Chain value'
    )
    expect(() => new Chaintracks({ ...valid, readonly: 'false' as never })).toThrow('readonly must be a boolean')
    expect(() => new Chaintracks({ ...valid, logging: 'console' as never })).toThrow(
      'logging must be a function when supplied'
    )

    const sparseBulk = Array(2) as typeof valid.bulkIngestors
    sparseBulk[1] = valid.bulkIngestors[0]
    expect(() => new Chaintracks({ ...valid, bulkIngestors: sparseBulk })).toThrow(
      'bulkIngestors must be a dense array'
    )
    expect(() => new Chaintracks({ ...valid, liveIngestors: Array(1_001).fill(valid.liveIngestors[0]) })).toThrow(
      'liveIngestors cannot contain more than 1000 entries'
    )
  })

  test('adds a credential-free remote bulk/live source without changing legacy source order', () => {
    const remote = { getChain: jest.fn(async () => 'ttn') } as unknown as ChaintracksClientApi
    const sources = { chaintracks: remote, remoteMaxHeadersPerRequest: 250 }
    const options = createDefaultNoDbChaintracksOptions('ttn', ...customTail, sources)
    const params = resolveDefaultChaintracksArguments(['ttn', ...customTail, sources])

    expect(toDefaultChaintracksArguments(params)).toEqual(['ttn', ...customTail, sources])
    expect(options.bulkIngestors.map(source => source.constructor.name)).toEqual([
      'BulkIngestorCDNBabbage',
      'BulkIngestorChaintracks'
    ])
    expect(options.liveIngestors.map(source => source.constructor.name)).toEqual(['LiveIngestorChaintracksSSE'])
  })

  test.each(['main', 'test', 'ttn'] as const)(
    '%s includes a credential-free public Arcade source by default',
    chain => {
      const options = createDefaultNoDbChaintracksOptions(chain)
      expect(options.bulkIngestors.map(source => source.constructor.name)).toEqual(
        chain === 'ttn' ? ['BulkIngestorChaintracks'] : ['BulkIngestorCDNBabbage', 'BulkIngestorChaintracks']
      )
      expect(options.liveIngestors.map(source => source.constructor.name)).toEqual(['LiveIngestorChaintracksSSE'])
    }
  )

  test.each(['stn', 'tstn', 'regtest'] as const)('%s requires an explicit remote live source', chain => {
    expect(() => createDefaultNoDbChaintracksOptions(chain)).toThrow(
      `ChainTracks ${chain} requires at least one bulk and live source`
    )
  })

  test('allows the public Arcade default to be disabled explicitly', () => {
    const options = createDefaultNoDbChaintracksOptions(
      'main',
      '',
      100000,
      2,
      undefined,
      'https://cdn.projectbabbage.com/blockheaders/',
      2000,
      400,
      500,
      400,
      36,
      { disableChaintracks: true, disableWhatsOnChain: false }
    )
    expect(options.bulkIngestors.map(source => source.constructor.name)).not.toContain('BulkIngestorChaintracks')
    expect(options.liveIngestors.map(source => source.constructor.name)).not.toContain('LiveIngestorChaintracksSSE')
  })

  test('starts shared and Knex configurations with exact resolved metadata', async () => {
    const available = Promise.resolve()
    const makeAvailable = jest.spyOn(Chaintracks.prototype, 'makeAvailable').mockReturnValue(available)
    const noDbOptions = createDefaultNoDbChaintracksOptions('main', ...customTail)
    const params = resolveDefaultChaintracksArguments(['main', ...customTail])

    const started = startChaintracks<ChaintracksStorageNoDb>(params, noDbOptions)
    expect(started).toMatchObject({
      chain: 'main',
      maxPerFile: 50,
      fetch: fetchApi,
      storage: noDbOptions.storage,
      available
    })

    const created = createAndStartDefaultChaintracks<ChaintracksStorageNoDb>(
      ['main', ...customTail],
      createDefaultNoDbChaintracksOptions
    )
    expect(created.storage).toBeInstanceOf(ChaintracksStorageNoDb)

    const knexConfig: Knex.Config = {
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true
    }
    const knex = createAndStartDefaultKnexChaintracks<ChaintracksStorageKnex>(
      ['main', './unused/', knexConfig, ...customTail],
      createDefaultKnexChaintracksOptions
    )
    expect(knex.storage).toBeInstanceOf(ChaintracksStorageKnex)
    expect(makeAvailable).toHaveBeenCalledTimes(3)

    await knex.storage.shutdown()
  })

  test('public storage factories expose startup and preserve their error context', async () => {
    const available = Promise.resolve()
    jest.spyOn(Chaintracks.prototype, 'makeAvailable').mockReturnValue(available)

    const noDb = await createNoDbChaintracks('main', ...customTail)
    const idb = await createIdbChaintracks('test', ...customTail)
    const knex = await createKnexChaintracks(
      'main',
      './unused/',
      {
        client: 'better-sqlite3',
        connection: { filename: ':memory:' },
        useNullAsDefault: true
      },
      ...customTail
    )

    expect(noDb.available).toBe(available)
    expect(idb.available).toBe(available)
    expect(knex.available).toBe(available)
    await knex.storage.shutdown()

    const failure = new Error('startup failed')
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.spyOn(Chaintracks.prototype, 'makeAvailable').mockImplementation(() => {
      throw failure
    })

    await expect(createNoDbChaintracks('main', ...customTail)).rejects.toBe(failure)
    await expect(createIdbChaintracks('test', ...customTail)).rejects.toBe(failure)
    await expect(
      createKnexChaintracks(
        'main',
        './unused/',
        {
          client: 'better-sqlite3',
          connection: { filename: ':memory:' },
          useNullAsDefault: true
        },
        ...customTail
      )
    ).rejects.toBe(failure)
    expect(consoleError).not.toHaveBeenCalled()
  })
})
