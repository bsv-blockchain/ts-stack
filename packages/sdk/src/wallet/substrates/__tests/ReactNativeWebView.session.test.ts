import { jest } from '@jest/globals'
import ReactNativeWebView from '../ReactNativeWebView'
import { WalletError } from '../../WalletError'
import {
  WALLET_SESSION_PROTOCOL,
  WalletSessionError,
  WalletSessionProvider,
  WalletSessionUnsupportedError
} from '../../WalletSession'

const identityKey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const expected = { identityKey, network: 'mainnet' as const }
const token = 'ab'.repeat(32)
type Invocation = { id: string; call: string; args: unknown; walletSession?: string }

describe('React Native wallet sessions', () => {
  let originalWindow: typeof global.window
  let listeners: Set<(event: unknown) => void>
  let requests: Invocation[]
  let respond: (request: Invocation) => Record<string, unknown>
  let postMessage: jest.Mock

  beforeEach(() => {
    originalWindow = global.window
    listeners = new Set()
    requests = []
    respond = request => ({
      status: 'success',
      result:
        request.call === 'walletSession'
          ? {
              protocol: WALLET_SESSION_PROTOCOL,
              ...expected,
              sessionToken: token,
              expiresAt: Date.now() + 60_000
            }
          : { network: 'mainnet' }
    })
    postMessage = jest.fn((text: string) => {
      const request = JSON.parse(text) as Invocation
      requests.push(request)
      const event = {
        data: JSON.stringify({
          type: 'CWI',
          isInvocation: false,
          id: request.id,
          ...respond(request)
        })
      }
      for (const listener of listeners) listener(event)
    })
    global.window = {
      ReactNativeWebView: { postMessage },
      addEventListener: (_kind: string, listener: (event: unknown) => void) =>
        listeners.add(listener),
      removeEventListener: (_kind: string, listener: (event: unknown) => void) =>
        listeners.delete(listener)
    } as unknown as Window & typeof globalThis
  })

  afterEach(() => {
    global.window = originalWindow
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('negotiates once and scopes every later call without adding fields to ordinary arguments', async () => {
    const client = new ReactNativeWebView()
    const scoped = await client.bindSession(expected)
    expect(requests[0]).toMatchObject({
      call: 'walletSession',
      args: {
        protocol: WALLET_SESSION_PROTOCOL,
        ...expected
      }
    })
    expect(requests[0].walletSession).toBeUndefined()
    await expect(scoped.getNetwork({})).resolves.toEqual({ network: 'mainnet' })
    expect(requests[1]).toMatchObject({ call: 'getNetwork', args: {}, walletSession: token })
    expect(listeners.size).toBe(0)
  })

  it('retains the negotiated native bridge if the global bridge changes', async () => {
    const scoped = await new ReactNativeWebView().bindSession(expected)
    const replacement = jest.fn()
    ;(
      global.window as unknown as { ReactNativeWebView: { postMessage: jest.Mock } }
    ).ReactNativeWebView = {
      postMessage: replacement
    }
    await expect(scoped.getNetwork({})).resolves.toEqual({ network: 'mainnet' })
    expect(postMessage).toHaveBeenCalledTimes(2)
    expect(replacement).not.toHaveBeenCalled()
  })

  it('does not require rediscovering a bridge after the negotiation responds', async () => {
    const originalRespond = respond
    respond = request => {
      delete (global.window as unknown as { ReactNativeWebView?: unknown }).ReactNativeWebView
      return originalRespond(request)
    }
    const scoped = await new ReactNativeWebView().bindSession(expected)
    await expect(scoped.getNetwork({})).resolves.toEqual({ network: 'mainnet' })
    expect(postMessage).toHaveBeenCalledTimes(2)
  })

  it('rejects an invalid expectation before sending a negotiation', async () => {
    await expect(
      new ReactNativeWebView().bindSession({ ...expected, identityKey: 'invalid' })
    ).rejects.toBeInstanceOf(Error)
    expect(postMessage).not.toHaveBeenCalled()
    expect(listeners.size).toBe(0)
  })

  it('refuses an expired scoped call before posting and never silently renegotiates', async () => {
    const scoped = await new ReactNativeWebView().bindSession(expected)
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000)
    await expect(scoped.getNetwork({})).rejects.toBeInstanceOf(WalletSessionError)
    expect(requests).toHaveLength(1)
  })

  it('reuses an existing scoped session only for the same reviewed profile and network', async () => {
    const scoped = await new ReactNativeWebView().bindSession(expected)
    const provider = scoped as unknown as WalletSessionProvider
    await expect(provider.bindSession(expected)).resolves.toBe(scoped)
    await expect(provider.bindSession({ ...expected, network: 'testnet' })).rejects.toBeInstanceOf(
      WalletSessionError
    )
    expect(requests).toHaveLength(1)
  })

  it.each([
    { code: 2, description: 'Unsupported method.' },
    {
      code: 1,
      description: 'Session binding unavailable.',
      errorCode: 'WALLET_SESSION_UNSUPPORTED'
    }
  ])('reports an explicitly unsupported negotiation: %p', async fields => {
    respond = () => ({ status: 'error', ...fields })
    await expect(new ReactNativeWebView().bindSession(expected)).rejects.toBeInstanceOf(
      WalletSessionUnsupportedError
    )
    expect(requests).toHaveLength(1)
  })

  it('does not classify a transient negotiation failure as unsupported', async () => {
    respond = () => ({ status: 'error', code: 1, description: 'Temporarily unavailable.' })
    const result = await new ReactNativeWebView().bindSession(expected).catch(error => error)
    expect(result).toBeInstanceOf(WalletError)
    expect(result).not.toBeInstanceOf(WalletSessionUnsupportedError)
  })

  it('bounds a silently ignored negotiation without reclassifying it as unsupported', async () => {
    jest.useFakeTimers()
    postMessage.mockImplementation(() => {})
    const result = new ReactNativeWebView().bindSession(expected).catch(error => error)
    await jest.advanceTimersByTimeAsync(5_000)
    const error = await result
    expect(error).toMatchObject({ message: 'React Native wallet response timed out.' })
    expect(error).not.toBeInstanceOf(WalletSessionUnsupportedError)
    expect(listeners.size).toBe(0)
    expect(postMessage).toHaveBeenCalledTimes(1)
  })

  it('preserves a provider session refusal without retrying an ordinary call', async () => {
    const scoped = await new ReactNativeWebView().bindSession(expected)
    respond = () => ({
      status: 'error',
      code: 1,
      description: 'Your wallet profile changed.',
      errorCode: 'WALLET_SESSION_CHANGED'
    })
    await expect(scoped.getNetwork({})).rejects.toBeInstanceOf(WalletSessionError)
    expect(requests.map(request => request.call)).toEqual(['walletSession', 'getNetwork'])
  })

  it('keeps existing ordinary invocations and their error behavior unchanged', async () => {
    const client = new ReactNativeWebView()
    await expect(client.getNetwork({})).resolves.toEqual({ network: 'mainnet' })
    expect(requests[0]).toMatchObject({ call: 'getNetwork', args: {} })
    expect(requests[0].walletSession).toBeUndefined()
    respond = () => ({ status: 'error', code: 2, description: 'Unsupported method.' })
    const error = await client.getNetwork({}).catch(error => error)
    expect(error).toBeInstanceOf(WalletError)
    expect(error).not.toBeInstanceOf(WalletSessionUnsupportedError)
  })

  it.each([
    {
      protocol: WALLET_SESSION_PROTOCOL,
      ...expected,
      sessionToken: 'short',
      expiresAt: Date.now() + 60_000
    },
    {
      protocol: WALLET_SESSION_PROTOCOL,
      ...expected,
      network: 'testnet',
      sessionToken: token,
      expiresAt: Date.now() + 60_000
    },
    { protocol: WALLET_SESSION_PROTOCOL, ...expected, sessionToken: token, expiresAt: 0 }
  ])('refuses invalid or unrelated session receipts: %p', async result => {
    respond = () => ({ status: 'success', result })
    await expect(new ReactNativeWebView().bindSession(expected)).rejects.toBeInstanceOf(Error)
    expect(requests).toHaveLength(1)
  })
})
