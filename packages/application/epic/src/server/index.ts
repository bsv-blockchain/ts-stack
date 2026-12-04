import {
  check,
  compare,
  EpicSizeError,
  decodeCanonical,
  encodeCanonical,
  isMap,
  requireScope,
  type EpicCertificationGate,
  type EpicMap,
  type EpicScheme
} from '../core/index.js'
import { amount, bytes, exact, isAddressed, profileId } from '../profiles/terms.js'
import { validatePolicy } from '../protocol/policy.js'
import { digest, hex } from '../protocol/invoices.js'
import { MEDIA, paymentPlan, readBody } from '../protocol/client.js'
import { inboxRequest, saveDelivery } from './inbox.js'
import { checkoutNamespace, type AttemptStore } from './store.js'
export type { AttemptStore, AttemptTransaction } from './store.js'
export interface CheckoutTerms {
  beneficiary?: string
  profile: string
  asset: string
  amount?: string
  expires?: number
  registration: string
  option: boolean
  mode: 'direct' | 'facilitated'
  visibility?: 'sealed' | 'public'
}
/** Implementations must perform the BRC-232 preflight and BRC-177/207 checks on actual
 * sources. publishOrRecover is idempotent by txid/vout and recovers earlier publication
 * even after the reservation expires. It must consult the deadline at broadcast time. */
export type PublicationState = 'pending' | 'accepted' | 'delivered'
export interface CheckoutBackend {
  resolve(
    code: Uint8Array,
    selected: string | undefined,
    asset: string | undefined,
    authenticatedPayer: string
  ): Promise<CheckoutTerms>
  authorize(terms: CheckoutTerms, request: EpicMap, payer: string, until: number): Promise<void>
  preflight(
    terms: CheckoutTerms,
    delivery: Uint8Array,
    payer: string,
    authorized: EpicMap | undefined,
    until: number
  ): Promise<{ txid: Uint8Array; vout: number }>
  publishOrRecover(input: {
    registration: string
    amount: string
    reconcileOnly: boolean
    mode: 'direct' | 'facilitated'
    beneficiary?: string
    asset: string
    delivery: Uint8Array
    txid: Uint8Array
    vout: number
    until: number
    profile: string
    payer: string
    attempt: Uint8Array
    code: Uint8Array
  }): Promise<PublicationState>
}
/** Throw from a verified resolver or receiver policy when the §6 error is known.
 * A missing or uncertain chain observation is unavailable, never inactive. */
export class CheckoutRefusal extends Error {
  constructor(
    readonly reason:
      | 'inactive'
      | 'unsupported'
      | 'terms-mismatch'
      | 'invoice-busy'
      | 'invoice-used'
      | 'attempt-conflict'
      | 'unknown-attempt'
      | 'unavailable'
  ) {
    super(reason)
  }
}
export interface CheckoutPolicyRequest {
  payer: string
  code: Uint8Array
  attempt: Uint8Array
  terms: CheckoutTerms
  prior?: EpicMap
  session?: string
}
export interface CheckoutOptions {
  /** Return the authenticated policy request, or the verified decision on that exact prior challenge.
   * A pending request reserves neither the invoice nor payer funds. */
  beforeReserve?(request: CheckoutPolicyRequest): Promise<'allow' | 'decline' | EpicMap>

  store: AttemptStore
  backend: CheckoutBackend
  chain: Uint8Array
  scheme: EpicScheme
  branch?: string
  gate?: EpicCertificationGate
  now?: () => number
}
const recurring = new Set((['bsv-pay', 'intrinsic-tip', 'expiring-pay'] as const).map(profileId))
interface Attempt {
  session?: string
  payer: string
  code: Uint8Array
  attempt: Uint8Array
  id: string
  base: string[]
  message: EpicMap
  selected: string | undefined
  echo: EpicMap
}
function reply(a: Attempt, s: EpicMap): EpicMap {
  check(isMap(s.reply), 'corrupt attempt')
  return { ...a.echo, ...s.reply }
}
function failure(a: Attempt, reason: string): EpicMap {
  return { ...a.echo, state: 'error', reason }
}
function reserveInvoiceSlot(
  t: import('./store.js').AttemptTransaction,
  namespace: string,
  terms: CheckoutTerms,
  a: Attempt,
  now: number
) {
  const id = a.id
  if (!isAddressed(terms.profile)) return
  const slot = namespace + '/slot/' + terms.registration,
    lock = t.get(slot)
  if (lock && typeof lock.owner === 'string') {
    const s = t.get(lock.owner)
    if (s?.phase === 'accepted') return failure(a, 'invoice-used')
    if (
      s &&
      !(s.phase === 'closed' && isMap(s.reply) && s.reply.reason === 'expired') &&
      (s.phase !== 'ready' || Number(s.until) > now)
    )
      return failure(a, 'invoice-busy')
    if (s?.phase === 'ready') recordState(t, lock.owner, s, { state: 'closed', reason: 'expired' })
  }
  t.put(slot, { owner: id })
}
function recordState(
  t: import('./store.js').AttemptTransaction,
  id: string,
  s: EpicMap,
  next: EpicMap
) {
  const rev = Number(s.rev) + 1
  s.phase = next.state
  s.rev = rev
  s.reply = { ...next, rev }
  t.put(id, s)
  t.put(id + '/revision/' + rev, s.reply)
}
function sameTerms(saved: EpicMap, terms: CheckoutTerms) {
  check(
    terms.registration === saved.registration &&
      terms.profile === saved.uri &&
      terms.asset === saved.asset &&
      terms.mode === saved.mode &&
      (terms.beneficiary ?? null) === saved.beneficiary &&
      (terms.visibility ?? null) === saved.visibility &&
      (terms.amount === undefined || terms.amount === saved.amount),
    'registration terms changed'
  )
}
export class EpicCheckout {
  readonly #namespace: string
  readonly #now: () => number
  // A wire operation selects one of these handlers. Every handler receives only
  // the attempt loaded in the authenticated payer's network and branch namespace.
  readonly #existing = new Map<string, (a: Attempt, saved: EpicMap) => Promise<EpicMap>>([
    [
      'status',
      (a, saved) => {
        exact(a.message, a.base)
        return this.status(a, saved)
      }
    ],
    ['authorize', (a, saved) => this.authorize(a, saved)],
    ['submit', (a, saved) => this.submit(a, saved)]
  ])
  constructor(readonly options: CheckoutOptions) {
    this.#namespace = checkoutNamespace(options.scheme, options.chain, options.branch)
    this.#now = options.now ?? (() => Math.floor(Date.now() / 1000))
  }
  async processBytes(
    principal: string,
    request: Uint8Array,
    session?: string
  ): Promise<Uint8Array> {
    check(/^0[23][0-9a-f]{64}$/.test(principal), 'authenticated identity required')
    const m = decodeCanonical(request)
    check(isMap(m), 'invalid request')
    if (m.op === 'read') {
      const result = await inboxRequest(
        this.options.store,
        this.#namespace,
        this.options.chain,
        principal,
        m
      )
      check(result instanceof Uint8Array, 'invalid read')
      return result
    }
    return encodeCanonical(await this.process(principal, m, session))
  }
  async process(principal: string, m: EpicMap, session?: string): Promise<EpicMap> {
    check(/^0[23][0-9a-f]{64}$/.test(principal), 'authenticated BRC-103 principal required')
    const op = m.op
    check(typeof op === 'string', 'unsupported checkout operation')
    if (['collect', 'read', 'ack'].includes(op)) {
      const data = await inboxRequest(
        this.options.store,
        this.#namespace,
        this.options.chain,
        principal,
        m
      )
      check(isMap(data), 'use processBytes for raw inbox reads')
      return data
    }
    const payer = principal,
      code = bytes(m.code, 20),
      attempt = bytes(m.attempt, 32)
    check(m.profile === undefined || typeof m.profile === 'string', 'invalid selected option')
    const base = ['op', 'code', 'attempt', ...(m.profile === undefined ? [] : ['profile'])],
      id = this.#namespace + '/' + hex(code) + '/' + payer + '/' + hex(attempt)
    const echo: EpicMap = { code, attempt }
    if (m.profile !== undefined) echo.profile = m.profile
    const a: Attempt = {
      session,
      payer,
      code,
      attempt,
      id,
      base,
      message: m,
      echo,
      selected: m.profile
    }
    const saved = await this.options.store.transaction(t => t.get(id))
    if (saved && saved.selected !== (m.profile ?? null)) return failure(a, 'attempt-conflict')
    try {
      if (op === 'prepare') return await this.prepare(a, saved)
      if (!saved) return failure(a, 'unknown-attempt')
      const handler = this.#existing.get(op)
      check(handler, 'unsupported checkout operation')
      return await handler(a, saved)
    } catch (error) {
      if (error instanceof CheckoutRefusal) return failure(a, error.reason)
      throw error
    }
  }
  private async scope(uri: string, mode: string, visibility: unknown) {
    const role = mode === 'facilitated' ? 'facilitator' : 'receiver'
    await requireScope(this.options.gate, this.options.scheme, uri, role, mode)
    if (isAddressed(uri) && this.options.scheme === 'epic') {
      check(
        visibility === 'sealed' || visibility === 'public',
        'invoice visibility required for certified receiver'
      )
      await requireScope(this.options.gate, this.options.scheme, uri, role, visibility)
    }
  }
  private async status(a: Attempt, saved: EpicMap) {
    const { id, payer, code, attempt } = a,
      { store, backend } = this.options
    if (saved.phase === 'ready' && Number(saved.until) <= this.#now()) {
      saved = await store.transaction(t => {
        const s = t.get(id)
        check(s, 'missing attempt')
        if (s.phase === 'ready' && Number(s.until) <= this.#now())
          recordState(t, id, s, { state: 'closed', reason: 'expired' })
        return s
      })
    }
    if (saved.phase === 'pending' || saved.phase === 'accepted' || saved.phase === 'delivered') {
      const raw = await store.transaction(t => t.getBytes('delivery/' + id))
      check(raw, 'missing saved delivery')
      const rev = saved.rev,
        txid = bytes(saved.txid, 32),
        vout = Number(saved.vout)
      let observed: PublicationState
      try {
        observed = await backend.publishOrRecover({
          registration: String(saved.registration),
          amount: String(saved.amount),
          reconcileOnly: true,
          mode: saved.mode as CheckoutTerms['mode'],
          beneficiary: typeof saved.beneficiary === 'string' ? saved.beneficiary : undefined,
          asset: String(saved.asset),
          delivery: raw,
          txid,
          vout,
          until: Number(saved.until),
          profile: String(saved.uri),
          payer,
          attempt,
          code
        })
      } catch {
        return failure(a, 'unavailable')
      }
      saved = await store.transaction(t => {
        const s = t.get(id)
        check(s, 'missing attempt')
        if (s.rev !== rev) return s
        if (observed === 'pending' && s.phase !== 'pending') {
          recordState(t, id, s, { state: 'pending', txid, vout })
        }
        if (observed === 'accepted' && s.mode === 'direct' && s.phase === 'pending') {
          recordState(t, id, s, { state: 'accepted', txid, vout })
        }
        if (observed === 'delivered' && s.mode === 'facilitated' && s.phase === 'pending') {
          saveDelivery(t, this.#namespace, id, {
            chain: this.options.chain,
            code,
            attempt,
            profile: String(s.uri),
            txid,
            vout,
            beneficiary: String(s.beneficiary),
            delivery: raw
          })
          recordState(t, id, s, { state: 'delivered', txid, vout })
        }
        return s
      })
    }
    return reply(a, saved)
  }
  private async prepare(a: Attempt, saved: EpicMap | undefined) {
    const { message: m, id, code, payer, base, selected } = a,
      { store, backend } = this.options

    exact(m, [...base, 'amount'], ['asset'])
    const fingerprint = hex(digest(encodeCanonical(m)))
    if (saved && saved.prepare !== fingerprint) return failure(a, 'attempt-conflict')
    if (saved && saved.phase !== 'policy-required') return this.status(a, saved)
    const terms = await backend.resolve(
      code,
      selected,
      typeof m.asset === 'string' ? m.asset : undefined,
      payer
    )
    check(
      recurring.has(terms.profile) || isAddressed(terms.profile),
      'not an endpoint payment profile'
    )
    check(terms.option ? m.profile === terms.profile : m.profile === undefined, 'option mismatch')
    const tip = terms.profile === profileId('intrinsic-tip')
    check(tip ? m.asset === terms.asset : m.asset === undefined, 'asset mismatch')
    amount(m.amount, terms.asset)
    if (terms.amount !== undefined && m.amount !== terms.amount) return failure(a, 'terms-mismatch')
    await this.scope(terms.profile, terms.mode, terms.visibility)
    const priorChallenge =
      saved && isMap(saved.reply) && isMap(saved.reply.challenge)
        ? saved.reply.challenge
        : undefined
    const policyReply = await this.preparePolicy(a, saved, terms, fingerprint, priorChallenge)
    if (policyReply) return policyReply
    const now = this.#now(),
      until = Math.min(
        now + 300,
        terms.expires ?? Number.MAX_SAFE_INTEGER,
        priorChallenge ? Number(priorChallenge.expires) : Number.MAX_SAFE_INTEGER
      )
    if (until <= now) return failure(a, 'inactive')
    return store.transaction(t => {
      if (this.#now() >= until) return failure(a, 'inactive')
      const prior = t.get(id)
      if (prior && prior.prepare !== fingerprint) return failure(a, 'attempt-conflict')
      if (prior && (!saved || prior.rev !== saved.rev || prior.phase !== 'policy-required'))
        return reply(a, prior)
      const occupied = reserveInvoiceSlot(t, this.#namespace, terms, a, now)
      if (occupied) return occupied
      const rev = Number(prior?.rev ?? 0) + 1
      const initial: EpicMap = { state: 'ready', rev, until, amount: m.amount }
      if (tip) initial.asset = terms.asset
      if (terms.mode === 'facilitated')
        check(
          typeof terms.beneficiary === 'string' && /^0[23][0-9a-f]{64}$/.test(terms.beneficiary),
          'facilitated mode requires beneficiary'
        )
      const r: EpicMap = {
        beneficiary: terms.beneficiary ?? null,
        prepare: fingerprint,
        phase: 'ready',
        until,
        rev,
        selected: m.profile ?? null,
        asset: terms.asset,
        uri: terms.profile,
        mode: terms.mode,
        registration: terms.registration,
        amount: m.amount,
        reply: initial,
        policy: priorChallenge ?? null,
        visibility: terms.visibility ?? null
      }
      t.put(id, r)
      t.put(id + '/revision/' + rev, initial)
      return reply(a, r)
    })
  }
  private async preparePolicy(
    a: Attempt,
    saved: EpicMap | undefined,
    terms: CheckoutTerms,
    fingerprint: string,
    priorChallenge: EpicMap | undefined
  ) {
    const { id, payer, code, message: m } = a
    const { store } = this.options
    if (priorChallenge && !this.options.beforeReserve) return failure(a, 'unavailable')
    if (this.options.beforeReserve) {
      const decision = await this.options.beforeReserve({
        payer,
        code,
        attempt: a.attempt,
        terms,
        prior: priorChallenge,
        session: a.session
      })
      if (
        decision === 'decline' ||
        (decision === 'allow' && priorChallenge && Number(priorChallenge.expires) <= this.#now())
      )
        return failure(a, 'inactive')
      if (decision !== 'allow') {
        validatePolicy(decision, this.#now())
        check(
          hex(bytes(decision.subject, 33)) === payer &&
            decision.profile === terms.profile &&
            compare(bytes(decision.code, 20), code) === 0 &&
            compare(bytes(decision.attempt, 32), a.attempt) === 0,
          'policy challenge does not match checkout'
        )
        const frame: EpicMap = { state: 'policy-required', rev: 1, challenge: decision }
        encodeCanonical({ ...a.echo, ...frame })
        return store.transaction(t => {
          const current = t.get(id)
          if (current) {
            if (current.prepare !== fingerprint) return failure(a, 'attempt-conflict')
            if (
              saved &&
              saved.rev === current.rev &&
              current.phase === 'policy-required' &&
              priorChallenge &&
              Number(priorChallenge.expires) <= this.#now() &&
              compare(bytes(priorChallenge.challenge, 32), bytes(decision.challenge, 32)) !== 0
            ) {
              recordState(t, id, current, { state: 'policy-required', challenge: decision })
            }
            return reply(a, current)
          }
          const waiting: EpicMap = {
            prepare: fingerprint,
            phase: 'policy-required',
            selected: m.profile ?? null,
            uri: terms.profile,
            rev: 1,
            reply: frame
          }
          t.put(id, waiting)
          t.put(id + '/revision/1', frame)
          return reply(a, waiting)
        })
      }
    }
    return undefined
  }
  private async policyCurrent(a: Attempt, s: EpicMap, terms: CheckoutTerms) {
    const prior = isMap(s.policy) ? s.policy : undefined
    if (prior && (!this.options.beforeReserve || Number(prior.expires) <= this.#now())) return false
    if (!this.options.beforeReserve) return true
    return (
      (await this.options.beforeReserve({
        payer: a.payer,
        code: a.code,
        attempt: a.attempt,
        terms,
        prior,
        session: a.session
      })) === 'allow'
    )
  }
  private async authorize(a: Attempt, saved: EpicMap) {
    const { message: m, id, payer, code, base, selected } = a,
      { store, backend } = this.options
    const uri = String(saved.uri),
      mode = String(saved.mode),
      until = Number(saved.until)

    exact(m, [...base, 'tx', 'sources', 'receipt'])
    check(
      isAddressed(uri) &&
        m.tx instanceof Uint8Array &&
        m.sources instanceof Uint8Array &&
        isMap(m.receipt),
      'invalid authorize'
    )
    const plan = paymentPlan(m.tx, m.sources, m.receipt)
    if (saved.plan !== undefined)
      return saved.plan === hex(plan) ? reply(a, saved) : failure(a, 'attempt-conflict')
    if (saved.phase !== 'ready' || this.#now() >= until) return failure(a, 'inactive')
    await this.scope(uri, mode, saved.visibility)
    const terms = await backend.resolve(code, selected, String(saved.asset), payer)
    sameTerms(saved, terms)
    await backend.authorize({ ...terms, amount: String(saved.amount) }, m, payer, until)
    if (!(await this.policyCurrent(a, saved, terms))) return failure(a, 'inactive')
    return store.transaction(t => {
      const s = t.get(id)
      check(s, 'missing attempt')
      if (s.phase !== 'ready' || this.#now() >= until)
        return s.plan === hex(plan) ? reply(a, s) : failure(a, 'attempt-conflict')
      s.plan = hex(plan)
      recordState(t, id, s, { state: 'authorized', until, plan })
      t.putBytes('auth/' + id, encodeCanonical(m))
      t.put(id, s)
      return reply(a, s)
    })
  }
  private async reconcileOnly(a: Attempt, saved: EpicMap, until: number) {
    const { code, selected, payer } = a
    const uri = String(saved.uri),
      mode = String(saved.mode)
    const { backend } = this.options
    let reconcileOnly = this.#now() >= until
    if (!reconcileOnly)
      try {
        await this.scope(uri, mode, saved.visibility)
      } catch {
        reconcileOnly = true
      }
    if (!reconcileOnly && (this.options.beforeReserve || saved.policy)) {
      try {
        const terms = await backend.resolve(code, selected, String(saved.asset), payer)
        sameTerms(saved, terms)
        reconcileOnly = !(await this.policyCurrent(a, saved, terms))
      } catch {
        reconcileOnly = true
      }
    }
    return reconcileOnly
  }
  private async submit(a: Attempt, saved: EpicMap) {
    const { message: m, id, payer, code, base, selected } = a,
      { store, backend } = this.options
    const uri = String(saved.uri),
      mode = String(saved.mode),
      until = Number(saved.until)
    exact(m, [...base, 'delivery'])
    check(m.delivery instanceof Uint8Array, 'invalid delivery')
    const delivery = m.delivery,
      hash = hex(digest(delivery))
    if (saved.deliveryHash !== undefined && saved.deliveryHash !== hash)
      return failure(a, 'attempt-conflict')
    if (saved.phase === 'closed' || saved.phase === 'accepted' || saved.phase === 'delivered')
      return this.status(a, saved)
    if (saved.deliveryHash === undefined) {
      if (this.#now() >= until || saved.phase !== (isAddressed(uri) ? 'authorized' : 'ready'))
        return failure(a, 'inactive')
      await this.scope(uri, mode, saved.visibility)
      const terms = await backend.resolve(code, selected, String(saved.asset), payer)
      sameTerms(saved, terms)
      const raw = await store.transaction(t => t.getBytes('auth/' + id)),
        auth = raw ? decodeCanonical(raw) : undefined
      check(!isAddressed(uri) || isMap(auth), 'missing authorization')
      const checked = await backend.preflight(
        { ...terms, amount: String(saved.amount) },
        delivery,
        payer,
        isMap(auth) ? auth : undefined,
        until
      )
      if (!(await this.policyCurrent(a, saved, terms))) return failure(a, 'inactive')
      const txid = bytes(checked.txid, 32),
        vout = checked.vout
      check(Number.isInteger(vout) && vout >= 0 && vout <= 0xffffffff, 'invalid payment index')
      saved = await store.transaction(t => {
        const s = t.get(id)
        check(s, 'missing attempt')
        if (s.deliveryHash !== undefined) {
          if (s.deliveryHash !== hash) throw new CheckoutRefusal('attempt-conflict')
          return s
        }
        check(
          this.#now() < until && s.phase === (isAddressed(uri) ? 'authorized' : 'ready'),
          'inactive'
        )
        const claim = this.#namespace + '/credit/' + hex(txid) + '/' + vout
        if (t.get(claim)) throw new CheckoutRefusal('attempt-conflict')
        t.put(claim, { owner: id })
        s.deliveryHash = hash
        s.txid = txid
        s.vout = vout
        recordState(t, id, s, { state: 'pending', txid, vout })
        t.putBytes('delivery/' + id, delivery)
        t.put(id, s)
        return s
      })
    }
    return this.publishClaim(a, saved, delivery)
  }
  private async publishClaim(a: Attempt, saved: EpicMap, delivery: Uint8Array) {
    const { id, payer, code, attempt } = a
    const { store, backend } = this.options
    const uri = String(saved.uri),
      mode = String(saved.mode),
      until = Number(saved.until)
    const txid = bytes(saved.txid, 32),
      vout = Number(saved.vout)
    let result: PublicationState = 'pending'
    const reconcileOnly = await this.reconcileOnly(a, saved, until)
    try {
      result = await backend.publishOrRecover({
        registration: String(saved.registration),
        amount: String(saved.amount),
        reconcileOnly,
        mode: mode as CheckoutTerms['mode'],
        beneficiary: typeof saved.beneficiary === 'string' ? saved.beneficiary : undefined,
        asset: String(saved.asset),
        delivery,
        txid,
        vout,
        until,
        profile: uri,
        payer,
        attempt,
        code
      })
    } catch {
      return reply(a, saved)
    }
    check(
      result === 'pending' || (mode === 'direct' ? result === 'accepted' : result === 'delivered'),
      'invalid publication outcome'
    )
    return store.transaction(t => {
      const s = t.get(id)
      check(s, 'missing attempt')
      if (s.phase === 'pending' && result !== 'pending') {
        if (result === 'delivered')
          saveDelivery(t, this.#namespace, id, {
            chain: this.options.chain,
            code,
            attempt,
            profile: uri,
            txid,
            vout,
            beneficiary: String(s.beneficiary),
            delivery
          })
        recordState(t, id, s, { state: result, txid, vout })
      }
      return reply(a, s)
    })
  }
}
/** Mount behind BRC-104 middleware. The principal must come from the authenticated session. */
export function checkoutHandler(
  checkout: EpicCheckout,
  authenticate: (request: Request) => Promise<string>
) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return new Response(null, { status: 405 })
    if (request.headers.get('content-type')?.toLowerCase() !== MEDIA)
      return new Response(null, { status: 415 })
    let peer: string
    try {
      peer = await authenticate(request)
    } catch {
      return new Response(null, { status: 401 })
    }
    try {
      const raw = await readBody(request)
      return new Response(new Uint8Array(await checkout.processBytes(peer, raw)), {
        headers: { 'content-type': MEDIA, 'cache-control': 'no-store' }
      })
    } catch (e) {
      return new Response(null, { status: e instanceof EpicSizeError ? 413 : 400 })
    }
  }
}
export * from './express.js'
export * from './receiver.js'
export * from './introduction.js'
export * from './swap.js'
export * from './policy.js'
export * from './router.js'
