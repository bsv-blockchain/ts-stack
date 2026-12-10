import { transactionDisputeFromReq } from '../transactionDispute'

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
