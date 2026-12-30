/**
 * PeerPayClient
 *
 * Extends `MessageBoxClient` to enable Bitcoin payments using the MetaNet identity system.
 *
 * This client handles payment token creation, message transmission over HTTP/WebSocket,
 * payment reception (including acceptance and rejection logic), and listing of pending payments.
 *
 * It uses authenticated and encrypted message transmission to ensure secure payment flows
 * between identified peers on the BSV network.
 */

import { AuthFetch } from '@bsv/sdk/auth/clients/AuthFetch'
import { createNonce } from '@bsv/sdk/auth/utils/createNonce'
import { PublicKey } from '@bsv/sdk/primitives'
import { Beef, BEEF_V1, BEEF_V2, Transaction } from '@bsv/sdk/transaction'
import { Brc29RemittanceModule } from '@bsv/sdk/remittance/modules/BasicBRC29'
import {
  normalizeBRC100ByteArray,
  stringifyBRC100,
  toBRC100PortableByteArray
} from '@bsv/sdk/wallet/BRC100ByteEncoding'
import type {
  AtomicBEEF,
  Base64String,
  OriginatorDomainNameStringUnder250Bytes,
  WalletInterface
} from '@bsv/sdk/wallet/Wallet.interfaces'
import { validateBase64String } from '@bsv/sdk/wallet/validationHelpers'
import { MessageBoxClient } from './MessageBoxClient.js'
import {
  PeerPayRecovery,
  validatePeerPayId,
  type PeerPayNetwork,
  type PeerPayIntent,
  type PreparedPeerPayment,
  type PeerPayJournal,
  type PeerPayCreditReader,
  type PeerPayAcceptance,
  type PeerPayReceipt,
  type PeerPayReceiptJournal,
  type PeerPayOriginalReader
} from './PeerPayRecovery.js'
import {
  DEFAULT_PAYMENT_REQUEST_MAX_AMOUNT,
  DEFAULT_PAYMENT_REQUEST_MIN_AMOUNT,
  type IncomingPaymentPageOptions,
  type IncomingPaymentRequest,
  type MessageBoxClientOptions,
  type PaymentRequestLimits,
  type PaymentRequestMessage,
  type PaymentRequestResponse,
  type PeerMessage
} from './types.js'
import * as Logger from './Utils/logger.js'
import { normalizeMessageBoxHost } from './host.js'
import { paymentFingerprint, serializePaymentNotice } from './Utils/paymentNotice.js'
import { decodePeerPayTransaction } from './Utils/peerPayTransaction.js'

function hexToBytes(hex: string): number[] {
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    throw new TypeError('Payment request proof must be a canonical 32-byte hexadecimal string')
  }
  return hex.match(/.{2}/g)!.map(byte => Number.parseInt(byte, 16))
}

function safeParse<T>(input: any): T | undefined {
  try {
    return typeof input === 'string' ? JSON.parse(input) : input
  } catch {
    Logger.error('[PP CLIENT] Failed to parse an untrusted message body')
    return undefined
  }
}

export const STANDARD_PAYMENT_MESSAGEBOX = 'payment_inbox'
export const PAYMENT_REQUESTS_MESSAGEBOX = 'payment_requests'
export const PAYMENT_REQUEST_RESPONSES_MESSAGEBOX = 'payment_request_responses'
const STANDARD_PAYMENT_OUTPUT_INDEX = 0
const MAX_INCOMING_PAYMENTS = 1_000
const MAX_INCOMING_PAYMENT_PAGES = 10
const MAX_PAYMENT_TRANSACTION_BYTES = 64 * 1024 * 1024
const MAX_MESSAGE_ID_BYTES = 1_024
const MAX_PAYMENT_REQUEST_TEXT_BYTES = 1_024
const MAX_PAYMENT_REQUEST_DESCRIPTION_BYTES = 2_000

/** Finite local diagnostics. A failed submission can have an unknown financial outcome. */
export class PeerPaySettlementError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly stage?: string,
    readonly walletCode?: string
  ) {
    super(message)
    this.name = 'PeerPaySettlementError'
  }
}

/** The original unsigned proposal could not be confirmed cancelled. Never send its reference to a peer. */
export class PeerPayCleanupRequiredError extends PeerPaySettlementError {
  readonly #reference: string

  constructor(reference: string) {
    super(
      'Reconcile the unsigned payment in the original wallet.',
      'peerpay.cleanup_required',
      'wallet-abort'
    )
    this.name = 'PeerPayCleanupRequiredError'
    this.#reference = reference
  }

  /** For protected local storage only. Omitted from the message, stack and serialized error. */
  get reference(): string {
    return this.#reference
  }
}

function settlementFailure(
  module: Brc29RemittanceModule,
  original: unknown
): PeerPaySettlementError {
  const termination = dataRecord(original)
  const code = termination?.code
  const known =
    typeof code === 'string' &&
    [
      'brc29.invalid_option',
      'brc29.public_key_missing',
      'brc29.output_index_mismatch',
      'brc29.transaction_too_large',
      'brc29.build_failed',
      'brc29.internalize_failed'
    ].includes(code)
  const diagnostic = known ? module.getDiagnostic?.(original as object) : undefined
  const message =
    code === 'brc29.public_key_missing'
      ? 'Failed to derive recipient’s public key'
      : boundedPaymentRequestText(
          termination?.message,
          'settlement termination message',
          MAX_PAYMENT_REQUEST_DESCRIPTION_BYTES
        )
  return new PeerPaySettlementError(
    message,
    known ? code : 'brc29.terminated',
    diagnostic?.stage,
    diagnostic?.walletCode
  )
}

type PlainRecord = Record<string, unknown>

function dataRecord(value: unknown): PlainRecord | undefined {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return undefined
  const result = Object.create(null) as PlainRecord
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (typeof key !== 'string' || descriptor == null || !('value' in descriptor)) return undefined
    result[key] = descriptor.value
  }
  return result
}

function hasControlCharacters(value: string): boolean {
  return Array.from(value).some(character => {
    const codePoint = character.codePointAt(0) ?? 0
    return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)
  })
}

function boundedMessageId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    new TextEncoder().encode(value).byteLength > MAX_MESSAGE_ID_BYTES ||
    hasControlCharacters(value)
  ) {
    throw new TypeError('Incoming payment message ID is invalid')
  }
  return value
}

function boundedPaymentRequestText(
  value: unknown,
  name: string,
  maximum = MAX_PAYMENT_REQUEST_TEXT_BYTES
): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    new TextEncoder().encode(value).byteLength > maximum ||
    hasControlCharacters(value)
  ) {
    throw new TypeError(`Payment request ${name} is invalid`)
  }
  return value
}

function canonicalIdentityKey(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:02|03)[0-9a-f]{64}$/.test(value)) {
    throw new TypeError('Incoming payment sender is invalid')
  }
  try {
    if (PublicKey.fromString(value).toString() !== value) {
      throw new TypeError('Incoming payment sender is invalid')
    }
  } catch {
    throw new TypeError('Incoming payment sender is invalid')
  }
  return value
}

function normalizePaymentParams(value: unknown): PaymentParams {
  const payment = dataRecord(value)
  if (payment == null) throw new TypeError('Invalid payment details')
  const recipient = canonicalIdentityKey(payment.recipient)
  if (
    typeof payment.amount !== 'number' ||
    !Number.isSafeInteger(payment.amount) ||
    payment.amount <= 0
  ) {
    throw new TypeError('Invalid payment details: recipient and valid amount are required')
  }
  return { recipient, amount: payment.amount }
}

const MAX_PAYMENT_NOTE_CHARACTERS = 500
const MAX_PAYMENT_NOTE_BYTES = 2000
const MAX_PAYMENT_PAYMAIL_BYTES = 254
// Same grammar as parsePaymail in @bsv/ts-paymail (src/paymailAddress.ts).
// Keep the two in step: a paymail that parser accepts must keep its label here.
const PAYMAIL_ALIAS_PATTERN = /^[a-z0-9._%+-]{1,64}$/i
const PAYMAIL_DOMAIN_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const MAX_PAYMAIL_DOMAIN_CHARACTERS = 253

function isPaymailAddress(value: string): boolean {
  const separator = value.indexOf('@')
  if (separator <= 0 || separator !== value.lastIndexOf('@')) return false
  const domain = value.slice(separator + 1)
  return (
    PAYMAIL_ALIAS_PATTERN.test(value.slice(0, separator)) &&
    domain.length > 0 &&
    domain.length <= MAX_PAYMAIL_DOMAIN_CHARACTERS &&
    domain.split('.').every(label => PAYMAIL_DOMAIN_LABEL_PATTERN.test(label))
  )
}

/**
 * Returns the sender's note when it is bounded text, otherwise `undefined`.
 * An invalid note is dropped, never thrown: a throw would lose the payment.
 */
function optionalNote(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    Array.from(value).length > MAX_PAYMENT_NOTE_CHARACTERS ||
    new TextEncoder().encode(value).byteLength > MAX_PAYMENT_NOTE_BYTES ||
    hasControlCharacters(value)
  ) {
    return undefined
  }
  return value
}

/**
 * Returns the sender's paymail address when it is well formed, otherwise
 * `undefined`. An invalid value is dropped, never thrown.
 */
function optionalPaymail(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    new TextEncoder().encode(value).byteLength > MAX_PAYMENT_PAYMAIL_BYTES ||
    !isPaymailAddress(value)
  ) {
    return undefined
  }
  return value
}

function paymentInstructions(token: PlainRecord): PlainRecord {
  const nested = Object.hasOwn(token, 'customInstructions')
  const instructions = nested ? dataRecord(token.customInstructions) : token
  if (instructions == null) throw new TypeError('Incoming payment token is invalid')
  if (
    nested &&
    (Object.hasOwn(token, 'derivationPrefix') || Object.hasOwn(token, 'derivationSuffix'))
  ) {
    if (
      instructions.derivationPrefix !== token.derivationPrefix ||
      instructions.derivationSuffix !== token.derivationSuffix
    ) {
      throw new TypeError('Conflicting payment instructions')
    }
  }
  return instructions
}

function normalizePaymentToken(value: unknown, allowBase64 = false): PaymentToken {
  const token = dataRecord(value)
  if (token == null) throw new TypeError('Incoming payment token is invalid')
  const customInstructions = paymentInstructions(token)
  const transaction =
    allowBase64 && typeof token.transaction === 'string'
      ? decodePeerPayTransaction(token.transaction, MAX_PAYMENT_TRANSACTION_BYTES)
      : normalizeBRC100ByteArray(token.transaction)
  if (
    transaction == null ||
    transaction.length === 0 ||
    transaction.length > MAX_PAYMENT_TRANSACTION_BYTES
  ) {
    throw new TypeError('Incoming payment transaction is invalid')
  }
  if (
    typeof token.amount !== 'number' ||
    !Number.isSafeInteger(token.amount) ||
    token.amount <= 0
  ) {
    throw new TypeError('Incoming payment amount is invalid')
  }
  const outputIndex = token.outputIndex ?? STANDARD_PAYMENT_OUTPUT_INDEX
  if (
    typeof outputIndex !== 'number' ||
    !Number.isSafeInteger(outputIndex) ||
    outputIndex < 0 ||
    outputIndex > 0xffffffff
  ) {
    throw new TypeError('Incoming payment output index is invalid')
  }
  const note = optionalNote(token.note)
  const paymail = optionalPaymail(token.paymail)
  return {
    customInstructions: {
      derivationPrefix: validateBase64String(
        customInstructions.derivationPrefix as string,
        'derivationPrefix'
      ),
      derivationSuffix: validateBase64String(
        customInstructions.derivationSuffix as string,
        'derivationSuffix'
      )
    },
    transaction: Array.from(transaction),
    amount: token.amount,
    outputIndex,
    ...(note !== undefined ? { note } : {}),
    ...(paymail !== undefined ? { paymail } : {})
  }
}

/**
 * Serialize one payment for peers reading either BRC-29 instruction layout.
 * This is the inner body. Send it using the authenticated, encrypted transport.
 */
export function encodePeerPayBody(token: PaymentToken): string {
  return serializePaymentNotice(normalizePaymentToken(token))
}

/** Parse the inner notice only. Sender authentication and output verification remain mandatory. */
export function decodePeerPayBody(body: unknown): PaymentToken {
  return normalizePaymentToken(typeof body === 'string' ? JSON.parse(body) : body, true)
}

// Some older senders emitted plain BEEF. Only the last transaction of a
// complete, unambiguous graph may be upgraded. An Atomic envelope keeps its
// explicitly declared subject and can never fall back to this path.
function incomingToken(body: unknown): PaymentToken {
  const token = decodePeerPayBody(body)
  const bytes = token.transaction
  if (bytes.length < 4) return token
  const version = new DataView(Uint8Array.from(bytes.slice(0, 4)).buffer).getUint32(0, true)
  if (version !== BEEF_V1 && version !== BEEF_V2) return token
  const graph = Beef.fromBinaryStrict(bytes)
  const subject = graph.txs.at(-1)?.txid
  if (
    !subject ||
    graph.atomicTxid != null ||
    new Set(graph.txs.map(tx => tx.txid)).size !== graph.txs.length ||
    !graph.isAtomic(subject)
  ) {
    throw new TypeError('Ambiguous PeerPay transaction')
  }
  const transaction = graph.findAtomicTransaction(subject)?.toAtomicBEEF(false)
  if (
    transaction == null ||
    transaction.length > MAX_PAYMENT_TRANSACTION_BYTES ||
    Transaction.fromAtomicBEEF(transaction).id('hex') !== subject
  ) {
    throw new TypeError('Invalid PeerPay transaction')
  }
  return { ...token, transaction }
}

function acknowledgementRevision(message: PeerMessage): string | undefined {
  const row = dataRecord(message)
  if (!row || !Object.hasOwn(row, 'ackRevision')) return undefined
  if (typeof row.ackRevision !== 'string' || !/^[a-f0-9]{64}$/.test(row.ackRevision)) {
    throw new TypeError('Invalid inbox acknowledgement revision')
  }
  return row.ackRevision
}

function paymentFromMessage(value: unknown): IncomingPayment | null {
  const message = dataRecord(value)
  if (message == null) return null
  let body: unknown = message.body
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body) as unknown
    } catch {
      return null
    }
  }
  const payment = dataRecord(body)
  if (payment == null || (payment.sender != null && payment.sender !== message.sender)) return null
  try {
    return {
      messageId: boundedMessageId(message.messageId),
      sender: canonicalIdentityKey(message.sender),
      token: incomingToken(payment)
    }
  } catch {
    return null
  }
}

interface ParsedPaymentRequest {
  messageId: string
  sender: string
  body: PaymentRequestMessage
}

function paymentRequestFromMessage(value: unknown): ParsedPaymentRequest | null {
  const message = dataRecord(value)
  if (message == null) return null
  let body: unknown = message.body
  if (typeof body === 'string') body = safeParse(body)
  const request = dataRecord(body)
  if (request == null) return null

  try {
    const messageId = boundedMessageId(message.messageId)
    const sender = canonicalIdentityKey(message.sender)
    if (request.senderIdentityKey !== sender) return null
    const requestId = boundedPaymentRequestText(request.requestId, 'ID')
    if (typeof request.requestProof !== 'string' || !/^[0-9a-f]{64}$/.test(request.requestProof)) {
      return null
    }
    const common = {
      requestId,
      senderIdentityKey: sender,
      requestProof: request.requestProof
    }
    if (request.cancelled === true) {
      return { messageId, sender, body: { ...common, cancelled: true } }
    }
    if (request.cancelled != null && request.cancelled !== false) return null
    if (
      typeof request.amount !== 'number' ||
      !Number.isSafeInteger(request.amount) ||
      request.amount <= 0 ||
      typeof request.expiresAt !== 'number' ||
      !Number.isSafeInteger(request.expiresAt) ||
      request.expiresAt <= 0
    ) {
      return null
    }
    return {
      messageId,
      sender,
      body: {
        ...common,
        amount: request.amount,
        description: boundedPaymentRequestText(
          request.description,
          'description',
          MAX_PAYMENT_REQUEST_DESCRIPTION_BYTES
        ),
        expiresAt: request.expiresAt
      }
    }
  } catch {
    return null
  }
}

function paymentRequestResponseFromMessage(value: unknown): PaymentRequestResponse | null {
  const message = dataRecord(value)
  if (message == null) return null
  let body: unknown = message.body
  if (typeof body === 'string') body = safeParse(body)
  const response = dataRecord(body)
  if (response == null) return null

  try {
    const messageId = boundedMessageId(message.messageId)
    const sender = canonicalIdentityKey(message.sender)
    const requestId = boundedPaymentRequestText(response.requestId, 'response request ID')
    const note =
      response.note == null
        ? undefined
        : boundedPaymentRequestText(
            response.note,
            'response note',
            MAX_PAYMENT_REQUEST_DESCRIPTION_BYTES
          )
    if (response.status === 'declined') {
      return {
        messageId,
        sender,
        requestId,
        status: 'declined',
        ...(note == null ? {} : { note })
      }
    }
    if (
      response.status !== 'paid' ||
      typeof response.amountPaid !== 'number' ||
      !Number.isSafeInteger(response.amountPaid) ||
      response.amountPaid <= 0
    ) {
      return null
    }
    return {
      messageId,
      sender,
      requestId,
      status: 'paid',
      amountPaid: response.amountPaid,
      ...(note == null ? {} : { note })
    }
  } catch {
    return null
  }
}

function normalizePaymentRequestLimits(
  limits?: PaymentRequestLimits
): Required<PaymentRequestLimits> {
  const normalizedLimits = limits == null ? undefined : dataRecord(limits)
  if (limits != null && normalizedLimits == null) {
    throw new TypeError('Payment request limits are invalid')
  }
  const minAmount: unknown = normalizedLimits?.minAmount ?? DEFAULT_PAYMENT_REQUEST_MIN_AMOUNT
  const maxAmount: unknown = normalizedLimits?.maxAmount ?? DEFAULT_PAYMENT_REQUEST_MAX_AMOUNT
  if (
    typeof minAmount !== 'number' ||
    !Number.isSafeInteger(minAmount) ||
    minAmount < 0 ||
    typeof maxAmount !== 'number' ||
    !Number.isSafeInteger(maxAmount) ||
    maxAmount <= 0 ||
    minAmount > maxAmount
  ) {
    throw new TypeError('Payment request limits are invalid')
  }
  return { minAmount, maxAmount }
}

interface PaymentRequestClassification {
  active: IncomingPaymentRequest[]
  expiredMessageIds: string[]
  outOfRangeMessageIds: string[]
  cancelledOriginalMessageIds: string[]
  malformedMessageIds: string[]
}

/**
 * Configuration options for initializing PeerPayClient.
 */
export interface PeerPayClientConfig {
  /** For recoverable payments, distinguish test chains that BRC-100 exposes as testnet. */
  currentNetwork?: () => Promise<PeerPayNetwork>
  networkPreset?: MessageBoxClientOptions['networkPreset']
  serverIdentityKeysByHost?: NonNullable<MessageBoxClientOptions['serverIdentityKeysByHost']>
  messageBoxHost?: string
  messageBox?: string
  walletClient: WalletInterface
  enableLogging?: boolean // Added optional logging flag,
  originator?: OriginatorDomainNameStringUnder250Bytes
}

/**
 * Represents the parameters required to initiate a payment.
 */
export interface PaymentParams {
  recipient: string
  amount: number
}

/**
 * Represents a structured payment token.
 */
export interface PaymentToken {
  customInstructions: {
    derivationPrefix: Base64String
    derivationSuffix: Base64String
  }
  transaction: AtomicBEEF
  amount: number
  outputIndex?: number
  /**
   * Sender's note. Optional, at most 500 characters and 2,000 bytes, no control
   * characters. Unverified text from the sender.
   */
  note?: string
  /**
   * Sender's paymail address (`name@domain`), as sent by a legacy paymail
   * wallet. Optional and unverified: the sender controls this text.
   */
  paymail?: string
}

/**
 * Represents an incoming payment received via MessageBox.
 */
export interface IncomingPayment {
  messageId: string
  sender: string
  token: PaymentToken
  outputIndex?: number
}

interface PaymentSource {
  host: string
  messageId: string
  sender: string
  fingerprint: string
  paged: boolean
  fee?: string
  revision?: string
}

export interface IncomingPaymentPage {
  /** Canonical source for this page and any indexed recovery on a new client. */
  host: string
  offset: number
  nextOffset: number
  hasMore: boolean
  /** Unreadable, malformed or additional-payment messages left in the inbox. */
  skipped: number
  payments: IncomingPayment[]
}

/**
 * PeerPayClient enables peer-to-peer Bitcoin payments using MessageBox.
 */
export class PeerPayClient extends MessageBoxClient {
  private readonly paymentSources = new WeakMap<IncomingPayment | PaymentToken, PaymentSource>()
  // Never evict a previous decision and then silently bind its ID to another delivery.
  // Retain only bounded source metadata, never a payment, note or transaction.
  readonly #legacySelections = new Map<string, PaymentSource | null>()
  private readonly inboxNetwork?: PeerPayNetwork
  private readonly chainReader?: () => Promise<PeerPayNetwork>
  private readonly peerPayWalletClient: WalletInterface
  private _authFetchInstance?: AuthFetch
  private readonly messageBox: string
  private readonly settlementModule: Brc29RemittanceModule
  private readonly activePaymentRequestMutations = new Set<string>()

  constructor(config: PeerPayClientConfig) {
    const { messageBoxHost, walletClient, enableLogging = false, originator } = config

    super({
      host: messageBoxHost,
      walletClient,
      enableLogging,
      originator,
      networkPreset: config.networkPreset,
      serverIdentityKeysByHost: config.serverIdentityKeysByHost
    })

    this.inboxNetwork = (
      { mainnet: 'main', testnet: 'test', teratestnet: 'ttn', local: undefined } as const
    )[config.networkPreset ?? 'mainnet']
    this.chainReader = config.currentNetwork
    this.messageBox = config.messageBox ?? STANDARD_PAYMENT_MESSAGEBOX
    this.peerPayWalletClient = walletClient
    this.originator = originator

    this.settlementModule = new Brc29RemittanceModule({
      protocolID: [2, '3241645161d8'],
      labels: ['peerpay'],
      description: 'PeerPay payment',
      outputDescription: 'Payment for PeerPay transaction',
      internalizeProtocol: 'wallet payment',
      refundFeeSatoshis: 1000,
      minRefundSatoshis: 1000
    })
  }

  private get authFetchInstance(): AuthFetch {
    this._authFetchInstance ??= new AuthFetch(
      this.peerPayWalletClient,
      undefined,
      undefined,
      this.originator
    )
    return this._authFetchInstance
  }

  /**
   * Allows payment requests from a specific identity key by setting
   * the recipientFee to 0 for the payment_requests message box.
   *
   * @param {Object} params - Parameters.
   * @param {string} params.identityKey - The identity key to allow payment requests from.
   * @returns {Promise<void>} Resolves when the permission is set.
   */
  async allowPaymentRequestsFrom({ identityKey }: { identityKey: string }): Promise<void> {
    await this.setMessageBoxPermission({
      messageBox: PAYMENT_REQUESTS_MESSAGEBOX,
      sender: identityKey,
      recipientFee: 0
    })
  }

  /**
   * Blocks payment requests from a specific identity key by setting
   * the recipientFee to -1 for the payment_requests message box.
   *
   * @param {Object} params - Parameters.
   * @param {string} params.identityKey - The identity key to block payment requests from.
   * @returns {Promise<void>} Resolves when the permission is set.
   */
  async blockPaymentRequestsFrom({ identityKey }: { identityKey: string }): Promise<void> {
    await this.setMessageBoxPermission({
      messageBox: PAYMENT_REQUESTS_MESSAGEBOX,
      sender: identityKey,
      recipientFee: -1
    })
  }

  /**
   * Lists all permissions for the payment_requests message box, mapped to
   * a simplified { identityKey, allowed } structure.
   *
   * A permission is considered "allowed" if recipientFee >= 0 (0 = always allow,
   * positive = payment required). A recipientFee of -1 means blocked.
   *
   * @returns {Promise<Array<{ identityKey: string, allowed: boolean }>>} Resolved with the list of permissions.
   */
  async listPaymentRequestPermissions(): Promise<Array<{ identityKey: string; allowed: boolean }>> {
    const permissions = await this.listMessageBoxPermissions({
      messageBox: PAYMENT_REQUESTS_MESSAGEBOX
    })
    // Filter to only per-sender entries (sender is not null/empty).
    // Use the status field returned by the server to determine allowed state.
    return permissions
      .filter(p => p.sender != null && p.sender !== '')
      .map(p => ({
        identityKey: p.sender ?? '',
        allowed: p.status !== 'blocked'
      }))
  }

  /**
   * Generates a valid payment token for a recipient.
   *
   * This function derives a unique public key for the recipient, constructs a P2PKH locking script,
   * and creates a payment action with the specified amount.
   *
   * @param {PaymentParams} payment - The payment details.
   * @param {string} payment.recipient - The recipient's identity key.
   * @param {number} payment.amount - The amount in satoshis to send.
   * @returns {Promise<PaymentToken>} A valid payment token containing transaction details.
   * @throws {Error} If the recipient's public key cannot be derived.
   */
  async createPaymentToken(payment: PaymentParams): Promise<PaymentToken> {
    return await this.buildPaymentToken(normalizePaymentParams(payment))
  }

  private async buildPaymentToken(
    normalizedPayment: PaymentParams,
    intentId?: string,
    wallet: WalletInterface = this.peerPayWalletClient
  ): Promise<PaymentToken> {
    const settlement = dataRecord(
      await this.settlementModule.buildSettlement(
        {
          threadId: intentId ?? 'peerpay',
          option: {
            amountSatoshis: normalizedPayment.amount,
            payee: normalizedPayment.recipient,
            labels: intentId === undefined ? ['peerpay'] : ['peerpay', intentId],
            description: 'PeerPay payment'
          }
        },
        {
          wallet,
          originator: this.originator,
          now: () => Date.now(),
          logger: Logger
        }
      )
    )

    if (settlement?.action === 'terminate') {
      throw settlementFailure(this.settlementModule, settlement.termination)
    }
    if (settlement?.action !== 'settle') {
      throw new Error('Payment settlement module did not produce a settlement')
    }

    Logger.log('[PP CLIENT] Payment settlement artifact created')

    const artifact = dataRecord(settlement.artifact)
    const normalizedArtifact = normalizePaymentToken({
      customInstructions: artifact?.customInstructions,
      transaction: artifact?.transaction,
      amount: artifact?.amountSatoshis,
      outputIndex: artifact?.outputIndex
    })
    return {
      customInstructions: normalizedArtifact.customInstructions,
      transaction: normalizedArtifact.transaction as AtomicBEEF,
      amount: normalizedArtifact.amount,
      ...(normalizedArtifact.outputIndex === 0
        ? {}
        : { outputIndex: normalizedArtifact.outputIndex })
    }
  }

  private recoveryIntent(input: PeerPayIntent): {
    intent: PeerPayIntent
    recovery: PeerPayRecovery
  } {
    const raw = dataRecord(input)
    if (
      this.messageBox.trim() !== this.messageBox ||
      this.messageBox === '' ||
      new TextEncoder().encode(this.messageBox).length > 128 ||
      hasControlCharacters(this.messageBox)
    ) {
      throw new TypeError('Invalid PeerPay inbox')
    }
    const { amount, recipient } = normalizePaymentParams(raw)
    const sender = canonicalIdentityKey(raw?.sender)
    const id = raw?.id as string
    validatePeerPayId(id)
    const recovery = new PeerPayRecovery(
      this.peerPayWalletClient,
      this.originator,
      raw?.network as PeerPayNetwork,
      raw?.host as string,
      this.chainReader
    )
    const intent = Object.freeze({
      amount,
      recipient,
      sender,
      id,
      network: recovery.network,
      host: recovery.host
    })
    return { intent, recovery }
  }

  /**
   * Reserve an ID durably before the sole funding operation. A rejected or interrupted
   * preparation leaves the reservation in place for reconciliation by its wallet label.
   */
  async prepareRecoverablePayment(
    input: PeerPayIntent,
    journal: PeerPayJournal
  ): Promise<PreparedPeerPayment> {
    const { intent, recovery } = this.recoveryIntent(input)
    if (
      typeof journal?.save !== 'function' ||
      typeof journal.checkpoint !== 'function' ||
      typeof journal.load !== 'function' ||
      typeof journal.loadCheckpoint !== 'function'
    ) {
      throw new TypeError('A durable PeerPay journal is required')
    }
    await recovery.identity(intent.sender)
    if ((await journal.reserve(intent)) !== true)
      throw new Error('PeerPay intent already reserved. Reconcile the original payment.')
    await recovery.identity(intent.sender)
    const funding = recovery.fundingWallet(intent, this.messageBox, journal)
    let token: PaymentToken
    try {
      token = normalizePaymentToken(await this.buildPaymentToken(intent, intent.id, funding.wallet))
    } catch (error) {
      const reference = funding.unsignedReference()
      if (reference !== undefined) throw new PeerPayCleanupRequiredError(reference)
      throw error
    }
    const payment = await recovery.original(intent, token, this.messageBox)
    await journal.save(payment)
    return payment
  }

  /** Reattach a signed original after a lost reply. Never signs, sends or replaces a transaction. */
  async recoverOriginalPayment(
    input: PeerPayIntent,
    journal: PeerPayJournal,
    readOriginal: PeerPayOriginalReader
  ): Promise<PreparedPeerPayment> {
    const { intent, recovery } = this.recoveryIntent(input)
    await recovery.identity(intent.sender)
    if ((await journal.load(intent.id)) !== undefined)
      throw new Error('PeerPay original already retained')
    const checkpoint = await journal.loadCheckpoint(intent.id)
    if (
      checkpoint?.messageBox !== this.messageBox ||
      Object.entries(intent).some(
        ([key, value]) => checkpoint[key as keyof PeerPayIntent] !== value
      )
    ) {
      throw new Error('Missing or mismatched PeerPay checkpoint')
    }
    const token = await recovery.recover({ ...checkpoint }, readOriginal)
    const payment = await recovery.original(intent, normalizePaymentToken(token), this.messageBox)
    await recovery.identity(intent.sender)
    await journal.save(payment)
    return payment
  }

  private async retainedPayment(input: PeerPayIntent, journal: PeerPayJournal) {
    const { intent, recovery } = this.recoveryIntent(input)
    await recovery.identity(intent.sender)
    const retained = dataRecord(await journal.load(intent.id))
    if (
      retained?.messageBox !== this.messageBox ||
      Object.entries(intent).some(([key, value]) => retained[key] !== value)
    ) {
      throw new Error('Missing or mismatched PeerPay journal entry')
    }
    const payment = await recovery.original(
      intent,
      normalizePaymentToken(retained.token),
      this.messageBox
    )
    if (
      payment.txid !== retained.txid ||
      payment.outputIndex !== retained.outputIndex ||
      payment.tokenHash !== retained.tokenHash
    ) {
      throw new Error('Retained PeerPay payment changed')
    }
    return { payment, recovery }
  }

  /** Relay the original only. A relay acknowledgement does not establish recipient credit or mining. */
  async deliverRecoverablePayment(input: PeerPayIntent, journal: PeerPayJournal): Promise<void> {
    const { payment, recovery } = await this.retainedPayment(input, journal)
    await recovery.send(payment)
  }

  /** Verify the recipient's signed credit statement against the original, independently of mining. */
  async verifyPaymentReceipt(input: PeerPayIntent, journal: PeerPayJournal): Promise<boolean> {
    return (await this.readVerifiedPaymentReceipt(input, journal)) !== undefined
  }

  /** Read and verify the recipient's signature from the sender's authenticated receipt inbox. */
  async readVerifiedPaymentReceipt(
    input: PeerPayIntent,
    journal: PeerPayJournal
  ): Promise<PeerPayReceipt | undefined> {
    const { payment, recovery } = await this.retainedPayment(input, journal)
    return await recovery.readReceipt(payment)
  }

  /**
   * Accept a v1 payment from one authenticated inbox. Confirm durable ownership using
   * a fresh output read before issuing a receipt and acknowledging the payment.
   */
  async acceptPaymentWithReceipt(
    intentId: string,
    network: PeerPayNetwork,
    host: string,
    readCredits: PeerPayCreditReader,
    receipts?: PeerPayReceiptJournal
  ): Promise<PeerPayAcceptance> {
    validatePeerPayId(intentId)
    const recovery = new PeerPayRecovery(
      this.peerPayWalletClient,
      this.originator,
      network,
      host,
      this.chainReader
    )
    return await this.withPaymentMutation(intentId, async () => {
      const recipient = await recovery.identity()
      const read = async () =>
        await recovery.transport.listMessagesLite({
          messageBox: this.messageBox,
          host: recovery.host,
          messageId: intentId,
          limit: 2,
          pageSize: 2,
          maxPages: 1
        })
      const rows = await read()
      const incoming = rows.length === 1 ? paymentFromMessage(rows[0]) : null
      if (incoming?.messageId !== intentId || rows[0].payment !== undefined) {
        throw new Error('Expected one original PeerPay message without additional payments')
      }
      const revision = acknowledgementRevision(rows[0])
      const credit = await recovery.incomingCredit(incoming, this.messageBox, recipient)
      return await recovery.accept(
        intentId,
        credit,
        readCredits,
        async () => await this.internalizePayment(incoming),
        async () => await this.acknowledgeReceiptOriginal(recovery, incoming, revision, read),
        this.messageBox,
        receipts
      )
    })
  }

  private async acknowledgeReceiptOriginal(
    recovery: PeerPayRecovery,
    incoming: IncomingPayment,
    revision: string | undefined,
    read: () => Promise<PeerMessage[]>
  ): Promise<string> {
    const { messageId } = incoming
    if (revision === undefined) {
      const rows = await read()
      const observed =
        rows.length === 1 && rows[0].payment === undefined ? paymentFromMessage(rows[0]) : null
      if (
        observed?.messageId !== messageId ||
        observed.sender !== incoming.sender ||
        paymentFingerprint(observed.token) !== paymentFingerprint(incoming.token)
      ) {
        throw new Error('PeerPay original changed before acknowledgement')
      }
      revision = acknowledgementRevision(rows[0])
    }
    return revision === undefined
      ? await recovery.transport.acknowledgeMessage({
          messageIds: [messageId],
          host: recovery.host
        })
      : await recovery.transport.acknowledgeOriginal(messageId, recovery.host, revision)
  }

  private selectedNotice(payment: IncomingPayment): PaymentSource {
    const source = this.paymentSources.get(payment)
    if (
      !source?.messageId ||
      source.messageId !== payment.messageId ||
      source.sender !== payment.sender ||
      source.fingerprint !== paymentFingerprint(incomingToken(payment.token))
    ) {
      throw new Error('Re-list the original payment and verify the sender and output.')
    }
    return source
  }

  /**
   * Import the selected payment only. Leave the notice for independent wallet
   * read-back, receipt delivery and conditional cleanup. Never retry an uncertain
   * import without first reconciling the original wallet output.
   */
  async acceptPaymentWithoutAcknowledgement(
    payment: IncomingPayment
  ): Promise<{ payment: IncomingPayment; paymentResult: unknown }> {
    const { messageId } = this.selectedNotice(payment)
    return await this.withPaymentMutation(
      messageId,
      async () =>
        await this.internalizePayment(await this.verifiedIncomingPayment(payment, messageId, true))
    )
  }

  /**
   * Send or verify a v1 receipt for one independently confirmed credit. Neither
   * imports nor acknowledges the payment. A lost response leaves delivery unproven.
   */
  async sendCreditedPaymentReceipt(
    payment: IncomingPayment,
    network: PeerPayNetwork,
    readCredits: PeerPayCreditReader,
    receipts?: PeerPayReceiptJournal
  ): Promise<PeerPayAcceptance> {
    const { messageId, host } = this.selectedNotice(payment)
    validatePeerPayId(messageId)
    return await this.withPaymentMutation(messageId, async () => {
      const recovery = new PeerPayRecovery(
        this.peerPayWalletClient,
        this.originator,
        network,
        host,
        this.chainReader
      )
      const recipient = await recovery.identity()
      const incoming = await this.verifiedIncomingPayment(payment, messageId, true)
      const credit = await recovery.incomingCredit(incoming, this.messageBox, recipient)
      await recovery.requireCredit(credit, readCredits)
      // Recheck the exact revision after wallet/journal I/O and retain this
      // client's authenticated server pin for the unpaid receipt submission.
      const receiptSent = await recovery.sendReceipt(
        credit,
        messageId,
        this.messageBox,
        receipts,
        this,
        async () => {
          this.selectedNotice(payment)
          await this.verifiedIncomingPayment(incoming, messageId, true)
          await recovery.identity(recipient)
        }
      )
      return { credit, receiptSent, acknowledged: false }
    })
  }

  /**
   * Remove an already credited payment from its original relay. Re-list on this
   * client after a restart. Requires a revision-capable relay and one independently
   * confirmed wallet credit. Never imports, funds, refunds or sends a receipt.
   */
  async acknowledgeCreditedPayment(
    payment: IncomingPayment,
    network: PeerPayNetwork,
    readCredits: PeerPayCreditReader
  ): Promise<void> {
    const messageId = boundedMessageId(payment?.messageId)
    const source = this.paymentSources.get(payment)
    if (!source?.revision) {
      throw new Error(
        'Re-list the payment on its original relay with conditional acknowledgement support.'
      )
    }
    await this.withPaymentMutation(messageId, async () => {
      const recovery = new PeerPayRecovery(
        this.peerPayWalletClient,
        this.originator,
        network,
        source.host,
        this.chainReader
      )
      const recipient = await recovery.identity()
      const incoming = await this.verifiedIncomingPayment(payment, messageId, true)
      const credit = await recovery.incomingCredit(incoming, this.messageBox, recipient)
      await recovery.requireCredit(credit, readCredits)
      const status = await this.acknowledgeInboxMessage(messageId, source.host, source.revision)
      if (status !== 'success') throw new Error('PeerPay acknowledgement was not confirmed')
    })
  }

  /**
   * Resolve and check a no-fee inbox before funding. Pass this exact host to
   * sendPayment or retain it in the recovery intent. A quote is not a receipt.
   */
  async preflightPayment(recipient: string, hostOverride?: string): Promise<string> {
    const identity = canonicalIdentityKey(recipient)
    const host =
      hostOverride == null
        ? await this.uniquePaymentHost(identity)
        : normalizeMessageBoxHost(hostOverride)
    const quote = await this.getMessageBoxQuote(
      { recipient: identity, messageBox: this.messageBox },
      host
    )
    if (!('recipientFee' in quote) || quote.recipientFee !== 0 || quote.deliveryFee !== 0) {
      throw new Error('PeerPay requires an available inbox with no delivery or recipient fee.')
    }
    return host
  }

  private async uniquePaymentHost(identity: string): Promise<string> {
    const ads = await this.queryAdvertisements(identity)
    const hosts = new Set(ads.map(ad => normalizeMessageBoxHost(ad.host)))
    if (hosts.size !== 1) throw new Error('PeerPay requires one verified recipient inbox.')
    return [...hosts][0]
  }

  protected override isPaymentInbox(messageBox: string): boolean {
    return messageBox === this.messageBox
  }

  private rememberSelection(messageId: string, source: PaymentSource | null): void {
    const prior = this.#legacySelections.get(messageId)
    if (prior === undefined) {
      if (this.#legacySelections.size < MAX_INCOMING_PAYMENTS) {
        this.#legacySelections.set(
          messageId,
          source?.host === this.configuredInboxHost ? { ...source } : null
        )
      }
      return
    }
    if (prior === null) return
    if (
      source?.host !== prior.host ||
      prior.host !== this.configuredInboxHost ||
      prior.sender !== source.sender ||
      prior.fingerprint !== source.fingerprint ||
      prior.paged !== source.paged ||
      prior.fee !== source.fee ||
      (prior.revision !== undefined && prior.revision !== source.revision)
    ) {
      this.#legacySelections.set(messageId, null)
      return
    }
    // An unversioned live notification can gain a revision on its first authenticated read.
    prior.revision ??= source.revision
  }

  private listedPayments(
    messages: Array<PeerMessage | null>,
    host?: string,
    paged = false
  ): IncomingPayment[] {
    const seen = new Set<string>()
    const payments: IncomingPayment[] = []
    for (const message of messages) {
      if (!message) continue
      const payment = this.listedPayment(message, host, paged)
      if (!payment) continue
      if (seen.has(payment.messageId)) this.rememberSelection(payment.messageId, null)
      seen.add(payment.messageId)
      payments.push(payment)
    }
    return payments
  }

  private listedPayment(
    message: PeerMessage,
    overrideHost?: string,
    paged = false,
    fee = this.importedFee(message)
  ): IncomingPayment | null {
    const payment =
      message.payment !== undefined && fee === undefined ? null : paymentFromMessage(message)
    const host = this.sourceOfMessage(message) ?? overrideHost ?? this.configuredInboxHost
    if (payment != null) {
      const source = {
        host: normalizeMessageBoxHost(host),
        messageId: payment.messageId,
        sender: payment.sender,
        fingerprint: paymentFingerprint(payment.token),
        revision: acknowledgementRevision(message),
        fee,
        paged
      }
      this.rememberSelection(payment.messageId, source)
      this.paymentSources.set(payment, source)
      this.paymentSources.set(payment.token, source)
    } else {
      const id = dataRecord(message)?.messageId
      if (typeof id === 'string' && id.length <= MAX_MESSAGE_ID_BYTES)
        this.rememberSelection(id, null)
    }
    return payment
  }

  /**
   * Sends Bitcoin to a PeerPay recipient.
   *
   * Resolves the relay before creating a payment and uses that same route for delivery.
   *
   * @param {PaymentParams} payment - The payment details.
   * @param {string} payment.recipient - The recipient's identity key.
   * @param {number} payment.amount - The amount in satoshis to send.
   * @param {string} [hostOverride] - Optional host override for the message box server.
   * @returns {Promise<any>} Resolves with the payment result.
   * @throws {Error} If the recipient is missing or the amount is invalid.
   */
  async sendPayment(payment: PaymentParams, hostOverride?: string): Promise<any> {
    const normalizedPayment = normalizePaymentParams(payment)
    const host = normalizeMessageBoxHost(
      hostOverride ?? (await this.resolveHostForRecipient(normalizedPayment.recipient))
    )
    const paymentToken = await this.createPaymentToken(normalizedPayment)

    await this.sendMessage(
      {
        recipient: normalizedPayment.recipient,
        messageBox: this.messageBox,
        maximumPayment: 0,
        body: encodePeerPayBody(paymentToken)
      },
      host
    )
  }

  /**
   * Sends Bitcoin to a PeerPay recipient over WebSockets.
   *
   * This function generates a payment token and transmits it over WebSockets
   * using `sendLiveMessage`. The recipient's identity key is explicitly included
   * to ensure proper message routing.
   *
   * @param {PaymentParams} payment - The payment details.
   * @param {string} payment.recipient - The recipient's identity key.
   * @param {number} payment.amount - The amount in satoshis to send.
   * @param {string} [overrideHost] - Optional host override for WebSocket connection.
   * @returns {Promise<void>} Resolves when the payment has been sent.
   * @throws {Error} If payment token generation fails.
   */
  async sendLivePayment(payment: PaymentParams, overrideHost?: string): Promise<void> {
    const normalizedPayment = normalizePaymentParams(payment)
    const host = normalizeMessageBoxHost(
      overrideHost ?? (await this.resolveHostForRecipient(normalizedPayment.recipient))
    )
    const paymentToken = await this.createPaymentToken(normalizedPayment)
    const message = {
      recipient: normalizedPayment.recipient,
      messageBox: this.messageBox,
      maximumPayment: 0,
      body: encodePeerPayBody(paymentToken)
    }
    // sendLiveMessage owns the single HTTP fallback. If its reply is lost,
    // a second submission cannot establish whether the first one succeeded.
    await this.sendLiveMessage(message, host)
  }

  /**
   * Listens for incoming Bitcoin payments over WebSockets.
   *
   * This function listens for messages in the standard payment message box and
   * converts incoming `PeerMessage` objects into `IncomingPayment` objects
   * before invoking the `onPayment` callback.
   *
   * @param {Object} obj - The configuration object.
   * @param {Function} obj.onPayment - Callback function triggered when a payment is received.
   * @param {string} [obj.overrideHost] - Optional host override for WebSocket connection.
   * @returns {Promise<void>} Resolves when the listener is successfully set up.
   */
  async listenForLivePayments({
    onPayment,
    overrideHost
  }: {
    onPayment: (payment: IncomingPayment) => void
    overrideHost?: string
  }): Promise<void> {
    await this.listenForLiveMessages({
      messageBox: this.messageBox,
      overrideHost,

      // Convert PeerMessage → IncomingPayment before calling onPayment
      onMessage: (message: PeerMessage) => {
        const incomingPayment = this.listedPayment(message, overrideHost)
        if (incomingPayment == null) return
        onPayment(incomingPayment)
      }
    })
  }

  /**
   * Accepts an incoming Bitcoin payment and moves it into the default wallet basket.
   *
   * This function processes a received payment by submitting it for internalization
   * using the wallet client's `internalizeAction` method. The payment details
   * are extracted from the `IncomingPayment` object.
   * JavaScript ID-only selection requires an unambiguous notice retained by this client.
   *
   * @param {IncomingPayment} payment - The payment object containing transaction details.
   * @returns {Promise<any>} Resolves with the payment result if successful.
   * @throws {Error} If payment processing fails.
   */
  async acceptPayment(payment: IncomingPayment): Promise<any> {
    const messageId = boundedMessageId(payment?.messageId)
    return await this.withPaymentMutation(messageId, async () => {
      const { incoming, acknowledge } = await this.resolveFreshIncomingPayment(payment, messageId)
      const result = await this.internalizePayment(incoming)
      try {
        await acknowledge()
      } catch {
        // Funds are already in local custody. A later retry may acknowledge the
        // message, but must not report the completed wallet mutation as a failure.
        Logger.warn('[PP CLIENT] Payment was accepted but acknowledgement failed')
      }
      return result
    })
  }

  private async withPaymentMutation<T>(messageId: string, operation: () => Promise<T>): Promise<T> {
    if (this.activePaymentRequestMutations.has(messageId)) {
      throw new Error('Payment message is already being processed by this client')
    }
    this.activePaymentRequestMutations.add(messageId)
    try {
      return await operation()
    } finally {
      this.activePaymentRequestMutations.delete(messageId)
      // Even an unbound decision may be retried after a different delivery takes its ID.
      this.rememberSelection(messageId, null)
    }
  }

  private async checkLegacyRecipient(
    payment: IncomingPayment,
    source: PaymentSource
  ): Promise<void> {
    if (!this.inboxNetwork) throw new Error('Re-list this payment and verify the network.')
    const recovery = new PeerPayRecovery(
      this.peerPayWalletClient,
      this.originator,
      this.inboxNetwork,
      source.host,
      this.chainReader
    )
    const recipient = await recovery.identity()
    // A small rejection can skip settlement. Verify even that output belongs to this wallet.
    await recovery.incomingCredit(payment, this.messageBox, recipient)
    await recovery.identity(recipient)
    if (
      source.host !== this.configuredInboxHost ||
      this.#legacySelections.get(source.messageId) !== source
    ) {
      throw new Error('Re-list the payment on its original relay.')
    }
  }

  private paymentSelection(payment: IncomingPayment, messageId: string) {
    const fields = dataRecord(payment)
    const original = this.paymentSources.get(payment)
    const legacy =
      !original && fields?.messageId === messageId && Object.keys(fields).length === 1
        ? this.#legacySelections.get(messageId)
        : undefined
    if (!legacy && (fields?.token == null || fields.sender == null)) {
      throw new Error(
        'Re-list the payment on its original relay and verify the sender and output. A message ID alone cannot identify a payment.'
      )
    }
    if (legacy && legacy.host !== this.configuredInboxHost)
      throw new Error('Re-list the payment on the configured relay.')
    const source = legacy ?? original ?? this.paymentSources.get(fields?.token as PaymentToken)
    return { source, legacy, token: fields?.token }
  }

  private async relistPayment(
    messageId: string,
    source: PaymentSource | undefined,
    requirePage: boolean
  ) {
    if (source && (source.paged || requirePage)) {
      const page = await this.listIncomingPaymentsPage({ host: source.host, messageId, limit: 2 })
      return page.payments
    }
    if (source?.fee !== undefined) return this.indexedPayments(messageId, source.host, source.fee)
    return this.findIncomingPaymentsByMessageId(messageId, source?.host)
  }

  private async verifiedIncomingPayment(
    payment: IncomingPayment,
    messageId: string,
    requirePage = false
  ) {
    const { source, legacy, token } = this.paymentSelection(payment, messageId)
    const matches = await this.relistPayment(messageId, source, requirePage)
    const current = matches.length === 1 ? matches[0] : undefined
    const observed = current && this.paymentSources.get(current)
    if (
      current?.messageId !== messageId ||
      (source && source.host !== observed?.host) ||
      source?.fee !== observed?.fee ||
      (source?.messageId ?? payment.messageId) !== messageId ||
      (source?.sender ?? payment.sender) !== current.sender ||
      (source?.revision !== undefined && source.revision !== observed?.revision) ||
      (source?.fingerprint ?? paymentFingerprint(incomingToken(token))) !==
        paymentFingerprint(incomingToken(current.token))
    ) {
      throw new Error('Incoming payment is not present exactly once in the authenticated inbox')
    }
    if (legacy) await this.checkLegacyRecipient(current, legacy)
    return current
  }

  private async resolveFreshIncomingPayment(payment: IncomingPayment, messageId: string) {
    const incoming = await this.verifiedIncomingPayment(payment, messageId)
    const acknowledge = async () => {
      const source = this.paymentSources.get(incoming)
      // An older relay can only delete by ID. Bound its exposure by checking
      // the original again after wallet work, immediately before the ACK.
      const checked =
        source?.revision === undefined
          ? await this.verifiedIncomingPayment(incoming, messageId)
          : incoming
      const fresh = this.paymentSources.get(checked)
      if (fresh?.paged) {
        return await this.acknowledgeInboxMessage(messageId, fresh.host, fresh.revision)
      }
      if (fresh?.revision !== undefined) {
        return await this.acknowledgePaymentNotice(messageId, fresh.host, fresh.revision)
      }
      return await this.acknowledgeMessage({
        messageIds: [messageId],
        host: fresh?.host ?? this.configuredInboxHost
      })
    }
    return { incoming, acknowledge }
  }

  /**
   * Read one authenticated page without paying relay fees or settling any payment.
   * Keep each returned payment on this client for a fresh, source-bound lookup.
   * After a restart, use the retained host and messageId to review the original again.
   */
  async listIncomingPaymentsPage(
    options: IncomingPaymentPageOptions = {}
  ): Promise<IncomingPaymentPage> {
    const { messages, ...page } = await this.readInboxPage(this.messageBox, options)
    const payments = this.listedPayments(messages, page.host, true)
    if (options.messageId && payments.length === 0 && this.#legacySelections.has(options.messageId))
      this.rememberSelection(options.messageId, null)
    return { ...page, skipped: messages.length - payments.length, payments }
  }

  /** Performs a bounded indexed lookup instead of scanning the whole inbox. */
  async findIncomingPaymentsByMessageId(
    messageId: string,
    overrideHost?: string
  ): Promise<IncomingPayment[]> {
    return await this.indexedPayments(boundedMessageId(messageId), overrideHost)
  }

  // Only a selected legacy payment can carry proof of a successful fee import.
  // Re-read the fee without internalizing it again or trusting paymentOutcome.
  private async indexedPayments(requestedMessageId: string, overrideHost?: string, fee?: string) {
    const messages = await this.listMessagesLite({
      messageBox: this.messageBox,
      host: overrideHost,
      messageId: requestedMessageId,
      limit: 2,
      pageSize: 2,
      maxPages: 1
    })
    const paymentData = messages[0]?.payment
    const matchesFee =
      fee === undefined
        ? paymentData === undefined
        : paymentData !== undefined && paymentFingerprint(paymentData) === fee
    if (messages.length !== 1 || messages[0].messageId !== requestedMessageId || !matchesFee) {
      if (messages.length > 0 || this.#legacySelections.has(requestedMessageId))
        this.rememberSelection(requestedMessageId, null)
      return []
    }
    const payment = this.listedPayment(messages[0], overrideHost, false, fee)
    return payment == null ? [] : [payment]
  }

  private async internalizePayment(
    payment: IncomingPayment
  ): Promise<{ payment: IncomingPayment; paymentResult: unknown }> {
    Logger.log('[PP CLIENT] Processing an authenticated payment')

    const transaction = toBRC100PortableByteArray(payment.token.transaction)
    if (transaction == null || transaction.length === 0) {
      throw new Error('Payment transaction must be a non-empty BRC-100 byte array')
    }

    const acceptResult = dataRecord(
      await this.settlementModule.acceptSettlement(
        {
          threadId: 'peerpay',
          sender: payment.sender,
          settlement: {
            customInstructions: {
              derivationPrefix: payment.token.customInstructions.derivationPrefix,
              derivationSuffix: payment.token.customInstructions.derivationSuffix
            },
            transaction,
            amountSatoshis: payment.token.amount,
            outputIndex: payment.token.outputIndex ?? STANDARD_PAYMENT_OUTPUT_INDEX
          }
        },
        {
          wallet: this.peerPayWalletClient,
          originator: this.originator,
          now: () => Date.now(),
          logger: Logger
        }
      )
    )

    if (acceptResult?.action === 'terminate') {
      throw settlementFailure(this.settlementModule, acceptResult.termination)
    }
    if (acceptResult?.action !== 'accept') {
      throw new Error('Payment settlement module did not accept the payment')
    }

    const receiptData = dataRecord(acceptResult.receiptData)
    const paymentResult = dataRecord(receiptData?.internalizeResult)
    if (paymentResult?.accepted !== true) {
      throw new Error('Wallet did not accept the payment.')
    }

    Logger.log('[PP CLIENT] Payment internalized successfully')
    return { payment, paymentResult }
  }

  /**
   * Rejects an incoming Bitcoin payment by refunding it to the sender, minus a fee.
   *
   * If the payment amount is too small (less than 1000 satoshis after deducting the fee),
   * the payment is simply acknowledged and ignored. Otherwise, the function first accepts
   * the payment, then sends a new transaction refunding the sender, and acknowledges
   * only after the refund send succeeds. Internalization failure prevents the refund.
   * This ordering is not a durable refund journal; reconcile uncertain send outcomes
   * before retrying, because the current protocol provides no exactly-once refund guarantee.
   * JavaScript ID-only selection requires an unambiguous notice retained by this client.
   *
   * @param {IncomingPayment} payment - The payment object containing transaction details.
   * @returns {Promise<void>} Resolves when the payment is either acknowledged or refunded.
   */
  async rejectPayment(payment: IncomingPayment): Promise<void> {
    const messageId = boundedMessageId(payment?.messageId)
    await this.withPaymentMutation(messageId, async () => {
      await this.rejectPaymentWithoutLock(payment, messageId)
    })
  }

  private async rejectPaymentWithoutLock(
    payment: IncomingPayment,
    messageId: string
  ): Promise<void> {
    const { incoming, acknowledge } = await this.resolveFreshIncomingPayment(payment, messageId)

    if (incoming.token.amount - 1000 < 1000) {
      Logger.log('[PP CLIENT] Payment amount too small after fee, just acknowledging.')

      try {
        Logger.log('[PP CLIENT] Attempting to acknowledge a small payment message...')
        if (this.authFetch === null || this.authFetch === undefined) {
          Logger.warn(
            '[PP CLIENT] Warning: authFetch is undefined! Ensure PeerPayClient is initialized correctly.'
          )
        }
        await acknowledge()
        Logger.log('[PP CLIENT] Small payment message acknowledged')
      } catch (error: any) {
        if (
          error != null &&
          typeof error === 'object' &&
          'message' in error &&
          typeof (error as { message: unknown }).message === 'string' &&
          (error as { message: string }).message.includes('401')
        ) {
          Logger.warn('[PP CLIENT] Authentication failed while acknowledging a payment')
        } else {
          Logger.error('[PP CLIENT] Error acknowledging a payment message')
          throw error // Only throw if it's another type of error
        }
      }

      return
    }

    Logger.log('[PP CLIENT] Accepting payment before refunding...')
    await this.internalizePayment(incoming)

    Logger.log('[PP CLIENT] Sending authenticated payment refund...')
    await this.sendPayment({
      recipient: incoming.sender,
      amount: incoming.token.amount - 1000 // Deduct fee
    })

    Logger.log('[PP CLIENT] Payment successfully rejected and refunded.')

    try {
      Logger.log('[PP CLIENT] Acknowledging payment message after refunding...')
      await acknowledge()
      Logger.log('[PP CLIENT] Acknowledgment after refund successful.')
    } catch {
      Logger.error('[PP CLIENT] Error acknowledging a refunded payment message')
    }
  }

  /**
   * Retrieves a list of incoming Bitcoin payments from the message box.
   *
   * This function queries the message box for new messages and transforms
   * them into `IncomingPayment` objects by extracting relevant fields.
   *
   * @param {string} [overrideHost] - Optional host override to list payments from
   * @returns {Promise<IncomingPayment[]>} Resolves with an array of pending payments.
   */
  async listIncomingPayments(overrideHost?: string): Promise<IncomingPayment[]> {
    const messages = await this.listMessages({
      messageBox: this.messageBox,
      host: overrideHost,
      limit: MAX_INCOMING_PAYMENTS,
      pageSize: 100,
      maxPages: MAX_INCOMING_PAYMENT_PAGES
    })
    if (!Array.isArray(messages) || messages.length > MAX_INCOMING_PAYMENTS) {
      throw new Error('Incoming payment collection exceeds the configured limit')
    }
    return this.listedPayments(messages, overrideHost)
  }

  /**
   * Lists all responses to payment requests from the payment_request_responses message box.
   *
   * Retrieves messages and parses each as a PaymentRequestResponse.
   *
   * @param {string} [hostOverride] - Optional host override for the message box server.
   * @returns {Promise<PaymentRequestResponse[]>} Resolves with an array of payment request responses.
   */
  async listPaymentRequestResponses(hostOverride?: string): Promise<PaymentRequestResponse[]> {
    const messages = await this.listMessages({
      messageBox: PAYMENT_REQUEST_RESPONSES_MESSAGEBOX,
      host: hostOverride,
      limit: MAX_INCOMING_PAYMENTS,
      pageSize: 100,
      maxPages: MAX_INCOMING_PAYMENT_PAGES
    })
    if (!Array.isArray(messages) || messages.length > MAX_INCOMING_PAYMENTS) {
      throw new Error('Payment request response collection exceeds the configured limit')
    }
    return messages.flatMap(message => {
      const response = paymentRequestResponseFromMessage(message)
      return response == null ? [] : [response]
    })
  }

  /**
   * Listens for incoming payment requests in real time via WebSocket.
   *
   * Wraps listenForLiveMessages on the payment_requests box and converts each
   * incoming PeerMessage into an IncomingPaymentRequest before calling onRequest.
   *
   * @param {Object} params - Listener configuration.
   * @param {Function} params.onRequest - Callback invoked when a new payment request arrives.
   * @param {string} [params.overrideHost] - Optional host override for the WebSocket connection.
   * @returns {Promise<void>} Resolves when the listener is established.
   */
  async listenForLivePaymentRequests({
    onRequest,
    overrideHost
  }: {
    onRequest: (request: IncomingPaymentRequest) => void
    overrideHost?: string
  }): Promise<void> {
    await this.listenForLiveMessages({
      messageBox: PAYMENT_REQUESTS_MESSAGEBOX,
      overrideHost,
      onMessage: (message: PeerMessage) => {
        const item = paymentRequestFromMessage(message)
        if (item == null || item.body.cancelled === true || item.body.expiresAt <= Date.now())
          return
        const body = item.body
        return this.getIdentityKey().then(async identityKey => {
          try {
            await this.verifyPaymentRequestProof(item, canonicalIdentityKey(identityKey))
            const { requestId, amount, description, expiresAt } = body
            onRequest({
              messageId: item.messageId,
              sender: item.sender,
              requestId,
              amount,
              description,
              expiresAt
            })
          } catch {
            Logger.warn('[PP CLIENT] Discarding an unauthenticated live payment request')
          }
        })
      }
    })
  }

  /**
   * Listens for payment request responses in real time via WebSocket.
   *
   * Wraps listenForLiveMessages on the payment_request_responses box and converts each
   * incoming PeerMessage into a PaymentRequestResponse before calling onResponse.
   *
   * @param {Object} params - Listener configuration.
   * @param {Function} params.onResponse - Callback invoked when a new response arrives.
   * @param {string} [params.overrideHost] - Optional host override for the WebSocket connection.
   * @returns {Promise<void>} Resolves when the listener is established.
   */
  async listenForLivePaymentRequestResponses({
    onResponse,
    overrideHost
  }: {
    onResponse: (response: PaymentRequestResponse) => void
    overrideHost?: string
  }): Promise<void> {
    await this.listenForLiveMessages({
      messageBox: PAYMENT_REQUEST_RESPONSES_MESSAGEBOX,
      overrideHost,
      onMessage: (message: PeerMessage) => {
        const response = paymentRequestResponseFromMessage(message)
        if (response == null) return
        onResponse(response)
      }
    })
  }

  /**
   * Fulfills an incoming payment request by sending the requested payment and
   * notifying the requester with a 'paid' response in the payment_request_responses box.
   * Also acknowledges the original request message.
   *
   * @param {Object} params - Fulfillment parameters.
   * @param {IncomingPaymentRequest} params.request - The incoming payment request to fulfill.
   * @param {string} [params.note] - Optional note to include in the response.
   * @param {string} [hostOverride] - Optional host override for the message box server.
   * @returns {Promise<void>} Resolves when payment is sent and acknowledgment is complete.
   */
  async fulfillPaymentRequest(
    params: { request: IncomingPaymentRequest; note?: string },
    hostOverride?: string
  ): Promise<void> {
    const fulfillment = dataRecord(params)
    const requestedPayment = dataRecord(fulfillment?.request)
    if (fulfillment == null || requestedPayment == null) {
      throw new TypeError('Payment request fulfillment is invalid')
    }
    const messageId = boundedMessageId(requestedPayment.messageId)
    const note =
      fulfillment.note == null
        ? undefined
        : boundedPaymentRequestText(
            fulfillment.note,
            'response note',
            MAX_PAYMENT_REQUEST_DESCRIPTION_BYTES
          )

    await this.withFreshPaymentRequest(messageId, hostOverride, async request => {
      await this.sendPayment({ recipient: request.sender, amount: request.amount }, hostOverride)

      const response: PaymentRequestResponse = {
        requestId: request.requestId,
        status: 'paid',
        amountPaid: request.amount,
        ...(note != null && { note })
      }

      await this.sendMessage(
        {
          recipient: request.sender,
          messageBox: PAYMENT_REQUEST_RESPONSES_MESSAGEBOX,
          body: stringifyBRC100(response)
        },
        hostOverride
      )

      try {
        await this.acknowledgeMessage({ messageIds: [request.messageId], host: hostOverride })
      } catch {
        Logger.warn('[PP CLIENT] Payment request was fulfilled but acknowledgement failed')
      }
    })
  }

  /**
   * Declines an incoming payment request by notifying the requester with a 'declined'
   * response in the payment_request_responses box and acknowledging the original request.
   *
   * @param {Object} params - Decline parameters.
   * @param {IncomingPaymentRequest} params.request - The incoming payment request to decline.
   * @param {string} [params.note] - Optional note explaining why the request was declined.
   * @param {string} [hostOverride] - Optional host override for the message box server.
   * @returns {Promise<void>} Resolves when the response is sent and request is acknowledged.
   */
  async declinePaymentRequest(
    params: { request: IncomingPaymentRequest; note?: string },
    hostOverride?: string
  ): Promise<void> {
    const decline = dataRecord(params)
    const requestedPayment = dataRecord(decline?.request)
    if (decline == null || requestedPayment == null) {
      throw new TypeError('Payment request decline is invalid')
    }
    const messageId = boundedMessageId(requestedPayment.messageId)
    const note =
      decline.note == null
        ? undefined
        : boundedPaymentRequestText(
            decline.note,
            'response note',
            MAX_PAYMENT_REQUEST_DESCRIPTION_BYTES
          )

    await this.withFreshPaymentRequest(messageId, hostOverride, async request => {
      const response: PaymentRequestResponse = {
        requestId: request.requestId,
        status: 'declined',
        ...(note != null && { note })
      }

      await this.sendMessage(
        {
          recipient: request.sender,
          messageBox: PAYMENT_REQUEST_RESPONSES_MESSAGEBOX,
          body: stringifyBRC100(response)
        },
        hostOverride
      )

      try {
        await this.acknowledgeMessage({ messageIds: [request.messageId], host: hostOverride })
      } catch {
        Logger.warn('[PP CLIENT] Payment request was declined but acknowledgement failed')
      }
    })
  }

  /**
   * Sends a payment request to a recipient via the payment_requests message box.
   *
   * Generates a unique requestId using createNonce, looks up the caller's identity key,
   * and sends a PaymentRequestMessage to the recipient.
   *
   * @param {Object} params - Payment request parameters.
   * @param {string} params.recipient - The identity key of the intended payer.
   * @param {number} params.amount - The amount in satoshis being requested (must be > 0).
   * @param {string} params.description - Human-readable reason for the payment request.
   * @param {number} params.expiresAt - Unix timestamp (ms) when the request expires.
   * @param {string} [hostOverride] - Optional host override for the message box server.
   * @returns {Promise<{ requestId: string }>} The generated requestId for this request.
   * @throws {Error} If amount is <= 0.
   */
  async requestPayment(
    params: { recipient: string; amount: number; description: string; expiresAt: number },
    hostOverride?: string
  ): Promise<{ requestId: string; requestProof: string }> {
    const request = dataRecord(params)
    if (request == null) throw new TypeError('Payment request is invalid')
    const recipient = canonicalIdentityKey(request.recipient)
    if (
      typeof request.amount !== 'number' ||
      !Number.isSafeInteger(request.amount) ||
      request.amount <= 0
    ) {
      throw new TypeError('Invalid payment request: amount must be a positive safe integer')
    }
    const description = boundedPaymentRequestText(
      request.description,
      'description',
      MAX_PAYMENT_REQUEST_DESCRIPTION_BYTES
    )
    if (
      typeof request.expiresAt !== 'number' ||
      !Number.isSafeInteger(request.expiresAt) ||
      request.expiresAt <= Date.now()
    ) {
      throw new TypeError('Payment request expiry must be a future safe-integer timestamp')
    }

    const requestId = await createNonce(this.peerPayWalletClient, 'self', this.originator)
    const normalizedRequestId = boundedPaymentRequestText(requestId, 'ID')
    const senderIdentityKey = canonicalIdentityKey(await this.getIdentityKey())

    const proofData = Array.from(new TextEncoder().encode(normalizedRequestId + recipient))
    const { hmac } = await this.peerPayWalletClient.createHmac(
      {
        data: proofData,
        protocolID: [2, 'payment request auth'],
        keyID: normalizedRequestId,
        counterparty: recipient
      },
      this.originator
    )
    if (
      !Array.isArray(hmac) ||
      hmac.length !== 32 ||
      !hmac.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    ) {
      throw new Error('Wallet returned an invalid payment request proof')
    }
    const requestProof = hmac.map(byte => byte.toString(16).padStart(2, '0')).join('')

    const body: PaymentRequestMessage = {
      requestId: normalizedRequestId,
      amount: request.amount,
      description,
      expiresAt: request.expiresAt,
      senderIdentityKey,
      requestProof
    }

    try {
      await this.sendMessage(
        {
          recipient,
          messageBox: PAYMENT_REQUESTS_MESSAGEBOX,
          body: stringifyBRC100(body)
        },
        hostOverride
      )
    } catch (err: any) {
      // Translate HTTP 403 (permission denied) into a user-friendly message.
      if (typeof err?.message === 'string' && err.message.includes('403')) {
        throw new Error("Payment request blocked — you are not on the recipient's whitelist.")
      }
      throw err
    }

    return { requestId: normalizedRequestId, requestProof }
  }

  /**
   * Lists all incoming payment requests from the payment_requests message box.
   *
   * Automatically filters out:
   * - Expired requests (expiresAt < now), which are acknowledged and discarded.
   * - Cancelled requests (a cancellation message with the same requestId exists),
   *   both the original and cancellation messages are acknowledged and discarded.
   * - Out-of-range requests (when limits are provided), which are acknowledged and discarded.
   *
   * @param {string} [hostOverride] - Optional host override for the message box server.
   * @param {PaymentRequestLimits} [limits] - Optional min/max satoshi limits for filtering.
   * @returns {Promise<IncomingPaymentRequest[]>} Resolves with active, valid payment requests.
   */
  async listIncomingPaymentRequests(
    hostOverride?: string,
    limits?: PaymentRequestLimits
  ): Promise<IncomingPaymentRequest[]> {
    const normalizedLimits = normalizePaymentRequestLimits(limits)
    const messages = await this.listMessages({
      messageBox: PAYMENT_REQUESTS_MESSAGEBOX,
      host: hostOverride,
      limit: MAX_INCOMING_PAYMENTS,
      pageSize: 100,
      maxPages: MAX_INCOMING_PAYMENT_PAGES
    })
    if (!Array.isArray(messages) || messages.length > MAX_INCOMING_PAYMENTS) {
      throw new Error('Incoming payment request collection exceeds the configured limit')
    }
    const myIdentityKey = canonicalIdentityKey(await this.getIdentityKey())
    const now = Date.now()
    const parsedRequests = this.parsePaymentRequestMessages(messages)
    const cancellations = await this.collectPaymentRequestCancellations(
      parsedRequests.parsed,
      myIdentityKey
    )
    const classified = await this.classifyPaymentRequests(
      parsedRequests.parsed,
      cancellations.cancelledRequests,
      myIdentityKey,
      now,
      normalizedLimits
    )
    const malformedMessageIds = [
      ...parsedRequests.malformedMessageIds,
      ...cancellations.malformedMessageIds,
      ...classified.malformedMessageIds
    ]

    await this.acknowledgePaymentRequestMessages(classified.expiredMessageIds, hostOverride)
    await this.acknowledgePaymentRequestMessages(
      [...classified.cancelledOriginalMessageIds, ...cancellations.cancelMessageIds],
      hostOverride
    )
    await this.acknowledgePaymentRequestMessages(classified.outOfRangeMessageIds, hostOverride)
    await this.acknowledgePaymentRequestMessages(malformedMessageIds, hostOverride)

    return classified.active
  }

  private parsePaymentRequestMessages(messages: PeerMessage[]): {
    parsed: ParsedPaymentRequest[]
    malformedMessageIds: string[]
  } {
    const parsed: ParsedPaymentRequest[] = []
    const malformedMessageIds: string[] = []

    for (const message of messages) {
      const item = paymentRequestFromMessage(message)
      if (item != null) {
        parsed.push(item)
        continue
      }
      try {
        const record = dataRecord(message)
        if (record != null) malformedMessageIds.push(boundedMessageId(record.messageId))
      } catch {
        // Never issue a state-changing acknowledgement for an invalid identifier.
      }
    }
    return { parsed, malformedMessageIds }
  }

  private async verifyPaymentRequestProof(
    item: ParsedPaymentRequest,
    myIdentityKey: string
  ): Promise<void> {
    const proofData = Array.from(new TextEncoder().encode(item.body.requestId + myIdentityKey))
    const result = dataRecord(
      await this.peerPayWalletClient.verifyHmac(
        {
          data: proofData,
          hmac: hexToBytes(item.body.requestProof),
          protocolID: [2, 'payment request auth'],
          keyID: item.body.requestId,
          counterparty: item.sender
        },
        this.originator
      )
    )
    if (result?.valid !== true) throw new Error('Invalid payment request proof')
  }

  private async collectPaymentRequestCancellations(
    parsed: ParsedPaymentRequest[],
    myIdentityKey: string
  ): Promise<{
    cancelledRequests: Map<string, string>
    cancelMessageIds: string[]
    malformedMessageIds: string[]
  }> {
    const cancelledRequests = new Map<string, string>()
    const cancelMessageIds: string[] = []
    const malformedMessageIds: string[] = []

    for (const item of parsed) {
      if (item.body.cancelled !== true) continue
      try {
        await this.verifyPaymentRequestProof(item, myIdentityKey)
        cancelledRequests.set(item.body.requestId, item.sender)
        cancelMessageIds.push(item.messageId)
      } catch {
        Logger.warn('[PP CLIENT] Invalid cancellation proof; discarding request')
        malformedMessageIds.push(item.messageId)
      }
    }
    return { cancelledRequests, cancelMessageIds, malformedMessageIds }
  }

  private async classifyPaymentRequests(
    parsed: ParsedPaymentRequest[],
    cancelledRequests: Map<string, string>,
    myIdentityKey: string,
    now: number,
    limits: Required<PaymentRequestLimits>
  ): Promise<PaymentRequestClassification> {
    const classification: PaymentRequestClassification = {
      active: [],
      expiredMessageIds: [],
      outOfRangeMessageIds: [],
      cancelledOriginalMessageIds: [],
      malformedMessageIds: []
    }
    const duplicateCounts = new Map<string, number>()
    for (const item of parsed) {
      if (item.body.cancelled === true) continue
      const key = `${item.sender}\0${item.body.requestId}`
      duplicateCounts.set(key, (duplicateCounts.get(key) ?? 0) + 1)
    }

    for (const item of parsed) {
      if (item.body.cancelled === true) continue
      const { requestId, amount, description, expiresAt } = item.body

      if ((duplicateCounts.get(`${item.sender}\0${requestId}`) ?? 0) !== 1) {
        classification.malformedMessageIds.push(item.messageId)
        continue
      }

      if (expiresAt <= now) {
        classification.expiredMessageIds.push(item.messageId)
        continue
      }
      if (cancelledRequests.has(requestId) && cancelledRequests.get(requestId) === item.sender) {
        classification.cancelledOriginalMessageIds.push(item.messageId)
        continue
      }
      if (amount < limits.minAmount || amount > limits.maxAmount) {
        classification.outOfRangeMessageIds.push(item.messageId)
        continue
      }

      try {
        await this.verifyPaymentRequestProof(item, myIdentityKey)
      } catch {
        Logger.warn('[PP CLIENT] Invalid request proof; discarding request')
        classification.malformedMessageIds.push(item.messageId)
        continue
      }

      classification.active.push({
        messageId: item.messageId,
        sender: item.sender,
        requestId,
        amount,
        description,
        expiresAt
      })
    }
    return classification
  }

  private async acknowledgePaymentRequestMessages(
    messageIds: string[],
    host?: string
  ): Promise<void> {
    if (messageIds.length > 0) {
      await this.acknowledgeMessage({ messageIds, host })
    }
  }

  private async resolveFreshPaymentRequest(
    messageId: string,
    hostOverride?: string
  ): Promise<IncomingPaymentRequest> {
    const matches = (await this.listIncomingPaymentRequests(hostOverride)).filter(
      request => request.messageId === messageId
    )
    if (matches.length !== 1) {
      throw new Error('Payment request is not present exactly once in the authenticated inbox')
    }
    return matches[0]
  }

  private async withFreshPaymentRequest(
    messageId: string,
    hostOverride: string | undefined,
    operation: (request: IncomingPaymentRequest) => Promise<void>
  ): Promise<void> {
    await this.withPaymentMutation(messageId, async () => {
      await operation(await this.resolveFreshPaymentRequest(messageId, hostOverride))
    })
  }

  /**
   * Cancels a previously sent payment request by sending a cancellation message
   * with the same requestId and `cancelled: true`.
   *
   * @param {Object} params - Cancellation parameters.
   * @param {string} params.recipient - The identity key of the recipient of the original request.
   * @param {string} params.requestId - The requestId of the payment request to cancel.
   * @param {string} [hostOverride] - Optional host override for the message box server.
   * @returns {Promise<void>} Resolves when the cancellation message has been sent.
   */
  async cancelPaymentRequest(
    params: { recipient: string; requestId: string; requestProof: string },
    hostOverride?: string
  ): Promise<void> {
    const cancellation = dataRecord(params)
    if (cancellation == null) throw new TypeError('Payment request cancellation is invalid')
    const recipient = canonicalIdentityKey(cancellation.recipient)
    const requestId = boundedPaymentRequestText(cancellation.requestId, 'ID')
    if (
      typeof cancellation.requestProof !== 'string' ||
      !/^[0-9a-f]{64}$/.test(cancellation.requestProof)
    ) {
      throw new TypeError('Payment request proof is invalid')
    }
    const senderIdentityKey = canonicalIdentityKey(await this.getIdentityKey())

    const body: PaymentRequestMessage = {
      requestId,
      senderIdentityKey,
      requestProof: cancellation.requestProof,
      cancelled: true
    }

    await this.sendMessage(
      {
        recipient,
        messageBox: PAYMENT_REQUESTS_MESSAGEBOX,
        body: stringifyBRC100(body)
      },
      hostOverride
    )
  }
}
