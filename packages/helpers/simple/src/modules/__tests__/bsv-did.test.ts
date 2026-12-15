import { createPublicHTTPSFetch } from '@bsv/sdk'
import type { WalletCore } from '../../core/WalletCore'
import { createDIDMethods } from '../did'

jest.mock('@bsv/sdk', () => ({
  ...jest.requireActual('@bsv/sdk'),
  createPublicHTTPSFetch: jest.fn()
}))

const did = 'did:bsv:' + 'a'.repeat(64)
const versionId = 'b'.repeat(64)
const active = {
  didDocument: { id: did, authentication: [did + '#rotated'] },
  didDocumentMetadata: { versionId },
  didResolutionMetadata: { contentType: 'application/did+ld+json', blockHeight: 123 }
}
const revoked = { ...active, didDocumentMetadata: { versionId, deactivated: true } }
const request = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
const wallet = createDIDMethods({} as WalletCore)

function respond(body: unknown, status = 200, network: string | null = 'main'): void {
  const headers = network === null ? undefined : { 'X-DID-BSV-Network': network }
  request.mockResolvedValueOnce(Response.json(body, { status, headers }))
}

beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(createPublicHTTPSFetch).mockReturnValue(request)
})

describe('wallet.resolveBsvDID', () => {
  it('keeps did:key resolution offline and only sends the requested identifier', async () => {
    expect(wallet.resolveDID(did).didResolutionMetadata.error).toBe('methodNotSupported')
    expect(createPublicHTTPSFetch).not.toHaveBeenCalled()
    respond(active)
    await expect(wallet.resolveBsvDID(did)).resolves.toEqual(active)
    expect(createPublicHTTPSFetch).toHaveBeenCalledWith('https://did.bsvblockchain.com')
    const [target, init] = request.mock.calls[0]
    expect(String(target)).toBe('https://did.bsvblockchain.com/1.0/identifiers/' + did)
    expect(init).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/did+ld+json' }
    })
  })

  it('keeps current deactivation visible on a successful historical lookup', async () => {
    respond(revoked)
    const resolverUrl = 'https://resolver.example/api/'
    await expect(wallet.resolveBsvDID(did, { resolverUrl, versionId })).resolves.toEqual(revoked)
    expect(createPublicHTTPSFetch).toHaveBeenCalledWith('https://resolver.example')
    expect(String(request.mock.calls[0][0])).toBe(
      resolverUrl + '1.0/identifiers/' + did + '?versionId=' + versionId
    )
  })

  it('returns the last document and the error on HTTP 410', async () => {
    const result = { ...revoked, didResolutionMetadata: { error: 'deactivated' } }
    respond(result, 410)
    await expect(wallet.resolveBsvDID(did)).resolves.toEqual(result)
  })

  it('keeps the mined document when an update is pending', async () => {
    const result = { ...active, didDocumentMetadata: { versionId, pendingUpdate: true } }
    respond(result)
    await expect(wallet.resolveBsvDID(did)).resolves.toEqual(result)
  })

  it.each([
    [400, 'invalidDid'],
    [404, 'notFound'],
    [500, 'internalError'],
    [501, 'methodNotSupported'],
    [502, 'invalidDidData'],
    [503, 'serviceUnavailable']
  ] as const)('preserves the resolver error for HTTP %i', async (status, error) => {
    const result = {
      didDocument: null,
      didDocumentMetadata: {},
      didResolutionMetadata: status === 404 ? { error, reason: 'unconfirmed' } : { error }
    }
    respond(result, status)
    await expect(wallet.resolveBsvDID(did)).resolves.toEqual(result)
  })

  it.each([
    did.toUpperCase(),
    did.slice(1),
    did + '/path',
    did + '?query',
    did + '#key',
    did + '\n'
  ])('rejects non-canonical input before lookup: %s', async input => {
    await expect(wallet.resolveBsvDID(input)).rejects.toThrow(TypeError)
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    'http://example.com',
    'https://user@example.com',
    'https://example.com/?key=1',
    'https://example.com/#fragment'
  ])('rejects invalid resolver base %s', async resolverUrl => {
    await expect(wallet.resolveBsvDID(did, { resolverUrl })).rejects.toThrow(TypeError)
    expect(request).not.toHaveBeenCalled()
  })

  it('rejects oversized resolver URLs before making a request', async () => {
    const resolverUrl = 'https://example.com/' + 'a'.repeat(2048)
    await expect(wallet.resolveBsvDID(did, { resolverUrl })).rejects.toThrow(TypeError)
    expect(request).not.toHaveBeenCalled()
  })

  it('rejects invalid and mismatched document versions', async () => {
    await expect(wallet.resolveBsvDID(did, { versionId: 'latest' })).rejects.toThrow(TypeError)
    expect(request).not.toHaveBeenCalled()
    respond(active)
    await expect(wallet.resolveBsvDID(did, { versionId: 'c'.repeat(64) })).rejects.toThrow()
  })

  it.each([
    [200, null],
    [200, { ...active, didResolutionMetadata: { blockHeight: -1 } }],
    [200, { ...active, didDocument: { id: did + 'a' } }],
    [200, { ...active, didDocumentMetadata: { versionId, deactivated: 'false' } }],
    [200, { ...active, didDocumentMetadata: { versionId, pendingUpdate: 1 } }],
    [200, { ...active, didResolutionMetadata: { error: 'notFound' } }],
    [200, revoked],
    [410, active],
    [404, active],
    [302, active]
  ] as const)('rejects inconsistent or malformed responses (HTTP %i)', async (status, body) => {
    respond(body, status)
    await expect(wallet.resolveBsvDID(did)).rejects.toThrow()
  })

  it('rejects a response from a resolver that does not name the expected network', async () => {
    respond(active, 200, null)
    await expect(wallet.resolveBsvDID(did)).rejects.toThrow('network')
    respond(active, 200, 'test')
    await expect(wallet.resolveBsvDID(did)).rejects.toThrow('network')
    respond(active, 404, 'test')
    await expect(wallet.resolveBsvDID(did)).rejects.toThrow('network')
  })

  it('resolves on a test network only when the caller asks for it', async () => {
    const resolverUrl = 'https://test-resolver.example'
    respond(active, 200, 'test')
    await expect(wallet.resolveBsvDID(did, { resolverUrl, network: 'test' })).resolves.toEqual(
      active
    )
    respond(active, 200, 'main')
    await expect(wallet.resolveBsvDID(did, { resolverUrl, network: 'test' })).rejects.toThrow(
      'network'
    )
    await expect(
      wallet.resolveBsvDID(did, { network: 'regtest' as unknown as 'test' })
    ).rejects.toThrow(TypeError)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('rejects invalid JSON and network errors instead of reporting an unknown DID', async () => {
    request.mockResolvedValueOnce(new Response(null))
    await expect(wallet.resolveBsvDID(did)).rejects.toThrow('Missing')
    request.mockResolvedValueOnce(new Response('<html>unavailable</html>', { status: 503 }))
    await expect(wallet.resolveBsvDID(did)).rejects.toThrow()
    request.mockRejectedValueOnce(new Error('offline'))
    await expect(wallet.resolveBsvDID(did)).rejects.toThrow('offline')
  })

  it('rejects oversized responses with or without a declared length', async () => {
    request.mockResolvedValueOnce(
      new Response('{}', { headers: { 'content-length': '999999999' } })
    )
    request.mockResolvedValueOnce(new Response('x'.repeat(1024 * 1024 + 1)))
    await expect(wallet.resolveBsvDID(did)).rejects.toThrow(RangeError)
    await expect(wallet.resolveBsvDID(did)).rejects.toThrow(RangeError)
  })

  it('preserves the original rejection if stream cleanup fails', async () => {
    const body = new ReadableStream({
      cancel: async () => {
        throw new Error('Already closed')
      }
    })
    request.mockResolvedValueOnce(new Response(body, { headers: { 'content-length': 'invalid' } }))
    await expect(wallet.resolveBsvDID(did)).rejects.toThrow(RangeError)
  })

  it('honours cancellation before lookup and during the response body', async () => {
    await expect(wallet.resolveBsvDID(did, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError'
    })
    expect(request).not.toHaveBeenCalled()
    const controller = new AbortController()
    const cancel = jest.fn()
    request.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })))
    const lookup = wallet.resolveBsvDID(did, { signal: controller.signal })
    await new Promise(resolve => setImmediate(resolve))
    controller.abort()
    await expect(lookup).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancel).toHaveBeenCalled()
  })
})
