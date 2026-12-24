import type { PrimaryHandoffPlan } from '../PrimaryHandoffControl'
import {
  isPrimaryHandoffMethod,
  primaryHandoffCapabilities,
  primaryHandoffRequestBytes,
  primaryHandoffResponseBytes,
  type PrimaryHandoffMethod
} from './PrimaryHandoffProtocol'
import { StorageKnex } from '../StorageKnex'
import { KnexSyncTransferStore } from './KnexSyncTransferStore'
import {
  decodeSyncTransfer,
  encodeSyncTransfer,
  syncTransferDigest,
  SYNC_TRANSFER_MAX_BYTES,
  SYNC_TRANSFER_PART_BYTES
} from './SyncTransfer'
import { syncChunkBinary, tableRowsBinary } from './syncChunkBinary'
/**
 * StorageServer.ts
 *
 * A server-side class that "has a" local WalletStorage (like a StorageKnex instance),
 * and exposes it via a JSON-RPC POST endpoint using Express.
 */

import {
  MakeWalletLogger,
  Telemetry,
  TelemetryConfig,
  TelemetrySpan,
  WalletInterface,
  WalletLoggerInterface
} from '@bsv/sdk'
import express, { Request, Response } from 'express'
import { AuthMiddlewareOptions, AuthRequest, createAuthMiddleware } from '@bsv/auth-express-middleware'
import { createPaymentMiddleware } from '@bsv/payment-express-middleware'
import type { PaymentReplayStore } from '@bsv/payment-express-middleware'
import { Options as RateLimitOptions, rateLimit } from 'express-rate-limit'
import { Wallet } from '../../Wallet'
import { StorageProvider } from '../StorageProvider'
import { WERR_INTERNAL, WERR_INVALID_OPERATION, WERR_NOT_ACTIVE, WERR_UNAUTHORIZED } from '../../sdk/WERR_errors'
import { AuthId, SyncChunk, type RequestSyncChunkArgs } from '../../sdk/WalletStorage.interfaces'
import { EntityTimeStamp } from '../../sdk/types'
import { validateDate, validateEntity, validateEntities, validateSyncChunkEntities } from './entityValidationHelpers'
import { WalletError } from '../../sdk/WalletError'
import { logWalletError } from '../../WalletLogger'
import { parseTraceparent } from '../../utility/traceContext'
import {
  BINARY_ENCODING,
  BINARY_ENCODING_HEADER,
  BINARY_REQUEST_ENCODING_HEADER,
  decodeBinaryJsonValue,
  stringifyJsonRpc
} from './BinaryJson'
import { authenticatedIdentityKey, configureTrustProxy, rateLimitOptions, TrustProxySetting } from './RateLimitPolicy'
import {
  bodyParserErrorHandler,
  concurrencyLimit,
  configureHttpServer,
  corsPolicy,
  initialDoubleSlashCompatibility,
  profileValue,
  readBodyLimitBytes,
  readResourceLimit,
  readResourceProfile,
  securityHeaders,
  type HttpServerPolicyDefaults,
  type SecurityHeadersOptions
} from './edgePolicy'
import {
  ACTION_BATCH_PACK_ENCODING_HEADER,
  decodeActionBatchPack,
  decompressActionBatchPack,
  supportedActionBatchPackEncodings
} from '../../utility/actionBatchPack'
import { ACTION_BATCH_MAX_PACK_BYTES, ACTION_BATCH_MAX_PACK_ITEMS } from '../methods/actionBatchBlobs'
import { validateSyncProofs } from './validateRpcSyncProofs'
import {
  KnexSnapshotArchiveRpc,
  snapshotArchiveRpcMethods,
  type SnapshotArchiveRpcMethod
} from '../snapshot/archive/KnexSnapshotArchiveRpc'
import {
  KnexRemoteSnapshotSyncRpc,
  remoteSnapshotDestinationRpcMethods,
  type RemoteSnapshotDestinationRpcMethod
} from '../snapshot/KnexRemoteSnapshotSyncRpc'
import { remoteSnapshotSyncRequestBytes, remoteSnapshotSyncResponseBytes } from '../snapshot/RemoteSnapshotSyncProtocol'
import { snapshotArchiveRequestBytes, snapshotArchiveResponseBytes } from '../snapshot/archive/SnapshotArchiveProtocol'

const storageRpcMethods = new Set([
  'abortAction',
  'abortActionBatch',
  'activateNoSendExpiry',
  'armNoSendExpiry',
  'adminStats',
  'beginActionBatch',
  'commitActionBatch',
  'commitActionBatchByDigest',
  'createAction',
  'destroy',
  'extendActionBatch',
  'findCertificatesAuth',
  'findOrInsertSyncStateAuth',
  'getSyncCheckpoint',
  'findOrInsertUser',
  'findOutputBaskets',
  'findOutputBasketsAuth',
  'findOutputsAuth',
  'findProvenTxReqs',
  'getCapabilities',
  'getSettings',
  'getSyncChunk',
  'insertCertificateAuth',
  'internalizeAction',
  'listActions',
  'listCertificates',
  'listOutputs',
  'makeAvailable',
  'migrate',
  'prepareActionBatchCommit',
  'prepareNoSendExpiry',
  'processAction',
  'processSyncChunk',
  'relinquishCertificate',
  'relinquishOutput',
  'renewActionBatch',
  'resumeActionBatch',
  'compareAndSetActive',
  'setActive',
  'updateProvenTxReqWithNewProvenTx'
])

/**
 * Serialize an error for an authenticated network peer without exposing
 * provider, database, filesystem, or other server-internal diagnostics.
 *
 * WalletError subclasses are the storage protocol's explicit public error
 * contract. WERR_INTERNAL and unknown exceptions are deliberately collapsed
 * to the stable default message; operators can still capture the original
 * exception through the explicitly configured server logger and telemetry.
 */
function publicWalletErrorJson(error: unknown): string {
  if (!(error instanceof WalletError) || error.name === 'WERR_INTERNAL' || error.name === 'WERR_UNKNOWN') {
    return WalletError.unknownToJson(new WERR_INTERNAL())
  }
  return WalletError.unknownToJson(error)
}

const authIdRpcMethods = new Set([
  'abortAction',
  'abortActionBatch',
  'activateNoSendExpiry',
  'armNoSendExpiry',
  'beginActionBatch',
  'commitActionBatch',
  'commitActionBatchByDigest',
  'createAction',
  'extendActionBatch',
  'findCertificatesAuth',
  'findOrInsertSyncStateAuth',
  'getSyncCheckpoint',
  'findOutputBaskets',
  'findOutputBasketsAuth',
  'findOutputsAuth',
  'insertCertificateAuth',
  'internalizeAction',
  'listActions',
  'listCertificates',
  'listOutputs',
  'prepareActionBatchCommit',
  'prepareNoSendExpiry',
  'processAction',
  'relinquishCertificate',
  'relinquishOutput',
  'renewActionBatch',
  'resumeActionBatch',
  'compareAndSetActive',
  'setActive'
])

const activeStorageRpcMethods = new Set([
  'abortActionBatch',
  'activateNoSendExpiry',
  'armNoSendExpiry',
  'beginActionBatch',
  'commitActionBatch',
  'commitActionBatchByDigest',
  'extendActionBatch',
  'prepareActionBatchCommit',
  'prepareNoSendExpiry',
  'renewActionBatch',
  'resumeActionBatch',
  'updateProvenTxReqWithNewProvenTx'
])

const topLevelLimitArgument = new Map<string, number>([
  ['listActions', 1],
  ['listCertificates', 1],
  ['listOutputs', 1]
])

const pagedLimitArgument = new Map<string, number>([
  ['findCertificatesAuth', 1],
  ['findOutputBaskets', 1],
  ['findOutputBasketsAuth', 1],
  ['findOutputsAuth', 1],
  ['findProvenTxReqs', 0]
])

const binaryRowResults = new Map<string, 'outputs' | 'provenTxReqs'>([
  ['findOutputsAuth', 'outputs'],
  ['findProvenTxReqs', 'provenTxReqs']
])

interface RpcDispatchResult {
  found: boolean
  result?: unknown
}

/** Copy a result's schema-defined byte fields for the already negotiated binary JSON codec. */
function binaryRpcResult(method: string, result: unknown): unknown {
  if (method === 'getSyncChunk') return syncChunkBinary(result as SyncChunk)
  const table = binaryRowResults.get(method)
  return table != null && Array.isArray(result) ? tableRowsBinary(table, result) : result
}

function requiredAuthenticatedIdentityKey(req: Request): string {
  const identityKey = (req as AuthRequest).auth?.identityKey
  if (typeof identityKey !== 'string' || identityKey.trim() === '' || identityKey === 'unknown') {
    throw new WERR_UNAUTHORIZED('authenticated request identity is required')
  }
  return identityKey
}

function escapeRpcJson(serialized: string): string {
  const escapes: Record<string, string> = { '<': String.raw`\u003c`, '>': String.raw`\u003e`, '&': String.raw`\u0026` }
  return serialized.replace(/[<>&]/g, character => escapes[character])
}

function firstRequestHeader(req: Request, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

export interface WalletStorageServerOptions {
  /** Listener bind host. Omit to retain Node's historical all-interface behavior. */
  host?: string
  port: number
  wallet: Wallet
  monetize: boolean
  calculateRequestPrice?: (req: Request) => number | Promise<number>
  adminIdentityKeys?: string[]
  makeLogger?: MakeWalletLogger
  /**
   * Shared BRC-103 session storage for multi-process or multi-replica servers.
   * Defaults to the auth middleware's in-process SessionManager.
   */
  sessionManager?: AuthMiddlewareOptions['sessionManager']
  /**
   * Authenticated request rate limiting. Defaults to 1,000 requests per
   * identity key per minute. Override the store for shared enforcement across
   * multiple server processes or replicas.
   */
  rateLimit?: Partial<RateLimitOptions>
  /**
   * Pre-authentication IP rate limiting. Defaults to 3,000 requests per minute.
   * Use a shared store when multiple server processes or replicas must enforce
   * one aggregate limit.
   */
  preAuthRateLimit?: Partial<RateLimitOptions>
  /**
   * Explicit Express proxy trust policy. Omit for the secure direct-socket
   * default. Prefer a known hop count, subnet, or predicate; permissive
   * `true` is intentionally unsupported.
   */
  trustProxy?: TrustProxySetting
  /** Exact browser origins allowed to call this server. Omit for public CORS. */
  allowedOrigins?: string[]
  /** Per-process in-flight request ceiling. Defaults to the selected resource profile (24 in standard). */
  maxConcurrentRequests?: number
  /** Node HTTP timeout/connection policy overrides. */
  http?: Partial<HttpServerPolicyDefaults>
  /** Security response-header and CSP overrides. */
  securityHeaders?: SecurityHeadersOptions
  /** Emit one JSON log record for each authenticated RPC. Default: true. */
  logRpcRequests?: boolean
  /** @deprecated Use structured RPC logging. Retained for compatibility. */
  logShortReqs?: boolean
  /**
   * Optional provider-neutral timing for ingress, authentication, RPC
   * authorization, storage dispatch, and response formulation.
   */
  telemetry?: TelemetryConfig
  /** Default item limit inserted for list/find RPC calls that omit one. Default: 1,000. */
  defaultRpcListLimit?: number
  /** Largest caller-selected list/find item limit. Use -1 to disable this operator ceiling. */
  maxRpcListLimit?: number
  /** Largest list/find/sync offset accepted at the RPC edge. Use -1 only for trusted tenants. */
  maxRpcListOffset?: number
  /** Maximum elements in any decoded request array. Use -1 only for trusted callers. */
  maxRpcArrayItems?: number
  /** Maximum serialized JSON-RPC response bytes. Use -1 to disable. */
  maxRpcResponseBytes?: number
  /** Disable the additive durable transfer transport during a mixed-version rollout. Knex only. */
  syncTransfers?: boolean
  /** Disable immutable snapshot archives during a mixed-version rollout. Requires migrated WAL/MySQL storage and snapshotSync. */
  snapshotArchives?: boolean
  /** Durable BRC-105 replay claims for monetized multi-replica deployments. */
  paymentReplayStore?: PaymentReplayStore
}

export class StorageServer {
  private readonly syncTransfers?: KnexSyncTransferStore
  private readonly snapshotArchivesEnabled: boolean
  private snapshotArchives?: KnexSnapshotArchiveRpc
  private readonly remoteSnapshotSyncEnabled: boolean
  private remoteSnapshotSync?: KnexRemoteSnapshotSyncRpc
  private closing?: Promise<void>
  private closed = false
  private readonly app = express()
  private readonly host?: string
  private readonly port: number
  private readonly storage: StorageProvider
  private readonly wallet: Wallet
  private readonly monetize: boolean
  private readonly calculateRequestPrice?: (req: Request) => number | Promise<number>
  private readonly adminIdentityKeys?: string[]
  private readonly makeLogger?: MakeWalletLogger
  private readonly sessionManager?: AuthMiddlewareOptions['sessionManager']
  private readonly rateLimitOptions?: Partial<RateLimitOptions>
  private readonly preAuthRateLimitOptions?: Partial<RateLimitOptions>
  private readonly trustProxy?: TrustProxySetting
  private readonly allowedOrigins?: string[]
  private readonly maxConcurrentRequests: number
  private readonly httpPolicy: HttpServerPolicyDefaults
  private readonly securityHeadersPolicy: SecurityHeadersOptions
  private readonly logRpcRequests: boolean
  private readonly telemetry: Telemetry
  private readonly telemetryConfig?: TelemetryConfig
  private readonly defaultRpcListLimit: number
  private readonly maxRpcListLimit: number
  private readonly maxRpcListOffset: number
  private readonly maxRpcArrayItems: number
  private readonly maxRpcResponseBytes: number
  private readonly paymentReplayStore?: PaymentReplayStore

  constructor(storage: StorageProvider, options: WalletStorageServerOptions) {
    this.storage = storage
    this.host = options.host
    this.port = options.port
    this.wallet = options.wallet
    this.monetize = options.monetize
    this.calculateRequestPrice = options.calculateRequestPrice
    this.adminIdentityKeys = options.adminIdentityKeys
    this.makeLogger = options.makeLogger
    this.sessionManager = options.sessionManager
    this.rateLimitOptions = options.rateLimit
    this.preAuthRateLimitOptions = options.preAuthRateLimit
    this.trustProxy = options.trustProxy
    this.allowedOrigins = options.allowedOrigins
    const profile = readResourceProfile('WALLET_STORAGE')
    this.maxConcurrentRequests =
      options.maxConcurrentRequests ??
      readResourceLimit(
        'WALLET_STORAGE',
        'MAX_CONCURRENT_REQUESTS',
        profileValue(profile, { small: 8, standard: 24, highThroughput: 96 })
      )
    this.httpPolicy = {
      requestTimeoutMs: 2 * 60 * 1000,
      headersTimeoutMs: 15_000,
      keepAliveTimeoutMs: 5_000,
      socketTimeoutMs: 2 * 60 * 1000,
      maxRequestsPerSocket: 1_000,
      ...options.http
    }
    this.securityHeadersPolicy = options.securityHeaders ?? {}
    this.logRpcRequests = options.logRpcRequests ?? true
    this.telemetryConfig = options.telemetry
    this.telemetry = new Telemetry(options.telemetry)
    this.paymentReplayStore = options.paymentReplayStore
    this.defaultRpcListLimit =
      options.defaultRpcListLimit ??
      readResourceLimit(
        'WALLET_STORAGE',
        'RPC_DEFAULT_LIST_LIMIT',
        profileValue(profile, { small: 500, standard: 1_000, highThroughput: 1_000 })
      )
    this.maxRpcListLimit =
      options.maxRpcListLimit ??
      readResourceLimit(
        'WALLET_STORAGE',
        'RPC_MAX_LIST_LIMIT',
        profileValue(profile, { small: 500, standard: 1_000, highThroughput: 5_000 })
      )
    this.maxRpcListOffset =
      options.maxRpcListOffset ??
      readResourceLimit(
        'WALLET_STORAGE',
        'RPC_MAX_LIST_OFFSET',
        profileValue(profile, { small: 100_000, standard: 1_000_000, highThroughput: 10_000_000 })
      )
    this.maxRpcArrayItems =
      options.maxRpcArrayItems ??
      readResourceLimit(
        'WALLET_STORAGE',
        'RPC_MAX_ARRAY_ITEMS',
        profileValue(profile, { small: 250_000, standard: 1_000_000, highThroughput: 4_000_000 })
      )
    this.maxRpcResponseBytes =
      options.maxRpcResponseBytes ??
      readResourceLimit(
        'WALLET_STORAGE',
        'RPC_MAX_RESPONSE_BYTES',
        profileValue(profile, {
          small: 4 * 1024 * 1024,
          standard: 8 * 1024 * 1024,
          highThroughput: 32 * 1024 * 1024
        })
      )
    if (
      this.defaultRpcListLimit !== -1 &&
      this.maxRpcListLimit !== -1 &&
      this.defaultRpcListLimit > this.maxRpcListLimit
    ) {
      throw new RangeError('defaultRpcListLimit must not exceed maxRpcListLimit')
    }
    if (!Number.isSafeInteger(this.maxRpcListOffset) || this.maxRpcListOffset < -1) {
      throw new RangeError('maxRpcListOffset must be -1 or a non-negative safe integer')
    }

    const jsonBodyLimit = readBodyLimitBytes(
      'WALLET_STORAGE_JSON',
      profileValue(profile, {
        small: 2 * 1024 * 1024,
        standard: 8 * 1024 * 1024,
        highThroughput: 32 * 1024 * 1024
      })
    )
    this.snapshotArchivesEnabled =
      options.snapshotArchives !== false &&
      jsonBodyLimit >= snapshotArchiveRequestBytes &&
      (this.maxRpcResponseBytes === -1 || this.maxRpcResponseBytes >= snapshotArchiveResponseBytes)
    this.snapshotArchives = this.createSnapshotArchiveRpc()
    this.remoteSnapshotSyncEnabled =
      options.snapshotArchives !== false &&
      options.syncTransfers !== false &&
      jsonBodyLimit >= remoteSnapshotSyncRequestBytes &&
      (this.maxRpcResponseBytes === -1 || this.maxRpcResponseBytes >= remoteSnapshotSyncResponseBytes)
    this.remoteSnapshotSync = this.createRemoteSnapshotSyncRpc()
    // Keep legacy configurations working when their envelopes cannot fit even a minimum part.
    if (
      options.syncTransfers !== false &&
      storage instanceof StorageKnex &&
      jsonBodyLimit >= 4096 &&
      (this.maxRpcResponseBytes === -1 || this.maxRpcResponseBytes >= 4096)
    ) {
      this.syncTransfers = new KnexSyncTransferStore(storage.knex, {
        version: 1,
        maxBytes: SYNC_TRANSFER_MAX_BYTES,
        inlineBytes: Math.min(
          6 * 1024 * 1024,
          Math.floor(jsonBodyLimit / 2),
          this.maxRpcResponseBytes === -1 ? SYNC_TRANSFER_MAX_BYTES : Math.floor(this.maxRpcResponseBytes / 2)
        ),
        partBytes: Math.min(
          SYNC_TRANSFER_PART_BYTES,
          Math.floor(jsonBodyLimit / 4),
          this.maxRpcResponseBytes === -1 ? SYNC_TRANSFER_PART_BYTES : Math.floor(this.maxRpcResponseBytes / 4)
        )
      })
    }

    const legacyLogShortReqs = (options as unknown as Record<string, unknown>)['logShortReqs']
    if (legacyLogShortReqs) {
      this.setupShortReqLogging()
    }

    this.setupRoutes()
  }

  private setupShortReqLogging(): void {
    this.app.use((req: Request, res: Response, next: express.NextFunction) => {
      const contentLength = Number(req.headers['content-length'] || 0)

      if (contentLength > 0 && contentLength < 1000 && req.method === 'POST') {
        const logObj: any = {
          source: 'StorageServer short-request-log',
          contentLength,
          contentType: req.headers['content-type'] || '-',
          ts: new Date().toISOString(),
          url: req.originalUrl,
          ip: req.ip || req.socket.remoteAddress,
          ua: req.headers['user-agent'] || '-'
        }
        const traceContext = firstRequestHeader(req, 'X-Cloud-Trace-Context')?.split('/')[0]
        if (traceContext) {
          logObj['logging.googleapis.com/trace'] = `projects/computing-with-integrity/traces/${traceContext}`
        }

        // Request bodies and BSV auth/payment headers can contain sensitive
        // material. Short-request logging records metadata only.
        console.log(JSON.stringify(logObj))
      }

      next()
    })
  }

  private setupRoutes(): void {
    configureTrustProxy(this.app, this.trustProxy)
    this.app.disable('x-powered-by')
    this.app.use(initialDoubleSlashCompatibility)
    this.app.use(
      securityHeaders({
        environmentPrefix: 'WALLET_STORAGE',
        ...this.securityHeadersPolicy
      })
    )
    this.app.use(
      corsPolicy({
        environmentPrefix: 'WALLET_STORAGE',
        allowedOrigins: this.allowedOrigins,
        methods: ['GET', 'PUT', 'POST', 'OPTIONS']
      })
    )
    this.app.use(concurrencyLimit('WALLET_STORAGE', this.maxConcurrentRequests))

    this.app.use(
      rateLimit(
        rateLimitOptions(
          { windowMs: 60_000, limit: 3000 },
          {
            skip: (req: Request) => req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS',
            ...this.preAuthRateLimitOptions
          }
        )
      )
    )
    if (this.telemetry.enabled) {
      this.app.use(this.traceHttpRequest.bind(this))
    }

    // Escape HTML-significant characters in JSON responses. This preserves the
    // decoded JSON value while keeping user-controlled strings inert even if a
    // consumer embeds a response in an HTML context.
    this.app.set('json escape', true)
    this.app.use(
      express.json({
        limit: readBodyLimitBytes(
          'WALLET_STORAGE_JSON',
          profileValue(readResourceProfile('WALLET_STORAGE'), {
            small: 2 * 1024 * 1024,
            standard: 8 * 1024 * 1024,
            highThroughput: 32 * 1024 * 1024
          })
        )
      })
    )
    // Authentication must see the exact binary body bytes, so parse octet
    // streams before the auth middleware just as JSON is parsed above.
    this.app.use(
      express.raw({
        type: 'application/octet-stream',
        limit: readBodyLimitBytes('WALLET_STORAGE_BINARY', 8 * 1024 * 1024)
      })
    )
    this.app.use(bodyParserErrorHandler)

    this.app.get('/robots.txt', (req: Request, res: Response) => {
      res.type('text/plain')
      res.send('User-agent: *\nDisallow: /')
    })

    this.app.get('/healthz', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store')
      res.status(200).json({ status: 'ok' })
    })

    this.app.get('/', (req: Request, res: Response) => {
      res.type('text/plain')
      res.send(`BRC-100 ${this.wallet.chain}Net Storage Provider.`)
    })

    const options: AuthMiddlewareOptions = {
      wallet: this.wallet as WalletInterface,
      transportLimits: { maxResponseBytes: this.maxRpcResponseBytes },
      ...(this.telemetryConfig == null ? {} : { telemetry: this.telemetryConfig })
    }
    if (this.sessionManager != null) options.sessionManager = this.sessionManager
    this.app.use(createAuthMiddleware(options))
    const authenticatedRateLimit = rateLimit(
      rateLimitOptions(
        { windowMs: 60_000, limit: 1_000 },
        {
          keyGenerator: authenticatedIdentityKey,
          ...this.rateLimitOptions
        }
      )
    )
    this.app.use(authenticatedRateLimit)
    if (this.monetize) {
      this.app.use(
        createPaymentMiddleware({
          wallet: this.wallet,
          calculateRequestPrice: this.calculateRequestPrice || (() => 100),
          replayStore: this.paymentReplayStore
        })
      )
    }

    this.app.put('/action-batch/:batchId/pack', async (req: Request, res: Response) => {
      try {
        const auth = await this.authenticatedAuth(req, true)
        const batchId = String(req.params.batchId)
        // Express types request bodies as `any`, and other body parsers can
        // produce strings, arrays, or objects. Keep the runtime narrowing
        // inline so both the transport and static data-flow analysis can see
        // that only a real byte view reaches the binary pack decoder.
        const rawBody: unknown = req.body
        if (typeof rawBody !== 'object' || rawBody === null || !(rawBody instanceof Uint8Array)) {
          throw new TypeError('binary action batch body required')
        }
        // Re-wrap without copying. Besides normalizing Buffer subclasses,
        // this makes the decoder's runtime type independent of req.body.
        const body = new Uint8Array(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength)
        const requestedEncoding = req.header(ACTION_BATCH_PACK_ENCODING_HEADER) ?? 'identity'
        const encoding = supportedActionBatchPackEncodings().find(candidate => candidate === requestedEncoding)
        if (encoding == null) throw new TypeError(`unsupported action batch pack encoding ${requestedEncoding}`)
        const frame = await decompressActionBatchPack(body, encoding, ACTION_BATCH_MAX_PACK_BYTES)
        const items = decodeActionBatchPack(frame, ACTION_BATCH_MAX_PACK_BYTES, ACTION_BATCH_MAX_PACK_ITEMS)
        await this.storage.putActionBatchPack(auth, {
          batchId,
          items,
          maxPackBytes: ACTION_BATCH_MAX_PACK_BYTES,
          maxItems: ACTION_BATCH_MAX_PACK_ITEMS
        })
        res.status(200).json({ uploaded: true })
      } catch (error: unknown) {
        const json = publicWalletErrorJson(error)
        res.status(400).json(JSON.parse(json))
      }
    })

    this.app.put('/action-batch/:batchId/blob/:digest', async (req: Request, res: Response) => {
      try {
        const auth = await this.authenticatedAuth(req, true)
        const batchId = String(req.params.batchId)
        const digest = String(req.params.digest)
        const body = req.body
        if (!(body instanceof Uint8Array)) throw new TypeError('binary action batch body required')
        await this.storage.putActionBatchBlob(auth, { batchId, digest, bytes: body })
        res.status(200).json({ uploaded: true })
      } catch (error: unknown) {
        const json = publicWalletErrorJson(error)
        res.status(400).json(JSON.parse(json))
      }
    })

    // A single POST endpoint for JSON-RPC:
    this.app.post('/', this.handleRpcRequest.bind(this))
  }

  private async handleRpcRequest(req: Request, res: Response): Promise<Response> {
    if (!this.telemetry.enabled) return await this.handleRpcRequestCore(req, res)
    return await this.telemetry.withSpan(
      'wallet.storage.rpc',
      {
        component: 'wallet-storage-server',
        kind: 'server',
        carrier: req,
        attributes: {
          'rpc.system': 'wallet-storage',
          'rpc.method': typeof req.body?.method === 'string' ? req.body.method : 'invalid'
        }
      },
      async span => await this.handleRpcRequestCore(req, res, span)
    )
  }

  private async handleRpcRequestCore(req: Request, res: Response, rpcSpan?: TelemetrySpan): Promise<Response> {
    const useBinary = req.header(BINARY_ENCODING_HEADER) === BINARY_ENCODING
    const requestUsesBinary = req.header(BINARY_REQUEST_ENCODING_HEADER) === BINARY_ENCODING
    if (useBinary) res.set(BINARY_ENCODING_HEADER, BINARY_ENCODING)

    const { jsonrpc, method, id } = req.body
    // Compact decoding mutates nested request values. Measure the encoded
    // envelope before decoding; serializing decoded byte buffers would create
    // number-key JSON amplification and reject legitimate bounded parts.
    const snapshotRequestBytes = remoteSnapshotDestinationRpcMethods.includes(
      method as RemoteSnapshotDestinationRpcMethod
    )
      ? Buffer.byteLength(JSON.stringify(req.body), 'utf8')
      : undefined
    const primaryRequestBytes = isPrimaryHandoffMethod(method)
      ? Buffer.byteLength(JSON.stringify(req.body), 'utf8')
      : undefined
    if (primaryRequestBytes !== undefined && primaryRequestBytes > primaryHandoffRequestBytes)
      return this.sendRpc(
        res,
        useBinary,
        { jsonrpc: '2.0', id, error: { code: -32600, message: 'Primary control request exceeds its transport bound' } },
        400
      )
    if (snapshotRequestBytes !== undefined && snapshotRequestBytes > remoteSnapshotSyncRequestBytes)
      return this.sendRpc(
        res,
        useBinary,
        {
          jsonrpc: '2.0',
          id,
          error: { code: -32600, message: 'Remote snapshot request exceeds its encoded transport bound' }
        },
        400
      )
    const params = (requestUsesBinary ? decodeBinaryJsonValue(req.body.params) : req.body.params) as any[]
    if (jsonrpc !== '2.0' || !method || typeof method !== 'string' || !Array.isArray(params)) {
      return this.sendRpc(res, useBinary, { error: { code: -32600, message: 'Invalid Request' } }, 400)
    }

    const logObj = this.createRpcLog(req, method, id, params)
    try {
      this.enforceRpcRequestBudgets(method, params)
      let dispatch: RpcDispatchResult
      if (isPrimaryHandoffMethod(method)) {
        dispatch = await this.dispatchPrimaryHandoff(method, params, req, useBinary, id)
      } else if (snapshotArchiveRpcMethods.includes(method as SnapshotArchiveRpcMethod)) {
        dispatch = await this.dispatchSnapshotArchive(method as SnapshotArchiveRpcMethod, params, req, useBinary, id)
      } else if (remoteSnapshotDestinationRpcMethods.includes(method as RemoteSnapshotDestinationRpcMethod)) {
        dispatch = await this.dispatchRemoteSnapshotSync(
          method as RemoteSnapshotDestinationRpcMethod,
          params,
          req,
          useBinary,
          id,
          snapshotRequestBytes
        )
      } else if (method.endsWith('SyncTransfer') || method.endsWith('SyncTransferPart')) {
        dispatch = await this.dispatchSyncTransfer(method, params, req)
      } else {
        dispatch = await this.dispatchRpcCall(method, params, req, logObj, rpcSpan)
      }
      if (!dispatch.found) {
        return this.sendRpc(
          res,
          useBinary,
          {
            jsonrpc: '2.0',
            error: { code: -32601, message: `Method not found: ${method}` },
            id
          },
          400
        )
      }
      const result = useBinary ? binaryRpcResult(method, dispatch.result) : dispatch.result
      // JSON-RPC success responses must carry a result member. Preserve an
      // explicit null for void storage methods rather than letting
      // JSON.stringify silently omit an undefined result.
      const payload = { jsonrpc: '2.0', result: result ?? null, id }
      const serialized = escapeRpcJson(stringifyJsonRpc(payload, useBinary))
      if (
        snapshotArchiveRpcMethods.includes(method as SnapshotArchiveRpcMethod) &&
        Buffer.byteLength(serialized, 'utf8') > snapshotArchiveResponseBytes
      ) {
        throw new WERR_INVALID_OPERATION('Snapshot archive response exceeds its transport limit')
      }
      if (
        remoteSnapshotDestinationRpcMethods.includes(method as RemoteSnapshotDestinationRpcMethod) &&
        Buffer.byteLength(serialized, 'utf8') > remoteSnapshotSyncResponseBytes
      )
        throw new WERR_INVALID_OPERATION('Remote snapshot destination response exceeds its transport limit')
      if (isPrimaryHandoffMethod(method) && Buffer.byteLength(serialized, 'utf8') > primaryHandoffResponseBytes)
        throw new WERR_INVALID_OPERATION('Primary control response exceeds its transport bound')
      // Apply the response bound before consulting any client transport preference.
      if (this.maxRpcResponseBytes !== -1 && Buffer.byteLength(serialized, 'utf8') > this.maxRpcResponseBytes) {
        return await this.sendOversizedSyncResponse(req, res, useBinary, method, params, payload)
      }
      return this.sendRpc(res, useBinary, payload, 200, serialized)
    } catch (error: unknown) {
      return this.sendRpcError(res, useBinary, id, error)
    }
  }

  private async sendOversizedSyncResponse(
    req: Request,
    res: Response,
    useBinary: boolean,
    method: string,
    params: any[],
    payload: { jsonrpc: string; result: unknown; id: unknown }
  ): Promise<Response> {
    // Dispatch already applied normal RPC authorization. Negotiation changes only framing.
    if (method !== 'getSyncChunk' || params[0]?.syncTransferVersion !== 1 || this.syncTransfers == null) {
      return this.sendRpc(res, useBinary, payload)
    }
    const manifest = await this.syncTransfers.beginRead(
      requiredAuthenticatedIdentityKey(req),
      syncTransferDigest(encodeSyncTransfer(params[0])),
      encodeSyncTransfer(syncChunkBinary(payload.result as SyncChunk))
    )
    return this.sendRpc(res, useBinary, { ...payload, result: { syncTransfer: manifest } })
  }

  private traceHttpRequest(req: Request, res: Response, next: express.NextFunction): void {
    const span = this.telemetry.startSpan('wallet.storage.http.request', {
      component: 'wallet-storage-server',
      kind: 'server',
      parent: parseTraceparent(req.headers.traceparent),
      carrier: req,
      attributes: {
        'http.request.method': req.method,
        'http.request.body_size': Number(req.headers['content-length'] ?? 0),
        'network.protocol': 'http'
      }
    })
    span.bind(req)
    let ended = false
    const end = (status: 'ok' | 'error' | 'cancelled'): void => {
      if (ended) return
      ended = true
      span.end({
        status,
        attributes: {
          'http.response.status_code': res.statusCode
        }
      })
    }
    res.once('finish', () => {
      end(res.statusCode >= 500 ? 'error' : 'ok')
    })
    res.once('close', () => {
      end(res.writableEnded ? 'ok' : 'cancelled')
    })
    next()
  }

  private sendRpc(
    res: Response,
    useBinary: boolean,
    payload: unknown,
    status: number = 200,
    serialized: string = escapeRpcJson(stringifyJsonRpc(payload, useBinary))
  ): Response {
    res.set('X-Content-Type-Options', 'nosniff')
    if (this.maxRpcResponseBytes !== -1 && Buffer.byteLength(serialized, 'utf8') > this.maxRpcResponseBytes) {
      return res.status(413).json({
        jsonrpc: '2.0',
        error: {
          code: -32005,
          message: 'The requested response exceeds the configured service limit.'
        },
        id: (payload as { id?: unknown } | null)?.id
      })
    }
    // Normalize with the negotiated binary replacer, then let Express emit
    // the JSON response through its escaping-aware JSON sink.
    return res.status(status).json(JSON.parse(serialized))
  }

  private enforceRpcRequestBudgets(method: string, params: any[]): void {
    this.enforceRpcArrayBudget(params)

    const topLevelIndex = topLevelLimitArgument.get(method)
    if (topLevelIndex != null) {
      const args = this.objectArgument(params, topLevelIndex)
      args.limit = this.normalizedRpcLimit(args.limit)
      args.offset = this.normalizedRpcOffset(args.offset)
    }
    const pagedIndex = pagedLimitArgument.get(method)
    if (pagedIndex != null) {
      const args = this.objectArgument(params, pagedIndex)
      const paged = args.paged ?? {}
      if (typeof paged !== 'object' || Array.isArray(paged)) {
        throw new TypeError('paged must be an object')
      }
      paged.limit = this.normalizedRpcLimit(paged.limit)
      paged.offset = this.normalizedRpcOffset(paged.offset)
      args.paged = paged
    }
    if (method === 'getSyncChunk' || method === 'processSyncChunk') {
      const args = this.objectArgument(params, 0)
      if (args.offsets != null) {
        if (!Array.isArray(args.offsets)) throw new TypeError('offsets must be an array')
        for (const entry of args.offsets) {
          if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new TypeError('offset entries must be objects')
          }
          entry.offset = this.normalizedRpcOffset(entry.offset)
        }
      }
    }
    if (method === 'getSyncChunk') {
      const args = this.objectArgument(params, 0)
      args.maxItems = this.normalizedRpcLimit(args.maxItems)
      if (
        this.maxRpcResponseBytes !== -1 &&
        (!Number.isSafeInteger(args.maxRoughSize) || args.maxRoughSize > this.maxRpcResponseBytes)
      ) {
        args.maxRoughSize = this.maxRpcResponseBytes
      }
    }
  }

  private enforceRpcArrayBudget(params: any[]): void {
    if (this.maxRpcArrayItems === -1) return

    const pending: Array<{ value: unknown; depth: number }> = [{ value: params, depth: 0 }]
    const seen = new Set<object>()
    while (pending.length > 0) {
      const current = pending.pop()!
      if (current.depth > 64) throw new RangeError('RPC parameter nesting exceeds 64 levels')
      if (current.value == null || typeof current.value !== 'object') continue
      // Decoded binary values are bounded by the HTTP body limit, not item cardinality.
      if (current.value instanceof Uint8Array) continue
      if (seen.has(current.value)) continue
      seen.add(current.value)
      if (Array.isArray(current.value) && current.value.length > this.maxRpcArrayItems) {
        throw new RangeError(`RPC arrays must not exceed ${this.maxRpcArrayItems} items`)
      }
      for (const value of Object.values(current.value)) {
        pending.push({ value, depth: current.depth + 1 })
      }
    }
  }

  private objectArgument(params: any[], index: number): Record<string, any> {
    const value = params[index]
    if (value == null) {
      const created: Record<string, any> = {}
      params[index] = created
      return created
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new TypeError(`RPC parameter ${index} must be an object`)
    }
    return value
  }

  private normalizedRpcLimit(value: unknown): number {
    if (value == null) {
      return this.defaultRpcListLimit === -1 ? Number.MAX_SAFE_INTEGER : this.defaultRpcListLimit
    }
    if (!Number.isSafeInteger(value) || Number(value) < 1) {
      throw new RangeError('RPC list limits must be positive safe integers')
    }
    const limit = Number(value)
    if (this.maxRpcListLimit !== -1 && limit > this.maxRpcListLimit) {
      throw new RangeError(`RPC list limits must not exceed ${this.maxRpcListLimit}`)
    }
    return limit
  }

  private normalizedRpcOffset(value: unknown): number {
    if (value == null) return 0
    if (!Number.isSafeInteger(value) || Number(value) < 0) {
      throw new RangeError('RPC list offsets must be non-negative safe integers')
    }
    const offset = Number(value)
    if (this.maxRpcListOffset !== -1 && offset > this.maxRpcListOffset) {
      throw new RangeError(`RPC list offsets must not exceed ${this.maxRpcListOffset}`)
    }
    return offset
  }

  private sendRpcError(res: Response, useBinary: boolean, id: unknown, error: unknown): Response {
    /**
     * Convert errors to standard JSON object format that can be converted back
     * to WalletError derived objects on the client side and re-thrown.
     */
    const json = publicWalletErrorJson(error)
    return this.sendRpc(res, useBinary, {
      jsonrpc: '2.0',
      error: JSON.parse(json),
      id
    })
  }

  private createRpcLog(req: Request, method: string, id: unknown, params: any[]): Record<string, unknown> | undefined {
    if (!this.logRpcRequests) return undefined

    const logObj: Record<string, unknown> = {
      source: 'StorageServer POST handler',
      method,
      requestIdType: typeof id,
      authenticated: requiredAuthenticatedIdentityKey(req) !== '',
      parameterCount: Array.isArray(params) ? params.length : 0
    }
    const traceContext =
      this.telemetry.contextFor(req)?.traceId ??
      parseTraceparent(firstRequestHeader(req, 'traceparent'))?.traceId ??
      firstRequestHeader(req, 'X-Cloud-Trace-Context')?.split('/')[0]
    if (traceContext) {
      logObj['logging.googleapis.com/trace'] = `projects/computing-with-integrity/traces/${traceContext}`
    }
    console.log(JSON.stringify(logObj))
    return logObj
  }

  private async dispatchRpcCall(
    method: string,
    params: any[],
    req: Request,
    logObj?: Record<string, unknown>,
    rpcSpan?: TelemetrySpan
  ): Promise<RpcDispatchResult> {
    if (!storageRpcMethods.has(method)) return { found: false }

    const storageMethod =
      method === 'findOutputBaskets'
        ? 'findOutputBasketsAuth'
        : method === 'findProvenTxReqs'
          ? 'findProvenTxReqsAuth'
          : method === 'updateProvenTxReqWithNewProvenTx'
            ? 'updateProvenTxReqWithNewProvenTxAuth'
            : method
    const storageHandler = (this.storage as any)[storageMethod]
    if (typeof storageHandler !== 'function') return { found: false }

    const shouldInvoke = await this.traceRpcStep(
      'wallet.storage.authorize',
      rpcSpan,
      async () => await this.authorizeRpcCall(method, params, req, logObj),
      { 'rpc.method': method }
    )
    if (!shouldInvoke) return { found: true, result: undefined }

    const logger = this.createRpcLogger(method, params)
    try {
      let result = await this.traceRpcStep(
        'wallet.storage.handler',
        rpcSpan,
        async () => await storageHandler.call(this.storage, ...params),
        { 'rpc.method': method }
      )
      if (
        (method === 'makeAvailable' || method === 'getSettings') &&
        typeof this.storage.getSyncCheckpoint === 'function'
      ) {
        // Advertise on the wire without mutating the persisted settings object.
        result = {
          ...result,
          syncCheckpointVersion: 1,
          ...(this.syncTransfers == null ? {} : { syncTransfer: this.syncTransfers.capabilities }),
          ...(await this.snapshotArchiveSettings())
        }
      }
      this.finishRpcLogging(logger, result)
      return { found: true, result }
    } catch (error: unknown) {
      logWalletError(error, logger, 'error executing requested method')
      logger?.flush?.()
      throw error
    }
  }

  private async snapshotArchiveSettings(): Promise<Record<string, unknown>> {
    const snapshotArchive = await this.snapshotArchives?.capabilities()
    const snapshotJournalArchive = await this.snapshotArchives?.journalCapabilities()
    const snapshotJournalFieldArchive = await this.snapshotArchives?.journalFieldCapabilities()
    const snapshotSyncDestination = await this.remoteSnapshotSync?.capabilities()
    const snapshotSyncContent = await this.remoteSnapshotSync?.contentCapabilities()
    const snapshotJournalData = await this.remoteSnapshotSync?.journalDataCapabilities()
    const snapshotJournalDataContent = await this.remoteSnapshotSync?.journalDataContentCapabilities()
    const snapshotJournalFields = await this.remoteSnapshotSync?.journalFieldCapabilities()
    const snapshotJournalFieldArchiveRecoveryVersion = await this.snapshotArchives?.journalFieldRecoveryVersion()
    const snapshotJournalFieldRecoveryVersion = await this.remoteSnapshotSync?.journalFieldRecoveryVersion()
    const primaryHandoff =
      this.remoteSnapshotSyncEnabled &&
      snapshotJournalDataContent !== undefined &&
      snapshotJournalArchive !== undefined &&
      this.storage instanceof StorageKnex &&
      (await this.storage.getPrimaryHandoffControl()) !== undefined
        ? primaryHandoffCapabilities
        : undefined
    return {
      ...(primaryHandoff === undefined ? {} : { primaryHandoff }),
      ...(snapshotArchive === undefined ? {} : { snapshotArchive, snapshotArchiveReaderVersion: 1 }),
      ...(snapshotJournalArchive === undefined
        ? {}
        : { snapshotJournalArchive, snapshotJournalArchiveContentVersion: 1, snapshotJournalArchivePairVersion: 1 }),
      ...(snapshotJournalFieldArchive === undefined ? {} : { snapshotJournalFieldArchive }),
      ...(snapshotSyncDestination === undefined ? {} : { snapshotSyncDestination }),
      ...(snapshotSyncContent === undefined ? {} : { snapshotSyncContent }),
      ...(snapshotJournalData === undefined ? {} : { snapshotJournalData }),
      ...(snapshotJournalDataContent === undefined ? {} : { snapshotJournalDataContent }),
      ...(snapshotJournalFields === undefined ? {} : { snapshotJournalFields }),
      ...(snapshotJournalFieldArchiveRecoveryVersion === undefined
        ? {}
        : { snapshotJournalFieldArchiveRecoveryVersion }),
      ...(snapshotJournalFieldRecoveryVersion === undefined ? {} : { snapshotJournalFieldRecoveryVersion })
    }
  }

  private async dispatchSyncTransfer(method: string, params: any[], req: Request): Promise<RpcDispatchResult> {
    const transfers = this.syncTransfers
    if (transfers == null) return { found: false }
    const identityKey = requiredAuthenticatedIdentityKey(req)
    const input = params[0]
    if (input == null || typeof input !== 'object' || input.identityKey !== identityKey) {
      throw new WERR_UNAUTHORIZED('Sync transfer identity must match authentication')
    }
    let result: unknown
    switch (method) {
      case 'beginReadSyncTransfer': {
        const args = input.args
        if (
          args?.identityKey !== identityKey ||
          args.fromStorageIdentityKey !== this.storage.getSettings().storageIdentityKey
        ) {
          throw new WERR_UNAUTHORIZED('Sync transfer source must match authenticated storage')
        }
        // Retain existing request validation, authorization, ordering and user scoping.
        const context = syncTransferDigest(encodeSyncTransfer(args))
        this.enforceRpcRequestBudgets('getSyncChunk', [args])
        await this.authorizeRpcCall('getSyncChunk', [args], req)
        const chunk = await this.storage.getSyncChunk(args)
        const bytes = encodeSyncTransfer(syncChunkBinary(chunk))
        result = await transfers.beginRead(identityKey, context, bytes)
        break
      }
      case 'readSyncTransferPart':
        result = await transfers.read(identityKey, input.transferId, input.offset)
        break
      case 'beginWriteSyncTransfer':
        result = await transfers.beginWrite(identityKey, input.digest, input.totalBytes)
        break
      case 'writeSyncTransferPart':
        result = await transfers.write(identityKey, input.transferId, input.offset, input.bytes)
        break
      case 'commitSyncTransfer': {
        const staged = await transfers.loadWrite(identityKey, input.transferId)
        if (staged.result !== undefined) return { found: true, result: staged.result }
        const payload = decodeSyncTransfer(staged.bytes) as { args: AuthId & Record<string, unknown>; chunk: SyncChunk }
        if (
          payload?.args?.identityKey !== identityKey ||
          payload.chunk?.userIdentityKey !== identityKey ||
          payload.args.toStorageIdentityKey !== this.storage.getSettings().storageIdentityKey ||
          payload.chunk.toStorageIdentityKey !== payload.args.toStorageIdentityKey ||
          payload.chunk.fromStorageIdentityKey !== payload.args.fromStorageIdentityKey
        ) {
          throw new WERR_UNAUTHORIZED('Sync transfer wallet and storage identities must match')
        }
        // Mark only the reconstructed request: old peers retain their existing wire contract.
        payload.args.requireMatchingCheckpoint = true
        this.enforceRpcRequestBudgets('processSyncChunk', [payload.args, payload.chunk])
        // Authenticate and finish active-chain proof preparation before opening
        // the destination writer. Transfer staging uses this same Knex store.
        if (!(this.storage instanceof StorageKnex))
          throw new WERR_INVALID_OPERATION('Atomic sync transfer requires its actual Knex provider')
        await this.authorizeRpcCall('processSyncChunk', [payload.args, payload.chunk], req)
        const logger = this.createRpcLogger('processSyncChunk', [payload.args, payload.chunk])
        try {
          const apply = await this.storage.prepareSyncChunk(
            payload.args as unknown as RequestSyncChunkArgs,
            payload.chunk
          )
          result = await transfers.commitPreparedWrite(
            identityKey,
            input.transferId,
            syncTransferDigest(staged.bytes),
            apply
          )
          // Logger sinks run after the native writer settles. The durable ACK
          // contains wallet outcome/checkpoint data, independently of logging.
          this.finishRpcLogging(logger, result)
        } catch (error) {
          logWalletError(error, logger, 'error executing requested method')
          logger?.flush?.()
          throw error
        }
        break
      }
      case 'releaseSyncTransfer':
        await transfers.release(identityKey, input.transferId)
        result = true
        break
      default:
        return { found: false }
    }
    return { found: true, result }
  }

  private createSnapshotArchiveRpc(): KnexSnapshotArchiveRpc | undefined {
    return this.snapshotArchivesEnabled && this.storage instanceof StorageKnex
      ? new KnexSnapshotArchiveRpc(this.storage)
      : undefined
  }

  private createRemoteSnapshotSyncRpc(): KnexRemoteSnapshotSyncRpc | undefined {
    return this.remoteSnapshotSyncEnabled && this.storage instanceof StorageKnex
      ? new KnexRemoteSnapshotSyncRpc(this.storage)
      : undefined
  }

  private async dispatchPrimaryHandoff(
    method: PrimaryHandoffMethod,
    params: unknown[],
    req: Request,
    useBinary: boolean,
    id: unknown
  ): Promise<RpcDispatchResult> {
    if (
      !this.remoteSnapshotSyncEnabled ||
      this.closing !== undefined ||
      (await this.remoteSnapshotSync?.journalDataContentCapabilities()) === undefined ||
      (await this.snapshotArchives?.journalCapabilities()) === undefined
    )
      return { found: false }
    if (
      !useBinary ||
      req.header(BINARY_REQUEST_ENCODING_HEADER) !== BINARY_ENCODING ||
      !Number.isSafeInteger(id) ||
      Number(id) < 1
    )
      throw new WERR_INVALID_OPERATION('Primary control requires bounded compact-binary authenticated RPC')
    const identityKey = requiredAuthenticatedIdentityKey(req)
    const expected = method === 'primaryHandoffStatus' ? 1 : method === 'preparePrimaryHandoffSource' ? 3 : 2
    if (params.length !== expected || params[0] !== identityKey)
      throw new WERR_UNAUTHORIZED('Primary control identity must match authentication')
    const control = await this.storage.getPrimaryHandoffControl()
    if (control === undefined) return { found: false }
    const auth = await this.authenticatedAuth(req, false)
    let result: unknown
    switch (method) {
      case 'primaryHandoffStatus':
        result = (await control.status(auth)) ?? null
        break
      case 'preparePrimaryHandoffSource':
        result = await control.prepareSource(auth, params[1] as string, params[2] as string)
        break
      case 'preparePrimaryHandoffTarget':
        result = await control.prepareTarget(auth, params[1] as PrimaryHandoffPlan)
        break
      case 'retirePrimaryHandoffSource':
        result = await control.retireSource(auth, params[1] as PrimaryHandoffPlan)
        break
      case 'activatePrimaryHandoffTarget':
        result = await control.activateTarget(auth, params[1] as PrimaryHandoffPlan)
        break
      case 'completePrimaryHandoffSource':
        result = await control.completeSource(auth, params[1] as PrimaryHandoffPlan)
        break
      case 'completePrimaryHandoffTarget':
        result = await control.completeTarget(auth, params[1] as PrimaryHandoffPlan)
        break
      case 'followPrimaryHandoffTarget':
        result = await control.followTarget(auth, params[1] as PrimaryHandoffPlan)
        break
      case 'cancelPrimaryHandoff':
        result = await control.cancel(auth, params[1] as string)
        break
    }
    return { found: true, result }
  }

  private async dispatchRemoteSnapshotSync(
    method: RemoteSnapshotDestinationRpcMethod,
    params: unknown[],
    req: Request,
    useBinary: boolean,
    id: unknown,
    encodedRequestBytes: number | undefined
  ): Promise<RpcDispatchResult> {
    if (this.remoteSnapshotSync === undefined) return { found: false }
    if (
      !useBinary ||
      req.header(BINARY_REQUEST_ENCODING_HEADER) !== BINARY_ENCODING ||
      !Number.isSafeInteger(id) ||
      Number(id) < 1 ||
      encodedRequestBytes === undefined ||
      encodedRequestBytes > remoteSnapshotSyncRequestBytes
    )
      throw new WERR_INVALID_OPERATION('Remote snapshot commits require bounded compact-binary authenticated RPC')
    return {
      found: true,
      result: await this.remoteSnapshotSync.dispatch(method, params, requiredAuthenticatedIdentityKey(req))
    }
  }

  private async dispatchSnapshotArchive(
    method: SnapshotArchiveRpcMethod,
    params: unknown[],
    req: Request,
    useBinary: boolean,
    id: unknown
  ): Promise<RpcDispatchResult> {
    if (this.snapshotArchives === undefined) return { found: false }
    // The shared JSON parser already bounds ingress. This smaller post-parse
    // envelope check is an additional protocol bound, not a pre-parse claim.
    if (
      !useBinary ||
      !Number.isSafeInteger(id) ||
      Number(id) < 1 ||
      Buffer.byteLength(JSON.stringify(req.body), 'utf8') > snapshotArchiveRequestBytes
    ) {
      throw new WERR_INVALID_OPERATION('Snapshot archive requests require bounded compact-binary RPC framing')
    }
    return {
      found: true,
      result: await this.snapshotArchives.dispatch(method, params, requiredAuthenticatedIdentityKey(req))
    }
  }

  private async traceRpcStep<T>(
    name: string,
    parent: TelemetrySpan | undefined,
    callback: () => Promise<T> | T,
    attributes?: Readonly<Record<string, unknown>>
  ): Promise<T> {
    if (parent == null) return await callback()
    return await this.telemetry.withSpan(
      name,
      {
        component: 'wallet-storage-server',
        kind: 'server',
        parent: parent.context,
        attributes
      },
      callback
    )
  }

  private async authorizeRpcCall(
    method: string,
    params: any[],
    req: Request,
    logObj?: Record<string, unknown>
  ): Promise<boolean> {
    switch (method) {
      case 'destroy':
      case 'migrate':
        this.logIgnoredLifecycleMutation(logObj)
        return false
      case 'getSettings':
        return true
      case 'findOrInsertUser':
        if (params[0] !== requiredAuthenticatedIdentityKey(req)) {
          throw new WERR_UNAUTHORIZED('function may only access authenticated user.')
        }
        return true
      case 'adminStats':
        this.authorizeAdminStats(params, req)
        return true
      case 'findProvenTxReqs':
      case 'updateProvenTxReqWithNewProvenTx': {
        const args = params[0]
        const auth = await this.authenticatedAuth(req, activeStorageRpcMethods.has(method))
        params.splice(0, params.length, auth, args)
        return true
      }
      case 'processSyncChunk':
        await this.validateParam0(params, req)
        validateSyncChunkEntities(params[1] as SyncChunk)
        await validateSyncProofs(this.storage, (params[1] as SyncChunk).provenTxs ?? [])
        return true
      default:
        await this.authorizeStandardRpcCall(method, params, req)
        return true
    }
  }

  private logIgnoredLifecycleMutation(logObj?: Record<string, unknown>): void {
    if (logObj == null) return
    logObj.result = undefined
    logObj.comment = 'IGNORED'
    console.log(JSON.stringify(logObj))
  }

  private authorizeAdminStats(params: any[], req: Request): void {
    const identityKey = requiredAuthenticatedIdentityKey(req)
    if (params[0] !== identityKey) {
      throw new WERR_UNAUTHORIZED('function may only access authenticated admin user.')
    }
    if (!this.adminIdentityKeys?.includes(identityKey)) {
      throw new WERR_UNAUTHORIZED('function may only be accessed by admin user.')
    }
  }

  private async authorizeStandardRpcCall(method: string, params: any[], req: Request): Promise<void> {
    if (authIdRpcMethods.has(method)) {
      await this.bindAuthenticatedAuth(params, req, activeStorageRpcMethods.has(method))
      if (method === 'compareAndSetActive' && (typeof params[1] !== 'string' || typeof params[2] !== 'string')) {
        throw new WERR_INVALID_OPERATION('Conditional primary repair requires the expected and target storage keys')
      }
      return
    }
    await this.validateParam0(params, req)
  }

  private createRpcLogger(method: string, params: any[]): WalletLoggerInterface | undefined {
    if (this.makeLogger == null || params[1] == null || typeof params[1] !== 'object') return undefined

    const logger = this.makeLogger(params[1].logger)
    params[1].logger = logger
    logger.group(`StorageSever ${method}`)
    const userId = params[0]?.userId
    const identityKey = params[0]?.identityKey
    if (userId) logger.log(`userId: ${userId}`)
    if (identityKey) logger.log(`identityKey: ${identityKey}`)
    return logger
  }

  private finishRpcLogging(logger: WalletLoggerInterface | undefined, result: any): void {
    if (logger == null) return

    logger.groupEnd()
    logger.flush?.()
    if (!logger.isOrigin && logger.logs != null && result != null && typeof result === 'object') {
      // If this is not the start of logging, return logged data with the result.
      result.log = { logs: logger.logs }
    }
  }

  private async authenticatedAuth(req: Request, requireActive: boolean): Promise<AuthId> {
    const identityKey = requiredAuthenticatedIdentityKey(req)
    const { user } = await this.storage.findOrInsertUser(identityKey)
    const isActive = user.activeStorage === this.storage.getSettings().storageIdentityKey
    if (requireActive && !isActive) {
      throw new WERR_NOT_ACTIVE("this method requires the authenticated user's active storage provider")
    }
    return {
      identityKey,
      userId: user.userId,
      isActive
    }
  }

  private async bindAuthenticatedAuth(params: any[], req: Request, requireActive: boolean): Promise<void> {
    if (!Array.isArray(params)) throw new WERR_UNAUTHORIZED('authenticated RPC parameters are required')
    const claimed = typeof params[0] === 'object' && params[0] != null ? params[0] : {}
    const identityKey = requiredAuthenticatedIdentityKey(req)
    if (claimed.identityKey != null && claimed.identityKey !== identityKey) {
      throw new WERR_UNAUTHORIZED('identityKey does not match authentication')
    }
    const auth = await this.authenticatedAuth(req, requireActive)
    params[0] = {
      ...claimed,
      ...auth,
      reqAuthUserId: auth.userId
    }
  }

  private async validateParam0(params: any[], req: Request): Promise<void> {
    if (!Array.isArray(params)) throw new WERR_UNAUTHORIZED('authenticated RPC parameters are required')
    if (typeof params[0] !== 'object' || !params[0]) {
      params[0] = {}
    }
    const identityKey = requiredAuthenticatedIdentityKey(req)
    if (params[0].identityKey && params[0].identityKey !== identityKey) {
      throw new WERR_UNAUTHORIZED('identityKey does not match authentication')
    }
    // console.log('looking up user with identityKey:', identityKey)
    const { user } = await this.storage.findOrInsertUser(identityKey)
    params[0].reqAuthUserId = user.userId
    if (params[0].identityKey || params[0].userId != null) params[0].userId = user.userId
  }

  server: any

  public start(): void {
    if (this.closing !== undefined) {
      if (!this.closed) throw new WERR_INVALID_OPERATION('Storage server is closing')
      this.closing = undefined
      this.closed = false
      this.snapshotArchives = this.createSnapshotArchiveRpc()
      this.remoteSnapshotSync = this.createRemoteSnapshotSyncRpc()
    }
    const listening = (): void => {
      console.log(`WalletStorageServer listening at http://${this.host ?? 'localhost'}:${this.port}`)
    }
    this.server =
      this.host == null ? this.app.listen(this.port, listening) : this.app.listen(this.port, this.host, listening)
    configureHttpServer(this.server, 'WALLET_STORAGE', this.httpPolicy)
  }

  public close(): Promise<void> {
    if (this.closing !== undefined) return this.closing
    // Fence capture admission synchronously, then await BOTH physical drains.
    const captures = this.snapshotArchives?.close() ?? Promise.resolve()
    const commits = this.remoteSnapshotSync?.close() ?? Promise.resolve()
    const http = new Promise<void>((resolve, reject) => {
      if (!this.server) {
        resolve()
        return
      }
      this.server.close((error?: NodeJS.ErrnoException) => {
        if (error !== undefined && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error)
        else resolve()
      })
    })
    this.closing = Promise.allSettled([captures, commits, http]).then(results => {
      for (const result of results) if (result.status === 'rejected') throw result.reason
      this.closed = true
    })
    return this.closing
  }

  /** @see {@link validateDate} */
  validateDate(date: Date | string | number): Date {
    return validateDate(date)
  }

  /**
   * Helper to force uniform behavior across database engines.
   * Use to process all individual records with time stamps retreived from database.
   * @see {@link validateEntity}
   */
  validateEntity<T extends EntityTimeStamp>(entity: T, dateFields?: string[]): T {
    return validateEntity(entity, dateFields)
  }

  /**
   * Helper to force uniform behavior across database engines.
   * Use to process all arrays of records with time stamps retreived from database.
   * @returns input `entities` array with contained values validated.
   * @see {@link validateEntities}
   */
  validateEntities<T extends EntityTimeStamp>(entities: T[], dateFields?: string[]): T[] {
    return validateEntities(entities, dateFields)
  }
}
