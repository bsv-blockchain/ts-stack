import { parseOutputJSON, type WalletInterface } from '@bsv/sdk'
import { check, compare, encodeCanonical, isMap, type EpicMap } from '../core/index.js'
import { bytes, exact, pubkey } from '../profiles/terms.js'
import { digest, hex } from '../protocol/invoices.js'
import {
  presentationHash,
  validatePolicy,
  verifyPresentationBinding,
  type DisclosureOutbox,
  type SavedDisclosure
} from '../protocol/policy.js'
import type { AttemptStore } from './store.js'

/** Called from a completed BRC-103 session; the session ID must originate in the
 * authenticated transport. Session and challenge records live in the encrypted AttemptStore. */
export class DisclosureVerifier {
  constructor(
    readonly wallet: WalletInterface,
    readonly chain: Uint8Array,
    readonly store: AttemptStore,
    readonly now = () => Math.floor(Date.now() / 1000)
  ) {
    bytes(chain, 32)
  }
  private key(session: string, subject: string) {
    check(
      session.length === 64 && /^[a-zA-Z0-9+/]{64}$/.test(session),
      'expected authenticated local BRC-103 session nonce'
    )
    return 'policy/' + hex(digest(encodeCanonical([this.chain, session, subject])))
  }
  async require(session: string, subject: string, request: EpicMap) {
    validatePolicy(request, this.now())
    check(
      hex(pubkey(request.subject)) === subject &&
        (await this.wallet.getPublicKey({ identityKey: true })).publicKey ===
          hex(pubkey(request.verifier)),
      'incorrect policy principals'
    )
    const key = this.key(session, subject),
      id = hex(bytes(request.challenge, 32)),
      hash = hex(digest(encodeCanonical(request)))
    await this.store.transaction(t => {
      const previous = t.get(key),
        used = t.get('policy-challenge/' + id)
      if (used) {
        check(
          used.key === key && used.hash === hash && previous?.id === id,
          'replayed policy challenge'
        )
        return
      }
      check(
        !previous || previous.done === true || Number(previous.expires) <= this.now(),
        'policy challenge outstanding'
      )
      t.putBytes(key + '/presentation', new Uint8Array())
      t.put('policy-challenge/' + id, { key, hash })
      t.put(key, { id, request, expires: request.expires, consent: false, done: false })
    })
  }
  async poll(session: string, subject: string, m: EpicMap): Promise<EpicMap> {
    exact(m, ['op', 'code', 'profile', 'attempt'])
    check(m.op === 'policy-poll', 'invalid policy poll')
    await this.purgeExpired(session, subject)
    const s = await this.store.transaction(t => t.get(this.key(session, subject)))
    if (!s || !isMap(s.request) || s.done === true || Number(s.expires) <= this.now())
      return { state: 'none' }
    const request = s.request
    check(
      ['code', 'profile', 'attempt'].every(
        k => compare(encodeCanonical(request[k]), encodeCanonical(m[k])) === 0
      ),
      'incorrect policy attempt'
    )
    return request
  }
  async consent(session: string, subject: string, m: EpicMap) {
    exact(m, ['challenge', 'state'])
    check(m.state === 'consented' || m.state === 'declined', 'invalid consent')
    const key = this.key(session, subject)
    await this.store.transaction(t => {
      const s = t.get(key)
      check(
        s && s.id === hex(bytes(m.challenge, 32)) && Number(s.expires) > this.now(),
        'stale disclosure request'
      )
      if (s.answer) {
        check(s.answer === m.state, 'consent changed')
        return
      }
      s.answer = m.state
      s.consent = m.state === 'consented'
      s.done = !s.consent
      t.put(key, s)
    })
  }
  /** Run on session close or retention timers, including when a subject never supplies its binding. */
  async purgeExpired(session: string, subject: string) {
    const key = this.key(session, subject)
    await this.store.transaction(t => {
      const s = t.get(key)
      if (s && !s.done && Number(s.expires) <= this.now()) {
        s.done = true
        s.result = 'expired'
        t.put(key, s)
        t.putBytes(key + '/presentation', new Uint8Array())
      }
    })
  }
  /** Capture exact authenticated certificateResponse bytes before any JSON reserialization. */
  async capture(session: string, subject: string, raw: Uint8Array, encoding = 'identity') {
    check(encoding === 'identity', 'presentation must use identity encoding')
    const frame = parseOutputJSON(raw)
    check(isMap(frame) && frame.yourNonce === session, 'certificateResponse from wrong session')
    const key = this.key(session, subject)
    await this.store.transaction(t => {
      const s = t.get(key)
      check(s && s.consent === true && !s.done && isMap(s.request), 'no active consent')
      const hash = hex(presentationHash(raw, s.request, this.now()))
      if (s.hash) {
        check(s.hash === hash, 'changed presentation')
        return
      }
      s.hash = hash
      t.put(key, s)
      t.putBytes(key + '/presentation', raw)
    })
  }
  async verify(
    session: string,
    subject: string,
    m: EpicMap,
    evaluate: (request: EpicMap, presentation: Uint8Array) => Promise<boolean>
  ) {
    const key = this.key(session, subject),
      hash = hex(digest(encodeCanonical(m)))
    const challengeKey = 'policy-challenge/' + hex(bytes(m.challenge, 32))
    const data = await this.store.transaction(t => ({
      s: t.get(key),
      raw: t.getBytes(key + '/presentation'),
      history: t.get(challengeKey)
    }))
    if (data.history?.result !== undefined) {
      check(
        data.history.key === key && data.history.binding === hash,
        'replayed disclosure binding'
      )
      return { challenge: m.challenge, state: data.history.result }
    }
    const { s, raw } = data
    check(
      s && isMap(s.request) && s.consent === true && s.id === hex(bytes(m.challenge, 32)),
      'unexpected disclosure'
    )
    if (s.done) {
      check(s.binding === hash && typeof s.result === 'string', 'conflicting disclosure')
      return { challenge: m.challenge, state: s.result }
    }
    check(raw, 'missing original presentation')
    await verifyPresentationBinding(this.wallet, this.chain, s.request, m, raw, this.now())
    const result = (await evaluate(s.request, raw)) ? 'verified' : 'insufficient'
    return this.store.transaction(t => {
      const current = t.get(key)
      check(
        current &&
          current.id === s.id &&
          current.hash === s.hash &&
          Number(current.expires) > this.now(),
        'expired disclosure'
      )
      if (current.done) {
        check(current.binding === hash, 'conflicting disclosure')
        return { challenge: m.challenge, state: current.result }
      }
      current.done = true
      current.binding = hash
      current.result = result
      t.put(key, current)
      const history = t.get(challengeKey)
      check(history && history.key === key, 'missing challenge history')
      t.put(challengeKey, { ...history, binding: hash, result })
      // Retain the minimal bound verdict. Supersede the stored private presentation.
      t.putBytes(key + '/presentation', new Uint8Array())
      return { challenge: m.challenge, state: result }
    })
  }
}

/** Encrypted AttemptStore adapter. A stored verdict retains its request digest and omits the raw presentation and binding. */
export class StoredDisclosureOutbox implements DisclosureOutbox {
  constructor(readonly store: AttemptStore) {}
  get(id: string): Promise<SavedDisclosure | undefined> {
    return Promise.resolve(
      this.store.transaction(t => {
        const s = t.get('disclosure-outbox/' + id)
        if (!s) return
        check(isMap(s.binding), 'invalid disclosure record')
        return {
          raw: t.getBytes('disclosure-outbox/' + id) ?? new Uint8Array(),
          binding: s.binding,
          request: bytes(s.request, 32),
          presented: s.presented === true,
          result: isMap(s.result) ? s.result : undefined
        }
      })
    )
  }
  async put(id: string, item: SavedDisclosure): Promise<SavedDisclosure> {
    const key = 'disclosure-outbox/' + id
    await this.store.transaction(t => {
      const previous = t.get(key)
      if (previous) {
        check(compare(bytes(previous.request, 32), item.request) === 0, 'changed disclosure policy')
        return
      }
      t.put(key, { request: item.request, binding: item.binding, presented: false })
      t.putBytes(key, item.raw)
    })
    const saved = await this.get(id)
    check(saved, 'lost disclosure state')
    return saved
  }
  async presented(id: string) {
    const key = 'disclosure-outbox/' + id
    await this.store.transaction(t => {
      const s = t.get(key)
      check(s, 'unknown disclosure')
      s.presented = true
      t.put(key, s)
    })
  }
  async completed(id: string, result: EpicMap) {
    const key = 'disclosure-outbox/' + id
    await this.store.transaction(t => {
      const s = t.get(key)
      check(s && s.presented === true, 'undelivered disclosure')
      if (s.result) {
        check(compare(encodeCanonical(s.result), encodeCanonical(result)) === 0, 'changed verdict')
        return
      }
      s.result = result
      s.binding = {}
      t.put(key, s)
      t.putBytes(key, new Uint8Array())
    })
  }
}
