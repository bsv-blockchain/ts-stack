import { Wallet } from '../Wallet'

const TXID_A = 'aa'.repeat(32)
const TXID_B = 'bb'.repeat(32)
const WINNER = 'cc'.repeat(32)

function makeWallet(actions: Array<{ txid: string }>, reqs: any[], totalActions = actions.length): any {
  return {
    listFailedActions: jest.fn().mockResolvedValue({ totalActions, actions }),
    storage: { findProvenTxReqs: jest.fn().mockResolvedValue(reqs) }
  }
}

describe('Wallet.listTransactionDisputes', () => {
  const list = Wallet.prototype.listTransactionDisputes

  test('returns the stored reason and competing txids of failed actions, in action order', async () => {
    const wallet = makeWallet(
      [{ txid: TXID_A }, { txid: TXID_B }],
      [
        { txid: TXID_B, status: 'invalid', history: JSON.stringify({ notes: [] }) },
        {
          txid: TXID_A,
          status: 'doubleSpend',
          history: JSON.stringify({
            notes: [{ what: 'arcSSETerminalRejection', statusCode: 466, inputConflict: true, competingTxs: WINNER }]
          })
        }
      ]
    )
    const result = await list.call(wallet, { limit: 5, offset: 2 })
    expect(wallet.listFailedActions).toHaveBeenCalledWith({ labels: [], limit: 5, offset: 2 })
    expect(wallet.storage.findProvenTxReqs).toHaveBeenCalledWith({ partial: {}, txids: [TXID_A, TXID_B] })
    expect(result).toEqual({
      totalFailedActions: 2,
      disputes: [
        { txid: TXID_A, reason: 'doubleSpend', source: 'arcSSE', statusCode: 466, competingTxs: [WINNER] },
        { txid: TXID_B, reason: 'invalid', source: 'storage', competingTxs: [] }
      ]
    })
  })

  test('omits failed actions that have no rejected broadcast request', async () => {
    const wallet = makeWallet(
      [{ txid: TXID_A }, { txid: TXID_B }],
      [{ txid: TXID_A, status: 'unmined', history: '{}' }],
      7
    )
    await expect(list.call(wallet)).resolves.toEqual({ totalFailedActions: 7, disputes: [] })
    expect(wallet.listFailedActions).toHaveBeenCalledWith({ labels: [], limit: 100, offset: 0 })
  })

  test('bounds the page to the limits of the storage query', async () => {
    const wallet = makeWallet([], [])
    await list.call(wallet, { limit: 50_000, offset: -3 })
    expect(wallet.listFailedActions).toHaveBeenCalledWith({ labels: [], limit: 1000, offset: 0 })
  })

  test('does not query requests when there is no failed action', async () => {
    const wallet = makeWallet([], [])
    await expect(list.call(wallet)).resolves.toEqual({ totalFailedActions: 0, disputes: [] })
    expect(wallet.storage.findProvenTxReqs).not.toHaveBeenCalled()
  })
})
