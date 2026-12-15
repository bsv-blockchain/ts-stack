import { AuthFetch, type WalletInterface } from '@bsv/sdk'
import { toWalletNetwork } from '../../utility/utilityHelpers'
import { stripTrailingSlash } from '../networkConfig'
import { MAX_RAW_TRANSACTION_BYTES } from '../validateRawTxResult'
import type { Chain } from '../../sdk/types'
import type { WalletServices } from '../../sdk/WalletServices.interfaces'
import { TeranodeOutpointProvider } from './TeranodeOutpointProvider'
import { readTeranodeBody } from './readTeranodeBody'
import { PAID_RESPONSE_TIMEOUT_MS, settlingProviders } from '../requestDeadline'
import { MAX_OUTPOINT_BATCH } from '../outpointStatus'
import { serialEvidenceProviders } from '../outpointEvidence'

/** Independently provisioned BRC-103 identity for one network's HTTPS Asset API root. */
export interface PaidOutpointSource {
  name: string
  chain: Chain
  url: string
  identityKey: string
  /** Ordinary /tx and /merkle_proof GETs are independently verified. Set this only for a BRC-105 evidence server. */
  authenticatedEvidence?: boolean
  /** Use a premium recovery operator only after the primary operators. */
  lastResort?: boolean
}

/** Optional BRC-105 quote ceilings for one query. The selected BRC-100 wallet authorizes each payment. */
export interface OutpointPaymentLimits {
  maxSatoshisPerRequest?: number
  maxSatoshisPerQuery?: number
}

/** Only publish operators whose network, endpoint, BRC-103 identity and commercial terms have been qualified. */
export const packagedPaidOutpointSources: readonly PaidOutpointSource[] = Object.freeze([])

function queryPayer(wallet: WalletInterface, policy?: OutpointPaymentLimits, signal?: AbortSignal) {
  const limit = policy?.maxSatoshisPerRequest ?? Number.MAX_SAFE_INTEGER
  let remaining = policy?.maxSatoshisPerQuery ?? Number.MAX_SAFE_INTEGER
  if (![limit, remaining].every(n => Number.isSafeInteger(n) && n >= 0))
    throw new RangeError('Outpoint payment limits must be nonnegative integer satoshis')
  let stopped = false
  let pending = 0
  let awaitingReceipt = false
  // A declined or still-pending wallet operation ends failover. Never present a second
  // operator prompt for an operation the user has just denied or is still considering.
  const payer = new Proxy({} as WalletInterface, {
    get(_target, property) {
      const method = Reflect.get(wallet, property, wallet)
      if (typeof method !== 'function') return method
      return async (...args: unknown[]) => {
        if ((stopped || signal?.aborted) && property !== 'abortAction')
          throw new Error('Outpoint wallet request stopped')
        // A submitted payment can still settle after a timeout. Keep this
        // query from buying another answer until the operator responds.
        if (
          property === 'createAction' &&
          (args[0] as { options?: { sendWith?: string[] } })?.options?.sendWith?.length
        )
          awaitingReceipt = true
        pending++
        try {
          return await Reflect.apply(method, wallet, args)
        } catch (cause) {
          stopped = true
          throw cause
        } finally {
          pending--
        }
      }
    }
  })
  return {
    payer,
    canRequest: () => !stopped && !awaitingReceipt && pending === 0 && !signal?.aborted,
    received() {
      awaitingReceipt = false
    },
    reserve(amount: number) {
      if (
        stopped ||
        signal?.aborted ||
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        amount > limit ||
        amount > remaining
      )
        return false
      remaining -= amount
      return true
    }
  }
}

export function paidSourcesForChain(chain: Chain, sources = packagedPaidOutpointSources): PaidOutpointSource[] {
  return sources
    .filter(source => source.chain === chain)
    .sort((a, b) => Number(!!a.lastResort) - Number(!!b.lastResort))
}

type FetchInput = Parameters<typeof fetch>[0]

function isFetchRequest(input: FetchInput): input is Request {
  return typeof input !== 'string' && 'url' in input
}

async function authenticatedRequestOptions(input: FetchInput, init?: RequestInit): Promise<RequestInit> {
  if (!isFetchRequest(input)) return init ?? {}
  // Fetch inherits the Request's method, headers, bytes and cancellation unless init overrides them.
  const request = new Request(input, init)
  const body = request.body
    ? await readTeranodeBody(request.body, request.signal, MAX_OUTPOINT_BATCH * 36, 'request')
    : undefined
  return { method: request.method, headers: request.headers, body, signal: request.signal }
}

function outpointTransport(
  root: URL,
  client: AuthFetch,
  identity: string,
  authenticatedEvidence: boolean,
  budget: ReturnType<typeof queryPayer>
): typeof fetch {
  const statusPath = stripTrailingSlash(root.pathname) + '/utxos/status'
  return async (input, init) => {
    if (!budget.canRequest()) throw new Error('Outpoint wallet request stopped')
    const url = new URL(isFetchRequest(input) ? input.url : input)
    if (url.origin !== root.origin || url.username || url.password) throw new Error('Outpoint provider origin changed')
    if (url.pathname !== statusPath && !authenticatedEvidence)
      return await globalThis.fetch(input, { ...init, credentials: 'omit', redirect: 'error' })
    const options = await authenticatedRequestOptions(input, init)
    const response = await client.fetch(url.href, {
      expectedIdentityKey: identity,
      requireMutualAuth: true,
      allowPayments: true,
      retryPaidServiceUnavailable: url.pathname === statusPath && options.method === 'POST',
      signal: options.signal ?? undefined,
      method: options.method,
      headers: Object.fromEntries(new Headers(options.headers).entries()),
      body: options.body
    })
    if (response.ok) budget.received()
    return response
  }
}

export function paidOutpointProviders(
  sources: readonly PaidOutpointSource[],
  wallet: WalletInterface,
  policy?: OutpointPaymentLimits,
  signal?: AbortSignal
): TeranodeOutpointProvider[] {
  // Supported older SDK peers do not implement bounded BRC-105 payment authorization.
  if (typeof AuthFetch?.withPaymentAuthorization !== 'function') return []
  const budget = queryPayer(wallet, policy, signal)
  return sources.map(source => {
    const root = new URL(source.url)
    if (root.protocol !== 'https:' || root.username || root.password || root.search || root.hash)
      throw new TypeError('Paid outpoint operators require a credential-free HTTPS API root')
    const identity = source.identityKey
    if (!/^(02|03)[0-9a-f]{64}$/.test(identity))
      throw new TypeError('Expected the operator BRC-103 identity public key')
    let payerNetwork: ReturnType<WalletInterface['getNetwork']> | undefined
    const client = AuthFetch.withPaymentAuthorization(
      budget.payer,
      async quote => {
        if (
          quote.serverIdentityKey !== identity ||
          new URL(quote.url).origin !== root.origin ||
          !budget.reserve(quote.satoshis)
        )
          return false
        payerNetwork ??= budget.payer.getNetwork({}, root.hostname)
        if ((await payerNetwork).network !== toWalletNetwork(source.chain) || signal?.aborted) return false
        if (new URL(quote.url).pathname === stripTrailingSlash(root.pathname) + '/utxos/status')
          settlingProviders.add(provider)
        return true
      },
      root.hostname,
      {
        maxResponseBytes: source.authenticatedEvidence ? MAX_RAW_TRANSACTION_BYTES : 65 * 1024,
        requestTimeoutMs: PAID_RESPONSE_TIMEOUT_MS,
        responseTimeoutMs: PAID_RESPONSE_TIMEOUT_MS
      }
    )
    const transport = outpointTransport(root, client, identity, source.authenticatedEvidence === true, budget)
    const provider = new TeranodeOutpointProvider(source.name, root.href, transport, 'anchored', true)
    if (source.authenticatedEvidence) serialEvidenceProviders.add(provider)
    return provider
  })
}

// Retain user payment authority only for the lifetime of its wallet. Unscoped server
// tasks never pick an arbitrary customer's wallet from a shared Services instance.
const userServices = new WeakMap<WalletServices, Map<string, WalletServices>>()

export function registerWalletOutpointServices(shared: WalletServices, identity: string, scoped: WalletServices) {
  const users = userServices.get(shared) ?? new Map<string, WalletServices>()
  users.set(identity, scoped)
  userServices.set(shared, users)
  return () => {
    if (users.get(identity) === scoped) users.delete(identity)
  }
}

export function outpointServicesForUser(shared: WalletServices, identity?: string): WalletServices {
  return (identity && userServices.get(shared)?.get(identity)) || shared
}
