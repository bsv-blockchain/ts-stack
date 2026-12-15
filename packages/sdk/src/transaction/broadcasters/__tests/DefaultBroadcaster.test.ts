import type { HttpClient } from '../../http/HttpClient'
import * as http from '../../http/DefaultHttpClient'
import Transaction from '../../Transaction'
import { LockingScript, UnlockingScript } from '../../../script'
import { defaultBroadcaster } from '../DefaultBroadcaster'

function transactions() {
  const parent = new Transaction(
    1,
    [],
    [{ satoshis: 5, lockingScript: LockingScript.fromASM('OP_TRUE') }],
    0
  )
  const child = new Transaction(
    1,
    [{ sourceTransaction: parent, sourceOutputIndex: 0, unlockingScript: new UnlockingScript() }],
    [],
    0
  )
  return { child, parent, raw: Transaction.fromHex(child.toHex()) }
}

describe('BSVA default broadcaster', () => {
  afterEach(() => jest.restoreAllMocks())

  it('submits EF, keeps raw hex for a transaction without parents and returns each txid in input order', async () => {
    const { child, raw } = transactions()
    const request = jest.fn().mockResolvedValue({
      ok: true,
      status: 202,
      data: { txid: child.id('hex'), txStatus: 'RECEIVED', extraInfo: 'parent no longer orphaned' }
    })
    jest.spyOn(http, 'defaultHttpClient').mockReturnValue({ request })
    const broadcaster = defaultBroadcaster()
    const results = await broadcaster.broadcastMany!([raw, child])
    expect(results).toEqual([
      expect.objectContaining({ status: 'success', txid: raw.id('hex'), txStatus: 'RECEIVED' }),
      expect.objectContaining({ status: 'success', txid: child.id('hex'), txStatus: 'RECEIVED' })
    ])
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[0][0]).toBe('https://arcade-v2-us-1.bsvblockchain.tech/tx')
    expect(request.mock.calls[0][1].data).toEqual({ rawTx: raw.toHex() })
    expect(request.mock.calls[1][1].data).toEqual({ rawTx: child.toHexEF() })
  })

  it('still submits a parsed raw transaction with the default call, as the previous default did', async () => {
    const { raw } = transactions()
    const request = jest.fn().mockResolvedValue({
      ok: true,
      status: 202,
      data: { txid: raw.id('hex'), txStatus: 'RECEIVED' }
    })
    jest.spyOn(http, 'defaultHttpClient').mockReturnValue({ request })
    const result = await defaultBroadcaster().broadcast(raw)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(
      'https://arcade-v2-us-1.bsvblockchain.tech/tx',
      expect.objectContaining({ method: 'POST', data: { rawTx: raw.toHex() } })
    )
    expect(result).toMatchObject({ status: 'success', txid: raw.id('hex'), txStatus: 'RECEIVED' })
  })

  it('returns the operator refusal of a raw transaction as an ordinary broadcast failure', async () => {
    const { raw } = transactions()
    const request = jest.fn().mockResolvedValue({
      ok: false,
      status: 460,
      data: {
        status: 460,
        title: 'Not extended format',
        detail: 'Transaction is not in extended format'
      }
    })
    jest.spyOn(http, 'defaultHttpClient').mockReturnValue({ request })
    const result = await defaultBroadcaster().broadcast(raw)
    expect(request).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ status: 'error', code: '460' })
  })

  it('preserves raw submissions with a caller-selected legacy config and keeps credentials on its origin', async () => {
    const { raw } = transactions()
    const request = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      data: { txid: raw.id('hex'), txStatus: 'MINED' }
    })
    const httpClient: HttpClient = { request }
    const result = await defaultBroadcaster(true, { apiKey: 'fixture-key', httpClient }).broadcast(
      raw
    )
    expect(result).toMatchObject({ status: 'success', txid: raw.id('hex') })
    expect(request).toHaveBeenCalledWith(
      'https://testnet.arc.gorillapool.io/v1/tx',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer fixture-key' }),
        data: { rawTx: raw.toHex() }
      })
    )
  })
})
