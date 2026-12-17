import { eachInOrder } from '../core/sequence.js'
import { checkoutNamespace } from './store.js'
import { ProtoWallet, Transaction, UnlockingScript, type WalletInterface } from '@bsv/sdk'
import {
  check,
  decodeCanonical,
  encodeCanonical,
  isMap,
  readRegistration,
  requireScope,
  type EpicCertificationGate,
  type EpicMap,
  type EpicScheme
} from '../core/index.js'
import { bytes, exact, profileId, pubkey, validateTerms } from '../profiles/index.js'
import { digest, hex, verifyRecord } from '../protocol/invoices.js'
import { hex as fromHex, input, same } from '../advanced/bitcoin.js'
import {
  countersignSwapFill,
  readSwapFill,
  reviewPartialSwap,
  swapDelivery,
  swapLotPKH,
  swapLeg,
  validateSwap,
  verifyCompletedSwap,
  verifySwapFill,
  type SwapAuthorization,
  type SwapEvidence,
  type SwapSignature
} from '../advanced/swap.js'
import { inboxRequest, saveDelivery } from './inbox.js'
import { type AttemptStore, type AttemptTransaction } from './store.js'

const profile = profileId('swap-offer')
export type SwapMode = 'direct' | 'facilitated'
export interface HostedSwap {
  issuance: Transaction
  /** Verify real BEEF and source ownership, remittances, actual overlays and fee policy for these parties. */
  evidence: SwapEvidence
  provenParent: SwapAuthorization['provenParent']
  maximumFee: number
  mode: SwapMode
}
export interface DirectSwapMaker {
  wallet: Pick<WalletInterface, 'verifySignature'>
  /** Read the previously committed witness without authorizing any signing. */
  recover(operation: string): Promise<UnlockingScript | undefined>
  /** Atomically retain one witness for this immutable operation before returning it.
   * The service supplies a chain/branch/attempt/fill/input-bound operation ID. */
  signOnce(
    operation: string,
    tx: Transaction,
    input: number,
    until: number
  ): Promise<UnlockingScript>
}
/** Durable reference adapter for signing inside the maker's own custody boundary. The local
 * signer must only construct a witness; the adapter commits it before making it available.
 * Remote signers that can release independently must implement the same signOnce contract. */
export function storedSwapMaker(
  wallet: DirectSwapMaker['wallet'],
  store: AttemptStore,
  localSign: SwapSignature,
  now = () => Math.floor(Date.now() / 1000)
): DirectSwapMaker {
  const key = (operation: string) => {
    check(/^[0-9a-f]{64}$/.test(operation), 'invalid maker operation')
    return 'direct-swap-witness/' + operation
  }
  return {
    wallet,
    async recover(operation) {
      const raw = await store.transaction(t => t.getBytes(key(operation)))
      return raw ? UnlockingScript.fromBinary(raw) : undefined
    },
    async signOnce(operation, tx, index, until) {
      const k = key(operation)
      const retained = await store.transaction(t => t.getBytes(k))
      if (retained) return UnlockingScript.fromBinary(retained)
      check(now() < until, 'expired before maker signature')
      const witness = Uint8Array.from((await localSign(tx, index)).toBinary())
      const winner = await store.transaction(t => {
        const existing = t.getBytes(k)
        if (existing) return existing
        t.putBytes(k, witness)
        return witness
      })
      return UnlockingScript.fromBinary(winner)
    }
  }
}
export interface SwapHost {
  /** Verify chain, registration, any signed delegation and this host's exact endpoint identity/URL.
   * For recovery, return the original verified offer even after its marker has been spent. */
  offer(code: Uint8Array, authenticatedTaker: string): Promise<HostedSwap>
  /** Direct maker wallet uses independently approved budget/outputs and its own signing keys. */
  maker?: DirectSwapMaker
  /** Idempotent by final txid. Observe Bitcoin, all color admissions and actual wallet custody.
   * Only initiate publication when allowed and strictly before until; once expired, observe only. */
  publishOrRecover(a: {
    final: Uint8Array
    txid: string
    assets: string[]
    until: number
    allowPublication: boolean
    mode: SwapMode
  }): Promise<'pending' | 'admitted' | 'accepted' | 'conflicted'>
}
export interface SwapServerOptions {
  branch?: string
  chain: Uint8Array
  scheme: EpicScheme
  endpoint: { url: string; identityKey: Uint8Array }
  store: AttemptStore
  host: SwapHost
  gate?: EpicCertificationGate
  now?: () => number
}
export function swapJob(
  chain: Uint8Array,
  code: Uint8Array,
  attempt: Uint8Array,
  taker: Uint8Array,
  request: Uint8Array
) {
  const plan = digest(
    encodeCanonical(['EPIC owner fill v1', chain, code, attempt, profile, taker, request])
  )
  const id = digest(
    encodeCanonical(['EPIC owner job v1', chain, code, attempt, profile, 'fill', plan])
  )
  return { plan, id }
}
function saved(t: AttemptTransaction, k: string) {
  const row = t.get(k)
  check(row, 'unknown attempt')
  return row
}
function response(r: EpicMap): EpicMap {
  check(isMap(r.reply), 'corrupt attempt')
  return { code: r.code, attempt: r.attempt, ...r.reply }
}
function transition(t: AttemptTransaction, id: string, r: EpicMap, reply: EpicMap) {
  const rev = Number(r.rev) + 1
  check(Number.isSafeInteger(rev), 'revision overflow')
  r.rev = rev
  r.phase = reply.state
  r.reply = { ...reply, rev }
  t.put(id, r)
}
const pub = (v: string) => {
  check(v.length === 66 && /^[0-9a-f]+$/.test(v), 'authenticated BRC-103 principal required')
  return pubkey(fromHex(v))
}
function retainedSwapAssets(record: EpicMap, m: EpicMap): string[] {
  let assets = record.assets
  if (assets === undefined) {
    // Earlier records retain their signed fill and exact issuance parent. An active
    // lookup entry can legitimately have disappeared after settlement.
    check(
      Array.isArray(m.sources) && m.sources[0] instanceof Uint8Array,
      'missing retained issuance'
    )
    const issue = Transaction.fromBEEF(m.sources[0], String(record.issuance))
    const p = readRegistration(issue).payload.p
    assets = [swapLeg(p.give).asset, swapLeg(p.want).asset].filter(asset => asset !== 'bsv')
  }
  check(
    Array.isArray(assets) && assets.every((v): v is string => typeof v === 'string'),
    'missing swap assets'
  )
  return assets
}
type Publication = Awaited<ReturnType<SwapHost['publishOrRecover']>>
function swapPhase(mode: SwapMode, outcome: Publication, prior: unknown) {
  if (mode === 'direct' && outcome === 'accepted') return 'accepted'
  if (mode === 'facilitated' && (outcome === 'admitted' || outcome === 'accepted'))
    return prior === 'accepted' ? 'accepted' : 'delivered'
  return 'pending'
}
function holdFinal(record: EpicMap, outcome: Publication, canRelease: boolean) {
  return record.held === true && outcome !== 'accepted' && outcome !== 'conflicted' && !canRelease
}
export class EpicSwapService {
  readonly #ns: string
  readonly #now: () => number
  constructor(readonly options: SwapServerOptions) {
    this.#ns = checkoutNamespace(options.scheme, options.chain, options.branch)
    this.#now = options.now ?? (() => Math.floor(Date.now() / 1000))
  }
  async processBytes(peer: string, raw: Uint8Array): Promise<Uint8Array> {
    pub(peer)
    const m = decodeCanonical(raw)
    check(isMap(m), 'invalid swap message')
    if (['collect', 'ack', 'read'].includes(String(m.op))) {
      const result = await inboxRequest(this.options.store, this.#ns, this.options.chain, peer, m)
      return result instanceof Uint8Array ? result : encodeCanonical(result)
    }
    return encodeCanonical(await this.#process(peer, m, raw))
  }
  async #process(peer: string, m: EpicMap, raw: Uint8Array): Promise<EpicMap> {
    const { store } = this.options,
      code = bytes(m.code, 20),
      space = this.#ns + '/swap/' + hex(code)
    if (typeof m.op === 'string' && m.op.startsWith('owner-')) return this.#owner(peer, m, space)
    const attempt = bytes(m.attempt, 32),
      id = space + '/' + peer + '/' + hex(attempt),
      err = (reason: string) => ({ code, attempt, state: 'error', reason })
    const row = await store.transaction(t => t.get(id))
    if (m.op === 'prepare') return this.#prepare(peer, m, id, row)
    if (m.op === 'status') {
      exact(m, ['op', 'code', 'attempt'])
      if (!row) return err('unknown-attempt')
      return this.#status(id, row)
    }
    exact(m, [
      'op',
      'code',
      'attempt',
      'until',
      'tx',
      'sources',
      'giveReceipt',
      'wantReceipt',
      'sig'
    ])
    check(m.op === 'fill', 'unexpected operation')
    if (!row) return err('unknown-attempt')
    if (m.until !== row.until) return err('attempt-conflict')
    const hash = hex(digest(raw))
    if (row.fill !== undefined) {
      if (row.fill !== hash) return err('attempt-conflict')
      return this.#status(id, row)
    }
    if (this.#now() >= Number(row.until) || row.phase !== 'ready') return err('inactive')
    if (row.mode === 'direct') return this.#signDirect(id, row, raw)
    const ctx = await this.#context(row, m)
    await reviewPartialSwap(ctx.f, ctx.policy, ctx.review)
    const { plan, id: jobId } = swapJob(this.options.chain, code, attempt, pub(peer), raw)
    const queue = space + '/owner/' + String(row.maker),
      item = queue + '/' + hex(jobId)
    encodeCanonical({ kind: 'fill', plan, request: raw, taker: pub(peer) })
    return store.transaction(t => {
      const s = saved(t, id)
      if (s.fill !== undefined)
        return s.fill === hash ? err('unavailable') : err('attempt-conflict')
      check(s.phase === 'ready' && this.#now() < Number(s.until), 'reservation expired')
      const seq = Number(t.get(queue)?.seq ?? 0) + 1
      s.fill = hash
      s.job = jobId
      t.put(id, s)
      t.putBytes('fill/' + id, raw)
      t.put(queue, { seq })
      t.put(queue + '/' + seq, { id: jobId })
      t.put(item, { attemptId: id, seq, plan, jobId, attempt, phase: 'open' })
      return err('unavailable')
    })
  }
  async #prepare(peer: string, m: EpicMap, id: string, row: EpicMap | undefined) {
    const { store, host } = this.options,
      code = bytes(m.code, 20),
      attempt = bytes(m.attempt, 32)
    const err = (reason: string) => ({ code, attempt, state: 'error', reason })
    exact(m, ['op', 'code', 'attempt'])
    if (row) return this.#status(id, row)
    const offer = await host.offer(code, peer),
      reg = readRegistration(offer.issuance),
      p = reg.payload.p
    check(
      same(reg.digest, code) &&
        p.profile === profile &&
        (p.facilitator !== undefined) === (offer.mode === 'facilitated'),
      'invalid exchange offer'
    )
    validateTerms(p, reg.suffix)
    swapLotPKH(offer.issuance, reg.bytes)
    const endpoint = this.options.endpoint
    check(p.url === endpoint.url, 'wrong swap endpoint URL')
    if (offer.mode === 'facilitated') {
      const f = p.facilitator
      check(isMap(f) && same(pubkey(f.key), pubkey(endpoint.identityKey)), 'wrong swap facilitator')
      const plan = { ...p, facilitator: { key: f.key } }
      await verifyRecord(
        new ProtoWallet('anyone'),
        'epic delivery route',
        reg.payload.c,
        encodeCanonical(['EPIC delegation v1', this.options.chain, reg.payload.c, plan]),
        pubkey(p.payee),
        f.sig
      )
    } else check(same(pubkey(p.payee), pubkey(endpoint.identityKey)), 'wrong direct swap identity')
    await requireScope(
      this.options.gate,
      this.options.scheme,
      profile,
      offer.mode === 'direct' ? 'receiver' : 'facilitator',
      offer.mode
    )
    await Promise.all([0, 1].map(n => offer.evidence.confirmAndCheckLive(input(offer.issuance, n))))
    const now = this.#now(),
      until = now + 300,
      slot = this.#ns + '/swap-slot/' + offer.issuance.id('hex')
    return store.transaction(t => {
      const existing = t.get(id)
      if (existing) return response(existing)
      const prev = t.get(slot)
      if (prev) {
        const other = saved(t, String(prev.id))
        if (other.phase === 'accepted' || other.phase === 'delivered') return err('invoice-used')
        if (
          other.phase !== 'closed' &&
          (other.phase !== 'ready' || other.fill !== undefined || Number(other.until) > now)
        )
          return err('invoice-busy')
        if (other.phase === 'ready')
          transition(t, String(prev.id), other, { state: 'closed', reason: 'expired' })
      }
      const r = {
        code,
        attempt,
        phase: 'ready',
        rev: 1,
        taker: peer,
        maker: hex(pubkey(p.payee)),
        mode: offer.mode,
        assets: [swapLeg(p.give).asset, swapLeg(p.want).asset].filter(asset => asset !== 'bsv'),
        issuance: offer.issuance.id('hex'),
        until,
        reply: { state: 'ready', give: p.give, want: p.want, until, rev: 1 }
      }
      t.put(id, r)
      t.put(slot, { id })
      return response(r)
    })
  }
  async #claim(id: string, hash: string, raw: Uint8Array) {
    await this.options.store.transaction(t => {
      const s = saved(t, id)
      check(
        (s.fill === undefined || s.fill === hash) &&
          s.phase === 'ready' &&
          this.#now() < Number(s.until),
        'attempt-conflict'
      )
      s.fill = hash
      t.put(id, s)
      t.putBytes('fill/' + id, raw)
    })
  }
  async #signDirect(id: string, row: EpicMap, raw: Uint8Array): Promise<EpicMap> {
    const signer = this.options.host.maker
    check(signer, 'direct maker required')
    const hash = hex(digest(raw)),
      m = decodeCanonical(raw)
    check(isMap(m) && (row.fill === undefined || row.fill === hash), 'corrupt claimed swap')
    const unavailable = {
      code: row.code,
      attempt: row.attempt,
      state: 'error',
      reason: 'unavailable'
    }
    const operation = (n: number) =>
      hex(digest(encodeCanonical(['EPIC direct maker witness v1', id, hash, n])))
    const until = Number(row.until)
    const recoverWitnesses = async () => {
      if (row.fill !== hash) return unavailable
      const recovered = await Promise.all([0, 1].map(n => signer.recover(operation(n))))
      if (!recovered[0] || !recovered[1]) return unavailable
      const f = readSwapFill(m, {
        chain: this.options.chain,
        code: bytes(row.code, 20),
        attempt: bytes(row.attempt, 32),
        until,
        taker: pub(String(row.taker)),
        maker: pub(String(row.maker))
      }).fields
      const tx = Transaction.fromBinary(f.tx.toBinary())
      for (const [n, i] of tx.inputs.entries()) {
        i.sourceTransaction = Transaction.fromBEEF(f.sources[n], i.sourceTXID)
        check(i.sourceTransaction.id('hex') === i.sourceTXID, 'invalid retained maker parent')
      }
      tx.inputs[0].unlockingScript = recovered[0]
      tx.inputs[1].unlockingScript = recovered[1]
      verifyCompletedSwap(f.tx, tx)
      await this.#persist(id, tx)
      return this.#recover(id, false)
    }
    const scope = () =>
      requireScope(this.options.gate, this.options.scheme, profile, 'receiver', 'direct')
    if (this.#now() >= until) return recoverWitnesses()
    try {
      await scope()
    } catch {
      return recoverWitnesses()
    }
    const ctx = await this.#context(row, m)
    let published: EpicMap | undefined
    try {
      await countersignSwapFill(
        ctx.f,
        ctx.sig,
        {
          ...ctx.policy,
          claim: async () => this.#claim(id, hash, raw),
          persist: async (_f, final) => {
            const tx = Transaction.fromBinary(final)
            tx.inputs.forEach((i, n) => {
              i.sourceTransaction = ctx.f.tx.inputs[n].sourceTransaction
            })
            await this.#persist(id, tx)
          },
          publish: async () => {
            published = await this.#recover(id, true)
          }
        },
        ctx.review,
        async (tx, n) => {
          await scope()
          check(this.#now() < until, 'expired before maker signature')
          return signer.signOnce(operation(n), tx, n, until)
        },
        signer.wallet
      )
    } catch (error) {
      // A competing worker may have completed the same idempotent maker operation.
      const latest = await this.options.store.transaction(t => saved(t, id))
      if (latest.phase === 'closed') return response(latest)
      if (latest.txid === undefined) throw error
    }
    return published ?? this.#recover(id, false)
  }
  async #context(r: EpicMap, m: EpicMap) {
    const code = bytes(r.code, 20),
      offer = await this.options.host.offer(code, String(r.taker)),
      until = Number(r.until)
    check(offer.issuance.id('hex') === r.issuance && offer.mode === r.mode, 'offer binding changed')
    await requireScope(
      this.options.gate,
      this.options.scheme,
      profile,
      offer.mode === 'direct' ? 'receiver' : 'facilitator',
      offer.mode
    )
    const { fields: f, signature: sig } = readSwapFill(m, {
      chain: this.options.chain,
      code,
      attempt: bytes(r.attempt, 32),
      until,
      taker: pub(String(r.taker)),
      maker: pub(String(r.maker))
    })
    const policy: SwapAuthorization = {
      now: this.#now,
      provenParent: offer.provenParent,
      reservation: async x => {
        check(x.until === until && same(x.attempt, f.attempt), 'reservation changed')
      },
      checkWireSizes: async () => {}
    }
    // Keep verified source transactions available for exact final BEEF generation.
    await eachInOrder(f.tx.inputs, async (i, n) => {
      i.sourceTransaction = await offer.provenParent(f.sources[n], i)
      check(i.sourceTransaction.id('hex') === i.sourceTXID, 'wrong source BEEF')
    })
    return {
      offer,
      f,
      sig,
      policy,
      review: { issuance: offer.issuance, maximumFee: offer.maximumFee, evidence: offer.evidence }
    }
  }
  async #persist(id: string, tx: Transaction) {
    const final = Uint8Array.from(tx.toBEEF()),
      txid = fromHex(tx.id('hex'))
    await this.options.store.transaction(t => {
      const s = saved(t, id),
        old = t.getBytes('final/' + id)
      if (old) {
        check(same(old, final), 'conflicting final bytes')
        return
      }
      check(s.fill !== undefined && s.phase === 'ready', 'unexpected maker recovery state')
      t.putBytes('final/' + id, final)
      s.txid = txid
      // A private signed artifact can be retained after expiry. Its presence alone does not
      // prove lawful dispatch, and does not grant permission to disclose or publish it.
      s.held = true
      t.put(id, s)
    })
  }
  async #status(id: string, r: EpicMap): Promise<EpicMap> {
    if (r.phase === 'closed') return response(r)
    if (r.txid !== undefined) return this.#recover(id, false)
    if (r.fill !== undefined) {
      if (r.mode === 'direct') {
        const raw = await this.options.store.transaction(t => t.getBytes('fill/' + id))
        check(raw, 'missing original maker claim')
        return this.#signDirect(id, r, raw)
      }
      return { code: r.code, attempt: r.attempt, state: 'error', reason: 'unavailable' }
    }
    if (this.#now() >= Number(r.until))
      return this.options.store.transaction(t => {
        const s = saved(t, id)
        if (s.phase === 'ready' && s.fill === undefined)
          transition(t, id, s, { state: 'closed', reason: 'expired' })
        return response(s)
      })
    return response(r)
  }
  async #allowsPublication(mode: SwapMode) {
    try {
      await requireScope(
        this.options.gate,
        this.options.scheme,
        profile,
        mode === 'direct' ? 'receiver' : 'facilitator',
        mode
      )
      return true
    } catch {
      return false
    }
  }
  async #recover(id: string, initial: boolean): Promise<EpicMap> {
    const { store, host } = this.options,
      record = await store.transaction(t => saved(t, id))
    const final = await store.transaction(t => t.getBytes('final/' + id))
    check(final, 'missing final BEEF')
    const code = bytes(record.code, 20),
      attempt = bytes(record.attempt, 32),
      txid = bytes(record.txid, 32),
      until = Number(record.until)
    const env = await store.transaction(t => t.getBytes('fill/' + id))
    check(env, 'missing fill')
    const m = decodeCanonical(env)
    check(isMap(m) && isMap(m.giveReceipt) && isMap(m.wantReceipt), 'corrupt fill')
    const [give, want] = [m.giveReceipt, m.wantReceipt]
    const mode = record.mode
    check(mode === 'direct' || mode === 'facilitated', 'invalid stored delivery mode')
    const assets = retainedSwapAssets(record, m)
    let outcome: Awaited<ReturnType<SwapHost['publishOrRecover']>>
    const unavailable = { code, attempt, state: 'error', reason: 'unavailable' }
    const eligible = initial || record.phase === 'pending' || record.held === true
    const allowPublication =
      eligible && this.#now() < until && (await this.#allowsPublication(mode))
    try {
      outcome = await host.publishOrRecover({
        final,
        txid: hex(txid),
        assets,
        until,
        allowPublication: allowPublication && this.#now() < until,
        mode
      })
    } catch {
      return record.held === true ? unavailable : response(record)
    }
    // A pending observation can mean the processor has no evidence. Expose private final
    // bytes only in the authorized time window, or after independent positive processing.
    let allowRelease = allowPublication && this.#now() < until
    if (record.held === true && outcome === 'pending' && allowRelease)
      allowRelease = await this.#allowsPublication('direct')
    return store.transaction(t => {
      const r = saved(t, id)
      if (r.rev !== record.rev || r.phase === 'closed') return response(r)
      if (holdFinal(r, outcome, allowRelease && this.#now() < until)) return unavailable
      delete r.held
      if (outcome === 'conflicted') {
        transition(t, id, r, { state: 'closed', reason: 'conflicted' })
        return response(r)
      }
      const phase = swapPhase(mode, outcome, r.phase)
      if (phase === r.phase) return response(r)
      if (phase === 'delivered') {
        for (const [vout, receipt] of [give, want].entries())
          saveDelivery(t, this.#ns, id, {
            chain: this.options.chain,
            code,
            attempt,
            profile,
            txid,
            vout,
            beneficiary: String(vout ? r.maker : r.taker),
            delivery: swapDelivery(final, txid, receipt)
          })
      }
      transition(t, id, r, { state: phase, final, txid, vout: 1 })
      return response(r)
    })
  }
  async #owner(peer: string, m: EpicMap, space: string): Promise<EpicMap> {
    const { store } = this.options,
      queue = space + '/owner/' + peer
    if (m.op === 'owner-next') {
      exact(m, ['op', 'code', 'after'])
      return store.transaction(t => {
        const cursor = m.after === null ? null : bytes(m.after, 32),
          prev = cursor ? t.get(queue + '/' + hex(cursor)) : undefined
        check(!cursor || prev, 'unknown owner cursor')
        const total = Number(t.get(queue)?.seq ?? 0),
          jobs: EpicMap[] = []
        let seq = Number(prev?.seq ?? 0),
          last: Uint8Array | null = null
        for (let limit = 0; seq < total && limit < 64; limit++) {
          const id = bytes(t.get(queue + '/' + ++seq)?.id, 32),
            j = saved(t, queue + '/' + hex(id))
          last = id
          if (j.phase === 'open') jobs.push({ id, kind: 'fill', attempt: j.attempt, profile })
        }
        return { jobs, next: seq < total ? last : null }
      })
    }
    const id = bytes(m.id, 32),
      jobKey = queue + '/' + hex(id),
      job = await store.transaction(t => saved(t, jobKey)),
      aId = String(job.attemptId),
      row = await store.transaction(t => saved(t, aId))
    check(row.mode === 'facilitated' && row.maker === peer, 'unauthorized owner')
    const raw = await store.transaction(t => t.getBytes('fill/' + aId))
    check(raw, 'missing owner job')
    if (m.op === 'owner-read') {
      exact(m, ['op', 'code', 'id'])
      return { kind: 'fill', plan: job.plan, request: raw, taker: pub(String(row.taker)) }
    }
    check(same(bytes(m.plan, 32), bytes(job.plan, 32)), 'wrong plan')
    if (m.op === 'owner-decline') {
      exact(m, ['op', 'code', 'id', 'plan'])
      return store.transaction(t => {
        const j = saved(t, jobKey)
        check(j.phase !== 'recorded', 'already signed')
        if (j.phase !== 'declined') {
          j.phase = 'declined'
          t.put(jobKey, j)
          transition(t, aId, saved(t, aId), { state: 'closed', reason: 'invalid-settlement' })
        }
        return { id, state: 'declined' }
      })
    }
    exact(m, ['op', 'code', 'id', 'plan', 'unlocks'])
    check(
      m.op === 'owner-sign' &&
        Array.isArray(m.unlocks) &&
        m.unlocks.length === 2 &&
        m.unlocks.every((v): v is Uint8Array => v instanceof Uint8Array && v.length > 0),
      'invalid owner signatures'
    )
    const unlocks = m.unlocks,
      hash = hex(digest(encodeCanonical(unlocks)))
    if (job.phase === 'recorded') {
      check(job.unlockHash === hash, 'attempt-conflict')
      return { id, state: 'recorded' }
    }
    check(job.phase === 'open' && this.#now() < Number(row.until), 'job closed or expired')
    const fill = decodeCanonical(raw)
    check(isMap(fill), 'invalid saved request')
    const ctx = await this.#context(row, fill),
      tx = await reviewPartialSwap(ctx.f, ctx.policy, ctx.review)
    tx.inputs[0].unlockingScript = UnlockingScript.fromBinary(unlocks[0])
    tx.inputs[1].unlockingScript = UnlockingScript.fromBinary(unlocks[1])
    verifyCompletedSwap(ctx.f.tx, tx)
    await validateSwap(
      {
        ...ctx.review,
        tx,
        code: ctx.f.code,
        until: ctx.f.until,
        now: this.#now(),
        giveReceipt: ctx.f.giveReceipt,
        wantReceipt: ctx.f.wantReceipt
      },
      'complete'
    )
    const final = Uint8Array.from(tx.toBEEF()),
      txid = fromHex(tx.id('hex'))
    await store.transaction(t => {
      const j = saved(t, jobKey)
      if (j.phase === 'recorded') {
        check(j.unlockHash === hash, 'attempt-conflict')
        return
      }
      check(j.phase === 'open' && this.#now() < ctx.f.until, 'job closed or expired')
      const r = saved(t, aId)
      j.phase = 'recorded'
      j.unlockHash = hash
      t.put(jobKey, j)
      t.putBytes('final/' + aId, final)
      r.txid = txid
      transition(t, aId, r, { state: 'pending', txid, vout: 1, final })
    })
    await this.#recover(aId, true)
    return { id, state: 'recorded' }
  }
}

/** Maker-side review of a facilitated job. The host persists the exact two scripts before transmitting owner-sign. */
export async function signSwapOwnerJob(a: {
  job: EpicMap
  read: EpicMap
  binding: Pick<
    import('../advanced/swap.js').FillFields,
    'code' | 'chain' | 'attempt' | 'maker' | 'until'
  >
  policy: SwapAuthorization
  offer: HostedSwap
  wallet: Pick<WalletInterface, 'verifySignature'>
  sign: SwapSignature
  save: (id: Uint8Array, reply: EpicMap) => Promise<void>
}): Promise<EpicMap> {
  const { job, read, binding } = a
  exact(job, ['id', 'kind', 'attempt', 'profile'])
  exact(read, ['kind', 'plan', 'request', 'taker'])
  check(
    job.profile === profile &&
      job.kind === 'fill' &&
      read.kind === 'fill' &&
      same(bytes(job.attempt, 32), binding.attempt) &&
      read.request instanceof Uint8Array,
    'invalid owner job'
  )
  const taker = pubkey(read.taker),
    j = swapJob(binding.chain, binding.code, binding.attempt, taker, read.request)
  check(
    same(bytes(job.id, 32), j.id) && same(bytes(read.plan, 32), j.plan),
    'job commitments differ'
  )
  const map = decodeCanonical(read.request)
  check(isMap(map), 'malformed request')
  const { fields: f, signature } = readSwapFill(map, { ...binding, taker }),
    review = {
      issuance: a.offer.issuance,
      maximumFee: a.offer.maximumFee,
      evidence: a.offer.evidence
    }
  const tx = await reviewPartialSwap(f, a.policy, review)
  await verifySwapFill(a.wallet, f, signature)
  const unlocks: Uint8Array[] = []
  await eachInOrder([0, 1], async n => {
    check(a.policy.now() < f.until, 'expired before maker signature')
    const sig = await a.sign(tx, n)
    tx.inputs[n].unlockingScript = sig
    unlocks.push(Uint8Array.from(sig.toBinary()))
  })
  verifyCompletedSwap(f.tx, tx)
  await validateSwap(
    {
      ...review,
      tx,
      code: f.code,
      until: f.until,
      now: a.policy.now(),
      giveReceipt: f.giveReceipt,
      wantReceipt: f.wantReceipt
    },
    'complete'
  )
  const reply: EpicMap = { op: 'owner-sign', code: f.code, id: j.id, plan: j.plan, unlocks }
  await a.save(j.id, reply)
  check(a.policy.now() < f.until, 'expired before signature release')
  return reply
}
