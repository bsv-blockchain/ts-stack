import { mockUnderlyingWallet, MockedBSV_SDK } from './WalletPermissionsManager.fixtures'
import {
  WalletPermissionsManager,
  PermissionsManagerConfig,
  PermissionsModule,
  type PermissionsModuleRequest
} from '../WalletPermissionsManager'
import { Utils, type CreateActionArgs } from '@bsv/sdk'
import { setExactActionSpend } from '../utility/exactActionSpend'

jest.mock('@bsv/sdk', () => MockedBSV_SDK)

/** Module args are object-valued at this boundary; inspect fixture fields as
 * unknown instead of pretending every method has the same argument schema. */
function moduleArgument(request: PermissionsModuleRequest, name: string): unknown {
  return Reflect.get(request.args, name)
}

/**
 * Test suite for Permission Modules
 * Tests both P-basket and P-protocol delegation to custom permission modules.
 */
describe('WalletPermissionsManager - Permission Module Support', () => {
  let underlying: jest.Mocked<any>

  beforeEach(() => {
    underlying = mockUnderlyingWallet()
  })

  afterEach(() => {
    jest.clearAllMocks()
  })

  describe('P-Label Delegation', () => {
    it('should delegate listActions through P-label modules in order and return responses in reverse order', async () => {
      const callOrder: string[] = []

      const module1: PermissionsModule = {
        onRequest: jest.fn(async req => {
          callOrder.push('req1')
          expect(moduleArgument(req, 'req1Processed')).toBeUndefined()
          return { ...req, args: { ...req.args, req1Processed: true } }
        }),
        onResponse: jest.fn(async res => {
          callOrder.push('res1')
          expect(res.processedBy).toBe('module2')
          return { ...res, finalProcessedBy: 'module1' }
        })
      }

      const module2: PermissionsModule = {
        onRequest: jest.fn(async req => {
          callOrder.push('req2')
          expect(moduleArgument(req, 'req1Processed')).toBe(true)
          return { ...req, args: { ...req.args, req2Processed: true } }
        }),
        onResponse: jest.fn(async res => {
          callOrder.push('res2')
          expect(res.processedBy).toBeUndefined()
          return { ...res, processedBy: 'module2' }
        })
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          scheme1: module1,
          scheme2: module2
        },
        seekPermissionWhenListingActionsByLabel: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.listActions.mockResolvedValue({ totalActions: 0, actions: [] })

      const result = await manager.listActions(
        {
          labels: ['p scheme1 alpha', 'p scheme2 beta', 'regular-label']
        },
        'app.com'
      )

      expect(module1.onRequest).toHaveBeenCalledTimes(1)
      expect(module2.onRequest).toHaveBeenCalledTimes(1)
      expect(module1.onResponse).toHaveBeenCalledTimes(1)
      expect(module2.onResponse).toHaveBeenCalledTimes(1)
      expect(callOrder).toEqual(['req1', 'req2', 'res2', 'res1'])
      expect((result as any).finalProcessedBy).toBe('module1')
    })

    it.each([
      { signed: false, error: { code: 'WERR_INSUFFICIENT_FUNDS' }, rejected: true },
      { signed: true, error: { code: 'WERR_INSUFFICIENT_FUNDS' }, rejected: false },
      { signed: false, error: { name: 'WERR_INSUFFICIENT_FUNDS', reference: 'pending' }, rejected: false },
      { signed: false, error: { name: 'WERR_INSUFFICIENT_FUNDS', sendWithResults: [] }, rejected: false },
      { signed: false, error: new Error('No response'), rejected: false }
    ])('keeps funding cleanup scoped to unsigned preparation ($#)', async ({ signed, error, rejected }) => {
      const release = jest.fn(() => {
        throw new Error('Cleanup failure')
      })
      const onResponse = jest.fn(async res => res)
      const manager = new WalletPermissionsManager(underlying, 'admin.app', {
        permissionModules: {
          labels: { onRequest: async ({ args }) => ({ args, onFundingRejected: release }), onResponse }
        },
        seekSpendingPermissions: false
      })
      underlying.createAction.mockRejectedValueOnce(error)
      await expect(
        manager.createAction(
          {
            description: 'Test funding rejection',
            labels: ['p labels token'],
            outputs: [{ lockingScript: 'abcd', satoshis: 1, outputDescription: 'Test output' }],
            options: { signAndProcess: signed }
          },
          signed ? 'admin.app' : 'app.com'
        )
      ).rejects.toBe(error)
      expect(release).toHaveBeenCalledTimes(rejected ? 1 : 0)
      expect(onResponse).not.toHaveBeenCalled()
    })

    it('should delegate createAction when a P-label is present', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => req),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          labels: testModule
        },
        seekSpendingPermissions: false,
        seekBasketInsertionPermissions: false,
        seekPermissionWhenApplyingActionLabels: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.createAction.mockResolvedValue({ txid: 'abc123', tx: [] })

      await manager.createAction(
        {
          description: 'Label-based createAction',
          labels: ['p labels token', 'regular-label'],
          outputs: [
            {
              lockingScript: 'abcd',
              satoshis: 1000,
              basket: 'regular-basket',
              outputDescription: 'Test output'
            }
          ]
        },
        'app.com'
      )

      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
      expect(testModule.onResponse).toHaveBeenCalledTimes(1)
    })

    it('enables and reserves the BRC-177 nosend module in every permissions manager', async () => {
      const attemptedOverride: PermissionsModule = {
        onRequest: jest.fn(async req => req),
        onResponse: jest.fn(async res => res)
      }
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', {
        permissionModules: { nosend: attemptedOverride },
        seekSpendingPermissions: false,
        seekBasketInsertionPermissions: false,
        seekPermissionWhenApplyingActionLabels: false
      })

      await manager.createAction(
        {
          description: 'BRC-177 protected action',
          labels: ['p nosend expiry seconds 30'],
          outputs: [
            {
              lockingScript: 'abcd',
              satoshis: 1000,
              outputDescription: 'protected output'
            }
          ],
          options: { noSend: true }
        },
        'app.com'
      )

      expect(attemptedOverride.onRequest).not.toHaveBeenCalled()
      expect(attemptedOverride.onResponse).not.toHaveBeenCalled()
      expect(underlying.createAction).toHaveBeenCalledTimes(1)

      await expect(
        manager.createAction(
          {
            description: 'Malformed BRC-177 action',
            labels: ['p nosend expiry seconds 030'],
            outputs: [
              {
                lockingScript: 'abcd',
                satoshis: 1000,
                outputDescription: 'protected output'
              }
            ],
            options: { noSend: true }
          },
          'app.com'
        )
      ).rejects.toThrow()
      expect(underlying.createAction).toHaveBeenCalledTimes(1)

      await expect(
        manager.internalizeAction(
          {
            tx: [],
            description: 'Inbound transaction cannot claim BRC-177 protection',
            labels: ['p nosend expiry seconds 30'],
            outputs: []
          } as any,
          'app.com'
        )
      ).rejects.toThrow('only valid for createAction and listActions')
      expect(underlying.internalizeAction).not.toHaveBeenCalled()
    })

    it('authorizes BRC-177 module use and spending before prefunding can reach the underlying wallet', async () => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', {
        seekBasketInsertionPermissions: false
      })
      const order: string[] = []
      jest.spyOn(manager, 'ensureLabelAccess').mockImplementationOnce(async args => {
        order.push('module-permission')
        expect(args).toMatchObject({
          originator: 'app.com',
          label: 'BRC-177 noSend expiry',
          usageType: 'apply'
        })
        return true
      })
      jest.spyOn(manager, 'ensureSpendingAuthorization').mockImplementationOnce(async args => {
        order.push('spending-preflight')
        expect(args).toMatchObject({
          originator: 'app.com',
          satoshis: 1000,
          reason: 'BRC-177 protected action prefunding'
        })
        return true
      })
      underlying.createAction.mockImplementationOnce(async () => {
        order.push('underlying-create')
        return { txid: 'abc123', tx: [] }
      })

      await manager.createAction(
        {
          description: 'BRC-177 protected action',
          labels: ['p nosend expiry seconds 30'],
          outputs: [
            {
              lockingScript: 'abcd',
              satoshis: 1000,
              outputDescription: 'protected output'
            }
          ],
          options: { noSend: true }
        },
        'app.com'
      )

      expect(order).toEqual(['module-permission', 'spending-preflight', 'underlying-create'])
    })

    it('does not permit a denied BRC-177 spending preflight to incur a funding fee', async () => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', {
        seekBasketInsertionPermissions: false
      })
      jest.spyOn(manager, 'ensureLabelAccess').mockResolvedValueOnce(true)
      jest.spyOn(manager, 'ensureSpendingAuthorization').mockRejectedValueOnce(new Error('denied'))

      await expect(
        manager.createAction(
          {
            description: 'BRC-177 protected action',
            labels: ['p nosend expiry seconds 30'],
            outputs: [
              {
                lockingScript: 'abcd',
                satoshis: 1000,
                outputDescription: 'protected output'
              }
            ],
            options: { noSend: true }
          },
          'app.com'
        )
      ).rejects.toThrow('denied')
      expect(underlying.createAction).not.toHaveBeenCalled()
    })

    it.each([
      [{ outputs: [] }, 'at least one output'],
      [{ options: { noSend: false } }, 'require noSend'],
      [{ options: { noSend: true, sendWith: ['01'.repeat(32)] } }, 'cannot use sendWith'],
      [{ options: { noSend: true, noSendChange: [`${'02'.repeat(32)}.0`] } }, 'cannot supply noSendChange'],
      [{ options: { noSend: true, returnTXIDOnly: true } }, 'cannot use returnTXIDOnly']
    ])('rejects malformed BRC-177 action shape %# before requesting permissions', async (override, message) => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com')
      const labels = jest.spyOn(manager, 'ensureLabelAccess')
      const spending = jest.spyOn(manager, 'ensureSpendingAuthorization')

      const base = {
        description: 'Malformed BRC-177 protected action',
        labels: ['p nosend expiry seconds 30'],
        outputs: [
          {
            lockingScript: 'abcd',
            satoshis: 1000,
            outputDescription: 'protected output'
          }
        ],
        options: { noSend: true }
      }

      await expect(
        manager.createAction(
          {
            ...base,
            ...override,
            options: { ...base.options, ...('options' in override ? override.options : undefined) }
          } as any,
          'app.com'
        )
      ).rejects.toThrow(message)

      expect(labels).not.toHaveBeenCalled()
      expect(spending).not.toHaveBeenCalled()
      expect(underlying.createAction).not.toHaveBeenCalled()
    })

    it.each([
      ['not-a-number', 'valid number of satoshis'],
      [-1, 'valid number of satoshis'],
      [1.5, 'valid number of satoshis']
    ])('rejects an invalid BRC-177 output amount %p before spending authorization', async (satoshis, message) => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com')
      jest.spyOn(manager, 'ensureLabelAccess').mockResolvedValueOnce(true)
      const spending = jest.spyOn(manager, 'ensureSpendingAuthorization')

      await expect(
        manager.createAction(
          {
            description: 'Malformed BRC-177 protected amount',
            labels: ['p nosend expiry seconds 30'],
            outputs: [{ lockingScript: 'abcd', satoshis, outputDescription: 'protected output' }],
            options: { noSend: true }
          } as any,
          'app.com'
        )
      ).rejects.toThrow(message)

      expect(spending).not.toHaveBeenCalled()
      expect(underlying.createAction).not.toHaveBeenCalled()
    })

    it('rejects a BRC-177 output total outside the safe integer range', async () => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com')
      jest.spyOn(manager, 'ensureLabelAccess').mockResolvedValueOnce(true)

      await expect(
        manager.createAction(
          {
            description: 'Overflowing BRC-177 protected amount',
            labels: ['p nosend expiry seconds 30'],
            outputs: Array.from({ length: 5 }, (_unused, index) => ({
              lockingScript: '51',
              satoshis: 21e14,
              outputDescription: `overflow output ${index}`
            })),
            options: { noSend: true }
          },
          'app.com'
        )
      ).rejects.toThrow('safely supported range')

      expect(underlying.createAction).not.toHaveBeenCalled()
    })

    it('uses the built-in BRC-177 module for listActions without a spending preflight', async () => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com')
      const labels = jest.spyOn(manager, 'ensureLabelAccess').mockResolvedValueOnce(true)
      const spending = jest.spyOn(manager, 'ensureSpendingAuthorization')
      underlying.listActions.mockResolvedValueOnce({ totalActions: 0, actions: [] })

      await manager.listActions({ labels: ['p nosend expiry seconds 30'] }, 'app.com')

      expect(labels).toHaveBeenCalledWith(
        expect.objectContaining({ label: 'BRC-177 noSend expiry', usageType: 'list', reason: 'listActions' })
      )
      expect(spending).not.toHaveBeenCalled()
      expect(underlying.listActions).toHaveBeenCalledTimes(1)
    })

    it('forces the final BRC-177 authorization to bypass an identical recent grant', async () => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', {
        seekBasketInsertionPermissions: false
      })
      jest.spyOn(manager, 'ensureLabelAccess').mockResolvedValue(true)
      const spending = jest.spyOn(manager, 'ensureSpendingAuthorization').mockResolvedValue(true)

      await manager.createAction(
        {
          description: 'BRC-177 protected action',
          labels: ['p nosend expiry seconds 30'],
          outputs: [
            {
              lockingScript: 'abcd',
              satoshis: 1000,
              outputDescription: 'protected output'
            }
          ],
          options: { noSend: true }
        },
        'app.com'
      )

      expect(spending).toHaveBeenCalledTimes(2)
      expect(spending.mock.calls[0][0]).toMatchObject({
        satoshis: 1000,
        reason: 'BRC-177 protected action prefunding'
      })
      expect(spending.mock.calls[1][0]).toMatchObject({
        satoshis: 1000,
        allowRecentGrant: false
      })
    })

    it('excludes a sendMax sentinel output from the BRC-177 prefunding estimate', async () => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', {
        seekBasketInsertionPermissions: false
      })
      jest.spyOn(manager, 'ensureLabelAccess').mockResolvedValue(true)
      const spending = jest.spyOn(manager, 'ensureSpendingAuthorization').mockResolvedValue(true)
      underlying.createAction.mockImplementationOnce(async () => ({ txid: 'abc123', tx: [] }))

      await manager.createAction(
        {
          description: 'BRC-177 protected sendMax action',
          labels: ['p nosend expiry seconds 30'],
          outputs: [
            { lockingScript: 'abcd', satoshis: 2099999999999999, outputDescription: 'sweep output' },
            { lockingScript: 'beef', satoshis: 500, outputDescription: 'fixed output' }
          ],
          options: { noSend: true }
        },
        'app.com'
      )

      expect(spending.mock.calls[0][0]).toMatchObject({
        satoshis: 500,
        reason: 'BRC-177 protected action prefunding'
      })
    })

    it('consults the spending token when recent-grant reuse is disabled', async () => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com')
      const internals = manager as any
      jest.spyOn(internals, 'hasRecentOrPendingGrant').mockResolvedValue(true)
      const findToken = jest.spyOn(internals, 'findSpendingToken').mockResolvedValue(undefined)
      const request = jest.spyOn(internals, 'requestPermissionFlow').mockResolvedValue(true)

      await expect(
        manager.ensureSpendingAuthorization({
          originator: 'app.com',
          satoshis: 1000,
          allowRecentGrant: false
        })
      ).resolves.toBe(true)

      expect(findToken).toHaveBeenCalledTimes(1)
      expect(request).toHaveBeenCalledTimes(1)
    })

    it('does not let the compatibility option re-enable recent spending-grant reuse', async () => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com')
      const internals = manager as any
      const recent = jest.spyOn(internals, 'hasRecentOrPendingGrant').mockResolvedValue(true)
      const findToken = jest.spyOn(internals, 'findSpendingToken').mockResolvedValue(undefined)
      const request = jest.spyOn(internals, 'requestPermissionFlow').mockResolvedValue(true)

      await expect(manager.ensureSpendingAuthorization({ originator: 'app.com', satoshis: 1000 })).resolves.toBe(true)
      await expect(
        manager.ensureSpendingAuthorization({
          originator: 'app.com',
          satoshis: 1000,
          allowRecentGrant: true
        })
      ).resolves.toBe(true)

      expect(recent).not.toHaveBeenCalled()
      expect(findToken).toHaveBeenCalledTimes(2)
      expect(request).toHaveBeenCalledTimes(2)
    })

    it('should delegate internalizeAction when a P-label is present', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => req),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          labels: testModule
        },
        seekPermissionWhenApplyingActionLabels: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.internalizeAction.mockResolvedValue({ accepted: true })

      await manager.internalizeAction(
        {
          tx: [],
          description: 'Internalize with label',
          labels: ['p labels internal', 'regular-label'],
          outputs: []
        } as any,
        'app.com'
      )

      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
      expect(testModule.onResponse).toHaveBeenCalledTimes(1)
    })
  })

  describe('Permission Module Registration', () => {
    it('should accept permissionModules in config', () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => req),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          'test-scheme': testModule
        }
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      // Verify module is stored in config
      const storedConfig = (manager as any).config as PermissionsManagerConfig
      expect(storedConfig.permissionModules).toBeDefined()
      expect(storedConfig.permissionModules?.['test-scheme']).toBe(testModule)
    })

    it('should support multiple permission modules for different schemes', () => {
      const module1: PermissionsModule = {
        onRequest: jest.fn(async req => req),
        onResponse: jest.fn(async res => res)
      }

      const module2: PermissionsModule = {
        onRequest: jest.fn(async req => req),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          scheme1: module1,
          scheme2: module2
        }
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)
      const storedConfig = (manager as any).config as PermissionsManagerConfig

      expect(Object.keys(storedConfig.permissionModules ?? {})).toHaveLength(3)
      expect(storedConfig.permissionModules?.scheme1).toBe(module1)
      expect(storedConfig.permissionModules?.scheme2).toBe(module2)
      expect(storedConfig.permissionModules?.nosend).toBeDefined()
    })
  })

  describe('P-Basket Delegation - listOutputs', () => {
    it('should delegate to permission when basket starts with "p "', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          // Module can inspect and transform the request
          expect(req.method).toBe('listOutputs')
          expect(moduleArgument(req, 'basket')).toBe('p myscheme some-data')
          // Transform basket for underlying call
          return {
            ...req,
            args: { ...req.args, basket: 'transformed-basket' }
          }
        }),
        onResponse: jest.fn(async res => {
          // Module can transform the response
          return { ...res, transformedByModule: true }
        })
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          myscheme: testModule
        }
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      // Mock underlying response
      underlying.listOutputs.mockResolvedValue({ outputs: [] })

      const result = await manager.listOutputs({ basket: 'p myscheme some-data' }, 'app.com')

      // Verify module's onRequest was called
      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
      // Note: args array includes both the request args and originator
      expect(testModule.onRequest).toHaveBeenCalledWith({
        method: 'listOutputs',
        args: { basket: 'p myscheme some-data' },
        originator: 'app.com'
      })

      // Verify underlying was called with transformed basket
      // Note: originator stays as 'app.com' not changed to admin
      expect(underlying.listOutputs).toHaveBeenCalledWith({ basket: 'transformed-basket' }, 'app.com')

      // Verify module's onResponse was called
      expect(testModule.onResponse).toHaveBeenCalledTimes(1)

      // Verify response was transformed
      expect(result).toHaveProperty('transformedByModule', true)
    })

    it('should throw error if P-basket scheme has no registered module', async () => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com')

      await expect(manager.listOutputs({ basket: 'p unregistered-scheme data' }, 'app.com')).rejects.toThrow(
        /Unsupported P-module scheme: p unregistered-scheme/
      )
    })

    it('should handle normal baskets without delegation', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => req),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          myscheme: testModule
        },
        seekBasketListingPermissions: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.listOutputs.mockResolvedValue({ outputs: [] })

      await manager.listOutputs({ basket: 'normal-basket' }, 'app.com')

      // Module should NOT be called for normal baskets
      expect(testModule.onRequest).not.toHaveBeenCalled()
      expect(testModule.onResponse).not.toHaveBeenCalled()

      // Underlying should be called with original basket
      expect(underlying.listOutputs).toHaveBeenCalledWith({ basket: 'normal-basket' }, 'app.com')
    })

    it('should decrypt metadata in P-basket responses', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => req),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          myscheme: testModule
        },
        encryptWalletMetadata: true
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      // Mock decryption
      const decryptMetadata = jest.spyOn(manager as any, 'decryptListOutputsMetadata')
      decryptMetadata.mockImplementation(async outputs => outputs)

      underlying.listOutputs.mockResolvedValue({
        outputs: [{ outpoint: 'txid.0', satoshis: 100 }]
      })

      await manager.listOutputs({ basket: 'p myscheme data' }, 'app.com')

      // Verify metadata decryption was called
      expect(decryptMetadata).toHaveBeenCalled()
    })
  })

  describe('P-Basket Delegation - relinquishOutput', () => {
    it('should delegate to P-module when basket starts with "p "', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          expect(req.method).toBe('relinquishOutput')
          expect(moduleArgument(req, 'basket')).toBe('p token admin-basket-data')
          return {
            ...req,
            args: { ...req.args, basket: 'admin-real-basket' }
          }
        }),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          token: testModule
        }
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.relinquishOutput.mockResolvedValue(undefined)

      await manager.relinquishOutput({ basket: 'p token admin-basket-data', output: 'txid.0' }, 'app.com')

      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
      // Note: originator remains 'app.com' - only basket is transformed
      expect(underlying.relinquishOutput).toHaveBeenCalledWith(
        { basket: 'admin-real-basket', output: 'txid.0' },
        'app.com'
      )
    })
  })

  describe('P-Basket Delegation - createAction', () => {
    it('should delegate to P-module for outputs with P-baskets', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          // Verify we receive createAction request
          expect(req.method).toBe('createAction')
          return req
        }),
        onResponse: jest.fn(async res => {
          // Module can inspect the transaction result
          return res
        })
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          bottle: testModule
        },
        seekSpendingPermissions: false,
        seekBasketInsertionPermissions: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.createAction.mockResolvedValue({
        txid: 'abc123',
        tx: []
      })

      await manager.createAction(
        {
          description: 'Test action',
          outputs: [
            {
              lockingScript: 'abcd',
              satoshis: 1000,
              basket: 'p bottle token-data',
              outputDescription: 'Test output'
            }
          ]
        },
        'app.com'
      )

      // Verify P-module was invoked
      expect(testModule.onRequest).toHaveBeenCalled()
      expect(testModule.onResponse).toHaveBeenCalled()
    })

    it.each(['appended', 'reordered', 'uppercase'] as const)(
      'preserves spend and descriptions for %s',
      async layout => {
        // A real BEEF for the caller's input; the createAction arg validator parses it.
        const sdk = jest.requireActual('@bsv/sdk')
        const source = new sdk.Transaction()
        source.addOutput({ lockingScript: sdk.LockingScript.fromHex('51'), satoshis: 1 })
        const callerBEEF = source.toBEEF() as number[]
        const rawCallerInput = `${source.id('hex') as string}.0`
        const callerInput = layout === 'uppercase' ? rawCallerInput.toUpperCase() : rawCallerInput
        const tokenInputs = [`${'cd'.repeat(32)}.0`, `${'ce'.repeat(32)}.0`]
        // The module adds two 1-sat token inputs and one 1-sat token change output.
        const testModule: PermissionsModule = {
          onRequest: jest.fn(async req => {
            const args = req.args as CreateActionArgs
            const addedInputs = tokenInputs.map(outpoint => ({
              outpoint,
              unlockingScriptLength: 2,
              inputDescription: 'Token'
            }))
            const inputs = [...(args.inputs ?? []), ...addedInputs]
            // ColorPlan.inputPositions can pin the caller's input behind a module input.
            if (layout !== 'appended') inputs.splice(0, 2, inputs[1], inputs[0])
            return {
              ...req,
              args: {
                ...args,
                inputs,
                outputs: [
                  ...(args.outputs ?? []),
                  { lockingScript: '52', satoshis: 1, outputDescription: 'Token change' }
                ]
              }
            }
          }),
          onResponse: jest.fn(async res => res)
        }
        // The signer's exact spend: outputs 1000 + 1, less the caller's input and
        // the two token inputs (1 sat each), none of them wallet funding.
        const create = underlying.createAction.getMockImplementation()
        underlying.createAction.mockImplementation(async (x: any, o: any) => {
          const result = await create(x, o)
          setExactActionSpend(result, 998)
          return result
        })
        const manager = new WalletPermissionsManager(underlying, 'admin.com', {
          permissionModules: { tokens: testModule },
          seekBasketInsertionPermissions: false,
          seekPermissionWhenApplyingActionLabels: false
        })
        const authorize = jest.spyOn(manager, 'ensureSpendingAuthorization').mockResolvedValue(true)

        await manager.createAction(
          {
            description: 'Token send',
            labels: ['p tokens send'],
            inputBEEF: callerBEEF,
            inputs: [{ outpoint: callerInput, unlockingScriptLength: 2, inputDescription: 'Caller input' }],
            outputs: [{ lockingScript: '51', satoshis: 1000, outputDescription: 'Recipient' }]
          },
          'app.com'
        )

        expect(authorize).toHaveBeenCalledTimes(1)
        const request = authorize.mock.calls[0][0]
        expect(request.satoshis).toBe(998)
        expect(request.lineItems).toEqual([
          {
            type: 'input',
            satoshis: 1,
            description: layout === 'appended' ? 'Caller input' : 'No input description provided'
          },
          {
            type: 'input',
            satoshis: 1,
            description: layout === 'appended' ? 'No input description provided' : 'Caller input'
          },
          { type: 'input', satoshis: 1, description: 'No input description provided' },
          { type: 'output', satoshis: 1000, description: 'Recipient' },
          { type: 'output', satoshis: 1, description: 'No output description provided' },
          { type: 'fee', satoshis: 0, description: 'Network fee' }
        ])
      }
    )

    it.each([true, false])(
      'preserves reordered output descriptions with encryption=%s',
      async encryptWalletMetadata => {
        // Distinct plaintext has distinct ciphertext, unlike the fixture's constant mock.
        underlying.encrypt.mockImplementation(async ({ plaintext }: { plaintext: number[] }) => ({
          ciphertext: plaintext
        }))
        const testModule: PermissionsModule = {
          onRequest: jest.fn(async req => {
            if (req.method !== 'createAction') return req
            const args = req.args as CreateActionArgs
            return {
              ...req,
              args: {
                ...args,
                outputs: [
                  { ...args.outputs![1] },
                  { lockingScript: '51', satoshis: 500, outputDescription: 'toString' },
                  { ...args.outputs![0] }
                ]
              }
            }
          }),
          onResponse: jest.fn(async res => res)
        }
        const manager = new WalletPermissionsManager(underlying, 'admin.com', {
          permissionModules: { tokens: testModule },
          encryptWalletMetadata,
          seekPermissionWhenApplyingActionLabels: false
        })
        const authorize = jest.spyOn(manager, 'ensureSpendingAuthorization').mockResolvedValue(true)

        await manager.createAction(
          {
            description: 'Reordered outputs',
            labels: ['p tokens send'],
            outputs: [
              { lockingScript: '51', satoshis: 500, outputDescription: '__proto__' },
              { lockingScript: '51', satoshis: 500, outputDescription: 'constructor' }
            ]
          },
          'app.com'
        )

        expect(authorize).toHaveBeenCalledTimes(1)
        expect(authorize.mock.calls[0][0]).toMatchObject({
          satoshis: 1500,
          lineItems: [
            { type: 'output', satoshis: 500, description: 'constructor' },
            { type: 'output', satoshis: 500, description: 'No output description provided' },
            { type: 'output', satoshis: 500, description: '__proto__' },
            { type: 'fee', satoshis: 0, description: 'Network fee' }
          ]
        })
      }
    )

    it('encrypts P-basket custom instructions once, after the module chain', async () => {
      const seen: Array<string | undefined> = []
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          const args = req.args as CreateActionArgs
          seen.push(...(args.outputs ?? []).map(output => output.customInstructions))
          return {
            args: {
              ...args,
              outputs: [
                ...(args.outputs ?? []),
                {
                  lockingScript: 'ef',
                  satoshis: 1,
                  basket: 'p bottle change',
                  customInstructions: 'module',
                  outputDescription: 'Module output'
                }
              ]
            }
          }
        }),
        onResponse: jest.fn(async res => res)
      }
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', {
        permissionModules: { bottle: testModule },
        seekSpendingPermissions: false,
        seekBasketInsertionPermissions: false,
        encryptWalletMetadata: true
      })
      const encrypted = (text: string): string => Utils.toBase64([0xee, ...Utils.toArray(text, 'utf8')])
      underlying.encrypt.mockImplementation(async ({ plaintext }: { plaintext: number[] }) => ({
        ciphertext: [0xee, ...plaintext]
      }))
      underlying.createAction.mockResolvedValue({ txid: 'abc123', tx: [] })

      await manager.createAction(
        {
          description: 'Test action',
          outputs: [
            {
              lockingScript: 'ab',
              satoshis: 1,
              basket: 'p bottle token-data',
              customInstructions: 'caller',
              outputDescription: 'Caller output'
            },
            { lockingScript: 'cd', satoshis: 1, customInstructions: 'plain', outputDescription: 'Plain output' }
          ]
        },
        'app.com'
      )

      expect(seen).toEqual(['caller', encrypted('plain')])
      const sent = underlying.createAction.mock.calls[0][0] as CreateActionArgs
      expect(sent.outputs?.map(output => output.customInstructions)).toEqual([
        encrypted('caller'),
        encrypted('plain'),
        encrypted('module')
      ])
    })

    it('should chain multiple P-modules in correct order: req1->req2->req3 then res3->res2->res1', async () => {
      const callOrder: string[] = []

      const module1: PermissionsModule = {
        onRequest: jest.fn(async req => {
          callOrder.push('req1')
          // First module receives original args without any processing markers
          expect(moduleArgument(req, 'req1Processed')).toBeUndefined()
          expect(moduleArgument(req, 'req2Processed')).toBeUndefined()
          // Transform args - add marker to track this module processed them
          return {
            ...req,
            args: { ...req.args, req1Processed: true }
          }
        }),
        onResponse: jest.fn(async res => {
          callOrder.push('res1')
          // Last module in response chain should see transformations from res2 and res3
          expect(res.processedBy).toBe('module2')
          return { ...res, finalProcessedBy: 'module1' }
        })
      }

      const module2: PermissionsModule = {
        onRequest: jest.fn(async req => {
          callOrder.push('req2')
          // Second module receives args transformed by module1
          // (each module gets fresh request object, but args are chained)
          expect(moduleArgument(req, 'req1Processed')).toBe(true)
          expect(moduleArgument(req, 'req2Processed')).toBeUndefined()
          return {
            ...req,
            args: { ...req.args, req2Processed: true }
          }
        }),
        onResponse: jest.fn(async res => {
          callOrder.push('res2')
          // Second-to-last in response chain should see transformation from res3
          expect(res.processedBy).toBe('module3')
          return { ...res, processedBy: 'module2' }
        })
      }

      const module3: PermissionsModule = {
        onRequest: jest.fn(async req => {
          callOrder.push('req3')
          // Third module receives args with transformations from both module1 and module2
          expect(moduleArgument(req, 'req1Processed')).toBe(true)
          expect(moduleArgument(req, 'req2Processed')).toBe(true)
          expect(moduleArgument(req, 'req3Processed')).toBeUndefined()
          return {
            ...req,
            args: { ...req.args, req3Processed: true }
          }
        }),
        onResponse: jest.fn(async res => {
          callOrder.push('res3')
          // First module in response chain receives raw response from underlying wallet
          expect(res.processedBy).toBeUndefined()
          return { ...res, processedBy: 'module3' }
        })
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          scheme1: module1,
          scheme2: module2,
          scheme3: module3
        },
        seekSpendingPermissions: false,
        seekBasketInsertionPermissions: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.createAction.mockResolvedValue({ txid: 'abc', tx: [] })

      const result = await manager.createAction(
        {
          description: 'Multi-module chain test',
          outputs: [
            { lockingScript: '1234', satoshis: 100, basket: 'p scheme1 data1', outputDescription: 'Output 1' },
            { lockingScript: '5678', satoshis: 200, basket: 'p scheme2 data2', outputDescription: 'Output 2' },
            { lockingScript: '9abc', satoshis: 300, basket: 'p scheme3 data3', outputDescription: 'Output 3' }
          ]
        },
        'app.com'
      )

      // Verify all modules were called
      expect(module1.onRequest).toHaveBeenCalledTimes(1)
      expect(module2.onRequest).toHaveBeenCalledTimes(1)
      expect(module3.onRequest).toHaveBeenCalledTimes(1)
      expect(module1.onResponse).toHaveBeenCalledTimes(1)
      expect(module2.onResponse).toHaveBeenCalledTimes(1)
      expect(module3.onResponse).toHaveBeenCalledTimes(1)

      // Verify correct order: req1 -> req2 -> req3 then res3 -> res2 -> res1
      expect(callOrder).toEqual(['req1', 'req2', 'req3', 'res3', 'res2', 'res1'])

      // Verify final result has the complete chain of transformations
      expect((result as any).finalProcessedBy).toBe('module1')
    })
  })

  describe('P-Basket Delegation - internalizeAction', () => {
    it('should delegate to P-module when P-basket is specified in insertionRemittance', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          expect(req.method).toBe('internalizeAction')
          return req
        }),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          myscheme: testModule
        },
        encryptWalletMetadata: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.internalizeAction.mockResolvedValue(undefined)

      await manager.internalizeAction(
        {
          tx: [],
          description: 'Test internalize action',
          outputs: [
            {
              outputIndex: 0,
              protocol: 'basket insertion',
              paymentRemittance: { derivationPrefix: '', derivationSuffix: '', senderIdentityKey: '' },
              insertionRemittance: {
                basket: 'p myscheme data',
                customInstructions: ''
              }
            } as any
          ] // Use 'as any' to avoid strict type checking in test
        },
        'app.com'
      )

      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
      expect(testModule.onResponse).toHaveBeenCalledTimes(1)
    })
  })

  describe('P-Protocol Delegation', () => {
    it('should delegate getPublicKey to P-protocol module', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          expect(req.method).toBe('getPublicKey')
          expect(moduleArgument(req, 'protocolID')).toEqual([0, 'p bottle test'])
          return req
        }),
        onResponse: jest.fn(async res => {
          // Module can verify the key or add metadata
          return { ...res, verifiedByModule: true }
        })
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          bottle: testModule
        },
        seekPermissionsForPublicKeyRevelation: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.getPublicKey.mockResolvedValue({ publicKey: '02abc...' })

      const result = await manager.getPublicKey(
        {
          protocolID: [0, 'p bottle test'],
          keyID: '1',
          counterparty: 'self'
        },
        'app.com'
      )

      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
      expect(testModule.onResponse).toHaveBeenCalledTimes(1)
      expect(result).toHaveProperty('verifiedByModule', true)
    })

    it('should delegate createSignature to P-protocol module', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          expect(req.method).toBe('createSignature')
          expect(moduleArgument(req, 'protocolID')).toEqual([1, 'p token spend'])
          // Module can validate spend amounts, check limits, etc.
          return req
        }),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          token: testModule
        },
        seekProtocolPermissionsForSigning: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.createSignature.mockResolvedValue({ signature: 'abc123' })

      await manager.createSignature(
        {
          protocolID: [1, 'p token spend'],
          keyID: '1',
          data: [0x01, 0x02]
        },
        'app.com'
      )

      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
      expect(testModule.onResponse).toHaveBeenCalledTimes(1)
    })

    it('should delegate verifySignature to P-protocol module', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          expect(req.method).toBe('verifySignature')
          return req
        }),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          secure: testModule
        }
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.verifySignature.mockResolvedValue(true)

      await manager.verifySignature(
        {
          protocolID: [1, 'p secure verify'],
          keyID: '1',
          data: [0x01],
          signature: [0x02]
        },
        'app.com'
      )

      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
    })

    it('should delegate encrypt to P-protocol module', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          expect(req.method).toBe('encrypt')
          expect(moduleArgument(req, 'protocolID')).toEqual([2, 'p secure encrypt'])
          return req
        }),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          secure: testModule
        },
        seekProtocolPermissionsForEncrypting: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.encrypt.mockResolvedValue({ ciphertext: [0x01, 0x02] })

      await manager.encrypt(
        {
          protocolID: [2, 'p secure encrypt'],
          keyID: '1',
          plaintext: [0x48, 0x65, 0x6c, 0x6c, 0x6f]
        },
        'app.com'
      )

      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
    })

    it('should delegate decrypt to P-protocol module', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          expect(req.method).toBe('decrypt')
          return req
        }),
        onResponse: jest.fn(async res => {
          // Module could verify decrypted content
          return res
        })
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          secure: testModule
        },
        seekProtocolPermissionsForEncrypting: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.decrypt.mockResolvedValue({ plaintext: [0x48, 0x65] })

      await manager.decrypt(
        {
          protocolID: [2, 'p secure decrypt'],
          keyID: '1',
          ciphertext: [0x01, 0x02]
        },
        'app.com'
      )

      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
      expect(testModule.onResponse).toHaveBeenCalledTimes(1)
    })

    it('should delegate createHmac to P-protocol module', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          expect(req.method).toBe('createHmac')
          return req
        }),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          hmac: testModule
        },
        seekProtocolPermissionsForHMAC: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.createHmac.mockResolvedValue({ hmac: [0x01] })

      await manager.createHmac(
        {
          protocolID: [2, 'p hmac test'],
          keyID: '1',
          data: [0x48]
        },
        'app.com'
      )

      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
    })

    it('should delegate verifyHmac to P-protocol module', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          expect(req.method).toBe('verifyHmac')
          return req
        }),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          hmac: testModule
        }
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.verifyHmac.mockResolvedValue(true)

      await manager.verifyHmac(
        {
          protocolID: [2, 'p hmac verify'],
          keyID: '1',
          data: [0x48],
          hmac: [0x01]
        },
        'app.com'
      )

      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
    })
  })

  describe('P-Module Error Handling', () => {
    it('should reject invalid P-label formats', async () => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', {})

      await expect(manager.listActions({ labels: ['p schemeOnly'] }, 'app.com')).rejects.toThrow(
        'Invalid P-label format'
      )
      await expect(manager.listActions({ labels: ['p  missingScheme'] }, 'app.com')).rejects.toThrow(
        'Invalid P-label format'
      )
      await expect(manager.listActions({ labels: ['p scheme '] }, 'app.com')).rejects.toThrow('Invalid P-label format')

      expect(underlying.listActions).not.toHaveBeenCalled()
    })

    it('should throw if P-label scheme is unsupported', async () => {
      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', {})

      await expect(manager.listActions({ labels: ['p unknown scheme', 'regular-label'] }, 'app.com')).rejects.toThrow(
        'Unsupported P-label scheme: p unknown'
      )

      expect(underlying.listActions).not.toHaveBeenCalled()
    })

    it('should throw if P-module onRequest throws', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async () => {
          throw new Error('Module validation failed')
        }),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          failing: testModule
        }
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      await expect(manager.listOutputs({ basket: 'p failing data' }, 'app.com')).rejects.toThrow(
        'Module validation failed'
      )

      // Underlying should not be called if module fails
      expect(underlying.listOutputs).not.toHaveBeenCalled()
    })

    it('should throw if P-module onResponse throws', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => req),
        onResponse: jest.fn(async () => {
          throw new Error('Module response processing failed')
        })
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          failing: testModule
        }
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.listOutputs.mockResolvedValue({ outputs: [] })

      await expect(manager.listOutputs({ basket: 'p failing data' }, 'app.com')).rejects.toThrow(
        'Module response processing failed'
      )

      // Underlying was called, but response processing failed
      expect(underlying.listOutputs).toHaveBeenCalled()
    })

    it('should call P-module onRequest even when permission checks are enabled', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          // Module validation happens before permission checks
          return req
        }),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          myscheme: testModule
        },
        seekProtocolPermissionsForSigning: false // Disable to simplify test
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      underlying.createSignature.mockResolvedValue({ signature: [0x01] })

      // Create a signature request with P-protocol
      await manager.createSignature(
        {
          protocolID: [1, 'p myscheme sign'],
          keyID: '1',
          data: [0x01]
        },
        'app.com'
      )

      // Module should have been called
      expect(testModule.onRequest).toHaveBeenCalled()
      expect(testModule.onResponse).toHaveBeenCalled()
    })
  })

  describe('P-Module Admin Bypass', () => {
    it('should still use P-module even for admin originator', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => {
          // Module should be called even for admin
          expect(req.originator).toBe('admin.com')
          return req
        }),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          myscheme: testModule
        }
      }

      const manager = new WalletPermissionsManager(underlying, 'admin.com', config)

      underlying.listOutputs.mockResolvedValue({ outputs: [] })

      await manager.listOutputs({ basket: 'p myscheme data' }, 'admin.com')

      // Module should be invoked even for admin calls
      expect(testModule.onRequest).toHaveBeenCalledTimes(1)
      expect(testModule.onResponse).toHaveBeenCalledTimes(1)
    })

    it('should still block non-admin access to admin baskets even with P-module', async () => {
      const testModule: PermissionsModule = {
        onRequest: jest.fn(async req => req),
        onResponse: jest.fn(async res => res)
      }

      const config: PermissionsManagerConfig = {
        permissionModules: {
          myscheme: testModule
        },
        seekBasketListingPermissions: false
      }

      const manager = new WalletPermissionsManager(underlying, 'customToken.domain.com', config)

      // Try to access admin basket with non-admin originator
      // Admin baskets are prefixed with 'admin_' by convention
      await expect(manager.listOutputs({ basket: 'admin_someAdminBasket' }, 'app.com')).rejects.toThrow(/admin-only/)

      // P-module should NOT have been called since admin check happens before P-module delegation
      expect(testModule.onRequest).not.toHaveBeenCalled()
    })
  })

  describe('P-Module Semantic Handlers', () => {
    it('allows a module to return a wallet result without invoking the underlying method', async () => {
      const testModule: PermissionsModule = {
        handleRequest: jest.fn(async req => {
          expect(req.method).toBe('getPublicKey')
          expect(req.originator).toBe('app.com')
          return { publicKey: `02${'11'.repeat(32)}` }
        }),
        onRequest: jest.fn(async req => ({ args: req.args })),
        onResponse: jest.fn(async result => result)
      }
      const manager = new WalletPermissionsManager(underlying, 'admin.com', {
        permissionModules: { semantic: testModule }
      })

      const result = await manager.getPublicKey(
        {
          protocolID: [2, `p semantic apply 02${'22'.repeat(32)} example protocol`],
          keyID: 'key 1'
        },
        'app.com'
      )

      expect(result).toEqual({ publicKey: `02${'11'.repeat(32)}` })
      expect(underlying.getPublicKey).not.toHaveBeenCalled()
      expect(testModule.onRequest).not.toHaveBeenCalled()
      expect(testModule.onResponse).not.toHaveBeenCalled()
    })

    it('allows a semantic handler to forward transformed arguments through next', async () => {
      const transformedProtocol: [2, string] = [2, 'ordinary protocol']
      const testModule: PermissionsModule = {
        handleRequest: jest.fn(async (req, next) => {
          const result = await next({
            ...req.args,
            protocolID: transformedProtocol
          })
          return { ...(result as object), handled: true }
        }),
        onRequest: jest.fn(async req => ({ args: req.args })),
        onResponse: jest.fn(async result => result)
      }
      const manager = new WalletPermissionsManager(underlying, 'admin.com', {
        permissionModules: { semantic: testModule }
      })
      underlying.getPublicKey.mockResolvedValue({ publicKey: `03${'33'.repeat(32)}` })

      const result = await manager.getPublicKey(
        {
          protocolID: [2, 'p semantic forwarded request'],
          keyID: 'key 1'
        },
        'app.com'
      )

      expect(underlying.getPublicKey).toHaveBeenCalledWith(
        expect.objectContaining({ protocolID: transformedProtocol }),
        'app.com'
      )
      expect(result).toEqual({ publicKey: `03${'33'.repeat(32)}`, handled: true })
    })

    it('rejects a semantic handler that invokes the underlying operation twice', async () => {
      const testModule: PermissionsModule = {
        handleRequest: async (request, next) => {
          await next(request.args)
          return await next(request.args)
        },
        onRequest: jest.fn(async request => ({ args: request.args })),
        onResponse: jest.fn(async result => result)
      }
      const manager = new WalletPermissionsManager(underlying, 'admin.com', {
        permissionModules: { semantic: testModule }
      })
      underlying.getPublicKey.mockResolvedValue({ publicKey: `03${'44'.repeat(32)}` })

      await expect(
        manager.getPublicKey(
          {
            protocolID: [0, 'p semantic example request'],
            keyID: '1'
          },
          'app.com'
        )
      ).rejects.toThrow(/more than once/)
      expect(underlying.getPublicKey).toHaveBeenCalledTimes(1)
    })
  })

  describe('P-Module signAction Hooks', () => {
    const TOKEN_UNLOCK = '5151'
    const TOKEN_SPENDS = { 0: { unlockingScript: TOKEN_UNLOCK } }

    /** Records each call; optionally adds a token input at createAction and unlocks it at signAction. */
    function recordingModule(name: string, calls: string[], addsTokenInput = false) {
      return {
        onRequest: jest.fn(async (req: PermissionsModuleRequest) => {
          calls.push(`${name} request ${req.method}`)
          const args = req.args as any
          if (addsTokenInput && req.method === 'createAction') {
            const tokenInput = { outpoint: `${'cd'.repeat(32)}.0`, unlockingScriptLength: 2, inputDescription: 'Token' }
            return { args: { ...args, inputs: [...(args.inputs ?? []), tokenInput] } }
          }
          if (addsTokenInput && req.method === 'signAction') {
            return { args: { ...args, spends: { ...args.spends, ...TOKEN_SPENDS } } }
          }
          return { args }
        }),
        onResponse: jest.fn(async (res: unknown, context: { method: string; originator: string }) => {
          calls.push(`${name} response ${context.method}`)
          return res
        })
      }
    }

    function managerWith(permissionModules: Record<string, PermissionsModule>) {
      return new WalletPermissionsManager(underlying, 'admin.com', {
        permissionModules,
        seekSpendingPermissions: false,
        seekPermissionWhenApplyingActionLabels: false
      })
    }

    function sendArgs(labels: string[], options: Record<string, boolean> = {}) {
      return {
        description: 'Token send',
        labels,
        outputs: [{ lockingScript: '51', satoshis: 1, outputDescription: 'Recipient' }],
        options
      }
    }

    /** Signs inside a one-call createAction, or through a separate public signAction. */
    async function sign(
      manager: WalletPermissionsManager,
      path: 'createAction' | 'signAction',
      labels: string[],
      options: Record<string, boolean> = {}
    ) {
      if (path === 'createAction') return await manager.createAction(sendArgs(labels, options), 'app.com')
      const created = await manager.createAction(sendArgs(labels, { ...options, signAndProcess: false }), 'app.com')
      return await manager.signAction({ reference: created.signableTransaction!.reference, spends: {} }, 'app.com')
    }

    it('passes a public signAction through the modules that handled its createAction', async () => {
      const calls: string[] = []
      const first = recordingModule('first', calls, true)
      const second = recordingModule('second', calls)
      const manager = managerWith({ first, second })
      const created = await manager.createAction(
        sendArgs(['p first plan', 'p second plan'], { signAndProcess: false }),
        'app.com'
      )
      calls.length = 0

      const result = await manager.signAction(
        { reference: created.signableTransaction!.reference, spends: {} },
        'app.com'
      )

      expect(calls).toEqual([
        'first request signAction',
        'second request signAction',
        'second response signAction',
        'first response signAction'
      ])
      const action = {
        reference: created.signableTransaction!.reference,
        transaction: expect.anything(),
        noSend: false,
        createArgs: expect.objectContaining({
          labels: expect.arrayContaining(['p first plan', 'p second plan']),
          outputs: [expect.objectContaining({ lockingScript: '51' })]
        })
      }
      expect(second.onRequest).toHaveBeenLastCalledWith({
        method: 'signAction',
        args: expect.objectContaining({ spends: TOKEN_SPENDS }),
        originator: 'app.com',
        action
      })
      expect(underlying.signAction).toHaveBeenCalledWith(expect.objectContaining({ spends: TOKEN_SPENDS }), 'app.com')
      expect(first.onResponse).toHaveBeenLastCalledWith(result, { method: 'signAction', originator: 'app.com', action })
    })

    it('tells signAction hooks the action is noSend', async () => {
      const calls: string[] = []
      const token = recordingModule('token', calls, true)
      const manager = managerWith({ token })

      await manager.createAction(sendArgs(['p token plan'], { noSend: true }), 'app.com')

      expect(token.onRequest).toHaveBeenLastCalledWith(
        expect.objectContaining({ method: 'signAction', action: expect.objectContaining({ noSend: true }) })
      )
      expect(token.onResponse).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ method: 'signAction', action: expect.objectContaining({ noSend: true }) })
      )
    })

    it('runs the same hooks when createAction signs the action itself', async () => {
      const calls: string[] = []
      const token = recordingModule('token', calls, true)
      const manager = managerWith({ token })

      const result = await manager.createAction(sendArgs(['p token plan']), 'app.com')

      expect(calls).toEqual([
        'token request createAction',
        'token response createAction',
        'token request signAction',
        'token response signAction'
      ])
      expect(underlying.signAction).toHaveBeenCalledWith(
        expect.objectContaining({ spends: TOKEN_SPENDS, options: expect.objectContaining({ returnTXIDOnly: false }) }),
        'app.com'
      )
      expect(result.txid).toBe('ab'.repeat(32))
      expect(result.signableTransaction).toBeUndefined()
    })

    it('does not call modules when signing an action created without them', async () => {
      const calls: string[] = []
      const manager = managerWith({ token: recordingModule('token', calls, true) })

      await sign(manager, 'signAction', [])

      expect(calls).toEqual([])
    })

    it.each(['createAction', 'signAction'] as const)(
      'aborts the action when a module rejects its signAction (%s path)',
      async path => {
        const token: PermissionsModule = {
          onRequest: jest.fn(async req => {
            if (req.method === 'signAction') throw new Error('Token input is no longer spendable')
            return { args: req.args }
          }),
          onResponse: jest.fn(async res => res)
        }
        const manager = managerWith({ token })

        await expect(sign(manager, path, ['p token plan'])).rejects.toThrow('Token input is no longer spendable')
        expect(underlying.signAction).not.toHaveBeenCalled()
        expect(underlying.abortAction).toHaveBeenCalledTimes(1)
      }
    )

    it.each(['createAction', 'signAction'] as const)(
      'reports a module response failure without aborting the signed action (%s path)',
      async path => {
        const token: PermissionsModule = {
          onRequest: jest.fn(async req => ({ args: req.args })),
          onResponse: jest.fn(async (res, context) => {
            if (context.method === 'signAction') throw new Error('Overlay submission failed')
            return res
          })
        }
        const manager = managerWith({ token })

        await expect(sign(manager, path, ['p token plan'])).rejects.toThrow('Overlay submission failed')
        expect(underlying.signAction).toHaveBeenCalledTimes(1)
        expect(underlying.abortAction).not.toHaveBeenCalled()
      }
    )

    it.each(['createAction', 'signAction'] as const)(
      'signs a BRC-177 protected action through the built-in nosend module (%s path)',
      async path => {
        const manager = managerWith({})

        const result = await sign(manager, path, ['p nosend expiry seconds 30'], { noSend: true })

        expect(result.txid).toBe('ab'.repeat(32))
      }
    )
  })
})
