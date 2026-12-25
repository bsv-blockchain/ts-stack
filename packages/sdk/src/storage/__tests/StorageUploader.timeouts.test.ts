import { jest } from '@jest/globals'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import type { WalletInterface } from '../../wallet/Wallet.interfaces.js'
import { AuthFetch } from '../../auth/clients/AuthFetch.js'
import { ProtoWallet } from '../../wallet/ProtoWallet.js'
import PrivateKey from '../../primitives/PrivateKey.js'
import { StorageUploader } from '../StorageUploader.js'

const host = 'https://storage.example'
const wallet = {} as WalletInterface
const file = { data: new Uint8Array([1, 2, 3]), type: 'application/octet-stream' }

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })
}

function incoming(statusCode: number, body: string): Readable {
  const response = Readable.from(body === '' ? [] : [Buffer.from(body)]) as Readable & {
    statusCode?: number
    statusMessage?: string
    rawHeaders: string[]
  }
  response.statusCode = statusCode
  response.statusMessage = 'OK'
  response.rawHeaders = ['Content-Type', 'application/json']
  return response
}

/**
 * Stands in for Node's DNS and HTTPS modules under the default fetch client.
 * The server stays silent until it answers, so a PUT that answers after
 * `putAnswerMs` is idle for that long, like a host that advertises the file
 * before replying.
 */
function installSilentHost(putAnswerMs: number): { socketTimeouts: number[] } {
  const socketTimeouts: number[] = []
  const request = (
    _url: URL,
    options: { method?: string },
    respond: (response: Readable) => void
  ): EventEmitter => {
    const clientRequest = new EventEmitter() as EventEmitter & Record<string, unknown>
    let idle: ReturnType<typeof setTimeout> | undefined
    let answer: ReturnType<typeof setTimeout> | undefined
    clientRequest.setTimeout = (milliseconds: number, onIdle: () => void) => {
      socketTimeouts.push(milliseconds)
      idle = setTimeout(onIdle, milliseconds)
      return clientRequest
    }
    clientRequest.destroy = (error?: Error) => {
      clearTimeout(idle)
      clearTimeout(answer)
      if (error !== undefined) clientRequest.emit('error', error)
    }
    clientRequest.end = () => {
      const isPut = options.method === 'PUT'
      answer = setTimeout(
        () => {
          clearTimeout(idle)
          respond(isPut ? incoming(200, '') : incoming(200, JSON.stringify({ quote: 10 })))
        },
        isPut ? putAnswerMs : 0
      )
    }
    return clientRequest
  }
  jest.spyOn(process, 'getBuiltinModule').mockImplementation(name => {
    if (name === 'node:dns/promises') {
      return { lookup: async () => [{ address: '93.184.216.34', family: 4 }] } as never
    }
    if (name === 'node:https') return { request } as never
    if (name === 'node:stream') return { Readable } as never
    throw new Error(`Unexpected built-in module: ${name}`)
  })
  return { socketTimeouts }
}

/** An authenticated route whose server never answers. */
function silentAuthenticatedRoute(uploader: StorageUploader): void {
  const auth = Reflect.get(uploader, 'authFetch') as AuthFetch
  Reflect.set(auth, 'peers', {
    [host]: {
      peer: {
        listenForGeneralMessages: jest.fn(() => 1),
        stopListeningForGeneralMessages: jest.fn(),
        toPeer: jest.fn(async () => {})
      },
      identityKey: 'server',
      supportsMutualAuth: true,
      pendingCertificateRequests: []
    }
  })
}

const quoteOnly = jest.fn<typeof fetch>(async () => jsonResponse({ quote: 10 }))

describe('StorageUploader timeout configuration', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  describe('file upload PUT through the default fetch client', () => {
    beforeEach(() => {
      jest.spyOn(AuthFetch.prototype, 'fetch').mockResolvedValue(
        jsonResponse({
          status: 'success',
          uploadURL: 'https://storage.example/put?objectID=abc',
          requiredHeaders: {}
        })
      )
    })

    it('keeps the 30 s default, so a PUT answered after 36 s fails', async () => {
      const { socketTimeouts } = installSilentHost(36_000)
      const uploader = new StorageUploader({ storageURL: host, wallet })
      const published = expect(uploader.publishFile({ file, retentionPeriod: 60 })).rejects.toThrow(
        'Restricted HTTPS request timed out'
      )

      await jest.advanceTimersByTimeAsync(30_000)
      await published
      expect(socketTimeouts).toEqual([30_000, 30_000])
      expect(jest.getTimerCount()).toBe(0)
    })

    it('completes a PUT answered after 36 s with requestTimeoutMs 90000', async () => {
      const { socketTimeouts } = installSilentHost(36_000)
      const uploader = new StorageUploader({ storageURL: host, wallet, requestTimeoutMs: 90_000 })
      const published = uploader.publishFile({ file, retentionPeriod: 60 })

      await jest.advanceTimersByTimeAsync(36_000)
      await expect(published).resolves.toMatchObject({ published: true, hostedBy: [host] })
      expect(socketTimeouts).toEqual([90_000, 90_000])
      expect(jest.getTimerCount()).toBe(0)
    })

    it('still times out a PUT that stays silent past requestTimeoutMs', async () => {
      installSilentHost(120_000)
      const uploader = new StorageUploader({ storageURL: host, wallet, requestTimeoutMs: 90_000 })
      const published = expect(uploader.publishFile({ file, retentionPeriod: 60 })).rejects.toThrow(
        'Restricted HTTPS request timed out'
      )

      await jest.advanceTimersByTimeAsync(89_999)
      expect(jest.getTimerCount()).toBeGreaterThan(0)
      await jest.advanceTimersByTimeAsync(1)
      await published
    })
  })

  describe('authenticated /upload exchange', () => {
    it.each([
      [{}, 30_000],
      [{ requestTimeoutMs: 60_000, responseTimeoutMs: 60_000 }, 60_000]
    ])('waits for the /upload answer with options %j', async (options, expectedMs) => {
      const uploader = new StorageUploader({
        storageURL: host,
        wallet,
        fetchClient: quoteOnly,
        ...options
      })
      silentAuthenticatedRoute(uploader)
      let settled = false
      const published = uploader.publishFile({ file, retentionPeriod: 60 })
      void published.catch(() => {}).finally(() => (settled = true))

      await jest.advanceTimersByTimeAsync(expectedMs - 1)
      expect(settled).toBe(false)
      await jest.advanceTimersByTimeAsync(1)
      await expect(published).rejects.toThrow('Timed out waiting for authenticated response.')
      expect(jest.getTimerCount()).toBe(0)
    })

    it('passes requestTimeoutMs to the AuthFetch transport', async () => {
      const neverAnswers = jest.fn<typeof fetch>(async input =>
        String(input).endsWith('/quote')
          ? jsonResponse({ quote: 10 })
          : await new Promise<Response>(() => {})
      )
      const uploader = new StorageUploader({
        storageURL: host,
        wallet: new ProtoWallet(PrivateKey.fromRandom()),
        fetchClient: neverAnswers,
        requestTimeoutMs: 45_000,
        responseTimeoutMs: 90_000
      })
      const published = expect(uploader.publishFile({ file, retentionPeriod: 60 })).rejects.toThrow(
        'timed out after 45000 milliseconds'
      )

      await jest.advanceTimersByTimeAsync(45_000)
      await published
      expect(neverAnswers).toHaveBeenCalledWith(
        `${host}/.well-known/auth`,
        expect.objectContaining({ method: 'POST' })
      )
    })
  })

  describe('validation', () => {
    it.each([0, -1, 1.5, NaN, Infinity, 2_147_483_648, null, '60000'])(
      'rejects an invalid explicit timeout %p at construction',
      value => {
        for (const fetchClient of [undefined, quoteOnly]) {
          expect(
            () =>
              new StorageUploader({
                storageURL: host,
                wallet,
                fetchClient,
                requestTimeoutMs: value as number
              })
          ).toThrow(RangeError)
          expect(
            () =>
              new StorageUploader({
                storageURL: host,
                wallet,
                fetchClient,
                responseTimeoutMs: value as number
              })
          ).toThrow(RangeError)
        }
      }
    )

    it.each([1, 2_147_483_647])('accepts the supported timer boundary %i', timeoutMs => {
      expect(
        () =>
          new StorageUploader({
            storageURL: host,
            wallet,
            requestTimeoutMs: timeoutMs,
            responseTimeoutMs: timeoutMs
          })
      ).not.toThrow()
    })
  })
})
