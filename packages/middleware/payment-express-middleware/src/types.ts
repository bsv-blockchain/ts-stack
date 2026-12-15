import type { WalletInterface } from '@bsv/sdk'
import type { Request } from 'express'

export interface PaymentReceipt {
  satoshisPaid: number
  accepted: true
  tx: string
  txid: string
}

export interface PaymentRequest extends Request {
  auth?: {
    identityKey?: unknown
    supportsMultipart?: boolean
  }
  rawBody?: Uint8Array
  payment?: PaymentReceipt
}

/**
 * Replay claims must be atomic. Return false when the transaction ID has
 * already been claimed. Shared deployments should use a durable implementation.
 */
export interface PaymentReplayStore {
  claim: (transactionId: string) => boolean | Promise<boolean>
}

export interface PaymentLogger {
  error?: (message: string, context?: Record<string, unknown>) => void
  warn?: (message: string, context?: Record<string, unknown>) => void
}

export interface PaymentLookupKey {
  identityKey: string
  orderId: string
  txid: string
  satoshis: number
}

export interface PaymentMiddlewareOptions {
  /**
   * Opt a paid route into order recovery. Atomically reserve the authenticated
   * customer's order as pending before wallet internalization. Only true admits
   * this request. Keep this separate from the validated transaction replay claim.
   */
  reserveOrder?: (key: Readonly<PaymentLookupKey>) => Promise<boolean>

  calculateRequestPrice?: (req: PaymentRequest) => number | Promise<number>
  wallet: WalletInterface
  replayStore?: PaymentReplayStore
  /**
   * @deprecated Retained for source compatibility; ignored. Configure transport
   * header budgets on the HTTP server, CDN, proxy or WAF before middleware.
   */
  maxPaymentHeaderBytes?: number
  /** Advertise multipart only when raw-byte auth support is present on the request. */
  enableMultipart?: boolean
  /** Complete multipart request size, default 7 MiB. */
  maxPaymentBodyBytes?: number
  /** Serialized payment part size, default 4 MiB. */
  maxPaymentBytes?: number
  logger?: PaymentLogger
}

export interface BSVPayment {
  derivationPrefix: string
  derivationSuffix: string
  transaction: string
}
