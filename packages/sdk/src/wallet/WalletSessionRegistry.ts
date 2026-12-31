import Random from '../primitives/Random.js'
import { toHex } from '../primitives/utils.js'
import type { WalletInterface } from './Wallet.interfaces.js'
import {
  WALLET_SESSION_PROTOCOL,
  WalletSessionError,
  validateWalletSessionRequest,
  type WalletSessionRequest,
  type WalletSessionResult
} from './WalletSession.js'
import { validateOriginator } from './validationHelpers.js'
import walletCalls from './substrates/WalletWireCalls.js'

const SESSION_TTL_MS = 5 * 60 * 1000
const MAX_SESSIONS = 64
const MAX_ORIGIN_SESSIONS = 8

/** A provider's synchronous view of one concrete profile wallet and its permissions. */
export interface WalletSessionCapture {
  wallet: WalletInterface
  identityKey: string
  network: 'mainnet' | 'testnet'
  /** Must change on logout, profile/network changes and restoration of an older profile. */
  epoch: string | number
}

export interface WalletSessionRegistryOptions {
  now?: () => number
  /** Test seam. Production providers should use the default secure random source. */
  randomBytes?: () => number[]
}

interface Session {
  originator: string
  originScope: string
  capture: WalletSessionCapture
  result: WalletSessionResult
  guardedWallet?: WalletInterface
}

/**
 * Bounded provider-side session storage for the optional wallet-session extension.
 *
 * The capture callback must return a concrete profile wallet, including that profile's
 * permission layer, rather than a manager which selects another wallet per call.
 * Call resolve before dispatch and invoke its returned wallet. Looking up
 * a current manager again after resolution defeats the binding.
 *
 * Session tokens retain both the existing BRC-100 originator hostname for permissions
 * and an exact transport-origin scope. HTTP adapters should supply the canonical
 * browser URL.origin as the scope, or an explicit native-client scope. They do not
 * grant permissions or bypass the captured wallet's normal authorization checks.
 */
export class WalletSessionRegistry {
  private readonly sessions = new Map<string, Session>()
  private readonly now: () => number
  private readonly randomBytes: () => number[]

  constructor(
    private readonly capture: () => WalletSessionCapture,
    options: WalletSessionRegistryOptions = {}
  ) {
    this.now = options.now ?? Date.now
    this.randomBytes = options.randomBytes ?? (() => Random(32))
  }

  /** Reuse a live token for the same origin and captured context without extending its expiry. */
  create(
    expected: WalletSessionRequest,
    originator: string,
    originScope = originator
  ): WalletSessionResult {
    const request = validateWalletSessionRequest(expected)
    const origin = this.normalizeOriginator(originator)
    const scope = this.validateOriginScope(originScope)
    const now = this.currentTime()
    this.removeExpired(now)
    const captured = this.captureCurrent()
    if (captured.identityKey !== request.identityKey || captured.network !== request.network) {
      throw new WalletSessionError()
    }
    // A provider has one active context. Earlier contexts cannot be used again,
    // so profile changes must not consume capacity until their tokens expire.
    for (const [token, session] of this.sessions) {
      if (!this.sameCapture(session.capture, captured)) this.sessions.delete(token)
    }

    let originSessions = 0
    for (const session of this.sessions.values()) {
      if (session.originator === origin) {
        if (session.originScope === scope && this.sameCapture(session.capture, captured))
          return { ...session.result }
        originSessions++
      }
    }
    if (this.sessions.size >= MAX_SESSIONS || originSessions >= MAX_ORIGIN_SESSIONS) {
      throw new WalletSessionError(
        'Too many wallet sessions are open. Close unused app connections and try again shortly.',
        'WALLET_SESSION_LIMIT'
      )
    }

    const sessionToken = this.newToken()
    const result: WalletSessionResult = {
      protocol: WALLET_SESSION_PROTOCOL,
      identityKey: captured.identityKey,
      network: captured.network,
      sessionToken,
      expiresAt: now + SESSION_TTL_MS
    }
    this.sessions.set(sessionToken, {
      originator: origin,
      originScope: scope,
      capture: captured,
      result
    })
    // Never give a caller a mutable reference to the stored session metadata.
    return { ...result }
  }

  /** Synchronously select the approved concrete wallet or refuse before invocation. */
  resolve(sessionToken: string, originator: string, originScope = originator): WalletInterface {
    const origin = this.normalizeOriginator(originator)
    const scope = this.validateOriginScope(originScope)
    if (typeof sessionToken !== 'string' || !/^[0-9a-f]{64}$/.test(sessionToken)) {
      throw new WalletSessionError()
    }
    const session = this.requireSession(sessionToken, origin, scope)
    session.guardedWallet ??= new Proxy(session.capture.wallet, {
      get: (target, property, receiver) => {
        const member = Reflect.get(target, property, receiver)
        if (typeof member !== 'function') return member
        return (...args: unknown[]) => {
          // The caller may await between resolve, property access and invocation.
          // Revalidate synchronously at invocation and call only the captured object.
          this.requireSession(sessionToken, origin, scope)
          if (
            typeof property === 'string' &&
            Object.prototype.hasOwnProperty.call(walletCalls, property)
          ) {
            if (args[1] !== undefined && this.normalizeOriginator(args[1] as string) !== origin)
              throw new WalletSessionError()
            args[1] = origin
          }
          return Reflect.apply(member, target, args)
        }
      }
    })
    return session.guardedWallet
  }

  /** Invalidate all sessions on provider shutdown or loss of the authenticated account. */
  clear(): void {
    this.sessions.clear()
  }

  private requireSession(token: string, origin: string, scope: string): Session {
    const session = this.sessions.get(token)
    if (session === undefined || session.originator !== origin || session.originScope !== scope)
      throw new WalletSessionError()
    if (
      session.result.expiresAt <= this.currentTime() ||
      !this.sameCapture(this.captureCurrent(), session.capture)
    ) {
      this.sessions.delete(token)
      throw new WalletSessionError()
    }
    return session
  }

  private validateOriginScope(scope: string): string {
    if (
      typeof scope !== 'string' ||
      scope.length === 0 ||
      scope.length > 2048 ||
      Array.from(scope).some(character => {
        const code = character.charCodeAt(0)
        return code < 32 || code === 127
      })
    ) {
      throw new WalletSessionError(
        'A wallet session needs a valid transport origin.',
        'WALLET_SESSION_INVALID'
      )
    }
    return scope
  }

  private normalizeOriginator(originator: string): string {
    if (typeof originator !== 'string') {
      throw new WalletSessionError(
        'A wallet session needs a valid originator.',
        'WALLET_SESSION_INVALID'
      )
    }
    try {
      const normalized = validateOriginator(originator)
      if (normalized !== undefined) return normalized
    } catch {
      // Keep optional session errors separate from ordinary wallet argument errors.
    }
    throw new WalletSessionError(
      'A wallet session needs a valid originator.',
      'WALLET_SESSION_INVALID'
    )
  }

  private sameCapture(first: WalletSessionCapture, second: WalletSessionCapture): boolean {
    return (
      first.epoch === second.epoch &&
      first.wallet === second.wallet &&
      first.identityKey === second.identityKey &&
      first.network === second.network
    )
  }

  private captureCurrent(): WalletSessionCapture {
    const current = this.capture()
    if (current === null || typeof current !== 'object') {
      throw new WalletSessionError('The wallet session is unavailable.', 'WALLET_SESSION_INVALID')
    }
    const metadata = validateWalletSessionRequest({
      protocol: WALLET_SESSION_PROTOCOL,
      identityKey: current.identityKey,
      network: current.network
    })
    if (
      current.wallet === null ||
      typeof current.wallet !== 'object' ||
      !(
        (typeof current.epoch === 'number' &&
          Number.isSafeInteger(current.epoch) &&
          current.epoch >= 0) ||
        (typeof current.epoch === 'string' &&
          current.epoch.length > 0 &&
          current.epoch.length <= 256)
      )
    ) {
      throw new WalletSessionError('The wallet session is unavailable.', 'WALLET_SESSION_INVALID')
    }
    return {
      wallet: current.wallet,
      identityKey: metadata.identityKey,
      network: metadata.network,
      epoch: current.epoch
    }
  }

  private currentTime(): number {
    const now = this.now()
    if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - SESSION_TTL_MS) {
      throw new WalletSessionError(
        'The wallet session clock is unavailable.',
        'WALLET_SESSION_INVALID'
      )
    }
    return now
  }

  private removeExpired(now: number): void {
    for (const [token, session] of this.sessions) {
      if (session.result.expiresAt <= now) this.sessions.delete(token)
    }
  }

  private newToken(): string {
    // Bound retries even if an injected or faulty random source repeats a value.
    for (let attempt = 0; attempt < 4; attempt++) {
      const bytes = this.randomBytes()
      if (
        !Array.isArray(bytes) ||
        bytes.length !== 32 ||
        !bytes.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)
      ) {
        break
      }
      const token = toHex(bytes)
      if (!this.sessions.has(token)) return token
    }
    throw new WalletSessionError(
      'Could not establish a wallet session. Try reconnecting.',
      'WALLET_SESSION_UNAVAILABLE'
    )
  }
}
