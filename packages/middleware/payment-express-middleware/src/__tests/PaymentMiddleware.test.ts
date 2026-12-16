import { Beef, P2PKH, PrivateKey, Script, Transaction, Utils, type WalletInterface } from '@bsv/sdk'
import {
  InMemoryPaymentReplayStore,
  createPaymentLookup,
  createPaymentMiddleware
} from '../index.js'
import type { PaymentLogger, PaymentReplayStore, PaymentRequest } from '../types.js'

const IDENTITY_KEY = new PrivateKey(1).toPublicKey().toString()
const DERIVATION_PREFIX = Utils.toBase64(Array.from({ length: 48 }, () => 1))
const DERIVATION_SUFFIX = Utils.toBase64(Array.from({ length: 48 }, () => 2))

interface TestResponse {
  statusCode: number
  headers: Record<string, string>
  body?: Record<string, unknown>
  status: jest.Mock
  set: jest.Mock
  json: jest.Mock
}

function makeWallet(
  overrides: Partial<WalletInterface> & Record<string, unknown> = {}
): WalletInterface {
  return {
    createHmac: jest.fn().mockResolvedValue({
      hmac: Array.from({ length: 32 }, () => 3)
    }),
    verifyHmac: jest.fn().mockResolvedValue({ valid: true }),
    internalizeAction: jest.fn().mockResolvedValue({ accepted: true, isMerge: false }),
    ...overrides
  } as unknown as WalletInterface
}

function makeResponse(): TestResponse {
  const response = {
    statusCode: 200,
    headers: {},
    body: undefined,
    status: jest.fn(),
    set: jest.fn(),
    json: jest.fn()
  } as TestResponse
  response.status.mockImplementation((statusCode: number) => {
    response.statusCode = statusCode
    return response
  })
  response.set.mockImplementation((headers: Record<string, string>) => {
    Object.assign(response.headers, headers)
    return response
  })
  response.json.mockImplementation((body: Record<string, unknown>) => {
    response.body = body
    return response
  })
  return response
}

function makeRequest(paymentHeader?: string | string[]): PaymentRequest {
  return {
    auth: { identityKey: IDENTITY_KEY },
    headers: paymentHeader === undefined ? {} : { 'x-bsv-payment': paymentHeader }
  } as unknown as PaymentRequest
}

function makeAtomicPayment(
  satoshis = 100,
  unlockingScriptBytes = 1
): {
  header: string
  transaction: string
  transactionId: string
} {
  const transaction = new Transaction()
  transaction.addInput({
    sourceTXID: '0'.repeat(64),
    sourceOutputIndex: 0xffffffff,
    unlockingScript: Script.fromBinary(Array.from({ length: unlockingScriptBytes }, () => 0)),
    sequence: 0xffffffff
  })
  transaction.addOutput({
    lockingScript: new P2PKH().lock(new PrivateKey(2).toPublicKey().toAddress()),
    satoshis
  })
  const transactionId = transaction.id('hex')
  const beef = new Beef()
  beef.mergeTransaction(transaction)
  const encoded = Utils.toBase64(beef.toBinaryAtomic(transactionId))
  return {
    transaction: encoded,
    transactionId,
    header: JSON.stringify({
      derivationPrefix: DERIVATION_PREFIX,
      derivationSuffix: DERIVATION_SUFFIX,
      transaction: encoded
    })
  }
}

function makeOverinclusiveAtomicPayment(): {
  header: string
  transaction: string
  normalizedTransaction: string
  unrelatedTransactionId: string
} {
  const dependency = new Transaction()
  dependency.addOutput({ lockingScript: Script.fromASM('OP_TRUE'), satoshis: 101 })

  const payment = new Transaction()
  payment.addInput({
    sourceTransaction: dependency,
    sourceOutputIndex: 0,
    unlockingScript: Script.fromASM('OP_TRUE')
  })
  payment.addOutput({ lockingScript: Script.fromASM('OP_TRUE'), satoshis: 100 })

  const unrelated = new Transaction()
  unrelated.addOutput({ lockingScript: Script.fromASM('OP_TRUE'), satoshis: 1_000 })

  const beef = new Beef()
  beef.mergeTransaction(dependency)
  beef.mergeTransaction(payment)
  beef.mergeTransaction(unrelated)
  const transactionId = payment.id('hex')
  const atomicPrefix = beef.toBinaryAtomic(transactionId).slice(0, 36)
  const overinclusive = [...atomicPrefix, ...beef.toBinary()]
  const transaction = Utils.toBase64(overinclusive)
  const normalizedTransaction = Utils.toBase64(beef.toBinaryAtomic(transactionId))
  return {
    transaction,
    normalizedTransaction,
    unrelatedTransactionId: unrelated.id('hex'),
    header: JSON.stringify({
      derivationPrefix: DERIVATION_PREFIX,
      derivationSuffix: DERIVATION_SUFFIX,
      transaction
    })
  }
}

async function invoke(
  options: Parameters<typeof createPaymentMiddleware>[0],
  request: PaymentRequest = makeRequest()
): Promise<{ response: TestResponse; next: jest.Mock }> {
  const response = makeResponse()
  const next = jest.fn()
  await createPaymentMiddleware(options)(request, response as never, next)
  return { response, next }
}

describe('InMemoryPaymentReplayStore', () => {
  it('claims a transaction ID exactly once', () => {
    const store = new InMemoryPaymentReplayStore(1)
    expect(store.claim('txid')).toBe(true)
    expect(store.claim('txid')).toBe(false)
  })

  it('fails closed at capacity and validates its limit', () => {
    expect(() => new InMemoryPaymentReplayStore(0)).toThrow(RangeError)
    const store = new InMemoryPaymentReplayStore(1)
    store.claim('first')
    expect(() => store.claim('second')).toThrow('capacity')
  })
})

describe('createPaymentMiddleware configuration', () => {
  it('validates required options and collaborators', () => {
    expect(() => createPaymentMiddleware(undefined as never)).toThrow(TypeError)
    expect(() =>
      createPaymentMiddleware({
        wallet: makeWallet(),
        calculateRequestPrice: 1 as never
      })
    ).toThrow('must be a function')
    expect(() => createPaymentMiddleware({ wallet: {} as never })).toThrow('valid wallet')
    expect(() =>
      createPaymentMiddleware({
        wallet: makeWallet(),
        replayStore: {} as never
      })
    ).toThrow('replay store')
    expect(() =>
      createPaymentMiddleware({
        wallet: makeWallet(),
        logger: { error: 'not-a-function' } as never
      })
    ).toThrow('logger')
  })

  it.each([undefined, 0, -1, 1.5, 8, Number.MAX_SAFE_INTEGER + 1])(
    'accepts the deprecated header-size option without enforcing it (%s)',
    maxPaymentHeaderBytes => {
      expect(() =>
        createPaymentMiddleware({ wallet: makeWallet(), maxPaymentHeaderBytes })
      ).not.toThrow()
    }
  )
})

describe('createPaymentMiddleware request handling', () => {
  it.each([undefined, 'unknown', 'not-a-public-key'])(
    'fails closed without an authenticated compressed identity key (%s)',
    async identityKey => {
      const request = makeRequest()
      request.auth = identityKey === undefined ? undefined : { identityKey }
      const { response, next } = await invoke({ wallet: makeWallet() }, request)
      expect(response.statusCode).toBe(500)
      expect(response.body?.code).toBe('ERR_SERVER_MISCONFIGURED')
      expect(next).not.toHaveBeenCalled()
    }
  )

  it('allows an explicitly free request and records a zero payment', async () => {
    const request = makeRequest()
    const { response, next } = await invoke(
      {
        wallet: makeWallet(),
        calculateRequestPrice: () => 0
      },
      request
    )
    expect(response.status).not.toHaveBeenCalled()
    expect(request.payment).toEqual({
      satoshisPaid: 0,
      accepted: true,
      tx: '',
      txid: ''
    })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it.each([-1, 1.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid calculated price %s',
    async requestPrice => {
      const logger: PaymentLogger = { error: jest.fn() }
      const { response, next } = await invoke({
        wallet: makeWallet(),
        calculateRequestPrice: () => requestPrice,
        logger
      })
      expect(response.statusCode).toBe(500)
      expect(response.body?.code).toBe('ERR_PAYMENT_INTERNAL')
      expect(logger.error).toHaveBeenCalled()
      expect(next).not.toHaveBeenCalled()
    }
  )

  it('sanitizes pricing failures while retaining opt-in diagnostic logging', async () => {
    const logger: PaymentLogger = { error: jest.fn() }
    const { response } = await invoke({
      wallet: makeWallet(),
      calculateRequestPrice: () => {
        throw new Error('database password is secret')
      },
      logger
    })
    expect(response.statusCode).toBe(500)
    expect(JSON.stringify(response.body)).not.toContain('password')
    expect(logger.error).toHaveBeenCalledWith(
      'Payment pricing failed.',
      expect.objectContaining({ errorName: 'Error' })
    )
    expect(JSON.stringify((logger.error as jest.Mock).mock.calls)).not.toContain('password')
  })

  it('issues a complete 402 challenge without a payment header', async () => {
    const { response, next } = await invoke({ wallet: makeWallet() })
    expect(response.statusCode).toBe(402)
    expect(response.headers).toMatchObject({
      'x-bsv-payment-version': '1.0',
      'x-bsv-payment-satoshis-required': '100'
    })
    expect(response.headers['x-bsv-payment-derivation-prefix']).toBeTruthy()
    expect(response.body).toMatchObject({
      code: 'ERR_PAYMENT_REQUIRED',
      satoshisRequired: 100
    })
    expect(next).not.toHaveBeenCalled()
  })

  it('returns a stable 503 if challenge generation fails', async () => {
    const logger: PaymentLogger = { error: jest.fn() }
    const wallet = makeWallet({
      createHmac: jest.fn().mockRejectedValue(new Error('HSM unavailable'))
    })
    const { response } = await invoke({ wallet, logger })
    expect(response.statusCode).toBe(503)
    expect(response.body?.code).toBe('ERR_PAYMENT_UNAVAILABLE')
    expect(JSON.stringify(response.body)).not.toContain('HSM')
    expect(logger.error).toHaveBeenCalled()
  })

  it.each([
    ['duplicate header', [makeAtomicPayment().header, makeAtomicPayment().header]],
    ['invalid JSON', '{'],
    ['non-object JSON', '[]'],
    ['missing fields', '{}'],
    [
      'non-string field',
      JSON.stringify({
        derivationPrefix: 1,
        derivationSuffix: DERIVATION_SUFFIX,
        transaction: makeAtomicPayment().transaction
      })
    ],
    [
      'non-canonical prefix',
      JSON.stringify({
        derivationPrefix: 'not base64',
        derivationSuffix: DERIVATION_SUFFIX,
        transaction: makeAtomicPayment().transaction
      })
    ],
    [
      'non-canonical suffix',
      JSON.stringify({
        derivationPrefix: DERIVATION_PREFIX,
        derivationSuffix: '***',
        transaction: makeAtomicPayment().transaction
      })
    ],
    [
      'non-canonical transaction',
      JSON.stringify({
        derivationPrefix: DERIVATION_PREFIX,
        derivationSuffix: DERIVATION_SUFFIX,
        transaction: 'not base64'
      })
    ]
  ])('rejects a malformed %s', async (_case, header) => {
    const { response } = await invoke({ wallet: makeWallet() }, makeRequest(header))
    expect(response.statusCode).toBe(400)
    expect(response.body?.code).toBe('ERR_MALFORMED_PAYMENT')
  })

  it.each([undefined, 8, 64 * 1024, 256 * 1024])(
    'validates a received payment larger than 1 MiB despite legacy limit %s',
    async maxPaymentHeaderBytes => {
      const payment = makeAtomicPayment(100, 1024 * 1024)
      expect(Buffer.byteLength(payment.header)).toBeGreaterThan(1024 * 1024)
      const wallet = makeWallet()
      const request = makeRequest(payment.header)
      const accepted = await invoke({ wallet, maxPaymentHeaderBytes }, request)
      expect(accepted.next).toHaveBeenCalledTimes(1)
      expect(request.payment).toMatchObject({
        accepted: true,
        satoshisPaid: 100,
        txid: payment.transactionId
      })
      expect(wallet.verifyHmac).toHaveBeenCalledTimes(1)
      expect(wallet.internalizeAction).toHaveBeenCalledTimes(1)
    }
  )

  it('still rejects malformed large payment contents without calling the wallet', async () => {
    const wallet = makeWallet()
    const payment = JSON.parse(makeAtomicPayment().header)
    payment.transaction = 'x'.repeat(1024 * 1024) + '*'
    const { response, next } = await invoke({ wallet }, makeRequest(JSON.stringify(payment)))
    expect(response.body?.code).toBe('ERR_MALFORMED_PAYMENT')
    expect(next).not.toHaveBeenCalled()
    expect(wallet.verifyHmac).not.toHaveBeenCalled()
    expect(wallet.internalizeAction).not.toHaveBeenCalled()
  })

  it('rejects false and failed nonce verification without exposing errors', async () => {
    for (const verifyHmac of [
      jest.fn().mockResolvedValue({ valid: false }),
      jest.fn().mockRejectedValue(new Error('secret verifier detail'))
    ]) {
      const logger: PaymentLogger = { warn: jest.fn() }
      const { response } = await invoke(
        {
          wallet: makeWallet({ verifyHmac }),
          logger
        },
        makeRequest(makeAtomicPayment().header)
      )
      expect(response.body?.code).toBe('ERR_INVALID_DERIVATION_PREFIX')
      expect(JSON.stringify(response.body)).not.toContain('secret')
    }
  })

  it.each([
    ['invalid BEEF', Utils.toBase64([1, 2, 3])],
    [
      'non-atomic BEEF',
      (() => {
        const transaction = new Transaction()
        transaction.addInput({
          sourceTXID: '0'.repeat(64),
          sourceOutputIndex: 0xffffffff,
          unlockingScript: Script.fromHex('00'),
          sequence: 0xffffffff
        })
        transaction.addOutput({
          lockingScript: Script.fromHex('51'),
          satoshis: 100
        })
        const beef = new Beef()
        beef.mergeTransaction(transaction)
        return Utils.toBase64(beef.toBinary())
      })()
    ],
    ['underpayment', makeAtomicPayment(99).transaction]
  ])('rejects %s without calling the wallet', async (_case, transaction) => {
    const wallet = makeWallet()
    const header = JSON.stringify({
      derivationPrefix: DERIVATION_PREFIX,
      derivationSuffix: DERIVATION_SUFFIX,
      transaction
    })
    const { response } = await invoke({ wallet }, makeRequest(header))
    expect(response.body?.code).toBe('ERR_INVALID_PAYMENT')
    expect(wallet.internalizeAction).not.toHaveBeenCalled()
  })

  it('fails closed when a replay claim is rejected or unavailable', async () => {
    for (const claim of [
      jest.fn().mockResolvedValue(false),
      jest.fn().mockResolvedValue('not-a-boolean'),
      jest.fn().mockRejectedValue(new Error('store unavailable'))
    ]) {
      const logger: PaymentLogger = { error: jest.fn() }
      const replayStore: PaymentReplayStore = { claim }
      const { response, next } = await invoke(
        {
          wallet: makeWallet(),
          replayStore,
          logger
        },
        makeRequest(makeAtomicPayment().header)
      )
      expect([409, 503]).toContain(response.statusCode)
      expect(next).not.toHaveBeenCalled()
    }
  })

  it.each([
    { accepted: false, isMerge: false },
    { accepted: true, isMerge: true },
    { accepted: true, isMerge: 'false' }
  ])('does not authorize a wallet result of %j', async result => {
    const wallet = makeWallet({
      internalizeAction: jest.fn().mockResolvedValue(result)
    })
    const { response, next } = await invoke({ wallet }, makeRequest(makeAtomicPayment().header))
    expect(response.statusCode).toBe(409)
    expect(response.body?.code).toBe('ERR_PAYMENT_REPLAYED')
    expect(next).not.toHaveBeenCalled()
  })

  it('requires wallet verdict fields to be own data properties without invoking accessors', async () => {
    const payment = makeAtomicPayment()
    const inherited = Object.create({ accepted: true, isMerge: false })
    const getter = jest.fn(() => true)
    const accessorBacked = Object.defineProperty({ accepted: true }, 'isMerge', { get: getter })

    for (const result of [inherited, accessorBacked]) {
      const replayStore: PaymentReplayStore = { claim: jest.fn().mockResolvedValue(true) }
      const wallet = makeWallet({
        internalizeAction: jest.fn().mockResolvedValue(result)
      })
      const { response, next } = await invoke({ wallet, replayStore }, makeRequest(payment.header))
      expect(response.statusCode).toBe(409)
      expect(response.body?.code).toBe('ERR_PAYMENT_REPLAYED')
      expect(replayStore.claim).not.toHaveBeenCalled()
      expect(next).not.toHaveBeenCalled()
    }
    expect(getter).not.toHaveBeenCalled()
  })

  it('normalizes overinclusive Atomic BEEF before wallet work and the application receipt', async () => {
    const payment = makeOverinclusiveAtomicPayment()
    const wallet = makeWallet()
    const request = makeRequest(payment.header)

    const { next } = await invoke({ wallet }, request)

    expect(next).toHaveBeenCalledTimes(1)
    const internalized = Beef.fromBinaryStrict(
      (wallet.internalizeAction as jest.Mock).mock.calls[0][0].tx
    )
    expect(internalized.findTxid(payment.unrelatedTransactionId)).toBeUndefined()
    expect(request.payment?.tx).toBe(payment.normalizedTransaction)
    expect(request.payment?.tx).not.toBe(payment.transaction)
  })

  it('does not let invalid remittance material poison the replay store', async () => {
    const replayStore: PaymentReplayStore = {
      claim: jest.fn().mockResolvedValue(true)
    }
    const logger: PaymentLogger = { warn: jest.fn() }
    const wallet = makeWallet({
      internalizeAction: jest.fn().mockRejectedValue(new Error('wallet secret'))
    })
    const { response, next } = await invoke(
      {
        wallet,
        replayStore,
        logger
      },
      makeRequest(makeAtomicPayment().header)
    )
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(replayStore.claim).not.toHaveBeenCalled()
    expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toContain('wallet secret')
    expect(response.body).toEqual({
      status: 'error',
      code: 'ERR_PAYMENT_FAILED',
      description: 'The payment could not be accepted.'
    })
    expect(next).not.toHaveBeenCalled()
  })

  it('contains logger failures without changing the fail-closed payment response', async () => {
    const wallet = makeWallet({
      internalizeAction: jest.fn().mockRejectedValue(new Error('wallet unavailable'))
    })
    const logger: PaymentLogger = {
      warn: jest.fn(() => {
        throw new Error('logger failed')
      })
    }

    const { response, next } = await invoke(
      { wallet, logger },
      makeRequest(makeAtomicPayment().header)
    )

    expect(response.statusCode).toBe(400)
    expect(response.body?.code).toBe('ERR_PAYMENT_FAILED')
    expect(next).not.toHaveBeenCalled()
  })

  it('accepts a sufficiently funded atomic payment and records actual value', async () => {
    const payment = makeAtomicPayment(125)
    const request = makeRequest(payment.header)
    const wallet = makeWallet()
    const { response, next } = await invoke(
      {
        wallet,
        calculateRequestPrice: () => 100
      },
      request
    )
    expect(next).toHaveBeenCalledTimes(1)
    expect(response.headers['x-bsv-payment-satoshis-paid']).toBe('125')
    expect(request.payment).toEqual({
      satoshisPaid: 125,
      accepted: true,
      tx: payment.transaction,
      txid: payment.transactionId
    })
    expect(wallet.internalizeAction).toHaveBeenCalledWith({
      tx: expect.any(Array),
      outputs: [
        {
          paymentRemittance: {
            derivationPrefix: DERIVATION_PREFIX,
            derivationSuffix: DERIVATION_SUFFIX,
            senderIdentityKey: IDENTITY_KEY
          },
          outputIndex: 0,
          protocol: 'wallet payment'
        }
      ],
      description: 'Payment for request'
    })
  })

  it('rejects the same transaction on its second request by default', async () => {
    const payment = makeAtomicPayment()
    const middleware = createPaymentMiddleware({ wallet: makeWallet() })
    const first = makeResponse()
    const second = makeResponse()
    await middleware(makeRequest(payment.header), first as never, jest.fn())
    const next = jest.fn()
    await middleware(makeRequest(payment.header), second as never, next)
    expect(first.statusCode).toBe(200)
    expect(second.statusCode).toBe(409)
    expect(second.body?.code).toBe('ERR_PAYMENT_REPLAYED')
    expect(next).not.toHaveBeenCalled()
  })
})

describe('authenticated order status', () => {
  const key = { identityKey: IDENTITY_KEY, orderId: 'order-1', txid: '01'.repeat(32), satoshis: 10 }
  function request() {
    return Object.assign(makeRequest(), {
      method: 'GET',
      headers: {
        'x-bsv-payment-order': key.orderId,
        'x-bsv-payment-txid': key.txid,
        'x-bsv-payment-amount': '10'
      }
    })
  }

  it.each([
    { auth: undefined },
    { method: 'POST' },
    { headers: { ...request().headers, 'x-bsv-payment': 'payload' } },
    { headers: { ...request().headers, 'x-bsv-payment-order': ['first', 'second'] } },
    { headers: { ...request().headers, 'x-bsv-payment-amount': '10.0' } },
    { headers: { ...request().headers, 'x-bsv-payment-txid': 'invalid' } }
  ])('rejects invalid lookup without reaching the store %#', async overrides => {
    const lookup = jest.fn()
    const res = makeResponse()
    await createPaymentLookup(lookup)(Object.assign(request(), overrides), res as never, jest.fn())
    expect(res.statusCode).toBe('auth' in overrides ? 401 : 400)
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(lookup).not.toHaveBeenCalled()
  })

  it.each([
    { satoshis: 11 },
    { orderId: 'other' },
    { identityKey: 'other' },
    { txid: '02'.repeat(32) }
  ])('does not disclose another record %#', async changed => {
    const res = makeResponse()
    await createPaymentLookup(async () => ({
      ...key,
      ...changed,
      state: 'fulfilled',
      result: 'other record'
    }))(request(), res as never, jest.fn())
    expect(res.statusCode).toBe(404)
    expect(JSON.stringify(res.body)).not.toContain('other record')
  })

  it('returns pending without fulfilment and distinguishes store failure from absence', async () => {
    const lookup = jest
      .fn()
      .mockResolvedValueOnce({ ...key, state: 'pending' })
      .mockRejectedValueOnce(new Error('private'))
      .mockResolvedValueOnce(undefined)
    const handler = createPaymentLookup(lookup)
    const next = jest.fn()
    for (const status of [202, 503, 404]) {
      const res = makeResponse()
      await handler(request(), res as never, next)
      expect(res.statusCode).toBe(status)
      expect(JSON.stringify(res.body)).not.toContain('private')
      if (status === 202)
        expect(res.body).toEqual({ state: 'pending', txid: key.txid, orderId: key.orderId })
    }
    expect(next).not.toHaveBeenCalled()
    expect(lookup).toHaveBeenCalledWith(key)
  })
})

describe('pending purchase reservation', () => {
  const orderId = 'item-1'
  const payment = makeAtomicPayment()
  const key = { identityKey: IDENTITY_KEY, orderId, txid: payment.transactionId, satoshis: 100 }
  const request = () => {
    const req = makeRequest(payment.header)
    req.headers['x-bsv-payment-order'] = orderId
    return req
  }
  it('requires a valid order on enrolled paid routes before issuing a chargeable challenge', async () => {
    const wallet = makeWallet()
    const reserveOrder = jest.fn()
    expect(() => createPaymentMiddleware({ wallet, reserveOrder: true as never })).toThrow(
      /reserveOrder/
    )
    const missing = await invoke({ wallet, reserveOrder })
    expect(missing.response.body?.code).toBe('ERR_PAYMENT_ORDER')
    const invalid = request()
    invalid.headers['x-bsv-payment-order'] = ['one', 'two']
    expect((await invoke({ wallet, reserveOrder }, invalid)).response.statusCode).toBe(400)
    const free = await invoke({ wallet, reserveOrder, calculateRequestPrice: () => 0 })
    expect(free.next).toHaveBeenCalledTimes(1)
    expect(reserveOrder).not.toHaveBeenCalled()
    expect(wallet.internalizeAction).not.toHaveBeenCalled()
  })
  it('records a pending order after pricing and nonce checks but before wallet and replay writes', async () => {
    const wallet = makeWallet()
    const claim = jest.fn().mockResolvedValue(true)
    const reserveOrder = jest.fn(async received => {
      expect(received).toEqual(key)
      expect(Object.isFrozen(received)).toBe(true)
      expect(claim).not.toHaveBeenCalled()
      expect(wallet.internalizeAction).not.toHaveBeenCalled()
      return true
    })
    const { next } = await invoke({ wallet, reserveOrder, replayStore: { claim } }, request())
    expect(reserveOrder).toHaveBeenCalledTimes(1)
    expect(wallet.internalizeAction).toHaveBeenCalledTimes(1)
    expect(claim).toHaveBeenCalledWith(key.txid)
    expect(next).toHaveBeenCalledTimes(1)
  })
  it('holds the original after a replay-store outage and refuses a second wallet write', async () => {
    const wallet = makeWallet()
    const claim = jest.fn().mockRejectedValue(new Error('claim unavailable'))
    const reserveOrder = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false)
    const options = { wallet, reserveOrder, replayStore: { claim } }
    const first = await invoke(options, request())
    const second = await invoke(options, request())
    expect(first.response.statusCode).toBe(503)
    expect(second.response.statusCode).toBe(409)
    expect(first.next).not.toHaveBeenCalled()
    expect(second.next).not.toHaveBeenCalled()
    expect(wallet.internalizeAction).toHaveBeenCalledTimes(1)
    expect(claim).toHaveBeenCalledTimes(1)
  })

  it('does not reserve malformed or underpaid requests', async () => {
    const wallet = makeWallet()
    const reserveOrder = jest.fn()
    for (const value of ['invalid', makeAtomicPayment(1).header]) {
      const req = request()
      req.headers['x-bsv-payment'] = value
      expect((await invoke({ wallet, reserveOrder }, req)).response.statusCode).toBe(400)
    }
    expect(reserveOrder).not.toHaveBeenCalled()
    expect(wallet.internalizeAction).not.toHaveBeenCalled()
  })
  it.each([false, undefined, 'yes', 'throw'])(
    'stops before the wallet on a refused or unavailable reservation %j',
    async result => {
      const wallet = makeWallet()
      const reserveOrder = jest.fn(async () => {
        if (result === 'throw') throw new Error('private order context')
        return result as boolean
      })
      const { response, next } = await invoke({ wallet, reserveOrder }, request())
      expect(response.statusCode).toBe(result === false ? 409 : 503)
      expect(JSON.stringify(response.body)).not.toContain('private order context')
      expect(wallet.internalizeAction).not.toHaveBeenCalled()
      expect(next).not.toHaveBeenCalled()
    }
  )
})
