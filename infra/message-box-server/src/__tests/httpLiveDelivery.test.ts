import { createHash } from 'node:crypto'
import { up as addDeliveryNonce } from '../migrations/2026-12-30-001-delivery-nonce.js'
import { createServer, type Server as HttpServer } from 'node:http'
import express from 'express'
import request from 'supertest'
import { MessageBoxClient } from '@bsv/message-box-client'
import {
  Beef,
  P2PKH,
  PrivateKey,
  ProtoWallet,
  PublicKey,
  Transaction,
  type WalletInterface
} from '@bsv/sdk'
import knexFactory, { type Knex } from 'knex'
import { KnexPaymentReplayStore } from '../security/KnexPaymentReplayStore.js'
import {
  attachMessageBoxWebSockets,
  closeMessageBoxWebSockets,
  createMessageBoxContext,
  registerMessageBoxPostAuthRoutes
} from '../compose.js'

const BOX = 'live_http_box'
const EVENT_TIMEOUT_MS = 10_000
const QUIET_MS = 500

async function createSchema(database: Knex): Promise<void> {
  await database.schema.createTable('messageBox', table => {
    table.increments('messageBoxId').primary()
    table.timestamps(true, true)
    table.string('type').notNullable()
    table.string('identityKey').notNullable()
    table.unique(['type', 'identityKey'])
  })
  await database.schema.createTable('messages', table => {
    table.string('messageId').primary()
    table.timestamps(true, true)
    table.integer('messageBoxId').notNullable()
    table.string('sender').notNullable()
    table.string('recipient').notNullable()
    table.text('body').notNullable()
    table.timestamp('expires_at').nullable()
  })
  await addDeliveryNonce(database)
  await database.schema.createTable('message_permissions', table => {
    table.increments('id').primary()
    table.string('recipient').notNullable()
    table.string('sender').nullable()
    table.string('sender_scope').notNullable().defaultTo('')
    table.string('message_box').notNullable()
    table.integer('recipient_fee').notNullable()
    table.unique(['recipient', 'message_box', 'sender_scope'])
  })
  await database.schema.createTable('server_fees', table => {
    table.increments('id').primary()
    table.string('message_box').notNullable().unique()
    table.integer('delivery_fee').notNullable()
  })
  await database.schema.createTable('message_resource_locks', table => {
    table.string('identity_key').primary()
    table.timestamp('updated_at').notNullable()
  })
  await database.schema.createTable('payment_replays', table => {
    table.string('transaction_id', 64).primary()
    table.timestamp('created_at').notNullable()
    table.timestamp('expires_at').nullable()
  })
  await database.schema.createTable('message_payment_intents', table => {
    table.string('transaction_id', 64).primary()
    table.string('request_digest', 64).notNullable()
    table.string('status', 32).notNullable()
    table.string('attempt_token', 64).notNullable()
    table.timestamp('created_at').notNullable()
    table.timestamp('updated_at').notNullable()
  })
}

/** A BRC-29 output locked to `recipient`, the shape a recipient fee is paid in. */
async function recipientPayment(recipient: string): Promise<Record<string, unknown>> {
  const derivationPrefix = 'cHJlZml4'
  const derivationSuffix = 'c3VmZml4'
  const anyone = new ProtoWallet('anyone')
  const { publicKey } = await anyone.getPublicKey({
    protocolID: [2, '3241645161d8'],
    keyID: `${derivationPrefix} ${derivationSuffix}`,
    counterparty: recipient
  })
  const transaction = new Transaction()
  transaction.addOutput({
    satoshis: 1,
    lockingScript: new P2PKH().lock(PublicKey.fromString(publicKey).toAddress())
  })
  const beef = new Beef()
  beef.mergeTransaction(transaction)
  return {
    tx: beef.toBinaryAtomic(transaction.id('hex')),
    outputs: [
      {
        outputIndex: 0,
        protocol: 'wallet payment',
        paymentRemittance: {
          derivationPrefix,
          derivationSuffix,
          senderIdentityKey: (await anyone.getPublicKey({ identityKey: true })).publicKey
        }
      }
    ],
    description: 'Recipient payment'
  }
}

function serverWallet(): WalletInterface {
  return Object.assign(new ProtoWallet(new PrivateKey(900)), {
    internalizeAction: async () => ({ accepted: true })
  }) as unknown as WalletInterface
}

function buildApp(ctx: ReturnType<typeof createMessageBoxContext>, senderKey: string) {
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    ;(req as typeof req & { auth: { identityKey: string } }).auth = { identityKey: senderKey }
    next()
  })
  registerMessageBoxPostAuthRoutes(app, ctx)
  return app
}

describe('HTTP sendMessage live delivery', () => {
  jest.setTimeout(45_000)

  let database: Knex
  let httpServer: HttpServer | undefined
  let client: MessageBoxClient | undefined

  const recipientWallet = new ProtoWallet(new PrivateKey(201))
  const senderKey = new PrivateKey(202).toPublicKey().toString()

  beforeAll(() => {
    process.env.MESSAGE_BOX_MONETIZATION_ENABLED = 'false'
  })

  beforeEach(async () => {
    database = knexFactory({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
      pool: { min: 1, max: 1 }
    })
    await createSchema(database)
  })

  afterEach(async () => {
    try {
      await client?.disconnectWebSocket()
    } catch {
      // Server may already have closed the socket.
    }
    client = undefined
    if (httpServer?.listening === true) {
      await new Promise<void>(resolve => httpServer?.close(() => resolve()))
    }
    httpServer = undefined
    await database.destroy()
  })

  afterAll(() => {
    delete process.env.MESSAGE_BOX_MONETIZATION_ENABLED
  })

  type Push = { sender: string; messageId: string; body: string }

  function newContext(enableWebSockets: boolean) {
    return createMessageBoxContext({
      knex: database,
      wallet: serverWallet(),
      enableWebSockets,
      enableSwagger: false
    })
  }

  async function listen(server: HttpServer): Promise<string> {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address == null || typeof address === 'string') throw new Error('Missing test server port')
    return `http://127.0.0.1:${address.port}`
  }

  async function joinRecipient(
    host: string,
    pushes: Push[],
    wallet: ProtoWallet = recipientWallet
  ): Promise<string> {
    const recipientKey = (await wallet.getPublicKey({ identityKey: true })).publicKey
    client = new MessageBoxClient({ host, walletClient: wallet as WalletInterface })
    await client.initializeConnection()
    const roomId = `${recipientKey}-${BOX}`
    const joined = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('joinedRoom timeout')), EVENT_TIMEOUT_MS)
      client?.testSocket?.on('joinedRoom', (data: { roomId: string }) => {
        if (data.roomId !== roomId) return
        clearTimeout(timer)
        resolve()
      })
    })
    await client.listenForLiveMessages({
      messageBox: BOX,
      onMessage: message => {
        pushes.push({
          sender: message.sender,
          messageId: message.messageId,
          body: typeof message.body === 'string' ? message.body : JSON.stringify(message.body)
        })
      }
    })
    await joined
    return recipientKey
  }

  /** Wait for the first push, then a quiet period so a duplicate emit is seen. */
  async function settle(pushes: Push[]): Promise<void> {
    const deadline = Date.now() + EVENT_TIMEOUT_MS
    while (pushes.length === 0 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    await new Promise(resolve => setTimeout(resolve, QUIET_MS))
  }

  describe('conditional acknowledgement after HTTP delivery', () => {
    const recipient = new PrivateKey(203).toPublicKey().toString()
    const messageId = 'delivery-id'
    const legacyAck = { messageIds: [messageId] }
    const listing = { messageBox: BOX, includeAckRevision: true, messageId }

    function relay(db: Knex) {
      const ctx = createMessageBoxContext({
        knex: db,
        wallet: serverWallet(),
        enableWebSockets: false
      })
      const sender = request(buildApp(ctx, senderKey))
      const receiver = request(buildApp(ctx, recipient))
      return {
        send: (body: string) =>
          sender.post('/sendMessage').send({
            message: { recipient, messageBox: BOX, messageId, body }
          }),
        list: (body: object) => receiver.post('/listMessages').send(body),
        ack: (body: object) => receiver.post('/acknowledgeMessage').send(body),
        otherAck: (body: object) => sender.post('/acknowledgeMessage').send(body)
      }
    }

    it('protects a replacement after another device acknowledged the original', async () => {
      const host = relay(database)
      await host.send('first').expect(200)
      expect((await host.send('second')).status).not.toBe(200)
      const original = (await host.list(listing).expect(200)).body.messages[0]
      const legacy = (await host.list({ messageBox: BOX }).expect(200)).body.messages[0]
      expect(legacy).not.toHaveProperty('ackRevision')
      expect(legacy.body).toBe(JSON.stringify({ message: 'first' }))
      await host.ack(legacyAck).expect(200)
      await host.send('second').expect(200)
      expect(original.ackRevision).toMatch(/^[0-9a-f]{64}$/)

      const stale = { expectedMessage: { messageId, ackRevision: original.ackRevision } }
      const conflict = await host.ack(stale).expect(409)
      expect(conflict.body.code).toBe('ERR_MESSAGE_CHANGED')
      const current = (await host.list(listing).expect(200)).body.messages[0]
      expect(current.body).toBe(JSON.stringify({ message: 'second' }))
      expect(current.ackRevision).not.toEqual(original.ackRevision)
      const ack = { expectedMessage: { messageId, ackRevision: current.ackRevision } }
      await host.otherAck(ack).expect(409)
      await host.ack(ack).expect(200, { status: 'success' })
      await host.ack(ack).expect(409)
      expect((await host.list(listing)).body.messages).toEqual([])
    })

    it('rejects a stale acknowledgement after a byte-identical reinsertion in the same clock tick', async () => {
      const host = relay(database)
      const fixed = { created_at: new Date(1234567890000), updated_at: new Date(1234567890000) }
      const insert = async () => {
        await host.send('same').expect(200)
        await database('messages').where({ messageId }).update(fixed)
        return (await host.list(listing).expect(200)).body.messages[0]
      }

      const first = await insert()
      await host.ack(legacyAck).expect(200)
      const second = await insert()
      const stale = { expectedMessage: { messageId, ackRevision: first.ackRevision } }
      await host.ack(stale).expect(409)
      expect(second.ackRevision).not.toBe(first.ackRevision)
      expect(second).toEqual({ ...first, ackRevision: second.ackRevision })
      expect((await host.list(listing)).body.messages).toEqual([second])
      await host
        .ack({ expectedMessage: { messageId, ackRevision: second.ackRevision } })
        .expect(200)
    })

    it('binds legacy deliveries once and refuses a prior fingerprint or an unbound replacement', async () => {
      const host = relay(database)
      await host.send('legacy').expect(200)
      const row = await database('messages').where({ messageId }).first()
      const { delivery_nonce, ...legacy } = row
      expect(delivery_nonce).toMatch(/^[0-9a-f]{64}$/)
      const old = createHash('sha256')
        .update(
          JSON.stringify([
            'message-box-ack-v1',
            recipient,
            row.messageBoxId,
            messageId,
            row.sender,
            row.body,
            row.created_at,
            row.updated_at
          ])
        )
        .digest('hex')
      const stale = { expectedMessage: { messageId, ackRevision: old } }
      await host.ack(stale).expect(409)

      // Simulate a mixed deployment. A pre-upgrade writer inserts no nonce.
      await host.ack(legacyAck).expect(200)
      await database('messages').insert(legacy)
      await host.ack(stale).expect(409)
      const plain = (await host.list({ messageBox: BOX }).expect(200)).body.messages[0]
      expect(plain).not.toHaveProperty('delivery_nonce')
      expect(plain).not.toHaveProperty('ackRevision')
      expect((await database('messages').first()).delivery_nonce).toBeNull()

      const [a, b] = await Promise.all([
        host.list(listing).expect(200),
        host.list(listing).expect(200)
      ])
      const bound = a.body.messages[0]
      expect(bound).toEqual({ ...plain, ackRevision: expect.stringMatching(/^[0-9a-f]{64}$/) })
      expect(b.body.messages).toEqual([bound])
      await host.ack(stale).expect(409)
      await host.ack(legacyAck).expect(200)
      await database('messages').insert(legacy)
      const prior = { expectedMessage: { messageId, ackRevision: bound.ackRevision } }
      await host.ack(prior).expect(409)
      const current = (await host.list(listing).expect(200)).body.messages[0]
      expect(current.ackRevision).not.toBe(bound.ackRevision)
      await host.ack(prior).expect(409)
      await host
        .ack({ expectedMessage: { messageId, ackRevision: current.ackRevision } })
        .expect(200)
    })

    it('keeps independent relay deliveries with the same id distinct', async () => {
      const other = knexFactory({
        client: 'better-sqlite3',
        connection: { filename: ':memory:' },
        useNullAsDefault: true
      })
      try {
        await createSchema(other)
        const a = relay(database)
        const b = relay(other)
        await a.send('message a').expect(200)
        await b.send('message b').expect(200)
        const { ackRevision } = (await a.list(listing).expect(200)).body.messages[0]
        const ack = { expectedMessage: { messageId, ackRevision } }
        await b.ack(ack).expect(409)
        await a.ack(ack).expect(200)
        expect((await b.list(listing)).body.messages[0].body).toBe(
          JSON.stringify({ message: 'message b' })
        )
      } finally {
        await other.destroy()
      }
    })

    it('binds the stored sender and box, even for a matching ID and body', async () => {
      const host = relay(database)
      await host.send('unchanged').expect(200)
      const { ackRevision } = (await host.list(listing).expect(200)).body.messages[0]
      const ack = { expectedMessage: { messageId, ackRevision } }
      await database('messages').where({ messageId }).update({ sender: recipient })
      await host.ack(ack).expect(409)
      await database('messages').where({ messageId }).update({ sender: senderKey, messageBoxId: 2 })
      await host.ack(ack).expect(409)
      expect(await database('messages').where({ messageId }).first()).toBeDefined()
    })

    it('includes revisions in the response budget only when requested', async () => {
      const host = relay(database)
      await host.send('budget').expect(200)
      const body = { messageBox: BOX }
      const [message] = (await host.list(body).expect(200)).body.messages
      const original = process.env.MESSAGE_BOX_LIST_MAX_RESPONSE_BYTES
      try {
        process.env.MESSAGE_BOX_LIST_MAX_RESPONSE_BYTES = String(
          257 + Buffer.byteLength(JSON.stringify(message))
        )
        const legacy = await host.list({ ...body, includeAckRevision: false }).expect(200)
        expect(legacy.body.messages).toEqual([message])
        const limited = await host.list(listing).expect(413)
        expect(limited.body.code).toBe('ERR_MESSAGE_RESPONSE_TOO_LARGE')
      } finally {
        if (original === undefined) delete process.env.MESSAGE_BOX_LIST_MAX_RESPONSE_BYTES
        else process.env.MESSAGE_BOX_LIST_MAX_RESPONSE_BYTES = original
      }
    })

    it('never treats an invalid or mixed conditional request as an id-only acknowledgement', async () => {
      const host = relay(database)
      await host.send('preserve').expect(200)
      await host.list({ ...listing, includeAckRevision: 'yes' }).expect(400)
      const { ackRevision } = (await host.list(listing).expect(200)).body.messages[0]
      for (const expectedMessage of [
        null,
        {},
        { messageId },
        { messageId, ackRevision: 'bogus' },
        { messageId: ' ', ackRevision }
      ]) {
        await host.ack({ expectedMessage }).expect(400)
      }
      await host.ack({ ...legacyAck, expectedMessage: { messageId, ackRevision } }).expect(400)
      await host.ack({ ...legacyAck, expectedMessage: null }).expect(400)
      expect((await host.list(listing)).body.messages[0].body).toBe(
        JSON.stringify({ message: 'preserve' })
      )
    })
  })

  it('pushes an HTTP-stored message exactly once to a joined recipient', async () => {
    const ctx = newContext(true)
    const app = buildApp(ctx, senderKey)
    httpServer = createServer(app)
    const io = attachMessageBoxWebSockets(httpServer, ctx)
    const pushes: Push[] = []
    const recipientKey = await joinRecipient(await listen(httpServer), pushes)

    const response = await request(app)
      .post('/sendMessage')
      .send({ message: { recipient: recipientKey, messageBox: BOX, messageId: 'm-1', body: 'hi' } })
    expect(response.status).toBe(200)
    expect(response.body.status).toBe('success')

    await settle(pushes)
    expect(pushes).toEqual([{ sender: senderKey, messageId: 'm-1', body: 'hi' }])
    await closeMessageBoxWebSockets(io)
  })

  it('does not push a send the route rejected', async () => {
    const ctx = newContext(true)
    const app = buildApp(ctx, senderKey)
    httpServer = createServer(app)
    const io = attachMessageBoxWebSockets(httpServer, ctx)
    const pushes: Push[] = []
    const recipientKey = await joinRecipient(await listen(httpServer), pushes)

    const send = async () =>
      await request(app)
        .post('/sendMessage')
        .send({
          message: { recipient: recipientKey, messageBox: BOX, messageId: 'm-dup', body: 'hi' }
        })
    expect((await send()).status).toBe(200)
    await settle(pushes)

    const duplicate = await send()
    expect(duplicate.status).not.toBe(200)
    expect(duplicate.body.status).toBe('error')

    // Only the stored send is announced; the refusal stored nothing to announce.
    await new Promise(resolve => setTimeout(resolve, QUIET_MS))
    expect(pushes).toHaveLength(1)
    await closeMessageBoxWebSockets(io)
  })

  it('does not push an HTTP-stored message that carries a recipient payment', async () => {
    // The push carries the request body, which has no payment in it, and the
    // live handler never internalizes one. A consumer that acknowledges on the
    // push would delete the stored row before the recipient's wallet ever saw
    // the output, so the sender pays and the recipient receives nothing.
    const ctx = createMessageBoxContext({
      knex: database,
      wallet: serverWallet(),
      enableWebSockets: true,
      enableSwagger: false,
      paymentReplayStore: new KnexPaymentReplayStore(database, 1),
      paymentTransactionVerifier: async () => true
    })
    const app = buildApp(ctx, senderKey)
    httpServer = createServer(app)
    const io = attachMessageBoxWebSockets(httpServer, ctx)
    const pushes: Push[] = []
    const recipientKey = await joinRecipient(await listen(httpServer), pushes)
    await database('message_permissions').insert({
      recipient: recipientKey,
      sender: null,
      sender_scope: '',
      message_box: BOX,
      recipient_fee: 1
    })

    const response = await request(app)
      .post('/sendMessage')
      .send({
        message: { recipient: recipientKey, messageBox: BOX, messageId: 'm-paid', body: 'hi' },
        payment: await recipientPayment(recipientKey)
      })
    expect(response.status).toBe(200)
    expect(response.body.status).toBe('success')

    const stored = await database('messages').where({ messageId: 'm-paid' }).first('body')
    expect(JSON.parse(stored.body).payment).toBeDefined()

    await new Promise(resolve => setTimeout(resolve, QUIET_MS))
    expect(pushes).toEqual([])
    await closeMessageBoxWebSockets(io)
  })

  it('pushes a WebSocket-sent message exactly once to a joined recipient', async () => {
    const ctx = newContext(true)
    const app = buildApp(ctx, senderKey)
    httpServer = createServer(app)
    const io = attachMessageBoxWebSockets(httpServer, ctx)
    const host = await listen(httpServer)
    const pushes: Push[] = []
    const recipientKey = await joinRecipient(host, pushes)

    const senderWallet = new ProtoWallet(new PrivateKey(203))
    const sender = new MessageBoxClient({ host, walletClient: senderWallet as WalletInterface })
    await sender.initializeConnection()
    try {
      await sender.sendLiveMessage({
        recipient: recipientKey,
        messageBox: BOX,
        messageId: 'm-ws',
        body: 'hi'
      })
      await settle(pushes)
      const senderIdentity = (await senderWallet.getPublicKey({ identityKey: true })).publicKey
      expect(pushes).toEqual([{ sender: senderIdentity, messageId: 'm-ws', body: 'hi' }])
    } finally {
      await sender.disconnectWebSocket().catch(() => undefined)
    }
    await closeMessageBoxWebSockets(io)
  })

  it('stores and returns 200 but pushes nothing when the route context has WebSockets disabled', async () => {
    const socketCtx = newContext(true)
    httpServer = createServer()
    const io = attachMessageBoxWebSockets(httpServer, socketCtx)
    const pushes: Push[] = []
    const recipientKey = await joinRecipient(await listen(httpServer), pushes)

    const disabledCtx = newContext(false)
    expect(attachMessageBoxWebSockets(createServer(), disabledCtx)).toBeNull()
    const app = buildApp(disabledCtx, senderKey)
    const response = await request(app)
      .post('/sendMessage')
      .send({ message: { recipient: recipientKey, messageBox: BOX, messageId: 'm-2', body: 'hi' } })
    expect(response.status).toBe(200)
    expect(response.body.status).toBe('success')

    await new Promise(resolve => setTimeout(resolve, QUIET_MS))
    expect(pushes).toEqual([])
    expect(await database('messages').where({ messageId: 'm-2' })).toHaveLength(1)
    await closeMessageBoxWebSockets(io)
  })

  it('names the room on a refused join', async () => {
    const ctx = newContext(true)
    httpServer = createServer(buildApp(ctx, senderKey))
    const io = attachMessageBoxWebSockets(httpServer, ctx)
    await joinRecipient(await listen(httpServer), [])

    const foreign = `${senderKey}-${BOX}`
    const refused = new Promise<{ roomId?: string; code?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('joinFailed timeout')), EVENT_TIMEOUT_MS)
      client?.testSocket?.on('joinFailed', (data: { roomId?: string; code?: string }) => {
        clearTimeout(timer)
        resolve(data)
      })
    })
    client?.testSocket?.emit('joinRoom', foreign)

    // Without the room a client with several joins in flight cannot tell which
    // of them was refused.
    await expect(refused).resolves.toEqual({
      roomId: foreign,
      reason: 'Room is not owned by authenticated identity',
      code: 'ERR_WEBSOCKET_ROOM_NOT_OWNED'
    })
    await closeMessageBoxWebSockets(io)
  })

  it('pushes an HTTP-stored message to every joined recipient', async () => {
    const ctx = newContext(true)
    const app = buildApp(ctx, senderKey)
    httpServer = createServer(app)
    const io = attachMessageBoxWebSockets(httpServer, ctx)
    const host = await listen(httpServer)
    const pushes: Push[] = []
    const first = await joinRecipient(host, pushes)
    const firstClient = client
    const secondPushes: Push[] = []
    const second = await joinRecipient(host, secondPushes, new ProtoWallet(new PrivateKey(204)))

    const response = await request(app)
      .post('/sendMessage')
      .send({
        message: {
          recipients: [first, second],
          messageBox: BOX,
          messageId: ['m-fan-1', 'm-fan-2'],
          body: 'hi'
        }
      })
    expect(response.status).toBe(200)

    await settle(pushes)
    await settle(secondPushes)
    expect(pushes.map(push => push.messageId)).toEqual(['m-fan-1'])
    expect(secondPushes.map(push => push.messageId)).toEqual(['m-fan-2'])
    await firstClient?.disconnectWebSocket()
    await closeMessageBoxWebSockets(io)
  })

  it('rejects a second attach on one context', async () => {
    const ctx = newContext(true)
    httpServer = createServer()
    const io = attachMessageBoxWebSockets(httpServer, ctx)
    expect(() => attachMessageBoxWebSockets(createServer(), ctx)).toThrow(/one attach/)
    await closeMessageBoxWebSockets(io)
  })

  it('refuses to mount the send route without a liveDelivery handle', () => {
    const ctx = { ...newContext(true), liveDelivery: undefined }
    expect(() => registerMessageBoxPostAuthRoutes(express(), ctx as never)).toThrow(/liveDelivery/)
  })
})
