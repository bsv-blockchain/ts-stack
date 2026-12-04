import { Utils, type WalletInterface } from '@bsv/sdk'
import {
  check,
  compare,
  decodeCanonical,
  decodeCode,
  encodeCanonical,
  isMap,
  payloadDigest,
  requireScope,
  type EpicCertificationGate,
  type EpicMap,
  type EpicPayload,
  type EpicScheme
} from '../core/index.js'
import { bytes, exact, pubkey } from '../profiles/terms.js'
import {
  createSealedOptions,
  deriveInvoiceKeys,
  freshInvoiceId,
  hex,
  type InvoiceContext
} from '../protocol/invoices.js'
import { createPublicOptions, publicInvoiceProposal } from '../protocol/authority.js'
import { checkoutNamespace, type AttemptStore } from './store.js'

export interface InvoiceIssuerPorts {
  /** Reserve a consumed output exactly once by request; recover the same outpoint after restart. */
  reserve(request: Uint8Array, payer: Uint8Array): Promise<{ c: Uint8Array; expires: number }>
  /** Protect each one-use private key in wallet storage before returning its public key.
   * Obtain facilitator's key directly on the independently authenticated service. */
  viewers(
    context: InvoiceContext,
    payer: Uint8Array
  ): Promise<{ merchant: Uint8Array; facilitator?: Uint8Array }>
  /** Returns the merchant's order for this payer with complete, already delegated terms where applicable. */
  terms(context: InvoiceContext, payer: Uint8Array): Promise<{ public: boolean; terms: EpicMap[] }>
  approvePermanentPublication(terms: readonly EpicMap[]): Promise<boolean>
  /** Wallet must persist the signed issuance before release. Reconcile by request, c, and original bytes.
   * Return a URI only after validating the issuance and obtaining tm_epic admission. If expired,
   * reconcile earlier releases only. Never issue a replacement under the same request. */
  issueOrRecover(
    request: Uint8Array,
    payload: EpicPayload,
    context: InvoiceContext,
    expires: number,
    reconcileOnly: boolean
  ): Promise<string | undefined>
}
function same(a: unknown, b: Uint8Array) {
  return a instanceof Uint8Array && compare(a, b) === 0
}
const keyBytes = (s: string) => pubkey(Uint8Array.from(Utils.toArray(s, 'hex')))
export interface IntroductionAudience {
  branch: string
  scopes: readonly {
    profile: string
    route: 'direct' | 'facilitated'
    visibility: 'public' | 'sealed'
  }[]
}
export class InvoiceIntroduction {
  constructor(
    readonly wallet: WalletInterface,
    readonly store: AttemptStore,
    readonly ports: InvoiceIssuerPorts,
    readonly chain: Uint8Array,
    readonly scheme: EpicScheme,
    readonly gate?: EpicCertificationGate,
    readonly now = () => Math.floor(Date.now() / 1000),
    readonly audience?: IntroductionAudience
  ) {
    bytes(chain, 32)
  }
  async processBytes(peer: string, raw: Uint8Array) {
    const m = decodeCanonical(raw)
    check(isMap(m), 'invalid introduction')
    return encodeCanonical(await this.process(peer, m))
  }
  async process(peer: string, m: EpicMap): Promise<EpicMap> {
    const payer = keyBytes(peer),
      payee = keyBytes((await this.wallet.getPublicKey({ identityKey: true })).publicKey),
      request = bytes(m.request, 32)
    const key =
      'intro/' +
      checkoutNamespace(this.scheme, this.chain, this.audience?.branch) +
      '/' +
      hex(payee) +
      '/' +
      hex(request)
    let row = await this.store.transaction(t => t.get(key))
    if (row) check(same(row.payer, payer), 'wrong introduction principal')
    if (m.op === 'invoice-start') return this.start(m, key, row, request, payer, payee)
    check(row && row.c instanceof Uint8Array && same(m.q, bytes(row.q, 32)), 'unknown introduction')
    const q = bytes(row.q, 32),
      c = bytes(row.c, 36)
    row = await this.bindView(m, key, row, request, c)
    if (typeof row.code === 'string') return { state: 'ready', request, q, code: row.code }
    const expires = Number(row.expires)
    if (this.now() >= expires && !row.payload)
      return { state: 'closed', request, reason: 'expired' }
    const keys = await deriveInvoiceKeys(this.wallet, q, payer, 'payee')
    const context: InvoiceContext = { q, c, chain: this.chain, ...keys }
    row = await this.order(key, row, context, payer, payee, expires)
    check(
      Array.isArray(row.terms) && row.terms.every(isMap) && Array.isArray(row.salts),
      'invalid stored proposal'
    )
    const terms = row.terms as EpicMap[],
      salts = row.salts.map(v => bytes(v, 32)),
      H = row.H
    const visibility = row.public === true ? 'public' : 'sealed'
    const reconcileOnly = await this.reconcileOnly(terms, visibility, expires, row)
    if (row.public === true && m.op === 'invoice-view' && !row.payload)
      return { state: 'approval', request, q, H, terms, salts }
    if (!row.payload) row = await this.savePayload(m, key, row, context, terms, salts, payer)
    check(isMap(row.payload), 'invalid invoice payload')
    const payload = row.payload as EpicPayload,
      code = await this.ports.issueOrRecover(request, payload, context, expires, reconcileOnly)
    if (!code) return { state: 'pending', request, q }
    const decoded = decodeCode(code)
    check(
      decoded.scheme === this.scheme &&
        same(decoded.digest, payloadDigest(encodeCanonical(payload))),
      'published a different registration'
    )
    await this.store.transaction(t => {
      const s = t.get(key)
      check(s && (!s.code || s.code === code), 'published invoice changed')
      s.code = code
      t.put(key, s)
    })
    return { state: 'ready', request, q, code }
  }
  private async start(
    m: EpicMap,
    key: string,
    row: EpicMap | undefined,
    request: Uint8Array,
    payer: Uint8Array,
    payee: Uint8Array
  ): Promise<EpicMap> {
    exact(m, ['op', 'request'])
    if (!row) {
      const proposed = {
        op: 'invoice-intro',
        request,
        payer,
        payee,
        chain: this.chain,
        q: freshInvoiceId()
      }
      await this.store.transaction(t => {
        if (!t.get(key)) t.put(key, proposed)
      })
      row = await this.store.transaction(t => t.get(key))
      check(row && same(row.payer, payer), 'wrong introduction principal')
    }
    if (row.c === undefined) {
      if (this.scheme === 'epic') {
        check(
          this.audience?.scopes.length,
          'invoice issuer scope required before reserving an input'
        )
        await Promise.all(
          this.audience.scopes.flatMap(scope =>
            [scope.route, scope.visibility].map(mode =>
              requireScope(this.gate, this.scheme, scope.profile, 'issuer', mode)
            )
          )
        )
      }
      const { c, expires } = await this.ports.reserve(request, payer)
      bytes(c, 36)
      check(Number.isSafeInteger(expires) && expires > this.now(), 'invalid introduction expiry')
      row = await this.store.transaction(t => {
        const s = t.get(key)
        check(s, 'missing introduction')
        if (s.c === undefined) {
          s.c = c
          s.expires = expires
          t.put(key, s)
        }
        return s
      })
    }
    return {
      op: 'invoice-intro',
      request,
      q: row.q,
      c: row.c,
      chain: this.chain,
      payee,
      payer,
      expires: row.expires
    }
  }
  private async bindView(
    m: EpicMap,
    key: string,
    row: EpicMap,
    request: Uint8Array,
    c: Uint8Array
  ) {
    if (m.op === 'invoice-view') {
      exact(m, ['op', 'request', 'q', 'c', 'chain', 'role', 'view'])
      const view = pubkey(m.view)
      check(
        m.role === 'payer' && same(m.c, c) && same(m.chain, this.chain),
        'wrong invoice context'
      )
      row = await this.store.transaction(t => {
        const s = t.get(key)
        check(s, 'missing introduction')
        if (s.view) check(same(s.view, view), 'view changed')
        else {
          const viewer = 'invoice-viewer/' + hex(view)
          check(!t.get(viewer), 'reused viewing key')
          t.put(viewer, { request })
          s.view = view
          t.put(key, s)
        }
        return s
      })
    } else {
      check(m.op === 'invoice-public', 'unsupported introduction operation')
      exact(m, ['op', 'request', 'q', 'H', 'sig'])
      check(
        row.H instanceof Uint8Array && same(m.H, row.H) && row.view instanceof Uint8Array,
        'incorrect public proposal'
      )
      if (row.consent !== undefined)
        check(
          row.consent instanceof Uint8Array && same(m.sig, row.consent),
          'changed public approval'
        )
    }
    return row
  }
  private async order(
    key: string,
    row: EpicMap,
    context: InvoiceContext,
    payer: Uint8Array,
    payee: Uint8Array,
    expires: number
  ) {
    if (!row.terms) {
      const order = await this.ports.terms(context, payer)
      check(
        order.terms.every(
          t => same(t.payer, payer) && same(t.payee, payee) && t.expires === expires
        ),
        'invoice order mismatch'
      )
      const salts = order.terms.map(freshInvoiceId),
        proposal = publicInvoiceProposal(context, order.terms, salts)
      row = await this.store.transaction(t => {
        const s = t.get(key)
        check(s, 'missing introduction')
        if (!s.terms) {
          Object.assign(s, { terms: order.terms, salts, H: proposal.H, public: order.public })
          t.put(key, s)
        }
        return s
      })
    }
    return row
  }
  private async reconcileOnly(
    terms: EpicMap[],
    visibility: 'public' | 'sealed',
    expires: number,
    row: EpicMap
  ) {
    let reconcileOnly = this.now() >= expires
    try {
      await Promise.all(
        terms.map(async t => {
          if (this.scheme === 'epic')
            check(
              this.audience?.scopes.some(
                scope =>
                  scope.profile === t.profile &&
                  scope.route === (t.facilitator ? 'facilitated' : 'direct') &&
                  scope.visibility === visibility
              ),
              'order outside issuer audience'
            )
          await Promise.all(
            [
              t.facilitator ? 'facilitated' : 'direct',
              row.public === true ? 'public' : 'sealed'
            ].map(mode => requireScope(this.gate, this.scheme, String(t.profile), 'issuer', mode))
          )
        })
      )
    } catch (error) {
      if (!row.payload) throw error
      reconcileOnly = true
    }
    return reconcileOnly
  }
  private async savePayload(
    m: EpicMap,
    key: string,
    row: EpicMap,
    context: InvoiceContext,
    terms: EpicMap[],
    salts: Uint8Array[],
    payer: Uint8Array
  ) {
    const expires = Number(row.expires)
    let options: EpicMap[]
    if (row.public === true) {
      check(m.sig instanceof Uint8Array, 'payer consent required')
      options = await createPublicOptions(this.wallet, context, terms, salts, m.sig, v =>
        this.ports.approvePermanentPublication(v)
      )
    } else {
      check(m.op === 'invoice-view', 'public consent on sealed order')
      options = await createSealedOptions(this.wallet, context, terms, {
        payer: pubkey(row.view),
        ...(await this.ports.viewers(context, payer))
      })
    }
    const p =
      options.length === 1
        ? options[0]
        : {
            profile: options.map(o => o.profile),
            options: options.map(o =>
              Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'profile'))
            )
          }
    row = await this.store.transaction(t => {
      const s = t.get(key)
      check(s && this.now() < expires, 'invoice expired')
      if (!s.payload) {
        s.payload = { c: context.c, p }
        if (m.op === 'invoice-public') s.consent = m.sig
        t.put(key, s)
      }
      return s
    })
    return row
  }
}

/** Facilitator-facing viewing key exchange, authenticated separately from payer checkout. */
export class FacilitatorViewer {
  constructor(
    readonly key: Uint8Array,
    readonly chain: Uint8Array,
    readonly reserve: (
      payee: string,
      q: Uint8Array,
      c: Uint8Array,
      chain: Uint8Array
    ) => Promise<Uint8Array>
  ) {}
  async processBytes(peer: string, raw: Uint8Array) {
    const m = decodeCanonical(raw)
    check(isMap(m), 'invalid viewer request')
    exact(m, ['op', 'q', 'c', 'chain', 'role', 'payee', 'facilitator'])
    check(
      m.op === 'invoice-view' &&
        m.role === 'facilitator' &&
        same(m.chain, this.chain) &&
        same(m.facilitator, this.key) &&
        hex(pubkey(m.payee)) === peer,
      'wrong facilitator audience'
    )
    return encodeCanonical({
      ...m,
      view: pubkey(await this.reserve(peer, bytes(m.q, 32), bytes(m.c, 36), this.chain))
    })
  }
}
