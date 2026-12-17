import { Utils } from '@bsv/sdk/primitives'
import { Transaction } from '@bsv/sdk/transaction'
import {
  check,
  compare,
  decodeCode,
  encodeCanonical,
  isMap,
  type EpicMap,
  type EpicValue
} from '../core/index.js'
import {
  amount,
  bytes,
  exact,
  isAddressed,
  profileId,
  pubkey,
  validateTerms
} from '../profiles/index.js'
import {
  EpicEndpointClient,
  inboxId,
  responseRevision,
  type EpicEndpointTimeouts
} from '../protocol/client.js'
import { verifyRoute } from '../protocol/authority.js'
import { digest, hex, verifyRecord } from '../protocol/invoices.js'
import { newEpicAttempt, walletModes, type EpicWalletClient } from './client.js'
import { buildProtectedPayment, paymentDelivery, type ReservedPayment } from './payment.js'
import type { ActivityKind, EpicActivity } from './journal.js'
import { requireEpicPublicTransport } from '../protocol/transport.js'
import { verifyEpicBeneficiary, type EpicBeneficiaryExpectation } from './beneficiary.js'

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
  approveRoute(
    terms: EpicMap,
    mode: 'direct' | 'facilitated',
    beneficiary?: EpicBeneficiaryExpectation
  ): Promise<void>
}
/** Authenticated §6 checkout and restart recovery. No implicit HTTP or facilitator endpoint. */
export class EpicCheckoutClient {
  constructor(
    readonly client: EpicWalletClient,
    readonly publicFetch: typeof fetch,
    readonly rootPolicy: LifecycleSource,
    readonly now: () => number = () => Math.floor(Date.now() / 1000),
    readonly timeouts?: EpicEndpointTimeouts
  ) {}

  async prepare(
    code: string,
    profile: string,
    mode: 'direct' | 'facilitated',
    policy: CheckoutPolicy,
    attempt = newEpicAttempt()
  ): Promise<string> {
    if (decodeCode(code).scheme === 'epic') requireEpicPublicTransport(this.publicFetch)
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
    const {
      beneficiary: payee,
      key,
      mode: verifiedMode
    } = await verifyRoute(
      this.client.wallet,
      binary(this.client.chain.genesis),
      r.registration.payload.c,
      t
    )
    check(mode === verifiedMode, 'incorrect checkout route')
    amount(policy.amount, policy.asset)
    if (Object.hasOwn(t, 'amount'))
      check(
        t.amount === policy.amount && hex(pubkey(t.payer)) === this.client.identityKey,
        'wrong invoice principal or amount'
      )
    if (profile === profileId('intrinsic-tip'))
      check(Array.isArray(t.assets) && t.assets.includes(policy.asset), 'unoffered tip asset')
    else check(policy.asset === (t.asset ?? 'bsv'), 'unoffered asset')
    const beneficiary =
      r.scheme === 'epic' || policy.expectedBeneficiary !== undefined
        ? verifyEpicBeneficiary(policy.expectedBeneficiary, payee, t.url)
        : undefined
    const terms = encodeCanonical(t)
    await policy.approveRoute(t, mode, beneficiary)
    check(compare(terms, encodeCanonical(t)) === 0, 'checkout terms changed during approval')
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
      ...(beneficiary
        ? { beneficiary: { ...beneficiary, origins: [...beneficiary.origins] } }
        : {}),
      ...(Object.hasOwn(t, 'expires') ? { expires: t.expires } : {})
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
      this.client.originator,
      this.timeouts
    )
  }
  private async events(code: string, attempt: string, forRelease = true): Promise<EpicActivity[]> {
    const events = []
    if (decodeCode(code).scheme === 'epic') requireEpicPublicTransport(this.publicFetch)
    for await (const event of this.client.journal.forAttempt(code, attempt))
      if (event.attempt === attempt) events.push(event)
    check(events[0]?.kind === 'created', 'unrecognized checkout attempt')
    const { profile, mode } = events[0].detail
    check(typeof profile === 'string' && typeof mode === 'string', 'invalid checkout binding')
    if (forRelease) {
      const scheme = decodeCode(code).scheme
      if (scheme === 'epic') {
        const { beneficiary, payee, url } = events[0].detail
        check(
          isMap(beneficiary) &&
            typeof beneficiary.displayName === 'string' &&
            typeof beneficiary.identityKey === 'string' &&
            Array.isArray(beneficiary.origins) &&
            beneficiary.origins.every(origin => typeof origin === 'string'),
          'checkout needs an independent beneficiary before release'
        )
        verifyEpicBeneficiary(
          {
            displayName: beneficiary.displayName,
            identityKey: beneficiary.identityKey,
            origins: beneficiary.origins as string[]
          },
          pubkey(payee),
          url
        )
      }
      await this.client.scope(scheme, profile, 'payer', mode)
    }
    return events
  }
  private async presentPolicy(
    code: string,
    attempt: string,
    route: EpicMap,
    frame: EpicMap,
    disclosure?: CheckoutDisclosure
  ) {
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
    await this.client.scope(decodeCode(code).scheme, String(route.profile), 'subject', 'disclosure')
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
    return policy.challenge
  }

  private checkChallengeRevision(
    challenged: EpicValue | undefined,
    reply: EpicMap,
    previousChallenge: EpicMap | undefined,
    challengeExpired: boolean
  ) {
    if (isMap(challenged)) {
      if (compare(encodeCanonical(challenged), encodeCanonical(reply)) === 0)
        throw new Error('Verified disclosure decision pending at endpoint')
      check(
        challengeExpired &&
          previousChallenge &&
          isMap(reply.challenge) &&
          Number(reply.rev) > Number(challenged.rev) &&
          compare(bytes(previousChallenge.challenge, 32), bytes(reply.challenge.challenge, 32)) !==
            0,
        'changed disclosure challenge'
      )
      responseRevision(challenged, reply)
    } else responseRevision(undefined, reply)
  }

  private checkReady(
    route: EpicMap,
    request: EpicMap,
    reply: EpicMap,
    challenged: EpicValue | undefined,
    previousChallenge: EpicMap | undefined,
    verifiedChallenge: EpicValue | undefined,
    challengeExpired: boolean
  ) {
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
      [...(request.profile ? ['profile'] : []), ...(request.asset ? ['asset'] : [])]
    )
    const now = this.now()
    check(
      reply.state === 'ready' &&
        reply.amount === route.amount &&
        reply.asset === request.asset &&
        typeof reply.until === 'number' &&
        Number.isSafeInteger(reply.until) &&
        reply.until > now &&
        reply.until <= now + 300 &&
        (!Object.hasOwn(route, 'expires') ||
          (typeof route.expires === 'number' && reply.until <= route.expires)),
      'incorrect or expired ready response'
    )
    responseRevision(undefined, reply)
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
    await this.client.scopes(
      decodeCode(code).scheme,
      route.profile,
      'payer',
      route.scopes.map(String)
    )
    const prior = await this.events(code, attempt)
    const last = prior.at(-1)!
    const challenged = [...prior].reverse().find(e => e.detail.policyStage === 'challenge')
      ?.detail.response
    const previousChallenge =
      isMap(challenged) && isMap(challenged.challenge) ? challenged.challenge : undefined
    const challengeExpired =
      previousChallenge !== undefined && Number(previousChallenge.expires) <= this.now()
    check(last.kind !== 'declined', 'disclosure was declined for this attempt')
    let verifiedChallenge =
      last.detail.policyStage === 'verified' ? last.detail.challenge : undefined
    // Recover an interrupted decision from the presentation outbox before a server can offer
    // ready, even if the prior private presentation succeeded and its response was lost.
    if (isMap(challenged) && !challengeExpired && last.detail.policyStage !== 'verified')
      verifiedChallenge = await this.presentPolicy(code, attempt, route, challenged, disclosure)
    const reply = await this.endpoint(route).exchange(route.request)
    if (reply.state === 'policy-required') {
      exact(
        reply,
        ['state', 'code', 'attempt', 'rev', 'challenge'],
        route.request.profile ? ['profile'] : []
      )
      this.checkChallengeRevision(challenged, reply, previousChallenge, challengeExpired)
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
      await this.presentPolicy(code, attempt, route, reply, disclosure)
      return await this.reserve(code, attempt, route, disclosure, true)
    }
    this.checkReady(
      route,
      route.request,
      reply,
      challenged,
      previousChallenge,
      verifiedChallenge,
      challengeExpired
    )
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
    const last = events.at(-1)!
    check(last.kind !== 'declined', 'disclosure was declined for this attempt')
    if (last.kind === 'created' || last.kind === 'interaction')
      await this.reserve(code, attempt, events[0].detail, disclosure)
  }
  async sign(code: string, attempt: string, policy: CheckoutPolicy): Promise<void> {
    const events = await this.events(code, attempt)
    const route = events[0].detail,
      ready = events.at(-1)!.detail.response
    check(
      events.at(-1)!.kind === 'prepared' &&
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

  private previousReservation(events: EpicActivity[], reply: EpicMap) {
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

  private async checkSettlement(
    route: EpicMap,
    base: EpicMap,
    reply: EpicMap,
    signedTxid: string,
    delivery: Uint8Array
  ) {
    check(typeof route.profile === 'string', 'missing settlement profile')
    const txid = binary(signedTxid),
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
        base.profile ? ['profile'] : []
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
      exact(reply, ['code', 'attempt', 'state', 'rev', 'reason'], base.profile ? ['profile'] : [])
    }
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
      await this.client.scopes(
        decodeCode(code).scheme,
        route.profile,
        'payer',
        signed.detail.scopes.map(String)
      )
    }
    const reply = await this.endpoint(route).exchange({
      op: operation,
      ...base,
      ...(operation === 'submit' ? { delivery } : {})
    })
    if (reply.state === 'error') return reply
    if (reply.state === 'ready' || reply.state === 'authorized')
      return this.previousReservation(events, reply)
    await this.checkSettlement(route, base, reply, signed.txid, delivery)
    const updated = await this.events(code, attempt, false)
    const last = updated.at(-1)!
    const old = [...updated]
      .reverse()
      .map(e => e.detail.response)
      .find(isMap)
    const current = responseRevision(old, reply)
    if (current !== reply || old?.rev === reply.rev) return current!
    const kind: ActivityKind =
      reply.state === 'accepted' || reply.state === 'delivered' ? reply.state : 'pending'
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
