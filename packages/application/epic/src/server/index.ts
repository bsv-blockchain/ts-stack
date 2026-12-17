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
import { eachInOrder } from '../core/sequence.js'
import { amount, bytes, exact, isAddressed, profileId } from '../profiles/terms.js'
import { validatePolicy } from '../protocol/policy.js'
import { digest, hex } from '../protocol/invoices.js'
import { MEDIA, paymentPlan, readBody } from '../protocol/client.js'
import { inboxRequest, saveDelivery } from './inbox.js'
import { checkoutNamespace, type AttemptStore, type AttemptTransaction } from './store.js'
import { enqueue, visitWork } from './work-index.js'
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
  /** Recheck a previously authorized claim against durable policy without a transport session. */
  beforeRecover?(request: Omit<CheckoutPolicyRequest, 'session'>): Promise<'allow' | 'decline'>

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
interface ClaimIdentity {
  payer: string
  code: Uint8Array
  attempt: Uint8Array
  id: string
}
interface Attempt extends ClaimIdentity {
  selected: string | undefined
  session?: string
  base: string[]
  message: EpicMap
  echo: EpicMap
}
export interface CheckoutRecoveryOptions {
  signal: AbortSignal
  /** Report backend failures through deployment monitoring without emitting payment evidence. */
  onError: (error: unknown) => void
  intervalMs?: number
  batchSize?: number
  /** Unix timestamp through which expired surplus evidence may be removed. */
  retentionCutoff?: () => number
}
function reply(a: Attempt, s: EpicMap): EpicMap {
  check(isMap(s.reply), 'corrupt attempt')
  return { ...a.echo, ...s.reply }
}
function failure(a: Attempt, reason: string): EpicMap {
  return { ...a.echo, state: 'error', reason }
}
function reserveInvoiceSlot(
  t: AttemptTransaction,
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
function recordState(t: AttemptTransaction, id: string, s: EpicMap, next: EpicMap) {
  const rev = Number(s.rev) + 1
  s.phase = next.state
  s.rev = rev
  s.reply = { ...next, rev }
  t.put(id, s)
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
    const identity = this.identify(principal, bytes(m.code, 20), bytes(m.attempt, 32))
    const { id, code, attempt } = identity
    check(m.profile === undefined || typeof m.profile === 'string', 'invalid selected option')
    const base = ['op', 'code', 'attempt', ...(m.profile === undefined ? [] : ['profile'])]
    const echo: EpicMap = { code, attempt }
    if (m.profile !== undefined) echo.profile = m.profile
    const a: Attempt = {
      ...identity,
      session,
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
    if (saved.phase === 'ready' && Number(saved.until) <= this.#now()) {
      saved = await this.options.store.transaction(t => {
        const s = t.get(a.id)
        check(s, 'missing attempt')
        if (s.phase === 'ready' && Number(s.until) <= this.#now())
          recordState(t, a.id, s, { state: 'closed', reason: 'expired' })
        return s
      })
    }
    if (saved.deliveryHash !== undefined) {
      try {
        saved = await this.reconcileClaim(a, false)
      } catch {
        return failure(a, 'unavailable')
      }
    }
    return reply(a, saved)
  }

  private indexClaim(t: AttemptTransaction, a: ClaimIdentity, s: EpicMap) {
    const lane =
      s.phase === 'pending' && s.observed !== true && this.#now() < Number(s.until)
        ? 'pending'
        : 'observe'
    if (s.recoveryLane === lane) return
    const epoch = Number(s.recoveryEpoch ?? 0) + 1
    enqueue(t, this.#namespace + '/recovery/' + lane, {
      payer: a.payer,
      code: a.code,
      attempt: a.attempt,
      epoch
    })
    s.recoveryLane = lane
    s.recoveryEpoch = epoch
    t.put(a.id, s)
  }

  /** Restore the index for a pre-index journal from its authenticated operator-side attempt inventory. */
  async indexLegacyAttempt(payer: string, code: Uint8Array, attempt: Uint8Array): Promise<void> {
    const a = this.identify(payer, code, attempt)
    await this.options.store.transaction(t => {
      const s = t.get(a.id)
      check(s, 'missing legacy attempt')
      if (s.deliveryHash !== undefined) {
        check(t.getBytes('delivery/' + a.id), 'missing legacy delivery')
        const key = this.#namespace + '/credit/' + hex(bytes(s.txid, 32)) + '/' + Number(s.vout)
        const guard = t.get(key)
        check(guard?.owner === a.id || guard?.claimed === true, 'missing legacy claim guard')
        if (guard.owner === a.id) t.put(key, { claimed: true })
        if (s.phase === 'accepted' || s.phase === 'delivered') s.observed = true
        t.put(a.id, s)
        this.indexClaim(t, a, s)
      }
      this.indexRetention(t, a.id, s)
    })
  }

  private identify(payer: string, code: Uint8Array, attempt: Uint8Array) {
    check(/^0[23][0-9a-f]{64}$/.test(payer), 'invalid checkout payer')
    return {
      payer,
      code: bytes(code, 20),
      attempt: bytes(attempt, 32),
      id: this.#namespace + '/' + hex(code) + '/' + payer + '/' + hex(attempt)
    }
  }

  /** Walk a bounded part of the durable index. Exact replay also revisits observed claims after reorgs. */
  async recoverPending(limit = 16, onError?: (error: unknown) => void) {
    const jobs = await this.options.store.transaction(t => {
      const items: ClaimIdentity[] = []
      for (const lane of ['pending', 'observe']) {
        visitWork(t, this.#namespace + '/recovery/' + lane, limit, item => {
          const a = this.identify(String(item.payer), bytes(item.code, 20), bytes(item.attempt, 32))
          const record = t.get(a.id)
          check(record, 'missing recovery attempt')
          if (record.recoveryLane !== lane || record.recoveryEpoch !== item.epoch) return false
          if (lane === 'pending' && this.#now() >= Number(record.until)) {
            this.indexClaim(t, a, record)
            return false
          }
          items.push(a)
          return true
        })
      }
      return items
    })
    let failed = 0
    await eachInOrder(jobs, async job => {
      try {
        await this.reconcileClaim(job, true)
      } catch (error) {
        failed++
        onError?.(error)
      }
    })
    return { checked: jobs.length, failed }
  }

  /** Await this under the host supervisor, and abort it before closing the store. */
  async runRecovery({
    signal,
    onError,
    intervalMs = 5_000,
    batchSize = 16,
    retentionCutoff
  }: CheckoutRecoveryOptions): Promise<void> {
    check(
      Number.isInteger(intervalMs) && intervalMs > 0 && intervalMs <= 2_147_483_647,
      'invalid checkout recovery interval'
    )
    check(
      Number.isInteger(batchSize) && batchSize > 0 && batchSize <= 64,
      'invalid journal batch size'
    )
    const cycle = async () => {
      try {
        await this.recoverPending(batchSize, onError)
        if (retentionCutoff) await this.pruneEvidence(retentionCutoff(), batchSize)
      } catch (error) {
        onError(error)
      }
    }
    if (signal.aborted) return
    return new Promise<void>((resolve, reject) => {
      let cancelDelay: (() => void) | undefined
      const abortDelay = () => cancelDelay?.()
      const finish = () => {
        signal.removeEventListener('abort', abortDelay)
        resolve()
      }
      const startCycle = () => {
        cancelDelay = undefined
        cycle().then(
          () => {
            if (signal.aborted) return finish()
            const timer = setTimeout(startCycle, intervalMs)
            cancelDelay = () => {
              clearTimeout(timer)
              finish()
            }
          },
          error => {
            signal.removeEventListener('abort', abortDelay)
            reject(error)
          }
        )
      }
      signal.addEventListener('abort', abortDelay, { once: true })
      startCycle()
    })
  }

  private indexRetention(t: AttemptTransaction, id: string, s: EpicMap) {
    if (s.retentionIndexed === true) return
    enqueue(t, this.#namespace + '/retention', { id })
    s.retentionIndexed = true
    t.put(id, s)
  }

  /** Remove expired authorization copies and legacy reply history. Unresolved payment evidence and guards stay. */
  async pruneEvidence(before: number, limit = 16): Promise<number> {
    check(
      Number.isSafeInteger(before) && before >= 0 && before <= this.#now(),
      'invalid checkout retention cutoff'
    )
    return this.options.store.transaction(t => {
      let pruned = 0
      visitWork(t, this.#namespace + '/retention', limit, item => {
        const id = String(item.id)
        const s = t.get(id)
        check(s && isMap(s.reply), 'missing retention attempt')
        const cutoff = Number(s.until ?? (isMap(s.reply.challenge) ? s.reply.challenge.expires : 0))
        if (cutoff > before) return true
        t.deleteBytes('auth/' + id)
        delete s.policy
        const past = Number(s.prunedThrough ?? 0)
        const through = Math.min(past + 64, Number(s.rev))
        for (let rev = past + 1; rev <= through; rev++) t.delete(id + '/revision/' + rev)
        const more = through < Number(s.rev)
        s.prunedThrough = through
        if (!more) delete s.retentionIndexed
        t.put(id, s)
        if (!more) pruned++
        return more
      })
      return pruned
    })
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
        visibility: terms.visibility ?? null,
        retentionIndexed: prior?.retentionIndexed ?? false
      }
      t.put(id, r)
      this.indexRetention(t, id, r)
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
          this.indexRetention(t, id, waiting)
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
      this.indexRetention(t, id, s)
      return reply(a, s)
    })
  }
  private async mayPublish(
    a: ClaimIdentity & { selected: string | undefined },
    saved: EpicMap,
    session?: string,
    worker = false
  ) {
    const { code, selected, payer } = a
    const uri = String(saved.uri)
    const { backend, beforeReserve, beforeRecover } = this.options
    if (saved.phase !== 'pending' || saved.observed === true || this.#now() >= Number(saved.until))
      return false
    try {
      await this.scope(uri, String(saved.mode), saved.visibility)
      if (!(beforeReserve || saved.policy || (worker && beforeRecover))) return true
      const prior = isMap(saved.policy) ? saved.policy : undefined
      if (prior && Number(prior.expires) <= this.#now()) return false
      const terms = await backend.resolve(code, selected, String(saved.asset), payer)
      sameTerms(saved, terms)
      const request = { payer, code, attempt: a.attempt, terms, prior }
      return worker
        ? (await beforeRecover?.(request)) === 'allow'
        : (await beforeReserve?.({ ...request, session })) === 'allow'
    } catch {
      return false
    }
  }

  private async submit(a: Attempt, saved: EpicMap): Promise<EpicMap> {
    exact(a.message, [...a.base, 'delivery'])
    const delivery = a.message.delivery
    check(delivery instanceof Uint8Array, 'invalid delivery')
    const hash = hex(digest(delivery))
    const queryStatus = (s: EpicMap) =>
      ['closed', 'accepted', 'delivered'].includes(String(s.phase))
    if (saved.deliveryHash === undefined && !queryStatus(saved))
      saved = await this.claimDelivery(a, saved, delivery, hash)
    if (saved.deliveryHash !== undefined && saved.deliveryHash !== hash)
      return failure(a, 'attempt-conflict')
    if (queryStatus(saved)) return this.status(a, saved)
    try {
      return reply(a, await this.reconcileClaim(a, true, a))
    } catch {
      // The durable index owns subsequent recovery even if this request loses the backend reply.
      return reply(a, saved)
    }
  }

  private async claimDelivery(a: Attempt, saved: EpicMap, delivery: Uint8Array, hash: string) {
    const { id, payer, code, selected } = a,
      { store, backend } = this.options
    const uri = String(saved.uri)
    const until = Number(saved.until)
    const addressed = isAddressed(uri)
    const phase = addressed ? 'authorized' : 'ready'
    if (this.#now() >= until || saved.phase !== phase) throw new CheckoutRefusal('inactive')
    await this.scope(uri, String(saved.mode), saved.visibility)
    const terms = await backend.resolve(code, selected, String(saved.asset), payer)
    sameTerms(saved, terms)
    const { current, raw } = await store.transaction(t => ({
      current: t.get(id),
      raw: t.getBytes('auth/' + id)
    }))
    check(current, 'missing attempt')
    if (current.deliveryHash !== undefined) return current
    const auth = raw ? decodeCanonical(raw) : undefined
    check(!addressed || isMap(auth), 'missing authorization')
    const checked = await backend.preflight(
      { ...terms, amount: String(saved.amount) },
      delivery,
      payer,
      isMap(auth) ? auth : undefined,
      until
    )
    if (!(await this.policyCurrent(a, saved, terms))) throw new CheckoutRefusal('inactive')
    const txid = bytes(checked.txid, 32),
      vout = checked.vout
    check(Number.isInteger(vout) && vout >= 0 && vout <= 0xffffffff, 'invalid payment index')
    return store.transaction(t => {
      const s = t.get(id)
      check(s, 'missing attempt')
      if (s.deliveryHash !== undefined) return s
      check(this.#now() < until && s.phase === phase, 'inactive')
      const claim = this.#namespace + '/credit/' + hex(txid) + '/' + vout
      if (t.get(claim)) throw new CheckoutRefusal('attempt-conflict')
      t.put(claim, { claimed: true })
      s.deliveryHash = hash
      s.txid = txid
      s.vout = vout
      recordState(t, id, s, { state: 'pending', txid, vout })
      t.putBytes('delivery/' + id, delivery)
      t.deleteBytes('auth/' + id)
      this.indexClaim(t, a, s)
      return s
    })
  }

  private async reconcileClaim(identity: ClaimIdentity, publish: boolean, client?: Attempt) {
    const { id, payer, code, attempt } = identity
    const { store, backend } = this.options
    const { saved, delivery } = await store.transaction(t => ({
      saved: t.get(id),
      delivery: t.getBytes('delivery/' + id)
    }))
    check(
      saved && delivery && saved.deliveryHash === hex(digest(delivery)),
      'missing or corrupt claimed delivery'
    )
    const selected = typeof saved.selected === 'string' ? saved.selected : undefined
    const profile = String(saved.uri),
      txid = bytes(saved.txid, 32),
      vout = Number(saved.vout),
      mode = saved.mode
    check(mode === 'direct' || mode === 'facilitated', 'invalid claim mode')
    const reconcileOnly =
      !publish ||
      !(await this.mayPublish({ ...identity, selected }, saved, client?.session, !client))
    const result = await backend.publishOrRecover({
      registration: String(saved.registration),
      amount: String(saved.amount),
      reconcileOnly,
      mode,
      beneficiary: typeof saved.beneficiary === 'string' ? saved.beneficiary : undefined,
      asset: String(saved.asset),
      delivery,
      txid,
      vout,
      until: Number(saved.until),
      profile,
      payer,
      attempt,
      code
    })
    check(
      result === 'pending' || (mode === 'direct' ? result === 'accepted' : result === 'delivered'),
      'invalid publication outcome'
    )
    return store.transaction(t => {
      const s = t.get(id)
      check(s, 'missing attempt')
      if (s.rev !== saved.rev || s.phase === result) return s
      // A facilitated acknowledgment remains accepted while its delivery is still current.
      if (s.phase === 'accepted' && result === 'delivered') return s
      if (result === 'delivered')
        saveDelivery(t, this.#namespace, id, {
          chain: this.options.chain,
          code,
          attempt,
          profile,
          txid,
          vout,
          beneficiary: String(s.beneficiary),
          retainInClaim: true,
          delivery
        })
      if (s.phase !== 'pending' || result !== 'pending') s.observed = true
      recordState(t, id, s, { state: result, txid, vout })
      this.indexClaim(t, identity, s)
      return s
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
