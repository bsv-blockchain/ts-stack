import { Hash, Utils } from '@bsv/sdk/primitives'
import { stringifyBRC100 } from '@bsv/sdk/wallet/BRC100ByteEncoding'
import type { PaymentToken } from '../PeerPayClient.js'

export const receiptInbox = 'wallet-payment-receipts-v1'

export function paymentFingerprint(payment: PaymentToken | Record<string, unknown>): string {
  return Utils.toHex(Hash.sha256(stringifyBRC100(payment), 'utf8'))
}

/** Only include validated instructions. Keep the journal token and its digest unchanged. */
export function serializePaymentNotice(token: PaymentToken): string {
  return stringifyBRC100({ ...token, ...token.customInstructions })
}
