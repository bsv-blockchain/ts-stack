import { Utils } from '@bsv/sdk/primitives'
import { Transaction } from '@bsv/sdk/transaction'
import { check, compare, decodeCode, encodeCanonical, isMap, type EpicMap } from '../core/index.js'
import {
  amount,
  bytes,
  exact,
  isAddressed,
  profileId,
  pubkey,
  validateTerms
} from '../profiles/index.js'
import { EpicEndpointClient, inboxId, responseRevision } from '../protocol/client.js'
import { digest, hex, verifyRecord } from '../protocol/invoices.js'
import { newEpicAttempt, walletModes, type EpicWalletClient } from './client.js'
import { buildProtectedPayment, paymentDelivery, type ReservedPayment } from './payment.js'
import type { ActivityKind, EpicActivity } from './journal.js'

const binary = (s: string) => Uint8Array.from(Utils.toArray(s, 'hex'))
type LifecycleSource = Parameters<typeof paymentDelivery>[2]
export interface CheckoutDisclosure {
  /** Locally trusted verifier identity, independently bound to this policy before sharing. */
  verifier: Uint8Array
  /** Use sendConsentedPresentation with a separately authenticated channel, explicit consent and durable outbox. */
  present: (challenge: EpicMap) => Promise<EpicMap>
}
export interface CheckoutPolicy extends Omit<ReservedPayment, 'until' | 'attempt' | 'authorize'> {
  disclosure?: CheckoutDisclosure
  /** Enforce route disclosure, independent recipient identity and valuation policy before the first request. */
  approveRoute(terms: EpicMap, mode: 'direct' | 'facilitated'): Promise<void>
}
/** Authenticated §6 checkout and restart recovery. No implicit HTTP or facilitator endpoint. */
export class EpicCheckoutClient {
  constructor(
    readonly client: EpicWalletClient,
    readonly publicFetch: typeof fetch,
    readonly rootPolicy: LifecycleSource,
    readonly now: () => number = () => Math.floor(Date.now() / 1000)
  ) {}

  async prepare(
    code: string,
    profile: string,
    mode: 'direct' | 'facilitated',
    policy: CheckoutPolicy,
    attempt = newEpicAttempt()
  ): Promise<string> {
    const r = await this.client.resolve(code, profile, mode)
    const opened = isAddressed(profile) ? await policy.openInvoice?.(r) : undefined
    check(!isAddressed(profile) || opened, 'verified invoice opening required')
    const t = opened?.terms ?? r.option
    validateTerms(t, r.registration.suffix, { now: this.now() })
    check(
      [
        profileId('bsv-pay'),
        profileId('bsv-invoice'),
        profileId('1color-invoice'),
        profileId('intrinsic-tip'),
        profileId('expiring-pay')
      ].includes(profile),
      'unsupported checkout profile'
    )
    const payee = pubkey(t.payee)
    let key = payee
    const f = t.facilitator
    check((mode === 'facilitated') === (f !== undefined), 'incorrect checkout route')
    if (f !== undefined) {
      check(isMap(f), 'invalid facilitator')
      key = pubkey(f.key)
      await verifyRecord(
        this.client.wallet,
        'epic delivery route',
        r.registration.payload.c,
        encodeCanonical([
          'EPIC delegation v1',
          binary(this.client.chain.genesis),
          r.registration.payload.c,
          { ...t, facilitator: { key } }
        ]),
        payee,
        f.sig
      )
    }
    amount(policy.amount, policy.asset)
    if (t.amount !== undefined)
      check(
        t.amount === policy.amount && hex(pubkey(t.payer)) === this.client.identityKey,
        'wrong invoice principal or amount'
      )
    if (profile === profileId('intrinsic-tip'))
      check(Array.isArray(t.assets) && t.assets.includes(policy.asset), 'unoffered tip asset')
    else check(policy.asset === (t.asset ?? 'bsv'), 'unoffered asset')
    await policy.approveRoute(t, mode)
    const request: EpicMap = {
      op: 'prepare',
      code: r.registration.digest,
      attempt: binary(attempt),
      amount: policy.amount,
      ...(profile === profileId('intrinsic-tip') ? { asset: policy.asset } : {}),
      ...(Array.isArray(r.registration.payload.p.profile) ? { profile } : {})
    }
    const route = {
      scopes: walletModes(r.option),
      url: t.url,
      key,
      payee,
      mode,
      profile,
      request,
      amount: policy.amount,
      asset: policy.asset,
      ...(t.expires !== undefined ? { expires: t.expires } : {})
    }
    await this.client.journal.transition(r.code, attempt, [undefined], {
      kind: 'created',
      time: Date.now(),
      detail: route
    })
    await this.reserve(r.code, attempt, route, policy.disclosure)
    return attempt
  }

  private endpoint(route: EpicMap) {
    check(typeof route.url === 'string', 'invalid stored route')
    return new EpicEndpointClient(
      this.client.wallet,
      { url: route.url, key: pubkey(route.key) },
      this.publicFetch,
      this.client.originator
    )
  }
  private async events(code: string, attempt: string, forRelease = true): Promise<EpicActivity[]> {
    const events = []
    for await (const event of this.client.journal.forAttempt(code, attempt))
      if (event.attempt === attempt) events.push(event)
    check(events[0]?.kind === 'created', 'unrecognized checkout attempt')
    const { profile, mode } = events[0].detail
    check(typeof profile === 'string' && typeof mode === 'string', 'invalid checkout binding')
    if (forRelease) await this.client.scope(decodeCode(code).scheme, profile, 'payer', mode)
    return events
  }
  private async reserve(
    code: string,
    attempt: string,
    route: EpicMap,
    disclosure?: CheckoutDisclosure,
    retry = false
  ): Promise<void> {
    check(isMap(route.request), 'invalid stored request')
    check(
      typeof route.profile === 'string' && Array.isArray(route.scopes),
      'missing checkout scope'
    )
    for (const feature of route.scopes)
      await this.client.scope(decodeCode(code).scheme, route.profile, 'payer', String(feature))
    const prior = await this.events(code, attempt)
    const last = prior[prior.length - 1]
    const challenged = [...prior].reverse().find(e => e.detail.policyStage === 'challenge')
      ?.detail.response
    const previousChallenge =
      isMap(challenged) && isMap(challenged.challenge) ? challenged.challenge : undefined
    const challengeExpired =
      previousChallenge !== undefined && Number(previousChallenge.expires) <= this.now()
    check(last.kind !== 'declined', 'disclosure was declined for this attempt')
    let verifiedChallenge =
      last.detail.policyStage === 'verified' ? last.detail.challenge : undefined
    const handle = async (frame: EpicMap) => {
      const policy = frame.challenge
      check(isMap(policy), 'missing disclosure policy')
      const { validatePolicy } = await import('../protocol/policy.js')
      validatePolicy(policy, this.now())
      const request = route.request
      check(
        isMap(request) &&
          compare(bytes(policy.code, 20), bytes(request.code, 20)) === 0 &&
          compare(bytes(policy.attempt, 32), binary(attempt)) === 0 &&
          policy.profile === route.profile &&
          hex(pubkey(policy.subject)) === this.client.identityKey,
        'policy challenge does not match checkout'
      )
      check(
        disclosure && compare(pubkey(disclosure.verifier), pubkey(policy.verifier)) === 0,
        'approved disclosure verifier required'
      )
      await this.client.scope(
        decodeCode(code).scheme,
        String(route.profile),
        'subject',
        'disclosure'
      )
      const verdict = await disclosure.present(policy)
      exact(verdict, ['state', 'challenge'])
      check(
        compare(bytes(verdict.challenge, 32), bytes(policy.challenge, 32)) === 0 &&
          ['verified', 'declined', 'insufficient'].includes(String(verdict.state)),
        'unbound disclosure result'
      )
      const verified = verdict.state === 'verified'
      await this.client.journal.transition(code, attempt, ['interaction'], {
        kind: verified ? 'interaction' : 'declined',
        time: Date.now(),
        detail: { policyStage: verdict.state, challenge: policy.challenge }
      })
      check(verified, 'disclosure declined or insufficient')
      verifiedChallenge = policy.challenge
    }
    // Recover an interrupted decision from the presentation outbox before a server can offer
    // ready, even if the prior private presentation succeeded and its response was lost.
    if (isMap(challenged) && !challengeExpired && last.detail.policyStage !== 'verified')
      await handle(challenged)
    const reply = await this.endpoint(route).exchange(route.request)
    if (reply.state === 'policy-required') {
      exact(
        reply,
        ['state', 'code', 'attempt', 'rev', 'challenge'],
        route.request.profile ? ['profile'] : []
      )
      if (isMap(challenged)) {
        if (compare(encodeCanonical(challenged), encodeCanonical(reply)) === 0)
          throw new Error('Verified disclosure decision pending at endpoint')
        check(
          challengeExpired &&
            previousChallenge &&
            isMap(reply.challenge) &&
            Number(reply.rev) > Number(challenged.rev) &&
            compare(
              bytes(previousChallenge.challenge, 32),
              bytes(reply.challenge.challenge, 32)
            ) !== 0,
          'changed disclosure challenge'
        )
        responseRevision(challenged, reply)
      } else responseRevision(undefined, reply)
      check(!retry, 'unexpected repeated disclosure challenge')
      await this.client.journal.transition(
        code,
        attempt,
        [challenged ? 'interaction' : 'created'],
        {
          kind: 'interaction',
          time: Date.now(),
          detail: { policyStage: 'challenge', response: reply }
        }
      )
      await handle(reply)
      return await this.reserve(code, attempt, route, disclosure, true)
    }
    if (challenged) {
      check(
        isMap(challenged) &&
          previousChallenge &&
          verifiedChallenge instanceof Uint8Array &&
          compare(verifiedChallenge, bytes(previousChallenge.challenge, 32)) === 0 &&
          !challengeExpired &&
          Number(reply.until) <= Number(previousChallenge.expires) &&
          Number(reply.rev) > Number(challenged.rev),
        'ready without current verified disclosure'
      )
      responseRevision(challenged, reply)
    }
    exact(
      reply,
      ['code', 'attempt', 'amount', 'until', 'rev', 'state'],
      [...(route.request.profile ? ['profile'] : []), ...(route.request.asset ? ['asset'] : [])]
    )
    const now = this.now()
    check(
      reply.state === 'ready' &&
        reply.amount === route.amount &&
        reply.asset === route.request.asset &&
        typeof reply.until === 'number' &&
        Number.isSafeInteger(reply.until) &&
        reply.until > now &&
        reply.until <= now + 300 &&
        (route.expires === undefined ||
          (typeof route.expires === 'number' && reply.until <= route.expires)),
      'incorrect or expired ready response'
    )
    responseRevision(undefined, reply)
    await this.client.journal.transition(code, attempt, ['created', 'interaction'], {
      kind: 'prepared',
      time: Date.now(),
      detail: { response: reply }
    })
  }
  /** Call with the same attempt and terms after losing a prepare response. */
  async resumePrepare(
    code: string,
    attempt: string,
    disclosure?: CheckoutDisclosure
  ): Promise<void> {
    const events = await this.events(code, attempt)
    const last = events[events.length - 1]
    check(last.kind !== 'declined', 'disclosure was declined for this attempt')
    if (last.kind === 'created' || last.kind === 'interaction')
      await this.reserve(code, attempt, events[0].detail, disclosure)
  }
  async sign(code: string, attempt: string, policy: CheckoutPolicy): Promise<void> {
    const events = await this.events(code, attempt)
    const route = events[0].detail,
      ready = events[events.length - 1].detail.response
    check(
      events[events.length - 1].kind === 'prepared' &&
        isMap(ready) &&
        typeof ready.until === 'number' &&
        typeof route.profile === 'string' &&
        (route.mode === 'direct' || route.mode === 'facilitated') &&
        route.amount === policy.amount &&
        route.asset === policy.asset,
      'payment is not prepared'
    )
    const lastChallenge = [...events].reverse().find(e => e.detail.policyStage === 'challenge')
    if (lastChallenge) {
      const frame = lastChallenge.detail.response
      const grant = [...events].reverse().find(e => e.detail.policyStage === 'verified')
      check(
        isMap(frame) &&
          isMap(frame.challenge) &&
          grant &&
          grant.revision > lastChallenge.revision &&
          compare(bytes(grant.detail.challenge, 32), bytes(frame.challenge.challenge, 32)) === 0 &&
          ready.until <= Number(frame.challenge.expires) &&
          this.now() < Math.min(ready.until, Number(frame.challenge.expires)),
        'no current disclosure grant at signing'
      )
    }
    await buildProtectedPayment(this.client, code, route.profile, route.mode, {
      ...policy,
      attempt,
      until: ready.until,
      authorize: async request => {
        const reply = await this.endpoint(route).exchange(request)
        const current = responseRevision(ready, reply)
        check(
          current === reply && Number(reply.rev) > Number(ready.rev),
          'authorization revision did not advance'
        )
        return reply
      }
    })
  }

  /** Persist the exact delivery before first submission; retry those bytes after any timeout. */
  async reconcile(
    code: string,
    attempt: string,
    operation: 'status' | 'submit' = 'status'
  ): Promise<EpicMap> {
    const events = await this.events(code, attempt, false)
    const route = events[0].detail,
      signed = events.find(e => e.kind === 'signed')
    check(
      signed?.txid &&
        signed.detail.beef instanceof Uint8Array &&
        isMap(signed.detail.receipt) &&
        typeof signed.detail.deadline === 'number' &&
        isMap(route.request) &&
        typeof route.profile === 'string',
      'recover original signed action first'
    )
    let delivery = events.find(e => e.kind === 'submitted')?.detail.delivery
    if (!delivery) {
      check(operation === 'submit', 'payment has not been submitted')
      check(
        typeof signed.detail.until === 'number' && this.now() < signed.detail.until,
        'expired before first submission'
      )
      const tx = Transaction.fromAtomicBEEF(signed.detail.beef)
      check(tx.id('hex') === signed.txid, 'stored transaction differs')
      delivery = await paymentDelivery(
        this.client,
        { tx, attempt, code, deadline: signed.detail.deadline, receipt: signed.detail.receipt },
        this.rootPolicy
      )
      await this.client.journal.transition(code, attempt, ['signed'], {
        kind: 'submitted',
        time: Date.now(),
        txid: signed.txid,
        detail: { delivery }
      })
    }
    check(delivery instanceof Uint8Array, 'missing original delivery')
    const base = {
      code: route.request.code,
      attempt: route.request.attempt,
      ...(route.request.profile ? { profile: route.request.profile } : {})
    }
    if (operation === 'submit') {
      check(Array.isArray(signed.detail.scopes), 'unknown release scope')
      for (const feature of signed.detail.scopes)
        await this.client.scope(decodeCode(code).scheme, route.profile, 'payer', String(feature))
    }
    const reply = await this.endpoint(route).exchange({
      op: operation,
      ...base,
      ...(operation === 'submit' ? { delivery } : {})
    })
    if (reply.state === 'error') return reply
    if (reply.state === 'ready' || reply.state === 'authorized') {
      const recorded = [...events]
        .reverse()
        .map(e => e.detail.response)
        .find(isMap)
      const prior = events
        .map(e => e.detail.response)
        .filter(isMap)
        .find(v => v.rev === reply.rev)
      check(
        prior && compare(encodeCanonical(prior), encodeCanonical(reply)) === 0,
        'changed reservation status'
      )
      return responseRevision(recorded, reply)!
    }
    const txid = binary(signed.txid),
      chain = binary(this.client.chain.genesis)
    if (['pending', 'delivered', 'accepted'].includes(String(reply.state))) {
      check(
        compare(bytes(reply.txid, 32), txid) === 0 && reply.vout === 0,
        'unrelated settlement receipt'
      )
      check(
        reply.state !== 'delivered' || route.mode === 'facilitated',
        'unexpected direct delivery'
      )
      const facilitated = route.mode === 'facilitated' && reply.state === 'accepted'
      exact(
        reply,
        ['code', 'attempt', 'state', 'rev', 'txid', 'vout', ...(facilitated ? ['proof'] : [])],
        route.request.profile ? ['profile'] : []
      )
      if (facilitated) {
        const proof = reply.proof
        check(isMap(proof), 'missing beneficiary proof')
        exact(proof, ['id', 'sig', 'deliveryHash'])
        const hash = digest(delivery),
          id = inboxId(
            chain,
            bytes(base.code, 20),
            bytes(base.attempt, 32),
            route.profile,
            txid,
            0,
            hash
          )
        check(
          compare(bytes(proof.deliveryHash, 32), hash) === 0 &&
            compare(bytes(proof.id, 32), id) === 0,
          'incorrect delivered artifact'
        )
        await verifyRecord(
          this.client.wallet,
          'epic delivery ack',
          id,
          encodeCanonical([
            'EPIC accepted v1',
            chain,
            base.code,
            base.attempt,
            route.profile,
            id,
            txid,
            0
          ]),
          pubkey(route.payee),
          proof.sig
        )
      }
    } else {
      check(
        reply.state === 'closed' &&
          ['expired', 'revoked', 'invalid-settlement', 'conflicted'].includes(String(reply.reason)),
        'unexpected settlement status'
      )
      exact(
        reply,
        ['code', 'attempt', 'state', 'rev', 'reason'],
        route.request.profile ? ['profile'] : []
      )
    }
    const updated = await this.events(code, attempt, false)
    const last = updated[updated.length - 1]
    const old = [...updated]
      .reverse()
      .map(e => e.detail.response)
      .find(isMap)
    const current = responseRevision(old, reply)
    if (current !== reply || old?.rev === reply.rev) return current!
    const kind: ActivityKind =
      reply.state === 'accepted'
        ? 'accepted'
        : reply.state === 'delivered'
          ? 'delivered'
          : 'pending'
    // A closed reply alone cannot release an already exported signed settlement.
    await this.client.journal.transition(
      code,
      attempt,
      [last.kind],
      {
        kind,
        time: Date.now(),
        txid: signed.txid,
        counterparty: hex(pubkey(route.payee)),
        ...(route.mode === 'facilitated' ? { facilitator: String(route.url) } : {}),
        detail: { response: reply }
      },
      last.revision
    )
    return reply
  }
}
