import { jest } from '@jest/globals'
import HTTPWalletJSON from '../HTTPWalletJSON.js'
import HTTPWalletWire from '../HTTPWalletWire.js'
import WalletWireTransceiver from '../WalletWireTransceiver.js'
import WalletClient from '../../WalletClient.js'
import {
  WALLET_SESSION_PROTOCOL,
  WalletSessionError,
  WalletSessionUnsupportedError
} from '../../WalletSession.js'

const identityKey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const expected = { identityKey, network: 'mainnet' as const }
const receipt = () => ({
  protocol: WALLET_SESSION_PROTOCOL,
  ...expected,
  sessionToken: 'ab'.repeat(32),
  expiresAt: Date.now() + 300_000
})

describe('optional HTTP wallet sessions', () => {
  afterEach(() => jest.restoreAllMocks())

  it('negotiates once and sends every scoped call with the token on the same route', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(Response.json(receipt()))
      .mockImplementation(async () => Response.json({ network: 'mainnet' }))
    const client = new HTTPWalletJSON('app.example', 'http://localhost:3321', fetcher)
    const scoped = await client.bindSession(expected)
    expect(await scoped.getNetwork({})).toEqual({ network: 'mainnet' })
    expect(fetcher.mock.calls[0][0]).toBe('http://localhost:3321/walletSession')
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
      protocol: WALLET_SESSION_PROTOCOL,
      ...expected
    })
    expect(fetcher.mock.calls[1][1].headers).toMatchObject({
      'X-BSV-Wallet-Session': 'ab'.repeat(32),
      Origin: 'http://app.example'
    })
    await client.getNetwork({})
    expect(fetcher.mock.calls[2][1].headers).not.toHaveProperty('X-BSV-Wallet-Session')
  })

  it.each([404, 405])(
    'only missing endpoint %s reports unsupported and ordinary calls still work',
    async status => {
      const fetcher = jest
        .fn()
        .mockResolvedValueOnce(Response.json({}, { status }))
        .mockResolvedValue(Response.json({ network: 'mainnet' }))
      const client = new HTTPWalletJSON('app.example', undefined, fetcher)
      await expect(client.bindSession(expected)).rejects.toBeInstanceOf(
        WalletSessionUnsupportedError
      )
      await expect(client.getNetwork({})).resolves.toEqual({ network: 'mainnet' })
    }
  )

  it.each([400, 409, 500])('does not downgrade or retry negotiation status%s', async status => {
    const fetcher = jest.fn().mockResolvedValue(Response.json({}, { status }))
    await expect(
      new HTTPWalletJSON('app.example', undefined, fetcher).bindSession(expected)
    ).rejects.toBeInstanceOf(WalletSessionError)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('does not retry a stale scoped call', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(Response.json(receipt()))
      .mockResolvedValue(Response.json({ code: 'WALLET_SESSION_CHANGED' }, { status: 409 }))
    const scoped = await new HTTPWalletJSON('app.example', undefined, fetcher).bindSession(expected)
    await expect(scoped.getNetwork({})).rejects.toMatchObject({ code: 'WALLET_SESSION_CHANGED' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('keeps an unrelated409 result uncertain rather than claiming pre-dispatch refusal', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(Response.json(receipt()))
      .mockImplementation(async () =>
        Response.json({ message: 'Action result uncertain' }, { status: 409 })
      )
    const scoped = await new HTTPWalletJSON('app.example', undefined, fetcher).bindSession(expected)
    await expect(scoped.getNetwork({})).rejects.not.toHaveProperty('code', 'WALLET_SESSION_CHANGED')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it.each([
    { identityKey: '03' + identityKey.slice(2) },
    { network: 'testnet' },
    { sessionToken: 'invalid' },
    { expiresAt: 0 },
    { protocol: 'other' }
  ])('rejects invalid negotiation receipt %j', async bad => {
    const fetcher = jest.fn().mockResolvedValue(Response.json({ ...receipt(), ...bad }))
    await expect(
      new HTTPWalletJSON('app.example', undefined, fetcher).bindSession(expected)
    ).rejects.toBeInstanceOf(WalletSessionError)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('refuses expiration before sending but accepts a successful in-flight result', async () => {
    const now = 1_000_000
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now)
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(Response.json(receipt()))
      .mockImplementation(async () => {
        clock.mockReturnValue(now + 300_001)
        return Response.json({ network: 'mainnet' })
      })
    const scoped = await new HTTPWalletJSON('app.example', undefined, fetcher).bindSession(expected)
    await expect(scoped.getNetwork({})).resolves.toEqual({ network: 'mainnet' })
    await expect(scoped.getNetwork({})).rejects.toMatchObject({ code: 'WALLET_SESSION_CHANGED' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('negotiates JSON on the standard local wire wallet without changing wire frames', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(Response.json(receipt()))
      .mockResolvedValue(Response.json({ network: 'mainnet' }))
    const wire = new WalletWireTransceiver(new HTTPWalletWire('app.example', undefined, fetcher))
    const scoped = await new WalletClient(wire, 'app.example').bindSession(expected)
    await expect(scoped.getNetwork({})).resolves.toEqual({ network: 'mainnet' })
    expect(fetcher.mock.calls[0][0]).toBe('http://localhost:3321/walletSession')
  })

  it('keeps legacy custom transports usable and reports absent extension only when requested', async () => {
    const getNetwork = jest.fn().mockResolvedValue({ network: 'mainnet' })
    const client = new WalletClient({ getNetwork } as never)
    await expect(client.bindSession(expected)).rejects.toBeInstanceOf(WalletSessionUnsupportedError)
    await expect(client.getNetwork({})).resolves.toEqual({ network: 'mainnet' })
    expect(getNetwork).toHaveBeenCalledTimes(1)
  })

  it('forwards the caller originator to a custom wire session provider', async () => {
    const scoped = new HTTPWalletJSON('app.example')
    const bindSession = jest.fn().mockResolvedValue(scoped)
    const wire = new WalletWireTransceiver({ bindSession } as never)
    await new WalletClient(wire, 'app.example').bindSession(expected)
    expect(bindSession).toHaveBeenCalledWith(expect.objectContaining(expected), 'app.example')
  })

  it.each([undefined, null, 'auto', 'json-api', 7])(
    'refuses malformed scoped provider%s without rediscovery',
    async scoped => {
      const discovery = jest.spyOn(WalletClient.prototype, 'connectToSubstrate')
      const client = new WalletClient({ bindSession: async () => scoped } as never)
      await expect(client.bindSession(expected)).rejects.toMatchObject({
        code: 'WALLET_SESSION_INVALID'
      })
      expect(discovery).toHaveBeenCalledTimes(1)
    }
  )

  it('pins route and fetch during negotiation and for later scoped calls', async () => {
    let finish!: (response: Response) => void
    const fetcher = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>(resolve => {
            finish = resolve
          })
      )
      .mockImplementation(async () => Response.json({ network: 'mainnet' }))
    const client = new HTTPWalletJSON('app.example', 'http://localhost:3321', fetcher)
    const pending = client.bindSession(expected)
    client.baseUrl = 'https://other.example'
    client.originator = 'other.example'
    client.httpClient = jest.fn().mockRejectedValue(new Error('Wrong wallet'))
    finish(Response.json(receipt()))
    const scoped = await pending
    scoped.baseUrl = 'https://third.example'
    scoped.httpClient = jest.fn().mockRejectedValue(new Error('Wrong wallet'))
    await expect(scoped.getNetwork({})).resolves.toEqual({ network: 'mainnet' })
    expect(fetcher.mock.calls[1][0]).toBe('http://localhost:3321/getNetwork')
    expect(fetcher.mock.calls[1][1].headers).toMatchObject({ Origin: 'http://app.example' })
  })
})
