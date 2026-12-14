import { isMultipartPaymentType, PaymentTransportError } from './receiverPaymentPayload.js'
import { decodePaymentPayload } from './receiverPaymentPayload.js'
import { parseMultipartPayment, MissingMultipartPayment } from './multipartPayment.js'
import { toArray, toBase64 } from '@bsv/sdk/primitives/utils'
import { Beef, createNonce, PublicKey, verifyNonce, type AtomicBEEF } from '@bsv/sdk'
import type { NextFunction, RequestHandler, Response } from 'express'
import type {
  BSVPayment,
  PaymentLookupKey,
  PaymentMiddlewareOptions,
  PaymentReplayStore,
  PaymentRequest
} from './types.js'

const PAYMENT_VERSION = '1.0'
const DEFAULT_REPLAY_CAPACITY = 100_000

interface ParsedPayment {
  payment: BSVPayment
  transaction: AtomicBEEF
  transactionId: string
  satoshis: number
}

export class InMemoryPaymentReplayStore implements PaymentReplayStore {
  private readonly claimed = new Set<string>()

  constructor(private readonly maxEntries: number = DEFAULT_REPLAY_CAPACITY) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError('Replay-store capacity must be a positive safe integer.')
    }
  }

  claim(transactionId: string): boolean {
    if (this.claimed.has(transactionId)) return false
    if (this.claimed.size >= this.maxEntries) {
      throw new Error('Payment replay store capacity exceeded.')
    }
    this.claimed.add(transactionId)
    return true
  }
}

function isPositiveSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

function isCanonicalBase64(value: string): boolean {
  if (value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    return false
  }
  // Check pad bits without decoding or using a repeated-group regex, whose
  // engine stack can overflow on the large BEEFs multipart was designed for.
  let padding = 0
  if (value.endsWith('==')) padding = 2
  else if (value.endsWith('=')) padding = 1
  const last = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(
    value[value.length - padding - 1]
  )
  return padding === 0 || (padding === 1 ? (last & 3) === 0 : (last & 15) === 0)
}

function isCompressedPublicKey(value: string): boolean {
  if (!/^(02|03)[0-9a-fA-F]{64}$/.test(value)) return false
  try {
    return PublicKey.fromString(value).toString() === value.toLowerCase()
  } catch {
    return false
  }
}

function paymentHeader(req: PaymentRequest): string | null | undefined {
  const value = req.headers['x-bsv-payment']
  if (value === undefined) return undefined
  return typeof value === 'string' ? value : null
}

function parsePaymentHeader(raw: string): BSVPayment | undefined {
  // The HTTP server and edge own transport budgets. A payment that has already
  // arrived must be validated, not discarded by a second header-size policy.
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (
    typeof record.derivationPrefix !== 'string' ||
    typeof record.derivationSuffix !== 'string' ||
    typeof record.transaction !== 'string' ||
    !isCanonicalBase64(record.derivationPrefix) ||
    !isCanonicalBase64(record.derivationSuffix) ||
    !isCanonicalBase64(record.transaction)
  ) {
    return undefined
  }
  return {
    derivationPrefix: record.derivationPrefix,
    derivationSuffix: record.derivationSuffix,
    transaction: record.transaction
  }
}

function parseAtomicPayment(
  payment: BSVPayment,
  requiredSatoshis: number
): ParsedPayment | undefined {
  try {
    const suppliedTransaction = toArray(payment.transaction, 'base64') as AtomicBEEF
    const suppliedBeef = Beef.fromBinaryStrict(suppliedTransaction)
    const transactionId = suppliedBeef.atomicTxid
    if (typeof transactionId !== 'string') return undefined
    // Historical Atomic BEEF writers could retain unrelated branches after
    // the subject prefix. Give the wallet and downstream receipt only the
    // declared payment transaction and its dependency closure.
    const transaction = suppliedBeef.toBinaryAtomic(transactionId) as AtomicBEEF
    const beef = Beef.fromBinaryStrict(transaction)
    const atomicTransaction = beef.findTxid(transactionId)?.tx
    const satoshis = atomicTransaction?.outputs[0]?.satoshis
    if (typeof satoshis !== 'number' || satoshis < requiredSatoshis) return undefined
    return { payment, transaction, transactionId, satoshis }
  } catch {
    return undefined
  }
}

function sendError(
  res: Response,
  status: number,
  code: string,
  description: string,
  details: Record<string, unknown> = {}
): void {
  res.status(status).json({
    status: 'error',
    code,
    ...details,
    description
  })
}

function safeErrorContext(error: unknown): Record<string, unknown> {
  try {
    return error instanceof Error ? { errorName: 'Error' } : { errorType: typeof error }
  } catch {
    return { errorType: 'unknown' }
  }
}

function emitLog(
  logger: PaymentMiddlewareOptions['logger'],
  level: 'error' | 'warn',
  message: string,
  context?: Record<string, unknown>
): void {
  try {
    const method = logger?.[level]
    if (context === undefined) method?.call(logger, message)
    else method?.call(logger, message, context)
  } catch {
    // Diagnostics are never part of payment authorization or delivery.
  }
}

function isNewlyAcceptedInternalization(result: unknown): boolean {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return false
  const accepted = Object.getOwnPropertyDescriptor(result, 'accepted')
  if (accepted === undefined || !Object.hasOwn(accepted, 'value') || accepted.value !== true) {
    return false
  }
  const isMerge = Object.getOwnPropertyDescriptor(result, 'isMerge')
  if (isMerge === undefined) return true
  return Object.hasOwn(isMerge, 'value') && isMerge.value === false
}

function isPaymentLogger(value: unknown): boolean {
  if (value === undefined) return true
  if (value === null || typeof value !== 'object') return false
  const logger = value as Record<string, unknown>
  return (
    (logger.error === undefined || typeof logger.error === 'function') &&
    (logger.warn === undefined || typeof logger.warn === 'function')
  )
}

async function issuePaymentChallenge(
  wallet: PaymentMiddlewareOptions['wallet'],
  res: Response,
  requestPrice: number,
  logger: PaymentMiddlewareOptions['logger'],
  multipart = false
): Promise<void> {
  try {
    const derivationPrefix = await createNonce(wallet)
    res
      .status(402)
      .set({
        'x-bsv-payment-version': PAYMENT_VERSION,
        'x-bsv-payment-satoshis-required': String(requestPrice),
        'x-bsv-payment-derivation-prefix': derivationPrefix,
        'x-bsv-payment-transports': multipart ? 'header,multipart' : 'header'
      })
      .json({
        status: 'error',
        code: 'ERR_PAYMENT_REQUIRED',
        satoshisRequired: requestPrice,
        description: 'A BSV payment is required. Provide the X-BSV-Payment header.'
      })
  } catch (error) {
    emitLog(logger, 'error', 'Failed to create a payment challenge.', safeErrorContext(error))
    sendError(res, 503, 'ERR_PAYMENT_UNAVAILABLE', 'Payment processing is temporarily unavailable.')
  }
}

interface PaymentInputLimits {
  enableMultipart: boolean
  maxPaymentBodyBytes: number
  maxPaymentBytes: number
}

function restoreApplicationPayload(
  req: PaymentRequest,
  parsed: ReturnType<typeof parseMultipartPayment>
): void {
  req.rawBody = parsed.body
  req.body = decodePaymentPayload(parsed.body, parsed.contentType)
  delete req.headers['content-type']
  delete req.headers['content-length']
  delete req.headers['transfer-encoding']
  if (parsed.contentType !== undefined) req.headers['content-type'] = parsed.contentType
  if (parsed.body !== undefined) req.headers['content-length'] = String(parsed.body.length)
}

function extractPaymentInput(
  req: PaymentRequest,
  res: Response,
  multipart: boolean,
  limits: PaymentInputLimits
): { rawPayment: string | null | undefined } | undefined {
  const { enableMultipart, maxPaymentBodyBytes, maxPaymentBytes } = limits
  const contentType = req.headers['content-type']
  const rawPayment = paymentHeader(req)
  const headerInput = { rawPayment }
  if (!enableMultipart || typeof contentType !== 'string' || !isMultipartPaymentType(contentType))
    return headerInput
  if (!multipart || rawPayment !== undefined || !(req.body instanceof Uint8Array)) {
    sendError(
      res,
      400,
      'ERR_MALFORMED_PAYMENT',
      'Multipart payments require raw authentication and exactly one payment source.'
    )
    return undefined
  }
  try {
    const parsed = parseMultipartPayment(
      req.body,
      contentType,
      maxPaymentBodyBytes,
      maxPaymentBytes
    )
    restoreApplicationPayload(req, parsed)
    return { rawPayment: parsed.paymentJSON }
  } catch (error) {
    if (error instanceof MissingMultipartPayment) return headerInput
    const status =
      error instanceof PaymentTransportError && error.code === 'ERR_PAYMENT_SIZE' ? 413 : 400
    sendError(
      res,
      status,
      'ERR_MALFORMED_PAYMENT',
      'The multipart payment is malformed or exceeds its limit.'
    )
    return undefined
  }
}

async function validatePaidRequest(
  rawPayment: string | null,
  requestPrice: number,
  wallet: PaymentMiddlewareOptions['wallet'],
  logger: PaymentMiddlewareOptions['logger'],
  res: Response
): Promise<ParsedPayment | undefined> {
  if (rawPayment === null) {
    sendError(res, 400, 'ERR_MALFORMED_PAYMENT', 'The X-BSV-Payment header is malformed.')
    return undefined
  }

  const payment = parsePaymentHeader(rawPayment)
  if (payment === undefined) {
    sendError(res, 400, 'ERR_MALFORMED_PAYMENT', 'The X-BSV-Payment header is malformed.')
    return undefined
  }

  let validPrefix = false
  try {
    validPrefix = await verifyNonce(payment.derivationPrefix, wallet)
  } catch (error) {
    emitLog(
      logger,
      'warn',
      'Payment derivation-prefix verification failed.',
      safeErrorContext(error)
    )
  }
  if (!validPrefix) {
    sendError(
      res,
      400,
      'ERR_INVALID_DERIVATION_PREFIX',
      'The payment derivation prefix is invalid.'
    )
    return undefined
  }

  const parsed = parseAtomicPayment(payment, requestPrice)
  if (parsed === undefined) {
    sendError(
      res,
      400,
      'ERR_INVALID_PAYMENT',
      'The payment transaction is invalid or does not cover the required amount.'
    )
    return undefined
  }

  return parsed
}

async function reservePendingOrder(
  reserveOrder: NonNullable<PaymentMiddlewareOptions['reserveOrder']>,
  orderId: string,
  identityKey: string,
  parsed: ParsedPayment,
  res: Response
): Promise<boolean> {
  const key = Object.freeze({
    identityKey: identityKey.toLowerCase(),
    orderId,
    txid: parsed.transactionId,
    satoshis: parsed.satoshis
  })
  try {
    const reserved = await reserveOrder(key)
    if (reserved === false) {
      sendError(res, 409, 'ERR_PAYMENT_ORDER_PENDING', 'Check the existing payment order.')
      return false
    }
    if (reserved !== true) throw new Error('Missing order reservation.')
  } catch {
    sendError(res, 503, 'ERR_PAYMENT_UNAVAILABLE', 'Payment order unavailable.')
    return false
  }
  return true
}

async function settlePayment(
  paymentRequest: PaymentRequest,
  res: Response,
  next: NextFunction,
  parsed: ParsedPayment,
  identityKey: string,
  options: Required<Pick<PaymentMiddlewareOptions, 'wallet' | 'replayStore'>> &
    Pick<PaymentMiddlewareOptions, 'logger' | 'reserveOrder'>
): Promise<void> {
  const { wallet, replayStore, logger } = options
  try {
    const result: unknown = await wallet.internalizeAction({
      tx: parsed.transaction,
      outputs: [
        {
          paymentRemittance: {
            derivationPrefix: parsed.payment.derivationPrefix,
            derivationSuffix: parsed.payment.derivationSuffix,
            senderIdentityKey: identityKey
          },
          outputIndex: 0,
          protocol: 'wallet payment'
        }
      ],
      description: 'Payment for request'
    })

    if (!isNewlyAcceptedInternalization(result)) {
      sendError(res, 409, 'ERR_PAYMENT_REPLAYED', 'This payment was not newly accepted.')
      return
    }

    // The wallet is the authority that validates the remittance and records
    // whether it was newly accepted. Claim only after that validation so an
    // attacker cannot poison a transaction ID by pairing a public BEEF with
    // invalid derivation material. A buggy wallet that accepts a duplicate is
    // still contained by the independent atomic replay store.
    let claimed: boolean
    try {
      const claimResult: unknown = await replayStore.claim(parsed.transactionId)
      if (typeof claimResult !== 'boolean') {
        throw new TypeError('The replay store returned an invalid claim result.')
      }
      claimed = claimResult
    } catch (error) {
      emitLog(logger, 'error', 'Payment replay claim failed.', safeErrorContext(error))
      sendError(
        res,
        503,
        'ERR_PAYMENT_UNAVAILABLE',
        'Payment processing is temporarily unavailable.'
      )
      return
    }
    if (!claimed) {
      sendError(res, 409, 'ERR_PAYMENT_REPLAYED', 'This payment was already used.')
      return
    }

    paymentRequest.payment = {
      satoshisPaid: parsed.satoshis,
      accepted: true,
      tx: toBase64(parsed.transaction),
      txid: parsed.transactionId
    }
    res.set({
      'x-bsv-payment-satoshis-paid': String(parsed.satoshis)
    })
    next()
  } catch (error) {
    emitLog(logger, 'warn', 'Payment internalization failed.', safeErrorContext(error))
    if (options.reserveOrder) {
      sendError(res, 503, 'ERR_PAYMENT_ORDER_PENDING', 'Check the existing payment order.')
    } else {
      sendError(res, 400, 'ERR_PAYMENT_FAILED', 'The payment could not be accepted.')
    }
  }
}

/**
 * Creates middleware that enforces a BRC-29 wallet payment after BRC-103 auth.
 */
export function createPaymentMiddleware(options: PaymentMiddlewareOptions): RequestHandler {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('Payment middleware options are required.')
  }

  const {
    calculateRequestPrice = () => 100,
    wallet,
    replayStore = new InMemoryPaymentReplayStore(),
    reserveOrder,
    enableMultipart = false,
    maxPaymentBodyBytes = 7 * 1024 * 1024,
    maxPaymentBytes = 4 * 1024 * 1024,
    logger
  } = options

  if (typeof calculateRequestPrice !== 'function') {
    throw new TypeError('The calculateRequestPrice option must be a function.')
  }
  if (
    wallet === null ||
    typeof wallet !== 'object' ||
    typeof wallet.internalizeAction !== 'function'
  ) {
    throw new TypeError('A valid wallet instance must be supplied to the payment middleware.')
  }
  if (replayStore === null || typeof replayStore.claim !== 'function') {
    throw new TypeError('A replay store with an atomic claim method is required.')
  }
  if (reserveOrder !== undefined && typeof reserveOrder !== 'function')
    throw new TypeError('reserveOrder must be a function.')
  if (!isPaymentLogger(logger)) {
    throw new TypeError('logger error and warn properties must be functions when provided.')
  }
  if (typeof enableMultipart !== 'boolean')
    throw new TypeError('enableMultipart must be a boolean.')
  for (const value of [maxPaymentBodyBytes, maxPaymentBytes]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 16 * 1024 * 1024)
      throw new RangeError('Multipart payment limits must be integers from 1 through 16777216.')
  }

  return async (req, res, next): Promise<void> => {
    const paymentRequest: PaymentRequest = req
    const identityKey = paymentRequest.auth?.identityKey
    if (typeof identityKey !== 'string' || !isCompressedPublicKey(identityKey)) {
      sendError(
        res,
        500,
        'ERR_SERVER_MISCONFIGURED',
        'The payment middleware must run after successful Auth middleware.'
      )
      return
    }

    const multipart = enableMultipart && paymentRequest.auth?.supportsMultipart === true
    const input = extractPaymentInput(paymentRequest, res, multipart, {
      enableMultipart,
      maxPaymentBodyBytes,
      maxPaymentBytes
    })
    if (input === undefined) return
    const { rawPayment } = input

    let requestPrice: number
    try {
      requestPrice = await calculateRequestPrice(paymentRequest)
    } catch (error) {
      emitLog(logger, 'error', 'Payment pricing failed.', safeErrorContext(error))
      sendError(
        res,
        500,
        'ERR_PAYMENT_INTERNAL',
        'An internal error occurred while determining the payment required for this request.'
      )
      return
    }

    if (requestPrice === 0) {
      paymentRequest.payment = { satoshisPaid: 0, accepted: true, tx: '', txid: '' }
      next()
      return
    }
    if (!isPositiveSafeInteger(requestPrice)) {
      emitLog(logger, 'error', 'Payment pricing returned an invalid value.', { requestPrice })
      sendError(res, 500, 'ERR_PAYMENT_INTERNAL', 'The configured payment price is invalid.')
      return
    }

    const orderId = req.headers['x-bsv-payment-order']
    if (reserveOrder && !validOrderId(orderId)) {
      sendError(res, 400, 'ERR_PAYMENT_ORDER', 'A valid payment order is required.')
      return
    }
    if (rawPayment === undefined) {
      await issuePaymentChallenge(wallet, res, requestPrice, logger, multipart)
      return
    }

    const parsed = await validatePaidRequest(rawPayment, requestPrice, wallet, logger, res)
    if (parsed === undefined) return

    if (
      reserveOrder &&
      typeof orderId === 'string' &&
      !(await reservePendingOrder(reserveOrder, orderId, identityKey, parsed, res))
    )
      return

    await settlePayment(paymentRequest, res, next, parsed, identityKey, {
      wallet,
      reserveOrder,
      replayStore,
      logger
    })
  }
}

function validOrderId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
}

/** Read-only, authenticated recovery on a dedicated GET route. No wallet or fulfillment authority. */
export function createPaymentLookup(
  lookup: (key: Readonly<PaymentLookupKey>) => Promise<PaymentLookupResult | undefined>
): RequestHandler {
  if (typeof lookup !== 'function') throw new TypeError('A payment lookup function is required.')
  return async (req: PaymentRequest, res) => {
    res.set({ 'Cache-Control': 'no-store' })
    const identityKey = req.auth?.identityKey
    const orderId = req.headers['x-bsv-payment-order']
    const txid = req.headers['x-bsv-payment-txid']
    const amount = req.headers['x-bsv-payment-amount']
    if (typeof identityKey !== 'string' || !isCompressedPublicKey(identityKey)) {
      sendError(res, 401, 'ERR_PAYMENT_AUTH', 'Authenticated lookup required.')
      return
    }
    if (
      req.method !== 'GET' ||
      req.headers['x-bsv-payment'] !== undefined ||
      !validOrderId(orderId) ||
      typeof txid !== 'string' ||
      !/^[a-f0-9]{64}$/.test(txid) ||
      typeof amount !== 'string' ||
      !/^[1-9]\d{0,15}$/.test(amount) ||
      !isPositiveSafeInteger(Number(amount))
    ) {
      sendError(res, 400, 'ERR_PAYMENT_LOOKUP', 'Invalid payment lookup.')
      return
    }
    const key = Object.freeze({
      orderId,
      txid,
      satoshis: Number(amount),
      identityKey: identityKey.toLowerCase()
    })
    try {
      const result = await lookup(key)
      if (
        result?.identityKey !== key.identityKey ||
        result.txid !== txid ||
        result.satoshis !== key.satoshis ||
        result.orderId !== orderId
      ) {
        sendError(res, 404, 'ERR_PAYMENT_UNKNOWN', 'No matching order.')
        return
      }
      if (result.state === 'pending') {
        res.status(202).json({ state: 'pending', txid, orderId })
      } else if (result.state === 'fulfilled') {
        res.status(200).json({ state: 'fulfilled', txid, orderId, result: result.result })
      } else {
        sendError(res, 503, 'ERR_PAYMENT_UNAVAILABLE', 'Payment status unavailable.')
      }
    } catch {
      sendError(res, 503, 'ERR_PAYMENT_UNAVAILABLE', 'Payment status unavailable.')
    }
  }
}

export type { PaymentLookupKey } from './types.js'

export type PaymentLookupResult = PaymentLookupKey &
  ({ state: 'pending' } | { state: 'fulfilled'; result: unknown })
