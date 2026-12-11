import { Wallet } from '../Wallet'

const TXID_A = 'aa'.repeat(32)
const TXID_B = 'bb'.repeat(32)
const WINNER = 'cc'.repeat(32)

/** A wallet whose failed actions are `actions`, oldest first, as `listFailedActions` returns them. */
function makeWallet(actions: Array<{ txid?: string }>, reqs: any[]): any {
  return {
    listFailedActions: jest.fn(async ({ limit, offset }: { limit: number; offset: number }) => ({
      totalActions: actions.length,
      actions: actions.slice(offset, offset + limit)
    })),
    storage: { findProvenTxReqs: jest.fn().mockResolvedValue(reqs) }
  }
}

function numbered(count: number): Array<{ txid: string }> {
  return Array.from({ length: count }, (_, i) => ({ txid: i.toString(16).padStart(64, '0') }))
}

describe('Wallet.listTransactionDisputes', () => {
  const list = Wallet.prototype.listTransactionDisputes

  test('returns the stored reason and competing txids of failed actions, newest first', async () => {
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
    const result = await list.call(wallet)
    expect(wallet.storage.findProvenTxReqs).toHaveBeenCalledWith({
      partial: {},
      txids: [TXID_B, TXID_A],
      paged: { limit: 2, offset: 0 }
    })
    expect(result).toEqual({
      totalFailedActions: 2,
      disputes: [
        { txid: TXID_B, reason: 'invalid', source: 'storage', competingTxs: [] },
        { txid: TXID_A, reason: 'doubleSpend', source: 'arcSSE', statusCode: 466, competingTxs: [WINNER] }
      ]
    })
  })

  test('the default page holds the newest failed actions of a long history', async () => {
    const actions = numbered(300)
    const wallet = makeWallet(actions, [])
    await list.call(wallet)
    expect(wallet.listFailedActions).toHaveBeenLastCalledWith({ labels: [], limit: 100, offset: 200 })
    const asked: string[] = wallet.storage.findProvenTxReqs.mock.calls[0][0].txids
    expect(asked).toHaveLength(100)
    expect(asked[0]).toBe(actions[299].txid)
    expect(asked[99]).toBe(actions[200].txid)
  })

  test('reads the requests in pages that every storage profile accepts', async () => {
    const actions = numbered(250)
    const wallet = makeWallet(actions, [])
    await list.call(wallet, { limit: 250 })
    const calls = wallet.storage.findProvenTxReqs.mock.calls.map((call: any[]) => call[0])
    expect(calls.map((args: any) => args.txids.length)).toEqual([100, 100, 50])
    expect(calls.map((args: any) => args.paged)).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 0 },
      { limit: 50, offset: 0 }
    ])
    expect(calls.flatMap((args: any) => args.txids)).toEqual(actions.map(action => action.txid).reverse())
  })

  test('offset skips the newest failed actions, and the last page is short', async () => {
    const actions = numbered(250)
    const wallet = makeWallet(actions, [])
    await list.call(wallet, { limit: 100, offset: 200 })
    expect(wallet.listFailedActions).toHaveBeenLastCalledWith({ labels: [], limit: 50, offset: 0 })
    const asked: string[] = wallet.storage.findProvenTxReqs.mock.calls[0][0].txids
    expect(asked[0]).toBe(actions[49].txid)
    expect(asked[49]).toBe(actions[0].txid)
    expect(wallet.storage.findProvenTxReqs.mock.calls[0][0].paged).toEqual({ limit: 50, offset: 0 })
  })

  test('an offset at or past the total returns no dispute and reads no request', async () => {
    const wallet = makeWallet(numbered(3), [])
    await expect(list.call(wallet, { offset: 3 })).resolves.toEqual({ totalFailedActions: 3, disputes: [] })
    expect(wallet.storage.findProvenTxReqs).not.toHaveBeenCalled()
  })

  test('omits failed actions that have no rejected broadcast request or no txid', async () => {
    const wallet = makeWallet(
      [{ txid: TXID_A }, { txid: TXID_B }, {}, { txid: '' }],
      [{ txid: TXID_A, status: 'unmined', history: '{}' }]
    )
    await expect(list.call(wallet)).resolves.toEqual({ totalFailedActions: 4, disputes: [] })
    expect(wallet.storage.findProvenTxReqs.mock.calls[0][0].txids).toEqual([TXID_B, TXID_A])
  })

  test('bounds the page to the limits of the storage query', async () => {
    const wallet = makeWallet(numbered(1500), [])
    await list.call(wallet, { limit: 50_000, offset: -3 })
    expect(wallet.listFailedActions).toHaveBeenLastCalledWith({ labels: [], limit: 1000, offset: 500 })
    await list.call(wallet, { limit: 0.5 })
    expect(wallet.listFailedActions).toHaveBeenLastCalledWith({ labels: [], limit: 1, offset: 1499 })
  })

  test.each([
    ['limit', { limit: Number.NaN }],
    ['limit', { limit: Number.POSITIVE_INFINITY }],
    ['offset', { offset: Number.NaN }]
  ])('rejects a %s that is not a finite number', async (name, args) => {
    const wallet = makeWallet(numbered(2), [])
    await expect(list.call(wallet, args)).rejects.toMatchObject({ code: 'WERR_INVALID_PARAMETER', parameter: name })
    expect(wallet.listFailedActions).not.toHaveBeenCalled()
  })

  test('does not query requests when there is no failed action', async () => {
    const wallet = makeWallet([], [])
    await expect(list.call(wallet)).resolves.toEqual({ totalFailedActions: 0, disputes: [] })
    expect(wallet.storage.findProvenTxReqs).not.toHaveBeenCalled()
  })
})
