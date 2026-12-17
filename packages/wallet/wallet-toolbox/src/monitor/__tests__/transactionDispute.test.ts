import { Monitor } from '../Monitor'
import { terminalNoteWhen } from '../../utility/terminalReqNotes'
import { EntityProvenTxReq } from '../../storage/schema/entities/EntityProvenTxReq'
import { TransactionDispute } from '../../sdk/types'
import { hasFinalDispute, isOpenInputDispute } from '../disputeFinality'
import {
  LOCAL_PARENT_FAILED,
  competingTxidsFromRejection,
  normalizeCompetingTxids,
  DEFAULT_DISPUTE_FINAL_DEPTH,
  transactionDisputeFromReq
} from '../transactionDispute'
import {
  addDisputeRecord,
  broadcastRejectionDispute,
  evidenceOf,
  finalDispute,
  rejectionDispute,
  TRANSACTION_DISPUTE_NOTE
} from '../../utility/transactionDisputeRecord'

const TXID = 'aa'.repeat(32)
const WINNER = 'bb'.repeat(32)
const PARENT = 'cc'.repeat(32)

function req(status: string, notes: object[]): any {
  return { txid: TXID, status, history: JSON.stringify({ notes }) }
}

describe('transactionDisputeFromReq', () => {
  test('returns undefined for a request that is not terminally rejected', () => {
    expect(transactionDisputeFromReq(req('unmined', []))).toBeUndefined()
    expect(transactionDisputeFromReq(req('completed', []))).toBeUndefined()
  })

  test('reads a double spend recorded by the Arcade SSE task', () => {
    const dispute = transactionDisputeFromReq(
      req('doubleSpend', [
        { what: 'arcSSE', when: '2026-12-10T10:00:00.000Z', arcStatus: 'SEEN_ON_NETWORK' },
        {
          what: 'arcSSETerminalRejection',
          when: '2026-12-10T10:05:00.000Z',
          statusCode: 466,
          extraInfo: `UTXO_SPENT (70): utxo already spent by tx ${WINNER}`,
          inputConflict: true,
          competingTxs: WINNER
        }
      ])
    )
    expect(dispute).toEqual({
      txid: TXID,
      reason: 'doubleSpend',
      source: 'arcSSE',
      statusCode: 466,
      competingTxs: [WINNER],
      detail: `UTXO_SPENT (70): utxo already spent by tx ${WINNER}`,
      when: '2026-12-10T10:05:00.000Z'
    })
  })

  test('reads competing txids recorded by the reconcile task', () => {
    const dispute = transactionDisputeFromReq(
      req('doubleSpend', [
        {
          what: 'proactiveTerminalReconciliation',
          when: '2026-12-10T11:00:00.000Z',
          provider: 'arcade',
          providerStatus: 'REJECTED',
          statusCode: 466,
          description: 'UTXO_SPENT',
          inputConflict: true,
          competingTxs: `${WINNER},${PARENT}`
        }
      ])
    )
    expect(dispute).toMatchObject({
      reason: 'doubleSpend',
      source: 'reconcile',
      statusCode: 466,
      competingTxs: [WINNER, PARENT],
      detail: 'UTXO_SPENT'
    })
  })

  test('recovers the competing txid from the rejection detail when no list was recorded', () => {
    const dispute = transactionDisputeFromReq(
      req('doubleSpend', [
        {
          what: 'arcSSETerminalRejection',
          extraInfo: `UTXO_SPENT (70): utxo already spent by tx ${WINNER.toUpperCase()}`,
          inputConflict: true
        }
      ])
    )
    expect(dispute?.competingTxs).toEqual([WINNER])
  })

  test('uses the latest terminal note and reports an invalid transaction', () => {
    const dispute = transactionDisputeFromReq(
      req('invalid', [
        { what: 'arcSSETerminalRejection', statusCode: 466, inputConflict: true, competingTxs: WINNER },
        { what: 'arcSSETerminalRejection', statusCode: 461, extraInfo: 'script rejected', inputConflict: false }
      ])
    )
    expect(dispute).toMatchObject({ reason: 'invalid', statusCode: 461, competingTxs: [], detail: 'script rejected' })
  })

  test('reports a transaction that failed because a parent failed', () => {
    const dispute = transactionDisputeFromReq(
      req('invalid', [
        { what: 'failedParentCascade', when: '2026-12-10T12:00:00.000Z', parentTxids: `${PARENT},${WINNER}` }
      ])
    )
    expect(dispute).toMatchObject({ reason: 'ancestorFailed', ancestorTxid: PARENT, competingTxs: [] })
  })

  test('reports a failed parent that the reconcile task recorded as its own verdict', () => {
    const dispute = transactionDisputeFromReq(
      req('invalid', [
        {
          what: 'proactiveTerminalReconciliation',
          when: '2026-12-10T12:00:00.000Z',
          provider: 'local-storage',
          providerStatus: 'LOCAL_PARENT_FAILED',
          description: `Local parent request is terminal: ${PARENT}`,
          inputConflict: false
        },
        { what: 'proactiveFailedParentQuarantine', checked: 1, confirmed: 0, parentTxids: PARENT }
      ])
    )
    expect(dispute).toEqual({
      txid: TXID,
      reason: 'ancestorFailed',
      source: 'reconcile',
      competingTxs: [],
      ancestorTxid: PARENT,
      when: '2026-12-10T12:00:00.000Z'
    })
  })

  test('a doubleSpend request with no evidence is missing inputs; an invalid one is not a dispute', () => {
    expect(transactionDisputeFromReq(req('doubleSpend', []))).toEqual({
      txid: TXID,
      reason: 'missingInputs',
      source: 'storage',
      competingTxs: []
    })
    expect(transactionDisputeFromReq({ txid: TXID, status: 'invalid', history: 'not json' } as any)).toBeUndefined()
  })

  test('ignores malformed competing txids', () => {
    const dispute = transactionDisputeFromReq(
      req('doubleSpend', [{ what: 'arcSSETerminalRejection', competingTxs: `${WINNER},nothex,${WINNER}` }])
    )
    expect(dispute?.competingTxs).toEqual([WINNER])
  })
})

describe('transactionDisputeFromReq with incomplete history', () => {
  test.each([
    ['history that is not JSON', '{not json'],
    ['history without notes', JSON.stringify({})],
    ['history with notes that are not a list', JSON.stringify({ notes: 'x' })],
    ['history that is null', null],
    ['notes that are not note objects', JSON.stringify({ notes: [null, 7, { what: 9 }] })]
  ])('reads no network verdict from %s', (_name, history) => {
    // Without a record of a network rejection, an invalid request is a verdict of the wallet.
    expect(transactionDisputeFromReq({ txid: TXID, status: 'invalid', history })).toBeUndefined()
    // A doubleSpend status is always a network verdict.
    expect(transactionDisputeFromReq({ txid: TXID, status: 'doubleSpend', history })).toEqual({
      txid: TXID,
      reason: 'missingInputs',
      source: 'storage',
      competingTxs: []
    })
  })

  test('reads a parsed history object and a note without optional fields', () => {
    const dispute = transactionDisputeFromReq({
      txid: TXID,
      status: 'invalid',
      history: { notes: [{ what: 'arcSSETerminalRejection', when: '', statusCode: '461' }] }
    })
    expect(dispute).toEqual({ txid: TXID, reason: 'invalid', source: 'arcSSE', competingTxs: [] })
  })

  test('reports a failed ancestor without a txid when no note names the parent', () => {
    expect(transactionDisputeFromReq(req('invalid', [{ what: 'failedParentCascade' }]))).toEqual({
      txid: TXID,
      reason: 'ancestorFailed',
      source: 'storage',
      competingTxs: []
    })
    expect(
      transactionDisputeFromReq(
        req('invalid', [{ what: 'proactiveTerminalReconciliation', providerStatus: LOCAL_PARENT_FAILED }])
      )
    ).toEqual({ txid: TXID, reason: 'ancestorFailed', source: 'reconcile', competingTxs: [] })
  })
})

describe('competing txid helpers', () => {
  test('normalizeCompetingTxids drops values that are not txids and stops at the limit', () => {
    expect(normalizeCompetingTxids(undefined)).toEqual([])
    expect(normalizeCompetingTxids([7, null, 'zz', ` ${WINNER.toUpperCase()} `, WINNER])).toEqual([WINNER])
    const many = Array.from({ length: 40 }, (_, i) => i.toString(16).padStart(64, '0'))
    expect(normalizeCompetingTxids(many)).toHaveLength(24)
  })

  test('competingTxidsFromRejection uses the list first, then the detail text', () => {
    expect(competingTxidsFromRejection([WINNER], `already spent by tx ${PARENT}`)).toEqual([WINNER])
    expect(competingTxidsFromRejection([], `already spent by tx ${PARENT}`)).toEqual([PARENT])
    expect(competingTxidsFromRejection(undefined)).toEqual([])
  })
})

describe('Monitor.callOnTransactionDisputed', () => {
  const dispute: TransactionDispute = { txid: TXID, reason: 'doubleSpend', source: 'arcSSE', competingTxs: [WINNER] }

  function fakeMonitor(onTransactionDisputed?: (d: TransactionDispute) => Promise<void>): any {
    return Object.assign(Object.create(Monitor.prototype), {
      onTransactionDisputed,
      logEvent: jest.fn().mockResolvedValue(undefined)
    })
  }

  test('does nothing when the application supplied no callback', async () => {
    const monitor = fakeMonitor()
    expect(() => monitor.callOnTransactionDisputed(dispute)).not.toThrow()
    await new Promise(resolve => setImmediate(resolve))
    expect(monitor.logEvent).not.toHaveBeenCalled()
  })

  test('gives the application its own copy of the dispute', async () => {
    const seen: TransactionDispute[] = []
    const monitor = fakeMonitor(async d => {
      seen.push(d)
      d.competingTxs.push('mutated')
    })
    monitor.callOnTransactionDisputed(dispute)
    await new Promise(resolve => setImmediate(resolve))
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ txid: TXID, reason: 'doubleSpend' })
    expect(dispute.competingTxs).toEqual([WINNER])
  })

  test('logs a callback failure and does not throw', async () => {
    const monitor = fakeMonitor(async () => {
      throw new Error('application failure')
    })
    monitor.callOnTransactionDisputed(dispute)
    await new Promise(resolve => setImmediate(resolve))
    expect(monitor.logEvent).toHaveBeenCalledWith('error1', expect.stringContaining('onTransactionDisputed'))
  })
})

describe('transactionDisputeFromReq and the life of a request', () => {
  const ORPHAN = { what: 'arcSSETerminalRejection', arcStatus: 'SEEN_IN_ORPHAN_MEMPOOL', inputConflict: true }

  test.each([
    ['an orphan mempool status', ORPHAN],
    ['a missing inputs code', { what: 'arcSSETerminalRejection', statusCode: 462, extraInfo: 'missing inputs' }],
    ['a poll verdict with no evidence', { what: 'proactiveTerminalReconciliation', inputConflict: true }]
  ])('reports missingInputs, not doubleSpend, for %s', (_name, note) => {
    expect(transactionDisputeFromReq(req('doubleSpend', [note]))).toMatchObject({
      reason: 'missingInputs',
      competingTxs: []
    })
  })

  test.each([
    ['status code 466', { what: 'arcSSETerminalRejection', statusCode: 466 }],
    ['a competing txid', { what: 'proactiveTerminalReconciliation', competingTxs: WINNER }],
    ['the DOUBLE_SPEND_ATTEMPTED status', { what: 'arcSSETerminalRejection', arcStatus: 'DOUBLE_SPEND_ATTEMPTED' }],
    ['a poll status', { what: 'proactiveTerminalReconciliation', providerStatus: 'DOUBLE_SPEND_ATTEMPTED' }],
    ['the rejection text', { what: 'arcSSETerminalRejection', extraInfo: `utxo already spent by tx ${WINNER}` }]
  ])('reports doubleSpend when the evidence is %s', (_name, note) => {
    expect(transactionDisputeFromReq(req('doubleSpend', [note]))).toMatchObject({ reason: 'doubleSpend' })
  })

  function entityWithRejection(): EntityProvenTxReq {
    // The real request entity writes the status notes and sets the note order.
    const entity = new EntityProvenTxReq({
      created_at: new Date(),
      updated_at: new Date(),
      provenTxReqId: 1,
      txid: TXID,
      status: 'unmined',
      attempts: 0,
      notified: false,
      history: '{}',
      notify: '{}',
      rawTx: [1]
    })
    entity.status = 'doubleSpend'
    entity.addHistoryNote({
      when: terminalNoteWhen(entity.history.notes),
      what: 'arcSSETerminalRejection',
      statusCode: 466,
      inputConflict: true,
      competingTxs: WINNER
    })
    return entity
  }

  function read(entity: EntityProvenTxReq): ReturnType<typeof transactionDisputeFromReq> {
    return transactionDisputeFromReq({ txid: TXID, status: entity.status, history: JSON.stringify(entity.history) })
  }

  test('keeps the original rejection when the double spend review does not disprove it', () => {
    const entity = entityWithRejection()
    const original = read(entity)
    expect(original).toMatchObject({ reason: 'doubleSpend', statusCode: 466, competingTxs: [WINNER] })

    // TaskReviewDoubleSpends moves the request to review: it is not listed.
    entity.status = 'unfail'
    expect(read(entity)).toBeUndefined()

    // TaskUnFail finds no proof and returns the request to invalid.
    entity.status = 'invalid'
    entity.addHistoryNote({ what: 'unfailProofRejected' }, true)
    expect(read(entity)).toEqual(original)
  })

  test('drops the rejection of a request that recovered and is rejected again without detail', () => {
    const entity = entityWithRejection()
    // No wait is needed: the entity dates each status note after every earlier note.
    entity.status = 'unfail'
    entity.status = 'unmined'
    // A later failure by a verdict of the wallet itself is not a dispute.
    entity.status = 'invalid'
    expect(read(entity)).toBeUndefined()
  })

  test('keeps the original rejection when the review status was set without a status note', () => {
    const history = {
      notes: [
        {
          when: '2026-12-01T10:00:00.000Z',
          what: 'arcSSETerminalRejection',
          statusCode: 466,
          inputConflict: true,
          competingTxs: WINNER
        },
        { when: '2026-12-02T10:00:00.000Z', what: 'status', status_was: 'unfail', status_now: 'invalid' },
        { when: '2026-12-02T10:00:00.000Z', what: 'unfailProofRejected' }
      ]
    }
    expect(transactionDisputeFromReq({ txid: TXID, status: 'invalid', history })).toMatchObject({
      reason: 'doubleSpend',
      source: 'arcSSE',
      statusCode: 466,
      competingTxs: [WINNER]
    })
  })

  test('uses the terminal note of a rejection that arrives while the request is under review', () => {
    // The entity writes the status note after the task made the terminal note.
    const history = {
      notes: [
        { when: '2026-12-01T10:00:00.000Z', what: 'arcSSETerminalRejection', statusCode: 461 },
        { when: '2026-12-02T10:00:00.000Z', what: 'status', status_was: 'doubleSpend', status_now: 'unfail' },
        { when: '2026-12-03T10:00:00.000Z', what: 'arcSSETerminalRejection', statusCode: 466, competingTxs: WINNER },
        { when: '2026-12-03T10:00:00.250Z', what: 'status', status_was: 'unfail', status_now: 'doubleSpend' }
      ]
    }
    expect(transactionDisputeFromReq({ txid: TXID, status: 'doubleSpend', history })).toMatchObject({
      reason: 'doubleSpend',
      statusCode: 466,
      competingTxs: [WINNER]
    })
  })

  test('reports doubleSpend for the UTXO_SPENT text without a status code', () => {
    expect(
      transactionDisputeFromReq(req('doubleSpend', [{ what: 'arcSSETerminalRejection', extraInfo: 'UTXO_SPENT (70)' }]))
    ).toMatchObject({ reason: 'doubleSpend' })
  })

  test('uses a terminal note written after the request left an earlier rejection', () => {
    const history = {
      notes: [
        { when: '2026-12-01T10:00:00.000Z', what: 'arcSSETerminalRejection', statusCode: 461 },
        { when: '2026-12-02T10:00:00.000Z', what: 'status', status_was: 'unfail', status_now: 'unmined' },
        { when: '2026-12-03T10:00:00.000Z', what: 'arcSSETerminalRejection', statusCode: 466, competingTxs: WINNER }
      ]
    }
    expect(transactionDisputeFromReq({ txid: TXID, status: 'doubleSpend', history })).toMatchObject({
      reason: 'doubleSpend',
      statusCode: 466,
      when: '2026-12-03T10:00:00.000Z'
    })
  })

  test.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'does not take a note named %s as a terminal note',
    what => {
      expect(transactionDisputeFromReq(req('invalid', [{ what }]))).toBeUndefined()
      expect(transactionDisputeFromReq(req('doubleSpend', [{ what }]))).toMatchObject({ source: 'storage' })
    }
  )

  test('reads the failed parent from the reconcile verdict note itself', () => {
    expect(
      transactionDisputeFromReq(
        req('invalid', [
          { what: 'proactiveTerminalReconciliation', providerStatus: LOCAL_PARENT_FAILED, parentTxids: PARENT }
        ])
      )
    ).toEqual({ txid: TXID, reason: 'ancestorFailed', source: 'reconcile', competingTxs: [], ancestorTxid: PARENT })
  })
})

describe('transactionDisputeFromReq for a rejection by the broadcast call', () => {
  // Note shapes as the broadcast services and attemptToPostReqsToNetwork write them.
  const verdict = (newReqStatus: string): object => ({
    when: '2026-12-05T10:00:01.000Z',
    what: 'aggregateResults',
    aggStatus: newReqStatus === 'doubleSpend' ? 'doubleSpend' : 'invalidTx',
    newReqStatus,
    newTxStatus: 'failed'
  })
  const arcade = (fields: object): object => ({
    when: '2026-12-05T10:00:00.000Z',
    name: 'Arcade',
    what: 'postRawTxDoubleSpend',
    txid: TXID,
    ...fields
  })

  test('an Arcade orphan answer is missing inputs', () => {
    expect(
      transactionDisputeFromReq(
        req('doubleSpend', [arcade({ txStatus: 'SEEN_IN_ORPHAN_MEMPOOL' }), verdict('doubleSpend')])
      )
    ).toEqual({
      txid: TXID,
      reason: 'missingInputs',
      source: 'storage',
      competingTxs: [],
      when: '2026-12-05T10:00:01.000Z'
    })
  })

  test('an Arcade double spend answer names the competing transaction', () => {
    expect(
      transactionDisputeFromReq(
        req('doubleSpend', [
          arcade({ txStatus: 'DOUBLE_SPEND_ATTEMPTED', competingTxs: WINNER, extraInfo: 'conflict' }),
          verdict('doubleSpend')
        ])
      )
    ).toEqual({
      txid: TXID,
      reason: 'doubleSpend',
      source: 'storage',
      competingTxs: [WINNER],
      detail: 'conflict',
      when: '2026-12-05T10:00:01.000Z'
    })
  })

  test('an ARC error answer gives its status code under the name `status`', () => {
    const note = { name: 'ARC', what: 'postRawTxError', status: 466, extraInfo: `already spent by tx ${WINNER}` }
    expect(transactionDisputeFromReq(req('doubleSpend', [note, verdict('doubleSpend')]))).toMatchObject({
      reason: 'doubleSpend',
      statusCode: 466,
      competingTxs: [WINNER]
    })
  })

  test.each([
    ['postRawTxErrorMissingInputs', 'missingInputs'],
    ['postRawTxErrorMempoolConflict', 'doubleSpend']
  ])('the WhatsOnChain note %s is %s', (what, reason) => {
    expect(transactionDisputeFromReq(req('doubleSpend', [{ what }, verdict('doubleSpend')]))).toMatchObject({
      reason,
      source: 'storage'
    })
  })

  test.each([
    [
      'ARC postBeef status of an extra txid',
      { what: 'postBeefGetTxDataError', txStatus: 'DOUBLE_SPEND_ATTEMPTED' },
      'doubleSpend'
    ],
    ['Bitails missing inputs', { what: 'postRawsErrorMissingInputs' }, 'missingInputs']
  ])('reads the note of %s', (_name, note, reason) => {
    expect(transactionDisputeFromReq(req('doubleSpend', [note, verdict('doubleSpend')]))).toMatchObject({ reason })
  })

  test('takes the status code and the detail from the answer that proves the conflict', () => {
    const notes = [
      { name: 'WhatsOnChain', what: 'postRawTxError', status: 503, data: 'service unavailable' },
      { name: 'ARC', what: 'postRawTxError', status: 466, extraInfo: `already spent by tx ${WINNER}` },
      verdict('doubleSpend')
    ]
    expect(transactionDisputeFromReq(req('doubleSpend', notes))).toMatchObject({
      reason: 'doubleSpend',
      statusCode: 466,
      detail: `already spent by tx ${WINNER}`,
      competingTxs: [WINNER]
    })
  })

  test('does not take a transport status for the status code of the rejection', () => {
    const notes = [{ name: 'WhatsOnChain', what: 'postRawTxError', status: 503 }, verdict('doubleSpend')]
    const dispute = transactionDisputeFromReq(req('doubleSpend', notes))
    expect(dispute).toMatchObject({ reason: 'missingInputs' })
    expect(dispute).not.toHaveProperty('statusCode')
  })

  test('an invalid verdict of the broadcast services is a dispute', () => {
    const note = { name: 'ARC', what: 'postRawTxError', status: 461, extraInfo: 'malformed' }
    expect(transactionDisputeFromReq(req('invalid', [note, verdict('invalid')]))).toEqual({
      txid: TXID,
      reason: 'invalid',
      source: 'storage',
      statusCode: 461,
      competingTxs: [],
      detail: 'malformed',
      when: '2026-12-05T10:00:01.000Z'
    })
  })

  test.each([
    ['a proof that never arrived', [{ what: 'status', status_was: 'unmined', status_now: 'invalid' }]],
    ['a request that fails validation', [{ what: 'validateReqFailed' }]],
    ['a successful broadcast', [{ what: 'postRawTxSuccess', txStatus: 'SEEN_ON_NETWORK' }]]
  ])('an invalid request from %s is not a dispute', (_name, notes) => {
    expect(transactionDisputeFromReq(req('invalid', notes))).toBeUndefined()
  })

  test('keeps the broadcast verdict when the double spend review does not disprove it', () => {
    const notes = [
      arcade({ txStatus: 'DOUBLE_SPEND_ATTEMPTED', competingTxs: WINNER }),
      verdict('doubleSpend'),
      { when: '2026-12-06T10:00:00.000Z', what: 'status', status_was: 'doubleSpend', status_now: 'unfail' },
      { when: '2026-12-07T10:00:00.000Z', what: 'status', status_was: 'unfail', status_now: 'invalid' },
      { when: '2026-12-07T10:00:00.000Z', what: 'unfailProofRejected' }
    ]
    expect(transactionDisputeFromReq(req('invalid', notes))).toMatchObject({
      reason: 'doubleSpend',
      competingTxs: [WINNER]
    })
  })
})

describe('transactionDisputeFromReq and the recorded verdict', () => {
  const verdict = (newReqStatus: string, when: string): object => ({ when, what: 'aggregateResults', newReqStatus })

  test('text in the detail does not turn a recorded invalid verdict into a double spend', () => {
    const note = {
      what: 'arcSSETerminalRejection',
      statusCode: 461,
      inputConflict: false,
      extraInfo: 'txn-mempool-conflict'
    }
    expect(transactionDisputeFromReq(req('invalid', [note]))).toMatchObject({
      reason: 'invalid',
      detail: 'txn-mempool-conflict'
    })
  })

  test('the check of the wallet proves a double spend that the service reported as missing inputs', () => {
    const notes = [
      { when: '2026-12-05T10:00:00.000Z', what: 'postRawTxErrorMissingInputs' },
      {
        when: '2026-12-05T10:00:00.500Z',
        what: 'confirmDoubleSpend',
        inputsSpent: 1,
        inputsUnspent: 0,
        competingTxs: WINNER
      },
      verdict('doubleSpend', '2026-12-05T10:00:01.000Z')
    ]
    expect(transactionDisputeFromReq(req('doubleSpend', notes))).toEqual({
      txid: TXID,
      reason: 'doubleSpend',
      source: 'storage',
      competingTxs: [WINNER],
      when: '2026-12-05T10:00:01.000Z'
    })
  })

  test('reads the check of the wallet when its note follows the verdict note', () => {
    // The broadcast path without write fences dates the verdict note first.
    const notes = [
      { when: '2026-12-05T10:00:00.000Z', what: 'postRawTxErrorMissingInputs' },
      verdict('doubleSpend', '2026-12-05T10:00:00.400Z'),
      { when: '2026-12-05T10:00:00.500Z', what: 'confirmDoubleSpend', inputsSpent: 1, competingTxs: WINNER },
      // A later note of another kind is not evidence.
      { when: '2026-12-05T10:00:00.600Z', what: 'postRawTxErrorMempoolConflict' }
    ]
    expect(transactionDisputeFromReq(req('doubleSpend', notes))).toMatchObject({
      reason: 'doubleSpend',
      competingTxs: [WINNER]
    })
    expect(transactionDisputeFromReq(req('doubleSpend', [notes[0], notes[1], notes[3]]))).toMatchObject({
      reason: 'missingInputs'
    })
  })

  test('a check of the wallet that found no spent input proves nothing', () => {
    const notes = [
      { when: '2026-12-05T10:00:00.500Z', what: 'confirmDoubleSpend', inputsSpent: 0, inputsUnknown: 1 },
      verdict('doubleSpend', '2026-12-05T10:00:01.000Z')
    ]
    expect(transactionDisputeFromReq(req('doubleSpend', notes))).toMatchObject({ reason: 'missingInputs' })
  })

  test('uses only the notes of the broadcast attempt behind the latest verdict', () => {
    const notes = [
      // Attempt 1: a conflict that the wallet did not confirm; it retried.
      { when: '2026-12-05T10:00:00.000Z', what: 'postRawTxErrorMempoolConflict' },
      { when: '2026-12-05T10:00:01.000Z', what: 'aggregateResults', newReqStatus: 'sending' },
      // Attempt 2: another rejection.
      { when: '2026-12-05T11:00:00.000Z', name: 'ARC', what: 'postRawTxError', status: 461, extraInfo: 'malformed' },
      verdict('invalid', '2026-12-05T11:00:01.000Z')
    ]
    expect(transactionDisputeFromReq(req('invalid', notes))).toEqual({
      txid: TXID,
      reason: 'invalid',
      source: 'storage',
      statusCode: 461,
      competingTxs: [],
      detail: 'malformed',
      when: '2026-12-05T11:00:01.000Z'
    })
  })

  test('does not take the text of a transport or service failure as the detail', () => {
    const notes = [
      { when: '2026-12-05T10:00:00.000Z', what: 'postRawsErrorECONNRESET', data: 'ECONNRESET' },
      { when: '2026-12-05T10:00:00.100Z', what: 'postRawsErrorResultsCount', data: 'count' },
      { when: '2026-12-05T10:00:00.200Z', what: 'postBeefError', data: 'service error' },
      { when: '2026-12-05T10:00:00.300Z', what: 'postRawTxError', status: 503, data: 'unavailable' },
      { when: '2026-12-05T10:00:00.400Z', name: 'ARC', what: 'postRawTxError', status: 461, extraInfo: 'malformed' },
      verdict('invalid', '2026-12-05T10:00:01.000Z')
    ]
    expect(transactionDisputeFromReq(req('invalid', notes))).toMatchObject({ statusCode: 461, detail: 'malformed' })
    expect(transactionDisputeFromReq(req('invalid', [...notes.slice(0, 4), notes[5]]))).toEqual({
      txid: TXID,
      reason: 'invalid',
      source: 'storage',
      competingTxs: [],
      when: '2026-12-05T10:00:01.000Z'
    })
  })

  test.each([
    ['the storage cascade', { what: 'failedParentCascade', parentTxids: PARENT, ancestorDisputed: false }],
    [
      'the reconcile verdict',
      {
        what: 'proactiveTerminalReconciliation',
        providerStatus: LOCAL_PARENT_FAILED,
        parentTxids: PARENT,
        ancestorDisputed: false
      }
    ]
  ])('a failure from a parent that the network did not reject is not a dispute (%s)', (_name, note) => {
    expect(transactionDisputeFromReq(req('invalid', [note]))).toBeUndefined()
    expect(transactionDisputeFromReq(req('invalid', [{ ...note, ancestorDisputed: undefined }]))).toMatchObject({
      reason: 'ancestorFailed',
      ancestorTxid: PARENT
    })
  })

  test('a recovery by a profile with a slow clock still ends a rejection dated by a fast clock', () => {
    const entity = new EntityProvenTxReq({
      created_at: new Date(),
      updated_at: new Date(),
      provenTxReqId: 1,
      txid: TXID,
      status: 'unfail',
      attempts: 0,
      notified: false,
      // A profile whose clock is two minutes fast wrote the rejection.
      history: JSON.stringify({
        notes: [
          {
            when: new Date(Date.now() + 120_000).toISOString(),
            what: 'arcSSETerminalRejection',
            statusCode: 466,
            inputConflict: true
          }
        ]
      }),
      notify: '{}',
      rawTx: [1]
    })
    entity.status = 'unmined'
    entity.status = 'invalid'
    expect(
      transactionDisputeFromReq({ txid: TXID, status: entity.status, history: JSON.stringify(entity.history) })
    ).toBeUndefined()
  })
})

describe('terminalNoteWhen', () => {
  test('is later than every note the request already has', () => {
    const future = new Date(Date.now() + 60_000).toISOString()
    const when = terminalNoteWhen([{ when: '2020-01-01T00:00:00.000Z' }, { when: future }, {}, { when: 'not a date' }])
    expect(Date.parse(when)).toBe(Date.parse(future) + 1)
  })

  test('is now for a request with no later note', () => {
    const before = Date.now()
    expect(Date.parse(terminalNoteWhen(undefined))).toBeGreaterThanOrEqual(before)
    expect(Date.parse(terminalNoteWhen([{ when: '2020-01-01T00:00:00.000Z' }]))).toBeGreaterThanOrEqual(before)
  })
})

describe('the dispute record', () => {
  const RECORD = {
    what: TRANSACTION_DISPUTE_NOTE,
    when: '2026-12-10T10:05:00.002Z',
    disputed: true,
    reason: 'doubleSpend',
    source: 'arcSSE',
    statusCode: 466,
    competingTxs: WINNER,
    detail: `utxo already spent by tx ${WINNER}`
  }
  const EXPECTED: TransactionDispute = {
    txid: TXID,
    reason: 'doubleSpend',
    source: 'arcSSE',
    statusCode: 466,
    competingTxs: [WINNER],
    detail: `utxo already spent by tx ${WINNER}`,
    when: RECORD.when
  }

  test('is what the reader returns', () => {
    expect(transactionDisputeFromReq(req('doubleSpend', [RECORD]))).toEqual(EXPECTED)
  })

  test('decides alone: other notes with any name, content or time do not change the result', () => {
    const others = [
      // A verdict note that the reader of older requests reads as "invalid".
      { what: 'arcSSETerminalRejection', when: '2026-12-10T10:05:00.001Z', statusCode: 461, inputConflict: false },
      // Broadcast notes from a writer whose clock runs a day ahead.
      { what: 'aggregateResults', when: '2026-12-11T10:05:00.000Z', newReqStatus: 'invalid' },
      { what: 'postRawTxError', when: '2026-12-11T10:04:00.000Z', status: 461, data: 'script failed' },
      // A provider note with a name that no list holds.
      { what: 'postRawTxSomeNewName', when: '2026-12-10T10:04:00.000Z', competingTxs: PARENT },
      { what: 'failedParentCascade', when: '2026-12-10T10:04:30.000Z', parentTxids: PARENT }
    ]
    expect(transactionDisputeFromReq(req('doubleSpend', [...others, RECORD]))).toEqual(EXPECTED)
    expect(transactionDisputeFromReq(req('invalid', [RECORD, ...others]))).toEqual(EXPECTED)
  })

  test('of a verdict of the wallet itself is not a dispute, whatever the other notes say', () => {
    const notes = [
      { what: 'failedParentCascade', when: '2026-12-10T10:05:00.000Z', parentTxids: PARENT },
      { what: TRANSACTION_DISPUTE_NOTE, when: '2026-12-10T10:05:00.001Z', disputed: false }
    ]
    expect(transactionDisputeFromReq(req('invalid', notes))).toBeUndefined()
  })

  test('from before the request recovered no longer applies', () => {
    const notes = [
      RECORD,
      { what: 'status', when: '2026-12-10T11:00:00.000Z', status_was: 'doubleSpend', status_now: 'unmined' },
      { what: 'status', when: '2026-12-10T12:00:00.000Z', status_was: 'unmined', status_now: 'invalid' }
    ]
    expect(transactionDisputeFromReq(req('invalid', notes))).toBeUndefined()
  })

  test('stands while the double spend review does not disprove it', () => {
    const notes = [
      RECORD,
      { what: 'status', when: '2026-12-10T11:00:00.000Z', status_was: 'doubleSpend', status_now: 'unfail' },
      { what: 'status', when: '2026-12-10T12:00:00.000Z', status_was: 'unfail', status_now: 'invalid' },
      { what: 'unfailProofRejected', when: '2026-12-10T12:00:00.001Z' }
    ]
    expect(transactionDisputeFromReq(req('invalid', notes))).toEqual(EXPECTED)
  })

  test.each([
    ['an unknown reason', { reason: 'stolen' }],
    ['an unknown source', { source: 'rumour' }],
    ['no reason', { reason: undefined }],
    ['a disputed field that is not true', { disputed: 'yes' }]
  ])('with %s is not a dispute and does not fall back to the other notes', (_name, change) => {
    const notes = [
      { what: 'arcSSETerminalRejection', when: '2026-12-10T10:05:00.001Z', statusCode: 466, inputConflict: true },
      { ...RECORD, ...change }
    ]
    expect(transactionDisputeFromReq(req('doubleSpend', notes))).toBeUndefined()
  })

  test('drops values that are not txids and never throws on a malformed record', () => {
    const dispute = transactionDisputeFromReq(
      req('doubleSpend', [
        { ...RECORD, competingTxs: `nope,${WINNER},${WINNER}`, ancestorTxid: 'zz', statusCode: '466' }
      ])
    )
    expect(dispute).toEqual({ ...EXPECTED, statusCode: undefined })
    expect(dispute).not.toHaveProperty('ancestorTxid')
  })

  test('is dated later than every note of the request, also one from a clock that runs ahead', () => {
    const future = new Date(Date.now() + 60_000).toISOString()
    const entity = new EntityProvenTxReq({
      ...({} as any),
      txid: TXID,
      status: 'doubleSpend',
      history: JSON.stringify({ notes: [{ what: 'postRawTxError', when: future, status: 461 }] }),
      notify: '{}',
      rawTx: [1]
    })
    addDisputeRecord(entity, rejectionDispute(TXID, 'arcSSE', true, evidenceOf({ what: 'x', statusCode: 466 })))
    const record = entity.history.notes!.find(note => note.what === TRANSACTION_DISPUTE_NOTE)!
    expect(Date.parse(record.when!)).toBe(Date.parse(future) + 1)
    expect(entity.history.notes!.at(-1)).toBe(record)
    expect(
      transactionDisputeFromReq({ txid: TXID, status: 'doubleSpend', history: JSON.stringify(entity.history) })
    ).toMatchObject({ reason: 'doubleSpend', source: 'arcSSE', statusCode: 466 })
  })
})

describe('broadcastRejectionDispute', () => {
  const ORPHAN = { what: 'postRawTxDoubleSpend', txStatus: 'SEEN_IN_ORPHAN_MEMPOOL', extraInfo: 'orphan' }

  test('is a double spend when the wallet found an input spent', () => {
    expect(broadcastRejectionDispute(TXID, true, [ORPHAN], 1, [WINNER])).toEqual({
      txid: TXID,
      reason: 'doubleSpend',
      source: 'storage',
      competingTxs: [WINNER]
    })
  })

  test('is a double spend when a service names the competing transaction', () => {
    const answer = { what: 'postRawTxDoubleSpend', txStatus: 'DOUBLE_SPEND_ATTEMPTED', competingTxs: WINNER }
    expect(broadcastRejectionDispute(TXID, true, [answer], 0, [])).toMatchObject({
      reason: 'doubleSpend',
      competingTxs: [WINNER]
    })
  })

  test('is missing inputs when no answer proves a spent input', () => {
    expect(broadcastRejectionDispute(TXID, true, [ORPHAN], 0, [])).toEqual({
      txid: TXID,
      reason: 'missingInputs',
      source: 'storage',
      competingTxs: []
    })
  })

  test('stays invalid when the verdict is not an input conflict, and takes no detail from a service failure', () => {
    const answers = [
      { what: 'postRawTxError', status: 461, extraInfo: 'script failed' },
      { what: 'postRawTxCatch', data: 'double spend of the connection' },
      { what: 'postRawsErrorECONNRESET', data: 'already spent' }
    ]
    expect(broadcastRejectionDispute(TXID, false, answers, 0, [])).toEqual({
      txid: TXID,
      reason: 'invalid',
      source: 'storage',
      statusCode: 461,
      competingTxs: [],
      detail: 'script failed'
    })
  })
})

describe('the final verdict in the dispute record', () => {
  const OPEN: TransactionDispute = {
    txid: TXID,
    reason: 'missingInputs',
    source: 'reconcile',
    statusCode: 466,
    competingTxs: [PARENT],
    detail: 'missing inputs',
    when: '2026-12-10T10:05:00.002Z'
  }
  const RECORD = {
    what: TRANSACTION_DISPUTE_NOTE,
    when: '2026-12-11T10:00:00.000Z',
    disputed: true,
    reason: 'doubleSpend',
    source: 'arcSSE',
    competingTxs: WINNER
  }

  test('the default depth is 100 blocks', () => {
    expect(DEFAULT_DISPUTE_FINAL_DEPTH).toBe(100)
  })

  test('finalDispute names the winner first and records a proven double spend', () => {
    expect(finalDispute(OPEN, WINNER.toUpperCase())).toEqual({
      txid: TXID,
      reason: 'doubleSpend',
      source: 'reconcile',
      statusCode: 466,
      competingTxs: [WINNER, PARENT],
      detail: 'missing inputs',
      final: true,
      winnerTxid: WINNER
    })
    // A winner that the list already names is not named twice.
    expect(finalDispute({ ...OPEN, competingTxs: [PARENT, WINNER] }, WINNER).competingTxs).toEqual([WINNER, PARENT])
    // The winner is never cut from a full list.
    const full = Array.from({ length: 24 }, (_, index) => index.toString(16).padStart(64, '0'))
    const cut = finalDispute({ ...OPEN, competingTxs: full }, WINNER).competingTxs
    expect(cut).toHaveLength(24)
    expect(cut[0]).toBe(WINNER)
  })

  test('is written by the record and returned by the reader', () => {
    const entity = new EntityProvenTxReq({
      ...({} as any),
      txid: TXID,
      status: 'doubleSpend',
      history: '{}',
      notify: '{}',
      rawTx: [1]
    })
    addDisputeRecord(entity, OPEN)
    addDisputeRecord(entity, finalDispute(OPEN, WINNER))

    const stored = { txid: TXID, status: 'doubleSpend', history: JSON.stringify(entity.history) }
    const read = transactionDisputeFromReq(stored)
    expect(read).toEqual({ ...finalDispute(OPEN, WINNER), when: expect.any(String) })
    expect(read!.when! > entity.history.notes![0].when!).toBe(true)
    expect(hasFinalDispute(stored)).toBe(true)
  })

  test('a record without the fields reads as not final', () => {
    const read = transactionDisputeFromReq(req('doubleSpend', [RECORD]))
    expect(read).not.toHaveProperty('final')
    expect(read).not.toHaveProperty('winnerTxid')
    expect(hasFinalDispute(req('doubleSpend', [RECORD]))).toBe(false)
  })

  test.each([
    ['no winner', { final: true }],
    ['a winner that is not a txid', { final: true, winnerTxid: 'zz' }],
    ['a winner in upper case', { final: true, winnerTxid: WINNER.toUpperCase() }],
    ['a final value that is not true', { final: 'true', winnerTxid: WINNER }],
    ['a winner and no final value', { winnerTxid: WINNER }]
  ])('a record with %s is not final', (_name, fields) => {
    const stored = req('doubleSpend', [{ ...RECORD, ...fields }])
    const read = transactionDisputeFromReq(stored)
    expect(read).toMatchObject({ reason: 'doubleSpend', competingTxs: [WINNER] })
    expect(read).not.toHaveProperty('final')
    expect(read).not.toHaveProperty('winnerTxid')
    expect(hasFinalDispute(stored)).toBe(false)
  })

  const FINAL = { ...RECORD, final: true, winnerTxid: WINNER }

  test('hasFinalDispute holds for each request status, also during the review', () => {
    for (const status of ['doubleSpend', 'invalid', 'unfail']) {
      expect(hasFinalDispute(req(status, [FINAL]))).toBe(true)
    }
    // The review that found no proof returned the request to invalid.
    const reviewed = [
      FINAL,
      { when: '2026-12-12T10:00:00.000Z', what: 'status', status_was: 'doubleSpend', status_now: 'unfail' },
      { when: '2026-12-12T11:00:00.000Z', what: 'status', status_was: 'unfail', status_now: 'invalid' }
    ]
    expect(hasFinalDispute(req('invalid', reviewed))).toBe(true)
    expect(transactionDisputeFromReq(req('invalid', reviewed))).toMatchObject({ final: true, winnerTxid: WINNER })
  })

  test('a final verdict from before the request recovered no longer applies', () => {
    const recovered = [
      FINAL,
      { when: '2026-12-12T10:00:00.000Z', what: 'status', status_was: 'unfail', status_now: 'unmined' }
    ]
    expect(hasFinalDispute(req('unmined', recovered))).toBe(false)
    // A later rejection of the same request is a new, open dispute.
    const again = [...recovered, { ...RECORD, when: '2026-12-13T10:00:00.000Z' }]
    expect(hasFinalDispute(req('doubleSpend', again))).toBe(false)
    expect(transactionDisputeFromReq(req('doubleSpend', again))).not.toHaveProperty('final')
  })

  test('hasFinalDispute is false for a request with no record and never throws', () => {
    expect(hasFinalDispute({ txid: TXID })).toBe(false)
    expect(hasFinalDispute({ txid: TXID, history: 'not json' })).toBe(false)
    expect(
      hasFinalDispute({ txid: TXID, history: { notes: [{ final: true, winnerTxid: WINNER, what: 'other' }] } })
    ).toBe(false)
    expect(hasFinalDispute(req('invalid', [{ what: TRANSACTION_DISPUTE_NOTE, disputed: false, final: true }]))).toBe(
      false
    )
  })

  test('only an open dispute over an input can get a final verdict', () => {
    const open = (reason: TransactionDispute['reason']): TransactionDispute => ({ ...OPEN, reason })
    expect(isOpenInputDispute(open('doubleSpend'))).toBe(true)
    expect(isOpenInputDispute(open('missingInputs'))).toBe(true)
    expect(isOpenInputDispute(open('invalid'))).toBe(false)
    expect(isOpenInputDispute(open('ancestorFailed'))).toBe(false)
    expect(isOpenInputDispute(finalDispute(OPEN, WINNER))).toBe(false)
    expect(isOpenInputDispute(undefined)).toBe(false)
  })
})
