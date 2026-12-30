import { eachInOrder } from '../core/sequence.js'
import { Transaction } from '@bsv/sdk/transaction'
import {
  check,
  compare,
  encodeCode,
  encodeCanonical,
  outpoint,
  payloadDigest,
  type EpicPayload,
  type EpicScheme
} from '../core/index.js'
import { bytes, invoiceSuffix } from '../profiles/terms.js'
import { hex, type InvoiceContext } from '../protocol/invoices.js'
import type { InvoiceIssuerPorts } from '../server/introduction.js'
import { latestDraftEvent, refusedDraft } from './issuance-draft.js'
import type { EpicWalletClient } from './client.js'

/** Wallet-backed implementation of the two money-moving introduction ports. The merchant
 * provides its order deadline, authenticated viewer custody and consent using the other ports. */
export class WalletInvoiceIssuer implements Pick<InvoiceIssuerPorts, 'reserve' | 'issueOrRecover'> {
  constructor(
    readonly client: EpicWalletClient,
    readonly scheme: EpicScheme,
    readonly reservationDeadline: (request: Uint8Array, payer: Uint8Array) => Promise<number>,
    /** Recover exactly the original, signed BRC-100 action from wallet/processor records by label. */
    readonly recoverAction: (
      attempt: string,
      operation: 'anchor' | 'issue'
    ) => Promise<Transaction | undefined>,
    /** Exact configured order capabilities to authorize before allocating an on-chain anchor. */
    readonly reservationScopes: readonly {
      profile: string
      mode: 'direct' | 'facilitated'
      visibility: 'sealed' | 'public'
    }[] = []
  ) {}

  async reserve(
    request: Uint8Array,
    payer: Uint8Array
  ): Promise<{ c: Uint8Array; expires: number }> {
    const attempt = hex(bytes(request, 32)),
      stream = 'invoice order ' + attempt
    let first = (await this.client.journal.page(stream, 0, 1))[0]
    if (!first) {
      const expires = await this.reservationDeadline(request, payer)
      check(
        Number.isSafeInteger(expires) && expires > Math.floor(Date.now() / 1000),
        'invalid order deadline'
      )
      first = await this.client.journal.transition(stream, attempt, [undefined], {
        kind: 'created',
        time: Date.now(),
        detail: { payer, expires }
      })
    }
    check(
      first.detail.payer instanceof Uint8Array &&
        compare(first.detail.payer, payer) === 0 &&
        typeof first.detail.expires === 'number',
      'changed order principal'
    )
    const existing = await latestDraftEvent(this.client.journal, 'anchor:' + attempt, attempt)
    let anchor
    if (existing?.kind === 'signing') {
      const tx = await this.recoverAction(attempt, 'anchor')
      check(tx, 'original invoice anchor requires reconciliation')
      anchor = await this.client.recoverAnchor(tx, attempt)
    } else {
      check(
        existing?.kind === 'signed' || first.detail.expires > Math.floor(Date.now() / 1000),
        'expired invoice order'
      )
      if (!existing || refusedDraft(existing)) {
        check(
          this.scheme === 'epic-unsafe' || this.reservationScopes.length > 0,
          'missing invoice reservation scope'
        )
        await eachInOrder(this.reservationScopes, s =>
          this.client.scopes(this.scheme, s.profile, 'issuer', [s.mode, s.visibility])
        )
      }
      anchor = await this.client.createAnchor(attempt)
    }
    return { c: outpoint(anchor.tx.id('hex'), anchor.vout), expires: first.detail.expires }
  }

  async issueOrRecover(
    request: Uint8Array,
    payload: EpicPayload,
    context: InvoiceContext,
    expires: number,
    reconcileOnly = false
  ): Promise<string | undefined> {
    const attempt = hex(bytes(request, 32)),
      code = encodeCode(payloadDigest(encodeCanonical(payload)), this.scheme)
    const order = (await this.client.journal.page('invoice order ' + attempt, 0, 1))[0]
    check(
      order?.detail.expires === expires &&
        compare(context.c, payload.c) === 0 &&
        hex(context.chain) === this.client.chain.genesis,
      'invoice order context mismatch'
    )
    const issue = await this.client.issuanceHistory(code)
    const retry =
      issue.length === 1 &&
      issue[0].attempt === attempt &&
      refusedDraft(await latestDraftEvent(this.client.journal, code, attempt))
    if (issue.length === 0 || retry) {
      if (reconcileOnly || expires <= Math.floor(Date.now() / 1000)) return undefined
      const anchor = await this.client.createAnchor(attempt)
      check(
        compare(payload.c, outpoint(anchor.tx.id('hex'), anchor.vout)) === 0,
        'invoice uses a different anchor'
      )
      await this.client.issue(
        {
          inputs: [anchor],
          scheme: this.scheme,
          payload,
          suffix: invoiceSuffix(context.settleKey, context.cancelKey)
        },
        attempt
      )
    } else if (issue.length === 1) {
      check(issue[0].attempt === attempt, 'competing issuance request')
      const tx = await this.recoverAction(attempt, 'issue')
      if (!tx) return undefined
      await this.client.recordIssued(code, attempt, tx)
    }
    // Returning an already submitted artifact remains safe after the order deadline.
    await this.client.publishIssued(code, reconcileOnly || expires <= Math.floor(Date.now() / 1000))
    return code
  }
}
