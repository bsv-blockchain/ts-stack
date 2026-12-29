import { Engine, type LookupNotificationFailure } from '../Engine'
import { LookupService } from '../LookupService'
import { TopicManager } from '../TopicManager'
import { Storage } from '../storage/Storage'
import {
  Beef,
  Transaction,
  MerklePath,
  Script,
  Utils,
  TaggedBEEF,
  AdmittanceInstructions,
  STEAK,
  SHIPBroadcaster,
  LookupResolver,
  PrivateKey,
  ProtoWallet,
  PushDrop,
  type WalletInterface
} from '@bsv/sdk'
import { Output } from '../Output'
import { SyncConfiguration } from '../SyncConfiguration'
import { Advertiser } from '../Advertiser'
import { GASP } from '@bsv/gasp'

const mockChainTracker = {
  isValidRootForHeight: jest.fn(async () => true),
  currentHeight: jest.fn(async () => 800000)
}

// Call the method that would normally trigger syncAdvertisements
const engineSubmit = jest.fn(
  async (_taggedBEEF: TaggedBEEF, _onSteakReady: any, _mode?: string): Promise<STEAK> => {
    const result: STEAK = {
      tm_helloworld: { outputsToAdmit: [], coinsToRetain: [], coinsRemoved: [] }
    }
    return result
  }
)

const BRC62Hex =
  '0100beef01fe636d0c0007021400fe507c0c7aa754cef1f7889d5fd395cf1f785dd7de98eed895dbedfe4e5bc70d1502ac4e164f5bc16746bb0868404292ac8318bbac3800e4aad13a014da427adce3e010b00bc4ff395efd11719b277694cface5aa50d085a0bb81f613f70313acd28cf4557010400574b2d9142b8d28b61d88e3b2c3f44d858411356b49a28a4643b6d1a6a092a5201030051a05fc84d531b5d250c23f4f886f6812f9fe3f402d61607f977b4ecd2701c19010000fd781529d58fc2523cf396a7f25440b409857e7e221766c57214b1d38c7b481f01010062f542f45ea3660f86c013ced80534cb5fd4c19d66c56e7e8c5d4bf2d40acc5e010100b121e91836fd7cd5102b654e9f72f3cf6fdbfd0b161c53a9c54b12c841126331020100000001cd4e4cac3c7b56920d1e7655e7e260d31f29d9a388d04910f1bbd72304a79029010000006b483045022100e75279a205a547c445719420aa3138bf14743e3f42618e5f86a19bde14bb95f7022064777d34776b05d816daf1699493fcdf2ef5a5ab1ad710d9c97bfb5b8f7cef3641210263e2dee22b1ddc5e11f6fab8bcd2378bdd19580d640501ea956ec0e786f93e76ffffffff013e660000000000001976a9146bfd5c7fbe21529d45803dbcf0c87dd3c71efbc288ac0000000001000100000001ac4e164f5bc16746bb0868404292ac8318bbac3800e4aad13a014da427adce3e000000006a47304402203a61a2e931612b4bda08d541cfb980885173b8dcf64a3471238ae7abcd368d6402204cbf24f04b9aa2256d8901f0ed97866603d2be8324c2bfb7a37bf8fc90edd5b441210263e2dee22b1ddc5e11f6fab8bcd2378bdd19580d640501ea956ec0e786f93e76ffffffff013c660000000000001976a9146bfd5c7fbe21529d45803dbcf0c87dd3c71efbc288ac0000000000'
const exampleTX = Transaction.fromHexBEEF(BRC62Hex)

const exampleBeef = exampleTX.toBEEF()
const exampleTXID = exampleTX.id('hex')
const examplePreviousTXID = '3ecead27a44d013ad1aae40038acbb1883ac9242406808bb4667c15b4f164eac'
let mockTopicManager: TopicManager, mockLookupService: LookupService, mockStorageEngine: Storage
const mockOutput: Output = {
  txid: exampleTXID,
  outputIndex: 0,
  outputScript: exampleTX.outputs[0].lockingScript.toBinary(),
  topic: 'hello',
  satoshis: exampleTX.outputs[0].satoshis,
  beef: exampleBeef,
  spent: false,
  outputsConsumed: [],
  consumedBy: [],
  score: 1234567890
}

const makePreviousOutput = (topic = 'Hello'): Output => ({
  ...mockOutput,
  txid: examplePreviousTXID,
  topic,
  beef: undefined
})

const invalidHostingUrls = [
  'http://example.com', // Invalid: http
  'https://localhost:3000', // Invalid: localhost
  'https://192.168.1.1', // Invalid: internal private IP
  'https://127.0.0.1', // Invalid: loopback IP
  'https://0.0.0.0', // Invalid: non-routable IP
  'https://255.255.255.255', // Invalid: broadcast IP
  'http://172.16.0.1', // Invalid: private IP
  '[::1]',
  'ftp://example.com',
  'javascript:alert(1)',
  'https://user:secret@example.com',
  'https://example.com?redirect=https://internal.example',
  'https://example.com/#fragment'
]

const validHostingUrls = [
  'https://example.com', // Valid: public URL
  'https://8.8.8.8', // Valid: public routable IP
  'https://1.1.1.1' // Valid: public routable IP
]

const mockAdvertiser: Advertiser = {
  createAdvertisements: jest.fn(async (): Promise<TaggedBEEF> => ({ beef: [0, 1, 2], topics: [] })),
  revokeAdvertisements: jest.fn(async (): Promise<TaggedBEEF> => ({ beef: [0, 1, 2], topics: [] })),
  findAllAdvertisements: jest.fn(async () => []),
  parseAdvertisement: jest.fn()
}

describe('BSV Overlay Services Engine', () => {
  beforeEach(() => {
    jest.clearAllMocks()

    mockTopicManager = {
      identifyAdmissibleOutputs: jest.fn(async (): Promise<AdmittanceInstructions> => ({
        outputsToAdmit: [0],
        coinsToRetain: []
      })),
      getDocumentation: async () => 'Topical Documentation',
      getMetaData: async () => ({
        name: 'Mock Manager',
        shortDescription: 'Mock Short Manager Description'
      })
    }

    mockLookupService = {
      outputAdmittedByTopic: jest.fn(),
      outputSpent: jest.fn(),
      lookup: jest.fn(),
      outputNoLongerRetainedInHistory: jest.fn(),
      outputEvicted: jest.fn(),
      admissionMode: 'locking-script',
      spendNotificationMode: 'none',
      getDocumentation: async () => 'Service Documentation',
      getMetaData: async () => ({
        name: 'Mock Service',
        shortDescription: 'Mock Short Service Description'
      })
    }

    mockStorageEngine = {
      doesAppliedTransactionExist: jest.fn(async () => false),
      insertAppliedTransaction: jest.fn(),
      insertOutput: jest.fn(),
      findOutput: jest.fn(async () => null),
      findOutputsForTransaction: jest.fn(async () => []),
      markUTXOAsSpent: jest.fn(),
      updateConsumedBy: jest.fn(),
      updateTransactionBEEF: jest.fn(),
      deleteOutput: jest.fn(),
      findUTXOsForTopic: jest.fn(),
      updateLastInteraction: jest.fn(),
      getLastInteraction: jest.fn(async () => 0)
    }
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each([
    ['a null envelope', null, undefined, undefined, undefined, 'byte and topic arrays'],
    [
      'a non-array BEEF',
      { beef: '00', topics: ['Hello'] },
      undefined,
      undefined,
      undefined,
      'byte and topic arrays'
    ],
    [
      'a non-array topic list',
      { beef: [0], topics: 'Hello' },
      undefined,
      undefined,
      undefined,
      'byte and topic arrays'
    ],
    [
      'an empty BEEF',
      { beef: [], topics: ['Hello'] },
      undefined,
      undefined,
      undefined,
      'between 1'
    ],
    [
      'a fractional BEEF byte',
      { beef: [1.5], topics: ['Hello'] },
      undefined,
      undefined,
      undefined,
      'between 1'
    ],
    [
      'a negative BEEF byte',
      { beef: [-1], topics: ['Hello'] },
      undefined,
      undefined,
      undefined,
      'between 1'
    ],
    [
      'an oversized BEEF byte',
      { beef: [256], topics: ['Hello'] },
      undefined,
      undefined,
      undefined,
      'between 1'
    ],
    [
      'an empty topic list',
      { beef: [0], topics: [] },
      undefined,
      undefined,
      undefined,
      'between 1'
    ],
    [
      'too many topics',
      { beef: [0], topics: Array.from({ length: 129 }, (_, index) => `tm_${index}`) },
      undefined,
      undefined,
      undefined,
      'between 1 and 128 topics'
    ],
    [
      'an invalid submission mode',
      { beef: [0], topics: ['Hello'] },
      undefined,
      'replay',
      undefined,
      'Invalid overlay submission mode'
    ],
    [
      'a non-function callback',
      { beef: [0], topics: ['Hello'] },
      'callback',
      undefined,
      undefined,
      'onSteakReady must be a function'
    ],
    [
      'non-array off-chain values',
      { beef: [0], topics: ['Hello'] },
      undefined,
      undefined,
      'off-chain',
      'offChainValues must be a bounded array'
    ],
    [
      'unsafe off-chain integers',
      { beef: [0], topics: ['Hello'] },
      undefined,
      undefined,
      [Number.MAX_SAFE_INTEGER + 1],
      'offChainValues must be a bounded array'
    ],
    [
      'duplicate topics',
      { beef: [0], topics: ['Hello', 'Hello'] },
      undefined,
      undefined,
      undefined,
      'duplicate topics'
    ]
  ])(
    'rejects %s before transaction parsing or topic admission',
    async (_label, tagged, callback, mode, offChainValues, message) => {
      const engine = new Engine(
        { Hello: mockTopicManager },
        {},
        mockStorageEngine,
        mockChainTracker
      )

      await expect(
        (engine.submit as (...args: unknown[]) => Promise<STEAK>)(
          tagged,
          callback,
          mode,
          offChainValues
        )
      ).rejects.toThrow(message as string)
      expect(mockTopicManager.identifyAdmissibleOutputs).not.toHaveBeenCalled()
      expect(mockStorageEngine.insertOutput).not.toHaveBeenCalled()
    }
  )

  it('bounds off-chain value count and releases the submission queue after rejection', async () => {
    const engine = new Engine({ Hello: mockTopicManager }, {}, mockStorageEngine, mockChainTracker)

    await expect(
      engine.submit(
        { beef: exampleBeef, topics: ['Hello'] },
        undefined,
        'current-tx',
        Array(100_001).fill(0)
      )
    ).rejects.toThrow('offChainValues must be a bounded array')
    await expect(engine.submit({ beef: exampleBeef, topics: ['Hello'] })).resolves.toEqual(
      expect.objectContaining({ Hello: expect.any(Object) })
    )
  })

  it.each([
    ['a non-object question', null, 'Lookup question must be an object'],
    ['a non-array formula', {}, 'Lookup service must return an array'],
    ['a non-object formula entry', [null], 'Lookup result[0] is invalid'],
    [
      'a non-array context',
      [{ txid: exampleTXID, outputIndex: 0, context: '00' }],
      'context must be bounded bytes'
    ],
    [
      'a fractional context byte',
      [{ txid: exampleTXID, outputIndex: 0, context: [1.5] }],
      'context must be bounded bytes'
    ],
    [
      'a negative context byte',
      [{ txid: exampleTXID, outputIndex: 0, context: [-1] }],
      'context must be bounded bytes'
    ],
    [
      'an oversized context byte',
      [{ txid: exampleTXID, outputIndex: 0, context: [256] }],
      'context must be bounded bytes'
    ]
  ])('rejects lookup input with %s before storage access', async (_label, result, message) => {
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )
    if (result !== null) mockLookupService.lookup = jest.fn(async () => result as any)

    const request = result === null ? null : { service: 'Hello', query: {} }
    await expect(
      (engine.lookup as (value: unknown) => Promise<LookupAnswer>)(request)
    ).rejects.toThrow(message as string)
    expect(mockStorageEngine.findOutput).not.toHaveBeenCalled()
  })

  it('rejects sparse lookup context before storage access', async () => {
    const context = Array<number>(1)
    mockLookupService.lookup = jest.fn(async () => [{ txid: exampleTXID, outputIndex: 0, context }])
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )

    await expect(engine.lookup({ service: 'Hello', query: {} })).rejects.toThrow(
      'context must be bounded bytes'
    )
    expect(mockStorageEngine.findOutput).not.toHaveBeenCalled()
  })

  it('enforces the absolute lookup formula cap even when the configured cap is unlimited', async () => {
    const formula = { txid: exampleTXID, outputIndex: 0 }
    mockLookupService.lookup = jest.fn(async () => Array(100_001).fill(formula))
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )
    engine.maxLookupResults = -1

    await expect(engine.lookup({ service: 'Hello', query: {} })).rejects.toThrow(
      'more than 100000 results'
    )
    expect(mockStorageEngine.findOutput).not.toHaveBeenCalled()
  })

  it('does not query storage for empty or already-cached lookup batches', async () => {
    mockLookupService.lookup = jest.fn(async () => [])
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )

    await expect(engine.lookup({ service: 'Hello', query: {} })).resolves.toEqual({
      type: 'output-list',
      outputs: []
    })
    const context = (engine as any).createUTXOHistoryHydrationContext()
    context.outputCache.set(`${exampleTXID}:0`, Promise.resolve(mockOutput))
    await expect(
      (engine as any).preloadOutputsWithBEEF(
        [{ txid: exampleTXID.toUpperCase(), outputIndex: 0 }],
        context
      )
    ).resolves.toBeUndefined()
    expect(mockStorageEngine.findOutput).not.toHaveBeenCalled()
  })

  it('fails closed on hostile history selectors, depth, cycles, and traversal budgets', async () => {
    const engine = new Engine({}, {}, mockStorageEngine, mockChainTracker)
    const hydrate = (
      output: Output,
      selector: any,
      depth: number,
      context: any,
      ancestors?: Set<string>
    ) => (engine as any).hydrateUTXOHistoryNode(output, selector, depth, context, ancestors)

    await expect(
      hydrate(
        mockOutput,
        async () => true,
        2049,
        (engine as any).createUTXOHistoryHydrationContext()
      )
    ).rejects.toThrow('maximum depth')
    await expect(
      hydrate(
        { ...mockOutput, beef: undefined },
        async () => true,
        0,
        (engine as any).createUTXOHistoryHydrationContext()
      )
    ).rejects.toThrow('associated transaction BEEF')
    await expect(
      hydrate(mockOutput, async () => 'yes', 0, (engine as any).createUTXOHistoryHydrationContext())
    ).rejects.toThrow('must return a boolean')
    await expect(
      hydrate(mockOutput, 2049, 2049, (engine as any).createUTXOHistoryHydrationContext())
    ).rejects.toThrow('maximum depth')
    await expect(
      hydrate(
        { ...mockOutput, beef: undefined },
        0,
        0,
        (engine as any).createUTXOHistoryHydrationContext()
      )
    ).rejects.toThrow('associated transaction BEEF')
    await expect(
      hydrate(
        mockOutput,
        0,
        0,
        (engine as any).createUTXOHistoryHydrationContext(),
        new Set([`${exampleTXID}:0`])
      )
    ).rejects.toThrow('contains a cycle')

    const exhausted = (engine as any).createUTXOHistoryHydrationContext()
    exhausted.hydratedNodes = 100_000
    await expect(hydrate(mockOutput, 0, 0, exhausted)).rejects.toThrow(
      'traversal exceeded its work budget'
    )
  })

  it('rejects malformed batched storage results before history traversal', async () => {
    mockLookupService.lookup = jest.fn(async () => [
      { txid: exampleTXID, outputIndex: 0, history: 0 }
    ])
    const findOutputsByOutpoints = jest.fn(async () => null as never)
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      { ...mockStorageEngine, findOutputsByOutpoints },
      mockChainTracker
    )

    await expect(engine.lookup({ service: 'Hello', query: {} })).rejects.toThrow(
      'invalid or oversized batched lookup outputs'
    )
    expect(findOutputsByOutpoints).toHaveBeenCalledWith(
      [{ txid: exampleTXID, outputIndex: 0 }],
      true
    )
  })

  it.each([
    ['empty BEEF', { ...mockOutput, beef: [] }, 'invalid or oversized transaction BEEF'],
    [
      'an out-of-range output index',
      { ...mockOutput, outputIndex: 1 },
      'index is outside its transaction'
    ]
  ])('rejects a storage lookup row with %s', async (_label, row, message) => {
    mockLookupService.lookup = jest.fn(async () => [
      { txid: exampleTXID, outputIndex: row.outputIndex, history: 0 }
    ])
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      {
        ...mockStorageEngine,
        findOutputsByOutpoints: jest.fn(async () => [row])
      },
      mockChainTracker
    )

    await expect(engine.lookup({ service: 'Hello', query: {} })).rejects.toThrow(message as string)
  })

  it('returns an empty output list when fallback storage has no requested outpoint', async () => {
    mockLookupService.lookup = jest.fn(async () => [
      { txid: exampleTXID, outputIndex: 0, history: 0 }
    ])
    mockStorageEngine.findOutput = jest.fn(async () => null)
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )

    await expect(engine.lookup({ service: 'Hello', query: {} })).resolves.toEqual({
      type: 'output-list',
      outputs: []
    })
  })

  it('rejects oversized lookup formulas before hydrating their outputs', async () => {
    mockLookupService.lookup = jest.fn(async () => [
      { txid: exampleTXID, outputIndex: 0, history: 0 },
      { txid: exampleTXID, outputIndex: 0, history: 0 }
    ])
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )
    engine.maxLookupResults = 1

    await expect(engine.lookup({ service: 'Hello', query: {} })).rejects.toThrow(
      'Lookup returned 2 results; maximum is 1'
    )
    expect(mockStorageEngine.findOutput).not.toHaveBeenCalled()
  })

  it('rejects malformed lookup formulas and oversized context before storage access', async () => {
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )

    mockLookupService.lookup = jest.fn(async () => [{ txid: 'not-a-txid', outputIndex: 0 }])
    await expect(engine.lookup({ service: 'Hello', query: {} })).rejects.toThrow(
      'must be 32 bytes of hex'
    )

    mockLookupService.lookup = jest.fn(async () => [
      { txid: exampleTXID, outputIndex: 0, history: 2049 }
    ])
    await expect(engine.lookup({ service: 'Hello', query: {} })).rejects.toThrow(
      'history must be -1 through 2048'
    )

    mockLookupService.lookup = jest.fn(async () => [
      {
        txid: exampleTXID,
        outputIndex: 0,
        context: Array.from({ length: 1024 * 1024 + 1 }, () => 0)
      }
    ])
    await expect(engine.lookup({ service: 'Hello', query: {} })).rejects.toThrow(
      'context must be bounded bytes'
    )
    expect(mockStorageEngine.findOutput).not.toHaveBeenCalled()
  })

  it('rejects storage outputs that are not bound to requested lookup outpoints', async () => {
    const unrelatedTxid = 'f'.repeat(64)
    mockLookupService.lookup = jest.fn(async () => [
      { txid: exampleTXID, outputIndex: 0, history: 0 }
    ])
    mockStorageEngine.findOutputsByOutpoints = jest.fn(async () => [
      mockOutput,
      { ...mockOutput, txid: unrelatedTxid, beef: undefined }
    ])
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )

    await expect(engine.lookup({ service: 'Hello', query: {} })).rejects.toThrow(
      'was not requested'
    )
  })

  it('rejects mismatched transaction BEEF and unbound history relations', async () => {
    const unrelatedTxid = 'f'.repeat(64)
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )

    mockLookupService.lookup = jest.fn(async () => [
      { txid: unrelatedTxid, outputIndex: 0, history: 0 }
    ])
    mockStorageEngine.findOutput = jest.fn(async () => ({ ...mockOutput, txid: unrelatedTxid }))
    await expect(engine.lookup({ service: 'Hello', query: {} })).rejects.toThrow(
      'BEEF does not match its transaction ID'
    )

    mockLookupService.lookup = jest.fn(async () => [
      { txid: exampleTXID, outputIndex: 0, history: 1 }
    ])
    mockStorageEngine.findOutput = jest.fn(async () => ({
      ...mockOutput,
      outputsConsumed: [{ txid: unrelatedTxid, outputIndex: 0 }]
    }))
    await expect(engine.lookup({ service: 'Hello', query: {} })).rejects.toThrow(
      'relation is not an input'
    )
  })

  it('fails topic admission closed on unbound storage output and verdict results', async () => {
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )
    const logger = { ...console, error: jest.fn() }
    engine.logger = logger
    mockStorageEngine.findOutput = jest.fn(async () => mockOutput)

    await expect(engine.submit({ beef: exampleBeef, topics: ['Hello'] })).resolves.toEqual({
      Hello: { outputsToAdmit: [], coinsToRetain: [] }
    })
    expect(mockTopicManager.identifyAdmissibleOutputs).not.toHaveBeenCalled()
    expect(mockStorageEngine.markUTXOAsSpent).not.toHaveBeenCalled()
    expect(mockStorageEngine.insertOutput).not.toHaveBeenCalled()

    mockStorageEngine.doesAppliedTransactionExist = jest.fn(async () => ({}) as any)
    await expect(engine.submit({ beef: exampleBeef, topics: ['Hello'] })).resolves.toEqual({
      Hello: { outputsToAdmit: [], coinsToRetain: [] }
    })
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('invalid applied-transaction verdict')
    )
  })

  describe('submission transactions and lookup repair', () => {
    const submission = { beef: exampleBeef, topics: ['Hello'] }

    it('rolls back the whole submission and emits nothing when the second topic fails', async () => {
      const writes = new Set<string>()
      const abort = jest.fn()
      const onSteakReady = jest.fn()
      const manager = { ...mockTopicManager, abortAdmissibleOutputs: abort }
      const engine = new Engine(
        { Hello: manager, World: manager },
        { index: mockLookupService },
        mockStorageEngine,
        mockChainTracker
      )
      const apply = jest.fn(async (write: () => Promise<void>) => {
        try {
          await write()
        } catch (error) {
          writes.clear()
          throw error
        }
      })
      mockStorageEngine.withSubmissionTransaction = apply
      mockStorageEngine.findOutput = async (_id, _index, topic) => makePreviousOutput(topic)
      mockStorageEngine.markUTXOAsSpent = async (_id, _index, topic) => {
        writes.add(topic)
      }
      mockStorageEngine.insertAppliedTransaction = async ({ topic }) => {
        if (topic === 'World') throw new Error('apply interrupted')
      }
      await expect(
        engine.submit({ ...submission, topics: ['Hello', 'World'] }, onSteakReady)
      ).rejects.toThrow('apply interrupted')
      expect(writes.size).toBe(0)
      expect(apply).toHaveBeenCalledTimes(1)
      expect(abort).toHaveBeenCalledTimes(2)
      expect(mockStorageEngine.insertOutput).toHaveBeenCalledTimes(2)
      expect(mockLookupService.outputSpent).not.toHaveBeenCalled()
      expect(mockLookupService.outputAdmittedByTopic).not.toHaveBeenCalled()
      expect(mockLookupService.outputNoLongerRetainedInHistory).not.toHaveBeenCalled()
      expect(onSteakReady).not.toHaveBeenCalled()
    })

    it('honors the winning applied-row claim even when both engines validate a fresh transaction', async () => {
      const claims = new Set<string>()
      mockStorageEngine.withSubmissionTransaction = async write => await write()
      mockStorageEngine.claimAppliedTransaction = async ({ txid, topic }) => {
        const id = txid + topic
        if (claims.has(id)) return false
        claims.add(id)
        return true
      }
      mockStorageEngine.findOutput = async () => makePreviousOutput()
      const submit = async () => {
        const engine = new Engine(
          { Hello: mockTopicManager },
          { index: mockLookupService },
          mockStorageEngine,
          mockChainTracker
        )
        return (await engine.submit(submission)).Hello.outputsToAdmit
      }
      const answers = await Promise.all([submit(), submit()])
      expect(answers).toEqual(expect.arrayContaining([[0], []]))
      expect(mockTopicManager.identifyAdmissibleOutputs).toHaveBeenCalledTimes(2)
      expect(mockStorageEngine.markUTXOAsSpent).toHaveBeenCalledTimes(1)
      expect(mockStorageEngine.insertOutput).toHaveBeenCalledTimes(1)
      expect(mockStorageEngine.insertAppliedTransaction).not.toHaveBeenCalled()
      expect(mockLookupService.outputSpent).toHaveBeenCalledTimes(1)
      expect(mockLookupService.outputAdmittedByTopic).toHaveBeenCalledTimes(1)
    })

    it('claims in code-unit order across locales and keeps request order for successful callbacks', async () => {
      const topics = ['ä', 'z', 'a', 'Z']
      const claims: string[] = []
      const delivered: string[] = []
      mockStorageEngine.withSubmissionTransaction = async write => await write()
      mockStorageEngine.claimAppliedTransaction = async ({ topic }) => {
        claims.push(topic)
        return topic !== 'a'
      }
      const managers = Object.fromEntries(topics.map(topic => [topic, mockTopicManager]))
      const engine = new Engine(
        managers,
        {
          index: {
            ...mockLookupService,
            outputAdmittedByTopic: ({ topic }) => {
              delivered.push(topic)
            }
          }
        },
        mockStorageEngine,
        mockChainTracker
      )
      const steak = await engine.submit({ ...submission, topics })
      expect(claims).toEqual(['Z', 'a', 'z', 'ä'])
      expect(delivered).toEqual(['ä', 'z', 'Z'])
      expect(steak.a).toEqual({ outputsToAdmit: [], coinsToRetain: [] })
    })

    it('never delivers a claimed change if transaction commit fails', async () => {
      const engine = new Engine(
        { Hello: mockTopicManager },
        { index: mockLookupService },
        mockStorageEngine,
        mockChainTracker
      )
      const ready = jest.fn()
      mockStorageEngine.findOutput = async () => makePreviousOutput()
      mockStorageEngine.claimAppliedTransaction = async () => true
      mockStorageEngine.withSubmissionTransaction = async write => {
        await write()
        throw new Error('commit failed')
      }
      await expect(engine.submit(submission, ready)).rejects.toThrow('commit failed')
      expect(mockStorageEngine.insertOutput).toHaveBeenCalledTimes(1)
      expect(mockLookupService.outputSpent).not.toHaveBeenCalled()
      expect(mockLookupService.outputAdmittedByTopic).not.toHaveBeenCalled()
      expect(mockLookupService.outputNoLongerRetainedInHistory).not.toHaveBeenCalled()
      expect(ready).not.toHaveBeenCalled()
    })

    it('prunes a shared ancestor once when its last two consumers disappear together', async () => {
      const parent = { txid: 'aa'.repeat(32), outputIndex: 0 }
      const children = [0, 1].map(outputIndex => ({ txid: 'bb'.repeat(32), outputIndex }))
      let references = [...children]
      mockStorageEngine.findOutput = async (txid, outputIndex) => ({
        ...makePreviousOutput(),
        txid,
        outputIndex,
        spent: true,
        consumedBy: txid === parent.txid ? [...references] : [],
        outputsConsumed: txid === parent.txid ? [] : [parent]
      })
      mockStorageEngine.updateConsumedBy = async (_txid, _index, _topic, remaining) => {
        references = remaining
      }
      const engine = new Engine(
        { Hello: mockTopicManager },
        {},
        mockStorageEngine,
        mockChainTracker
      )
      const removed = jest.fn()
      await (engine as any).removeStaleOutputs(
        children.map(({ txid, outputIndex }) => ({
          txid,
          previousOutputIndex: outputIndex,
          inputIndex: outputIndex
        })),
        'Hello',
        exampleTXID,
        removed
      )
      expect(references).toEqual([])
      expect(mockStorageEngine.deleteOutput).toHaveBeenCalledTimes(3)
      expect(removed).toHaveBeenLastCalledWith({
        ...parent,
        topic: 'Hello',
        kind: 'outputNoLongerRetainedInHistory'
      })
    })

    it('rejects an unbound ancestor and only releases a verified parent reference', async () => {
      const current = makePreviousOutput()
      const parent = { txid: 'aa'.repeat(32), outputIndex: 0 }
      const storage = mockStorageEngine
      const engine = new Engine({ Hello: mockTopicManager }, {}, storage, mockChainTracker)
      const release = () => (engine as any).releaseAncestorReference(current, parent)
      storage.findOutput = async () => null
      await expect(release()).resolves.toBeUndefined()
      storage.findOutput = async () => ({ ...current, ...parent, topic: 'Other' })
      await expect(release()).rejects.toThrow('unbound historical ancestor')
      storage.findOutput = async () => ({ ...current, ...parent, consumedBy: [] })
      await expect(release()).resolves.toBeUndefined()
      expect(storage.updateConsumedBy).not.toHaveBeenCalled()
    })

    it('shares header resolution across topics, stopping at an unavailable height', async () => {
      const engine = new Engine(
        { Hello: mockTopicManager },
        {},
        mockStorageEngine,
        mockChainTracker
      )
      mockStorageEngine.withSubmissionTransaction = async write => await write()
      const record = { blockHeight: 5, blockHash: '11'.repeat(32) }
      const topics = [{ topic: 'Hello' }, { topic: 'Other' }]
      await expect((engine as any).prepareGapHeaders(topics, record)).resolves.toEqual(new Map())
      mockStorageEngine.findTopicAnchorTip = async topic => ({
        topic,
        blockHeight: 2,
        tac: 'aa'.repeat(32)
      })
      engine.topicAnchorHeaderResolver = jest.fn(async () => undefined)
      await expect((engine as any).prepareGapHeaders(topics, record)).resolves.toEqual(
        new Map([[3, undefined]])
      )
      expect(engine.topicAnchorHeaderResolver).toHaveBeenCalledTimes(1)
    })

    it('retains immediate notifications for irreversible legacy CRUD operations', async () => {
      const events: string[] = []
      const service = {
        ...mockLookupService,
        outputSpent: () => {
          events.push('spend')
        }
      }
      const engine = new Engine(
        { Hello: mockTopicManager },
        { service },
        mockStorageEngine,
        mockChainTracker
      )
      mockStorageEngine.findOutput = async () => makePreviousOutput()
      mockStorageEngine.insertOutput = async () => {
        events.push('failed insert')
        throw new Error('insert failed')
      }
      await expect(engine.submit(submission)).rejects.toThrow('insert failed')
      expect(events).toEqual(['spend', 'failed insert'])
    })

    it('resolves missing block headers outside the write transaction and uses newer anchors inside it', async () => {
      const log: string[] = []
      const stored = {
        topic: 'Hello',
        blockHash: '11'.repeat(32),
        blockHeight: 3,
        basmRoot: '00'.repeat(32),
        tac: '00'.repeat(32),
        admittedCount: 0
      }
      let inTransaction = false
      mockStorageEngine.withSubmissionTransaction = async write => {
        inTransaction = true
        log.push('begin')
        await write()
        log.push('commit')
      }
      mockStorageEngine.findTopicAnchorTip = async () => stored
      mockStorageEngine.findTopicBlockAnchor = async (_topic, height) => {
        if (height === 3) return stored
        if (height === 4 && inTransaction)
          return { ...stored, blockHeight: 4, blockHash: '44'.repeat(32) }
        return undefined
      }
      mockStorageEngine.findTopicBlockAnchors = async () => []
      mockStorageEngine.findAdmittedTransactionsForBlock = async () => []
      mockStorageEngine.upsertTopicBlockAnchor = async anchor => {
        log.push('write:' + anchor.blockHash.slice(0, 2))
      }
      const engine = new Engine(
        { Hello: mockTopicManager },
        {},
        mockStorageEngine,
        mockChainTracker
      )
      jest.spyOn(engine as any, 'buildAppliedTransactionRecord').mockResolvedValue({
        blockHash: '66'.repeat(32),
        blockHeight: 6,
        proven: true
      })
      engine.topicAnchorHeaderResolver = async blockHeight => {
        log.push('resolve:' + blockHeight)
        return { blockHeight, blockHash: '55'.repeat(32) }
      }
      await engine.submit(submission)
      expect(log).toEqual([
        'resolve:4',
        'resolve:5',
        'begin',
        'write:44',
        'write:55',
        'write:66',
        'commit'
      ])
    })

    it('reports only failed deliveries after commit with a stable repair key and never repeats an applied submission', async () => {
      const events: string[] = []
      const failures: LookupNotificationFailure[] = []
      const serviceFailure = new Error('lookup unavailable')
      const fail = async (): Promise<void> => {
        throw serviceFailure
      }
      const engine = new Engine(
        { Hello: mockTopicManager },
        {
          healthy: mockLookupService,
          faulty: {
            ...mockLookupService,
            outputSpent: fail,
            outputNoLongerRetainedInHistory: fail,
            outputAdmittedByTopic: fail
          }
        },
        mockStorageEngine,
        mockChainTracker
      )
      engine.logger = { ...console, error: jest.fn() }
      mockStorageEngine.findOutput = async () => makePreviousOutput()
      mockStorageEngine.withSubmissionTransaction = async write => {
        await write()
        events.push('commit')
      }
      engine.onLookupNotificationFailed = async (failure, error) => {
        if (error === serviceFailure) failures.push(failure)
        events.push(failure.kind)
        throw new Error('reporter unavailable')
      }
      const steak = await engine.submit(
        submission,
        () => events.push('ready'),
        'current-tx',
        [1, 2]
      )
      expect(steak.Hello.outputsToAdmit).toEqual([0])
      const kinds = ['outputSpent', 'outputNoLongerRetainedInHistory', 'outputAdmittedByTopic']
      expect(events).toEqual(['commit', ...kinds, 'ready'])
      expect(failures).toEqual(
        kinds.map(kind => {
          const txid = kind === 'outputAdmittedByTopic' ? exampleTXID : examplePreviousTXID
          return {
            service: 'faulty',
            kind,
            txid,
            outputIndex: 0,
            topic: 'Hello',
            submissionTxid: exampleTXID,
            repairKey: JSON.stringify(['faulty', kind, 'Hello', txid, 0, exampleTXID])
          }
        })
      )
      expect(engine.logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Error in onLookupNotificationFailed reporter')
      )
      mockStorageEngine.doesAppliedTransactionExist = async () => true
      await engine.submit(submission)
      expect(events).toEqual(['commit', ...kinds, 'ready'])
      expect(mockLookupService.outputSpent).toHaveBeenCalledTimes(1)
      expect(mockLookupService.outputAdmittedByTopic).toHaveBeenCalledTimes(1)
      expect(mockLookupService.outputNoLongerRetainedInHistory).toHaveBeenCalledTimes(1)
    })
  })

  describe('onTopicFailed', () => {
    it('reports a per-topic validation failure without changing the STEAK', async () => {
      const failure = new Error('manager rejected the transaction')
      mockTopicManager.identifyAdmissibleOutputs = jest.fn(async () => {
        throw failure
      })
      const engine = new Engine(
        { Hello: mockTopicManager },
        { Hello: mockLookupService },
        mockStorageEngine,
        mockChainTracker
      )
      engine.logger = { ...console, error: jest.fn() }
      const onTopicFailed = jest.fn()
      engine.onTopicFailed = onTopicFailed

      await expect(engine.submit({ beef: exampleBeef, topics: ['Hello'] })).resolves.toEqual({
        Hello: { outputsToAdmit: [], coinsToRetain: [] }
      })
      expect(onTopicFailed).toHaveBeenCalledTimes(1)
      expect(onTopicFailed).toHaveBeenCalledWith('Hello', failure, {
        txid: exampleTXID,
        mode: 'current-tx'
      })
      expect(mockStorageEngine.insertOutput).not.toHaveBeenCalled()
    })

    it('is not invoked for a duplicate or a successful admission', async () => {
      const engine = new Engine(
        { Hello: mockTopicManager },
        {},
        mockStorageEngine,
        mockChainTracker
      )
      const onTopicFailed = jest.fn()
      engine.onTopicFailed = onTopicFailed

      await engine.submit({ beef: exampleBeef, topics: ['Hello'] })
      expect(mockStorageEngine.insertOutput).toHaveBeenCalled()

      mockStorageEngine.doesAppliedTransactionExist = jest.fn(async () => true)
      await expect(engine.submit({ beef: exampleBeef, topics: ['Hello'] })).resolves.toEqual({
        Hello: { outputsToAdmit: [], coinsToRetain: [] }
      })
      expect(onTopicFailed).not.toHaveBeenCalled()
    })

    it('contains a throwing reporter so submit still resolves', async () => {
      mockTopicManager.identifyAdmissibleOutputs = jest.fn(async () => {
        throw new Error('manager rejected the transaction')
      })
      const engine = new Engine(
        { Hello: mockTopicManager },
        {},
        mockStorageEngine,
        mockChainTracker
      )
      const logger = { ...console, error: jest.fn() }
      engine.logger = logger
      engine.onTopicFailed = jest.fn(() => {
        throw new Error('reporter exploded')
      })

      await expect(engine.submit({ beef: exampleBeef, topics: ['Hello'] })).resolves.toEqual({
        Hello: { outputsToAdmit: [], coinsToRetain: [] }
      })
      expect(engine.onTopicFailed).toHaveBeenCalledTimes(1)
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Error in onTopicFailed reporter')
      )
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('reporter exploded'))
    })
  })

  it('deduplicates stored consumer relations by outpoint value', async () => {
    const engine = new Engine({ Hello: mockTopicManager }, {}, mockStorageEngine, mockChainTracker)
    const consumer = { txid: exampleTXID, outputIndex: 0 }
    mockStorageEngine.findOutput = jest.fn(async () => ({
      ...makePreviousOutput(),
      consumedBy: [{ ...consumer }]
    }))

    await (engine as any).updateConsumedOutput(
      { txid: examplePreviousTXID, outputIndex: 0 },
      [{ ...consumer }],
      'Hello'
    )

    expect(mockStorageEngine.updateConsumedBy).toHaveBeenCalledWith(
      examplePreviousTXID,
      0,
      'Hello',
      [consumer]
    )
  })

  it('copies service registries without prototypes or inherited dispatch entries', async () => {
    const managers = Object.assign(Object.create({ inherited: mockTopicManager }), {
      Hello: mockTopicManager
    })
    const lookupServices = Object.assign(Object.create({ inherited: mockLookupService }), {
      Hello: mockLookupService
    })
    const engine = new Engine(managers, lookupServices, mockStorageEngine, mockChainTracker)

    expect(Object.getPrototypeOf(engine.managers)).toBeNull()
    expect(Object.getPrototypeOf(engine.lookupServices)).toBeNull()
    expect(Object.keys(engine.managers)).toEqual(['Hello'])
    expect(Object.keys(engine.lookupServices)).toEqual(['Hello'])
    await expect(engine.getDocumentationForTopicManager('toString')).resolves.toBe(
      'No documentation found!'
    )
    await expect(engine.lookup({ service: 'toString', query: {} })).rejects.toThrow(
      'Lookup service not found'
    )
  })

  it('bounds and copies public component metadata without invoking accessors', async () => {
    const nameGetter = jest.fn(() => 'Unsafe Service')
    const accessorMetadata = Object.create(null)
    Object.defineProperty(accessorMetadata, 'name', { enumerable: true, get: nameGetter })
    Object.defineProperty(accessorMetadata, 'shortDescription', {
      enumerable: true,
      value: 'Description'
    })
    mockTopicManager.getMetaData = jest.fn(async () => ({
      name: 'x'.repeat(257),
      shortDescription: 'Description'
    }))
    mockLookupService.getMetaData = jest.fn(async () => accessorMetadata)
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )

    await expect(engine.listTopicManagers()).resolves.toEqual({
      Hello: { name: 'Hello', shortDescription: 'No topical tagline.' }
    })
    await expect(engine.listLookupServiceProviders()).resolves.toEqual({
      Hello: { name: 'Hello', shortDescription: 'No lookup service tagline.' }
    })
    expect(nameGetter).not.toHaveBeenCalled()
  })

  it('normalizes safe metadata URLs and rejects oversized documentation', async () => {
    mockTopicManager.getMetaData = jest.fn(async () => ({
      name: 'Mock Manager',
      shortDescription: 'Description',
      iconURL: 'https://example.com:443/icon.png',
      informationURL: 'https://example.com/docs'
    }))
    mockLookupService.getDocumentation = jest.fn(async () => 'x'.repeat(1024 * 1024 + 1))
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )

    await expect(engine.listTopicManagers()).resolves.toEqual({
      Hello: {
        name: 'Mock Manager',
        shortDescription: 'Description',
        iconURL: 'https://example.com/icon.png',
        informationURL: 'https://example.com/docs'
      }
    })
    await expect(engine.getDocumentationForLookupServiceProvider('Hello')).rejects.toThrow(
      'at most 1048576 bytes'
    )
  })

  it.each([
    ['null metadata', null],
    ['array metadata', []],
    ['missing name', { shortDescription: 'Description' }],
    ['missing description', { name: 'Manager' }],
    [
      'malformed icon URL',
      { name: 'Manager', shortDescription: 'Description', iconURL: 'not a URL' }
    ],
    [
      'credentialed information URL',
      {
        name: 'Manager',
        shortDescription: 'Description',
        informationURL: 'https://user:secret@example.com'
      }
    ],
    [
      'header-unsafe version',
      { name: 'Manager', shortDescription: 'Description', version: '1.0\nforged' }
    ]
  ])('contains hostile component metadata: %s', async (_label, metadata) => {
    mockTopicManager.getMetaData = jest.fn(async () => metadata as any)
    const engine = new Engine({ Hello: mockTopicManager }, {}, mockStorageEngine, mockChainTracker)

    await expect(engine.listTopicManagers()).resolves.toEqual({
      Hello: { name: 'Hello', shortDescription: 'No topical tagline.' }
    })
  })

  it('retains valid optional metadata and enforces documentation types', async () => {
    mockTopicManager.getMetaData = jest.fn(async () => ({
      name: 'Manager',
      shortDescription: '',
      version: '1.2.3',
      iconURL: 'http://docs.example/icon.png'
    }))
    mockTopicManager.getDocumentation = jest.fn(async () => 'bounded documentation')
    mockLookupService.getDocumentation = jest.fn(async () => ({ secret: true }) as any)
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      mockStorageEngine,
      mockChainTracker
    )

    await expect(engine.listTopicManagers()).resolves.toEqual({
      Hello: {
        name: 'Manager',
        shortDescription: '',
        version: '1.2.3',
        iconURL: 'http://docs.example/icon.png'
      }
    })
    await expect(engine.getDocumentationForTopicManager('Hello')).resolves.toBe(
      'bounded documentation'
    )
    await expect(engine.getDocumentationForLookupServiceProvider('Hello')).rejects.toThrow(
      'must be a string'
    )
  })

  it('rejects oversized component registries before retaining them', () => {
    const managers = Object.fromEntries(
      Array.from({ length: 10_001 }, (_, index) => [`tm_${index}`, mockTopicManager])
    )

    expect(() => new Engine(managers, {}, mockStorageEngine, mockChainTracker)).toThrow(
      'more than 10000 entries'
    )
  })

  it('rejects reserved registry and sync-configuration names', () => {
    const reservedManagers = Object.create(null)
    reservedManagers.__proto__ = mockTopicManager
    const reservedSync = Object.create(null)
    reservedSync.constructor = 'SHIP'

    expect(() => new Engine(reservedManagers, {}, mockStorageEngine, mockChainTracker)).toThrow(
      'reserved object property name'
    )
    expect(
      () =>
        new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          reservedSync
        )
    ).toThrow('reserved object property name')
  })

  it('rejects non-record registries and undefined sync entries', () => {
    expect(() => new Engine(null as any, {}, mockStorageEngine, mockChainTracker)).toThrow(
      'Topic manager registry must be an object'
    )
    expect(() => new Engine({}, [] as any, mockStorageEngine, mockChainTracker)).toThrow(
      'Lookup service registry must be an object'
    )
    expect(
      () =>
        new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { Hello: undefined as any }
        )
    ).toThrow('Sync configuration Hello is invalid')
  })

  it('validates and copy-isolates tracker and sync configuration lists', () => {
    const endpoints = ['https://peer.example']
    const engine = new Engine(
      { Hello: mockTopicManager },
      {},
      mockStorageEngine,
      mockChainTracker,
      undefined,
      ['tracker.example'],
      ['lookup.example'],
      undefined,
      undefined,
      { Hello: endpoints }
    )
    endpoints.push('https://mutated.example')

    expect(engine.syncConfiguration?.Hello).toEqual(['https://peer.example'])
    expect(
      () =>
        new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { Hello: { endpoint: 'https://peer.example' } } as any
        )
    ).toThrow('must be an array')
    expect(
      () =>
        new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker,
          undefined,
          ['bad\ntracker']
        )
    ).toThrow('SHIP trackers[0] is invalid')
  })

  it('engine.syncAdvertisements should return void when invalid hostingURL is provided', async () => {
    for (const url of invalidHostingUrls) {
      const engine = new Engine(
        { tm_helloworld: mockTopicManager },
        { ls_helloworld: mockLookupService },
        mockStorageEngine,
        mockChainTracker,
        url, // Invalid hostingURL
        ['tracker1'], // shipTrackers
        ['tracker2'], // slapTrackers
        undefined,
        mockAdvertiser,
        undefined
      )

      engine.submit = engineSubmit

      // Call the method that would normally trigger syncAdvertisements
      const result = await engine.syncAdvertisements()

      expect(result).toBeUndefined()

      // Verify that Advertiser methods are NOT called
      expect(mockAdvertiser.createAdvertisements).not.toHaveBeenCalled()
      expect(mockAdvertiser.findAllAdvertisements).not.toHaveBeenCalledWith('SHIP') // Assuming 'SHIP' is expected
    }
  })

  it('should allow engine.syncAdvertisements to proceed with valid hostingURLs', async () => {
    const mockAdvertiser: Advertiser = {
      createAdvertisements: jest
        .fn()
        .mockResolvedValue({ tag: 'MOCK_TAG', data: Buffer.from('mock data') }),
      findAllAdvertisements: jest.fn().mockResolvedValue([]),
      revokeAdvertisements: jest
        .fn()
        .mockResolvedValue({ tag: 'MOCK_REVOKE_TAG', data: Buffer.from('revocation data') }),
      parseAdvertisement: jest.fn().mockReturnValue({
        protocol: 'SHIP',
        topicOrServiceName: 'mock-topic',
        timestamp: Date.now()
      })
    }

    for (const url of validHostingUrls) {
      mockAdvertiser.createAdvertisements.mockClear()
      mockAdvertiser.findAllAdvertisements.mockClear()
      engineSubmit.mockClear()
      const engine = new Engine(
        { tm_helloworld: mockTopicManager },
        { ls_helloworld: mockLookupService },
        mockStorageEngine,
        mockChainTracker,
        url, // Valid hostingURL
        ['tracker1'], // shipTrackers
        ['tracker2'], // slapTrackers
        undefined,
        mockAdvertiser, // Pass the mock Advertiser
        undefined
      )

      engine.submit = engineSubmit
      await engine.syncAdvertisements()
      expect(engine.submit).toHaveBeenCalled()

      // Verify that Advertiser methods are called
      expect(mockAdvertiser.createAdvertisements).toHaveBeenCalled()
      expect(mockAdvertiser.findAllAdvertisements).toHaveBeenCalledWith('SHIP') // Assuming 'SHIP' is expected
    }
  })

  it('rejects unbound or malformed current advertisements before wallet mutation', async () => {
    const advertiser: Advertiser = {
      createAdvertisements: jest.fn(),
      revokeAdvertisements: jest.fn(),
      findAllAdvertisements: jest.fn(async () => [
        {
          protocol: 'SHIP',
          identityKey: '02' + '11'.repeat(32),
          domain: 'https://example.com',
          topicOrService: 'tm_helloworld'
        }
      ]),
      parseAdvertisement: jest.fn()
    }
    const engine = new Engine(
      { tm_helloworld: mockTopicManager },
      {},
      mockStorageEngine,
      mockChainTracker,
      'https://example.com',
      undefined,
      undefined,
      undefined,
      advertiser
    )

    await expect(engine.syncAdvertisements()).rejects.toThrow('invalid identity, domain, or BEEF')
    expect(advertiser.createAdvertisements).not.toHaveBeenCalled()
    expect(advertiser.revokeAdvertisements).not.toHaveBeenCalled()
  })

  it.each([
    ['a non-array response', null, 'invalid or oversized advertisement set'],
    ['a null entry', [null], 'Advertisement[0] is invalid'],
    ['the wrong protocol', [{ protocol: 'SLAP' }], 'Advertisement[0] has the wrong protocol'],
    [
      'a reserved component name',
      [
        {
          protocol: 'SHIP',
          topicOrService: '__proto__',
          identityKey: `02${'11'.repeat(32)}`,
          domain: 'https://example.com',
          beef: exampleBeef,
          outputIndex: 0
        }
      ],
      'reserved object property name'
    ],
    [
      'an output outside its transaction',
      [
        {
          protocol: 'SHIP',
          topicOrService: 'tm_test',
          identityKey: `02${'11'.repeat(32)}`,
          domain: 'https://example.com',
          beef: exampleBeef,
          outputIndex: 1
        }
      ],
      'outside its transaction'
    ]
  ])('rejects an advertiser response with %s', (_label, advertisements, message) => {
    const engine = new Engine({}, {}, mockStorageEngine, mockChainTracker)

    expect(() =>
      (engine as any).validateCurrentAdvertisements(advertisements, 'SHIP', mockAdvertiser)
    ).toThrow(message as string)
  })

  it('binds every accepted advertisement field to the transaction metadata', () => {
    const advertiser: Advertiser = {
      ...mockAdvertiser,
      parseAdvertisement: jest.fn(() => ({
        protocol: 'SHIP',
        identityKey: `02${'22'.repeat(32)}`,
        topicOrService: 'tm_test',
        domain: 'https://example.com'
      }))
    }
    const advertisement = {
      protocol: 'SHIP',
      topicOrService: 'tm_test',
      identityKey: `02${'11'.repeat(32)}`,
      domain: 'https://example.com',
      beef: exampleBeef,
      outputIndex: 0
    }
    const engine = new Engine({}, {}, mockStorageEngine, mockChainTracker)

    expect(() =>
      (engine as any).validateCurrentAdvertisements([advertisement], 'SHIP', advertiser)
    ).toThrow('metadata does not match its BEEF')
  })

  it('caps current advertisement cardinality before parsing attacker-controlled entries', () => {
    const parseAdvertisement = jest.fn()
    const advertiser = { ...mockAdvertiser, parseAdvertisement }
    const engine = new Engine({}, {}, mockStorageEngine, mockChainTracker)

    expect(() =>
      (engine as any).validateCurrentAdvertisements(Array(10_001).fill(null), 'SHIP', advertiser)
    ).toThrow('invalid or oversized advertisement set')
    expect(parseAdvertisement).not.toHaveBeenCalled()
  })

  it('refreshes old unproven transaction proofs before eviction', async () => {
    const storage = {
      ...mockStorageEngine,
      findUnprovenAppliedTransactions: jest.fn(async () => [
        {
          txid: exampleTXID,
          topic: 'Hello',
          firstSeenHeight: 799000,
          outputs: [{ txid: exampleTXID, outputIndex: 0 }]
        }
      ])
    }
    const engine = new Engine(
      { tm_helloworld: mockTopicManager },
      { ls_helloworld: mockLookupService },
      storage,
      mockChainTracker,
      'https://example.com'
    )
    const merklePath = {} as any
    ;(engine as any).handleNewMerkleProof = jest.fn(async () => undefined)

    const report = await engine.refreshUnprovenTransactionProofs({
      thresholdBlocks: 144,
      proofProvider: jest.fn(async () => ({ merklePath, blockHeight: 799900 }))
    })

    expect(report.refreshedTransactions).toBe(1)
    expect(report.missingProofs).toBe(0)
    expect((engine as any).handleNewMerkleProof).toHaveBeenCalledWith(
      exampleTXID,
      merklePath,
      799900
    )
    expect(storage.findUnprovenAppliedTransactions).toHaveBeenCalledWith(799856, undefined, {
      maxCandidates: 10000,
      maxOutputs: 100000
    })
  })

  it('rejects unsafe unproven-maintenance thresholds and storage candidates', async () => {
    expect(
      () =>
        new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          false,
          '[TEST]',
          false,
          undefined,
          console,
          true,
          undefined,
          false,
          0
        )
    ).toThrow('thresholdBlocks')

    const storage = {
      ...mockStorageEngine,
      findUnprovenAppliedTransactions: jest.fn(async () => [
        {
          txid: exampleTXID,
          topic: 'Other',
          firstSeenHeight: 799000,
          outputs: [{ txid: exampleTXID, outputIndex: 0 }]
        }
      ]),
      deleteAppliedTransaction: jest.fn(async () => undefined)
    }
    const engine = new Engine(
      { Hello: mockTopicManager },
      { Hello: mockLookupService },
      storage,
      mockChainTracker
    )

    await expect(engine.evictUnprovenTransactions({ thresholdBlocks: -1 })).rejects.toThrow(
      'thresholdBlocks'
    )
    await expect(
      engine.refreshUnprovenTransactionProofs({
        topic: 'Hello',
        proofProvider: jest.fn(async () => undefined)
      })
    ).rejects.toThrow('different topic')
    expect(storage.deleteAppliedTransaction).not.toHaveBeenCalled()
    expect(mockLookupService.outputEvicted).not.toHaveBeenCalled()
  })

  it('evicts provider-invalidated applied transactions', async () => {
    const deleteAppliedTransaction = jest.fn(async () => undefined)
    const deleteOutput = jest.fn(async () => undefined)
    const engine = new Engine(
      { tm_helloworld: mockTopicManager },
      { ls_helloworld: mockLookupService },
      {
        ...mockStorageEngine,
        findOutputsForTransaction: jest.fn(async () => [
          {
            ...mockOutput,
            topic: 'Hello'
          }
        ]),
        deleteOutput,
        deleteAppliedTransaction
      },
      mockChainTracker,
      'https://example.com'
    )

    const report = await engine.evictAppliedTransaction(exampleTXID, {
      reason: 'DOUBLE_SPEND_ATTEMPTED'
    })

    expect(report.evictedTransactions).toBe(1)
    expect(report.evictedOutputs).toBe(1)
    expect(mockLookupService.outputEvicted).toHaveBeenCalledWith(exampleTXID, 0)
    expect(deleteOutput).toHaveBeenCalledWith(exampleTXID, 0, 'Hello')
    expect(deleteAppliedTransaction).toHaveBeenCalledWith(exampleTXID, 'Hello')
  })

  it('rejects unbound or oversized provider-eviction data before mutation', async () => {
    const deleteAppliedTransaction = jest.fn(async () => undefined)
    const deleteOutput = jest.fn(async () => undefined)
    const storage = {
      ...mockStorageEngine,
      findOutputsForTransaction: jest.fn(async () => [
        {
          ...mockOutput,
          txid: '11'.repeat(32),
          topic: 'Hello'
        }
      ]),
      deleteOutput,
      deleteAppliedTransaction
    }
    const engine = new Engine(
      { tm_helloworld: mockTopicManager },
      { ls_helloworld: mockLookupService },
      storage,
      mockChainTracker
    )

    await expect(engine.evictAppliedTransaction(exampleTXID)).rejects.toThrow(
      'different transaction'
    )
    await expect(engine.evictAppliedTransaction('not-a-txid')).rejects.toThrow(
      'must be 32 bytes of hex'
    )
    await expect(
      engine.evictAppliedTransaction(exampleTXID, { reason: 'x'.repeat(1025) })
    ).rejects.toThrow('bounded string')
    expect(deleteOutput).not.toHaveBeenCalled()
    expect(deleteAppliedTransaction).not.toHaveBeenCalled()
    expect(mockLookupService.outputEvicted).not.toHaveBeenCalled()
  })

  it('validates reorg input and storage rows before demoting state', async () => {
    const demote = jest.fn(async () => undefined)
    const storage = {
      ...mockStorageEngine,
      findProvenAppliedTransactionsByBlockHash: jest.fn(async () => [
        { txid: exampleTXID, topic: 'Hello', blockHeight: 99 }
      ]),
      demoteAppliedTransactionToUnproven: demote,
      findTopicBlockAnchors: jest.fn(async () => []),
      upsertTopicBlockAnchor: jest.fn(async () => undefined)
    }
    const engine = new Engine({ Hello: mockTopicManager }, {}, storage, mockChainTracker)

    await expect(
      engine.handleReorg({
        orphanedBlockHashes: ['not-a-hash'],
        rebuildFromHeight: 100,
        newTipHeight: 101
      })
    ).rejects.toThrow('32 bytes of hex')
    await expect(
      engine.handleReorg({
        orphanedBlockHashes: ['11'.repeat(32)],
        rebuildFromHeight: 100,
        newTipHeight: 101
      })
    ).rejects.toThrow('outside the rebuild range')
    await expect(engine.revalidateRecentAnchors(0)).rejects.toThrow('depth')
    expect(demote).not.toHaveBeenCalled()
  })

  it.each([
    ['a non-object header', null],
    ['a mismatched height', { blockHeight: 6, blockHash: '11'.repeat(32) }],
    ['an invalid block hash', { blockHeight: 5, blockHash: 'bad' }],
    [
      'a mismatched Merkle root',
      { blockHeight: 5, blockHash: '11'.repeat(32), merkleRoot: '22'.repeat(32) }
    ]
  ])('contains a header resolver returning %s', async (_label, header) => {
    const logger = { ...console, warn: jest.fn() }
    const engine = new Engine(
      {},
      {},
      mockStorageEngine,
      mockChainTracker,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      '[TEST]',
      false,
      undefined,
      logger
    )
    engine.topicAnchorHeaderResolver = jest.fn(async () => header as any)

    await expect((engine as any).resolveBlockHash(5, '33'.repeat(32))).resolves.toBeUndefined()
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('height=5'))
  })

  it('accepts a resolver header bound to the requested height and Merkle root', async () => {
    const engine = new Engine({}, {}, mockStorageEngine, mockChainTracker)
    engine.topicAnchorHeaderResolver = jest.fn(async blockHeight => ({
      blockHeight,
      blockHash: '11'.repeat(32),
      merkleRoot: '22'.repeat(32)
    }))

    await expect((engine as any).resolveBlockHash(5, '22'.repeat(32))).resolves.toBe(
      '11'.repeat(32)
    )
  })

  it('recomputes a bounded anchor range from validated stored anchor state', async () => {
    const storedAnchor = {
      topic: 'Hello',
      blockHeight: 10,
      blockHash: '11'.repeat(32),
      basmRoot: '22'.repeat(32),
      admittedCount: 1,
      tac: '33'.repeat(32)
    }
    const rebuiltAnchor = { ...storedAnchor, tac: '44'.repeat(32) }
    const storage = {
      ...mockStorageEngine,
      findAdmittedTransactionsForBlock: jest.fn(async () => []),
      upsertTopicBlockAnchor: jest.fn(async () => undefined),
      findTopicBlockAnchor: jest
        .fn<() => Promise<typeof storedAnchor | undefined>>()
        .mockResolvedValueOnce(storedAnchor)
        .mockResolvedValueOnce(rebuiltAnchor),
      findTopicAnchorTip: jest.fn(async () => ({
        topic: 'Hello',
        blockHeight: 12,
        blockHash: '55'.repeat(32),
        basmRoot: '66'.repeat(32),
        admittedCount: 0,
        tac: '77'.repeat(32)
      }))
    }
    const engine = new Engine({ Hello: mockTopicManager }, {}, storage, mockChainTracker)
    const rebuild = jest.fn(async () => undefined)
    ;(engine as any).rebuildTopicAnchorChain = rebuild

    await expect((engine as any).recomputeTopicBlockAnchor('Hello', 10)).resolves.toEqual(
      rebuiltAnchor
    )
    expect(rebuild).toHaveBeenCalledWith(
      'Hello',
      10,
      12,
      new Map([[10, storedAnchor.blockHash]]),
      false,
      undefined
    )
  })

  it('uses an explicit block hash for a new anchor and stops when none is available', async () => {
    const storage = {
      ...mockStorageEngine,
      findAdmittedTransactionsForBlock: jest.fn(async () => []),
      upsertTopicBlockAnchor: jest.fn(async () => undefined),
      findTopicBlockAnchor: jest.fn(async () => undefined),
      findTopicAnchorTip: jest.fn(async () => undefined)
    }
    const engine = new Engine({ Hello: mockTopicManager }, {}, storage, mockChainTracker)
    const rebuild = jest.fn(async () => undefined)
    ;(engine as any).rebuildTopicAnchorChain = rebuild

    await expect(
      (engine as any).recomputeTopicBlockAnchor('Hello', 10, '11'.repeat(32))
    ).resolves.toBeUndefined()
    expect(rebuild).toHaveBeenCalledWith(
      'Hello',
      10,
      10,
      new Map([[10, '11'.repeat(32)]]),
      false,
      undefined
    )

    rebuild.mockClear()
    await expect((engine as any).recomputeTopicBlockAnchor('Hello', 10)).resolves.toBeUndefined()
    expect(rebuild).not.toHaveBeenCalled()
    await expect(
      (engine as any).recomputeTopicBlockAnchor('Hello', 10, 'not-a-hash')
    ).rejects.toThrow('BASM block hash')
  })

  it('advances only an established anchor chain below the requested tip', async () => {
    const storage = {
      ...mockStorageEngine,
      upsertTopicBlockAnchor: jest.fn(async () => undefined),
      findTopicAnchorTip: jest.fn(async () => ({
        topic: 'Hello',
        blockHeight: 2,
        blockHash: '11'.repeat(32),
        basmRoot: '22'.repeat(32),
        admittedCount: 0,
        tac: '33'.repeat(32)
      }))
    }
    const engine = new Engine({ Hello: mockTopicManager }, {}, storage, mockChainTracker)
    const rebuild = jest.fn(async () => undefined)
    ;(engine as any).rebuildTopicAnchorChain = rebuild

    await engine.advanceTopicAnchorChains(4)
    expect(rebuild).toHaveBeenCalledWith('Hello', 3, 4)
  })

  it.each([new Error('height unavailable'), 'hostile height provider'])(
    'contains current-height provider failure %#',
    async failure => {
      const logger = { ...console, warn: jest.fn() }
      const storage = {
        ...mockStorageEngine,
        findTopicAnchorTip: jest.fn(),
        upsertTopicBlockAnchor: jest.fn()
      }
      const engine = new Engine(
        { Hello: mockTopicManager },
        {},
        storage,
        {
          ...mockChainTracker,
          currentHeight: jest.fn(async () => {
            throw failure
          })
        },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        '[TEST]',
        false,
        undefined,
        logger
      )

      await expect(engine.advanceTopicAnchorChains()).resolves.toBeUndefined()
      expect(storage.findTopicAnchorTip).not.toHaveBeenCalled()
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(failure instanceof Error ? failure.message : String(failure))
      )
    }
  )

  it('Uses SHIP sync configuration by default if no syncConfiguration was provided', () => {
    const engine = new Engine(
      { tm_helloworld: mockTopicManager },
      { ls_helloworld: mockLookupService },
      mockStorageEngine,
      mockChainTracker,
      undefined, // hostingURL
      ['tracker1'], // shipTrackers
      ['tracker2'], // slapTrackers
      undefined,
      undefined,
      undefined
    )

    expect(engine.syncConfiguration).toEqual({ tm_helloworld: 'SHIP' })
  })

  it('Does not set sync method to "SHIP" for topic managers set to false in the syncConfiguration', () => {
    const syncConfiguration: SyncConfiguration = { tm_helloworld: false }
    const engine = new Engine(
      { tm_helloworld: mockTopicManager },
      { ls_helloworld: mockLookupService },
      mockStorageEngine,
      mockChainTracker,
      undefined, // hostingURL
      ['tracker1'], // shipTrackers
      ['tracker2'], // slapTrackers
      undefined,
      undefined,
      syncConfiguration
    )

    expect(engine.syncConfiguration).toEqual({ tm_helloworld: false })
  })

  it('Combines existing trackers with provided shipTrackers and slapTrackers, ensuring no duplicates', () => {
    const syncConfiguration: SyncConfiguration = {
      tm_ship: ['existingTracker1'],
      tm_slap: ['existingTracker2']
    }
    const engine = new Engine(
      { tm_ship: mockTopicManager, tm_slap: mockTopicManager },
      { ls_ship: mockLookupService, ls_slap: mockLookupService },
      mockStorageEngine,
      mockChainTracker,
      undefined, // hostingURL
      ['tracker1', 'existingTracker1'], // shipTrackers
      ['tracker2', 'existingTracker2'], // slapTrackers
      undefined,
      undefined,
      syncConfiguration
    )

    expect(engine.syncConfiguration).toEqual({
      tm_ship: ['existingTracker1', 'tracker1'],
      tm_slap: ['existingTracker2', 'tracker2']
    })
  })

  it('Sets undefined topic managers in syncConfiguration to sync method of "SHIP" by default', () => {
    const syncConfiguration: SyncConfiguration = { tm_helloworld: 'SHIP' }
    const engine = new Engine(
      { tm_helloworld: mockTopicManager, tm_ship: mockTopicManager, tm_slap: mockTopicManager },
      { ls_helloworld: mockLookupService, ls_ship: mockLookupService, ls_slap: mockLookupService },
      mockStorageEngine,
      mockChainTracker,
      undefined, // hostingURL
      ['tracker1'], // shipTrackers
      ['tracker2'], // slapTrackers
      undefined,
      undefined,
      syncConfiguration
    )

    expect(engine.syncConfiguration).toEqual({
      tm_helloworld: 'SHIP',
      tm_ship: ['tracker1'],
      tm_slap: ['tracker2']
    })
  })

  it('synchronizes configured GASP peers sequentially, excludes itself, and persists progress', async () => {
    const logger = {
      ...console,
      info: jest.fn(),
      error: jest.fn()
    }
    const engine = new Engine(
      { tm_helloworld: mockTopicManager },
      { ls_helloworld: mockLookupService },
      mockStorageEngine,
      mockChainTracker,
      'https://self.example',
      undefined,
      undefined,
      undefined,
      undefined,
      {
        tm_helloworld: ['https://first.example', 'https://self.example', 'https://second.example']
      },
      false,
      '[OVERLAY_ENGINE] ',
      false,
      undefined,
      logger
    )
    mockStorageEngine.getLastInteraction = jest.fn(async () => 10)
    const sync = jest.spyOn(GASP.prototype, 'sync').mockImplementation(async function () {
      this.lastInteraction = 20
    })

    await engine.startGASPSync()

    expect(sync.mock.calls).toEqual([
      ['https://first.example', 10000],
      ['https://second.example', 10000]
    ])
    expect(mockStorageEngine.updateLastInteraction).toHaveBeenCalledTimes(2)
    expect(mockStorageEngine.updateLastInteraction).toHaveBeenNthCalledWith(
      1,
      'https://first.example',
      'tm_helloworld',
      20
    )
    expect(mockStorageEngine.updateLastInteraction).toHaveBeenNthCalledWith(
      2,
      'https://second.example',
      'tm_helloworld',
      20
    )
  })

  it('isolates a failed GASP peer and continues with the remaining peers', async () => {
    const logger = {
      ...console,
      info: jest.fn(),
      error: jest.fn()
    }
    const engine = new Engine(
      { tm_helloworld: mockTopicManager },
      { ls_helloworld: mockLookupService },
      mockStorageEngine,
      mockChainTracker,
      'https://self.example',
      undefined,
      undefined,
      undefined,
      undefined,
      {
        tm_helloworld: ['https://failed.example', 'https://healthy.example']
      },
      false,
      '[OVERLAY_ENGINE] ',
      false,
      undefined,
      logger
    )
    mockStorageEngine.getLastInteraction = jest
      .fn()
      .mockRejectedValueOnce(new Error('peer unavailable'))
      .mockResolvedValueOnce(5)
    const sync = jest.spyOn(GASP.prototype, 'sync').mockResolvedValue()

    await expect(engine.startGASPSync()).resolves.toBeUndefined()

    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith('https://healthy.example', 10000)
    expect(logger.error).toHaveBeenCalledWith(
      '[GASP SYNC] Sync failed for topic "tm_helloworld" with peer "https://failed.example"',
      expect.any(Error)
    )
  })

  it('uses only signature-authenticated one-satoshi SHIP endpoints for GASP sync', async () => {
    const makeSHIP = async (
      signingKey: PrivateKey,
      claimedIdentity: string,
      domain: string,
      satoshis = 1,
      topic = 'tm_helloworld'
    ): Promise<number[]> => {
      const wallet = new ProtoWallet(signingKey)
      const lockingScript = await new PushDrop(wallet as unknown as WalletInterface).lock(
        [
          Utils.toArray('SHIP', 'utf8'),
          Utils.toArray(claimedIdentity, 'hex'),
          Utils.toArray(domain, 'utf8'),
          Utils.toArray(topic, 'utf8')
        ],
        [2, 'service host interconnect'],
        '1',
        'anyone',
        true
      )
      return new Transaction(1, [], [{ lockingScript, satoshis }], 0).toBEEF()
    }

    const ownerKey = new PrivateKey(42)
    const impostorKey = new PrivateKey(43)
    const ownerWallet = new ProtoWallet(ownerKey)
    const { publicKey: ownerIdentity } = await ownerWallet.getPublicKey({ identityKey: true })
    const valid = await makeSHIP(ownerKey, ownerIdentity, 'https://valid.example')
    const forged = await makeSHIP(impostorKey, ownerIdentity, 'https://forged.example')
    const wrongValue = await makeSHIP(ownerKey, ownerIdentity, 'https://value.example', 2)
    const wrongTopic = await makeSHIP(
      ownerKey,
      ownerIdentity,
      'https://topic.example',
      1,
      'tm_other'
    )
    jest.spyOn(LookupResolver.prototype, 'query').mockResolvedValue({
      type: 'output-list',
      outputs: [
        { beef: forged, outputIndex: 0 },
        { beef: wrongValue, outputIndex: 0 },
        { beef: wrongTopic, outputIndex: 0 },
        { beef: valid, outputIndex: 0 }
      ]
    })
    const logger = { ...console, info: jest.fn(), error: jest.fn() }
    const engine = new Engine(
      { tm_helloworld: mockTopicManager },
      {},
      mockStorageEngine,
      mockChainTracker,
      'https://self.example',
      undefined,
      undefined,
      undefined,
      undefined,
      { tm_helloworld: 'SHIP' },
      false,
      '[OVERLAY_ENGINE] ',
      false,
      undefined,
      logger
    )
    mockStorageEngine.getLastInteraction = jest.fn(async () => 0)
    const sync = jest.spyOn(GASP.prototype, 'sync').mockResolvedValue()

    await engine.startGASPSync()

    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith('https://valid.example', 10000)
    expect(logger.error).toHaveBeenCalledTimes(3)
  })

  it('skips disabled GASP configurations while syncing a single valid peer', async () => {
    const logger = {
      ...console,
      info: jest.fn(),
      error: jest.fn()
    }
    const engine = new Engine(
      {
        tm_disabled: mockTopicManager,
        tm_single: mockTopicManager
      },
      {},
      mockStorageEngine,
      mockChainTracker,
      'https://self.example',
      undefined,
      undefined,
      undefined,
      undefined,
      {
        tm_disabled: false,
        tm_single: ['https://only.example']
      },
      false,
      '[OVERLAY_ENGINE] ',
      false,
      undefined,
      logger
    )
    mockStorageEngine.getLastInteraction = jest.fn(async () => 0)
    const sync = jest.spyOn(GASP.prototype, 'sync').mockResolvedValue()

    await engine.startGASPSync()

    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith('https://only.example', 10000)
    expect(logger.info).toHaveBeenCalledWith('[GASP SYNC] Will attempt to sync with 1 peer')
  })

  describe('handleNewMerkleProof tests', () => {
    it('rejects an untrusted or height-mismatched proof before storage mutation', async () => {
      const proven = Transaction.fromHexBEEF(beef27c8f0)
      const proof = proven.merklePath
      if (proof === undefined) throw new Error('improper test setup')
      const engine = new Engine(
        { Hello: mockTopicManager },
        { Hello: mockLookupService },
        mockStorageEngine,
        mockChainTracker
      )

      await expect(
        engine.handleNewMerkleProof(txid27c8f, proof, proof.blockHeight + 1)
      ).rejects.toThrow('block height does not match')

      mockChainTracker.isValidRootForHeight.mockResolvedValueOnce(false)
      await expect(engine.handleNewMerkleProof(txid27c8f, proof)).rejects.toThrow(
        'not valid for the claimed block height'
      )
      expect(mockStorageEngine.findOutputsForTransaction).not.toHaveBeenCalled()
      expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
    })

    it('persists a replacement proof when the stored BEEF is already mined', async () => {
      const tx = Transaction.fromHexBEEF(beef37abad0)
      const txid = tx.id('hex')
      const output: Output = {
        txid,
        outputIndex: 0,
        outputScript: tx.outputs[0].lockingScript.toBinary(),
        topic: 'hello',
        satoshis: tx.outputs[0].satoshis,
        beef: tx.toBEEF(),
        spent: false,
        outputsConsumed: [],
        consumedBy: [],
        score: Date.now()
      }
      const updateTransactionBEEF = jest.fn(async () => undefined)
      mockStorageEngine.findOutputsForTransaction = jest.fn(async () => [output])
      mockStorageEngine.updateTransactionBEEF = updateTransactionBEEF
      const engine = new Engine(
        { Hello: mockTopicManager },
        { Hello: mockLookupService },
        mockStorageEngine,
        mockChainTracker
      )

      if (tx.merklePath === undefined) throw new Error('improper test setup')
      await engine.handleNewMerkleProof(txid, tx.merklePath)

      expect(updateTransactionBEEF).toHaveBeenCalledWith(txid, tx.toBEEF())
    })

    it('rejects an unbound proof-descendant relation before updating any BEEF', async () => {
      const proven = Transaction.fromHexBEEF(beef37abad0)
      const proof = proven.merklePath
      if (proof === undefined) throw new Error('improper test setup')
      const root: Output = {
        ...mockOutput,
        txid: proven.id('hex'),
        outputIndex: 0,
        outputScript: proven.outputs[0].lockingScript.toBinary(),
        topic: 'Hello',
        beef: proven.toBEEF(),
        consumedBy: [{ txid: exampleTXID, outputIndex: 0 }],
        outputsConsumed: []
      }
      const unrelated: Output = {
        ...mockOutput,
        topic: 'Hello',
        consumedBy: [],
        outputsConsumed: []
      }
      mockStorageEngine.findOutputsForTransaction = jest.fn(async txid =>
        txid === root.txid ? [root] : [unrelated]
      )
      const engine = new Engine(
        { Hello: mockTopicManager },
        { Hello: mockLookupService },
        mockStorageEngine,
        mockChainTracker
      )

      await expect(engine.handleNewMerkleProof(root.txid, proof)).rejects.toThrow(
        'does not contain the proven transaction'
      )
      expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
    })

    describe('a transaction a topic applied without storing outputs', () => {
      let proven: Transaction
      let txid: string
      let proof: MerklePath
      let leaf: { offset: number }
      let appliedProof: Record<string, unknown>
      let updateAppliedTransactionProof: jest.Mock
      let upsertTransactionRecord: jest.Mock

      beforeEach(() => {
        proven = Transaction.fromHexBEEF(beef37abad0)
        txid = proven.id('hex')
        if (proven.merklePath === undefined) throw new Error('improper test setup')
        proof = proven.merklePath
        const found = proof.path[0].find(node => node.hash === txid)
        if (found === undefined) throw new Error('improper test setup')
        leaf = found
        appliedProof = {
          txid,
          blockHeight: proof.blockHeight,
          blockHash: undefined,
          blockIndex: leaf.offset,
          merkleRoot: proof.computeRoot(txid)
        }
        updateAppliedTransactionProof = jest.fn(async () => undefined)
        upsertTransactionRecord = jest.fn(async () => undefined)
        mockStorageEngine.updateAppliedTransactionProof = updateAppliedTransactionProof
        mockStorageEngine.upsertTransactionRecord = upsertTransactionRecord
        mockStorageEngine.doesAppliedTransactionExist = jest.fn(
          async ({ topic }: { txid: string; topic: string }) => topic === 'Hello'
        )
      })

      it('marks the applied row proven and stores the proof on the transaction record', async () => {
        const unproven = new Transaction(proven.version, proven.inputs, proven.outputs)
        mockStorageEngine.findRawTransactions = jest.fn(async () => [
          { txid, rawTx: unproven.toHex() }
        ])
        const engine = new Engine(
          { Hello: mockTopicManager, Other: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await engine.handleNewMerkleProof(txid, proof, proof.blockHeight)

        expect(updateAppliedTransactionProof).toHaveBeenCalledTimes(1)
        expect(updateAppliedTransactionProof).toHaveBeenCalledWith({
          ...appliedProof,
          topic: 'Hello'
        })
        expect(upsertTransactionRecord).toHaveBeenCalledTimes(1)
        expect(upsertTransactionRecord).toHaveBeenCalledWith(
          expect.objectContaining({
            txid,
            rawTx: Array.from(unproven.toBinary()),
            merklePath: proof.toBinary(),
            blockHeight: proof.blockHeight,
            blockIndex: leaf.offset
          })
        )
        expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
      })

      it('keeps the proof when the transaction record is no longer stored', async () => {
        mockStorageEngine.findRawTransactions = jest.fn(async () => [])
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await engine.handleNewMerkleProof(txid, proof)

        expect(updateAppliedTransactionProof).toHaveBeenCalledWith({
          ...appliedProof,
          topic: 'Hello'
        })
        expect(upsertTransactionRecord).toHaveBeenCalledWith({
          txid,
          merklePath: proof.toBinary(),
          blockHeight: proof.blockHeight,
          blockHash: undefined,
          blockIndex: leaf.offset,
          merkleRoot: appliedProof.merkleRoot
        })
      })

      it('marks a consume-only topic proven alongside a topic that kept outputs', async () => {
        const output: Output = {
          txid,
          outputIndex: 0,
          outputScript: proven.outputs[0].lockingScript.toBinary(),
          topic: 'Other',
          satoshis: proven.outputs[0].satoshis,
          beef: proven.toBEEF(),
          spent: false,
          outputsConsumed: [],
          consumedBy: [],
          score: 1
        }
        mockStorageEngine.findOutputsForTransaction = jest.fn(async () => [output])
        const engine = new Engine(
          { Hello: mockTopicManager, Other: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await engine.handleNewMerkleProof(txid, proof)

        expect(mockStorageEngine.doesAppliedTransactionExist).toHaveBeenCalledTimes(1)
        expect(mockStorageEngine.doesAppliedTransactionExist).toHaveBeenCalledWith({
          txid,
          topic: 'Hello'
        })
        expect(updateAppliedTransactionProof.mock.calls.map(([record]) => record.topic)).toEqual([
          'Other',
          'Hello'
        ])
        // The output's own transaction record is written once, by the existing output path.
        expect(upsertTransactionRecord).toHaveBeenCalledTimes(1)
      })

      it('still refuses a proof for a transaction no topic applied', async () => {
        mockStorageEngine.doesAppliedTransactionExist = jest.fn(async () => false)
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await expect(engine.handleNewMerkleProof(txid, proof)).rejects.toThrow(
          'Could not find matching transaction outputs for proof ingest!'
        )
        expect(updateAppliedTransactionProof).not.toHaveBeenCalled()
        expect(upsertTransactionRecord).not.toHaveBeenCalled()
      })

      it('refuses a malformed applied-transaction verdict from storage', async () => {
        mockStorageEngine.doesAppliedTransactionExist = jest.fn(async () => 1 as unknown as boolean)
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await expect(engine.handleNewMerkleProof(txid, proof)).rejects.toThrow(
          'invalid applied-transaction verdict'
        )
        expect(updateAppliedTransactionProof).not.toHaveBeenCalled()
      })

      it('recomputes the BRC-136 anchor for the applied topic once the block hash resolves', async () => {
        mockStorageEngine.findRawTransactions = jest.fn(async () => [])
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )
        const blockHash = 'aa'.repeat(32)
        engine.topicAnchorHeaderResolver = jest.fn(async blockHeight => ({
          blockHeight,
          blockHash,
          merkleRoot: proof.computeRoot(txid)
        }))
        const recompute = jest
          .spyOn(engine as any, 'recomputeTopicBlockAnchor')
          .mockResolvedValue(undefined)

        await engine.handleNewMerkleProof(txid, proof)

        expect(updateAppliedTransactionProof).toHaveBeenCalledWith({
          ...appliedProof,
          blockHash,
          topic: 'Hello'
        })
        expect(recompute).toHaveBeenCalledWith('Hello', proof.blockHeight, blockHash)
      })

      it('keeps refusing on a storage that cannot record an applied proof', async () => {
        delete mockStorageEngine.updateAppliedTransactionProof
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await expect(engine.handleNewMerkleProof(txid, proof)).rejects.toThrow(
          'Could not find matching transaction outputs for proof ingest!'
        )
        expect(mockStorageEngine.doesAppliedTransactionExist).not.toHaveBeenCalled()
        expect(upsertTransactionRecord).not.toHaveBeenCalled()
      })

      it('refuses a malformed output set from storage', async () => {
        mockStorageEngine.findOutputsForTransaction = jest.fn(
          async () => null as unknown as Output[]
        )
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await expect(engine.handleNewMerkleProof(txid, proof)).rejects.toThrow(
          'Could not find matching transaction outputs for proof ingest!'
        )
        expect(updateAppliedTransactionProof).not.toHaveBeenCalled()
      })

      it('marks the applied row proven on a storage that cannot upsert transaction records', async () => {
        delete mockStorageEngine.upsertTransactionRecord
        mockStorageEngine.findRawTransactions = jest.fn(async () => [])
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await engine.handleNewMerkleProof(txid, proof)

        expect(mockStorageEngine.findRawTransactions).not.toHaveBeenCalled()
        expect(updateAppliedTransactionProof).toHaveBeenCalledWith({
          ...appliedProof,
          topic: 'Hello'
        })
      })

      it('keeps the proof on a storage that cannot list raw transactions', async () => {
        delete mockStorageEngine.findRawTransactions
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await engine.handleNewMerkleProof(txid, proof)

        expect(upsertTransactionRecord).toHaveBeenCalledWith(
          expect.objectContaining({ txid, merklePath: proof.toBinary() })
        )
      })

      it('refuses a malformed raw-transaction set from storage', async () => {
        mockStorageEngine.findRawTransactions = jest.fn(async () => ({}) as unknown as [])
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await expect(engine.handleNewMerkleProof(txid, proof)).rejects.toThrow(
          'Storage returned an invalid raw-transaction set'
        )
        expect(upsertTransactionRecord).not.toHaveBeenCalled()
      })

      it('refuses a stored raw transaction that does not match the proven txid', async () => {
        mockStorageEngine.findRawTransactions = jest.fn(async () => [
          { txid, rawTx: Transaction.fromHexBEEF(beef27c8f1).toHex() }
        ])
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await expect(engine.handleNewMerkleProof(txid, proof)).rejects.toThrow(
          'Stored raw transaction does not match its transaction ID'
        )
        expect(upsertTransactionRecord).not.toHaveBeenCalled()
        expect(updateAppliedTransactionProof).not.toHaveBeenCalled()
      })
    })

    it('0 simple proof', async () => {
      const beef = beef27c8f1
      const txid = txid27c8f
      const tx = Transaction.fromHexBEEF(beef)

      const output27c8fZero: Output = {
        txid,
        outputIndex: 0,
        outputScript: tx.outputs[0].lockingScript.toBinary(),
        topic: 'hello',
        satoshis: tx.outputs[0].satoshis,
        beef: tx.toBEEF(),
        spent: false,
        outputsConsumed: [],
        consumedBy: [],
        score: Date.now()
      }

      mockLookupService.lookup = jest.fn(async () => [
        {
          txid,
          outputIndex: 0,
          history: 1
        }
      ])
      let newBEEF: number[] = []
      mockStorageEngine.findOutput = jest.fn(async () => output27c8fZero)
      mockStorageEngine.findOutputsForTransaction = jest.fn(async () => [output27c8fZero])
      mockStorageEngine.updateTransactionBEEF = jest.fn(async (txid: string, beef: number[]) => {
        newBEEF = beef
      })
      const engine = new Engine(
        {
          Hello: mockTopicManager
        },
        {
          Hello: mockLookupService
        },
        mockStorageEngine,
        mockChainTracker
      )

      const merklePath = Transaction.fromHexBEEF(beef27c8f0).merklePath
      if (merklePath == null) throw new Error('improper test setup')
      await engine.handleNewMerkleProof(txid, merklePath)
      expect(newBEEF.length > 0 && newBEEF.length < beef.length / 2).toBe(true)
    })

    it('1 recurse proof', async () => {
      const outputs: Output[] = []
      const findOutput = (txid: string, outputIndex: number, _includeBEEF?: boolean): Output => {
        const i = outputs.findIndex(o => o.txid === txid && o.outputIndex === outputIndex)
        if (i < 0) throw new Error(`missing output ${txid} ${outputIndex}`)
        return outputs[i]
      }

      const addConsumingOutput = (
        tx: Transaction,
        outputIndex: number,
        consumes?: Output
      ): Output => {
        const o: Output = {
          txid: tx.id('hex'),
          outputIndex,
          outputScript: tx.outputs[outputIndex].lockingScript.toBinary(),
          topic: 'hello',
          satoshis: tx.outputs[outputIndex].satoshis,
          beef: tx.toBEEF(),
          spent: false,
          outputsConsumed: [],
          consumedBy: [],
          score: Date.now()
        }
        if (consumes != null) {
          const c = findOutput(consumes.txid, consumes.outputIndex)
          c.consumedBy.push(o)
          o.outputsConsumed.push(c)
        }
        outputs.push(o)
        return o
      }

      mockLookupService.lookup = jest.fn(async () => [
        { txid: txid17d182, outputIndex: 0, history: 1 }
      ])
      const newBEEF: Record<string, string> = {}
      mockStorageEngine.findOutput = jest.fn(
        async (
          txid: string,
          outputIndex: number,
          _topic?: string,
          _spent?: boolean,
          _includeBEEF?: boolean
        ) => {
          return findOutput(txid, outputIndex, true)
        }
      )
      mockStorageEngine.findOutputsForTransaction = jest.fn(
        async (txid: string, _includeBEEF?: boolean) => {
          const os = outputs.filter(o => o.txid === txid)
          return os
        }
      )
      mockStorageEngine.updateTransactionBEEF = jest.fn(async (txid: string, beef: number[]) => {
        newBEEF[txid] = Utils.toHex(beef)
      })
      const engine = new Engine(
        { Hello: mockTopicManager },
        { Hello: mockLookupService },
        mockStorageEngine,
        mockChainTracker
      )

      /*
        txid 17d1829ba8424b97369ee8b528ee8b65d9d4b9c08d037d224a7be7c025f78f78 output 0 1196 sats
          txid 9426201003b01e5bb66e9240a1cc337174238e816a25a06ba532fa67af4457d7 output 0 1197 sats
            txid 509f5ef79c18504fdfe21e67608f56bacb8d8a200634e46f60a9dc8430dcd6e9 output 0 1198 sats
              txid 877734db8eb917d0e2174a4bdddc085b34f67cedd6b94628c4feb1b979a2b2c5 output 0 1199 sats
                txid 37abad7168d47d4e107d0f9f96813a4feef6ea346482fce554c3fade85d45409 output 0 1200 sats
                  txid d786db393ec7f1315bee2cbd3aa47634394f57c861feed8c075563308f14c237 output 0 1568 sats
                  txid a7d4cac391f5b3d8dedaacb3cd8b5afac54df2d8e043ae0452abcfe190686494 output 17 1132 sats
      */

      const tx17d182 = Transaction.fromHexBEEF(beef17d1824)
      const tx942620 = tx17d182.inputs[0].sourceTransaction
      const tx509f5e = tx942620.inputs[0].sourceTransaction
      const tx877734 = tx509f5e.inputs[0].sourceTransaction
      const tx37abad = tx877734.inputs[0].sourceTransaction

      const output37abadZero = addConsumingOutput(tx37abad, 0)
      const output877734Zero = addConsumingOutput(tx877734, 0, output37abadZero)
      const output509f5eZero = addConsumingOutput(tx509f5e, 0, output877734Zero)
      const output942620Zero = addConsumingOutput(tx942620, 0, output509f5eZero)
      addConsumingOutput(tx17d182, 0, output942620Zero)

      const mp37abad = Transaction.fromHexBEEF(beef37abad0).merklePath
      await engine.handleNewMerkleProof(txid37abad, mp37abad)
      expect(newBEEF[`${txid37abad}`]).toBe(beef37abad0)
      expect(newBEEF[`${txid877734}`].length).toBeGreaterThan(beef8777340.length)
      expect(newBEEF[`${txid509f5e}`].length).toBeGreaterThan(beef509f5e0.length)
      expect(newBEEF[`${txid942620}`].length).toBeGreaterThan(beef9426200.length)
      expect(newBEEF[`${txid17d182}`].length).toBeGreaterThan(beef17d1820.length)
      expect(Object.keys(newBEEF)).toHaveLength(5)

      const mp877734 = Transaction.fromHexBEEF(beef8777340).merklePath
      await engine.handleNewMerkleProof(txid877734, mp877734)
      expect(newBEEF[`${txid877734}`]).toBe(beef8777340)
      expect(newBEEF[`${txid509f5e}`].length).toBeGreaterThan(beef509f5e0.length)
      expect(newBEEF[`${txid942620}`].length).toBeGreaterThan(beef9426200.length)
      expect(newBEEF[`${txid17d182}`].length).toBeGreaterThan(beef17d1820.length)
      expect(Object.keys(newBEEF)).toHaveLength(5)

      const mp509f5e = Transaction.fromHexBEEF(beef509f5e0).merklePath
      await engine.handleNewMerkleProof(txid509f5e, mp509f5e)
      expect(newBEEF[`${txid877734}`]).toBe(beef8777340)
      expect(newBEEF[`${txid509f5e}`]).toBe(beef509f5e0)
      expect(newBEEF[`${txid942620}`].length).toBeGreaterThan(beef9426200.length)
      expect(newBEEF[`${txid17d182}`].length).toBeGreaterThan(beef17d1820.length)
      expect(Object.keys(newBEEF)).toHaveLength(5)

      const mp942620 = Transaction.fromHexBEEF(beef9426200).merklePath
      await engine.handleNewMerkleProof(txid942620, mp942620)
      expect(newBEEF[`${txid877734}`]).toBe(beef8777340)
      expect(newBEEF[`${txid509f5e}`]).toBe(beef509f5e0)
      expect(newBEEF[`${txid942620}`]).toBe(beef9426200)
      expect(newBEEF[`${txid17d182}`].length).toBeGreaterThan(beef17d1820.length)
      expect(Object.keys(newBEEF)).toHaveLength(5)

      const mp17d182 = Transaction.fromHexBEEF(beef17d1820).merklePath
      await engine.handleNewMerkleProof(txid17d182, mp17d182)
      expect(newBEEF[`${txid877734}`]).toBe(beef8777340)
      expect(newBEEF[`${txid509f5e}`]).toBe(beef509f5e0)
      expect(newBEEF[`${txid942620}`]).toBe(beef9426200)
      expect(newBEEF[`${txid17d182}`]).toBe(beef17d1820)
      expect(Object.keys(newBEEF)).toHaveLength(5)
    })

    describe('descendants whose BEEF already ends at a proof', () => {
      const leafPath = (txid: string): MerklePath =>
        new MerklePath(700_000, [
          [
            { offset: 0, hash: '42'.repeat(32) },
            { offset: 1, hash: txid, txid: true }
          ]
        ])
      const opTrue = (): Script => Script.fromASM('OP_TRUE')
      const spend = (
        sources: Array<Transaction | { txid: string; outputIndex: number }>,
        outputs: number[],
        proven = false
      ): Transaction => {
        const tx = new Transaction()
        for (const source of sources) {
          if (source instanceof Transaction) {
            tx.addInput({
              sourceTransaction: source,
              sourceOutputIndex: 0,
              unlockingScript: opTrue()
            })
          } else {
            tx.addInput({
              sourceTXID: source.txid,
              sourceOutputIndex: source.outputIndex,
              unlockingScript: opTrue()
            })
          }
        }
        for (const satoshis of outputs) tx.addOutput({ satoshis, lockingScript: opTrue() })
        if (proven) tx.merklePath = leafPath(tx.id('hex'))
        return tx
      }
      const outputOf = (tx: Transaction, beef: number[], outputIndex = 0): Output => ({
        txid: tx.id('hex'),
        outputIndex,
        outputScript: tx.outputs[outputIndex].lockingScript.toBinary(),
        topic: 'hello',
        satoshis: tx.outputs[outputIndex].satoshis as number,
        beef,
        spent: false,
        outputsConsumed: [],
        consumedBy: [],
        score: Date.now()
      })
      const link = (parent: Output, child: Output): void => {
        parent.consumedBy.push({ txid: child.txid, outputIndex: child.outputIndex })
        child.outputsConsumed.push({ txid: parent.txid, outputIndex: parent.outputIndex })
      }
      const engineOver = (
        outputs: Output[]
      ): { engine: Engine; updates: Record<string, number[]> } => {
        const updates: Record<string, number[]> = {}
        mockStorageEngine.findOutputsForTransaction = jest.fn(async (txid: string) =>
          outputs.filter(o => o.txid === txid)
        )
        mockStorageEngine.updateTransactionBEEF = jest.fn(async (txid: string, beef: number[]) => {
          updates[txid] = beef
        })
        const engine = new Engine(
          { Hello: mockTopicManager },
          { Hello: mockLookupService },
          mockStorageEngine,
          mockChainTracker
        )
        return { engine, updates }
      }
      const root = (): Transaction => spend([{ txid: '00'.repeat(32), outputIndex: 0 }], [2, 3])

      it('stores the ancestor proof and skips a proven child that spends it', async () => {
        const ancestor = root()
        const child = spend([ancestor], [1], true)
        // The child's stored BEEF ends at its own proof and no longer carries the ancestor.
        expect(Transaction.fromBEEF(child.toBEEF()).inputs[0].sourceTransaction).toBeUndefined()
        const a = outputOf(ancestor, ancestor.toBEEF())
        const c = outputOf(child, child.toBEEF())
        link(a, c)
        const { engine, updates } = engineOver([a, c])

        const proof = leafPath(a.txid)
        await engine.handleNewMerkleProof(a.txid, proof)

        expect(Object.keys(updates)).toEqual([a.txid])
        expect(Transaction.fromBEEF(updates[a.txid]).merklePath?.toHex()).toBe(proof.toHex())
      })

      it('skips an unproven grandchild whose BEEF ends at a proven child that spends the ancestor', async () => {
        const ancestor = root()
        const child = spend([ancestor], [1], true)
        const grandchild = spend([child], [1])
        const a = outputOf(ancestor, ancestor.toBEEF())
        const b = outputOf(child, child.toBEEF())
        const c = outputOf(grandchild, grandchild.toBEEF())
        link(a, b)
        link(b, c)
        const { engine, updates } = engineOver([a, b, c])

        await engine.handleNewMerkleProof(a.txid, leafPath(a.txid))

        expect(Object.keys(updates)).toEqual([a.txid])
      })

      it.each([
        ['proven branch first', false],
        ['carrying branch first', true]
      ])(
        'still updates a descendant that carries the ancestor beside a proven spender (%s)',
        async (_label, carryingFirst) => {
          const ancestor = root()
          const proven = spend([ancestor], [1], true)
          const descendant = new Transaction()
          const viaProof = {
            sourceTransaction: proven,
            sourceOutputIndex: 0,
            unlockingScript: opTrue()
          }
          const direct = {
            sourceTransaction: ancestor,
            sourceOutputIndex: 1,
            unlockingScript: opTrue()
          }
          descendant.addInput(carryingFirst ? direct : viaProof)
          descendant.addInput(carryingFirst ? viaProof : direct)
          descendant.addOutput({ satoshis: 1, lockingScript: opTrue() })
          const a = outputOf(ancestor, ancestor.toBEEF(), 1)
          const d = outputOf(descendant, descendant.toBEEF())
          link(a, d)
          const { engine, updates } = engineOver([a, d])

          const proof = leafPath(a.txid)
          await engine.handleNewMerkleProof(a.txid, proof)

          expect(Object.keys(updates).sort()).toEqual([a.txid, d.txid].sort())
          const carried = Transaction.fromBEEF(updates[d.txid]).inputs[carryingFirst ? 0 : 1]
          expect(carried.sourceTransaction?.merklePath?.toHex()).toBe(proof.toHex())
        }
      )

      it('refuses a descendant that references the ancestor without carrying it, beside a proven spender', async () => {
        const ancestor = root()
        const proven = spend([ancestor], [1], true)
        const ancestorTxid = ancestor.id('hex')
        const descendant = spend([proven, { txid: ancestorTxid, outputIndex: 1 }], [1])
        const beef = new Beef()
        beef.mergeTransaction(proven)
        const subject = beef.mergeRawTx(descendant.toBinary())
        beef.sortTxs()
        // As stored, the output's transaction is last.
        beef.txs = [...beef.txs.filter(tx => tx !== subject), subject]
        const incomplete = beef.toBinary()
        const parsed = Transaction.fromBEEF(incomplete)
        expect(parsed.id('hex')).toBe(descendant.id('hex'))
        expect(parsed.inputs[1].sourceTransaction).toBeUndefined()
        expect(parsed.inputs[0].sourceTransaction?.merklePath).toBeDefined()
        const a = outputOf(ancestor, ancestor.toBEEF(), 1)
        const d = outputOf(descendant, incomplete)
        link(a, d)
        const { engine } = engineOver([a, d])

        await expect(
          engine.handleNewMerkleProof(ancestorTxid, leafPath(ancestorTxid))
        ).rejects.toThrow('does not contain the proven transaction')
        expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
      })

      it('skips a proven child that spends the ancestor through a later input', async () => {
        const ancestor = root()
        const other = spend([{ txid: '22'.repeat(32), outputIndex: 0 }], [4])
        const child = new Transaction()
        child.addInput({
          sourceTransaction: other,
          sourceOutputIndex: 0,
          unlockingScript: opTrue()
        })
        child.addInput({
          sourceTransaction: ancestor,
          sourceOutputIndex: 0,
          unlockingScript: opTrue()
        })
        child.addOutput({ satoshis: 1, lockingScript: opTrue() })
        child.merklePath = leafPath(child.id('hex'))
        const a = outputOf(ancestor, ancestor.toBEEF())
        const c = outputOf(child, child.toBEEF())
        link(a, c)
        const { engine, updates } = engineOver([a, c])

        await engine.handleNewMerkleProof(a.txid, leafPath(a.txid))

        expect(Object.keys(updates)).toEqual([a.txid])
      })

      it('refuses an unresolved reference on an unproven intermediate, beside a proven spender', async () => {
        const ancestor = root()
        const ancestorTxid = ancestor.id('hex')
        const proven = spend([ancestor], [1], true)
        const middle = spend([{ txid: ancestorTxid, outputIndex: 1 }], [1])
        const descendant = spend([proven, middle], [1])
        const beef = new Beef()
        beef.mergeTransaction(proven)
        beef.mergeRawTx(middle.toBinary())
        const subject = beef.mergeRawTx(descendant.toBinary())
        beef.sortTxs()
        beef.txs = [...beef.txs.filter(tx => tx !== subject), subject]
        const incomplete = beef.toBinary()
        const parsed = Transaction.fromBEEF(incomplete)
        expect(parsed.id('hex')).toBe(descendant.id('hex'))
        expect(parsed.inputs[1].sourceTransaction).toBeDefined()
        expect(parsed.inputs[1].sourceTransaction?.inputs[0].sourceTransaction).toBeUndefined()
        const a = outputOf(ancestor, ancestor.toBEEF(), 1)
        const d = outputOf(descendant, incomplete)
        link(a, d)
        const { engine } = engineOver([a, d])

        await expect(
          engine.handleNewMerkleProof(ancestorTxid, leafPath(ancestorTxid))
        ).rejects.toThrow('does not contain the proven transaction')
        expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
      })

      it('updates an unproven child and skips a proven grandchild that spends it', async () => {
        const ancestor = root()
        const child = spend([ancestor], [1])
        const grandchild = spend([child], [1], true)
        const a = outputOf(ancestor, ancestor.toBEEF())
        const b = outputOf(child, child.toBEEF())
        const c = outputOf(grandchild, grandchild.toBEEF())
        link(a, b)
        link(b, c)
        const { engine, updates } = engineOver([a, b, c])

        const proof = leafPath(a.txid)
        await engine.handleNewMerkleProof(a.txid, proof)

        expect(Object.keys(updates).sort()).toEqual([a.txid, b.txid].sort())
        const carried = Transaction.fromBEEF(updates[b.txid]).inputs[0].sourceTransaction
        expect(carried?.merklePath?.toHex()).toBe(proof.toHex())
      })

      it('skips proven descendants that spend the ancestor only through each other', async () => {
        const ancestor = root()
        const child = spend([ancestor], [1], true)
        const grandchild = spend([child], [1], true)
        const greatGrandchild = spend([grandchild], [1], true)
        const a = outputOf(ancestor, ancestor.toBEEF())
        const b = outputOf(child, child.toBEEF())
        const c = outputOf(grandchild, grandchild.toBEEF())
        const d = outputOf(greatGrandchild, greatGrandchild.toBEEF())
        link(a, b)
        link(b, c)
        link(c, d)
        const { engine, updates } = engineOver([a, b, c, d])

        await engine.handleNewMerkleProof(a.txid, leafPath(a.txid))

        expect(Object.keys(updates)).toEqual([a.txid])
      })

      it('refuses a proven grandchild that spends no transaction already checked', async () => {
        const ancestor = root()
        const child = spend([ancestor], [1])
        const unrelated = spend([{ txid: '33'.repeat(32), outputIndex: 0 }], [1], true)
        const a = outputOf(ancestor, ancestor.toBEEF())
        const b = outputOf(child, child.toBEEF())
        const u = outputOf(unrelated, unrelated.toBEEF())
        link(a, b)
        link(b, u)
        const { engine } = engineOver([a, b, u])

        await expect(engine.handleNewMerkleProof(a.txid, leafPath(a.txid))).rejects.toThrow(
          'does not contain the proven transaction'
        )
        expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
      })

      it('refuses a grandchild that references a checked child without carrying it, beside a proven spender', async () => {
        const ancestor = root()
        const child = spend([ancestor], [1, 1], true)
        const proven = spend([ancestor, { txid: '33'.repeat(32), outputIndex: 0 }], [1], true)
        const grandchild = spend([{ txid: child.id('hex'), outputIndex: 0 }, proven], [1])
        const beef = new Beef()
        beef.mergeTransaction(proven)
        const subject = beef.mergeRawTx(grandchild.toBinary())
        beef.sortTxs()
        beef.txs = [...beef.txs.filter(tx => tx !== subject), subject]
        const incomplete = beef.toBinary()
        expect(Transaction.fromBEEF(incomplete).inputs[0].sourceTransaction).toBeUndefined()
        const a = outputOf(ancestor, ancestor.toBEEF())
        const b = outputOf(child, child.toBEEF())
        const c = outputOf(grandchild, incomplete)
        link(a, b)
        link(b, c)
        const { engine } = engineOver([a, b, c])

        await expect(engine.handleNewMerkleProof(a.txid, leafPath(a.txid))).rejects.toThrow(
          'does not contain the proven transaction'
        )
        expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
      })

      const incompleteBeef = (
        carried: Transaction[],
        subject: Transaction,
        raws: Transaction[] = []
      ): number[] => {
        const beef = new Beef()
        for (const tx of carried) beef.mergeTransaction(tx)
        for (const tx of raws) beef.mergeRawTx(tx.toBinary())
        const last = beef.mergeRawTx(subject.toBinary())
        beef.sortTxs()
        beef.txs = [...beef.txs.filter(tx => tx !== last), last]
        return beef.toBinary()
      }

      it('refuses a proven spender of a transaction that only a storage relation names', async () => {
        const ancestor = root()
        const child = spend([ancestor], [1])
        const named = '44'.repeat(32)
        const spender = spend([{ txid: named, outputIndex: 0 }], [1], true)
        const a = outputOf(ancestor, ancestor.toBEEF())
        const b = outputOf(child, child.toBEEF())
        const d = outputOf(spender, spender.toBEEF())
        link(a, b)
        // Storage claims the child was spent by `named`, which it holds no output for.
        b.consumedBy.push({ txid: named, outputIndex: 0 })
        link(b, d)
        const { engine } = engineOver([a, b, d])

        await expect(engine.handleNewMerkleProof(a.txid, leafPath(a.txid))).rejects.toThrow(
          'does not contain the proven transaction'
        )
        expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
      })

      it('binds a descendant stored under an uppercase transaction ID', async () => {
        const ancestor = root()
        const child = spend([ancestor], [1])
        const grandchild = spend([child], [1], true)
        const a = outputOf(ancestor, ancestor.toBEEF())
        const b = { ...outputOf(child, child.toBEEF()), txid: child.id('hex').toUpperCase() }
        const c = outputOf(grandchild, grandchild.toBEEF())
        link(a, b)
        link(b, c)
        const { engine, updates } = engineOver([a, b, c])

        await engine.handleNewMerkleProof(a.txid, leafPath(a.txid))

        expect(Object.keys(updates).sort()).toEqual([a.txid, b.txid].sort())
        expect(mockStorageEngine.updateTransactionBEEF).toHaveBeenCalledTimes(2)
      })

      it('skips proven descendants that storage returns before the proven ones that bind them', async () => {
        const ancestor = root()
        const child = spend([ancestor], [1], true)
        const grandchild = spend([child], [1], true)
        const greatGrandchild = spend([grandchild], [1], true)
        const a = outputOf(ancestor, ancestor.toBEEF())
        const b = outputOf(child, child.toBEEF())
        const c = outputOf(grandchild, grandchild.toBEEF())
        const d = outputOf(greatGrandchild, greatGrandchild.toBEEF())
        // These relations come first, so the descendants are checked deepest first.
        a.consumedBy.push({ txid: d.txid, outputIndex: 0 }, { txid: c.txid, outputIndex: 0 })
        link(a, b)
        link(b, c)
        link(c, d)
        const { engine, updates } = engineOver([a, b, c, d])

        await engine.handleNewMerkleProof(a.txid, leafPath(a.txid))

        expect(Object.keys(updates)).toEqual([a.txid])
        expect(mockStorageEngine.updateTransactionBEEF).toHaveBeenCalledTimes(1)
      })

      it('binds a second proven spender of the ancestor and the proven descendant behind it', async () => {
        // B and C are proven and spend different outputs of A; D is proven and spends C.
        // Storage returns B before C, so C waits on A behind B and must still be bound.
        const ancestor = root()
        const ancestorId = ancestor.id('hex')
        const b1 = spend([{ txid: ancestorId, outputIndex: 0 }], [1], true)
        const c1 = spend([{ txid: ancestorId, outputIndex: 1 }], [1], true)
        const d1 = spend([{ txid: c1.id('hex'), outputIndex: 0 }], [1], true)
        const a = outputOf(ancestor, ancestor.toBEEF())
        const b = outputOf(b1, b1.toBEEF())
        const c = outputOf(c1, c1.toBEEF())
        const d = outputOf(d1, d1.toBEEF())
        link(a, b)
        link(a, c)
        link(c, d)
        const { engine, updates } = engineOver([a, b, c, d])

        const proof = leafPath(a.txid)
        await engine.handleNewMerkleProof(a.txid, proof)

        expect(Object.keys(updates)).toEqual([a.txid])
        expect(mockStorageEngine.updateTransactionBEEF).toHaveBeenCalledTimes(1)
        expect(Transaction.fromBEEF(updates[a.txid]).merklePath?.toHex()).toBe(proof.toHex())
      })

      it('refuses a stored output whose BEEF does not match its transaction ID before it can bind anything', async () => {
        const ancestor = root()
        const child = spend([ancestor], [1])
        const claimed = '55'.repeat(32)
        const spender = spend([{ txid: claimed, outputIndex: 0 }], [1], true)
        const a = outputOf(ancestor, ancestor.toBEEF())
        // Storage files the child's BEEF, which carries the ancestor, under another ID.
        const mislabelled = { ...outputOf(child, child.toBEEF()), txid: claimed }
        const d = outputOf(spender, spender.toBEEF())
        link(a, mislabelled)
        link(mislabelled, d)
        const { engine } = engineOver([a, mislabelled, d])

        await expect(engine.handleNewMerkleProof(a.txid, leafPath(a.txid))).rejects.toThrow(
          'does not match its transaction ID'
        )
        expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
      })

      it('refuses an unresolved reference to a descendant that is bound only after it is checked', async () => {
        // A -> X -> P -> D and A -> Y -> Z -> B -> D, P and B proven. D's BEEF
        // carries P but only names B, which is collected after D.
        const ancestor = root()
        const x = spend([ancestor], [1])
        const p = spend([x], [1], true)
        const y = spend([{ txid: ancestor.id('hex'), outputIndex: 1 }], [1])
        y.inputs[0].sourceTransaction = ancestor
        const z = spend([y], [1])
        const b = spend([z], [1], true)
        const d = spend([p, { txid: b.id('hex'), outputIndex: 0 }], [1])
        const stored = (tx: Transaction, beef: number[] = tx.toBEEF()): Output => outputOf(tx, beef)
        const [sa, sx, sp, sy, sz, sb] = [ancestor, x, p, y, z, b].map(tx => stored(tx))
        const sd = stored(d, incompleteBeef([p], d))
        expect(
          Transaction.fromBEEF(sd.beef as number[]).inputs[1].sourceTransaction
        ).toBeUndefined()
        link(sa, sx)
        link(sa, sy)
        link(sx, sp)
        link(sy, sz)
        link(sp, sd)
        link(sz, sb)
        link(sb, sd)
        const { engine } = engineOver([sa, sx, sp, sy, sz, sb, sd])

        await expect(engine.handleNewMerkleProof(sa.txid, leafPath(sa.txid))).rejects.toThrow(
          'does not contain the proven transaction'
        )
        expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
      })

      it('refuses a descendant whose unproven transaction lacks an unrelated source, beside a proven spender', async () => {
        const ancestor = root()
        const proven = spend([ancestor], [1], true)
        const descendant = spend([proven, { txid: '66'.repeat(32), outputIndex: 0 }], [1])
        const a = outputOf(ancestor, ancestor.toBEEF(), 1)
        const d = outputOf(descendant, incompleteBeef([proven], descendant))
        expect(Transaction.fromBEEF(d.beef as number[]).inputs[1].sourceTransaction).toBeUndefined()
        link(a, d)
        const { engine } = engineOver([a, d])

        await expect(engine.handleNewMerkleProof(a.txid, leafPath(a.txid))).rejects.toThrow(
          'does not contain the proven transaction'
        )
        expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
      })

      it('still updates a descendant that carries the ancestor beside an unresolved reference to a bound one', async () => {
        const ancestor = root()
        const proven = spend([ancestor], [1], true)
        const descendant = new Transaction()
        descendant.addInput({
          sourceTransaction: ancestor,
          sourceOutputIndex: 1,
          unlockingScript: opTrue()
        })
        descendant.addInput({
          sourceTXID: proven.id('hex'),
          sourceOutputIndex: 0,
          unlockingScript: opTrue()
        })
        descendant.addOutput({ satoshis: 1, lockingScript: opTrue() })
        const a = outputOf(ancestor, ancestor.toBEEF(), 1)
        const b = outputOf(proven, proven.toBEEF())
        const d = outputOf(descendant, incompleteBeef([ancestor], descendant))
        expect(Transaction.fromBEEF(d.beef as number[]).inputs[1].sourceTransaction).toBeUndefined()
        link(a, b)
        link(a, d)
        link(b, d)
        const { engine, updates } = engineOver([a, b, d])

        const proof = leafPath(a.txid)
        await engine.handleNewMerkleProof(a.txid, proof)

        expect(Object.keys(updates).sort()).toEqual([a.txid, d.txid].sort())
        expect(mockStorageEngine.updateTransactionBEEF).toHaveBeenCalledTimes(2)
      })

      it('refuses when one of two stored rows of a descendant does not carry the ancestor', async () => {
        const ancestor = root()
        const child = spend([ancestor], [1])
        const a = outputOf(ancestor, ancestor.toBEEF())
        const complete = outputOf(child, child.toBEEF())
        const partial = { ...outputOf(child, incompleteBeef([], child)), topic: 'world' }
        // One relation reaches both rows: storage returns every output of the child.
        link(a, complete)
        const { engine } = engineOver([a, complete, partial])

        await expect(engine.handleNewMerkleProof(a.txid, leafPath(a.txid))).rejects.toThrow(
          'does not contain the proven transaction'
        )
        expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
      })

      it('refuses a proven descendant BEEF that neither carries nor spends the proven transaction', async () => {
        const ancestor = root()
        const other = spend([{ txid: '11'.repeat(32), outputIndex: 0 }], [1], true)
        const a = outputOf(ancestor, ancestor.toBEEF())
        const o = outputOf(other, other.toBEEF())
        link(a, o)
        const { engine } = engineOver([a, o])

        await expect(engine.handleNewMerkleProof(a.txid, leafPath(a.txid))).rejects.toThrow(
          'does not contain the proven transaction'
        )
        expect(mockStorageEngine.updateTransactionBEEF).not.toHaveBeenCalled()
      })
    })
  })

  describe('submit', () => {
    it('Throws an error if the user submits to a topic that is not supported', async () => {
      const engine = new Engine(
        {
          Hello: mockTopicManager
        },
        {},
        mockStorageEngine,
        mockChainTracker
      )
      await expect(
        engine.submit({
          beef: exampleBeef,
          topics: ['hello']
        })
      ).rejects.toHaveProperty('message', 'This server does not support this topic: hello')
    })
    it('Verifies the BEEF for the provided transaction', async () => {
      const engine = new Engine(
        {
          Hello: mockTopicManager
        },
        {},
        mockStorageEngine,
        mockChainTracker
      )
      await engine.submit({
        beef: exampleBeef,
        topics: ['Hello']
      })
      expect(mockChainTracker.isValidRootForHeight).toHaveBeenCalledWith(
        'bb6f640cc4ee56bf38eb5a1969ac0c16caa2d3d202b22bf3735d10eec0ca6e00',
        814435
      )
    })
    it('Passes the configured script verifier to SPV verification', async () => {
      const scriptVerifier = { verifyScripts: jest.fn(async () => true) }
      const verify = jest.spyOn(Transaction.prototype, 'verify')
      try {
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker,
          ...Array(16).fill(undefined),
          scriptVerifier
        )
        await engine.submit({ beef: exampleBeef, topics: ['Hello'] })
        expect(verify).toHaveBeenCalledWith(mockChainTracker, undefined, undefined, scriptVerifier)
      } finally {
        verify.mockRestore()
      }
    })
    it('Verifies with the SDK interpreter when no script verifier is configured', async () => {
      const verify = jest.spyOn(Transaction.prototype, 'verify')
      try {
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker
        )
        expect(engine.scriptVerifier).toBeUndefined()
        await engine.submit({ beef: exampleBeef, topics: ['Hello'] })
        expect(verify).toHaveBeenCalledWith(mockChainTracker, undefined, undefined, undefined)
      } finally {
        verify.mockRestore()
      }
    })
    it('Throws an error if an invalid envelope is provided', async () => {
      const engine = new Engine(
        {
          Hello: mockTopicManager
        },
        {},
        mockStorageEngine,
        mockChainTracker
      )
      mockChainTracker.isValidRootForHeight.mockReturnValueOnce(Promise.resolve(false))
      await expect(
        engine.submit({
          beef: exampleBeef,
          topics: ['Hello']
        })
      ).rejects.toHaveProperty(
        'message',
        'Invalid merkle path for transaction 3ecead27a44d013ad1aae40038acbb1883ac9242406808bb4667c15b4f164eac'
      )
    })
    describe('Broadcast gating (PHASE 2)', () => {
      const makeBroadcaster = (): { broadcast: jest.Mock } => ({
        broadcast: jest.fn(async () => ({ status: 'success', txid: exampleTXID, message: 'ok' }))
      })
      const makeEngine = (broadcaster: any): Engine =>
        new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker,
          undefined,
          undefined,
          undefined,
          broadcaster
        )

      it('broadcasts when at least one topic admits outputs', async () => {
        const broadcaster = makeBroadcaster()
        const engine = makeEngine(broadcaster)
        await engine.submit({ beef: exampleBeef, topics: ['Hello'] })
        expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
      })

      it('preserves strict broadcast failures and their provider details', async () => {
        const broadcaster = {
          broadcast: jest.fn(async () => ({
            status: 'error' as const,
            code: 'ERR_REJECTED',
            description: 'provider policy rejected the transaction',
            more: { retryable: false }
          }))
        }
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker,
          undefined,
          undefined,
          undefined,
          broadcaster,
          undefined,
          undefined,
          false,
          '[OVERLAY_ENGINE] ',
          true
        )

        await expect(engine.submit({ beef: exampleBeef, topics: ['Hello'] })).rejects.toMatchObject(
          {
            message:
              'Failed to broadcast transaction! Error: provider policy rejected the transaction',
            more: { retryable: false }
          }
        )
      })

      it('aborts provisional topic state when strict broadcast fails', async () => {
        const abortAdmissibleOutputs = jest.fn(async () => undefined)
        mockTopicManager.abortAdmissibleOutputs = abortAdmissibleOutputs
        const broadcaster = {
          broadcast: jest.fn(async () => ({
            status: 'error' as const,
            code: 'ERR_REJECTED',
            description: 'provider rejected the transaction'
          }))
        }
        const engine = new Engine(
          { Hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker,
          undefined,
          undefined,
          undefined,
          broadcaster,
          undefined,
          undefined,
          false,
          '[OVERLAY_ENGINE] ',
          true
        )

        await expect(engine.submit({ beef: exampleBeef, topics: ['Hello'] })).rejects.toThrow(
          'provider rejected the transaction'
        )
        expect(abortAdmissibleOutputs).toHaveBeenCalledWith(exampleBeef, [0])
        expect(mockStorageEngine.insertOutput).not.toHaveBeenCalled()
      })

      it('logs transport exceptions and continues when strict broadcast failure is disabled', async () => {
        const broadcaster = {
          broadcast: jest.fn(async () => {
            throw new Error('provider unavailable')
          })
        }
        const engine = makeEngine(broadcaster)
        const logger = {
          ...console,
          error: jest.fn()
        }
        engine.logger = logger

        await expect(
          engine.submit({ beef: exampleBeef, topics: ['Hello'] })
        ).resolves.toHaveProperty('Hello')
        expect(logger.error).toHaveBeenCalledWith(
          'Error broadcasting transaction:',
          expect.objectContaining({ message: 'provider unavailable' })
        )
      })

      it('never broadcasts a transaction every topic manager rejected', async () => {
        mockTopicManager.identifyAdmissibleOutputs = jest.fn(async () => ({
          outputsToAdmit: [],
          coinsToRetain: []
        }))
        const broadcaster = makeBroadcaster()
        const engine = makeEngine(broadcaster)
        await engine.submit({ beef: exampleBeef, topics: ['Hello'] })
        expect(broadcaster.broadcast).not.toHaveBeenCalled()
      })

      it('rejects duplicate topics and malformed BEEF before invoking trust components', async () => {
        const broadcaster = makeBroadcaster()
        const engine = makeEngine(broadcaster)

        await expect(
          engine.submit({ beef: exampleBeef, topics: ['Hello', 'Hello'] })
        ).rejects.toThrow('duplicate topics')
        await expect(engine.submit({ beef: [256], topics: ['Hello'] })).rejects.toThrow(
          'Tagged BEEF'
        )
        expect(mockTopicManager.identifyAdmissibleOutputs).not.toHaveBeenCalled()
        expect(broadcaster.broadcast).not.toHaveBeenCalled()
      })

      it.each([
        [{ outputsToAdmit: [exampleTX.outputs.length], coinsToRetain: [] }, 'outputsToAdmit'],
        [{ outputsToAdmit: [0, 0], coinsToRetain: [] }, 'outputsToAdmit'],
        [{ outputsToAdmit: [0], coinsToRetain: [0] }, 'not a previous topical coin']
      ])(
        'fails topic validation for unsafe manager instructions',
        async (instructions, message) => {
          mockTopicManager.identifyAdmissibleOutputs = jest.fn(async () => instructions)
          const broadcaster = makeBroadcaster()
          const engine = makeEngine(broadcaster)
          const logger = { ...console, error: jest.fn() }
          engine.logger = logger

          await expect(engine.submit({ beef: exampleBeef, topics: ['Hello'] })).resolves.toEqual({
            Hello: { outputsToAdmit: [], coinsToRetain: [] }
          })
          expect(logger.error).toHaveBeenCalledWith(expect.stringContaining(message))
          expect(broadcaster.broadcast).not.toHaveBeenCalled()
          expect(mockStorageEngine.insertOutput).not.toHaveBeenCalled()
        }
      )

      it('contains a client callback failure and completes durable storage mutation', async () => {
        const engine = makeEngine()
        const logger = { ...console, error: jest.fn() }
        engine.logger = logger
        const failure = new Error('client callback failed')

        await expect(
          engine.submit({ beef: exampleBeef, topics: ['Hello'] }, () => {
            throw failure
          })
        ).resolves.toHaveProperty('Hello')
        expect(logger.error).toHaveBeenCalledWith('Error in onSteakReady callback:', failure)
        expect(mockStorageEngine.insertAppliedTransaction).toHaveBeenCalled()
      })

      it('never broadcasts when topic validation throws, even with tracked coins consumed', async () => {
        // The rejected tx spends previously-admitted coins — a throw must
        // still gate the broadcast (this is the rejected-transfer shape).
        mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
        mockTopicManager.identifyAdmissibleOutputs = jest.fn(async () => {
          throw new Error('rule violation\r\nFORGED')
        })
        const broadcaster = makeBroadcaster()
        const engine = makeEngine(broadcaster)
        const logger = {
          ...console,
          error: jest.fn()
        }
        engine.logger = logger
        await engine.submit({ beef: exampleBeef, topics: ['Hello'] })
        expect(broadcaster.broadcast).not.toHaveBeenCalled()
        const message = logger.error.mock.calls[0][0] as string
        expect(message).toContain('rule violation\\r\\nFORGED')
        expect(message).not.toMatch(/[\r\n\u2028\u2029]/)
      })

      it('broadcasts a consume-only transaction that retains nothing (history purge)', async () => {
        // e.g. a KVStore remove that also purges history: previously-admitted
        // coins are consumed, nothing admitted, nothing retained. That is an
        // acceptance, not a rejection (rejection = throw).
        mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
        mockTopicManager.identifyAdmissibleOutputs = jest.fn(async () => ({
          outputsToAdmit: [],
          coinsToRetain: []
        }))
        const broadcaster = makeBroadcaster()
        const engine = makeEngine(broadcaster)
        await engine.submit({ beef: exampleBeef, topics: ['Hello'] })
        expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
      })

      it('still broadcasts a duplicate (previously accepted) transaction', async () => {
        mockStorageEngine.doesAppliedTransactionExist = jest.fn(async () => true)
        const broadcaster = makeBroadcaster()
        const engine = makeEngine(broadcaster)
        await engine.submit({ beef: exampleBeef, topics: ['Hello'] })
        expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
      })

      it('broadcasts when outputs are consumed but none admitted (coinsToRetain only)', async () => {
        mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
        mockTopicManager.identifyAdmissibleOutputs = jest.fn(async () => ({
          outputsToAdmit: [],
          coinsToRetain: [0]
        }))
        const broadcaster = makeBroadcaster()
        const engine = makeEngine(broadcaster)
        await engine.submit({ beef: exampleBeef, topics: ['Hello'] })
        expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
      })

      it('propagates admitted current transactions when an advertiser is configured', async () => {
        const propagate = jest.spyOn(SHIPBroadcaster.prototype, 'broadcast').mockResolvedValue({
          status: 'success',
          txid: exampleTXID,
          message: 'propagated'
        })
        const engine = new Engine(
          { tm_hello: mockTopicManager },
          {},
          mockStorageEngine,
          mockChainTracker,
          undefined,
          undefined,
          ['https://slap.example.com'],
          undefined,
          mockAdvertiser
        )

        const result = await engine.submit({
          beef: exampleBeef,
          topics: ['tm_hello']
        })

        expect(result.tm_hello.outputsToAdmit).toEqual([0])
        expect(propagate).toHaveBeenCalledTimes(1)
      })
    })

    describe('For each topic being processed', () => {
      it('Checks for duplicate transactions', async () => {
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {},
          mockStorageEngine,
          mockChainTracker
        )
        await engine.submit({
          beef: exampleBeef,
          topics: ['Hello']
        })
        expect(mockStorageEngine.doesAppliedTransactionExist).toHaveBeenCalledWith({
          txid: exampleTXID,
          topic: 'Hello'
        })
      })
      it('Does not process the output if the transaction was already applied to the topic', async () => {
        mockStorageEngine.doesAppliedTransactionExist = jest.fn(async () => true)
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {},
          mockStorageEngine,
          mockChainTracker
        )
        await engine.submit({
          beef: exampleBeef,
          topics: ['Hello']
        })
        expect(mockStorageEngine.findOutput).not.toHaveBeenCalled()
        expect(mockStorageEngine.markUTXOAsSpent).not.toHaveBeenCalled()
        expect(mockStorageEngine.insertOutput).not.toHaveBeenCalled()
      })
      describe('For each input of the transaction', () => {
        it('Acquires the appropriate previous topical UTXOs from the storage engine', async () => {
          // Mock findUTXO to return a UTXO
          mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
          const engine = new Engine(
            {
              Hello: mockTopicManager
            },
            {},
            mockStorageEngine,
            mockChainTracker
          )

          // Submit the utxo
          await engine.submit({
            beef: exampleBeef,
            topics: ['Hello']
          })
          expect(mockStorageEngine.findOutput).toHaveBeenCalled()
        })
        it('Includes the appropriate previous topical UTXOs when they are returned from the storage engine', async () => {
          // Mock findUTXO to return a UTXO
          mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
          const engine = new Engine(
            {
              Hello: mockTopicManager
            },
            {},
            mockStorageEngine,
            mockChainTracker
          )

          // Submit the utxo
          await engine.submit({
            beef: exampleBeef,
            topics: ['Hello']
          })
          expect(mockStorageEngine.findOutput).toHaveBeenCalled()
          expect(mockStorageEngine.markUTXOAsSpent).toHaveBeenCalledWith(
            examplePreviousTXID,
            0,
            'Hello',
            exampleTXID
          )
        })
      })
      it('Identifies admissible outputs with the appropriate topic manager', async () => {
        // Mock findUTXO to return a UTXO
        mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {},
          mockStorageEngine,
          mockChainTracker
        )

        await engine.submit({
          beef: exampleBeef,
          topics: ['Hello']
        })
        expect(engine.managers.Hello.identifyAdmissibleOutputs).toHaveBeenCalledWith(
          exampleBeef,
          [0],
          undefined,
          'current-tx'
        )
      })
      describe('When previous UTXOs were retained by the topic manager', () => {
        it('Notifies all lookup services about the output being spent (not deleted, see the comment about this in deleteUTXODeep)', async () => {
          // Mock findUTXO to return a UTXO
          mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
          const engine = new Engine(
            {
              Hello: mockTopicManager
            },
            {
              Hello: mockLookupService
            },
            mockStorageEngine,
            mockChainTracker
          )

          // Submit the utxo
          await engine.submit({
            beef: exampleBeef,
            topics: ['Hello']
          })
          expect(engine.lookupServices.Hello.outputSpent).toHaveBeenCalledWith({
            mode: 'none',
            txid: examplePreviousTXID,
            outputIndex: 0,
            topic: 'Hello'
          })
        })

        it.each(['txid', 'whole-tx'] as const)(
          'preserves %s spend-notification compatibility',
          async spendNotificationMode => {
            mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
            const outputSpent = jest.fn()
            const engine = new Engine(
              {
                Hello: mockTopicManager
              },
              {
                Hello: {
                  ...mockLookupService,
                  spendNotificationMode,
                  outputSpent
                }
              },
              mockStorageEngine,
              mockChainTracker
            )

            await engine.submit({
              beef: exampleBeef,
              topics: ['Hello']
            })

            expect(outputSpent).toHaveBeenCalledWith(
              expect.objectContaining({
                mode: spendNotificationMode,
                txid: examplePreviousTXID,
                outputIndex: 0,
                topic: 'Hello'
              })
            )
            if (spendNotificationMode === 'whole-tx') {
              expect(outputSpent.mock.calls[0][0].spendingAtomicBEEF).toEqual(
                Transaction.fromBEEF(exampleBeef).toAtomicBEEF()
              )
            } else {
              expect(outputSpent.mock.calls[0][0].spendingTxid).toBe(exampleTXID)
            }
          }
        )

        it('preserves script-mode spending input details', async () => {
          const spentOutput = makePreviousOutput()
          mockStorageEngine.findOutput = jest.fn(async () => spentOutput)
          const outputSpent = jest.fn()
          const scriptLookupService: LookupService = {
            ...mockLookupService,
            spendNotificationMode: 'script',
            outputSpent
          }
          const engine = new Engine(
            {
              Hello: mockTopicManager
            },
            {
              Hello: scriptLookupService
            },
            mockStorageEngine,
            mockChainTracker
          )
          const offChainValues = [3, 1, 4]

          await engine.submit(
            {
              beef: exampleBeef,
              topics: ['Hello']
            },
            undefined,
            'current-tx',
            offChainValues
          )

          expect(outputSpent).toHaveBeenCalledTimes(1)
          const notification = outputSpent.mock.calls[0][0]
          expect(notification).toMatchObject({
            mode: 'script',
            spendingTxid: exampleTXID,
            inputIndex: 0,
            sequenceNumber: exampleTX.inputs[0].sequence ?? 0xffffffff,
            txid: examplePreviousTXID,
            outputIndex: 0,
            topic: 'Hello',
            offChainValues
          })
          expect(notification.unlockingScript.toHex()).toEqual(
            exampleTX.inputs[0].unlockingScript!.toHex()
          )
        })

        it('preserves script-mode details when only the source transaction identifies the input', async () => {
          const txWithSourceTransactionFallback = Transaction.fromBEEF(exampleBeef)
          expect(txWithSourceTransactionFallback.inputs[0].sourceTransaction).toBeDefined()
          txWithSourceTransactionFallback.inputs[0].sourceTXID = undefined
          txWithSourceTransactionFallback.inputs.unshift({
            sourceOutputIndex: 0
          })
          const transactionId = jest
            .spyOn(txWithSourceTransactionFallback, 'id')
            .mockReturnValue(exampleTXID)
          const fromBEEF = jest
            .spyOn(Transaction, 'fromBEEF')
            .mockReturnValueOnce(txWithSourceTransactionFallback)
          const spentOutput = makePreviousOutput()
          mockStorageEngine.findOutput = jest.fn(async () => spentOutput)
          const outputSpent = jest.fn()
          const engine = new Engine(
            {
              Hello: mockTopicManager
            },
            {
              Hello: {
                ...mockLookupService,
                spendNotificationMode: 'script',
                outputSpent
              }
            },
            mockStorageEngine,
            mockChainTracker
          )

          try {
            await engine.submit(
              {
                beef: exampleBeef,
                topics: ['Hello']
              },
              undefined,
              'historical-tx-no-spv'
            )
          } finally {
            fromBEEF.mockRestore()
            transactionId.mockRestore()
          }

          expect(mockStorageEngine.findOutput).toHaveBeenCalledWith(
            examplePreviousTXID,
            0,
            'Hello',
            false
          )
          expect(outputSpent).toHaveBeenCalledWith(
            expect.objectContaining({
              mode: 'script',
              inputIndex: 1,
              txid: examplePreviousTXID,
              outputIndex: 0,
              topic: 'Hello'
            })
          )
        })
      })
      describe('When previous UTXOs were not retained by the topic manager', () => {
        it('Marks the UTXO as stale, deleting all stale UTXOs by calling deleteUTXODeep', async () => {
          // Mock findUTXO to return a UTXO
          mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
          const engine = new Engine(
            {
              Hello: mockTopicManager
            },
            {
              Hello: mockLookupService
            },
            mockStorageEngine,
            mockChainTracker
          )

          // Submit the utxo
          await engine.submit({
            beef: exampleBeef,
            topics: ['Hello']
          })
          // Test that previous UTXOs are deleted
          expect(mockStorageEngine.deleteOutput).toHaveBeenCalledWith(
            examplePreviousTXID,
            0,
            'Hello'
          )
          expect(mockLookupService.outputNoLongerRetainedInHistory).toHaveBeenCalledWith(
            examplePreviousTXID,
            0,
            'Hello'
          )
        })
        it('Notifies all lookup services about the output being spent (the notification about the actual deletion will come from deleteUTXODeep)', async () => {
          // Mock findUTXO to return a UTXO
          mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
          const engine = new Engine(
            {
              Hello: mockTopicManager
            },
            {
              Hello: mockLookupService
            },
            mockStorageEngine,
            mockChainTracker
          )

          // Submit the utxo
          await engine.submit({
            beef: exampleBeef,
            topics: ['Hello']
          })
          // Was the lookup service notified of the output deletion?
          expect(mockLookupService.outputNoLongerRetainedInHistory).toHaveBeenCalledWith(
            examplePreviousTXID,
            0,
            'Hello'
          )
        })
      })
      it('Adds admissible UTXOs to the storage engine', async () => {
        // Mock findUTXO to return a UTXO
        mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput('hello'))
        const engine = new Engine(
          {
            hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )

        // Submit the utxo
        await engine.submit({
          beef: exampleBeef,
          topics: ['hello']
        })
        // Test the new UTXO was added
        expect(mockStorageEngine.insertOutput).toHaveBeenCalledWith(
          expect.objectContaining({
            ...mockOutput,
            score: expect.any(Number)
          })
        )
      })
      it('Notifies lookup services about incoming admissible UTXOs', async () => {
        // Mock findUTXO to return a UTXO
        mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )

        // Submit the utxo
        await engine.submit({
          beef: exampleBeef,
          topics: ['Hello']
        })
        // Test the lookup service was notified of the new UTXO
        expect(mockLookupService.outputAdmittedByTopic).toHaveBeenCalledWith({
          mode: 'locking-script',
          txid: exampleTXID,
          satoshis: 26172,
          outputIndex: 0,
          lockingScript: exampleTX.outputs[0].lockingScript,
          topic: 'Hello'
        })
      })
      describe('For each consumed UTXO', () => {
        it('Finds the UTXO', async () => {
          // Mock findUTXO to return a UTXO
          mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
          mockTopicManager.identifyAdmissibleOutputs = jest.fn(async () => {
            return {
              outputsToAdmit: [0],
              coinsToRetain: [0]
            }
          })
          const engine = new Engine(
            {
              Hello: mockTopicManager
            },
            {
              Hello: mockLookupService
            },
            mockStorageEngine,
            mockChainTracker
          )

          // Submit the utxo
          await engine.submit({
            beef: exampleBeef,
            topics: ['Hello']
          })

          // Test a storage engine lookup happens for the utxo consumed
          expect(mockStorageEngine.findOutput).toHaveBeenCalledWith(
            examplePreviousTXID,
            0,
            'Hello',
            false
          )
        })
        it('Updates the UTXO to reflect that it is now additionally consumed by the newly-created UTXOs', async () => {
          // Mock findUTXO to return a UTXO
          mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
          mockTopicManager.identifyAdmissibleOutputs = jest.fn(async () => {
            return {
              outputsToAdmit: [0],
              coinsToRetain: [0]
            }
          })
          const engine = new Engine(
            {
              Hello: mockTopicManager
            },
            {
              Hello: mockLookupService
            },
            mockStorageEngine,
            mockChainTracker
          )

          // Submit the utxo
          await engine.submit({
            beef: exampleBeef,
            topics: ['Hello']
          })

          // Test the consumedBy data is updated
          expect(mockStorageEngine.updateConsumedBy).toHaveBeenCalledWith(
            examplePreviousTXID,
            0,
            'Hello',
            [
              {
                txid: exampleTXID,
                outputIndex: 0
              }
            ]
          )
        })
      })
      it('Inserts a new applied transaction to avoid de-duplication', async () => {
        // Mock findUTXO to return a UTXO
        mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
        mockTopicManager.identifyAdmissibleOutputs = jest.fn(async () => {
          return {
            outputsToAdmit: [0],
            coinsToRetain: [0]
          }
        })
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )

        // Submit the utxo
        await engine.submit({
          beef: exampleBeef,
          topics: ['Hello']
        })

        // Test the tx is inserted
        expect(mockStorageEngine.insertAppliedTransaction).toHaveBeenCalledWith(
          expect.objectContaining({
            txid: exampleTXID,
            topic: 'Hello'
          })
        )
      })
      it('Returns a correct set of admitted topics and outputs', async () => {
        // Mock findUTXO to return a UTXO
        mockStorageEngine.insertOutput = jest.fn()
        mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
        mockTopicManager.identifyAdmissibleOutputs = jest.fn(async () => {
          return {
            outputsToAdmit: [0],
            coinsToRetain: [0]
          }
        })
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )

        // Submit the utxo
        const results = await engine.submit({
          beef: exampleBeef,
          topics: ['Hello']
        })

        // Test the correct outputs are admitted
        expect(results).toEqual({
          Hello: {
            outputsToAdmit: [0],
            coinsToRetain: [0],
            coinsRemoved: []
          }
        })
      })
    })

    describe('lookup', () => {
      it('Throws an error if no lookup service has this provider name', async () => {
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )

        // Perform a lookup request
        await expect(
          engine.lookup({
            service: 'HelloWorld',
            query: { name: 'Bob' }
          })
        ).rejects.toThrow('Lookup service not found for provider: HelloWorld')
      })
      it('Calls the lookup function from the lookup service', async () => {
        mockLookupService.lookup = jest.fn(async () => [{ txid: exampleTXID, outputIndex: 0 }])
        mockStorageEngine.findOutput = jest.fn(async () => mockOutput)
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )

        // Perform a lookup request
        await engine.lookup({
          service: 'Hello',
          query: { name: 'Bob' }
        })
        expect(mockLookupService.lookup).toHaveBeenCalledWith({
          service: 'Hello',
          query: { name: 'Bob' }
        })
      })
      it('Uses batched output loading when the storage engine supports it', async () => {
        mockLookupService.lookup = jest.fn(async () => [
          {
            txid: exampleTXID,
            outputIndex: 0,
            history: undefined
          }
        ])
        mockStorageEngine.findOutput = jest.fn(async () => mockOutput)
        const findOutputsByOutpoints = jest.fn(async () => [mockOutput])
        mockStorageEngine.findOutputsByOutpoints = findOutputsByOutpoints
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )

        await engine.lookup({
          service: 'Hello',
          query: { name: 'Bob' }
        })

        expect(findOutputsByOutpoints).toHaveBeenCalledWith(
          [{ txid: exampleTXID, outputIndex: 0 }],
          true
        )
        expect(mockStorageEngine.findOutput).not.toHaveBeenCalled()
      })
      describe('For each returned result', () => {
        it('Finds the identified UTXO by its txid and vout', async () => {
          mockLookupService.lookup = jest.fn(async () => [
            {
              txid: exampleTXID,
              outputIndex: 0,
              history: undefined
            }
          ])
          mockStorageEngine.findOutput = jest.fn(async () => mockOutput)
          const engine = new Engine(
            {
              Hello: mockTopicManager
            },
            {
              Hello: mockLookupService
            },
            mockStorageEngine,
            mockChainTracker
          )

          // Perform a lookup request
          await engine.lookup({
            service: 'Hello',
            query: { name: 'Bob' }
          })
          expect(mockStorageEngine.findOutput).toHaveBeenCalledWith(
            exampleTXID,
            0,
            undefined,
            undefined,
            true
          )
        })
        it('Calls getUTXOHistory with the correct UTXO and history parameters', async () => {
          mockLookupService.lookup = jest.fn(async () => [
            {
              txid: exampleTXID,
              outputIndex: 0,
              history: undefined
            }
          ])
          mockStorageEngine.findOutput = jest.fn(async () => mockOutput)
          const engine = new Engine(
            {
              Hello: mockTopicManager
            },
            {
              Hello: mockLookupService
            },
            mockStorageEngine,
            mockChainTracker
          )
          engine.getUTXOHistory = jest.fn(async () => {
            return mockOutput
          })

          // Perform a lookup request
          await engine.lookup({
            service: 'Hello',
            query: { name: 'Bob' }
          })
          expect(engine.getUTXOHistory).toHaveBeenCalledWith(
            mockOutput,
            undefined,
            0,
            expect.anything()
          )
        })
      })
      it('Returns the correct set of hydrated results', async () => {
        mockLookupService.lookup = jest.fn(async () => [
          {
            txid: exampleTXID,
            outputIndex: 0,
            history: undefined
          }
        ])
        mockStorageEngine.findOutput = jest.fn(async () => mockOutput)
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )
        engine.getUTXOHistory = jest.fn(async () => {
          return mockOutput
        })

        // Perform a lookup request
        const results = await engine.lookup({
          service: 'Hello',
          query: { name: 'Bob' }
        })
        expect(results).toEqual({
          outputs: [
            {
              beef: mockOutput.beef,
              outputIndex: mockOutput.outputIndex
            }
          ],
          type: 'output-list'
        })
      })
    })
    describe('getUTXOHistory', () => {
      it('Invokes the history selector function with the correct data', async () => {
        const mockedHistorySelector = jest.fn(async (_beef, _outputIndex, currentDepth) => {
          if (currentDepth !== 2) {
            return true
          }
          return false
        })
        mockLookupService.lookup = jest.fn(async () => [
          {
            txid: exampleTXID,
            outputIndex: 0,
            history: mockedHistorySelector
          }
        ])
        mockStorageEngine.findOutput = jest.fn(async () => mockOutput)
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )

        // Perform a lookup request
        await engine.lookup({
          service: 'Hello',
          query: { name: 'Bob' }
        })
        expect(mockedHistorySelector).toHaveBeenCalledWith(
          mockOutput.beef,
          mockOutput.outputIndex,
          0
        )
        expect(mockedHistorySelector).toHaveBeenCalled()
      })
      it('Returns undefined if history should not be traversed', async () => {
        const mockedHistorySelector = jest.fn(async (_beef, _outputIndex, _currentDepth) => {
          return false
        })
        mockLookupService.lookup = jest.fn(async () => [
          {
            txid: exampleTXID,
            outputIndex: 0,
            history: mockedHistorySelector
          }
        ])
        mockStorageEngine.findOutput = jest.fn(async () => mockOutput)
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )

        // Perform a lookup request
        const results = await engine.lookup({
          service: 'Hello',
          query: { name: 'Bob' }
        })
        expect(mockedHistorySelector).toHaveBeenCalledWith(
          mockOutput.beef,
          mockOutput.outputIndex,
          0
        )
        expect(results).toEqual({
          outputs: [],
          type: 'output-list'
        })
      })
      it('Returns undefined if the history selector is a number, and less than the current depth', async () => {
        mockLookupService.lookup = jest.fn(async () => [
          {
            txid: exampleTXID,
            outputIndex: 0,
            history: -1
          }
        ])
        mockStorageEngine.findOutput = jest.fn(async () => mockOutput)
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )

        // Perform a lookup request
        const results = await engine.lookup({
          service: 'Hello',
          query: { name: 'Bob' }
        })
        expect(results).toEqual({
          outputs: [],
          type: 'output-list'
        })
      })
      it('Returns the current output even if history should be traversed, if the current output is part of a transaction that does not consume any previous topical UTXOs', async () => {
        mockLookupService.lookup = jest.fn(async () => [
          {
            txid: exampleTXID,
            outputIndex: 0,
            history: 1
          }
        ])
        mockStorageEngine.findOutput = jest.fn(async () => mockOutput)
        const engine = new Engine(
          {
            Hello: mockTopicManager
          },
          {
            Hello: mockLookupService
          },
          mockStorageEngine,
          mockChainTracker
        )

        // Perform a lookup request
        const results = await engine.lookup({
          service: 'Hello',
          query: { name: 'Bob' }
        })

        expect(results).toEqual({
          outputs: [
            {
              beef: mockOutput.beef,
              outputIndex: mockOutput.outputIndex
            }
          ],
          type: 'output-list'
        })
      })
    })
  })

  describe('refactored submission helper compatibility', () => {
    const makeEngine = (
      managers: Record<string, TopicManager> = { Hello: mockTopicManager },
      lookupServices: Record<string, LookupService> = {},
      storage: Storage = mockStorageEngine,
      broadcaster?: any
    ): Engine =>
      new Engine(
        managers,
        lookupServices,
        storage,
        mockChainTracker,
        undefined,
        undefined,
        undefined,
        broadcaster
      )

    const makeValidation = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      topic: 'Hello',
      isDupe: false,
      previousCoins: [],
      previousOutputs: [],
      admissibleOutputs: {
        outputsToAdmit: [],
        coinsToRetain: []
      },
      ...overrides
    })

    it('serializes submissions and releases the queue after a failure', async () => {
      const engine = makeEngine()
      let releaseFirst!: () => void
      const firstGate = new Promise<void>(resolve => {
        releaseFirst = resolve
      })
      const firstFailure = new Error('first submission failed')
      const submitUnlocked = jest
        .spyOn(engine as any, 'submitUnlocked')
        .mockImplementationOnce(async () => {
          await firstGate
          throw firstFailure
        })
        .mockResolvedValueOnce({ Hello: { outputsToAdmit: [], coinsToRetain: [] } })

      const first = engine.submit({ beef: [1], topics: ['Hello'] })
      await Promise.resolve()
      const second = engine.submit({ beef: [1], topics: ['Hello'] })
      await Promise.resolve()

      expect(submitUnlocked).toHaveBeenCalledTimes(1)
      releaseFirst()
      await expect(first).rejects.toBe(firstFailure)
      await expect(second).resolves.toEqual({
        Hello: { outputsToAdmit: [], coinsToRetain: [] }
      })
      expect(submitUnlocked).toHaveBeenCalledTimes(2)
    })

    it('binds BASM admitted block positions to the supplied Merkle proof', async () => {
      const engine = makeEngine()
      const provenTransaction = Transaction.fromBEEF(Utils.toArray(beef27c8f0, 'hex'))
      const proof = provenTransaction.merklePath
      expect(proof).toBeDefined()
      const leaf = proof?.path[0]?.find(candidate => candidate.hash === txid27c8f)
      expect(leaf).toBeDefined()
      const remote = {
        requestCompoundMerklePath: jest.fn(async () => ({
          topic: 'Hello',
          blockHeight: proof!.blockHeight,
          txids: [txid27c8f],
          merklePath: proof!.toHex()
        })),
        requestRawTransactions: jest.fn()
      }
      engine.topicAnchorHeaderResolver = jest.fn(async height => ({
        blockHeight: height,
        blockHash: '11'.repeat(32),
        merkleRoot: proof!.computeRoot(),
        blockTransactionCount: Math.max(...proof!.path[0].map(candidate => candidate.offset)) + 2
      }))

      await expect(
        (engine as any).fetchBASMMissingTransactions(
          remote,
          'Hello',
          {
            topic: 'Hello',
            blockHeight: proof!.blockHeight,
            blockHash: '11'.repeat(32),
            basmRoot: txid27c8f,
            admittedCount: 1,
            tac: '22'.repeat(32)
          },
          [{ txid: txid27c8f, blockIndex: leaf!.offset + 1 }]
        )
      ).rejects.toThrow('proof node is outside canonical block positions')
      expect(remote.requestRawTransactions).not.toHaveBeenCalled()
    })

    it('retains unsupported-topic validation as a failed, non-admissible topic', async () => {
      const failedTopics = new Set<string>()
      const logger = { ...console, error: jest.fn() }
      const engine = makeEngine({})
      engine.logger = logger

      const result = await (engine as any).validateTopicSubmission('missing', {
        tx: exampleTX,
        txid: exampleTXID,
        beef: exampleBeef,
        offChainValues: undefined,
        mode: 'current-tx',
        dupeTopics: new Set<string>(),
        failedTopics
      })

      expect(result).toMatchObject({
        topic: 'missing',
        isDupe: false,
        previousCoins: [],
        admissibleOutputs: { outputsToAdmit: [], coinsToRetain: [] }
      })
      expect(failedTopics).toEqual(new Set(['missing']))
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('This server does not support this topic: missing')
      )
    })

    it('recognizes an already-proven transaction without rebroadcasting it', async () => {
      const provenTransaction = Transaction.fromBEEF(Utils.toArray(beef27c8f0, 'hex'))
      const broadcaster = {
        broadcast: jest.fn(async () => ({
          status: 'success',
          txid: provenTransaction.id('hex'),
          message: 'unexpected'
        }))
      }
      const engine = makeEngine({ Hello: mockTopicManager }, {}, mockStorageEngine, broadcaster)

      expect(provenTransaction.merklePath).toBeDefined()
      await (engine as any).broadcastAcceptedSubmission(
        provenTransaction,
        provenTransaction.id('hex'),
        'current-tx',
        true
      )

      expect(broadcaster.broadcast).not.toHaveBeenCalled()
    })

    it('isolates spend-notification failures but fails closed on storage errors', async () => {
      const notificationFailure = new Error('notification unavailable')
      const engine = makeEngine(
        { Hello: mockTopicManager },
        {
          failing: {
            ...mockLookupService,
            outputSpent: () => {
              throw notificationFailure
            }
          }
        }
      )
      engine.logger = { ...console, error: jest.fn() }
      mockStorageEngine.findOutput = jest.fn(async () => makePreviousOutput())
      const submission = { beef: exampleBeef, topics: ['Hello'] }
      await engine.submit(submission)
      expect(engine.logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Error in lookup service for outputSpent:')
      )
      const storageFailure = new Error('storage unavailable')
      mockStorageEngine.markUTXOAsSpent = jest.fn(async () => {
        throw storageFailure
      })
      await expect(engine.submit(submission)).rejects.toBe(storageFailure)
    })

    it('preserves no-op and invalid script spend-notification boundaries', async () => {
      const engine = makeEngine()

      await expect(
        (engine as any).notifyOutputSpent(
          { ...mockLookupService, outputSpent: undefined },
          exampleTX,
          exampleTXID,
          mockOutput,
          'Hello'
        )
      ).resolves.toBeUndefined()

      await expect(
        (engine as any).notifyOutputSpent(
          {
            ...mockLookupService,
            spendNotificationMode: 'script'
          },
          exampleTX,
          exampleTXID,
          { ...mockOutput, txid: 'unrelated-transaction' },
          'Hello'
        )
      ).rejects.toThrow('Could not find input index')
    })

    it('preserves stale-output and source-reference classification boundaries', async () => {
      const engine = makeEngine()
      const transaction = Transaction.fromBEEF(exampleBeef)
      transaction.inputs.unshift({ sourceOutputIndex: 7 })
      const validation = makeValidation({
        previousCoins: [0, 1],
        admissibleOutputs: {
          outputsToAdmit: [],
          coinsToRetain: [1]
        }
      })

      expect((engine as any).classifyPreviousCoins(transaction, validation)).toEqual({
        outputsConsumed: [
          {
            txid: examplePreviousTXID,
            outputIndex: 0
          }
        ],
        outputsToMarkStale: []
      })

      mockStorageEngine.findOutput = jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(null)
      const deleteUTXODeep = jest.spyOn(engine, 'deleteUTXODeep')
      await (engine as any).removeStaleOutputs(
        [
          { txid: 'missing', previousOutputIndex: 0, inputIndex: 0 },
          { txid: 'also-missing', previousOutputIndex: 1, inputIndex: 1 }
        ],
        'Hello',
        exampleTXID
      )
      expect(deleteUTXODeep).not.toHaveBeenCalled()
    })

    it('does not prune through retained history and removes only the exact consumer reference', async () => {
      const engine = makeEngine()
      const ancestor = {
        ...mockOutput,
        txid: examplePreviousTXID,
        outputIndex: 0,
        topic: 'Hello',
        consumedBy: [
          { txid: exampleTXID, outputIndex: 0 },
          { txid: exampleTXID, outputIndex: 1 },
          { txid: '11'.repeat(32), outputIndex: 0 }
        ],
        outputsConsumed: []
      }
      mockStorageEngine.findOutput = jest.fn(async () => ancestor)
      const prunable = {
        ...mockOutput,
        topic: 'Hello',
        consumedBy: [],
        outputsConsumed: [{ txid: examplePreviousTXID, outputIndex: 0 }]
      }

      await (engine as any).deleteUTXODeep(prunable, jest.fn())

      expect(mockStorageEngine.updateConsumedBy).toHaveBeenCalledWith(
        examplePreviousTXID,
        0,
        'Hello',
        [
          { txid: exampleTXID, outputIndex: 1 },
          { txid: '11'.repeat(32), outputIndex: 0 }
        ]
      )
      expect(mockStorageEngine.deleteOutput).toHaveBeenCalledTimes(1)

      jest.clearAllMocks()
      const retained = {
        ...prunable,
        consumedBy: [{ txid: '22'.repeat(32), outputIndex: 0 }]
      }
      await (engine as any).deleteUTXODeep(retained, jest.fn())
      expect(mockStorageEngine.deleteOutput).not.toHaveBeenCalled()
      expect(mockStorageEngine.findOutput).not.toHaveBeenCalled()
    })

    it('preserves whole-transaction admission and incomplete-output no-ops', async () => {
      const outputAdmittedByTopic = jest.fn()
      const engine = makeEngine()

      await (engine as any).notifyOutputAdmitted(
        {
          ...mockLookupService,
          admissionMode: 'whole-tx',
          outputAdmittedByTopic
        },
        exampleTX,
        exampleTXID,
        0,
        'Hello',
        [1, 2]
      )
      expect(outputAdmittedByTopic).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'whole-tx',
          outputIndex: 0,
          topic: 'Hello',
          offChainValues: [1, 2]
        })
      )

      const incompleteTransaction = Transaction.fromBEEF(exampleBeef)
      incompleteTransaction.outputs[0].satoshis = undefined
      await expect(
        (engine as any).notifyOutputAdmitted(
          mockLookupService,
          incompleteTransaction,
          exampleTXID,
          0,
          'Hello'
        )
      ).resolves.toBeUndefined()
      await expect(
        (engine as any).admitOutput(0, {
          tx: incompleteTransaction,
          txid: exampleTXID,
          beef: exampleBeef,
          topic: 'Hello',
          outputsConsumed: [],
          newUTXOs: [],
          offChainValues: undefined
        })
      ).resolves.toBeUndefined()
    })

    it('isolates admission callbacks but fails closed on storage mutation failures', async () => {
      const callbackFailure = new Error('lookup callback unavailable')
      const logger = { ...console, error: jest.fn() }
      const engine = makeEngine(
        { Hello: mockTopicManager },
        {
          failing: {
            ...mockLookupService,
            outputAdmittedByTopic: jest.fn(async () => {
              throw callbackFailure
            })
          }
        }
      )
      engine.logger = logger

      await engine.submit({ beef: exampleBeef, topics: ['Hello'] })
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Error in lookup service for outputAdmittedByTopic:')
      )

      const mutationFailure = new Error('mutation unavailable')
      jest.spyOn(engine as any, 'applyTopicStorageMutation').mockRejectedValueOnce(mutationFailure)
      await expect(engine.submit({ beef: exampleBeef, topics: ['Hello'] })).rejects.toBe(
        mutationFailure
      )
    })

    it('records proven storage mutations and skips missing consumed outputs', async () => {
      const engine = makeEngine()
      mockStorageEngine.findOutput = jest.fn(async () => undefined)
      await expect(
        (engine as any).updateConsumedOutput({ txid: 'missing', outputIndex: 0 }, [], 'Hello')
      ).resolves.toBeUndefined()

      jest.spyOn(engine as any, 'buildAppliedTransactionRecord').mockResolvedValue({
        blockHeight: 814435,
        blockHash: 'block-hash',
        blockIndex: 0,
        merkleRoot: 'merkle-root',
        firstSeenHeight: 814435,
        proven: true
      })
      jest.spyOn(engine as any, 'recordTransactionData').mockResolvedValue(undefined)
      const recompute = jest
        .spyOn(engine as any, 'recomputeTopicBlockAnchor')
        .mockResolvedValue(undefined)

      await engine.submit({ beef: exampleBeef, topics: ['Hello'] })

      expect(recompute).toHaveBeenCalledWith('Hello', 814435, 'block-hash', undefined)
    })

    it('only serves raw BASM transactions admitted to the requested topic', async () => {
      const findRawTransactions = jest.fn(async (txids: string[]) =>
        txids.map(txid => ({ txid, rawTx: exampleTX.toHex() }))
      )
      mockStorageEngine.findRawTransactions = findRawTransactions
      const engine = makeEngine()

      await expect(engine.provideRawTransactions([exampleTXID])).rejects.toThrow(
        'A BASM topic is required'
      )
      expect(findRawTransactions).not.toHaveBeenCalled()

      await expect(engine.provideRawTransactions([exampleTXID], 'Hello')).resolves.toEqual({
        transactions: [],
        missing: [exampleTXID]
      })
      expect(findRawTransactions).toHaveBeenLastCalledWith([])

      mockStorageEngine.doesAppliedTransactionExist = jest.fn(async () => true)
      await expect(engine.provideRawTransactions([exampleTXID], 'Hello')).resolves.toEqual({
        transactions: [{ txid: exampleTXID, rawTx: exampleTX.toHex() }],
        missing: []
      })
      expect(findRawTransactions).toHaveBeenLastCalledWith([exampleTXID])

      mockStorageEngine.doesAppliedTransactionExist = jest.fn(
        async () => ({ allowed: true }) as any
      )
      await expect(engine.provideRawTransactions([exampleTXID], 'Hello')).rejects.toThrow(
        'invalid BASM authorization verdict'
      )
    })

    it('validates and bounds inbound GASP pages before querying storage', async () => {
      const engine = makeEngine()
      await expect(
        engine.provideForeignSyncResponse({ version: 2, since: 0, limit: 10 }, 'Hello')
      ).rejects.toThrow('version')
      await expect(
        engine.provideForeignSyncResponse({ version: 1, since: 0, limit: 10_001 }, 'Hello')
      ).rejects.toThrow('between 1 and 10000')
      expect(mockStorageEngine.findUTXOsForTopic).not.toHaveBeenCalled()

      mockStorageEngine.findUTXOsForTopic = jest.fn(async () => [
        {
          ...mockOutput,
          topic: 'Hello',
          txid: exampleTXID,
          outputIndex: 0,
          score: 1
        }
      ])
      await expect(
        engine.provideForeignSyncResponse({ version: 1, since: 0, limit: 1 }, 'Hello')
      ).resolves.toEqual({
        since: 0,
        UTXOList: [{ txid: exampleTXID, outputIndex: 0, score: 1 }]
      })

      mockStorageEngine.findUTXOsForTopic = jest.fn(async () => [
        { ...mockOutput, topic: 'Other', score: 1 }
      ])
      await expect(
        engine.provideForeignSyncResponse({ version: 1, since: 1, limit: 1 }, 'Hello')
      ).rejects.toThrow('cross-topic GASP UTXO')
    })

    it('binds inbound GASP node hydration to the requested topic', async () => {
      const engine = makeEngine()
      mockStorageEngine.findOutput = jest.fn(async () => ({ ...mockOutput, topic: 'Other' }))

      await expect(
        engine.provideForeignGASPNode(`${exampleTXID}.0`, exampleTXID, 0, 'Hello')
      ).rejects.toThrow('not admitted to this topic')

      mockStorageEngine.findOutput = jest.fn(async () => ({ ...mockOutput, topic: 'Hello' }))
      await expect(
        engine.provideForeignGASPNode(`${exampleTXID}.0`, exampleTXID, 0, 'Hello')
      ).resolves.toMatchObject({
        graphID: `${exampleTXID}.0`,
        outputIndex: 0,
        rawTx: exampleTX.toHex()
      })
      expect(mockStorageEngine.findOutput).toHaveBeenLastCalledWith(
        exampleTXID,
        0,
        'Hello',
        undefined,
        true
      )

      mockStorageEngine.findOutput = jest.fn(async () => ({
        ...mockOutput,
        topic: 'Hello',
        outputsConsumed: [{ txid: 'f'.repeat(64), outputIndex: 0 }]
      }))
      await expect(
        engine.provideForeignGASPNode(`${exampleTXID}.0`, 'f'.repeat(64), 0, 'Hello')
      ).rejects.toThrow('relation is not a transaction input')

      mockStorageEngine.findOutput = jest.fn(async () => ({
        ...mockOutput,
        txid: 'f'.repeat(64),
        topic: 'Hello',
        beef: undefined
      }))
      await expect(
        engine.provideForeignGASPNode(`${exampleTXID}.0`, exampleTXID, 0, 'Hello')
      ).rejects.toThrow('does not match the requested outpoint')
    })

    it('preserves propagation no-ops and isolates remote propagation failure', async () => {
      const logger = { ...console, error: jest.fn() }
      const engine = makeEngine()
      engine.logger = logger

      await (engine as any).propagateSubmission(
        { beef: exampleBeef, topics: ['Hello'] },
        {
          Hello: {
            outputsToAdmit: [0],
            coinsToRetain: [],
            coinsRemoved: []
          }
        },
        new Set<string>(),
        exampleTX,
        exampleTXID
      )
      expect(logger.error).toHaveBeenCalledWith(
        'Error during propagation to other nodes:',
        expect.any(TypeError)
      )
      logger.error.mockClear()

      const propagationFailure = new Error('remote unavailable')
      jest.spyOn(SHIPBroadcaster.prototype, 'broadcast').mockRejectedValueOnce(propagationFailure)
      await (engine as any).propagateSubmission(
        { beef: exampleBeef, topics: ['tm_hello'] },
        {
          tm_hello: {
            outputsToAdmit: [0],
            coinsToRetain: [],
            coinsRemoved: []
          }
        },
        new Set<string>(),
        exampleTX,
        exampleTXID
      )

      expect(logger.error).toHaveBeenCalledWith(
        'Error during propagation to other nodes:',
        propagationFailure
      )
    })
  })
})

// beef27c8f_1 is 1 level deep, i.e. proofs on inputs
const beef27c8f1 =
  '0100beef01feafcf0c000802020044ef36fc6c79af360b13f2164c6e772e6e5e2083a54d72894f34710fe6a68cf80302792c8c563b17721744d8f101d79e873aae62816d0fd47dd9d90ada219c1b252d010000059e83aae2cfc6a35477566439dd9d58969cc41a134864c671c9b844f2a409a60101004991c129bba819832d6dd315c3a2065bd31b1a60aff8192be335f83731641e690101002f87724a7387df82417902266d2a4fb2fee857451e963a352ce8acbb279aa9eb010100a9e9eb55d20cef840bacbdb26ad8d6e7680ef7653364830b1e770fa140ece6bb010100f0ecd03fff2df21b0034d331cade50152781be9052dcec54eb95c963ef1cdcbf0101006fdb2c01a266e761a32f53b3ad0fabbca31ae234d31d85d9af9bbd624b321c9b0101008108cad77aabf7b0ee371f42afd773cada534244535f7108c7590df2b9d5f8a2020100000006e9847b33c5d666ccee1dccd52235489d8d58bf432be1b8c0cc7c13af80f10703030000006b483045022100fe8a18e043d693246a56c9b32ff553bea89a0bbe389bc55e8244044dcd865de3022065245c30fbbcc6820e4761048ed28c587bf41ece1933dfb85b8fa8c3433d93504121022f2ac22e73a55aa4ff21e905f66959200642ae74716544f834a48af5aa53fb27ffffffff7e8823d7e3e5565fdb9e53c015ad5b63bc6dd6ee1a9be7f7a8e105c903783d45050000006b483045022100e6332a6459350ff2486a39b6d79cdc0b65b6d52cf898fc457e45880c0db01b2a02206e34126bc81e6f03c6de90278788d6b2be3a3f5d7bd85e6442bbea90b8a5e2394121029780a1a98be5ff17a3228feb830e3bc32395ebecc5cf6de08f7a5685faf66c07ffffffff7e8823d7e3e5565fdb9e53c015ad5b63bc6dd6ee1a9be7f7a8e105c903783d45040000006b483045022100dfba71c6c33d2366b2202ea136271fd2f3a26c0a7295f6dd6018fbe12fc48708022052387ca532247bbfffef4b076fd2fbbdebe85b3cf53c73004897cd07be5d1ad6412103f735eb69c9f0b3c90dd2798b709e12a5b3d176a4690bd2a31ec616af9ecd47b5ffffffff7e8823d7e3e5565fdb9e53c015ad5b63bc6dd6ee1a9be7f7a8e105c903783d45020000006b483045022100f941b74c5da1e7f0ce4d1c08745e4d6b8ef56656199505caeff4b74f54890cec02201eaa0d01112497c89ebe4818687c5f3305629a83abd3b0bf5135feee68f57ca0412103fb0ec51f9e6e45b213cb1deff921e3322624cfb6d4a4ba5dc699867cf163b736ffffffff7e8823d7e3e5565fdb9e53c015ad5b63bc6dd6ee1a9be7f7a8e105c903783d45030000006a47304402205a3a2848350fdc19cae73243bea16dfc1e8fbbd5cecde4b5c88a57790505cebb022043db51d04998d52ec394d0e945a76e9922dd63caffb882242bec2ced2a35c7f1412102bae3e2f47dceaed7db2a212e059a00674a0087e3395b92d9f12cdbefdbc84efaffffffffad49b6f41125ffadab03cb2dcc24caf2c897c2cd4aed6e0a3b5c003f2dde757a030000006b483045022100aa7aaec7fc6c5a2f4d5318b7fcbbca0f223c5c198f8fc0e1c8d59aee7155af1202207a4960fb58aa86eba12852f84fa3cdb4c427c7374fe737b3d5bcd9e2a6d76e3b412102b55cfd872e85b3dd424dcceafe01ed5a87dfb599d354ab7fc50d9ec48af77f6effffffff1a400d0300000000001976a914f182138abcb69c7c2339040605aa0a442cfec44288acc8000000000000001976a914e9d2276f468223a6d650672ab9d4c1271fb157e288acacb00000000000001976a914c0ea0208a097df8146933ae15f3ce545d5451e7388ac7a140000000000001976a9142d9ae3291f9393639fe2c38c9a7a948d136a10b488acea070000000000001976a91435d1c396b7ccb467118a41c2d77ebf79fb5fb7eb88ac17050000000000001976a9140dac1e2ddc975ee6d9f393e2ccd4876edb386cdd88ac51060000000000001976a91422878cb2f57a1ebe513815562003128f6e99eda188ac67040000000000001976a91439a752923ba1ef8b126ba7886646d58f54521c6588ac1e040000000000001976a914a939565af52d3fa974a040f42c35365d76b98f6a88acec030000000000001976a914c90823a53e29cafd35a225cc14e3a44eda143a5788ac05040000000000001976a914af6f8d6aaec3bf123efc17c8977bfad1ec1c859388acec030000000000001976a914d4c5e66a062e634be1c6f0eb1f2af0acebecb47988acf1030000000000001976a914a94a3e84bd740095ab39bed110cd3b3922c8595088ace8030000000000001976a914aa2e3c3bf6f3ee79f5af3b94eab2be60a394ce4c88aceb030000000000001976a91459394fa083ff3726571c79624dba3b38f14d924c88ace8030000000000001976a914726eb3ae6211711aa1624f3d767035b0b44abdc488ace8030000000000001976a9145f4680a099a6dc6891af3094aaab96aa66a6259888ace8030000000000001976a914f1a4fbd99e3923b0934abdb8839c337eb2fd50b888ace8030000000000001976a9147ed0ad307f5fe9993f984e7525c0012e3569594588ace8030000000000001976a91407f386bcdc4892cc2d0be3226b721ceaf04750b288ace8030000000000001976a914b51edaaa3c92d0af94109d952c7ddf13aa345f9988ace8030000000000001976a914018f4e02bd74f17a75f5b3965db4633ab514c57588ace8030000000000001976a914cc8d1f7ba5406b81efbc23da0fcccb4d3fe5b40a88ace8030000000000001976a914db1d4b7bd3e62f535dc3f2c8d0a989b000fa736d88ace8030000000000001976a914b8ea69358da7bea9506b15db6fc6597b3849b0a188ace8030000000000001976a914ecd769fdd67e04786e871c50c1a10504861bd79488ac0000000001000100000001792c8c563b17721744d8f101d79e873aae62816d0fd47dd9d90ada219c1b252d070000006b48304502210090368b5925795abb0415a3cd6265d7abae7d3541fb7f2fdb1fdffdd916b3fce3022068136da44df8ee367807c7c59c950ea8d428adfe142268cd6371cf4c1b4c3208412102858ea1804708d1e16e77b49ba1559b3742797f5f43efd3922fa3d21557521d7cffffffff03f401000000000000fde10121026afd108ddbc05e093207ebdf06557a3d66e15b96accbf1766c2e7d6efa3d1981ac22313852713463583334356b6a7461734467764b41455a435135564c5a72516f76786d2081d846bcae65ce281829b6d81eff3862a68b8eaf4e99ad97c0c4ad2e149631c020f936ace2d2b4034710dec819e343f69ddbb1a16d721b88413b697c2475f75f504c4e8470062e6966cb7ec80864e5e1217ecf2b3f113bb5307e1ec1d338678e54b426a11a267e990f7dcd85072c7b3870fabb54812d7f8a7aaa672ce01e4f8a2c6a1d532849877329bd23be0b3383fcb437ffd1ff05aad824343bfe5bae52d5775ed99ba9d5a72038dd50f81153e674a8b1c5d659aac361e660cc5657b291eda149de2505efb0bbac0a353331393633353238334c797f3040f01934bb25733d4700a0309194a7defd8ceea7a8a59ad279c6237e2917264a115773777c5746546288b15ec1cf6788b801dd3952fec804cadbba2ff4e05464735e2db83c3509b59119efc843716c34becd2884f011f2e7f61f382237891875115b6ea5bac1c3e9ca6c575b44547d589c38c1b5a8cadb463044022016e1fdb226b465f3151aaa1e033b122dd58f3b495d2846d532f784ec8f6fc9ae022031dc12155c02e7f588c9f6d975a79c9c26cf341c1c88578cd6a87a3c01f6a73d6d6d6d6dc8000000000000001976a914010b7bfa8ff585b6d95f8a18a998cbd87508bd4188aca9010000000000001976a914254c6f1ce67d27ae4dafb03d2ba08318df2883c588ac0000000000'
// beef27c8f_0 is 0 levels deep, i.e. tx has merklePath
const beef27c8f0 =
  '0100beef01fef4f10c000902fd020100ab2d9b3bbfc2ecf5c834f7719bf10dcabef31cfa3b78fa714bd3a2b3958fc6b5fd0301029515629d935d81e704ca97b8dc02a698c39d78f06bbb3d8d46bcaa5178f3c827018000fc94b1da08b5d0850afcc4948a9e129a2c2c0bb629090ca84fef5d326ceadbc2014100fa78356192a22189dd3c2a03bfb2e043667a55a85386a8d0f0853bbaa54ba748012100e37888006acc37cbfc6a459117c3e957b00e8ff3a90d93bc9aaa3fc9d972453701110052564e444cbe4b1f24015d91f5cfd7eff63e5f403613a7b48e77efa32761f950010900acef65445ef232f1fcb527bab67fccc90ae9d0c610a4f752d84c5e10a3415d74010500e1fadd176551150808ae96ff2b4dff487c432788d23db25fd3fb5e8b3e16b96f0103003e530f146a992ed9378807fa43bc1e6033de0711d728ee3a0ea1507b5ffff2940100006c8eca8a9d680ab2ae4dc1f0e247f282de3f32b99175e6f9ddb4f8e76ae0bf1b010100000001792c8c563b17721744d8f101d79e873aae62816d0fd47dd9d90ada219c1b252d070000006b48304502210090368b5925795abb0415a3cd6265d7abae7d3541fb7f2fdb1fdffdd916b3fce3022068136da44df8ee367807c7c59c950ea8d428adfe142268cd6371cf4c1b4c3208412102858ea1804708d1e16e77b49ba1559b3742797f5f43efd3922fa3d21557521d7cffffffff03f401000000000000fde10121026afd108ddbc05e093207ebdf06557a3d66e15b96accbf1766c2e7d6efa3d1981ac22313852713463583334356b6a7461734467764b41455a435135564c5a72516f76786d2081d846bcae65ce281829b6d81eff3862a68b8eaf4e99ad97c0c4ad2e149631c020f936ace2d2b4034710dec819e343f69ddbb1a16d721b88413b697c2475f75f504c4e8470062e6966cb7ec80864e5e1217ecf2b3f113bb5307e1ec1d338678e54b426a11a267e990f7dcd85072c7b3870fabb54812d7f8a7aaa672ce01e4f8a2c6a1d532849877329bd23be0b3383fcb437ffd1ff05aad824343bfe5bae52d5775ed99ba9d5a72038dd50f81153e674a8b1c5d659aac361e660cc5657b291eda149de2505efb0bbac0a353331393633353238334c797f3040f01934bb25733d4700a0309194a7defd8ceea7a8a59ad279c6237e2917264a115773777c5746546288b15ec1cf6788b801dd3952fec804cadbba2ff4e05464735e2db83c3509b59119efc843716c34becd2884f011f2e7f61f382237891875115b6ea5bac1c3e9ca6c575b44547d589c38c1b5a8cadb463044022016e1fdb226b465f3151aaa1e033b122dd58f3b495d2846d532f784ec8f6fc9ae022031dc12155c02e7f588c9f6d975a79c9c26cf341c1c88578cd6a87a3c01f6a73d6d6d6d6dc8000000000000001976a914010b7bfa8ff585b6d95f8a18a998cbd87508bd4188aca9010000000000001976a914254c6f1ce67d27ae4dafb03d2ba08318df2883c588ac000000000100'
// full txid
const txid27c8f = '27c8f37851aabc468d3dbb6bf0789dc398a602dcb897ca04e7815d939d621595'

/*
  txid 17d1829ba8424b97369ee8b528ee8b65d9d4b9c08d037d224a7be7c025f78f78 output 0 1196 sats
    txid 9426201003b01e5bb66e9240a1cc337174238e816a25a06ba532fa67af4457d7 output 0 1197 sats
      txid 509f5ef79c18504fdfe21e67608f56bacb8d8a200634e46f60a9dc8430dcd6e9 output 0 1198 sats
        txid 877734db8eb917d0e2174a4bdddc085b34f67cedd6b94628c4feb1b979a2b2c5 output 0 1199 sats
          txid 37abad7168d47d4e107d0f9f96813a4feef6ea346482fce554c3fade85d45409 output 0 1200 sats
            txid d786db393ec7f1315bee2cbd3aa47634394f57c861feed8c075563308f14c237 output 0 1568 sats
            txid a7d4cac391f5b3d8dedaacb3cd8b5afac54df2d8e043ae0452abcfe190686494 output 17 1132 sats
*/
const txid17d182 = '17d1829ba8424b97369ee8b528ee8b65d9d4b9c08d037d224a7be7c025f78f78'
const beef17d1820 =
  '0100beef01feaff60c000c02fd660302788ff725c0e77b4a227d038dc0b9d4d9658bee28b5e89e36974b42a89b82d117fd670300fe2b9c31ae10a15803f91f63df0cf6a5b6771db9dd831e5bc37a36460a1ffa0701fdb201009bf0e3a5854c4b4c8d62c0ade2754ae1bbc0f16a3e49251ed964486b8dc387f101d80003ae2ec810744139e9989e4f36d8f5ebb160981481e68647890d11e3dda971fa016d0081efcddc14858ead1f427f235d2b21c8de43e33bfeb155ed79f666dd4dd490c2013700a6a847f6e264cfa64c0b6aad6b74912c63c6fc89728be813d104abd2724b98a5011a0062c7d393b9518b05d2d0891ae8c2cd840c93e051d2944bb8e651c976301c4e50010c008d8ee79c1a042cf43f4dcd880aeb4ff7f54552cd3a4c9a40c72cc16ed6847cee01070050194d11d12eddf5e56926b28778f0f64ad54e79eb4df4ce7834ddfc57bf882d010200bd66a0cdbb0af933166931b1050dd108e02d76cff19afd614e681fcbdf1be0740100008b36364159630b47b4c27f6e1e056e820b0aa350ab5dde2520fc1753129b628c010100cab620ac48bb55de40c8c5ddb62bbc44c907fbf5d882326d427f4cd4b34334800101001163b76c2c6824c07a53af2ea86da1b1d946340d9377d3b9b84560e074aea3a6010100000001d75744af67fa32a56ba0256a818e23747133cca140926eb65b1eb00310202694000000006a473044022027137acdeb7583e966a9e8825c9f5edb909b2fd46d40e6ee83846d164529630e0220644e82a46d813fac2836650ce832cdba7eb46b6c134982b36e84f5f08a921dbb412102b963cd9b5a1419c041a4c4ac46f5205a2b8cb691cd5633e5d498ddcf3d37460b0000000001ac040000000000001976a914ae0545a670c6f739f9a8963aee37be95df0d9b2a88ac000000000100'
const beef17d1824 =
  '0100beef01fedcee0c000d02f8020954d485defac354e5fc826434eaf6ee4f3a81969f0f7d104e7dd46871adab37f900fa225908f222f8f7f291731a10e93cdf410189ca01adc688edf5577552aa8ff2017d006cfea8ad6ace7ecce9bbbe729eb9dca25f9be064b150d290588c3364867ee112013f00bfbacc8bfdda7f734c160fcfee972dd9182aede73290367aab62b5ce242e5655011e007a0eb94f2bcf98489247a01551a843d9cf1e091522c32f50ce347ba5057b439d010e00beb857ba543d2bd199e68c63a480c73b83660eca27d2ce105355741f27017876010600d5fb1ea8440e41b4ffde093dd53d6ed741c4fe4fe66ff43f6a4eb9af3c6ddebb010200169db3be130a9e8aff1dbff39abee477d3a224cb3e118c39794bb7ba427b707501000083cd0ce2d2734835c45331cd06f38556cf4e07634d599f59692ad9980175a7f201010022f4a629e99ca5838f56f87b050bdefa9b9f621c08745cb27b941d9c6750d99a01010032b90a4148ff984b0efee309a578cb87d278142c014f1a7fd5351b3e3cd4c7da01010082dc3ea570250357fca88652ee1628928136c29eb4910b7e5627e0ffef1d958a010100f5194f41c28960f0dba669f4715229f59f59afb5d55f50a2a7556111b8da67130101009cd7f9a65014cc6fd5c0b71391d0b70eb983ea3b03a2fbd7a13150775855953405010000000237c2148f306355078cedfe61c8574f393476a43abd2cee5b31f1c73e39db86d7000000006a47304402207ee089c64fa810ad88e03f7bad4ae57c9b7de215d222a5bf52f9259d171b717a0220643d3cb4423b5b7ffcb7b2b59eb81dede0a25319aaa0228d27e59d5e238c35a2412102641b5a033ce332a9fc0f81dee7948c099b194758d8352bd5572988ac760ae2faffffffff94646890e1cfab5204ae43e0d8f24dc5fa5a8bcdb3acdaded8b3f591c3cad4a7110000006a47304402205b92eaba4a6c029385e9cf291631b98d0c7aa6851755fb44279e2b1ebd12759702206e96f3bac252f2c5cf5edf7f8828d6358baaa9fe34aa163faeb9b31aac830e47412102577e2a3877a253d9e7587c3d77a4038b4af5e51113393c2713c6d50c9da5de6effffffff03b0040000000000001976a914ae0545a670c6f739f9a8963aee37be95df0d9b2a88acc8000000000000001976a914292e61672fc24a9a70cfa6f73a9af5655652629d88ac13050000000000001976a914ad2ab55d09559074e41e2a2c1c89742e13bee03088ac00000000010001000000010954d485defac354e5fc826434eaf6ee4f3a81969f0f7d104e7dd46871adab37000000006b4830450221009c67deb38aa6b5ed8bfa140e9464e1b1ee2908a296bb70e3d164725254491c6a02207b595dcced1136c276edfc1e5e5901279cf6f0a6432e4c1a908468262e7d9543412102b963cd9b5a1419c041a4c4ac46f5205a2b8cb691cd5633e5d498ddcf3d37460b0000000001af040000000000001976a914ae0545a670c6f739f9a8963aee37be95df0d9b2a88ac00000000000100000001c5b2a279b9b1fec42846b9d6ed7cf6345b08dcdd4b4a17e2d017b98edb347787000000006b483045022100c0992a684be99a07bc87e03bf88701acefc033c1aa57cf4a3b15253e64c8962a022031d5b3af1684a1a1a201eb16fc1fbca8522ae16b9c0d340e8bec48eeea1fe458412102b963cd9b5a1419c041a4c4ac46f5205a2b8cb691cd5633e5d498ddcf3d37460b0000000001ae040000000000001976a914ae0545a670c6f739f9a8963aee37be95df0d9b2a88ac00000000000100000001e9d6dc3084dca9606fe43406208a8dcbba568f60671ee2df4f50189cf75e9f50000000006b483045022100c9c8baa777fe09c1310788614d4eba88b6027d39eada18a5a79c6a33e55919c302205222961b1f63dddd425cd418571797cb3a68aa59ac37331c0fc61fc9de66c34d412102b963cd9b5a1419c041a4c4ac46f5205a2b8cb691cd5633e5d498ddcf3d37460b0000000001ad040000000000001976a914ae0545a670c6f739f9a8963aee37be95df0d9b2a88ac00000000000100000001d75744af67fa32a56ba0256a818e23747133cca140926eb65b1eb00310202694000000006a473044022027137acdeb7583e966a9e8825c9f5edb909b2fd46d40e6ee83846d164529630e0220644e82a46d813fac2836650ce832cdba7eb46b6c134982b36e84f5f08a921dbb412102b963cd9b5a1419c041a4c4ac46f5205a2b8cb691cd5633e5d498ddcf3d37460b0000000001ac040000000000001976a914ae0545a670c6f739f9a8963aee37be95df0d9b2a88ac0000000000'
const txid942620 = '9426201003b01e5bb66e9240a1cc337174238e816a25a06ba532fa67af4457d7'
const beef9426200 =
  '0100beef01fe07ef0c0008022802d75744af67fa32a56ba0256a818e23747133cca140926eb65b1eb00310202694290089598873694014f9706b6074a1b349fcf59df875e58a0cf3a8900c6e5830f33601150036fffb4b882171c594a27d37c5d7827cc706811c3e0acd152e0f3ee1c7ac98f9010b002b3b5c611cbea3bbdf9e99646cb23e80b62fc2dc2e619656157296878d46d8b30104002877b6b97c95fd55c0584d0ccf683c9ad6c60be146dd73605b93ef042da648a0010300d1d01ac14f19d974f8131b9cdb38ae2abcf5403d5c3f0d2772a1c995c136356b01000017ece09932fa7c6d464c633df200003c2328beb26290c7b9b1333eb84c90c544010100cd4147f92f226bc39354a78209db1f521ffd8720e3fcc9c942ee1dd535513d0f0101005daeb3f84528a58700c58c8479f29cd627b07c198602b6c08033340262c0c607010100000001e9d6dc3084dca9606fe43406208a8dcbba568f60671ee2df4f50189cf75e9f50000000006b483045022100c9c8baa777fe09c1310788614d4eba88b6027d39eada18a5a79c6a33e55919c302205222961b1f63dddd425cd418571797cb3a68aa59ac37331c0fc61fc9de66c34d412102b963cd9b5a1419c041a4c4ac46f5205a2b8cb691cd5633e5d498ddcf3d37460b0000000001ad040000000000001976a914ae0545a670c6f739f9a8963aee37be95df0d9b2a88ac000000000100'
const txid509f5e = '509f5ef79c18504fdfe21e67608f56bacb8d8a200634e46f60a9dc8430dcd6e9'
const beef509f5e0 =
  '0100beef01fe05ef0c0009029800fb09f12f5632f7af6409432fc914d1e68fc499270fa29f3b3c43fb00ebeb8ed09902e9d6dc3084dca9606fe43406208a8dcbba568f60671ee2df4f50189cf75e9f50014d00ccb4f6ea2fabdfaf86b0e3837cc702ddde19cb5112e680f00832330b03be1d290127000480365544cd4dca6262cc25567f241d650339773f3f9ef1b9a25b9a034945c30112004ab6bdfecf74af1da1e0574671d06aef63dcde80133d1a6c46beda2ad08abc15010800ce75abf88ee3de3e2f89be0462e1cb0b9470b67947b9880e941bb6565a44bc86010500940d69edc69fc8694485452b961b8df8a2e0c1ff7bdbfeee1e6855542a7e7cd10103002217abcbd7e5431fffc0f52624ee3cf659e39734ae5335d5d196193f7f6e39ab01000082d3a59ca910a1c6fc1f06ab2a5ea80ffee7a39d9a987c85701cfaaf604219f80101008bed85ed818e9d69147000e8687b2efed77e5ee0073e5a2640033715747bd0c2010100000001c5b2a279b9b1fec42846b9d6ed7cf6345b08dcdd4b4a17e2d017b98edb347787000000006b483045022100c0992a684be99a07bc87e03bf88701acefc033c1aa57cf4a3b15253e64c8962a022031d5b3af1684a1a1a201eb16fc1fbca8522ae16b9c0d340e8bec48eeea1fe458412102b963cd9b5a1419c041a4c4ac46f5205a2b8cb691cd5633e5d498ddcf3d37460b0000000001ae040000000000001976a914ae0545a670c6f739f9a8963aee37be95df0d9b2a88ac000000000100'
const txid877734 = '877734db8eb917d0e2174a4bdddc085b34f67cedd6b94628c4feb1b979a2b2c5'
const beef8777340 =
  '0100beef01fedfee0c000e02fd202900eeebd665d8893249c90dabbd50266fb7e0f125dd8ee087a3c8089debf09499d4fd212902c5b2a279b9b1fec42846b9d6ed7cf6345b08dcdd4b4a17e2d017b98edb34778701fd911400b32e903076f6869d4e0a9fa2d00f5c8bad598d3ede5b4bafef88debdb1d3de6901fd490a000a79573c8eb909d30c4e9653f90ea2869e44220d551da81cc96913b2fcd734aa01fd2505003d6db6b39d889be1535a478da0c3428e8107872ac55f0fcfdd2225b6a402d1dc01fd9302008ae31e7e4d4e766814ea11b337b5b51f5d807737f802c44c8d0d75a583a61bde01fd480100e962a171fcc0e79bf55b1433d79564f8d3b2622ecbcb84c9ede792d353e0afb901a5007d0a8d8a3a2f0eb209e82f5e80ef6c4835b7d07c85d6ac8c613cc8754a47bd79015300b070576d92310f1e08a12581ecea4d1d4de48beb15ff7e42eddc1b957fa2909d012800544a58cac6b4dd78cebd84178dc1572693552fec5777a055dad0068bd67aec6101150025674a887fff026640fe9851cbffb37bd8e02780c4f6c0476ed3cee4e4884c2f010b0023aa2b01e8a59c3b79976918d95ae6a044ace2264e3690f9846f452499c0cbad01040078033c2619a3b115bfc71d09addf13e288660be1841cf6769ffb9924aca246970103004d2d6ae3e2c02703b773c49af789b7372b5b71bf92b49e2dc4b921880df984540100003b86537a85e5047596a482ac2dba30d1798b26d200c08a2fb19d8d75b2c2a1b50101000000010954d485defac354e5fc826434eaf6ee4f3a81969f0f7d104e7dd46871adab37000000006b4830450221009c67deb38aa6b5ed8bfa140e9464e1b1ee2908a296bb70e3d164725254491c6a02207b595dcced1136c276edfc1e5e5901279cf6f0a6432e4c1a908468262e7d9543412102b963cd9b5a1419c041a4c4ac46f5205a2b8cb691cd5633e5d498ddcf3d37460b0000000001af040000000000001976a914ae0545a670c6f739f9a8963aee37be95df0d9b2a88ac000000000100'
const txid37abad = '37abad7168d47d4e107d0f9f96813a4feef6ea346482fce554c3fade85d45409'
const beef37abad0 =
  '0100beef01fedcee0c000d02f8020954d485defac354e5fc826434eaf6ee4f3a81969f0f7d104e7dd46871adab37f900fa225908f222f8f7f291731a10e93cdf410189ca01adc688edf5577552aa8ff2017d006cfea8ad6ace7ecce9bbbe729eb9dca25f9be064b150d290588c3364867ee112013f00bfbacc8bfdda7f734c160fcfee972dd9182aede73290367aab62b5ce242e5655011e007a0eb94f2bcf98489247a01551a843d9cf1e091522c32f50ce347ba5057b439d010e00beb857ba543d2bd199e68c63a480c73b83660eca27d2ce105355741f27017876010600d5fb1ea8440e41b4ffde093dd53d6ed741c4fe4fe66ff43f6a4eb9af3c6ddebb010200169db3be130a9e8aff1dbff39abee477d3a224cb3e118c39794bb7ba427b707501000083cd0ce2d2734835c45331cd06f38556cf4e07634d599f59692ad9980175a7f201010022f4a629e99ca5838f56f87b050bdefa9b9f621c08745cb27b941d9c6750d99a01010032b90a4148ff984b0efee309a578cb87d278142c014f1a7fd5351b3e3cd4c7da01010082dc3ea570250357fca88652ee1628928136c29eb4910b7e5627e0ffef1d958a010100f5194f41c28960f0dba669f4715229f59f59afb5d55f50a2a7556111b8da67130101009cd7f9a65014cc6fd5c0b71391d0b70eb983ea3b03a2fbd7a13150775855953401010000000237c2148f306355078cedfe61c8574f393476a43abd2cee5b31f1c73e39db86d7000000006a47304402207ee089c64fa810ad88e03f7bad4ae57c9b7de215d222a5bf52f9259d171b717a0220643d3cb4423b5b7ffcb7b2b59eb81dede0a25319aaa0228d27e59d5e238c35a2412102641b5a033ce332a9fc0f81dee7948c099b194758d8352bd5572988ac760ae2faffffffff94646890e1cfab5204ae43e0d8f24dc5fa5a8bcdb3acdaded8b3f591c3cad4a7110000006a47304402205b92eaba4a6c029385e9cf291631b98d0c7aa6851755fb44279e2b1ebd12759702206e96f3bac252f2c5cf5edf7f8828d6358baaa9fe34aa163faeb9b31aac830e47412102577e2a3877a253d9e7587c3d77a4038b4af5e51113393c2713c6d50c9da5de6effffffff03b0040000000000001976a914ae0545a670c6f739f9a8963aee37be95df0d9b2a88acc8000000000000001976a914292e61672fc24a9a70cfa6f73a9af5655652629d88ac13050000000000001976a914ad2ab55d09559074e41e2a2c1c89742e13bee03088ac000000000100'
