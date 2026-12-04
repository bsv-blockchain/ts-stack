import { PrivateKey, Utils } from '@bsv/sdk/primitives'
import {
  check,
  choices,
  compare,
  decodeCode,
  encodeCanonical,
  isMap,
  type EpicMap,
  type EpicScheme
} from '../core/index.js'
import { bytes, exact, invoiceSuffix, isAddressed, pubkey } from '../profiles/terms.js'
import { EpicEndpointClient } from '../protocol/client.js'
import { approvePublicInvoice, verifyRoute } from '../protocol/authority.js'
import {
  deriveInvoiceKeys,
  hex,
  openInvoiceOption,
  type InvoiceContext
} from '../protocol/invoices.js'
import { newEpicAttempt, type EpicResolved, type EpicWalletClient } from './client.js'

type Mode = 'direct' | 'facilitated'
const raw = (s: string) => Uint8Array.from(Utils.toArray(s, 'hex'))
const same = (a: unknown, b: Uint8Array) => a instanceof Uint8Array && compare(a, b) === 0

export interface InvoiceRequest {
  scheme: EpicScheme
  profile: string
  mode: Mode
  merchant: { url: string; key: Uint8Array }
  /** Enable permanent publication only after the payer reviews every exact term. */
  approvePublic?: (terms: readonly EpicMap[]) => Promise<boolean>
}
export type InvoiceOutcome =
  | { state: 'pending' | 'expired'; request: string }
  | {
      state: 'ready'
      request: string
      code: string
      terms: EpicMap
      q: Uint8Array
    }

/** Payer half of the native BRC-104 checkout introduction. Replay using the same request. */
export class EpicInvoiceClient {
  constructor(
    readonly client: EpicWalletClient,
    readonly publicFetch: typeof fetch
  ) {}
  async get(request: string, order: InvoiceRequest): Promise<InvoiceOutcome> {
    check(/^[0-9a-f]{64}$/.test(request) && isAddressed(order.profile), 'invalid invoice request')
    const payer = raw(this.client.identityKey),
      payee = pubkey(order.merchant.key),
      chain = raw(this.client.chain.genesis)
    const stream = 'invoice introduction ' + request
    const history = []
    for await (const e of this.client.journal.history(stream)) history.push(e)
    const first = history[0]
    if (first)
      check(
        first.detail.url === order.merchant.url &&
          same(first.detail.payee, payee) &&
          first.detail.scheme === order.scheme &&
          first.detail.mode === order.mode &&
          first.detail.profile === order.profile,
        'changed invoice introduction context'
      )
    const complete = history.find(e => e.kind === 'accepted')
    if (complete) {
      const { code, q, terms } = complete.detail
      check(typeof code === 'string' && isMap(terms), 'corrupt invoice history')
      return { state: 'ready', request, code, terms, q: bytes(q, 32) }
    }
    const authorize = async (visibility?: string) => {
      await this.client.scope(order.scheme, order.profile, 'payer', order.mode)
      if (visibility) await this.client.scope(order.scheme, order.profile, 'payer', visibility)
    }
    await authorize()
    if (!first)
      await this.client.journal.transition(stream, request, [undefined], {
        kind: 'created',
        time: Date.now(),
        detail: {
          url: order.merchant.url,
          payee,
          scheme: order.scheme,
          mode: order.mode,
          profile: order.profile
        }
      })
    const peer = new EpicEndpointClient(
      this.client.wallet,
      order.merchant,
      this.publicFetch,
      this.client.originator
    )
    const nonce = raw(request),
      now = () => Math.floor(Date.now() / 1000)
    let refreshed = history.find(e => e.kind === 'prepared')?.detail
    if (!refreshed) {
      const frame = await peer.exchange({ op: 'invoice-start', request: nonce })
      exact(frame, ['op', 'request', 'q', 'c', 'chain', 'payee', 'payer', 'expires'])
      check(
        frame.op === 'invoice-intro' &&
          same(frame.request, nonce) &&
          same(frame.payer, payer) &&
          same(frame.payee, payee) &&
          same(frame.chain, chain) &&
          typeof frame.expires === 'number' &&
          Number.isSafeInteger(frame.expires) &&
          frame.expires > now(),
        'invalid invoice introduction'
      )
      bytes(frame.c, 36)
      bytes(frame.q, 32)
      const secret = PrivateKey.fromRandom()
      refreshed = { ...frame, secret: Uint8Array.from(secret.toArray('be', 32)) }
      await this.client.journal.transition(stream, request, ['created'], {
        kind: 'prepared',
        time: Date.now(),
        detail: refreshed
      })
    }
    const q = bytes(refreshed.q, 32),
      c = bytes(refreshed.c, 36),
      view = PrivateKey.fromHex(hex(bytes(refreshed.secret, 32)))
    const context: InvoiceContext = {
      q,
      c,
      chain,
      ...(await deriveInvoiceKeys(this.client.wallet, q, payee, 'payer'))
    }
    const approved = history.find(e => e.kind === 'authorized')?.detail
    const viewRequest = {
      op: 'invoice-view',
      role: 'payer',
      request: nonce,
      q,
      c,
      chain,
      view: raw(view.toPublicKey().toString())
    }
    let response = await peer.exchange(
      approved?.wire && isMap(approved.wire) ? approved.wire : viewRequest
    )
    let publicHash = approved?.H
    if (response.state === 'approval') {
      exact(response, ['state', 'request', 'q', 'H', 'terms', 'salts'])
      check(
        same(response.request, nonce) &&
          same(response.q, q) &&
          response.H instanceof Uint8Array &&
          Array.isArray(response.terms) &&
          response.terms.every(isMap) &&
          Array.isArray(response.salts) &&
          order.approvePublic &&
          typeof refreshed.expires === 'number' &&
          refreshed.expires > now(),
        'unapproved public publication'
      )
      const terms = response.terms
      check(
        terms.some(t => t.profile === order.profile) &&
          terms.every(
            t =>
              same(t.payee, payee) &&
              same(t.payer, payer) &&
              t.expires === refreshed!.expires &&
              (t.facilitator === undefined ? 'direct' : 'facilitated') === order.mode
          ),
        'public proposal changed parties, route, expiry or profiles'
      )
      for (const t of terms) {
        await this.client.scope(order.scheme, String(t.profile), 'payer', 'public')
        await verifyRoute(this.client.wallet, chain, c, t)
      }
      await authorize('public')
      const protectedWallet = this.client.guardedWallet(async () => {
        for (const t of terms)
          for (const mode of ['public', order.mode])
            await this.client.scope(order.scheme, String(t.profile), 'payer', mode)
      })
      const sig = await approvePublicInvoice(
        protectedWallet,
        context,
        terms,
        response.salts.map(s => bytes(s, 32)),
        response.H,
        order.approvePublic
      )
      publicHash = response.H
      const wire = { op: 'invoice-public', request: nonce, q, H: publicHash, sig }
      await this.client.journal.transition(stream, request, ['prepared'], {
        kind: 'authorized',
        time: Date.now(),
        detail: { wire, H: publicHash }
      })
      await authorize('public')
      response = await peer.exchange(wire)
    }
    check(same(response.request, nonce), 'wrong invoice continuation')
    if (response.state === 'closed') {
      exact(response, ['state', 'request', 'reason'])
      check(response.reason === 'expired', 'unknown close reason')
      return { state: 'expired', request }
    }
    check(same(response.q, q), 'wrong invoice identifier')
    if (response.state === 'pending') {
      exact(response, ['state', 'request', 'q'])
      return { state: 'pending', request }
    }
    exact(response, ['state', 'request', 'q', 'code'])
    check(
      response.state === 'ready' &&
        typeof response.code === 'string' &&
        decodeCode(response.code).scheme === order.scheme,
      'unexpected introduction reply'
    )
    const found = await this.client.resolve(response.code, order.profile, order.mode)
    check(compare(found.registration.payload.c, c) === 0, 'substituted registration input')
    check(
      compare(found.registration.suffix, invoiceSuffix(context.settleKey, context.cancelKey)) === 0,
      'registration does not bind the authenticated invoice keys'
    )
    const alternatives = choices(found.registration.payload.p),
      visibility = found.option.public === true ? 'public' : 'sealed'
    await authorize(visibility)
    if (visibility === 'public')
      check(
        publicHash instanceof Uint8Array &&
          compare(
            encodeCanonical([
              'EPIC invoice v1',
              chain,
              c,
              q,
              found.option.L,
              context.settleKey,
              context.cancelKey
            ]),
            publicHash
          ) === 0,
        'undeclared or changed public invoice'
      )
    else check(publicHash === undefined, 'approved public proposal replaced')
    const options = alternatives.map(o => String(o.profile))
    const terms = await openInvoiceOption({
      context,
      merchant: payee,
      view,
      wallet: this.client.wallet,
      option: found.option,
      uris: options,
      index: options.indexOf(order.profile),
      now: now()
    })
    const route = await verifyRoute(this.client.wallet, chain, c, terms)
    check(
      route.mode === order.mode && same(terms.payer, payer) && terms.expires === refreshed.expires,
      'invoice differs from introduction'
    )
    await this.client.journal.transition(stream, request, ['prepared', 'authorized'], {
      kind: 'accepted',
      time: Date.now(),
      detail: { code: found.code, terms, q }
    })
    return { state: 'ready', request, code: found.code, terms, q }
  }

  /** Adapt the verified private opening to CheckoutPolicy.openInvoice. */
  opening(
    result: Extract<InvoiceOutcome, { state: 'ready' }>
  ): (r: EpicResolved) => Promise<{ terms: EpicMap; q: Uint8Array }> {
    return async r => {
      check(r.code === result.code && r.profile === result.terms.profile, 'wrong invoice opening')
      return { terms: result.terms, q: result.q }
    }
  }
}

export const newInvoiceRequest = newEpicAttempt
