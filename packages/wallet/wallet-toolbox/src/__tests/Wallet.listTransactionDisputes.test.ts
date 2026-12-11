import { Wallet } from '../Wallet'

const TXID_A = 'aa'.repeat(32)
const TXID_B = 'bb'.repeat(32)
const WINNER = 'cc'.repeat(32)

/** A wallet whose failed actions are `actions`, in creation order, as `listFailedActions` returns them. */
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

function askedTxids(wallet: any): string[] {
  return wallet.storage.findProvenTxReqs.mock.calls.flatMap((call: any[]) => call[0].txids)
}

describe('Wallet.listTransactionDisputes', () => {
  const list = Wallet.prototype.listTransactionDisputes

  test('returns the stored reason and competing txids of failed actions, most recently created first', async () => {
    const wallet = makeWallet(
      [{ txid: TXID_A }, { txid: TXID_B }],
      [
        {
          txid: TXID_B,
          status: 'invalid',
          history: JSON.stringify({
            notes: [{ what: 'arcSSETerminalRejection', statusCode: 461, inputConflict: false }]
          })
        },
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
        { txid: TXID_B, reason: 'invalid', source: 'arcSSE', statusCode: 461, competingTxs: [] },
        { txid: TXID_A, reason: 'doubleSpend', source: 'arcSSE', statusCode: 466, competingTxs: [WINNER] }
      ]
    })
  })

  test('the default page holds the 100 failed actions created last', async () => {
    const actions = numbered(300)
    const wallet = makeWallet(actions, [])
    await list.call(wallet)
    expect(wallet.listFailedActions).toHaveBeenLastCalledWith({ labels: [], limit: 100, offset: 200 })
    const asked = askedTxids(wallet)
    expect(asked).toHaveLength(100)
    expect(asked[0]).toBe(actions[299].txid)
    expect(asked[99]).toBe(actions[200].txid)
  })

  test('reads the requests a few at a time, one call after the other', async () => {
    const actions = numbered(25)
    const wallet = makeWallet(actions, [])
    let running = 0
    let most = 0
    wallet.storage.findProvenTxReqs.mockImplementation(async () => {
      most = Math.max(most, ++running)
      await new Promise(resolve => setTimeout(resolve, 1))
      running--
      return []
    })
    await list.call(wallet)
    const calls = wallet.storage.findProvenTxReqs.mock.calls.map((call: any[]) => call[0])
    expect(calls.map((args: any) => args.txids.length)).toEqual([10, 10, 5])
    expect(calls.map((args: any) => args.paged)).toEqual([
      { limit: 10, offset: 0 },
      { limit: 10, offset: 0 },
      { limit: 5, offset: 0 }
    ])
    expect(most).toBe(1)
    expect(askedTxids(wallet)).toEqual(actions.map(action => action.txid).reverse())
  })

  test('offset skips the failed actions created last, and the last page is short', async () => {
    const actions = numbered(250)
    const wallet = makeWallet(actions, [])
    await list.call(wallet, { limit: 100, offset: 200 })
    expect(wallet.listFailedActions).toHaveBeenLastCalledWith({ labels: [], limit: 50, offset: 0 })
    const asked = askedTxids(wallet)
    expect(asked[0]).toBe(actions[49].txid)
    expect(asked[49]).toBe(actions[0].txid)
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
    expect(askedTxids(wallet)).toEqual([TXID_B, TXID_A])
  })

  test('omits a failed action that the wallet itself declared invalid', async () => {
    const wallet = makeWallet([{ txid: TXID_A }], [{ txid: TXID_A, status: 'invalid', history: '{}' }])
    await expect(list.call(wallet)).resolves.toEqual({ totalFailedActions: 1, disputes: [] })
  })

  test('never asks a storage for more than 100 actions in one call', async () => {
    const wallet = makeWallet(numbered(1500), [])
    await list.call(wallet, { limit: 100 })
    expect(wallet.listFailedActions).toHaveBeenLastCalledWith({ labels: [], limit: 100, offset: 1400 })
    await list.call(wallet, { limit: 1 })
    expect(wallet.listFailedActions).toHaveBeenLastCalledWith({ labels: [], limit: 1, offset: 1499 })
    for (const [args] of wallet.listFailedActions.mock.calls) expect(args.limit).toBeLessThanOrEqual(100)
  })

  test.each([
    ['limit', { limit: 101 }],
    ['limit', { limit: 500 }],
    ['limit', { limit: 0 }],
    ['limit', { limit: 2.5 }],
    ['offset', { offset: -1 }],
    ['offset', { offset: 1.5 }]
  ])('rejects a %s out of range and does not page with another value', async (name, args) => {
    const wallet = makeWallet(numbered(1500), [])
    await expect(list.call(wallet, args)).rejects.toMatchObject({ code: 'WERR_INVALID_PARAMETER', parameter: name })
    expect(wallet.listFailedActions).not.toHaveBeenCalled()
  })

  test('reads the page again when an action fails between the count and the page', async () => {
    const actions = numbered(10)
    const wallet = makeWallet(actions, [])
    const original = wallet.listFailedActions.getMockImplementation()
    let calls = 0
    wallet.listFailedActions.mockImplementation(async (args: any) => {
      // A new failed action commits after the count read.
      if (++calls === 2) actions.push({ txid: 'ff'.repeat(32) })
      return await original(args)
    })
    const result = await list.call(wallet, { limit: 3 })
    expect(result.totalFailedActions).toBe(11)
    expect(wallet.listFailedActions).toHaveBeenCalledTimes(3)
    expect(wallet.listFailedActions).toHaveBeenLastCalledWith({ labels: [], limit: 3, offset: 8 })
    expect(askedTxids(wallet)).toEqual(['ff'.repeat(32), actions[9].txid, actions[8].txid])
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
