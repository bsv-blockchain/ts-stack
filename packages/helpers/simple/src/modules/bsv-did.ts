import { createPublicHTTPSFetch } from '@bsv/sdk'

const DEFAULT_RESOLVER = 'https://did.bsvblockchain.com'
const MAX_RESPONSE_BYTES = 1024 * 1024
const REQUEST_TIMEOUT_MS = 35_000
const TXID = /^[0-9a-f]{64}$/
const ERRORS = {
  400: 'invalidDid',
  404: 'notFound',
  410: 'deactivated',
  500: 'internalError',
  501: 'methodNotSupported',
  502: 'invalidDidData',
  503: 'serviceUnavailable'
} as const

export interface BsvDidResolutionOptions {
  /** Public HTTPS base URL of a trusted did:bsv resolver. */
  resolverUrl?: string
  /** Document transaction ID. Omit to request the current version. */
  versionId?: string
  /**
   * Network the resolver must report in `X-DID-BSV-Network`. A DID has no
   * network marker, so a test-network document looks like a mainnet one.
   */
  network?: BsvDidNetwork
  signal?: AbortSignal
}

/** Networks named by the reference resolver. Only `main` establishes a did:bsv DID. */
export type BsvDidNetwork = 'main' | 'test' | 'stn'

const NETWORKS: ReadonlySet<string> = new Set(['main', 'test', 'stn'])

/** Resolver claims. The client checks the envelope but does not verify chain evidence. */
export interface BsvDidResolutionResult {
  didDocument: (Record<string, unknown> & { id: string }) | null
  didResolutionMetadata: {
    error?: (typeof ERRORS)[keyof typeof ERRORS]
    reason?: string
    blockHeight?: number
    contentType?: string
  }
  didDocumentMetadata: {
    versionId?: string
    /** Current status, including when a historical document was requested. */
    deactivated?: boolean
    pendingUpdate?: boolean
    [field: string]: unknown
  }
}

function resolutionUrl(did: string, resolverUrl: string, versionId?: string): URL {
  if (typeof did !== 'string' || !/^did:bsv:[0-9a-f]{64}$/.test(did)) {
    throw new TypeError('Expected a bare did:bsv identifier')
  }
  if (versionId !== undefined && (typeof versionId !== 'string' || !TXID.test(versionId))) {
    throw new TypeError('Expected a document transaction ID')
  }
  if (typeof resolverUrl !== 'string' || resolverUrl.length > 2048) {
    throw new TypeError('Invalid resolver URL')
  }
  const target = new URL(resolverUrl)
  if (
    target.protocol !== 'https:' ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  ) {
    throw new TypeError(
      'Expected a public HTTPS resolver URL without credentials, query or fragment'
    )
  }
  target.pathname = target.pathname.replace(/\/$/, '') + '/1.0/identifiers/' + did
  if (versionId !== undefined) target.searchParams.set('versionId', versionId)
  return target
}

async function readResult(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing did:bsv resolver response body')
  const cancel = (): void => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    const length = response.headers.get('content-length')
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_RESPONSE_BYTES)) {
      throw new RangeError('Oversized did:bsv resolver response')
    }
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let size = 0
    let body = ''
    while (true) {
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) throw new RangeError('Oversized did:bsv resolver response')
      body += decoder.decode(value, { stream: true })
    }
    return JSON.parse(body + decoder.decode()) as unknown
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid did:bsv resolver response')
}

function checkResolutionMetadata(info: Record<string, unknown>, status: number): void {
  check(info.reason === undefined || typeof info.reason === 'string')
  check(info.contentType === undefined || typeof info.contentType === 'string')
  check(
    info.blockHeight === undefined ||
      (typeof info.blockHeight === 'number' &&
        Number.isSafeInteger(info.blockHeight) &&
        info.blockHeight >= 0)
  )
  if (status === 200) {
    check(info.error === undefined)
  } else {
    check(
      Object.prototype.hasOwnProperty.call(ERRORS, status) &&
        info.error === ERRORS[status as keyof typeof ERRORS]
    )
  }
}

function checkResult(
  value: unknown,
  status: number,
  did: string,
  versionId?: string
): asserts value is BsvDidResolutionResult {
  check(record(value))
  const { didDocument: doc, didResolutionMetadata: info, didDocumentMetadata: meta } = value
  check(record(info) && record(meta))
  checkResolutionMetadata(info, status)
  if (status !== 200 && status !== 410) {
    check(doc === null && Object.keys(meta).length === 0)
    return
  }

  check(record(doc) && doc.id === did)
  check(typeof meta.versionId === 'string' && TXID.test(meta.versionId))
  check(versionId === undefined || meta.versionId === versionId)
  check(meta.pendingUpdate === undefined || typeof meta.pendingUpdate === 'boolean')
  check(meta.deactivated === undefined || typeof meta.deactivated === 'boolean')
  // A historical request can succeed after revocation. The current lookup returns 410.
  if (status === 410) check(meta.deactivated === true)
  if (status === 200 && versionId === undefined) check(meta.deactivated !== true)
}

/** Resolve a did:bsv document remotely without using the wallet's keys or credentials. */
export async function resolveBsvDID(
  did: string,
  {
    resolverUrl = DEFAULT_RESOLVER,
    versionId,
    network = 'main',
    signal
  }: BsvDidResolutionOptions = {}
): Promise<BsvDidResolutionResult> {
  if (!NETWORKS.has(network)) throw new TypeError('Expected network main, test or stn')
  const target = resolutionUrl(did, resolverUrl, versionId)
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  deadline.throwIfAborted()
  const request = createPublicHTTPSFetch(target.origin)
  const response = await request(target, {
    headers: { Accept: 'application/did+ld+json' },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    cache: 'no-store',
    signal: deadline
  })
  const result = await readResult(response, deadline)
  const served = response.headers.get('x-did-bsv-network')
  if (served !== network) {
    throw new Error(`did:bsv resolver network is ${served ?? 'not reported'}, expected ${network}`)
  }
  checkResult(result, response.status, did, versionId)
  return result
}
