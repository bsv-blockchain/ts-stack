import { stringifyBRC100 } from '@bsv/sdk/wallet/BRC100ByteEncoding'
import type { PaymentToken } from '../PeerPayClient.js'

/** Only include validated instructions. Keep the journal token and its digest unchanged. */
export function serializePaymentNotice(token: PaymentToken): string {
  return stringifyBRC100({ ...token, ...token.customInstructions })
}
