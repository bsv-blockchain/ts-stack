import { GASP, type GASPRemote, type GASPNode } from '@bsv/gasp'
import { MerklePath, Script, Transaction, UnlockingScript } from '@bsv/sdk'
import { OverlayGASPStorage } from '../GASP/OverlayGASPStorage'

// A catching-up host syncs an unproven output whose parent it already
// stores (the parent transaction has other outputs that were synced first).
// The receiver strips the stored parent from its request, so the graph must
// be completed from storage.

const TOPIC = 'tm_test'
const out = (): any => ({ satoshis: 1, lockingScript: Script.fromASM('OP_TRUE') })

function fixtures(): { parent: Transaction; child: Transaction } {
  const parent = new Transaction(1, [], [out(), out()], 0)
  parent.merklePath = new MerklePath(800, [[{ offset: 0, hash: parent.id('hex'), txid: true }]])
  const child = new Transaction(
    1,
    [
      {
        sourceTXID: parent.id('hex'),
        sourceOutputIndex: 1,
        unlockingScript: new UnlockingScript([]),
        sequence: 0
      }
    ],
    [out()],
    4102444800 // non-final: an overlay-only record that is never mined
  )
  return { parent, child }
}

/** What the receiving host holds for the parent before the sync. */
type ParentState = 'unknown' | 'unspent' | 'spent'

function receiverEngine(parent: Transaction, state: ParentState): any {
  return {
    storage: {
      findOutput: jest.fn(async (txid: string, outputIndex: number) =>
        state === 'unknown' || txid !== parent.id('hex')
          ? null
          : { txid, outputIndex, topic: TOPIC, spent: state === 'spent', beef: parent.toBEEF() }
      ),
      findUTXOsForTopic: jest.fn(async () => [])
    },
    managers: {
      [TOPIC]: {
        // Admits every output; retains every previous coin.
        identifyAdmissibleOutputs: jest.fn(async (beef: number[], previousCoins: number[]) => ({
          outputsToAdmit: Transaction.fromBEEF(beef).outputs.map((_, i) => i),
          coinsToRetain: previousCoins
        })),
        identifyNeededInputs: jest.fn(async () => [])
      }
    },
    chainTracker: { isValidRootForHeight: async () => true, currentHeight: async () => 900 },
    submit: jest.fn(async () => ({}))
  }
}

function peer(parent: Transaction, child: Transaction): GASPRemote & { requestNode: jest.Mock } {
  const graphID = `${child.id('hex')}.0`
  return {
    getInitialResponse: async () => ({
      since: 0,
      UTXOList: [{ txid: child.id('hex'), outputIndex: 0, score: 1 }]
    }),
    getInitialReply: async () => ({ UTXOList: [] }),
    requestNode: jest.fn(
      async (_g: string, txid: string, outputIndex: number): Promise<GASPNode> => {
        if (txid === child.id('hex')) return { graphID, rawTx: child.toHex(), outputIndex }
        return { graphID, rawTx: parent.toHex(), outputIndex, proof: parent.merklePath!.toHex() }
      }
    ),
    submitNode: async () => undefined
  }
}

/** Runs one GASP sync of the child into a receiver that holds the parent as `state` says. */
async function syncChild(state: ParentState): Promise<{
  parent: Transaction
  child: Transaction
  engine: any
  remote: ReturnType<typeof peer>
  /** The child as it reached the engine, if it did. */
  submitted: Transaction | undefined
  /** The previous-coin indexes the topic manager was given for the child. */
  previousCoins: number[] | undefined
}> {
  const { parent, child } = fixtures()
  const engine = receiverEngine(parent, state)
  const remote = peer(parent, child)
  await new GASP(new OverlayGASPStorage(TOPIC, engine), remote, 0, '[test] ', false, true).sync(
    'peer',
    100
  )
  const submitted = engine.submit.mock.calls
    .map((call: any[]) => Transaction.fromBEEF(call[0].beef))
    .find((tx: Transaction) => tx.id('hex') === child.id('hex'))
  const replay = engine.managers[TOPIC].identifyAdmissibleOutputs.mock.calls.find(
    (call: any[]) => Transaction.fromBEEF(call[0]).id('hex') === child.id('hex')
  )
  return { parent, child, engine, remote, submitted, previousCoins: replay?.[1] }
}

describe('GASP sync of an unproven output whose parent the receiver already stores', () => {
  it('admits the output, building its BEEF with the stored parent', async () => {
    const { parent, remote, submitted, previousCoins } = await syncChild('unspent')

    // The parent was not requested: the receiver already holds it.
    expect(remote.requestNode).toHaveBeenCalledTimes(1)
    // The child reached the engine, with the parent as its input's source.
    expect(submitted).toBeDefined()
    expect(submitted?.inputs[0].sourceTransaction?.id('hex')).toBe(parent.id('hex'))
    // As in Engine.submit, the unspent stored output is the child's previous coin.
    expect(previousCoins).toEqual([0])
  })

  it('uses a stored parent that is already spent, without counting it as a coin', async () => {
    const { parent, remote, submitted, previousCoins } = await syncChild('spent')

    expect(remote.requestNode).toHaveBeenCalledTimes(1)
    expect(submitted?.inputs[0].sourceTransaction?.id('hex')).toBe(parent.id('hex'))
    // Engine.submit takes only unspent stored outputs as previous coins; the replay agrees.
    expect(previousCoins).toEqual([])
  })

  it('still requests a parent the receiver does not store, and admits the output', async () => {
    const { parent, remote, submitted, previousCoins } = await syncChild('unknown')

    expect(remote.requestNode).toHaveBeenCalledWith(expect.any(String), parent.id('hex'), 1, false)
    expect(submitted).toBeDefined()
    expect(previousCoins).toEqual([0])
  })
})

describe('OverlayGASPStorage inputs this host already stores', () => {
  const spend = (txid: string): Transaction =>
    new Transaction(
      1,
      [{ sourceTXID: txid, sourceOutputIndex: 1, unlockingScript: new UnlockingScript([]) }],
      [out()],
      0
    )
  const nodeFor = (tx: Transaction): any => ({
    txid: tx.id('hex'),
    graphID: `${tx.id('hex')}.0`,
    rawTx: tx.toHex(),
    outputIndex: 0,
    children: []
  })
  const storageWith = (findOutput: jest.Mock): any =>
    new OverlayGASPStorage(TOPIC, { storage: { findOutput }, managers: {} } as any)

  const storedParent = (parent: Transaction, overrides: Record<string, unknown> = {}) => ({
    txid: parent.id('hex'),
    outputIndex: 1,
    topic: TOPIC,
    beef: parent.toBEEF(),
    spent: false,
    ...overrides
  })

  it('reads a stripped parent from storage by outpoint, with its BEEF and spent state', async () => {
    const { parent } = fixtures()
    const node = nodeFor(spend(parent.id('hex')))
    const findOutput = jest.fn(async () => storedParent(parent))
    const storage = storageWith(findOutput)

    const known = await storage.loadKnownInputs(node)

    expect(findOutput).toHaveBeenCalledWith(parent.id('hex'), 1, TOPIC, undefined, true)
    expect(known.get(`${parent.id('hex')}.1`)?.spent).toBe(false)
    const tx = Transaction.fromBEEF(storage.getBEEFForNode(node, known))
    expect(tx.inputs[0].sourceTransaction?.id('hex')).toBe(parent.id('hex'))
  })

  it('reads one stored outpoint once when several inputs spend it', async () => {
    const { parent } = fixtures()
    const tx = new Transaction(
      1,
      [1, 2].map(() => ({
        sourceTXID: parent.id('hex'),
        sourceOutputIndex: 1,
        unlockingScript: new UnlockingScript([]),
        sequence: 0
      })),
      [out()],
      0
    )
    const findOutput = jest.fn(async () => storedParent(parent))

    await storageWith(findOutput).loadKnownInputs(nodeFor(tx))

    expect(findOutput).toHaveBeenCalledTimes(1)
  })

  it('still refuses a parent that is neither in the graph nor stored', async () => {
    const node = nodeFor(spend('77'.repeat(32)))
    const storage = storageWith(jest.fn(async () => null))

    const known = await storage.loadKnownInputs(node)

    expect(known.size).toBe(0)
    expect(() => storage.getBEEFForNode(node, known)).toThrow(
      'Required input node for unproven parent not found'
    )
  })

  it('ignores a stored BEEF that does not contain the named transaction', async () => {
    const { parent } = fixtures()
    const missing = '66'.repeat(32)
    const node = nodeFor(spend(missing))
    const storage = storageWith(
      jest.fn(async () =>
        storedParent(parent, { txid: missing, beef: parent.toBEEF(), outputIndex: 1 })
      )
    )

    expect((await storage.loadKnownInputs(node)).size).toBe(0)
  })

  it.each([
    ['topic', { topic: 'tm_other' }],
    ['txid', { txid: 'ab'.repeat(32) }],
    ['output index', { outputIndex: 0 }]
  ])(
    'refuses a stored %s that is not the requested outpoint, even when the BEEF contains the transaction',
    async (_label, override) => {
      const { parent } = fixtures()
      const node = nodeFor(spend(parent.id('hex')))
      const storage = storageWith(jest.fn(async () => storedParent(parent, override)))

      await expect(storage.loadKnownInputs(node)).rejects.toThrow(
        'Stored GASP input does not match the requested outpoint and topic'
      )
    }
  )

  it('does not look up the inputs of a proven node', async () => {
    const { parent } = fixtures()
    const findOutput = jest.fn()

    await storageWith(findOutput).loadKnownInputs({ ...nodeFor(parent), proof: 'aa' })

    expect(findOutput).not.toHaveBeenCalled()
  })
})

describe('a proven GASP root whose unproven input spends a stored output', () => {
  function anchor(tx: Transaction, height: number): void {
    tx.merklePath = new MerklePath(height, [[{ offset: 0, hash: tx.id('hex'), txid: true }]])
  }

  async function graph(acceptParentAnchor: boolean): Promise<{
    storage: OverlayGASPStorage
    engine: ReturnType<typeof receiverEngine>
    parent: Transaction
    child: Transaction
    graphID: string
    findOutput: jest.Mock
  }> {
    const parent = new Transaction(1, [], [out()], 0)
    anchor(parent, 800)
    const child = new Transaction(
      1,
      [
        {
          sourceTXID: parent.id('hex'),
          sourceOutputIndex: 0,
          unlockingScript: new UnlockingScript([]),
          sequence: 0
        }
      ],
      [out()],
      0
    )
    const root = new Transaction(
      1,
      [
        {
          sourceTXID: child.id('hex'),
          sourceOutputIndex: 0,
          unlockingScript: new UnlockingScript([]),
          sequence: 0
        }
      ],
      [out()],
      0
    )
    anchor(root, 900)
    const graphID = `${root.id('hex')}.0`
    const findOutput = jest.fn(async (txid: string) =>
      txid === parent.id('hex')
        ? {
            txid,
            outputIndex: 0,
            topic: TOPIC,
            spent: false,
            beef: parent.toBEEF()
          }
        : null
    )
    const engine = receiverEngine(parent, 'unspent')
    engine.storage.findOutput = findOutput
    engine.chainTracker = {
      isValidRootForHeight: async (merkleRoot: string) =>
        acceptParentAnchor ? true : merkleRoot === root.id('hex'),
      currentHeight: async () => 2000
    }
    const storage = new OverlayGASPStorage(TOPIC, engine)
    const node = (tx: Transaction) => ({
      graphID,
      rawTx: tx.toHex(),
      outputIndex: 0,
      proof: tx.merklePath?.toHex()
    })
    await storage.appendToGraph(node(root))
    await storage.appendToGraph(node(child), graphID)
    return { storage, engine, parent, child, graphID, findOutput }
  }

  it('checks an uncached stored parent again when finalization did not follow validation', async () => {
    const { storage, engine, parent, graphID } = await graph(false)

    await expect(storage.finalizeGraph(graphID)).rejects.toThrow(
      `Invalid merkle path for transaction ${parent.id('hex')}`
    )
    expect(engine.submit).not.toHaveBeenCalled()
  })

  it('rejects the graph when the stored parent is not anchored', async () => {
    const { storage, engine, parent, graphID } = await graph(false)

    await expect(storage.validateGraphAnchor(graphID)).rejects.toThrow(
      `Invalid merkle path for transaction ${parent.id('hex')}`
    )
    expect(engine.managers[TOPIC].identifyAdmissibleOutputs).not.toHaveBeenCalled()
    expect(engine.submit).not.toHaveBeenCalled()
  })

  it('admits the unproven input when the stored parent is anchored, and finalizes that checked parent', async () => {
    const { storage, engine, parent, child, graphID, findOutput } = await graph(true)

    await storage.validateGraphAnchor(graphID)
    const lookupsDuringValidation = findOutput.mock.calls.length
    findOutput.mockResolvedValue(null)

    await storage.finalizeGraph(graphID)

    expect(findOutput).toHaveBeenCalledTimes(lookupsDuringValidation)
    const submitted = engine.submit.mock.calls
      .map((call: any[]) => Transaction.fromBEEF(call[0].beef))
      .find((tx: Transaction) => tx.id('hex') === child.id('hex'))
    expect(submitted?.inputs[0].sourceTransaction?.id('hex')).toBe(parent.id('hex'))
    const replay = engine.managers[TOPIC].identifyAdmissibleOutputs.mock.calls.find(
      (call: any[]) => Transaction.fromBEEF(call[0]).id('hex') === child.id('hex')
    )
    expect(replay?.[1]).toEqual([0])
  })
})
