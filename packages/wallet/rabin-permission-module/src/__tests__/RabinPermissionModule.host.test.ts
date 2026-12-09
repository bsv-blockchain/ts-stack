import type { WalletInterface } from '@bsv/sdk'
import { WalletPermissionsManager } from '@bsv/wallet-toolbox-client'
import { RabinPermissionModule } from '../RabinPermissionModule.js'

const app = 'app.example'
const admin = 'admin.example'
const label = 'p rabin stored receipt'
const refused = /not permitted in the p rabin namespace/

/** Every method the underlying wallet was asked to run. */
const underlyingCalls: string[] = []

/** An underlying wallet whose every method fails, so any call that reaches it is visible. */
const underlying = new Proxy({} as WalletInterface, {
  get: (_target, prop) =>
    prop === 'then'
      ? undefined
      : async () => {
          underlyingCalls.push(String(prop))
          throw new Error(`underlying wallet must not be called: ${String(prop)}`)
        }
})

const manager = (): WalletPermissionsManager =>
  new WalletPermissionsManager(underlying, admin, {
    // Leave action metadata as given, so createAction needs nothing from the underlying wallet.
    encryptWalletMetadata: false,
    permissionModules: {
      rabin: new RabinPermissionModule({
        keyDeriver: {
          derivePrivateKey: () => {
            throw new Error('derivation must not run')
          }
        }
      })
    }
  })

beforeEach(() => {
  underlyingCalls.length = 0
})

describe('p rabin labels and baskets through WalletPermissionsManager', () => {
  it('refuses createAction with a p rabin label before the wallet is called', async () => {
    await expect(
      manager().createAction({ description: 'test action', labels: [label], outputs: [] }, app)
    ).rejects.toThrow(refused)
    expect(underlyingCalls).toEqual([])
  })

  it('refuses listActions with a p rabin label before the wallet is called', async () => {
    await expect(manager().listActions({ labels: [label] }, app)).rejects.toThrow(refused)
    expect(underlyingCalls).toEqual([])
  })

  it('refuses createAction with a p rabin basket before the wallet is called', async () => {
    await expect(
      manager().createAction(
        {
          description: 'test action',
          outputs: [
            {
              lockingScript: '51',
              satoshis: 1,
              outputDescription: 'test output',
              basket: 'p rabin abc'
            }
          ]
        },
        app
      )
    ).rejects.toThrow(refused)
    expect(underlyingCalls).toEqual([])
  })
})
