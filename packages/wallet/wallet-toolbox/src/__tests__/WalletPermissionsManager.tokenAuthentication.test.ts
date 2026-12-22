import { LockingScript, PrivateKey, ProtoWallet, PushDrop, Transaction, Utils } from '@bsv/sdk'
import { WalletPermissionsManager } from '../WalletPermissionsManager'

const TOKEN_PROTOCOL: [2, 'admin permission token encryption'] = [2, 'admin permission token encryption']

async function basketToken(wallet: ProtoWallet, basket: string, expiry = '0'): Promise<Transaction> {
  const script = await new PushDrop(wallet).lock(
    [Utils.toArray('app.example', 'utf8'), Utils.toArray(expiry, 'utf8'), Utils.toArray(basket, 'utf8')],
    TOKEN_PROTOCOL,
    '1',
    'self',
    true,
    true
  )
  return new Transaction(1, [], [{ satoshis: 1, lockingScript: script }], 0)
}

function walletWithOutput(owner: ProtoWallet, transaction: Transaction, outpoint = `${transaction.id('hex')}.0`): any {
  const listOutputs = jest.fn(async () => ({
    totalOutputs: 1,
    outputs: [{ outpoint, satoshis: 1 }],
    BEEF: transaction.toBEEF()
  }))
  return new Proxy(owner as any, {
    get(target, property) {
      if (property === 'listOutputs') return listOutputs
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

describe('WalletPermissionsManager authenticated permission tokens', () => {
  it('keeps the proof from each page and prefers a current grant to an earlier expired one', async () => {
    const owner = new ProtoWallet(PrivateKey.fromRandom())
    const expired = await basketToken(owner, 'documents', '1')
    const valid = await basketToken(owner, 'documents')
    const wallet = walletWithOutput(owner, expired)
    wallet.listOutputs.mockImplementation(async ({ offset = 0 }) => {
      const transaction = offset === 0 ? expired : valid
      return {
        totalOutputs: 2,
        outputs: [{ outpoint: transaction.id('hex') + '.0', satoshis: 1 }],
        BEEF: transaction.toBEEF()
      }
    })
    const manager = new WalletPermissionsManager(wallet, 'admin.example')
    await expect(manager.hasBasketAccess({ originator: 'app.example', basket: 'documents' })).resolves.toBe(true)
    await expect(manager.listBasketAccess()).resolves.toMatchObject([{ expiry: 1 }, { expiry: 0 }])
    expect(wallet.listOutputs.mock.calls.map(([args]: [{ offset?: number }]) => args.offset ?? 0)).toEqual([0, 1, 0, 1])
  })

  it('rejects a provider that repeats a page or changes the inventory during a read', async () => {
    const owner = new ProtoWallet(PrivateKey.fromRandom())
    const valid = await basketToken(owner, 'documents')
    const wallet = walletWithOutput(owner, valid)
    const manager = new WalletPermissionsManager(wallet, 'admin.example')
    const row = { outpoint: valid.id('hex') + '.0', satoshis: 1 }
    const first = { totalOutputs: 2, outputs: [row], BEEF: valid.toBEEF() }
    wallet.listOutputs.mockResolvedValueOnce({ ...first, outputs: [row, row] })
    await expect(manager.listBasketAccess()).rejects.toThrow(/inventory/)
    for (const next of [first, { ...first, totalOutputs: 1 }, { ...first, outputs: [] }]) {
      wallet.listOutputs.mockResolvedValueOnce(first).mockResolvedValueOnce(next)
      await expect(manager.listBasketAccess()).rejects.toThrow(/inventory/)
    }
    wallet.listOutputs.mockResolvedValueOnce({ ...first, totalOutputs: 10001 })
    await expect(manager.listBasketAccess()).rejects.toThrow(/inventory/)
  })

  it('does not cache a read that completes after revocation', async () => {
    const owner = new ProtoWallet(PrivateKey.fromRandom())
    const wallet = walletWithOutput(owner, await basketToken(owner, 'documents'))
    const manager = new WalletPermissionsManager(wallet, 'admin.example')
    const request = { originator: 'app.example', basket: 'documents' }
    const [token] = await manager.listBasketAccess()
    const original = wallet.listOutputs.getMockImplementation()
    let finish!: () => void
    const pending = new Promise<void>(resolve => {
      finish = resolve
    })
    let started!: () => void
    const reading = new Promise<void>(resolve => {
      started = resolve
    })
    wallet.listOutputs.mockImplementationOnce(async () => {
      started()
      await pending
      return await original()
    })
    const result = manager.hasBasketAccess(request)
    await reading
    manager['clearTokenSessions']([token])
    wallet.listOutputs.mockResolvedValue({ totalOutputs: 0, outputs: [] })
    finish()
    await expect(result).resolves.toBe(false)
    await expect(manager.hasBasketAccess(request)).resolves.toBe(false)
  })

  it('shares concurrent protocol reads only for the same filters and releases both errors and results', async () => {
    const owner = new ProtoWallet(PrivateKey.fromRandom())
    const wallet = walletWithOutput(owner, await basketToken(owner, 'documents'))
    const manager = new WalletPermissionsManager(wallet, 'admin.example')
    const query = (protocolName = 'documents') => manager.listProtocolPermissions({ protocolName })
    wallet.listOutputs.mockRejectedValueOnce(new Error('unavailable'))
    await expect(Promise.all([query(), query()])).rejects.toThrow('unavailable')
    expect(wallet.listOutputs).toHaveBeenCalledTimes(1)
    wallet.listOutputs.mockResolvedValue({ totalOutputs: 0, outputs: [] })
    await Promise.all([query(), query(), query('other')])
    expect(wallet.listOutputs).toHaveBeenCalledTimes(3)
    await query()
    expect(wallet.listOutputs).toHaveBeenCalledTimes(4)
  })

  it('accepts only a canonical field-signed token controlled by the current wallet', async () => {
    const owner = new ProtoWallet(PrivateKey.fromRandom())
    const valid = await basketToken(owner, 'documents')
    const manager = new WalletPermissionsManager(walletWithOutput(owner, valid), 'admin.example')

    await expect(manager.listBasketAccess({ originator: 'app.example', basket: 'documents' })).resolves.toHaveLength(1)
  })

  it('rejects a foreign signed token even when storage supplies matching basket tags and plaintext fields', async () => {
    const owner = new ProtoWallet(PrivateKey.fromRandom())
    const attacker = new ProtoWallet(PrivateKey.fromRandom())
    const forged = await basketToken(attacker, 'documents')
    const manager = new WalletPermissionsManager(walletWithOutput(owner, forged), 'admin.example')

    await expect(manager.listBasketAccess({ originator: 'app.example', basket: 'documents' })).resolves.toEqual([])
  })

  it('rejects a locally locked token whose signed permission fields were modified', async () => {
    const owner = new ProtoWallet(PrivateKey.fromRandom())
    const valid = await basketToken(owner, 'documents')
    const chunks = valid.outputs[0].lockingScript.chunks.map(chunk => ({
      op: chunk.op,
      ...(chunk.data == null ? {} : { data: [...chunk.data] })
    }))
    const signature = chunks[5].data!
    signature[signature.length - 1] ^= 1
    const tampered = new Transaction(1, [], [{ satoshis: 1, lockingScript: new LockingScript(chunks) }], 0)
    const manager = new WalletPermissionsManager(walletWithOutput(owner, tampered), 'admin.example')

    await expect(manager.listBasketAccess({ originator: 'app.example', basket: 'documents' })).resolves.toEqual([])
  })

  it('rebinds signed token content to the requested filter and exact BEEF outpoint', async () => {
    const owner = new ProtoWallet(PrivateKey.fromRandom())
    const otherBasket = await basketToken(owner, 'other')
    const filtered = new WalletPermissionsManager(walletWithOutput(owner, otherBasket), 'admin.example')
    await expect(filtered.listBasketAccess({ originator: 'app.example', basket: 'documents' })).resolves.toEqual([])

    const valid = await basketToken(owner, 'documents')
    const substituted = new WalletPermissionsManager(
      walletWithOutput(owner, valid, `${'f'.repeat(64)}.0`),
      'admin.example'
    )
    await expect(substituted.listBasketAccess({ originator: 'app.example', basket: 'documents' })).resolves.toEqual([])
  })
})
