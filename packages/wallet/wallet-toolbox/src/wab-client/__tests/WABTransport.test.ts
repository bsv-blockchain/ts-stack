import { TelemetryEvent, WalletInterface } from '@bsv/sdk'
import { CWIStyleWalletManager, UMPTokenInteractor } from '../../CWIStyleWalletManager'
import { WABAccountContinuityError, WalletAuthenticationManager } from '../../WalletAuthenticationManager'
import { WABClient } from '../WABClient'
import { WABClientError } from '../WABTransport'
import { DevConsoleInteractor } from '../auth-method-interactors/DevConsoleInteractor'
import { DemoPhoneInteractor, TwilioPhoneInteractor } from '../auth-method-interactors/TwilioPhoneInteractor'

function jsonResponse(value: unknown, status: number = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  })
}

describe('WAB transport hardening', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('rejects malformed URLs, invalid limits, and missing fetch implementations', () => {
    expect(() => new WABClient('not-an-absolute-url')).toThrow('absolute URL')
    expect(() => new WABClient('https://wab.example', { timeoutMs: 0 })).toThrow('timeoutMs')
    expect(() => new WABClient('https://wab.example', { maxRequestBytes: 1.5 })).toThrow('maxRequestBytes')
    expect(() => new WABClient('https://wab.example', { maxResponseBytes: Number.MAX_SAFE_INTEGER })).toThrow(
      'maxResponseBytes'
    )
    expect(() => new WABClient('https://wab.example', { fetch: 1 as unknown as typeof globalThis.fetch })).toThrow(
      'fetch implementation'
    )
  })

  it('requires HTTPS except for local development', () => {
    expect(() => new WABClient('http://wab.example')).toThrow(WABClientError)
    expect(() => new WABClient('https://user:password@wab.example')).toThrow(WABClientError)
    expect(() => new WABClient('http://localhost:3000')).not.toThrow()
  })

  it('normalizes root and repeated trailing slashes without hanging or duplicating separators', async () => {
    const rootFetch = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
      jsonResponse({ success: true })
    )
    await new WABClient('https://wab.example/', { fetch: rootFetch }).getInfo()
    expect(rootFetch).toHaveBeenCalledWith('https://wab.example/info', expect.any(Object))

    const nestedFetch = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
      jsonResponse({ success: true })
    )
    await new WABClient('https://wab.example/customer///', { fetch: nestedFetch }).getInfo()
    expect(nestedFetch).toHaveBeenCalledWith('https://wab.example/customer/info', expect.any(Object))
  })

  it.each(['https://wab.example', 'https://wab.example/', 'https://wab.example///'])(
    'never duplicates the path separator for auth requests to %s',
    async serverUrl => {
      const fetchClient = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
        jsonResponse({ success: true })
      )
      const client = new WABClient(serverUrl, { fetch: fetchClient })

      await client.startAuthMethod(new TwilioPhoneInteractor(), 'a'.repeat(64), { phoneNumber: '+15555550123' })

      expect(fetchClient).toHaveBeenCalledWith('https://wab.example/auth/start', expect.any(Object))
    }
  )

  it('selects the advertised demo method explicitly and keeps the phone payload contract', async () => {
    const fetchClient = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
      jsonResponse({ success: true })
    )
    const client = new WABClient('https://wab.example/demo', { fetch: fetchClient })
    const demo = new DemoPhoneInteractor()
    await expect(client.startAuthMethod(demo, 'a'.repeat(64), { phoneNumber: 'invalid' })).rejects.toThrow(
      'canonical E.164'
    )
    expect(fetchClient).not.toHaveBeenCalled()
    await client.startAuthMethod(demo, 'a'.repeat(64), { phoneNumber: '+15555550123' })
    expect(JSON.parse(String(fetchClient.mock.calls[0][1]?.body))).toMatchObject({
      methodType: 'DemoPhone',
      payload: { phoneNumber: '+15555550123' }
    })
    expect(new TwilioPhoneInteractor().methodType).toBe('TwilioPhone')
  })

  it('requires canonical E.164 phone identity before sending authentication', async () => {
    const fetchClient = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
      jsonResponse({ success: true })
    )
    const client = new WABClient('https://wab.example', { fetch: fetchClient })
    const twilio = new TwilioPhoneInteractor()

    await expect(client.startAuthMethod(twilio, 'a'.repeat(64), { phoneNumber: '(555) 555-0123' })).rejects.toThrow(
      'canonical E.164'
    )
    expect(fetchClient).not.toHaveBeenCalled()

    await expect(
      client.startAuthMethod(twilio, 'a'.repeat(64), { phoneNumber: ' +15555550123 ' })
    ).resolves.toMatchObject({ success: true })
    const sent = JSON.parse(String(fetchClient.mock.calls[0][1]?.body)) as {
      payload: { phoneNumber: string }
    }
    expect(sent.payload.phoneNumber).toBe('+15555550123')
  })

  it('enforces a hard timeout and a bounded response', async () => {
    const stalledFetch = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(
      async () => await new Promise<Response>(() => {})
    )
    const stalled = new WABClient('https://wab.example', {
      fetch: stalledFetch,
      timeoutMs: 5
    })

    await expect(stalled.getInfo()).rejects.toMatchObject({
      code: 'WAB_TIMEOUT',
      retryable: true
    })

    const oversized = new WABClient('https://wab.example', {
      fetch: jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
        jsonResponse({ data: 'x'.repeat(200) })
      ),
      maxResponseBytes: 64
    })
    await expect(oversized.getInfo()).rejects.toMatchObject({
      code: 'WAB_RESPONSE_TOO_LARGE',
      retryable: false
    })

    const arrayResponse = new WABClient('https://wab.example', {
      fetch: jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
        jsonResponse([])
      )
    })
    await expect(arrayResponse.getInfo()).rejects.toMatchObject({
      code: 'WAB_INVALID_RESPONSE',
      retryable: true
    })

    const fetchClient = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
      jsonResponse({ success: true })
    )
    const oversizedRequest = new WABClient('https://wab.example', {
      fetch: fetchClient,
      maxRequestBytes: 64
    })
    await expect(
      oversizedRequest.startShareAuth('DevConsole', 'a'.repeat(64), { diagnostic: 'x'.repeat(200) })
    ).rejects.toMatchObject({
      code: 'WAB_REQUEST_TOO_LARGE',
      retryable: false
    })
    expect(fetchClient).not.toHaveBeenCalled()
  })

  it('rejects declared and buffered response sizes before parsing', async () => {
    const declared = new WABClient('https://wab.example', {
      fetch: jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(
        async () =>
          new Response('{"success":true}', {
            headers: { 'content-length': '1000' }
          })
      ),
      maxResponseBytes: 64
    })
    await expect(declared.getInfo()).rejects.toMatchObject({ code: 'WAB_RESPONSE_TOO_LARGE' })

    const bufferedResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: null,
      arrayBuffer: async () => new Uint8Array(100).buffer
    } as unknown as Response
    const buffered = new WABClient('https://wab.example', {
      fetch: jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(
        async () => bufferedResponse
      ),
      maxResponseBytes: 64
    })
    await expect(buffered.getInfo()).rejects.toMatchObject({ code: 'WAB_RESPONSE_TOO_LARGE' })
  })

  it('normalizes network failures and timeouts while reading a response body', async () => {
    const networkFailure = new WABClient('https://wab.example', {
      fetch: jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () => {
        throw new TypeError('network unavailable')
      })
    })
    await expect(networkFailure.getInfo()).rejects.toMatchObject({
      code: 'WAB_NETWORK_ERROR',
      message: 'WAB request failed before response.',
      retryable: true
    })

    const stalledBody = new WABClient('https://wab.example', {
      fetch: jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          const signal = init?.signal
          const body = new ReadableStream<Uint8Array>({
            start: controller => {
              signal?.addEventListener('abort', () => {
                controller.error(new Error('response body aborted'))
              })
            }
          })
          return new Response(body)
        }
      ),
      timeoutMs: 5
    })
    await expect(stalledBody.getInfo()).rejects.toMatchObject({
      code: 'WAB_TIMEOUT',
      message: 'WAB request timed out.',
      retryable: true
    })
  })

  it('rejects every non-serializable request and malformed response form', async () => {
    const fetchClient = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
      jsonResponse({ success: true })
    )
    const client = new WABClient('https://wab.example', { fetch: fetchClient })
    const circular: Record<string, unknown> = {}
    circular.self = circular

    await expect(
      client.transport.request('/test', {
        operation: 'circular-request',
        body: circular
      })
    ).rejects.toMatchObject({
      code: 'WAB_INVALID_REQUEST',
      retryable: false
    })
    await expect(
      client.transport.request('/test', {
        operation: 'undefined-request',
        body: (() => undefined) as unknown
      })
    ).rejects.toMatchObject({
      code: 'WAB_INVALID_REQUEST',
      retryable: false
    })
    expect(fetchClient).not.toHaveBeenCalled()

    const malformedJson = new WABClient('https://wab.example', {
      fetch: jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(
        async () =>
          new Response('{not-json', {
            headers: { 'Content-Type': 'application/json' }
          })
      )
    })
    await expect(malformedJson.getInfo()).rejects.toMatchObject({
      code: 'WAB_INVALID_RESPONSE',
      message: 'WAB response was not valid JSON.'
    })

    const failedBody = new WABClient('https://wab.example', {
      fetch: jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(
        async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start: controller => {
                controller.error(new Error('body read failed'))
              }
            })
          )
      )
    })
    await expect(failedBody.getInfo()).rejects.toMatchObject({
      code: 'WAB_INVALID_RESPONSE',
      message: 'WAB response read failed.'
    })
  })

  it('serializes typed request bytes without rewriting opaque response objects', async () => {
    const historicalTx = JSON.parse(JSON.stringify(new Uint8Array([4, 5, 6])))
    const fetchClient = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
      jsonResponse({ tx: historicalTx })
    )
    const client = new WABClient('https://wab.example', { fetch: fetchClient })

    const result = await client.transport.request<{ tx: Record<string, number> }>('/test', {
      operation: 'byte-compatibility',
      body: { transaction: new Uint8Array([1, 2, 3]) }
    })

    expect(JSON.parse(String(fetchClient.mock.calls[0][1]?.body))).toEqual({ transaction: [1, 2, 3] })
    expect(result.tx).toEqual(historicalTx)
  })

  it('sends correlation IDs without telemetry and preserves request context on errors', async () => {
    const fetchClient = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
      jsonResponse({ message: 'not found' }, 404)
    )
    const client = new WABClient('https://wab.example/customer', { fetch: fetchClient })

    await expect(client.getInfo()).rejects.toMatchObject({
      code: 'WAB_ENDPOINT_MISMATCH',
      status: 404,
      retryable: false,
      operation: 'get-info',
      route: '/info',
      endpointMarkerPresent: false,
      responseCorrelationMatched: false,
      correlationId: expect.stringMatching(/^[a-f0-9]{32}$/)
    })

    const headers = fetchClient.mock.calls[0][1]?.headers as Record<string, string>
    expect(headers['X-Correlation-ID']).toMatch(/^[a-f0-9]{32}$/)
  })

  it('replaces an unsafe correlation ID produced by a custom factory', async () => {
    const fetchClient = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(async () =>
      jsonResponse({ success: true })
    )
    const client = new WABClient('https://wab.example', {
      fetch: fetchClient,
      telemetry: {
        correlationIdFactory: () => ' unsafe correlation '
      }
    })

    await client.getInfo()

    const headers = fetchClient.mock.calls[0][1]?.headers as Record<string, string>
    expect(headers['X-Correlation-ID']).toMatch(/^[a-f0-9]{32}$/)
  })

  it('distinguishes a WAB application 404 from an incompatible endpoint', async () => {
    let requestCorrelationId = ''
    const fetchClient = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string>
        requestCorrelationId = headers['X-Correlation-ID']
        return jsonResponse({ error: { code: 'WAB_ROUTE_NOT_FOUND' } }, 404, {
          'X-WAB-Service': 'wab-server',
          'X-Correlation-ID': requestCorrelationId
        })
      }
    )
    const client = new WABClient('https://wab.example', { fetch: fetchClient })

    const request = client.getInfo()
    await expect(request).rejects.toMatchObject({
      code: 'WAB_HTTP_ERROR',
      status: 404,
      operation: 'get-info',
      endpointMarkerPresent: true,
      responseCorrelationMatched: true
    })
    await request.catch((error: WABClientError) => {
      expect(error.correlationId).toBe(requestCorrelationId)
    })
  })

  it('never includes request secrets in WAB or account-continuity telemetry', async () => {
    const events: TelemetryEvent[] = []
    const secretPhone = '+15555550123'
    const secretOtp = '928441'
    const existingPresentationKey = 'b'.repeat(64)
    let temporaryPresentationKey = ''

    const fetchClient = jest.fn<ReturnType<typeof globalThis.fetch>, Parameters<typeof globalThis.fetch>>(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const request = JSON.parse(String(init?.body)) as {
          presentationKey: string
        }
        if (temporaryPresentationKey.length === 0) {
          temporaryPresentationKey = request.presentationKey
          return jsonResponse({ success: true })
        }
        return jsonResponse({
          success: true,
          presentationKey: existingPresentationKey
        })
      }
    )

    const telemetry = {
      sink: {
        capture: (event: Readonly<TelemetryEvent>): void => {
          events.push(event)
        }
      },
      minimumSeverity: 'debug' as const,
      correlationIdFactory: () => 'support-correlation'
    }
    const wabClient = new WABClient('https://wab.example', {
      fetch: fetchClient,
      telemetry
    })
    const interactor: UMPTokenInteractor = {
      findByPresentationKeyHash: jest.fn(async () => undefined),
      findByRecoveryKeyHash: jest.fn(async () => undefined),
      buildAndSend: jest.fn(async () => `${'c'.repeat(64)}.0`)
    }
    const walletBuilder = async (): Promise<WalletInterface> => Object.create(null) as WalletInterface
    const manager = new WalletAuthenticationManager(
      'admin.example',
      walletBuilder,
      interactor,
      async (): Promise<true> => true,
      async () => 'password',
      wabClient,
      new DevConsoleInteractor(),
      undefined,
      { telemetry }
    )

    await manager.startAuth({ phoneNumber: secretPhone })
    await expect(
      manager.completeAuth({
        phoneNumber: secretPhone,
        otp: secretOtp
      })
    ).rejects.toBeInstanceOf(WABAccountContinuityError)

    expect(manager.authenticationFlow).toBe('unknown')
    expect(temporaryPresentationKey).toMatch(/^[0-9a-f]{64}$/)

    const serialized = JSON.stringify(events)
    expect(serialized).not.toContain(secretPhone)
    expect(serialized).not.toContain(secretOtp)
    expect(serialized).not.toContain(temporaryPresentationKey)
    expect(serialized).not.toContain(existingPresentationKey)
    expect(serialized).toContain('support-correlation')
    expect(serialized).toContain('account-continuity.mismatch')
  })

  it('rejects contradictory WAB account-continuity signals before UMP lookup', async () => {
    const wabClient = {
      startAuthMethod: jest.fn(async () => ({ success: true })),
      completeAuthMethod: jest.fn(async (_method: unknown, temporaryPresentationKey: string) => ({
        success: true,
        presentationKey: `${temporaryPresentationKey[0] === '0' ? '1' : '0'}${temporaryPresentationKey.slice(1)}`,
        accountStatus: 'existing-user',
        existingUser: false
      }))
    } as unknown as WABClient
    const lookup = jest.fn(async () => undefined)
    const interactor: UMPTokenInteractor = {
      findByPresentationKeyHash: lookup,
      findByRecoveryKeyHash: jest.fn(async () => undefined),
      buildAndSend: jest.fn(async () => `${'c'.repeat(64)}.0`)
    }
    const manager = new WalletAuthenticationManager(
      'admin.example',
      async (): Promise<WalletInterface> => Object.create(null) as WalletInterface,
      interactor,
      async (): Promise<true> => true,
      async () => 'password',
      wabClient,
      new DevConsoleInteractor()
    )

    await manager.startAuth({})
    await expect(manager.completeAuth({})).rejects.toBeInstanceOf(WABAccountContinuityError)
    expect(lookup).not.toHaveBeenCalled()
    expect(manager.authenticationFlow).toBe('unknown')
  })

  it('refuses to resume a pending WAB registration without its original token checkpoint', async () => {
    const existingPresentationKey = 'b'.repeat(64)
    const wabClient = {
      startAuthMethod: jest.fn(async () => ({ success: true })),
      completeAuthMethod: jest.fn(async () => ({
        success: true,
        presentationKey: existingPresentationKey,
        accountStatus: 'existing-user',
        existingUser: true,
        registrationStatus: 'pending'
      })),
      finalizeRegistration: jest.fn(async () => ({ success: true, registrationStatus: 'active' }))
    } as unknown as WABClient
    const interactor: UMPTokenInteractor = {
      findByPresentationKeyHash: jest.fn(async () => undefined),
      findByRecoveryKeyHash: jest.fn(async () => undefined),
      buildAndSend: jest.fn(async () => `${'c'.repeat(64)}.0`)
    }
    const manager = new WalletAuthenticationManager(
      'admin.example',
      async (): Promise<WalletInterface> => Object.create(null) as WalletInterface,
      interactor,
      async (): Promise<true> => true,
      async () => 'password',
      wabClient,
      new DevConsoleInteractor()
    )

    await manager.startAuth({})
    await expect(manager.completeAuth({})).resolves.toBeUndefined()
    expect(manager.authenticationFlow).toBe('new-user')
    expect(wabClient.finalizeRegistration).not.toHaveBeenCalled()

    const basePassword = jest.spyOn(CWIStyleWalletManager.prototype, 'providePassword').mockResolvedValueOnce()
    await expect(manager.providePassword('password')).rejects.toThrow(WABAccountContinuityError)
    expect(basePassword).not.toHaveBeenCalled()
    expect(wabClient.finalizeRegistration).not.toHaveBeenCalled()
  })

  it('repairs pending WAB state after finding an already-published UMP token', async () => {
    const existingPresentationKey = 'd'.repeat(64)
    const finalizeRegistration = jest.fn(async () => ({ success: true, registrationStatus: 'active' }))
    const wabClient = {
      startAuthMethod: jest.fn(async () => ({ success: true })),
      completeAuthMethod: jest.fn(async () => ({
        success: true,
        presentationKey: existingPresentationKey,
        accountStatus: 'existing-user',
        existingUser: true,
        registrationStatus: 'pending'
      })),
      finalizeRegistration
    } as unknown as WABClient
    const interactor: UMPTokenInteractor = {
      findByPresentationKeyHash: jest.fn(async () => ({ currentOutpoint: `${'e'.repeat(64)}.0` }) as any),
      findByRecoveryKeyHash: jest.fn(async () => undefined),
      buildAndSend: jest.fn(async () => `${'f'.repeat(64)}.0`)
    }
    const manager = new WalletAuthenticationManager(
      'admin.example',
      async (): Promise<WalletInterface> => Object.create(null) as WalletInterface,
      interactor,
      async (): Promise<true> => true,
      async () => 'password',
      wabClient,
      new DevConsoleInteractor()
    )

    await manager.startAuth({})
    await expect(manager.completeAuth({})).resolves.toBeUndefined()
    expect(manager.authenticationFlow).toBe('existing-user')
    expect(finalizeRegistration).toHaveBeenCalledWith(existingPresentationKey)
  })

  it('keeps WAB finalization failures non-fatal and rejects invalid lifecycle states', async () => {
    const events: TelemetryEvent[] = []
    const manager = new WalletAuthenticationManager(
      'admin.example',
      async (): Promise<WalletInterface> => Object.create(null) as WalletInterface,
      {
        findByPresentationKeyHash: jest.fn(async () => undefined),
        findByRecoveryKeyHash: jest.fn(async () => undefined),
        buildAndSend: jest.fn(async () => `${'a'.repeat(64)}.0`)
      },
      async (): Promise<true> => true,
      async () => 'password',
      {
        finalizeRegistration: jest.fn(async () => {
          throw new Error('network unavailable')
        })
      } as unknown as WABClient,
      new DevConsoleInteractor(),
      undefined,
      { telemetry: { sink: { capture: event => void events.push(event) }, minimumSeverity: 'debug' } }
    )
    manager.authenticationFlow = 'new-user'
    ;(manager as any).pendingRegistrationPresentationKey = 'a'.repeat(64)
    jest.spyOn(CWIStyleWalletManager.prototype, 'providePassword').mockResolvedValueOnce()

    await expect(manager.providePassword('password')).resolves.toBeUndefined()
    expect(JSON.stringify(events)).toContain('registration-finalize.deferred')

    const readRegistrationStatus = (manager as any).readRegistrationStatus.bind(manager)
    expect(() => readRegistrationStatus({ registrationStatus: 'unknown' })).toThrow(WABAccountContinuityError)
  })

  it('keeps every unacknowledged registration-finalization response retryable', async () => {
    const events: TelemetryEvent[] = []
    const finalizeRegistration = jest
      .fn()
      .mockResolvedValueOnce({ success: false, message: 'finalization rejected' })
      .mockResolvedValueOnce({ success: true, registrationStatus: 'pending' })
    const manager = new WalletAuthenticationManager(
      'admin.example',
      async (): Promise<WalletInterface> => Object.create(null) as WalletInterface,
      {
        findByPresentationKeyHash: jest.fn(async () => undefined),
        findByRecoveryKeyHash: jest.fn(async () => undefined),
        buildAndSend: jest.fn(async () => `${'a'.repeat(64)}.0`)
      },
      async (): Promise<true> => true,
      async () => 'password',
      { finalizeRegistration } as unknown as WABClient,
      new DevConsoleInteractor(),
      undefined,
      { telemetry: { sink: { capture: event => void events.push(event) }, minimumSeverity: 'debug' } }
    )
    jest.spyOn(CWIStyleWalletManager.prototype, 'providePassword').mockResolvedValue()

    manager.authenticationFlow = 'new-user'
    await expect(manager.providePassword('password')).resolves.toBeUndefined()
    expect(finalizeRegistration).not.toHaveBeenCalled()
    await expect((manager as any).finalizePendingRegistration()).resolves.toBeUndefined()

    ;(manager as any).pendingRegistrationPresentationKey = 'a'.repeat(64)
    await expect((manager as any).finalizePendingRegistration()).resolves.toBeUndefined()
    await expect((manager as any).finalizePendingRegistration()).resolves.toBeUndefined()

    expect(finalizeRegistration).toHaveBeenCalledTimes(2)
    expect(events.filter(event => event.name.endsWith('registration-finalize.deferred'))).toHaveLength(2)
    manager.authenticationFlow = 'existing-user'
    expect((manager as any).describeContinuity('new-user', 'active')).toBe('ump-existing')
  })

  it('maps the legacy existingUser signal without a nested status expression', () => {
    const interactor: UMPTokenInteractor = {
      findByPresentationKeyHash: jest.fn(async () => undefined),
      findByRecoveryKeyHash: jest.fn(async () => undefined),
      buildAndSend: jest.fn(async () => `${'c'.repeat(64)}.0`)
    }
    const manager = new WalletAuthenticationManager(
      'admin.example',
      async (): Promise<WalletInterface> => Object.create(null) as WalletInterface,
      interactor,
      async (): Promise<true> => true,
      async () => 'password',
      new WABClient('https://wab.example'),
      new DevConsoleInteractor()
    )
    const inferAccountStatus = (
      manager as unknown as {
        inferAccountStatus: (
          result: { presentationKey: string; existingUser?: boolean },
          temporaryPresentationKey: string
        ) => 'new-user' | 'existing-user'
      }
    ).inferAccountStatus.bind(manager)
    const temporaryPresentationKey = 'a'.repeat(64)

    expect(inferAccountStatus({ presentationKey: 'b'.repeat(64), existingUser: true }, temporaryPresentationKey)).toBe(
      'existing-user'
    )
    expect(
      inferAccountStatus({ presentationKey: temporaryPresentationKey, existingUser: false }, temporaryPresentationKey)
    ).toBe('new-user')
  })
})
