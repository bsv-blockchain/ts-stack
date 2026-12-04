import { type Transaction } from '@bsv/sdk'
import { readRegistration } from '../core/index.js'
import { auctionOutputs } from './auction-scripts.js'
import { campaignOutputs } from './assurance-scripts.js'
import { fixedInvoiceOutputs } from './fixed-invoice.js'
import { swapLotPKH } from './swap.js'
import { URI, outputBytes, requireValue, same, type Bytes } from './bitcoin.js'
export * from './auction-scripts.js'
export * from './auction.js'
export * from './assurance-scripts.js'
export * from './crowdfunding.js'
export * from './fixed-invoice.js'
export * from './swap.js'

const compilers = new Map([
  [URI + 'crowdfund', campaignOutputs],
  [URI + 'auction', auctionOutputs],
  [URI + 'fixed-key-invoice', fixedInvoiceOutputs]
])

export function validateAdvancedRegistration(tx: Transaction, payload: Bytes): void {
  const r = readRegistration(tx)
  requireValue(same(r.bytes, payload), 'Payload differs from transaction')
  const profile = r.payload.p.profile
  if (profile === URI + 'swap-offer') {
    swapLotPKH(tx, payload)
    return
  }
  const compiler = typeof profile === 'string' ? compilers.get(profile) : undefined
  requireValue(compiler, 'Unsupported advanced profile')
  requireValue(
    compiler(payload).every(
      (o, i) => tx.outputs[i] && same(outputBytes(o), outputBytes(tx.outputs[i]))
    ),
    'Noncanonical issuance'
  )
}
export * from './swap-evidence.js'
export { verifyInput } from './bitcoin.js'
export * from './wallet.js'
