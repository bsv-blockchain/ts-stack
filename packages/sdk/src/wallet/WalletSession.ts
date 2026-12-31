import type {
  WalletInterface,
  OriginatorDomainNameStringUnder250Bytes
} from './Wallet.interfaces.js'
import PublicKey from '../primitives/PublicKey.js'

/** Optional profile-affinity extension. It does not change ordinary BRC-100 calls. */
export const WALLET_SESSION_PROTOCOL = 'brc100-wallet-session-v1'
export const WALLET_SESSION_HEADER = 'X-BSV-Wallet-Session'

export interface WalletSessionExpectation {
  identityKey: string
  network: 'mainnet' | 'testnet'
}

export interface WalletSessionRequest extends WalletSessionExpectation {
  protocol: typeof WALLET_SESSION_PROTOCOL
}

export interface WalletSessionResult extends WalletSessionRequest {
  sessionToken: string
  expiresAt: number
}

/** A provider must capture a concrete wallet and enforce affinity through dispatch. */
export interface WalletSessionProvider {
  bindSession: (
    expected: WalletSessionExpectation,
    originator?: OriginatorDomainNameStringUnder250Bytes
  ) => Promise<WalletInterface>
}

export class WalletSessionError extends Error {
  readonly code: string
  constructor(
    message = 'Your wallet profile changed. Reconnect and review this payment again.',
    code = 'WALLET_SESSION_CHANGED'
  ) {
    super(message)
    this.name = 'WalletSessionError'
    this.code = code
  }
}

export class WalletSessionUnsupportedError extends WalletSessionError {
  constructor() {
    super(
      'This wallet cannot keep this payment on the profile you approved. Open an updated wallet, reconnect, and review the payment again.',
      'WALLET_SESSION_UNSUPPORTED'
    )
    this.name = 'WalletSessionUnsupportedError'
  }
}

function plainRecord(value: unknown): Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new WalletSessionError('Invalid wallet session response.', 'WALLET_SESSION_INVALID')
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== null && prototype !== Object.prototype) {
    throw new WalletSessionError('Invalid wallet session response.', 'WALLET_SESSION_INVALID')
  }
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if (!('value' in descriptor)) {
      throw new WalletSessionError('Invalid wallet session response.', 'WALLET_SESSION_INVALID')
    }
  }
  return value as Record<string, unknown>
}

export function validateWalletSessionRequest(value: unknown): WalletSessionRequest {
  const record = plainRecord(value)
  if (
    record.protocol !== WALLET_SESSION_PROTOCOL ||
    typeof record.identityKey !== 'string' ||
    !/^(02|03)[0-9a-fA-F]{64}$/.test(record.identityKey) ||
    (record.network !== 'mainnet' && record.network !== 'testnet')
  ) {
    throw new WalletSessionError('Invalid wallet session request.', 'WALLET_SESSION_INVALID')
  }
  try {
    const identityKey = PublicKey.fromString(record.identityKey).toString()
    return { protocol: WALLET_SESSION_PROTOCOL, identityKey, network: record.network }
  } catch {
    throw new WalletSessionError('Invalid wallet identity.', 'WALLET_SESSION_INVALID')
  }
}

export function validateWalletSessionResult(
  value: unknown,
  expected: WalletSessionExpectation,
  now = Date.now()
): WalletSessionResult {
  const record = plainRecord(value)
  const request = validateWalletSessionRequest(record)
  const reviewed = validateWalletSessionRequest({ protocol: WALLET_SESSION_PROTOCOL, ...expected })
  if (request.identityKey !== reviewed.identityKey || request.network !== reviewed.network) {
    throw new WalletSessionError()
  }
  if (
    typeof record.sessionToken !== 'string' ||
    !/^[0-9a-f]{64}$/.test(record.sessionToken) ||
    !Number.isSafeInteger(record.expiresAt) ||
    (record.expiresAt as number) <= now ||
    (record.expiresAt as number) > now + 300_000
  ) {
    throw new WalletSessionError('Invalid or expired wallet session.', 'WALLET_SESSION_INVALID')
  }
  return { ...request, sessionToken: record.sessionToken, expiresAt: record.expiresAt as number }
}
