import {
  LockingScript,
  PrivateKey,
  ProtoWallet,
  PushDrop,
  Utils,
  TopicBroadcaster,
  Transaction,
  type WalletInterface
} from '@bsv/sdk'
import { jest } from '@jest/globals'
import { MessageBoxClient } from '../MessageBoxClient.js'

const host = 'https://relay.example'
function setup(loseWalletReply = false) {
  const wallet = new ProtoWallet(PrivateKey.fromRandom()) as unknown as WalletInterface
  let tx: Transaction | undefined
  let visible = false
  const create = jest.fn<WalletInterface['createAction']>(async args => {
    if (tx) throw Error('Unexpected repeat funding')
    const output = args.outputs![0]
    tx = new Transaction()
    tx.addOutput({
      satoshis: output.satoshis,
      lockingScript: LockingScript.fromHex(output.lockingScript)
    })
    if (loseWalletReply) throw Error('Lost wallet result')
    return { tx: tx.toAtomicBEEF(), txid: tx.id('hex') }
  })
  wallet.createAction = create
  const list = jest.fn<WalletInterface['listOutputs']>(async args => {
    if (!tx) return { totalOutputs: 0, outputs: [] }
    return {
      totalOutputs: 1,
      outputs: [{ outpoint: tx.id('hex') + '.0', spendable: true, satoshis: 1 }],
      BEEF: args.include === 'entire transactions' ? tx.toBEEF() : undefined
    }
  })
  wallet.listOutputs = list
  function open(routes?: { beef: number[]; outputIndex: number }[]) {
    const client = new MessageBoxClient({ walletClient: wallet })
    jest.spyOn(client['lookupResolver'], 'query').mockImplementation(async () => ({
      type: 'output-list' as const,
      outputs: routes ?? (visible && tx ? [{ beef: tx.toBEEF(), outputIndex: 0 }] : [])
    }))
    return client
  }
  const publish = jest
    .spyOn(TopicBroadcaster.prototype, 'broadcast')
    .mockImplementation(async value => {
      if (!visible) throw Error('Lost reply')
      return { status: 'success', txid: value.id('hex'), message: 'OK' }
    })
  return {
    wallet,
    create,
    list,
    publish,
    open,
    show() {
      visible = true
    },
    original() {
      return tx!
    }
  }
}

describe('Message Box advertisement recovery', () => {
  afterEach(() => jest.restoreAllMocks())

  it('retries the same local outpoint after a lost reply and waits for discovery across restarts', async () => {
    const { create, publish, open, original, show } = setup()
    const client = open()
    await expect(client.anointHost(host)).rejects.toThrow('Lost reply')
    const txid = original().id('hex')
    publish.mockResolvedValueOnce({ status: 'success', txid, message: 'OK' })
    await expect(client.anointHost(host + '/')).rejects.toThrow(/confirm/)
    publish.mockImplementationOnce(async tx => {
      show()
      return { status: 'success', txid: tx.id('hex'), message: 'OK' }
    })
    await expect(open().anointHost(host)).resolves.toEqual({ txid })
    await expect(open().anointHost(host)).resolves.toEqual({ txid })
    expect(publish.mock.calls.map(([tx]) => tx.toHex())).toEqual(Array(3).fill(original().toHex()))
    expect(create).toHaveBeenCalledTimes(1)
  })
  it('does not fund another action when a legacy wallet cannot supply the original proof', async () => {
    const { create, list, publish, open, original, show } = setup()
    await expect(open().anointHost(host)).rejects.toThrow('Lost reply')
    const txid = original().id('hex')
    list.mockResolvedValue({
      totalOutputs: 1,
      outputs: [{ outpoint: txid + '.0', satoshis: 1, spendable: true }]
    })
    await expect(open().anointHost(host)).rejects.toThrow(/confirm/)
    show()
    await expect(open().anointHost(host)).resolves.toEqual({ txid })
    expect(create).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
  })
  it('does not replay a different host or fund a replacement until the original is identifiable', async () => {
    const { create, publish, open } = setup()
    await expect(open().anointHost(host)).rejects.toThrow('Lost reply')
    await expect(open().anointHost('https://other.example')).rejects.toThrow(/confirm/)
    expect(create).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
  })
  it('serializes advertisement funding on the same wallet while a request is under way', async () => {
    const { create, publish, open } = setup()
    await Promise.allSettled([open().anointHost(host), open().anointHost(host)])
    expect(create).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('recovers the original local action when the wallet reply itself was lost', async () => {
    const { create, open, publish, original, show } = setup(true)
    await expect(open().anointHost(host)).rejects.toThrow('Lost wallet result')
    const txid = original().id('hex')
    publish.mockImplementationOnce(async tx => {
      show()
      return { status: 'success', txid: tx.id('hex'), message: 'OK' }
    })
    await expect(open().anointHost(host)).resolves.toEqual({ txid })
    expect(create).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish.mock.calls[0][0].toHex()).toBe(original().toHex())
  })
  it.each([
    'changed row',
    'missing transaction',
    'wrong amount',
    'ambiguous',
    'spent during read',
    'bad outpoint'
  ] as const)('requires one exact spendable output and proof (%s)', async failure => {
    const { create, open, list, publish, original } = setup()
    await expect(open().anointHost(host)).rejects.toThrow('Lost reply')
    const outpoint = original().id('hex') + '.0'
    const row = {
      outpoint: failure === 'bad outpoint' ? 'invalid' : outpoint,
      spendable: true,
      satoshis: 1
    }
    const other = { ...row, outpoint: 'aa'.repeat(32) + '.0' }
    const outputs = failure === 'ambiguous' ? [row, other] : [row]
    list.mockResolvedValueOnce({ totalOutputs: outputs.length, outputs })
    list.mockResolvedValueOnce({
      totalOutputs: 1,
      outputs: [
        {
          ...row,
          spendable: failure !== 'spent during read',
          satoshis: failure === 'wrong amount' ? 2 : 1,
          outpoint: failure === 'changed row' ? other.outpoint : outpoint
        }
      ],
      BEEF: failure === 'missing transaction' ? new Transaction().toBEEF() : original().toBEEF()
    })
    await expect(open().anointHost(host)).rejects.toThrow(/confirm/)
    expect(create).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
  })
  it('keeps a mixed indexed and local-only spendable route pending without funding or replay', async () => {
    const { create, open, list, publish, original, show } = setup()
    await expect(open().anointHost(host)).rejects.toThrow('Lost reply')
    show()
    list.mockResolvedValue({
      totalOutputs: 2,
      outputs: [
        { outpoint: '34'.repeat(32) + '.0', spendable: true, satoshis: 1 },
        { outpoint: original().id('hex') + '.0', spendable: true, satoshis: 1 }
      ]
    })
    await expect(open().anointHost(host)).rejects.toThrow(/confirm/)
    await expect(open().anointHost('https://other.example')).rejects.toThrow(/confirm/)
    expect(create).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
  })
  it('does not republish a spent advertisement when funding an explicit new request', async () => {
    const { create, open, list, publish, original, show } = setup()
    await expect(open().anointHost(host)).rejects.toThrow('Lost reply')
    list.mockResolvedValue({
      totalOutputs: 1,
      outputs: [{ outpoint: original().id('hex') + '.0', spendable: false, satoshis: 1 }]
    })
    show()
    create.mockRejectedValueOnce(new Error('New request reached wallet review'))
    await expect(open().anointHost(host)).rejects.toThrow('New request reached wallet review')
    expect(create.mock.calls[1][0].inputs).toBeUndefined()
    expect(publish).toHaveBeenCalledTimes(1)
  })
  it('keeps indexed rotation available for a spendable advertisement', async () => {
    const { create, open, publish, original, show } = setup()
    await expect(open().anointHost(host)).rejects.toThrow('Lost reply')
    show()
    create.mockRejectedValueOnce(new Error('Review replacement'))
    await expect(open().anointHost('https://updated.example')).rejects.toThrow('Review replacement')
    expect(create.mock.calls[1][0].inputs).toEqual([
      expect.objectContaining({ outpoint: original().id('hex') + '.0' })
    ])
    expect(publish).toHaveBeenCalledTimes(1)
  })
  it('does not accept another broadcast ID as proof of retry', async () => {
    const { create, open, publish } = setup()
    await expect(open().anointHost(host)).rejects.toThrow('Lost reply')
    publish.mockResolvedValueOnce({ status: 'success', txid: '12'.repeat(32), message: 'OK' })
    await expect(open().anointHost(host)).rejects.toThrow(/confirm/)
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('rejects a valid local message signed by a different identity before any replay', async () => {
    const { create, open, publish, list } = setup()
    await expect(open().anointHost(host)).rejects.toThrow('Lost reply')
    const other = new ProtoWallet(PrivateKey.fromRandom()) as unknown as WalletInterface
    other.listOutputs = list
    other.createAction = create
    const client = new MessageBoxClient({ walletClient: other })
    jest.spyOn(client, 'queryAdvertisements').mockResolvedValue([])
    await expect(client.anointHost(host)).rejects.toThrow(/fields/)
    expect(create).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
  })
  it('keeps conflicting signed routes pending across restart until discovery converges', async () => {
    const { create, wallet, open, publish, original } = setup(true)
    const client = open()
    const identity = await client.getIdentityKey()
    await expect(client.anointHost(host)).rejects.toThrow('Lost wallet result')
    const txid = original().id('hex')
    const alternateHost = 'https://alternate.example'
    const alternate = new Transaction()
    const lockingScript = await new PushDrop(wallet).lock(
      [Utils.toArray(identity, 'hex'), Utils.toArray(alternateHost, 'utf8')],
      [1, 'messagebox advertisement'],
      '1',
      'anyone',
      true
    )
    alternate.addOutput({ lockingScript, satoshis: 1 })
    const first = { beef: alternate.toBEEF(), outputIndex: 0 }
    const expected = { beef: original().toBEEF(), outputIndex: 0 }
    const routes: (typeof expected)[] = []
    publish.mockImplementationOnce(async tx => {
      routes.push(first, expected)
      return { status: 'success', txid: tx.id('hex'), message: 'OK' }
    })
    await expect(open(routes).anointHost(host)).rejects.toThrow(/confirm/)
    const restarted = open(routes)
    await expect(restarted.resolveHostForRecipient(identity)).resolves.toBe(alternateHost)
    await expect(restarted.anointHost(host)).rejects.toThrow(/confirm/)
    await expect(open([expected, first]).anointHost(host)).rejects.toThrow(/confirm/)
    await expect(open([expected, expected]).anointHost(host)).resolves.toEqual({ txid })
    expect(create).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
  })
})
