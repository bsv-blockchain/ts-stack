import { jest } from '@jest/globals'
import WindowCWISubstrate from '../window.CWI'
import { WalletInterface } from '../../Wallet.interfaces'
import { WalletSessionUnsupportedError } from '../../WalletSession'

const identityKey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const expected = { identityKey, network: 'mainnet' as const }

describe('window.CWI wallet sessions', () => {
  let originalWindow: typeof global.window
  beforeEach(() => {
    originalWindow = global.window
  })
  afterEach(() => {
    global.window = originalWindow
  })

  const attach = (provider: unknown): void => {
    global.window = { CWI: provider } as unknown as Window & typeof globalThis
  }

  it('delegates binding to the captured provider with its original receiver and originator', async () => {
    const scoped = {
      getNetwork: async () => ({ network: 'mainnet' })
    } as unknown as WalletInterface
    const provider = {
      bindSession: jest.fn(async function (this: unknown) {
        expect(this).toBe(provider)
        return scoped
      })
    }
    attach(provider)
    const client = new WindowCWISubstrate()
    attach({ bindSession: jest.fn().mockRejectedValue(new Error('Replacement must not be used')) })
    await expect(client.bindSession(expected, 'app.example')).resolves.toBe(scoped)
    expect(provider.bindSession).toHaveBeenCalledWith(expected, 'app.example')
  })

  it('leaves ordinary calls working when the provider has no session extension', async () => {
    const getNetwork = jest.fn(async () => ({ network: 'mainnet' }))
    attach({ getNetwork })
    const client = new WindowCWISubstrate()
    await expect(client.bindSession(expected)).rejects.toBeInstanceOf(WalletSessionUnsupportedError)
    await expect(client.getNetwork({})).resolves.toEqual({ network: 'mainnet' })
    expect(getNetwork).toHaveBeenCalledTimes(1)
  })

  it('rejects an invalid expectation before calling the provider', async () => {
    const bindSession = jest.fn()
    attach({ bindSession })
    await expect(
      new WindowCWISubstrate().bindSession({ ...expected, identityKey: 'invalid' })
    ).rejects.toBeInstanceOf(Error)
    expect(bindSession).not.toHaveBeenCalled()
  })
})
