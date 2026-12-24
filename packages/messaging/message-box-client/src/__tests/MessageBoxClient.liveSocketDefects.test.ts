/* eslint-env jest */
import { WalletClient, AuthFetch } from '@bsv/sdk'
import { jest } from '@jest/globals'

/**
 * Live-socket behaviour that three defects used to break: a room left
 * unjoinable after a disconnect, an orphaned socket acting on its successor,
 * and rooms lost on reconnect. Runs without a relay, a wallet or a network.
 *
 * Run just this file:
 *   pnpm --filter @bsv/message-box-client exec node --experimental-vm-modules \
 *     node_modules/jest/bin/jest.js --config=jest.config.ts --watchman=false \
 *     src/__tests/MessageBoxClient.liveSocketDefects.test.ts
 */

/**
 * One mock per construction, shaped like production's AuthSocketClientImpl:
 * `on`, `emit`, `disconnect` and `connected`, and no `off`. Handlers are kept
 * per event so listener accumulation is observable.
 */
interface MockSocket {
  handlers: Record<string, Array<(...args: any[]) => void>>
  on: jest.Mock
  emit: jest.Mock
  disconnect: jest.Mock
  connected: boolean
  serverIdentityKey: string
}
const sockets: MockSocket[] = []
const latest = (): MockSocket => sockets[sockets.length - 1]
const makeSocket = (): MockSocket => {
  const socket: MockSocket = {
    handlers: {},
    on: jest.fn((event: string, callback: (...args: any[]) => void) => {
      ;(socket.handlers[event] ??= []).push(callback)
    }),
    emit: jest.fn(),
    // Socket.IO reports an explicit close on the socket's own handlers.
    disconnect: jest.fn(() => {
      if (!socket.connected) return
      socket.connected = false
      fireOn(socket, 'disconnect', 'io client disconnect')
    }),
    connected: true,
    serverIdentityKey: '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'
  }
  sockets.push(socket)
  return socket
}
const fireOn = (socket: MockSocket, event: string, ...args: any[]): void => {
  for (const handler of socket.handlers[event] ?? []) handler(...args)
}
const fire = (event: string, ...args: any[]): void => fireOn(latest(), event, ...args)
const handlerCount = (socket: MockSocket): number =>
  Object.values(socket.handlers).reduce((n, list) => n + list.length, 0)

jest.unstable_mockModule('@bsv/authsocket-client', () => ({
  AuthSocketClient: jest.fn(() => makeSocket())
}))

const { AuthSocketClient } = await import('@bsv/authsocket-client')
const { MessageBoxClient } = await import('../MessageBoxClient.js')

const IDENTITY = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const HOST = 'https://message-box-us-1.bsvb.tech'
const BOX = 'test_inbox'
const ROOM = `${IDENTITY}-${BOX}`

jest.spyOn(WalletClient.prototype, 'getPublicKey').mockResolvedValue({ publicKey: IDENTITY })
jest.spyOn(WalletClient.prototype, 'createHmac').mockResolvedValue({
  hmac: Array<number>(32).fill(1)
})
jest.spyOn(WalletClient.prototype, 'createSignature').mockResolvedValue({ signature: [1, 2, 3] })
jest.spyOn(MessageBoxClient.prototype as any, 'anointHost').mockImplementation(async () => ({
  txid: 'mocked-anoint-txid'
}))
jest
  .spyOn(MessageBoxClient.prototype as any, 'queryAdvertisements')
  .mockResolvedValue([] as string[])
jest.spyOn(AuthFetch.prototype, 'fetch').mockResolvedValue({
  json: async () => ({ status: 'success', message: 'Mocked response' }),
  headers: new Headers({
    'x-bsv-auth-identity-key': '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'
  }),
  ok: true,
  status: 200
} as unknown as Response)

/** Authenticates whichever socket exists once the client has built it. */
const authenticateSoon = (): void => {
  setTimeout(() => fire('authenticationSuccess'), 10)
}

/** Clients from `connected`, closed after each test so no timer outlives it. */
const clients: Array<InstanceType<typeof MessageBoxClient>> = []

const connected = async (
  socketOptions?: Record<string, unknown>,
  walletClient = new WalletClient()
): Promise<InstanceType<typeof MessageBoxClient>> => {
  const client = new MessageBoxClient({
    walletClient,
    host: HOST,
    socketOptions: socketOptions as any
  })
  clients.push(client)
  await client.init()
  const connecting = client.initializeConnection()
  authenticateSoon()
  await connecting
  return client
}

const joinRoomEmits = (socket: MockSocket): unknown[][] =>
  socket.emit.mock.calls.filter(call => call[0] === 'joinRoom')

const drop = (socket: MockSocket, reason = 'transport close'): void => {
  socket.connected = false
  fireOn(socket, 'disconnect', reason)
}

const reconnect = (socket: MockSocket): void => {
  socket.connected = true
  fireOn(socket, 'connect')
  fireOn(socket, 'authenticationSuccess')
}

describe('live-socket reconnection', () => {
  beforeEach(() => {
    sockets.length = 0
    ;(AuthSocketClient as jest.Mock).mockClear()
  })

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.disconnectWebSocket()
    jest.useRealTimers()
  })

  /** Membership is per socket, so a new one has to join for itself. */
  it('rejoins a room after disconnectWebSocket', async () => {
    const client = await connected()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
    expect(joinRoomEmits(latest())).toHaveLength(1)

    await client.disconnectWebSocket()
    expect(client.getJoinedRooms().has(ROOM)).toBe(false)

    authenticateSoon()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })

    expect(sockets).toHaveLength(2)
    expect(joinRoomEmits(latest())).toHaveLength(1)
  })

  /** A transient drop is Socket.IO's to retry; the client restores the subscription. */
  it('keeps a dropped socket and rejoins its rooms when connect fires again', async () => {
    const client = await connected()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
    const socket = latest()

    drop(socket)

    expect(client.testSocket).toBe(socket)
    expect(socket.disconnect).not.toHaveBeenCalled()
    expect(client.getJoinedRooms().size).toBe(0)

    socket.emit.mockClear()
    socket.connected = true
    fireOn(socket, 'connect')
    expect(joinRoomEmits(socket)).toHaveLength(0)
    fireOn(socket, 'authenticationSuccess')

    expect(joinRoomEmits(socket)).toEqual([['joinRoom', ROOM]])
    expect(client.getJoinedRooms().has(ROOM)).toBe(true)
    expect(client.testSocket).toBe(socket)
    expect(sockets).toHaveLength(1)
  })

  it('joins through the attempt in flight rather than building a second connection', async () => {
    const client = await connected()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
    const socket = latest()

    drop(socket)
    socket.emit.mockClear()

    let joined = false
    const joining = client.joinRoom('other_inbox').then(() => {
      joined = true
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(joined).toBe(false)
    expect(joinRoomEmits(socket)).toHaveLength(0)

    reconnect(socket)
    await joining

    expect(sockets).toHaveLength(1)
    expect(joinRoomEmits(socket).map(call => call[1])).toEqual([ROOM, `${IDENTITY}-other_inbox`])
  })

  it('does not accumulate listeners across reconnects', async () => {
    const client = await connected()
    const socket = latest()
    const before = handlerCount(socket)

    for (let i = 0; i < 3; i++) {
      drop(socket)
      reconnect(socket)
    }

    expect(handlerCount(socket)).toBe(before)
    expect(client.testSocket).toBe(socket)
  })

  it('treats a requested disconnect as terminal', async () => {
    const client = await connected()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
    const socket = latest()
    await client.disconnectWebSocket()

    expect(socket.disconnect).toHaveBeenCalledTimes(1)
    expect(client.testSocket).toBeUndefined()
    expect(sockets).toHaveLength(1)
    socket.emit.mockClear()
    fireOn(socket, 'connect')
    fireOn(socket, 'authenticationSuccess')
    expect(joinRoomEmits(socket)).toHaveLength(0)
  })

  /** Socket.IO does not retry a server-forced disconnect, and a listener makes no calls to trigger a rebuild. */
  it('rebuilds a listener on its own after a server disconnect', async () => {
    const client = await connected()
    const onMessage = jest.fn()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage })
    const dead = latest()

    authenticateSoon()
    drop(dead, 'io server disconnect')
    await new Promise(resolve => setTimeout(resolve, 50))

    const rebuilt = latest()
    expect(rebuilt).not.toBe(dead)
    expect(client.testSocket).toBe(rebuilt)
    expect(joinRoomEmits(rebuilt).map(call => call[1])).toEqual([ROOM])
    const handlers = rebuilt.handlers[`sendMessage-${ROOM}`] ?? []
    expect(handlers).toHaveLength(1)

    handlers[0]({ sender: IDENTITY, messageId: 'm1', body: 'hello' })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(onMessage).toHaveBeenCalledTimes(1)
  })

  it('rebuilds only once when the server keeps dropping the new socket before it authenticates', async () => {
    const client = await connected()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })

    drop(latest(), 'io server disconnect')
    // The first rebuild is scheduled rather than immediate, with no delay.
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(sockets).toHaveLength(2)
    drop(latest(), 'io server disconnect')
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(sockets).toHaveLength(2)
    expect(client.testSocket).toBeUndefined()
  })

  /** A client-side disconnect, including the wrapper's own after an error, is not retried. */
  it('does not rebuild on a client-initiated disconnect it did not request', async () => {
    const client = await connected()
    drop(latest(), 'io client disconnect')
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(sockets).toHaveLength(1)
    expect(client.testSocket).toBeUndefined()
  })

  /** Socket.IO will never retry, so the drop is read as terminal rather than waited out. */
  it('disposes on a drop when reconnection is disabled, and rebuilds on the next listen', async () => {
    const client = await connected({ managerOptions: { reconnection: false } })
    const onMessage = jest.fn()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage })
    const dead = latest()

    drop(dead, 'io server disconnect')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(sockets).toHaveLength(1)
    expect(client.testSocket).toBeUndefined()
    expect(client.getJoinedRooms().size).toBe(0)

    authenticateSoon()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage })

    const rebuilt = latest()
    expect(rebuilt).not.toBe(dead)
    expect(joinRoomEmits(rebuilt).map(call => call[1])).toEqual([ROOM])
    const handlers = rebuilt.handlers[`sendMessage-${ROOM}`] ?? []
    expect(handlers).toHaveLength(1)
    handlers[0]({ sender: IDENTITY, messageId: 'm1', body: 'hello' })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(onMessage).toHaveBeenCalledTimes(1)
  })

  /** Bounded attempts running out leave a non-null dead socket; a timed-out wait marks it. */
  it('rebuilds once a wait times out with the socket still down', async () => {
    const client = await connected()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
    const dead = latest()
    jest.useFakeTimers()

    drop(dead)
    const timedOut = expect(client.joinRoom('other_inbox')).rejects.toThrow(/timed out/)
    await jest.advanceTimersByTimeAsync(5_000)
    await timedOut

    authenticateSoon()
    const joining = client.joinRoom('other_inbox')
    await jest.advanceTimersByTimeAsync(10)
    await joining

    expect(sockets).toHaveLength(2)
    expect(dead.disconnect).toHaveBeenCalledTimes(1)
    expect(joinRoomEmits(latest()).map(call => call[1])).toContain(ROOM)
  })

  /**
   * A replaced socket keeps its handlers — there is no `off` to take them away.
   * Everything it reports afterwards belongs to a connection the client no
   * longer uses, and must not reach the one that took its place.
   */
  it('ignores a replaced socket that reports again', async () => {
    const client = await connected()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
    const orphan = latest()
    expect(joinRoomEmits(orphan)).toHaveLength(1)

    authenticateSoon()
    drop(orphan, 'io server disconnect')
    await new Promise(resolve => setTimeout(resolve, 50))

    const live = latest()
    expect(live).not.toBe(orphan)
    expect(client.testSocket).toBe(live)

    // The orphan comes back underneath and runs its own handlers.
    orphan.connected = true
    fireOn(orphan, 'connect')
    fireOn(orphan, 'authenticationSuccess')
    expect(joinRoomEmits(orphan)).toHaveLength(1)
    expect(client.testSocket).toBe(live)

    // And its next drop must not take the live socket with it.
    drop(orphan, 'io server disconnect')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(client.testSocket).toBe(live)
    expect(sockets).toHaveLength(2)
  })

  /** A socket can stop carrying without ever reporting a disconnect. */
  it('does not report ready on a socket that is no longer connected', async () => {
    const client = await connected()
    const socket = latest()
    socket.connected = false

    let ready = false
    const connecting = client.initializeConnection().then(() => {
      ready = true
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(ready).toBe(false)

    socket.connected = true
    fireOn(socket, 'authenticationSuccess')
    await connecting
    expect(sockets).toHaveLength(1)
  })

  /** Leaving while down must not leave a claim that the next connect rejoins. */
  it('leaves a room while disconnected', async () => {
    const client = await connected()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
    const socket = latest()

    drop(socket)
    await client.leaveRoom(BOX)
    socket.emit.mockClear()

    reconnect(socket)
    expect(joinRoomEmits(socket)).toHaveLength(0)
    expect(client.getJoinedRooms().has(ROOM)).toBe(false)
  })

  it('rejects the wait when the server refuses authentication', async () => {
    const client = new MessageBoxClient({
      walletClient: new WalletClient(),
      host: 'https://message-box-us-1.bsvb.tech'
    })
    await client.init()
    const connecting = client.initializeConnection()
    setTimeout(() => fire('authenticationFailed'), 10)

    await expect(connecting).rejects.toThrow(/authentication failed/)
    expect(sockets).toHaveLength(1)
  })

  /**
   * The server answers every join. Before it was read, a refused join left the
   * client certain it was subscribed to a room it had never been given.
   */
  describe('the server answer to a join', () => {
    const listening = async (): Promise<InstanceType<typeof MessageBoxClient>> => {
      const client = await connected()
      await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
      expect(client.getJoinedRooms().has(ROOM)).toBe(true)
      return client
    }

    it('drops the claim when the join is refused', async () => {
      const client = await listening()
      fire('joinFailed', { roomId: ROOM, code: 'ERR_WEBSOCKET_ROOM_LIMIT' })
      expect(client.getJoinedRooms().has(ROOM)).toBe(false)
    })

    it('retries a refusal that reconnecting can clear', async () => {
      const client = await listening()
      const socket = latest()
      fire('joinFailed', { roomId: ROOM, code: 'ERR_WEBSOCKET_ROOM_LIMIT' })
      socket.emit.mockClear()

      drop(socket)
      reconnect(socket)
      expect(joinRoomEmits(socket).map(call => call[1])).toEqual([ROOM])
      expect(client.getJoinedRooms().has(ROOM)).toBe(true)
    })

    it('stops asking for a room it may never have', async () => {
      const client = await listening()
      const socket = latest()
      fire('joinFailed', { roomId: ROOM, code: 'ERR_WEBSOCKET_ROOM_NOT_OWNED' })
      socket.emit.mockClear()

      drop(socket)
      reconnect(socket)
      expect(joinRoomEmits(socket)).toHaveLength(0)
      expect(client.getJoinedRooms().has(ROOM)).toBe(false)
    })

    it('keeps its claim when a refusal names no room', async () => {
      const client = await listening()
      fire('joinFailed', { reason: 'Invalid room ID' })
      expect(client.getJoinedRooms().has(ROOM)).toBe(true)
    })

    it('records a room the server confirms', async () => {
      const client = await listening()
      // A refusal the server then reverses: the confirmation is what restores it.
      fire('joinFailed', { roomId: ROOM, code: 'ERR_WEBSOCKET_ROOM_LIMIT' })
      expect(client.getJoinedRooms().has(ROOM)).toBe(false)

      fire('joinedRoom', { roomId: ROOM })
      expect(client.getJoinedRooms().has(ROOM)).toBe(true)
    })

    it('ignores a confirmation for a room it never asked for', async () => {
      const client = await listening()
      fire('joinedRoom', { roomId: `${IDENTITY}-somewhere_else` })
      expect(client.getJoinedRooms().has(`${IDENTITY}-somewhere_else`)).toBe(false)
    })
  })

  /**
   * There is no `off`, so a listener attached for a room can never be taken
   * away. Leaving and listening again on one socket used to attach a second,
   * and every message afterwards arrived twice, for the life of the socket.
   */
  it('delivers once after leaving a room and listening again', async () => {
    const client = await connected()
    const onMessage = jest.fn()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage })
    const socket = latest()

    await client.leaveRoom(BOX)
    await client.listenForLiveMessages({ messageBox: BOX, onMessage })

    const handlers = socket.handlers[`sendMessage-${ROOM}`] ?? []
    for (const handler of handlers) handler({ sender: IDENTITY, messageId: 'm1', body: 'hello' })
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(onMessage).toHaveBeenCalledTimes(1)
  })

  /** Subscribers share one listener, so they must not share its failures. */
  it('delivers to the other subscribers when one throws', async () => {
    const client = await connected()
    const thrower = jest.fn(() => {
      throw new Error('subscriber blew up')
    })
    const after = jest.fn()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: thrower })
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: after })
    const socket = latest()

    const handlers = socket.handlers[`sendMessage-${ROOM}`] ?? []
    expect(handlers).toHaveLength(1)
    handlers[0]({ sender: IDENTITY, messageId: 'm1', body: 'hello' })
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(thrower).toHaveBeenCalledTimes(1)
    expect(after).toHaveBeenCalledTimes(1)
  })

  /**
   * Each send used to attach its own acknowledgement listener and rely on
   * `off` to take it away. The socket wrapper has none, so they accumulated:
   * every ack walked every listener a busy sender had ever left behind.
   */
  it('keeps one acknowledgement listener however many messages it sends', async () => {
    const client = await connected()
    const socket = latest()
    const ackEvent = `sendMessageAck-${ROOM}`

    for (let index = 0; index < 5; index++) {
      const sending = client.sendLiveMessage({
        recipient: IDENTITY,
        messageBox: BOX,
        messageId: `m${index}`,
        body: `m${index}`,
        skipEncryption: true
      })
      await new Promise(resolve => setTimeout(resolve, 20))
      fireOn(socket, ackEvent, { status: 'success', messageId: `m${index}` })
      await expect(sending).resolves.toMatchObject({ status: 'success' })
    }

    expect(socket.handlers[ackEvent] ?? []).toHaveLength(1)
  }, 30000)

  describe('send acknowledgements in one room', () => {
    const event = `sendMessageAck-${ROOM}`

    async function fixture() {
      const client = await connected()
      const socket = latest()
      const http = jest.spyOn(client, 'sendMessage').mockImplementation(async message => ({
        status: 'success',
        messageId: message.messageId!,
        message: 'HTTP'
      }))
      const send = (messageId: string) =>
        client.sendLiveMessage({
          recipient: IDENTITY,
          messageBox: BOX,
          messageId,
          body: `body ${messageId}`,
          skipEncryption: true
        })
      jest.useFakeTimers()
      return { client, socket, http, send }
    }

    it('matches a reordered success before falling back for the sole legacy rejection', async () => {
      const { socket, http, send } = await fixture()
      const first = send('one')
      const second = send('two')
      await jest.advanceTimersByTimeAsync(0)
      expect(socket.emit.mock.calls.filter(([name]) => name === 'sendMessage')).toHaveLength(2)
      expect(socket.handlers[event]).toHaveLength(1)
      fire(event, { status: 'success', messageId: 'two' })
      fire(event, { status: 'error', code: 'ERR_MESSAGE_REJECTED' })
      await expect(second).resolves.toEqual({ status: 'success', messageId: 'two' })
      await expect(first).resolves.toMatchObject({ message: 'HTTP', messageId: 'one' })

      const third = send('three')
      await jest.advanceTimersByTimeAsync(0)
      fire(event, { status: 'error' })
      fire(event, { status: 'success', messageId: 'two' })
      fire(event, { status: 'success', messageId: 'three' })
      await expect(third).resolves.toEqual({ status: 'success', messageId: 'three' })
      await jest.advanceTimersByTimeAsync(10_000)
      expect(http).toHaveBeenCalledTimes(1)
      expect(http).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: 'one', body: 'body one' }),
        HOST
      )
    })

    it('never guesses which concurrent send an ID-less rejection belongs to', async () => {
      const { http, send } = await fixture()
      const first = send('one')
      const second = send('two')
      await jest.advanceTimersByTimeAsync(0)
      fire(event, { status: 'error' })
      expect(http).not.toHaveBeenCalled()
      fire(event, { status: 'error', messageId: 'two' })
      fire(event, { status: 'success', messageId: 'one' })
      await expect(first).resolves.toEqual({ status: 'success', messageId: 'one' })
      await expect(second).resolves.toMatchObject({ message: 'HTTP', messageId: 'two' })
      expect(http).toHaveBeenCalledTimes(1)
      expect(http).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'two' }), HOST)
    })

    it('ignores a late success or anonymous rejection after the previous send timed out', async () => {
      const { http, send } = await fixture()
      const old = send('old')
      await jest.advanceTimersByTimeAsync(9_999)
      const next = send('next')
      await jest.advanceTimersByTimeAsync(1)
      await expect(old).resolves.toMatchObject({ message: 'HTTP', messageId: 'old' })
      fire(event, { status: 'success', messageId: 'old' })
      fire(event, { status: 'error' })
      fire(event, { status: 'success', messageId: 'next' })
      await expect(next).resolves.toEqual({ status: 'success', messageId: 'next' })
      await jest.advanceTimersByTimeAsync(10_000)
      expect(http).toHaveBeenCalledTimes(1)
      expect(http).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'old' }), HOST)
    })

    it('requires a matching ID even on a success with just one pending send', async () => {
      const { http, send } = await fixture()
      const sending = send('mine')
      await jest.advanceTimersByTimeAsync(0)
      fire(event, { status: 'success' })
      fire(event, { status: 'success', messageId: 'someone-else' })
      await jest.advanceTimersByTimeAsync(10_000)
      await expect(sending).resolves.toMatchObject({ message: 'HTTP', messageId: 'mine' })
      expect(http).toHaveBeenCalledTimes(1)
    })

    it('keeps an overlapping retry from replacing the original waiter', async () => {
      const { socket, http, send } = await fixture()
      const original = send('same')
      await jest.advanceTimersByTimeAsync(0)
      await expect(send('same')).resolves.toMatchObject({ message: 'HTTP', messageId: 'same' })
      expect(socket.emit.mock.calls.filter(([name]) => name === 'sendMessage')).toHaveLength(1)
      fire(event, { status: 'success', messageId: 'same' })
      await expect(original).resolves.toEqual({ status: 'success', messageId: 'same' })
      expect(http).toHaveBeenCalledTimes(1)
    })

    it('keeps replies and fallbacks scoped to the socket and relay that sent each attempt', async () => {
      const { client, socket, http, send } = await fixture()
      const old = send('retry')
      await jest.advanceTimersByTimeAsync(0)
      await client.disconnectWebSocket()
      await expect(old).resolves.toMatchObject({ message: 'HTTP', messageId: 'retry' })

      const relay = 'https://other.example'
      const opening = client.initializeConnection(relay)
      fire('authenticationSuccess')
      await opening
      const retry = send('retry')
      await jest.advanceTimersByTimeAsync(0)
      fireOn(socket, event, { status: 'success', messageId: 'retry' })
      fire(event, { status: 'error', messageId: 'retry' })
      await expect(retry).resolves.toMatchObject({ message: 'HTTP', messageId: 'retry' })
      await jest.advanceTimersByTimeAsync(10_000)
      expect(http).toHaveBeenCalledTimes(2)
      expect(http).toHaveBeenNthCalledWith(1, expect.objectContaining({ messageId: 'retry' }), HOST)
      expect(http).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ messageId: 'retry' }),
        relay
      )
    })
  })

  /** A body the client cannot read is delivered as an error, not thrown away. */
  it('delivers a message whose ciphertext is unreadable', async () => {
    const client = await connected()
    const onMessage = jest.fn()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage })
    const socket = latest()

    const handlers = socket.handlers[`sendMessage-${ROOM}`] ?? []
    handlers[0]({
      sender: IDENTITY,
      messageId: 'm1',
      body: JSON.stringify({ encryptedMessage: { not: 'a string' } })
    })
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(onMessage).toHaveBeenCalledTimes(1)
    expect(onMessage.mock.calls[0][0]).toMatchObject({
      body: '[Error: Failed to decrypt or parse message]'
    })
  })

  /** A socket-level error is reported, not thrown into Socket.IO's dispatch. */
  it('survives a socket error event', async () => {
    const client = await connected()
    const socket = latest()

    expect(() => fireOn(socket, 'error')).not.toThrow()
    expect(client.testSocket).toBe(socket)
  })

  /** A room left is a room no longer delivered to, on the socket that stays. */
  it('stops delivering to a room it has left', async () => {
    const client = await connected()
    const onMessage = jest.fn()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage })
    const socket = latest()

    await client.leaveRoom(BOX)
    const handlers = socket.handlers[`sendMessage-${ROOM}`] ?? []
    for (const handler of handlers) handler({ sender: IDENTITY, messageId: 'm1', body: 'hello' })
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(onMessage).not.toHaveBeenCalled()
  })

  /**
   * A relay that authenticates a socket and then drops it used to get one
   * rebuild per authentication with nothing between them, which is a hot loop
   * for as long as it keeps doing that.
   */
  describe('a relay that authenticates and drops in a loop', () => {
    /** Drops the live socket as the server, and settles the rebuild it schedules. */
    const cycle = async (waitMs: number): Promise<void> => {
      const socket = latest()
      authenticateSoon()
      drop(socket, 'io server disconnect')
      await jest.advanceTimersByTimeAsync(waitMs)
    }

    /** Connects and listens on real timers, then switches to fake ones. */
    const listening = async (): Promise<InstanceType<typeof MessageBoxClient>> => {
      const client = await connected()
      await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
      jest.useFakeTimers()
      return client
    }

    it('recovers at once the first time and backs off after that', async () => {
      await listening()

      await cycle(50)
      expect(sockets).toHaveLength(2)

      // Dropped again before the new socket has held its authentication.
      await cycle(100)
      expect(sockets).toHaveLength(2)

      // The second rebuild waits REBUILD_BASE_DELAY_MS (1 s) from its drop.
      await jest.advanceTimersByTimeAsync(899)
      expect(sockets).toHaveLength(2)
      await jest.advanceTimersByTimeAsync(1)
      expect(sockets).toHaveLength(3)
    })

    it('starts over once a socket has held its authentication', async () => {
      await listening()

      await cycle(50)
      expect(sockets).toHaveLength(2)

      // Long enough for the replacement to outlive the next delay.
      await jest.advanceTimersByTimeAsync(1_200)
      await cycle(50)
      expect(sockets).toHaveLength(3)
    })

    it('abandons a scheduled rebuild when the connection is closed', async () => {
      const client = await listening()

      await cycle(50)
      await cycle(50)
      expect(sockets).toHaveLength(2)

      await client.disconnectWebSocket()
      await jest.advanceTimersByTimeAsync(60_000)

      expect(sockets).toHaveLength(2)
      expect(client.testSocket).toBeUndefined()
    })
  })

  /**
   * Before this, a consumer could only learn the socket's state by sending and
   * seeing what happened, which is why group-messaging manufactured the traffic
   * with a self-addressed ping.
   */
  describe('reported live status', () => {
    const record = (
      client: InstanceType<typeof MessageBoxClient>
    ): Array<{ state: string; rooms: readonly string[]; reason?: string }> => {
      const seen: Array<{ state: string; rooms: readonly string[]; reason?: string }> = []
      client.onLiveStatus(status => seen.push(status))
      return seen
    }

    it('reports the current status to a new subscriber at once', async () => {
      const client = await connected()
      const seen = record(client)
      expect(seen).toEqual([{ state: 'live', rooms: [] }])
      expect(client.liveStatus.state).toBe('live')
    })

    it('names the rooms once they are joined', async () => {
      const client = await connected()
      const seen = record(client)
      await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
      expect(seen.at(-1)).toEqual({ state: 'live', rooms: [ROOM] })
    })

    it('separates a drop that recovers from one that does not', async () => {
      const client = await connected()
      await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
      const socket = latest()
      const seen = record(client)

      drop(socket, 'transport close')
      expect(seen.at(-1)).toEqual({
        state: 'reconnecting',
        rooms: [],
        reason: 'transport close'
      })

      reconnect(socket)
      expect(seen.at(-1)).toEqual({ state: 'live', rooms: [ROOM] })
    })

    it('reports closed when the consumer disconnects', async () => {
      const client = await connected()
      const seen = record(client)
      await client.disconnectWebSocket()
      expect(seen.at(-1)?.state).toBe('closed')
      expect(client.liveStatus.state).toBe('closed')
    })

    it('reports closed when reconnection is disabled and the socket drops', async () => {
      const client = await connected({ managerOptions: { reconnection: false } })
      const seen = record(client)
      drop(latest(), 'transport close')
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(seen.at(-1)).toEqual({
        state: 'closed',
        rooms: [],
        reason: 'transport close'
      })
    })

    it('stops reporting once the subscription is dropped', async () => {
      const client = await connected()
      const seen: string[] = []
      const stop = client.onLiveStatus(status => seen.push(status.state))
      expect(seen).toEqual(['live'])
      stop()
      await client.disconnectWebSocket()
      expect(seen).toEqual(['live'])
    })

    it('delivers to the other subscribers when one throws', async () => {
      const client = await connected()
      client.onLiveStatus(() => {
        throw new Error('status subscriber blew up')
      })
      const after = jest.fn()
      client.onLiveStatus(after)
      after.mockClear()

      await client.disconnectWebSocket()
      expect(after).toHaveBeenCalledWith(expect.objectContaining({ state: 'closed' }))
    })
  })

  /** Each room's subscribers get their own messages and nobody else's. */
  it('keeps two rooms apart on one socket', async () => {
    const client = await connected()
    const inbox = jest.fn()
    const other = jest.fn()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: inbox })
    await client.listenForLiveMessages({ messageBox: 'other_inbox', onMessage: other })
    const socket = latest()

    fireOn(socket, `sendMessage-${ROOM}`, { sender: IDENTITY, messageId: 'm1', body: 'a' })
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(inbox).toHaveBeenCalledTimes(1)
    expect(other).not.toHaveBeenCalled()
  })

  /** A replaced socket reports room answers and messages too; none may land. */
  it('ignores room traffic from a replaced socket', async () => {
    const client = await connected()
    const onMessage = jest.fn()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage })
    const orphan = latest()

    authenticateSoon()
    drop(orphan, 'io server disconnect')
    await new Promise(resolve => setTimeout(resolve, 50))
    const live = latest()
    expect(live).not.toBe(orphan)

    fireOn(orphan, 'joinFailed', { roomId: ROOM, code: 'ERR_WEBSOCKET_ROOM_NOT_OWNED' })
    fireOn(orphan, 'joinedRoom', { roomId: `${IDENTITY}-somewhere_else` })
    fireOn(orphan, `sendMessage-${ROOM}`, { sender: IDENTITY, messageId: 'm1', body: 'a' })
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(onMessage).not.toHaveBeenCalled()
    expect(client.getJoinedRooms().has(ROOM)).toBe(true)
  })

  /** The identity key is needed before a socket is worth building. */
  it('refuses to connect without an identity key', async () => {
    const client = new MessageBoxClient({
      walletClient: new WalletClient(),
      host: 'https://message-box-us-1.bsvb.tech'
    })
    await client.init()
    ;(client as unknown as { myIdentityKey?: string }).myIdentityKey = undefined
    jest
      .spyOn(client as unknown as { getIdentityKey: () => Promise<string> }, 'getIdentityKey')
      .mockResolvedValue('')

    await expect(client.initializeConnection()).rejects.toThrow(/Identity key is missing/)
    expect(sockets).toHaveLength(0)
  })

  /** Two pins for one origin cannot both be right, so neither is used. */
  it('refuses a socket whose pinned identity conflicts with the shared one', async () => {
    const other = '03a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
    const client = new MessageBoxClient({
      walletClient: new WalletClient(),
      host: 'https://message-box-us-1.bsvb.tech',
      serverIdentityKeysByHost: { 'https://message-box-us-1.bsvb.tech': other },
      socketOptions: {
        expectedServerIdentityKey:
          '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'
      } as never
    })
    await client.init()

    await expect(client.initializeConnection()).rejects.toThrow(/Conflicting/)
    expect(sockets).toHaveLength(0)
  })

  /** A reconnect cannot authenticate with an identity the client has lost. */
  it('does not authenticate a reconnect without an identity key', async () => {
    const client = await connected()
    const socket = latest()
    drop(socket)
    socket.emit.mockClear()
    ;(client as unknown as { myIdentityKey?: string }).myIdentityKey = undefined

    socket.connected = true
    fireOn(socket, 'connect')

    expect(socket.emit).not.toHaveBeenCalledWith('authenticated', expect.anything())
  })

  /** Socket.IO got it back on its own; nothing needs rebuilding. */
  it('reuses a socket that reconnects after its wait timed out', async () => {
    const client = await connected()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
    const socket = latest()
    jest.useFakeTimers()

    drop(socket)
    const timedOut = expect(client.initializeConnection()).rejects.toThrow(/timed out/)
    await jest.advanceTimersByTimeAsync(5_000)
    await timedOut

    socket.emit.mockClear()
    reconnect(socket)
    await client.joinRoom(BOX)

    expect(sockets).toHaveLength(1)
    expect(client.testSocket).toBe(socket)
    expect(joinRoomEmits(socket).map(call => call[1])).toEqual([ROOM])
  })

  /**
   * A live send that cannot get a socket is delivered over HTTP, as one that
   * finds the socket down already is.
   */
  describe('a live send whose socket cannot be established', () => {
    const live = {
      recipient: IDENTITY,
      messageBox: BOX,
      body: 'hello',
      messageId: 'live-1',
      skipEncryption: true
    }
    const httpFallback = { ...live, checkPermissions: false, maximumPayment: undefined }

    it('never uses a connected socket for a different explicitly selected relay', async () => {
      const client = await connected()
      const send = jest
        .spyOn(client, 'sendMessage')
        .mockResolvedValue({ status: 'success', messageId: 'live-1' })
      await client.sendLiveMessage(live, 'https://other.example')
      expect(send).toHaveBeenCalledWith(httpFallback, 'https://other.example')
      expect(joinRoomEmits(latest())).toHaveLength(0)
    })

    it.each(['another relay', 'another socket on the same relay', 'a pending reconnect'])(
      'keeps the original relay and generated ID when encoding overlaps %s',
      async change => {
        const wallet = new WalletClient()
        const client = await connected(undefined, wallet)
        const messageId = '01'.repeat(32)
        const send = jest.spyOn(client, 'sendMessage').mockResolvedValue({
          status: 'success',
          messageId
        })
        const encrypt = jest.spyOn(wallet, 'encrypt').mockImplementationOnce(async () => {
          if (change === 'a pending reconnect') {
            drop(latest())
            latest().connected = true
            fire('connect')
          } else {
            await client.disconnectWebSocket()
            const nextHost = change === 'another relay' ? 'https://other.example' : HOST
            const connecting = client.initializeConnection(nextHost)
            fire('authenticationSuccess')
            await connecting
          }
          return { ciphertext: [1, 2, 3] }
        })

        const sending = client.sendLiveMessage(
          { recipient: IDENTITY, messageBox: BOX, body: live.body },
          change === 'another relay' ? `${HOST}/` : undefined
        )
        await expect(sending).resolves.toMatchObject({ status: 'success', messageId })
        expect(encrypt).toHaveBeenCalledTimes(1)
        for (const socket of sockets) {
          expect(socket.emit).not.toHaveBeenCalledWith('sendMessage', expect.anything())
          expect(socket.handlers[`sendMessageAck-${ROOM}`]).toBeUndefined()
        }
        expect(send).toHaveBeenCalledTimes(1)
        expect(send).toHaveBeenCalledWith(
          { ...httpFallback, messageId, skipEncryption: false },
          HOST
        )
      }
    )

    /** A server restart: the transport drops, the socket reconnects, the server closes it. */
    it('falls back to HTTP when the server closes the socket it is waiting on', async () => {
      const client = await connected()
      const socket = latest()
      const sendMessage = jest.spyOn(client, 'sendMessage')

      drop(socket)
      const sending = client.sendLiveMessage(live)
      await new Promise(resolve => setTimeout(resolve, 20))
      socket.connected = true
      fireOn(socket, 'connect')
      drop(socket, 'io server disconnect')

      await expect(sending).resolves.toMatchObject({ status: 'success' })
      expect(sendMessage).toHaveBeenCalledTimes(1)
      expect(sendMessage).toHaveBeenCalledWith(httpFallback, undefined)
      await client.disconnectWebSocket()
    })

    it('keeps the connection override when authentication times out', async () => {
      const client = await connected()
      await client.disconnectWebSocket()
      const connecting = client.initializeConnection('https://override.example')
      authenticateSoon()
      await connecting
      const sendMessage = jest.spyOn(client, 'sendMessage')
      jest.useFakeTimers()

      drop(latest())

      const sending = client.sendLiveMessage(live)
      await jest.advanceTimersByTimeAsync(5_000)
      await expect(sending).resolves.toMatchObject({ status: 'success' })
      expect(sendMessage).toHaveBeenCalledTimes(1)
      expect(sendMessage).toHaveBeenCalledWith(httpFallback, 'https://override.example')
    })

    it('still rejects a message it could never send', async () => {
      const client = await connected()
      const sendMessage = jest.spyOn(client, 'sendMessage')
      drop(latest())

      await expect(client.sendLiveMessage({ ...live, recipient: '' })).rejects.toThrow(
        /Recipient identity key is required/
      )
      await expect(client.sendLiveMessage({ ...live, messageBox: 'bad\u0000box' })).rejects.toThrow(
        /Message box/
      )
      expect(sendMessage).not.toHaveBeenCalled()
      await client.disconnectWebSocket()
    })

    /** A conflicting pin is a misconfiguration; HTTP would only hide it. */
    it('rejects when the socket identity pins conflict', async () => {
      const client = new MessageBoxClient({
        walletClient: new WalletClient(),
        host: 'https://message-box-us-1.bsvb.tech',
        serverIdentityKeysByHost: {
          'https://message-box-us-1.bsvb.tech':
            '03a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
        },
        socketOptions: {
          expectedServerIdentityKey:
            '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'
        } as never
      })
      await client.init()
      const sendMessage = jest.spyOn(client, 'sendMessage')

      await expect(client.sendLiveMessage(live)).rejects.toThrow(
        /Conflicting Message Box WebSocket identity pin/
      )
      expect(sendMessage).not.toHaveBeenCalled()
      expect(sockets).toHaveLength(0)
    })
  })

  /** A refused room is not live, so the status must stop naming it. */
  it('drops a refused room from the reported live status', async () => {
    const client = await connected()
    await client.listenForLiveMessages({ messageBox: BOX, onMessage: () => {} })
    expect(client.liveStatus.rooms).toEqual([ROOM])

    fire('joinFailed', { roomId: ROOM, code: 'ERR_WEBSOCKET_ROOM_LIMIT' })

    expect(client.liveStatus).toEqual({ state: 'live', rooms: [] })
    expect(client.liveStatus.rooms).toEqual([...client.getJoinedRooms()])
  })

  /**
   * The server's authsocket transport drops a socket with more than 32 signed
   * messages in flight. A client on 100 boxes used to emit every join at once
   * after each authentication, so it was dropped, rebuilt, and dropped again.
   */
  describe('joins paced against the server in-flight limit', () => {
    /** The client's cap; the server's is 32. */
    const JOINS_IN_FLIGHT = 16
    const BOXES = Array.from({ length: 100 }, (_, index) => `box_${index}`)
    const roomOf = (box: string): string => `${IDENTITY}-${box}`
    const emitted = (socket: MockSocket): string[] =>
      joinRoomEmits(socket).map(call => call[1] as string)

    const onHundredBoxes = async (): Promise<InstanceType<typeof MessageBoxClient>> => {
      const client = await connected()
      for (const box of BOXES) await client.joinRoom(box)
      return client
    }

    it('never has more joins awaiting an answer than the cap', async () => {
      const client = await onHundredBoxes()

      expect(emitted(latest())).toHaveLength(JOINS_IN_FLIGHT)
      // The record stays optimistic: every requested room is claimed at once.
      expect(client.getJoinedRooms().size).toBe(BOXES.length)
      await client.disconnectWebSocket()
    })

    it('sends the rest as the server answers', async () => {
      const client = await onHundredBoxes()
      const socket = latest()

      let answered = 0
      while (answered < emitted(socket).length) {
        fireOn(socket, 'joinedRoom', { roomId: emitted(socket)[answered] })
        answered += 1
        expect(emitted(socket).length - answered).toBeLessThanOrEqual(JOINS_IN_FLIGHT)
      }

      expect(emitted(socket)).toEqual(BOXES.map(roomOf))
      await client.disconnectWebSocket()
    })

    /** A leave sent after the join undoes it, so joining again must ask again. */
    it('sends a join again after leaving while the first was in flight', async () => {
      const client = await connected()
      const socket = latest()
      await client.joinRoom(BOX)
      await client.leaveRoom(BOX)
      await client.joinRoom(BOX)

      const order = socket.emit.mock.calls
        .filter(call => call[0] === 'joinRoom' || call[0] === 'leaveRoom')
        .map(call => call[0])
      expect(order).toEqual(['joinRoom', 'leaveRoom', 'joinRoom'])
      await client.disconnectWebSocket()
    })

    it('frees the slot of a refused join', async () => {
      const client = await onHundredBoxes()
      const socket = latest()

      fireOn(socket, 'joinFailed', { roomId: emitted(socket)[0], code: 'ERR_WEBSOCKET_ROOM_LIMIT' })

      expect(emitted(socket)).toHaveLength(JOINS_IN_FLIGHT + 1)
      await client.disconnectWebSocket()
    })

    /** An older server may never answer; its joins must still all go out. */
    it('frees the slot of a join nobody answers', async () => {
      const client = await connected()
      jest.useFakeTimers()
      for (const box of BOXES) await client.joinRoom(box)
      const socket = latest()
      expect(emitted(socket)).toHaveLength(JOINS_IN_FLIGHT)

      jest.advanceTimersByTime(5_000)
      expect(emitted(socket)).toHaveLength(2 * JOINS_IN_FLIGHT)

      jest.advanceTimersByTime(60_000)
      expect(emitted(socket)).toEqual(BOXES.map(roomOf))
      await client.disconnectWebSocket()
    })

    it('starts over, paced, on a reconnected socket', async () => {
      const client = await onHundredBoxes()
      const socket = latest()

      drop(socket)
      expect(client.getJoinedRooms().size).toBe(0)
      socket.emit.mockClear()
      reconnect(socket)

      // The old connection's joins died with it and hold no slot.
      expect(emitted(socket)).toHaveLength(JOINS_IN_FLIGHT)
      expect(client.getJoinedRooms().size).toBe(BOXES.length)
      for (const room of emitted(socket)) fireOn(socket, 'joinedRoom', { roomId: room })
      expect(emitted(socket)).toHaveLength(2 * JOINS_IN_FLIGHT)
      await client.disconnectWebSocket()
    })

    it('does not send a queued join for a room left meanwhile', async () => {
      const client = await onHundredBoxes()
      const socket = latest()

      await client.leaveRoom(BOXES[JOINS_IN_FLIGHT])
      fireOn(socket, 'joinedRoom', { roomId: emitted(socket)[0] })

      expect(emitted(socket)).not.toContain(roomOf(BOXES[JOINS_IN_FLIGHT]))
      expect(emitted(socket)).toContain(roomOf(BOXES[JOINS_IN_FLIGHT + 1]))
      await client.disconnectWebSocket()
    })
  })
})
