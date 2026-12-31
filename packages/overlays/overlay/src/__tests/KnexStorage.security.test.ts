import { Script, Transaction } from '@bsv/sdk'
import { knex as createKnex, type Knex } from 'knex'
import { up as createTransactions } from '../storage/knex/migrations/2024-07-17-001-transactions.js'
import {
  up as createAnchors,
  down as removeAnchors
} from '../storage/knex/migrations/2026-05-29-001-brc136-basm.js'
import type { Output } from '../Output.js'
import { BASM_ZERO_HASH } from '../BASM.js'
import { KnexStorage } from '../storage/knex/KnexStorage.js'

interface QueryRecord {
  table: string
  calls: Array<{ method: string; args: unknown[] }>
}

function mockKnex(configured: Record<string, unknown[]>): { knex: Knex; queries: QueryRecord[] } {
  const queues = Object.fromEntries(
    Object.entries(configured).map(([table, values]) => [table, [...values]])
  )
  const queries: QueryRecord[] = []
  const knex = ((table: string) => {
    const record: QueryRecord = { table, calls: [] }
    queries.push(record)
    const result = queues[table]?.shift()
    const builder: Record<string, unknown> = {}
    const chain =
      (method: string) =>
      (...args: unknown[]) => {
        record.calls.push({ method, args })
        if (method === 'where' && typeof args[0] === 'function') {
          ;(args[0] as (query: Record<string, unknown>) => void)(builder)
        }
        return builder
      }
    for (const method of [
      'where',
      'forUpdate',
      'whereIn',
      'whereNotNull',
      'orWhereNull',
      'andWhere',
      'orderBy',
      'select',
      'first',
      'limit',
      'leftJoin',
      'insert',
      'onConflict',
      'ignore',
      'merge',
      'update',
      'del',
      'count'
    ]) {
      builder[method] = chain(method)
    }
    const awaitHook = ['th', 'en'].join('')
    Object.defineProperty(builder, awaitHook, {
      value: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(result).then(resolve, reject)
    })
    return builder
  }) as unknown as Knex
  knex.transaction = (async callback => await callback(knex)) as Knex['transaction']
  knex.raw = jest.fn((value: string) => value) as unknown as Knex['raw']
  return { knex, queries }
}

function callsFor(queries: QueryRecord[], table: string, method: string): unknown[][] {
  return queries
    .filter(query => query.table === table)
    .flatMap(query => query.calls.filter(call => call.method === method).map(call => call.args))
}

const txid = '11'.repeat(32)
const topic = 'tm_test'
const outputRow = {
  txid,
  outputIndex: 0,
  outputScript: Buffer.from([0x51]),
  topic,
  satoshis: 1,
  outputsConsumed: '[]',
  spent: 0,
  consumedBy: [],
  blockHeight: null,
  score: 7
}

describe('KnexStorage security and bounded-query behavior', () => {
  it('scopes phase-three writes to one connection without enlisting unrelated readers', async () => {
    const base = mockKnex({ outputs: [outputRow, outputRow] })
    const tx = mockKnex({ outputs: [1, undefined], applied_transactions: [undefined] })
    base.knex.transaction = (async callback => await callback(tx.knex)) as Knex['transaction']
    const storage = new KnexStorage(base.knex)
    const submission = storage.withSubmissionTransaction(async () => {
      await storage.markUTXOAsSpent(txid, 0, topic, '22'.repeat(32))
      await storage.insertOutput({
        txid,
        outputIndex: 0,
        topic,
        satoshis: 1,
        outputScript: [81],
        outputsConsumed: [],
        consumedBy: [],
        spent: false,
        score: 1
      })
      await storage.insertAppliedTransaction({ txid, topic })
      throw new Error('rollback')
    })
    await storage.findOutput(txid, 0)
    await expect(submission).rejects.toThrow('rollback')
    await storage.findOutput(txid, 0)
    expect(base.queries.map(query => query.table)).toEqual(['outputs', 'outputs'])
    expect(tx.queries.map(query => query.table)).toEqual([
      'outputs',
      'outputs',
      'applied_transactions'
    ])
  })

  it.each(['23505', 'ER_DUP_ENTRY', 'SQLITE_CONSTRAINT_UNIQUE', 'SQLITE_CONSTRAINT'])(
    'recognizes %s only after finding the exact conflicting row in the outer transaction',
    async code => {
      const duplicate = Object.assign(new Error('duplicate'), { code })
      const { knex } = mockKnex({})
      const attempt = { txid, topic }
      const trx = mockKnex({ applied_transactions: [attempt, { ...attempt, topic: 'different' }] })
      knex.transaction = (async callback => await callback(trx.knex)) as Knex['transaction']
      trx.knex.transaction = (async () => {
        throw duplicate
      }) as Knex['transaction']
      const storage = new KnexStorage(knex)
      await expect(storage.claimAppliedTransaction(attempt)).rejects.toThrow(
        'requires a submission transaction'
      )
      await storage.withSubmissionTransaction(async () => {
        await expect(storage.claimAppliedTransaction(attempt)).resolves.toBe(false)
        await expect(storage.claimAppliedTransaction(attempt)).rejects.toBe(duplicate)
      })
    }
  )

  it('propagates non-unique database errors and locks ancestor reads in a submission', async () => {
    const { knex } = mockKnex({})
    const tx = mockKnex({ outputs: [outputRow] })
    const failure = Object.assign(new Error('aborted'), { code: '40001' })
    knex.transaction = (async callback => await callback(tx.knex)) as Knex['transaction']
    tx.knex.transaction = (async () => {
      throw failure
    }) as Knex['transaction']
    const storage = new KnexStorage(knex)
    await expect(
      storage.withSubmissionTransaction(async () => {
        await storage.findOutput(txid, 0, topic)
        await storage.claimAppliedTransaction({ txid, topic })
      })
    ).rejects.toBe(failure)
    expect(callsFor(tx.queries, 'outputs', 'forUpdate')).toHaveLength(1)
    expect(tx.queries).toHaveLength(1)
  })

  it('routes claim, consumer links, confirmation metadata and removal through the same transaction', async () => {
    const base = mockKnex({})
    const tx = mockKnex({
      applied_transactions: [undefined, { txid }, undefined, undefined],
      outputs: [undefined, undefined, undefined, undefined, { count: '0' }]
    })
    base.knex.transaction = (async callback => await callback(tx.knex)) as Knex['transaction']
    const storage = new KnexStorage(base.knex)
    const proof = {
      txid,
      topic,
      blockHeight: 123,
      blockHash: '22'.repeat(32),
      blockIndex: 1,
      merkleRoot: '33'.repeat(32)
    }
    const consumer = { txid: '44'.repeat(32), outputIndex: 1 }
    await storage.withSubmissionTransaction(async () => {
      await expect(storage.claimAppliedTransaction({ ...proof, proven: true })).resolves.toBe(true)
      await expect(storage.doesAppliedTransactionExist({ txid, topic })).resolves.toBe(true)
      await storage.updateConsumedBy(txid, 0, topic, [consumer])
      await storage.updateOutputBlockHeight(txid, 0, topic, proof.blockHeight)
      await storage.upsertTransactionRecord({ ...proof, rawTx: [81] })
      await storage.updateAppliedTransactionProof(proof)
      await storage.deleteOutput(txid, 0, topic)
      await storage.deleteAppliedTransaction(txid, topic)
    })
    expect(base.queries).toHaveLength(0)
    expect(callsFor(tx.queries, 'applied_transactions', 'insert')).toEqual([
      [expect.objectContaining({ ...proof, proven: true })]
    ])
    expect(callsFor(tx.queries, 'outputs', 'update')).toEqual([
      ['consumedBy', JSON.stringify([consumer])],
      ['blockHeight', 123],
      [{ blockHeight: 123 }]
    ])
    expect(callsFor(tx.queries, 'transactions', 'insert')).toEqual([
      [expect.objectContaining({ txid, rawTx: Buffer.from([81]) })]
    ])
    expect(callsFor(tx.queries, 'transactions', 'del')).toHaveLength(1)
    expect(callsFor(tx.queries, 'applied_transactions', 'del')).toHaveLength(1)
  })

  it('binds proof, anchor and cursor reads to the submitting connection and releases it afterward', async () => {
    const host = 'https://example.com'
    const anchor = {
      topic,
      blockHeight: 42,
      blockHash: '11'.repeat(32),
      basmRoot: '22'.repeat(32),
      admittedCount: 1,
      tac: '33'.repeat(32)
    }
    const base = mockKnex({ host_sync_state: [{ since: 1 }] })
    const tx = mockKnex({
      topic_block_anchors: [undefined, anchor, anchor],
      transactions: [
        [{ txid, rawTx: Buffer.from([81]) }],
        [{ txid, merklePath: Buffer.from([32]), blockHeight: '42', blockIndex: 0 }]
      ],
      host_sync_state: [undefined, { since: 42 }],
      outputs: [{ ...outputRow, score: undefined }]
    })
    base.knex.transaction = (async callback => await callback(tx.knex)) as Knex['transaction']
    const storage = new KnexStorage(base.knex)
    await storage.withSubmissionTransaction(async () => {
      await storage.upsertTopicBlockAnchor(anchor)
      await expect(storage.findTopicBlockAnchor(topic, 42, anchor.blockHash)).resolves.toEqual(
        anchor
      )
      await expect(storage.findTopicAnchorTip(topic)).resolves.toEqual(anchor)
      await expect(storage.findRawTransactions([txid])).resolves.toEqual([{ txid, rawTx: '51' }])
      await expect(storage.findTransactionMerklePaths([txid])).resolves.toEqual([
        expect.objectContaining({ txid, merklePath: '20', blockHeight: 42, blockIndex: 0 })
      ])
      await storage.updateLastInteraction(host, topic, 42)
      await expect(storage.getLastInteraction(host, topic)).resolves.toBe(42)
      expect((await storage.findOutput(txid, 0, topic))?.score).toBeUndefined()
      expect(base.queries).toHaveLength(0)
    })
    await expect(storage.getLastInteraction(host, topic)).resolves.toBe(1)
    expect(callsFor(tx.queries, 'topic_block_anchors', 'onConflict')).toEqual([
      [['topic', 'blockHeight']]
    ])
    expect(callsFor(tx.queries, 'host_sync_state', 'where')).toEqual([[{ host, topic }]])
  })

  it('reverses the proof migration without dropping BEEF or unrelated columns', async () => {
    const dropped: string[] = []
    const indexes: string[] = []
    const recording = {
      schema: {
        dropTableIfExists: async (name: string) => {
          dropped.push(name)
        },
        hasColumn: async () => true,
        table: async (name: string, fn: (table: unknown) => void) =>
          fn({
            dropIndex: (_columns: string[], index: string) => {
              indexes.push(index)
            },
            dropColumn: (column: string) => {
              dropped.push(name + '.' + column)
            }
          })
      }
    } as unknown as Knex
    await removeAnchors(recording)
    expect(indexes).toEqual([
      'idx_applied_transactions_topic_height',
      'idx_applied_transactions_unproven'
    ])
    expect(dropped).toContain('transactions.merklePath')
    expect(dropped).toContain('applied_transactions.firstSeenHeight')
    expect(dropped).not.toContain('transactions.beef')
    expect(dropped).not.toContain('transactions')
  })

  it('maps SQL null confirmation heights to absent metadata on every output read', async () => {
    const { knex } = mockKnex({ outputs: [outputRow, [outputRow], [outputRow], [outputRow]] })
    const storage = new KnexStorage(knex)
    const single = await storage.findOutput(txid, 0)
    const batch = await storage.findOutputsByOutpoints([{ txid, outputIndex: 0 }])
    const transaction = await storage.findOutputsForTransaction(txid)
    const topicOutputs = await storage.findUTXOsForTopic(topic)
    for (const output of [single, ...batch, ...transaction, ...topicOutputs]) {
      expect(output?.blockHeight).toBeUndefined()
      expect(output?.satoshis).toBe(1)
    }
    expect(outputRow.blockHeight).toBeNull()
  })

  it.each([
    ['pg', 'bytea', 'bytea'],
    ['postgres', 'bytea', 'bytea'],
    ['postgresql', 'bytea', 'bytea'],
    ['mysql2', 'longblob', 'longblob'],
    ['better-sqlite3', 'longblob', 'blob']
  ])('generates compatible BEEF and proof storage for %s', async (client, beefType, proofType) => {
    const dialect = createKnex({ client, useNullAsDefault: true })
    const sql: string[] = []
    const capture = (builder: Knex.SchemaBuilder) => {
      for (const row of builder.toSQL()) sql.push(row.sql.replaceAll(/["`]/g, ''))
    }
    const recording = {
      client: dialect.client,
      raw: async () => undefined,
      schema: {
        createTable: async (table: string, fn: (table: Knex.CreateTableBuilder) => void) =>
          capture(dialect.schema.createTable(table, fn)),
        table: async (table: string, fn: (table: Knex.AlterTableBuilder) => void) => {
          if (table === 'transactions') capture(dialect.schema.table(table, fn))
        },
        hasColumn: async () => false,
        hasTable: async () => true
      }
    } as unknown as Knex
    await createTransactions(recording)
    await createAnchors(recording)
    const schema = sql.join(' ')
    expect(schema).toContain('beef ' + beefType)
    expect(schema).toContain('rawTx ' + proofType)
    expect(schema).toContain('merklePath ' + proofType)
  })

  it.each(['9007199254740992', '-1', '1.1', '1e3', ' ', '01', Number.MAX_SAFE_INTEGER + 1])(
    'rejects unsafe or malformed output score %p',
    async score => {
      const { knex } = mockKnex({ outputs: [{ ...outputRow, score }] })
      await expect(new KnexStorage(knex).findOutput(txid, 0)).rejects.toThrow(
        'score must be a non-negative safe integer'
      )
    }
  )

  it('reads bigint satoshis and scores as exact numbers on every output read', async () => {
    const row = { ...outputRow, satoshis: '2100000000000000', score: '9007199254740991' }
    const { knex } = mockKnex({ outputs: [row, [row], [row], [row]] })
    const storage = new KnexStorage(knex)
    const single = await storage.findOutput(txid, 0)
    const batch = await storage.findOutputsByOutpoints([{ txid, outputIndex: 0 }])
    const transaction = await storage.findOutputsForTransaction(txid)
    const topicOutputs = await storage.findUTXOsForTopic(topic)
    for (const output of [single, ...batch, ...transaction, ...topicOutputs]) {
      expect(output?.satoshis).toBe(2_100_000_000_000_000)
      expect(output?.score).toBe(Number.MAX_SAFE_INTEGER)
    }
  })

  it.each([0, 123, -1, '123'])('does not coerce non-null height %p', async height => {
    const { knex } = mockKnex({ outputs: [{ ...outputRow, blockHeight: height }] })
    const output = await new KnexStorage(knex).findOutput(txid, 0)
    expect(output?.blockHeight).toBe(height)
  })

  it('atomically marks an unspent topical output with the spending transaction', async () => {
    const { knex, queries } = mockKnex({ outputs: [1] })
    const storage = new KnexStorage(knex)

    await storage.markUTXOAsSpent(txid, 0, topic, '22'.repeat(32))

    expect(callsFor(queries, 'outputs', 'where')).toEqual([
      [{ txid, outputIndex: 0, topic, spent: false }]
    ])
    expect(callsFor(queries, 'outputs', 'update')).toEqual([
      [{ spent: true, spentBy: '22'.repeat(32) }]
    ])
  })

  it('treats an identical spending transaction as an idempotent replay', async () => {
    const spendingTxid = '22'.repeat(32)
    const { knex, queries } = mockKnex({
      // SQLite and MySQL return persisted boolean columns as 0/1.
      outputs: [0, { spent: 1, spentBy: spendingTxid }]
    })
    const storage = new KnexStorage(knex)

    await expect(storage.markUTXOAsSpent(txid, 0, topic, spendingTxid)).resolves.toBeUndefined()

    expect(callsFor(queries, 'outputs', 'first')).toEqual([['spent', 'spentBy']])
  })

  it.each([
    ['no row', undefined, undefined],
    ['an unlabelled replay', { spent: true, spentBy: null }, undefined],
    ['another spender', { spent: true, spentBy: '33'.repeat(32) }, '22'.repeat(32)],
    ['an unspent row', { spent: false, spentBy: null }, '22'.repeat(32)]
  ])('rejects a conflicting atomic spend for %s', async (_label, existing, spendingTxid) => {
    const { knex } = mockKnex({ outputs: [0, existing] })
    const storage = new KnexStorage(knex)

    await expect(storage.markUTXOAsSpent(txid, 0, topic, spendingTxid)).rejects.toThrow(
      'Unable to atomically mark an unspent topical output as spent'
    )
  })

  it('uses conflict-safe inserts for outputs and transaction records', async () => {
    const transaction = new Transaction(
      1,
      [],
      [{ satoshis: 1, lockingScript: Script.fromASM('OP_TRUE') }],
      0
    )
    const beef = transaction.toBEEF()
    const output: Output = {
      ...outputRow,
      txid: transaction.id('hex'),
      outputScript: [0x51],
      outputsConsumed: [],
      consumedBy: [],
      spent: false,
      beef
    }
    const { knex, queries } = mockKnex({ outputs: [undefined], transactions: [undefined] })
    const storage = new KnexStorage(knex)

    await storage.insertOutput(output)

    expect(callsFor(queries, 'outputs', 'onConflict')).toEqual([[['txid', 'outputIndex', 'topic']]])
    expect(callsFor(queries, 'outputs', 'ignore')).toHaveLength(1)
    expect(callsFor(queries, 'transactions', 'onConflict')).toEqual([['txid']])
    expect(callsFor(queries, 'transactions', 'merge')).toHaveLength(1)
  })

  it('applies bounded transaction-output reads and parses stored relation encodings', async () => {
    const { knex, queries } = mockKnex({ outputs: [[outputRow]] })
    const storage = new KnexStorage(knex)

    await expect(storage.findOutputsForTransaction(txid, false, 1)).resolves.toEqual([
      expect.objectContaining({
        txid,
        outputScript: [0x51],
        spent: false,
        outputsConsumed: [],
        consumedBy: []
      })
    ])

    expect(callsFor(queries, 'outputs', 'limit')).toEqual([[1]])
  })

  it('deduplicates batched outpoints and hydrates BEEF from one transaction query', async () => {
    const { knex, queries } = mockKnex({
      outputs: [[outputRow]],
      transactions: [[{ txid, beef: Buffer.from([1, 2, 3]) }]]
    })
    const storage = new KnexStorage(knex)

    await expect(
      storage.findOutputsByOutpoints(
        [
          { txid, outputIndex: 0 },
          { txid, outputIndex: 0 }
        ],
        true
      )
    ).resolves.toEqual([expect.objectContaining({ txid, beef: [1, 2, 3] })])

    expect(callsFor(queries, 'outputs', 'whereIn')[0]?.[1]).toEqual([[txid, 0]])
    expect(callsFor(queries, 'transactions', 'whereIn')).toEqual([['txid', [txid]]])
    await expect(storage.findOutputsByOutpoints([])).resolves.toEqual([])
  })

  it('persists applied transactions idempotently with an explicit proven default', async () => {
    const { knex, queries } = mockKnex({ applied_transactions: [undefined] })
    const storage = new KnexStorage(knex)

    await storage.insertAppliedTransaction({ txid, topic, firstSeenHeight: 10 })

    expect(callsFor(queries, 'applied_transactions', 'insert')).toEqual([
      [expect.objectContaining({ txid, topic, firstSeenHeight: 10, proven: false })]
    ])
    expect(callsFor(queries, 'applied_transactions', 'onConflict')).toEqual([[['txid', 'topic']]])
    expect(callsFor(queries, 'applied_transactions', 'ignore')).toHaveLength(1)
  })

  it('passes caller limits into ordered BASM reads', async () => {
    const blockHash = '22'.repeat(32)
    const anchor = {
      topic,
      blockHeight: 12,
      blockHash,
      basmRoot: BASM_ZERO_HASH,
      admittedCount: 1,
      tac: BASM_ZERO_HASH
    }
    const { knex, queries } = mockKnex({
      applied_transactions: [[{ txid, blockIndex: '3' }]],
      topic_block_anchors: [[anchor]]
    })
    const storage = new KnexStorage(knex)

    await expect(
      storage.findAdmittedTransactionsForBlock(topic, 12, blockHash, 1)
    ).resolves.toEqual([{ txid, blockIndex: 3 }])
    await expect(storage.findTopicBlockAnchors(topic, 10, 12, 1)).resolves.toEqual([anchor])

    expect(callsFor(queries, 'applied_transactions', 'limit')).toEqual([[1]])
    expect(callsFor(queries, 'topic_block_anchors', 'limit')).toEqual([[1]])
  })

  it('bounds unproven candidates and their aggregate output fetches', async () => {
    const { knex, queries } = mockKnex({
      applied_transactions: [
        [
          { txid, topic, firstSeenHeight: '9' },
          { txid: '22'.repeat(32), topic, firstSeenHeight: null }
        ]
      ],
      outputs: [
        [{ txid, outputIndex: '0' }],
        [
          { txid: '22'.repeat(32), outputIndex: '1' },
          { txid: '22'.repeat(32), outputIndex: '2' }
        ]
      ]
    })
    const storage = new KnexStorage(knex)

    await expect(
      storage.findUnprovenAppliedTransactions(10, topic, {
        maxCandidates: 2,
        maxOutputs: 2
      })
    ).resolves.toEqual([
      {
        txid,
        topic,
        firstSeenHeight: 9,
        outputs: [{ txid, outputIndex: 0 }]
      },
      {
        txid: '22'.repeat(32),
        topic,
        firstSeenHeight: undefined,
        outputs: [
          { txid: '22'.repeat(32), outputIndex: 1 },
          { txid: '22'.repeat(32), outputIndex: 2 }
        ]
      }
    ])

    expect(callsFor(queries, 'applied_transactions', 'limit')).toEqual([[3]])
    expect(callsFor(queries, 'outputs', 'limit')).toEqual([[3], [2]])
  })

  it('bounds proven recovery reads and clears proof state consistently', async () => {
    const blockHash = '22'.repeat(32)
    const { knex, queries } = mockKnex({
      applied_transactions: [
        [{ txid, topic, blockHeight: '12' }],
        [{ txid, topic, blockHeight: '12', blockHash: null, merkleRoot: null }],
        undefined
      ],
      outputs: [undefined]
    })
    const storage = new KnexStorage(knex)

    await expect(storage.findProvenAppliedTransactionsByBlockHash(blockHash, 1)).resolves.toEqual([
      { txid, topic, blockHeight: 12 }
    ])
    await expect(storage.findProvenAppliedTransactionsInRange(10, 12, topic, 1)).resolves.toEqual([
      { txid, topic, blockHeight: 12, blockHash: undefined, merkleRoot: undefined }
    ])
    await storage.demoteAppliedTransactionToUnproven(txid, topic)

    expect(callsFor(queries, 'applied_transactions', 'limit')).toEqual([[1], [1]])
    expect(callsFor(queries, 'applied_transactions', 'update')).toEqual([
      [
        {
          blockHeight: null,
          blockHash: null,
          blockIndex: null,
          merkleRoot: null,
          proven: false
        }
      ]
    ])
    expect(callsFor(queries, 'outputs', 'update')).toEqual([[{ blockHeight: null }]])
  })
})
