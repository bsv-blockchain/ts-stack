import { parseJsonRpc } from '../BinaryJson'
import { validateEntities, validateSyncChunkEntities } from '../entityValidationHelpers'
import { type Request, type Response } from 'express'
import { TelemetryEvent, WalletLoggerInterface, Transaction, Script, MerklePath } from '@bsv/sdk'
import { toBinaryBaseBlockHeader } from '../../../services/Services'
import { doubleSha256BE } from '../../../utility/utilityHelpers'
import { asString } from '../../../utility/utilityHelpers.noBuffer'
import { WalletLogger } from '../../../WalletLogger'
import { SyncChunk } from '../../../sdk/WalletStorage.interfaces'
import { StorageServer, WalletStorageServerOptions } from '../StorageServer'
import { BINARY_ENCODING, BINARY_ENCODING_HEADER, BINARY_REQUEST_ENCODING_HEADER } from '../BinaryJson'
import { WERR_INTERNAL, WERR_INVALID_PARAMETER } from '../../../sdk/WERR_errors'

interface CapturedResponse {
  body?: any
  headers: Record<string, string>
  response: Response
  statusCode: number
}

function makeResponse(): CapturedResponse {
  const captured: CapturedResponse = {
    headers: {},
    response: undefined as unknown as Response,
    statusCode: 200
  }
  const response = {
    set: (name: string, value: string) => {
      captured.headers[name] = value
      return response
    },
    status: (statusCode: number) => {
      captured.statusCode = statusCode
      return response
    },
    json: (body: unknown) => {
      captured.body = body
      return response
    }
  } as unknown as Response
  captured.response = response
  return captured
}

function makeRequest(
  body: unknown,
  headers: Record<string, string | string[]> = {},
  identityKey: string = 'alice'
): Request {
  const normalizedHeaders = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])
  )
  return {
    auth: { identityKey },
    body,
    header: (name: string) => normalizedHeaders[name.toLowerCase()],
    headers: normalizedHeaders,
    ip: '127.0.0.1',
    method: 'POST',
    socket: { remoteAddress: '127.0.0.1' }
  } as unknown as Request
}

function makeServer(
  storageOverrides: Record<string, unknown> = {},
  optionsOverrides: Partial<WalletStorageServerOptions> = {}
): StorageServer {
  const storage = {
    findOrInsertUser: jest.fn(async (identityKey: string) => ({
      user: {
        activeStorage: 'storage-key',
        identityKey,
        userId: 7
      }
    })),
    getCapabilities: jest.fn(async () => ({ capabilities: [] })),
    getSettings: jest.fn(() => ({ storageIdentityKey: 'storage-key' })),
    processSyncChunk: jest.fn(async () => ({
      done: true,
      inserts: 0,
      maxUpdated_at: undefined,
      updates: 0
    })),
    ...storageOverrides
  }
  return new StorageServer(storage as any, {
    port: 0,
    wallet: { chain: 'test' } as any,
    monetize: false,
    ...optionsOverrides
  })
}

async function invoke<T>(server: StorageServer, method: string, ...args: any[]): Promise<T> {
  return (await Reflect.get(server, method).call(server, ...args)) as T
}

const emptyChunk: SyncChunk = {
  fromStorageIdentityKey: 'from',
  toStorageIdentityKey: 'to',
  userIdentityKey: 'alice'
}

function proofValidationFixture() {
  const transaction = new Transaction()
  transaction.addOutput({ satoshis: 1, lockingScript: Script.fromHex('51') })
  const txid = transaction.id('hex')
  const path = new MerklePath(100, [[{ offset: 0, hash: txid, txid: true }]])
  const header = toBinaryBaseBlockHeader({
    version: 1,
    previousHash: '0'.repeat(64),
    merkleRoot: txid,
    time: 1,
    bits: 0,
    nonce: 0
  })
  const proof = {
    provenTxId: 1,
    created_at: new Date(),
    updated_at: new Date(),
    txid,
    height: 100,
    index: 0,
    merklePath: path.toBinary(),
    rawTx: transaction.toBinary(),
    blockHash: asString(doubleSha256BE(header)),
    merkleRoot: txid
  }
  return proof
}

describe('StorageServer JSON-RPC boundary', () => {
  let consoleLog: jest.SpyInstance
  let consoleError: jest.SpyInstance

  beforeEach(() => {
    consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {})
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleLog.mockRestore()
    consoleError.mockRestore()
  })

  test('negotiates binary JSON, records trace context, and dispatches a valid RPC', async () => {
    const server = makeServer()
    const captured = makeResponse()
    const request = makeRequest(
      {
        jsonrpc: '2.0',
        method: 'getSettings',
        params: [],
        id: 1
      },
      {
        [BINARY_ENCODING_HEADER]: BINARY_ENCODING,
        [BINARY_REQUEST_ENCODING_HEADER]: BINARY_ENCODING,
        'X-Cloud-Trace-Context': 'trace-id/123'
      }
    )

    await invoke(server, 'handleRpcRequest', request, captured.response)

    expect(captured.statusCode).toBe(200)
    expect(captured.headers[BINARY_ENCODING_HEADER]).toBe(BINARY_ENCODING)
    expect(captured.headers['X-Content-Type-Options']).toBe('nosniff')
    expect(captured.body).toEqual({
      jsonrpc: '2.0',
      result: { storageIdentityKey: 'storage-key' },
      id: 1
    })
    expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('trace-id'))
  })

  test.each([false, true])('encodes only declared sync bytes when binary is negotiated: %s', async binary => {
    const bytes = Array.from({ length: 2048 }, (_, i) => i % 256)
    const now = new Date()
    const chunk = {
      ...emptyChunk,
      provenTxs: [
        {
          provenTxId: 1,
          created_at: now,
          updated_at: now,
          txid: '00'.repeat(32),
          rawTx: bytes,
          merklePath: bytes,
          height: 1,
          index: 0,
          merkleRoot: '00'.repeat(32),
          blockHash: '00'.repeat(32),
          extraNumbers: bytes
        }
      ]
    }
    const server = makeServer({ getSyncChunk: async () => chunk })
    const captured = makeResponse()
    await invoke(
      server,
      'handleRpcRequest',
      makeRequest(
        {
          jsonrpc: '2.0',
          method: 'getSyncChunk',
          params: [{ identityKey: 'alice', maxItems: 10, maxRoughSize: 100000 }],
          id: 1
        },
        binary ? { [BINARY_ENCODING_HEADER]: BINARY_ENCODING } : {}
      ),
      captured.response
    )
    expect(captured.statusCode).toBe(200)
    const wire = JSON.stringify(captured.body)
    if (binary) expect(captured.body.result.provenTxs[0].rawTx.$bsvBinary).toBe('base64')
    else expect(captured.body.result.provenTxs[0].rawTx).toEqual(bytes)
    expect(captured.body.result.provenTxs[0].extraNumbers).toEqual(bytes)
    expect(validateSyncChunkEntities(parseJsonRpc(wire, binary).result)).toEqual(chunk)
    expect(chunk.provenTxs[0].rawTx).toBe(bytes)
  })

  test.each([false, true])('encodes only declared row bytes when binary is negotiated: %s', async binary => {
    const bytes = Array.from({ length: 2048 }, (_, i) => i % 256)
    const time = { created_at: new Date(), updated_at: new Date() }
    const outputs = [{ ...time, outputId: 1, lockingScript: bytes, extraNumbers: bytes }]
    const reqs = [{ ...time, provenTxReqId: 1, rawTx: bytes, inputBEEF: bytes, extraNumbers: bytes }]
    const server = makeServer({ findOutputsAuth: async () => outputs, findProvenTxReqsAuth: async () => reqs })
    for (const { method, params, rows, fields } of [
      {
        method: 'findOutputsAuth',
        params: [{ identityKey: 'alice' }, { partial: {} }],
        rows: outputs,
        fields: ['lockingScript']
      },
      { method: 'findProvenTxReqs', params: [{ partial: {} }], rows: reqs, fields: ['rawTx', 'inputBEEF'] }
    ]) {
      const captured = makeResponse()
      await invoke(
        server,
        'handleRpcRequest',
        makeRequest(
          { jsonrpc: '2.0', method, params, id: 1 },
          binary ? { [BINARY_ENCODING_HEADER]: BINARY_ENCODING } : {}
        ),
        captured.response
      )
      expect(captured.statusCode).toBe(200)
      for (const field of fields) {
        if (binary) expect(captured.body.result[0][field].$bsvBinary).toBe('base64')
        else expect(captured.body.result[0][field]).toEqual(bytes)
      }
      expect(captured.body.result[0].extraNumbers).toEqual(bytes)
      expect(validateEntities(parseJsonRpc(JSON.stringify(captured.body), binary).result)).toEqual(rows)
    }
    expect(outputs[0].lockingScript).toBe(bytes)
    expect(reqs[0].rawTx).toBe(bytes)
  })

  test.each([false, true])(
    'retains the response ceiling for large row bytes with binary negotiation %s',
    async binary => {
      const bytes = Array.from({ length: 150_000 }, (_, i) => i % 256)
      const now = new Date()
      const rows = [{ provenTxReqId: 1, rawTx: bytes, created_at: now, updated_at: now }]
      const server = makeServer({ findProvenTxReqsAuth: async () => rows }, { maxRpcResponseBytes: 300_000 })
      const captured = makeResponse()
      await invoke(
        server,
        'handleRpcRequest',
        makeRequest(
          { jsonrpc: '2.0', method: 'findProvenTxReqs', params: [{ partial: {} }], id: 1 },
          binary ? { [BINARY_ENCODING_HEADER]: BINARY_ENCODING } : {}
        ),
        captured.response
      )
      expect(captured.statusCode).toBe(binary ? 200 : 413)
      if (binary) {
        expect(validateEntities(parseJsonRpc(JSON.stringify(captured.body), true).result)).toEqual(rows)
        expect(Buffer.byteLength(JSON.stringify(captured.body))).toBeLessThan(300_000)
      }
      expect(rows[0].rawTx).toBe(bytes)
    }
  )

  test('accounts for HTML escaping when enforcing the response-size ceiling', async () => {
    const server = makeServer({ getSettings: () => ({ value: '<'.repeat(25) }) }, { maxRpcResponseBytes: 100 })
    const captured = makeResponse()
    await invoke(
      server,
      'handleRpcRequest',
      makeRequest({ jsonrpc: '2.0', method: 'getSettings', params: [], id: 1 }),
      captured.response
    )
    expect(captured.statusCode).toBe(413)
  })

  test('binds a conditional backup repair to the authenticated user', async () => {
    const compareAndSetActive = jest.fn(async () => false)
    const server = makeServer({ compareAndSetActive })
    const captured = makeResponse()
    await invoke(
      server,
      'handleRpcRequest',
      makeRequest({
        jsonrpc: '2.0',
        method: 'compareAndSetActive',
        params: [{ identityKey: 'alice', userId: 999 }, 'previous', 'selected'],
        id: 1
      }),
      captured.response
    )
    expect(compareAndSetActive).toHaveBeenCalledWith(
      expect.objectContaining({ identityKey: 'alice', userId: 7 }),
      'previous',
      'selected'
    )
    expect(captured.body.result).toBe(false)
  })

  test('advertises compact checkpoints without modifying stored settings and authenticates checkpoint reads', async () => {
    const settings = { storageIdentityKey: 'storage-key' }
    const getSyncCheckpoint = jest.fn(async () => ({ syncStateId: 1, offsets: [] }))
    const server = makeServer({ getSettings: () => settings, makeAvailable: async () => settings, getSyncCheckpoint })
    for (const method of ['getSettings', 'makeAvailable']) {
      const captured = makeResponse()
      await invoke(
        server,
        'handleRpcRequest',
        makeRequest({ jsonrpc: '2.0', method, params: [], id: 1 }),
        captured.response
      )
      expect(captured.body.result).toEqual({ ...settings, syncCheckpointVersion: 1 })
      expect(settings).not.toHaveProperty('syncCheckpointVersion')
    }
    const captured = makeResponse()
    await invoke(
      server,
      'handleRpcRequest',
      makeRequest({
        jsonrpc: '2.0',
        method: 'getSyncCheckpoint',
        params: [{ identityKey: 'alice', userId: 999 }, 'source', 'source'],
        id: 2
      }),
      captured.response
    )
    expect(captured.statusCode).toBe(200)
    expect(getSyncCheckpoint).toHaveBeenCalledWith(
      expect.objectContaining({ identityKey: 'alice', userId: 7 }),
      'source',
      'source'
    )
    const denied = makeResponse()
    await invoke(
      server,
      'handleRpcRequest',
      makeRequest({
        jsonrpc: '2.0',
        method: 'getSyncCheckpoint',
        params: [{ identityKey: 'bob' }, 'source', 'source'],
        id: 3
      }),
      denied.response
    )
    expect(denied.body.error).toBeDefined()
    expect(getSyncCheckpoint).toHaveBeenCalledTimes(1)
  })

  test('authenticates and dispatches the BRC-177 storage lifecycle RPCs', async () => {
    const prepareNoSendExpiry = jest.fn(async () => ({ anchorSatoshis: 10 }))
    const activateNoSendExpiry = jest.fn(async () => ({ deadline: 20 }))
    const armNoSendExpiry = jest.fn(async () => undefined)
    const server = makeServer({ prepareNoSendExpiry, activateNoSendExpiry, armNoSendExpiry })

    for (const [id, method] of ['prepareNoSendExpiry', 'activateNoSendExpiry', 'armNoSendExpiry'].entries()) {
      const captured = makeResponse()
      await invoke(
        server,
        'handleRpcRequest',
        makeRequest({
          jsonrpc: '2.0',
          method,
          params: [{}, { caller: method }],
          id
        }),
        captured.response
      )
      expect(captured.statusCode).toBe(200)
      expect(captured.body).toMatchObject({ jsonrpc: '2.0', id })
    }

    for (const handler of [prepareNoSendExpiry, activateNoSendExpiry, armNoSendExpiry]) {
      expect(handler).toHaveBeenCalledWith(
        expect.objectContaining({ identityKey: 'alice', userId: 7 }),
        expect.any(Object)
      )
    }
  })

  test('rejects BRC-177 lifecycle mutations on an inactive remote store', async () => {
    const server = makeServer({
      findOrInsertUser: jest.fn(async (identityKey: string) => ({
        user: {
          activeStorage: 'different-storage-key',
          identityKey,
          userId: 7
        }
      }))
    })
    const request = makeRequest({}, {}, 'alice')
    for (const method of ['prepareNoSendExpiry', 'activateNoSendExpiry', 'armNoSendExpiry']) {
      await expect(invoke(server, 'authorizeStandardRpcCall', method, [{}, {}], request)).rejects.toThrow(
        "this method requires the authenticated user's active storage provider"
      )
    }
  })

  test('correlates the HTTP, authorization, handler, and RPC spans', async () => {
    const events: TelemetryEvent[] = []
    let nextSpanId = 1
    const server = makeServer(
      {},
      {
        logRpcRequests: true,
        telemetry: {
          sink: { capture: event => void events.push(event) },
          spanIdFactory: () => (nextSpanId++).toString(16).padStart(16, '0')
        }
      }
    )
    const captured = makeResponse()
    const request = makeRequest(
      {
        jsonrpc: '2.0',
        method: 'getSettings',
        params: [],
        id: 8
      },
      {
        traceparent: '00-0123456789abcdef0123456789abcdef-fedcba9876543210-01'
      }
    )
    Reflect.get(server, 'telemetry').bindContext(request, {
      traceId: '0123456789abcdef0123456789abcdef',
      spanId: 'fedcba9876543210',
      traceFlags: 1
    })

    await invoke(server, 'handleRpcRequest', request, captured.response)

    const byName = new Map(events.map(event => [event.name, event]))
    expect(byName.get('wallet.storage.rpc')).toMatchObject({
      traceId: '0123456789abcdef0123456789abcdef',
      parentSpanId: 'fedcba9876543210',
      spanStatus: 'ok',
      attributes: { 'rpc.method': 'getSettings' }
    })
    expect(byName.get('wallet.storage.authorize')?.parentSpanId).toBe(byName.get('wallet.storage.rpc')?.spanId)
    expect(byName.get('wallet.storage.handler')?.parentSpanId).toBe(byName.get('wallet.storage.rpc')?.spanId)
    expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('0123456789abcdef0123456789abcdef'))

    const invalid = makeResponse()
    await invoke(
      server,
      'handleRpcRequest',
      makeRequest({
        jsonrpc: '1.0',
        params: [],
        id: 9
      }),
      invalid.response
    )
    expect(events.find(event => event.attributes?.['rpc.method'] === 'invalid')).toBeDefined()
  })

  test.each([
    [204, true, 'finish', 'ok'],
    [503, true, 'finish', 'error'],
    [200, true, 'close', 'ok'],
    [200, false, 'close', 'cancelled']
  ])('records HTTP completion status %i on %s', (statusCode, writableEnded, completionEvent, expectedStatus) => {
    const events: TelemetryEvent[] = []
    const server = makeServer(
      {},
      {
        telemetry: { sink: { capture: event => void events.push(event) } }
      }
    )
    const listeners = new Map<string, () => void>()
    const response = {
      statusCode,
      writableEnded,
      once: (name: string, callback: () => void) => {
        listeners.set(name, callback)
      }
    } as unknown as Response
    const request = makeRequest(
      {},
      {
        'content-length': '42',
        traceparent: '00-0123456789abcdef0123456789abcdef-fedcba9876543210-01'
      }
    )
    const next = jest.fn()

    void invoke(server, 'traceHttpRequest', request, response, next)
    listeners.get(completionEvent)?.()
    listeners.get(completionEvent)?.()

    expect(next).toHaveBeenCalledTimes(1)
    expect(events[0]).toMatchObject({
      name: 'wallet.storage.http.request',
      traceId: '0123456789abcdef0123456789abcdef',
      spanStatus: expectedStatus,
      attributes: {
        'http.request.method': 'POST',
        'http.request.body_size': 42,
        'http.response.status_code': statusCode
      }
    })
  })

  test('returns protocol and method errors without invoking storage', async () => {
    const server = makeServer()
    const invalid = makeResponse()
    await invoke(
      server,
      'handleRpcRequest',
      makeRequest({
        jsonrpc: '1.0',
        params: [],
        id: 2
      }),
      invalid.response
    )
    expect(invalid.statusCode).toBe(400)
    expect(invalid.body).toEqual({ error: { code: -32600, message: 'Invalid Request' } })

    const unknown = makeResponse()
    await invoke(
      server,
      'handleRpcRequest',
      makeRequest({
        jsonrpc: '2.0',
        method: 'notPublic',
        params: [],
        id: 3
      }),
      unknown.response
    )
    expect(unknown.statusCode).toBe(400)
    expect(unknown.body).toMatchObject({
      error: { code: -32601, message: 'Method not found: notPublic' }
    })

    const missingHandler = makeResponse()
    await invoke(
      makeServer({ adminStats: undefined }),
      'handleRpcRequest',
      makeRequest({
        jsonrpc: '2.0',
        method: 'adminStats',
        params: ['alice'],
        id: 4
      }),
      missingHandler.response
    )
    expect(missingHandler.statusCode).toBe(400)
    expect(missingHandler.body).toMatchObject({
      error: { code: -32601, message: 'Method not found: adminStats' }
    })
  })

  test.each([
    'readSnapshot',
    'supportsReadSnapshot',
    'openReadSnapshot',
    'supportsRetainedReadSnapshot',
    'openWalletReadSnapshot',
    'getSnapshotSync',
    'supportsWalletReadSnapshot'
  ])('keeps local snapshot method %s outside the authenticated RPC surface', async method => {
    const handler = jest.fn(async () => undefined)
    const server = makeServer({ [method]: handler })
    const response = makeResponse()
    await invoke(
      server,
      'handleRpcRequest',
      makeRequest({ jsonrpc: '2.0', method, params: [], id: 1 }),
      response.response
    )
    expect(response.statusCode).toBe(400)
    expect(response.body).toMatchObject({ error: { code: -32601, message: `Method not found: ${method}` } })
    expect(handler).not.toHaveBeenCalled()
  })

  test('redacts internal storage failures from JSON-RPC wallet errors', async () => {
    const server = makeServer(
      {
        getSettings: jest.fn(() => {
          throw new Error('storage failed')
        })
      },
      {
        makeLogger: () => new WalletLogger()
      }
    )
    const captured = makeResponse()

    await invoke(
      server,
      'handleRpcRequest',
      makeRequest({
        jsonrpc: '2.0',
        method: 'getSettings',
        params: [{ userId: 7 }, {}],
        id: 5
      }),
      captured.response
    )

    expect(captured.statusCode).toBe(200)
    expect(captured.body).toMatchObject({
      jsonrpc: '2.0',
      error: { isError: true, message: 'An internal error has occurred.', name: 'WERR_INTERNAL' },
      id: 5
    })
    expect(JSON.stringify(captured.body)).not.toContain('storage failed')

    const explicitInternal = makeResponse()
    await invoke(
      makeServer({
        getSettings: jest.fn(() => {
          throw new WERR_INTERNAL('sqlite /private/wallet.db failed: select secret_key from users')
        })
      }),
      'handleRpcRequest',
      makeRequest({
        jsonrpc: '2.0',
        method: 'getSettings',
        params: [{ userId: 7 }, {}],
        id: 6
      }),
      explicitInternal.response
    )
    expect(explicitInternal.body).toMatchObject({
      error: { isError: true, message: 'An internal error has occurred.', name: 'WERR_INTERNAL' }
    })
    expect(JSON.stringify(explicitInternal.body)).not.toContain('/private/wallet.db')

    const publicError = makeResponse()
    await invoke(
      makeServer({
        getSettings: jest.fn(() => {
          throw new WERR_INVALID_PARAMETER('limit', 'bounded')
        })
      }),
      'handleRpcRequest',
      makeRequest({
        jsonrpc: '2.0',
        method: 'getSettings',
        params: [{ userId: 7 }, {}],
        id: 7
      }),
      publicError.response
    )
    expect(publicError.body).toMatchObject({
      error: {
        isError: true,
        message: 'The limit parameter must be bounded',
        name: 'WERR_INVALID_PARAMETER',
        parameter: 'limit'
      }
    })
  })

  test('defaults and bounds direct RPC list limits before storage dispatch', async () => {
    const server = makeServer(
      {},
      {
        defaultRpcListLimit: 100,
        maxRpcListLimit: 1_000,
        maxRpcListOffset: 10_000
      }
    )
    const listParams: any[] = [{ identityKey: 'alice' }, {}]
    await invoke(server, 'enforceRpcRequestBudgets', 'listActions', listParams)
    expect(listParams[1].limit).toBe(100)
    expect(listParams[1].offset).toBe(0)

    const findParams: any[] = [{ identityKey: 'alice' }, { partial: {} }]
    await invoke(server, 'enforceRpcRequestBudgets', 'findOutputsAuth', findParams)
    expect(findParams[1].paged).toEqual({ limit: 100, offset: 0 })

    await expect(
      invoke(server, 'enforceRpcRequestBudgets', 'listOutputs', [{ identityKey: 'alice' }, { limit: 1_001 }])
    ).rejects.toThrow('must not exceed 1000')
    await expect(
      invoke(server, 'enforceRpcRequestBudgets', 'listOutputs', [{ identityKey: 'alice' }, { offset: 10_001 }])
    ).rejects.toThrow('offsets must not exceed 10000')
  })

  test('validates configured, paged, and synchronization RPC limits', async () => {
    expect(() => makeServer({}, { defaultRpcListLimit: 11, maxRpcListLimit: 10 })).toThrow(
      'defaultRpcListLimit must not exceed maxRpcListLimit'
    )
    expect(() => makeServer({}, { maxRpcListOffset: -2 })).toThrow(
      'maxRpcListOffset must be -1 or a non-negative safe integer'
    )

    const server = makeServer(
      {},
      {
        defaultRpcListLimit: 5,
        maxRpcListLimit: 10,
        maxRpcListOffset: 20,
        maxRpcResponseBytes: 128
      }
    )
    await expect(invoke(server, 'enforceRpcRequestBudgets', 'findOutputsAuth', [{}, { paged: [] }])).rejects.toThrow(
      'paged must be an object'
    )
    await expect(invoke(server, 'enforceRpcRequestBudgets', 'listActions', [{}, []])).rejects.toThrow(
      'RPC parameter 1 must be an object'
    )
    await expect(invoke(server, 'enforceRpcRequestBudgets', 'listActions', [{}, { limit: 0 }])).rejects.toThrow(
      'positive safe integers'
    )
    await expect(
      invoke(server, 'enforceRpcRequestBudgets', 'listActions', [{}, { limit: Number.MAX_SAFE_INTEGER + 1 }])
    ).rejects.toThrow('positive safe integers')
    await expect(
      invoke(server, 'enforceRpcRequestBudgets', 'findOutputsAuth', [{}, { paged: { offset: 21 } }])
    ).rejects.toThrow('offsets must not exceed 20')
    await expect(
      invoke(server, 'enforceRpcRequestBudgets', 'getSyncChunk', [{ offsets: [{ name: 'provenTx', offset: 21 }] }])
    ).rejects.toThrow('offsets must not exceed 20')
    await expect(
      invoke(server, 'enforceRpcRequestBudgets', 'processSyncChunk', [
        { offsets: [{ name: 'provenTx', offset: -1 }] },
        {}
      ])
    ).rejects.toThrow('non-negative safe integers')

    const syncParams: any[] = [{ maxRoughSize: 'unbounded', includeTotals: true, syncStateId: 42 }]
    await invoke(server, 'enforceRpcRequestBudgets', 'getSyncChunk', syncParams)
    expect(syncParams[0]).toEqual({ maxItems: 5, maxRoughSize: 128, includeTotals: true, syncStateId: 42 })

    const oversizedSyncParams: any[] = [{ maxItems: 4, maxRoughSize: 129 }]
    await invoke(server, 'enforceRpcRequestBudgets', 'getSyncChunk', oversizedSyncParams)
    expect(oversizedSyncParams[0]).toEqual({ maxItems: 4, maxRoughSize: 128 })

    const unlimited = makeServer(
      {},
      {
        defaultRpcListLimit: -1,
        maxRpcArrayItems: -1,
        maxRpcListLimit: -1,
        maxRpcResponseBytes: -1
      }
    )
    const unlimitedParams: any[] = [null]
    await invoke(unlimited, 'enforceRpcRequestBudgets', 'getSyncChunk', unlimitedParams)
    expect(unlimitedParams[0]).toEqual({ maxItems: Number.MAX_SAFE_INTEGER })
    await expect(
      invoke(unlimited, 'enforceRpcRequestBudgets', 'getSettings', [Array.from({ length: 10_000 }, () => 1)])
    ).resolves.toBeUndefined()
  })

  test('serves public service metadata without storage access', () => {
    const server = makeServer()
    const app = Reflect.get(server, 'app')
    const healthLayer = app.router.stack.find((layer: any) => layer.route?.path === '/healthz')
    const healthHandler = healthLayer.route.stack[0].handle
    const response = {
      setHeader: jest.fn(),
      status: jest.fn(),
      json: jest.fn(),
      type: jest.fn(),
      send: jest.fn()
    }
    response.status.mockReturnValue(response)
    response.json.mockReturnValue(response)
    response.type.mockReturnValue(response)
    response.send.mockReturnValue(response)

    healthHandler({} as Request, response as unknown as Response)

    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')
    expect(response.status).toHaveBeenCalledWith(200)
    expect(response.json).toHaveBeenCalledWith({ status: 'ok' })

    for (const [path, expected] of [
      ['/robots.txt', 'User-agent: *\nDisallow: /'],
      ['/', 'BRC-100 testNet Storage Provider.']
    ]) {
      const routeLayer = app.router.stack.find((layer: any) => layer.route?.path === path)
      routeLayer.route.stack[0].handle({} as Request, response as unknown as Response)
      expect(response.send).toHaveBeenLastCalledWith(expected)
    }
    expect(response.type).toHaveBeenCalledTimes(2)
    expect(response.type).toHaveBeenCalledWith('text/plain')
  })

  test('supports default and operator-defined request pricing', () => {
    const paymentWallet = {
      chain: 'test',
      internalizeAction: jest.fn()
    } as any
    expect(() => makeServer({}, { monetize: true, wallet: paymentWallet })).not.toThrow()
    expect(() =>
      makeServer(
        {},
        {
          monetize: true,
          wallet: paymentWallet,
          calculateRequestPrice: () => 42
        }
      )
    ).not.toThrow()
  })

  test('handles cyclic RPC values while rejecting excessive array size and nesting', async () => {
    const server = makeServer({}, { maxRpcArrayItems: 2 })
    const cyclic: any = { values: [1, 2] }
    cyclic.self = cyclic
    await expect(invoke(server, 'enforceRpcRequestBudgets', 'getSettings', [cyclic])).resolves.toBeUndefined()

    const deeplyNested: Record<string, unknown> = {}
    let cursor = deeplyNested
    for (let index = 0; index < 65; index += 1) {
      const child: Record<string, unknown> = {}
      cursor.child = child
      cursor = child
    }
    await expect(invoke(server, 'enforceRpcRequestBudgets', 'getSettings', [deeplyNested])).rejects.toThrow(
      'nesting exceeds 64 levels'
    )
  })

  test('bounds nested request arrays and serialized RPC responses', async () => {
    const server = makeServer(
      { getSettings: jest.fn(() => ({ value: 'x'.repeat(1_000) })) },
      { maxRpcArrayItems: 2, maxRpcResponseBytes: 128 }
    )
    await expect(invoke(server, 'enforceRpcRequestBudgets', 'getSettings', [[1, 2, 3]])).rejects.toThrow(
      'must not exceed 2 items'
    )

    const captured = makeResponse()
    await invoke(
      server,
      'handleRpcRequest',
      makeRequest({ jsonrpc: '2.0', method: 'getSettings', params: [], id: 11 }),
      captured.response
    )
    expect(captured.statusCode).toBe(413)
    expect(captured.body).toMatchObject({
      error: { code: -32005 }
    })
  })

  test('rejects an RPC request without a valid authenticated identity', async () => {
    const server = makeServer()
    const body = {
      jsonrpc: '2.0',
      method: 'getSettings',
      params: [],
      id: 6
    }
    const requests = [makeRequest(body, {}, 'unknown'), makeRequest(body, {}, '   '), makeRequest(body)]
    Reflect.set(requests[2], 'auth', { identityKey: null })
    const missingAuth = makeRequest(body)
    Reflect.deleteProperty(missingAuth, 'auth')
    requests.push(missingAuth)

    for (const request of requests) {
      await expect(invoke(server, 'handleRpcRequest', request, makeResponse().response)).rejects.toThrow(
        'authenticated request identity is required'
      )
    }
  })

  test('normalizes a multi-value trace header in short-request logging', async () => {
    const server = makeServer()
    const app = Reflect.get(server, 'app')
    const use = jest.spyOn(app, 'use')
    await invoke(server, 'setupShortReqLogging')
    const middleware = use.mock.calls.at(-1)?.[0]
    expect(typeof middleware).toBe('function')
    if (typeof middleware !== 'function') throw new Error('short-request logging middleware was not installed')

    const next = jest.fn()
    middleware(
      makeRequest(
        {
          jsonrpc: '2.0',
          method: 'getSettings',
          params: [],
          id: 7
        },
        {
          'content-length': '42',
          'content-type': 'application/json',
          'X-Cloud-Trace-Context': ['first-trace/123', 'second-trace/456']
        }
      ),
      makeResponse().response,
      next
    )

    expect(next).toHaveBeenCalledTimes(1)
    expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('first-trace'))
    expect(consoleLog).not.toHaveBeenCalledWith(expect.stringContaining('second-trace'))
    use.mockRestore()
  })

  test('bounds parallel proof checks and waits for every proof before admitting a page', async () => {
    const proof = proofValidationFixture()
    const header = toBinaryBaseBlockHeader({
      version: 1,
      previousHash: '0'.repeat(64),
      merkleRoot: proof.merkleRoot,
      time: 1,
      bits: 0,
      nonce: 0
    })
    let release!: () => void
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    let active = 0
    let maximum = 0
    const validateRoot = jest.fn(async () => {
      active++
      maximum = Math.max(maximum, active)
      await gate
      active--
      return true
    })
    const server = makeServer({
      getServices: () => ({
        getChainTracker: async () => ({ isValidRootForHeight: validateRoot }),
        getHeaderForHeight: async () => header
      })
    })
    let admitted = false
    const request = invoke(
      server,
      'authorizeRpcCall',
      'processSyncChunk',
      [
        { identityKey: 'alice' },
        { ...emptyChunk, provenTxs: Array.from({ length: 24 }, (_, index) => ({ ...proof, provenTxId: index + 1 })) }
      ],
      makeRequest({})
    ).then(value => {
      admitted = true
      return value
    })
    try {
      await new Promise(resolve => setImmediate(resolve))
      expect(admitted).toBe(false)
      expect(maximum).toBeGreaterThan(1)
      expect(maximum).toBeLessThanOrEqual(8)
    } finally {
      release()
      await request
    }
    expect(validateRoot).toHaveBeenCalledTimes(24)
    expect(active).toBe(0)
    expect(admitted).toBe(true)
  })

  test('rejects a failed proof page after draining started checks without scheduling the rest', async () => {
    const proof = proofValidationFixture()
    let release!: () => void
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    let calls = 0
    let completed = 0
    const getChainTracker = async () => ({
      isValidRootForHeight: async () => {
        const index = calls++
        if (index === 0) return false
        await gate
        completed++
        return false
      }
    })
    const server = makeServer({ getServices: () => ({ getChainTracker }) })
    let settled = false
    const request = invoke(
      server,
      'authorizeRpcCall',
      'processSyncChunk',
      [{ identityKey: 'alice' }, { ...emptyChunk, provenTxs: Array.from({ length: 24 }, () => ({ ...proof })) }],
      makeRequest({})
    ).catch(error => {
      settled = true
      return error
    })
    try {
      await new Promise(resolve => setImmediate(resolve))
      expect(calls).toBeGreaterThan(1)
      expect(calls).toBeLessThanOrEqual(8)
      expect(settled).toBe(false)
    } finally {
      release()
    }
    expect(await request).toMatchObject({ message: expect.stringContaining('Merkle root is not active') })
    expect(completed).toBe(calls - 1)
    expect(calls).toBeLessThan(24)
  })

  test('enforces method-specific authorization and validates sync chunks', async () => {
    const request = makeRequest({}, {}, 'alice')
    const server = makeServer({}, { adminIdentityKeys: ['alice'] })

    const destroyLog: Record<string, unknown> = {}
    await expect(invoke(server, 'authorizeRpcCall', 'destroy', [], request, destroyLog)).resolves.toBe(false)
    expect(destroyLog).toMatchObject({ comment: 'IGNORED' })
    const migrateLog: Record<string, unknown> = {}
    await expect(invoke(server, 'authorizeRpcCall', 'migrate', ['tenant-name'], request, migrateLog)).resolves.toBe(
      false
    )
    expect(migrateLog).toMatchObject({ comment: 'IGNORED' })
    const migrate = jest.fn(async () => 'should-not-run')
    const migrationServer = makeServer({ migrate })
    await expect(invoke(migrationServer, 'dispatchRpcCall', 'migrate', ['tenant-name'], request)).resolves.toEqual({
      found: true,
      result: undefined
    })
    expect(migrate).not.toHaveBeenCalled()
    await expect(invoke(server, 'authorizeRpcCall', 'getSettings', [], request)).resolves.toBe(true)
    await expect(invoke(server, 'authorizeRpcCall', 'findOrInsertUser', ['mallory'], request)).rejects.toThrow(
      'authenticated user'
    )
    await expect(invoke(server, 'authorizeRpcCall', 'adminStats', ['mallory'], request)).rejects.toThrow(
      'authenticated admin user'
    )
    await expect(invoke(makeServer(), 'authorizeRpcCall', 'adminStats', ['alice'], request)).rejects.toThrow(
      'admin user'
    )
    await expect(invoke(server, 'authorizeRpcCall', 'adminStats', ['alice'], request)).resolves.toBe(true)

    const proofReadArgs = { partial: {}, paged: { limit: 10, offset: 0 } }
    const proofReadParams: any[] = [proofReadArgs]
    await expect(invoke(server, 'authorizeRpcCall', 'findProvenTxReqs', proofReadParams, request)).resolves.toBe(true)
    expect(proofReadParams).toEqual([expect.objectContaining({ identityKey: 'alice', userId: 7 }), proofReadArgs])

    const proofUpdateArgs = { provenTxReqId: 1, txid: '1'.repeat(64) }
    const proofUpdateParams: any[] = [proofUpdateArgs]
    await expect(
      invoke(server, 'authorizeRpcCall', 'updateProvenTxReqWithNewProvenTx', proofUpdateParams, request)
    ).resolves.toBe(true)
    expect(proofUpdateParams).toEqual([
      expect.objectContaining({ identityKey: 'alice', userId: 7, isActive: true }),
      proofUpdateArgs
    ])

    const syncParams: any[] = [{ identityKey: 'alice' }, { ...emptyChunk }]
    await expect(invoke(server, 'authorizeRpcCall', 'processSyncChunk', syncParams, request)).resolves.toBe(true)
    expect(syncParams[0].reqAuthUserId).toBe(7)

    const syncParamsWithoutClaim: any[] = [{}, { ...emptyChunk }]
    await expect(invoke(server, 'authorizeRpcCall', 'processSyncChunk', syncParamsWithoutClaim, request)).resolves.toBe(
      true
    )
    expect(syncParamsWithoutClaim[0].reqAuthUserId).toBe(7)

    const untrustedProofParams: any[] = [
      {},
      {
        ...emptyChunk,
        provenTxs: [
          {
            created_at: new Date(),
            updated_at: new Date(),
            provenTxId: 1,
            txid: 'a'.repeat(64),
            height: 1,
            index: 0,
            merklePath: [1],
            rawTx: [1],
            blockHash: 'b'.repeat(64),
            merkleRoot: 'c'.repeat(64)
          }
        ]
      }
    ]
    await expect(invoke(server, 'authorizeRpcCall', 'processSyncChunk', untrustedProofParams, request)).rejects.toThrow(
      'server-verified proof'
    )

    await expect(
      invoke(server, 'authorizeRpcCall', 'processSyncChunk', [{ identityKey: 'mallory' }, { ...emptyChunk }], request)
    ).rejects.toThrow('identityKey does not match authentication')
  })

  test('propagates authenticated identity and nested logger output', async () => {
    const server = makeServer(
      {},
      {
        makeLogger: (): WalletLoggerInterface => {
          const logger = new WalletLogger()
          logger.isOrigin = false
          return logger
        }
      }
    )
    const request = makeRequest({}, {}, 'alice')
    const params: any[] = [{ identityKey: 'alice', userId: 99 }, { logger: undefined }]

    await invoke(server, 'authorizeStandardRpcCall', 'abortAction', params, request)
    expect(params[0]).toMatchObject({
      identityKey: 'alice',
      userId: 7,
      reqAuthUserId: 7,
      isActive: true
    })

    const logger = await invoke<WalletLoggerInterface>(server, 'createRpcLogger', 'abortAction', params)
    const result: Record<string, unknown> = {}
    await invoke(server, 'finishRpcLogging', logger, result)
    expect(logger.logs?.some(entry => entry.log.includes('userId: 7'))).toBe(true)
    expect(logger.logs?.some(entry => entry.log.includes('identityKey: alice'))).toBe(true)
    expect(result.log).toEqual({ logs: logger.logs })

    const paramsWithoutClaim: any[] = [{}, {}]
    await invoke(server, 'authorizeStandardRpcCall', 'abortAction', paramsWithoutClaim, request)
    expect(paramsWithoutClaim[0]).toMatchObject({
      identityKey: 'alice',
      userId: 7,
      reqAuthUserId: 7,
      isActive: true
    })

    await expect(
      invoke(server, 'authorizeStandardRpcCall', 'abortAction', [{ identityKey: 'mallory' }, {}], request)
    ).rejects.toThrow('identityKey does not match authentication')
  })
})

describe('shared RPC framing used by snapshot transport', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => jest.restoreAllMocks())

  test.each([{ jsonrpc: '1.0' }, { method: '' }, { method: 123 }, { params: {} }])(
    'rejects a malformed envelope at the RPC boundary: %p',
    async changes => {
      const server = makeServer()
      const captured = makeResponse()
      await invoke(
        server,
        'handleRpcRequest',
        makeRequest({ jsonrpc: '2.0', method: 'getSettings', params: [], id: 1, ...changes }),
        captured.response
      )
      expect(captured.statusCode).toBe(400)
      expect(captured.body).toEqual({ error: { code: -32600, message: 'Invalid Request' } })
      expect(captured.headers[BINARY_ENCODING_HEADER]).toBeUndefined()
    }
  )

  test.each([false, true])('decodes request bytes only with explicit negotiation: %p', async binary => {
    const server = makeServer()
    const dispatch = jest
      .spyOn(server as never, 'dispatchRpcCall' as never)
      .mockResolvedValue({ found: true, result: null } as never)
    const captured = makeResponse()
    const tagged = { $bsvBinary: 'base64', data: 'AQI=' }
    await invoke(
      server,
      'handleRpcRequest',
      makeRequest(
        { jsonrpc: '2.0', method: 'getSettings', params: [tagged], id: 1 },
        binary ? { [BINARY_REQUEST_ENCODING_HEADER]: BINARY_ENCODING } : {}
      ),
      captured.response
    )
    expect(dispatch.mock.calls[0][1]).toEqual(binary ? [new Uint8Array([1, 2])] : [tagged])
    expect(captured.body).toEqual({ jsonrpc: '2.0', id: 1, result: null })
  })

  test.each(['exact', 'over', 'unlimited'] as const)(
    'response limits preserve transfer negotiation at %s',
    async mode => {
      const chunk = { ...emptyChunk, padding: 'x'.repeat(1024) }
      const bytes = Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', result: chunk, id: 1 }))
      const maximum = mode === 'unlimited' ? -1 : bytes - Number(mode === 'over')
      const server = makeServer({ getSyncChunk: async () => chunk }, { maxRpcResponseBytes: maximum })
      const beginRead = jest.fn(async () => ({ transferId: 'fixture-transfer' }))
      Reflect.set(server, 'syncTransfers', { beginRead })
      const captured = makeResponse()
      await invoke(
        server,
        'handleRpcRequest',
        makeRequest({
          jsonrpc: '2.0',
          method: 'getSyncChunk',
          params: [{ identityKey: 'alice', syncTransferVersion: 1 }],
          id: 1
        }),
        captured.response
      )
      expect(captured.statusCode).toBe(200)
      expect(beginRead).toHaveBeenCalledTimes(Number(mode === 'over'))
      expect(captured.body).toEqual({
        jsonrpc: '2.0',
        id: 1,
        result: mode === 'over' ? { syncTransfer: { transferId: 'fixture-transfer' } } : chunk
      })
    }
  )
})
