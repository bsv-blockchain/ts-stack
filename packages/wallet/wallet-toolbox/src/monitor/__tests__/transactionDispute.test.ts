import { Monitor } from '../Monitor'
import { TransactionDispute } from '../../sdk/types'
import {
  LOCAL_PARENT_FAILED,
  competingTxidsFromRejection,
  normalizeCompetingTxids,
  transactionDisputeFromReq
} from '../transactionDispute'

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

  test('falls back to the request status when history has no terminal note', () => {
    expect(transactionDisputeFromReq(req('doubleSpend', []))).toEqual({
      txid: TXID,
      reason: 'doubleSpend',
      source: 'storage',
      competingTxs: []
    })
    expect(transactionDisputeFromReq({ txid: TXID, status: 'invalid', history: 'not json' } as any)).toEqual({
      txid: TXID,
      reason: 'invalid',
      source: 'storage',
      competingTxs: []
    })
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
  ])('falls back to the request status for %s', (_name, history) => {
    expect(transactionDisputeFromReq({ txid: TXID, status: 'invalid', history })).toEqual({
      txid: TXID,
      reason: 'invalid',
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
