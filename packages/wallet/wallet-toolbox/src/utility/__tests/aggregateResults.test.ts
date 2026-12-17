import { HTTPWalletJSON, WERR_REVIEW_ACTIONS, WalletError } from '@bsv/sdk'
import { aggregateActionResults } from '../aggregateResults'

describe('broadcast review over HTTP', () => {
  it.each(['success', 'serviceError', 'invalidTx'] as const)('round trips %s with no competitors', async status => {
    const txid = '1'.repeat(64)
    const { rar, swr } = await aggregateActionResults({} as never, [{ txid, status: 'sending' }], {
      details: [{ txid, status, competingTxs: [] }]
    } as Parameters<typeof aggregateActionResults>[2])
    expect(rar).toStrictEqual([{ txid, status }])
    const error = new WERR_REVIEW_ACTIONS(rar, swr)
    const client = new HTTPWalletJSON('example.com', undefined, async () =>
      Response.json(JSON.parse(WalletError.unknownToJson(error)), { status: 400 })
    )
    await expect(
      client.createAction({
        description: 'Review transaction',
        options: { sendWith: [txid], acceptDelayedBroadcast: false }
      })
    ).rejects.toMatchObject({
      code: 5,
      reviewActionResults: [{ txid, status }]
    })
  })
})
