import { readUMPActionReceipt, registerUMPActionReceiptReader } from './utility/umpActionReceipt'
import { awaitFromSync, promiseFromSync, mapAwaitFromSync } from './utility/promiseFromSync'
import { normalizeOriginator as normalizeOriginatorDomain } from './utility/normalizeOriginator'
import { isPlainRecord, isUnsafeRecordKey } from '@bsv/sdk/primitives/SafeRecord'
import {
  MAXIMUM_SEND_WITH_TRANSACTIONS,
  validateCreateActionArgs,
  validateSatoshis,
  validateSignActionOptions
} from '@bsv/sdk/wallet/validationHelpers'
import {
  WalletInterface,
  PushDrop,
  LockingScript,
  Transaction,
  WalletProtocol,
  Base64String,
  PubKeyHex,
  Beef,
  WalletEncryptArgs,
  WalletDecryptArgs,
  CreateHmacArgs,
  VerifyHmacArgs,
  CreateSignatureArgs,
  VerifySignatureArgs,
  InternalizeActionArgs,
  ListOutputsArgs,
  RelinquishOutputArgs,
  GetPublicKeyArgs,
  CreateActionArgs,
  CreateActionResult,
  SignActionArgs,
  SignActionResult,
  SendWithResult,
  WERR_REVIEW_ACTIONS as SDK_WERR_REVIEW_ACTIONS,
  ListOutputsResult,
  ListActionsArgs,
  ListActionsResult,
  Telemetry,
  TelemetryConfig,
  completeBoundAction,
  createPublicHTTPSFetch,
  decodeCanonicalPushDrop,
  Signature
} from '@bsv/sdk'
import { toArray, toBase64, toUTF8, toUTF8Strict } from '@bsv/sdk/primitives/utils'

import { parseBrc114ActionTimeLabels } from './utility/brc114ActionTimeLabels'
import { makeBrc153ReferenceLabel } from './utility/brc153ReferenceLabels'
import { parseBrc177NoSendExpiryLabels } from './utility/brc177NoSendExpiry'
import {
  exactActionSpendSymbol,
  getExactActionSpend,
  setExactActionSpend,
  type ExactActionSpendCarrier
} from './utility/exactActionSpend'
import { readActionCost, type ActionCost, type PermissionActionReview } from './utility/reviewedAction'
export { readActionCost, type ActionCost, type PermissionActionReview } from './utility/reviewedAction'
export { parseActionLabelPermission } from './utility/actionLabelPermission'
import { copyActionOutputAuthorizations, getActionOutputAuthorizations } from './utility/actionOutputAuthorizations'
import { WERR_REVIEW_ACTIONS, WERR_UNAUTHORIZED } from './sdk/WERR_errors'
import { specOpBasketPrefixOutputs } from './sdk/types'
// Imported from the leaf module directly (not generateChange.ts, which
// transitively imports StorageProvider.ts and the full signer/create-action
// module graph) to avoid an unrelated circular-import edge from this file.
import { maxPossibleSatoshis } from './storage/methods/maxPossibleSatoshis'

/** Only a typed insufficient-funds error during preparation qualifies for fallback. */
function isUnfundedMint(error: unknown): error is object {
  if (error === null || typeof error !== 'object') return false
  const e = error as { code?: unknown; name?: unknown }
  return e.code === 'WERR_INSUFFICIENT_FUNDS' || e.name === 'WERR_INSUFFICIENT_FUNDS'
}

/** Never release selections if the failure also carries a possible action result. */
function releaseUnfundedSelections(error: object, cleanup: Array<() => void>): void {
  if (['tx', 'txid', 'reference', 'signableTransaction', 'sendWithResults'].some(field => field in error)) return
  for (const release of cleanup.reverse()) {
    try {
      release()
    } catch {
      // One module cannot suppress another's cleanup or replace the original wallet error.
    }
  }
}

const MAX_PERMISSION_TOKEN_FIELD_BYTES = 1024 * 1024
const MAX_PERMISSION_TOKEN_PAYLOAD_BYTES = 4 * 1024 * 1024
const MAX_PERMISSION_TOKEN_LIST_FIELDS = 256
const MAX_MONEY_SATOSHIS = 21e14

function parseCanonicalPermissionInteger(value: string, label: string, maximum = Number.MAX_SAFE_INTEGER): number {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) throw new Error(`${label} is not a canonical non-negative integer.`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed > maximum) {
    throw new Error(`${label} is outside the supported range.`)
  }
  return parsed
}

function parsePermissionBoolean(value: string, label: string): boolean {
  if (value !== 'true' && value !== 'false') throw new Error(`${label} must be true or false.`)
  return value === 'true'
}

function parsePermissionCertificateFields(value: string): string[] {
  const parsed: unknown = JSON.parse(value)
  if (!Array.isArray(parsed) || parsed.length > MAX_PERMISSION_TOKEN_LIST_FIELDS) {
    throw new Error('Permission certificate fields must be a bounded array.')
  }
  const fields: string[] = []
  const seen = new Set<string>()
  for (const field of parsed) {
    if (
      typeof field !== 'string' ||
      field.length === 0 ||
      new TextEncoder().encode(field).length >= 50 ||
      seen.has(field)
    ) {
      throw new Error('Permission certificate fields are invalid.')
    }
    seen.add(field)
    fields.push(field)
  }
  return fields
}

function brc177PreflightSatoshis(args: object): number {
  const outputs = (args as { outputs?: Array<{ satoshis?: unknown }> }).outputs ?? []
  let total = 0
  for (const output of outputs) {
    if (typeof output.satoshis !== 'number' || !Number.isSafeInteger(output.satoshis) || output.satoshis < 0) {
      throw new Error('BRC-177 outputs must contain valid satoshi amounts')
    }
    // A sendMax output is requested with the `maxPossibleSatoshis` sentinel
    // (see storage/methods/generateChange); its real cost is unknowable until
    // storage funds the transaction, so it cannot contribute a meaningful
    // amount to this pre-funding estimate. The real amount is still gated by
    // the post-funding spend check in createAction (computeNetSpend) once it
    // is known.
    if (output.satoshis === maxPossibleSatoshis) continue
    total += output.satoshis
    if (!Number.isSafeInteger(total)) throw new Error('BRC-177 output amount exceeds the safely supported range')
  }
  // Even an action funded entirely by caller-supplied inputs incurs a wallet
  // prefunding fee. Require a spending grant before that fee can be broadcast.
  return Math.max(1, total)
}

function validateBrc177CreateActionShape(args: object): void {
  const request = args as {
    outputs?: unknown[]
    options?: {
      noSend?: boolean
      sendWith?: unknown[]
      noSendChange?: unknown[]
      returnTXIDOnly?: boolean
    }
  }
  if (!Array.isArray(request.outputs) || request.outputs.length === 0) {
    throw new Error('BRC-177 protected actions require at least one output')
  }
  if (request.options?.noSend !== true) throw new Error('BRC-177 protected actions require noSend')
  if ((request.options.sendWith?.length ?? 0) > 0) {
    throw new Error('BRC-177 protected actions cannot use sendWith')
  }
  if ((request.options.noSendChange?.length ?? 0) > 0) {
    throw new Error('BRC-177 protected actions cannot supply noSendChange')
  }
  if (request.options.returnTXIDOnly === true) {
    throw new Error('BRC-177 protected actions cannot use returnTXIDOnly')
  }
}

// Security invariant: only the configured admin originator bypasses permission
// prompts. Admin-reserved protocols, baskets, and labels are rejected for all
// other originators; counterparty bypasses require an explicit configuration
// allowlist.

function deepEqual(object1: any, object2: any): boolean {
  if (object1 === null || object1 === undefined || object2 === null || object2 === undefined) {
    return object1 === object2
  }
  const keys1 = Object.keys(object1)
  const keys2 = Object.keys(object2)

  if (keys1.length !== keys2.length) {
    return false
  }

  for (const key of keys1) {
    const val1 = object1[key]
    const val2 = object2[key]
    const areObjects = isObject(val1) && isObject(val2)
    if ((areObjects && !deepEqual(val1, val2)) || (!areObjects && val1 !== val2)) {
      return false
    }
  }

  return true
}

function assertSpendRecord(value: unknown): void {
  if (!isPlainRecord(value)) throw new Error('Spends must be plain records.')
  const keys = Reflect.ownKeys(value)
  if (keys.length > 100_000) throw new Error('Too many spend properties.')
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (typeof key !== 'string' || isUnsafeRecordKey(key) || !descriptor || !('value' in descriptor))
      throw new Error('Spends must have ordinary data properties.')
  }
}

function isObject(object: any): boolean {
  return object != null && typeof object === 'object'
}

/** Line item type for spending authorization requests. */
export type LineItemType = 'input' | 'output' | 'fee'

/** Security level for DPACP protocol permissions. */
export type SecurityLevel = 0 | 1 | 2

/** The action a `signAction` hook call signs. */
export interface PermissionsModuleAction {
  reference: string
  /** The signable transaction as `createAction` returned it. */
  transaction: Transaction
  /** True when the signed transaction is not broadcast. */
  noSend: boolean
  /** The `createAction` arguments as the permission modules returned them, before metadata encryption. */
  createArgs?: CreateActionArgs
}

/** A wallet request routed to a BRC-98/99/111 permission module. */
export interface PermissionsModuleRequest {
  method: string
  args: object
  originator: string
  /** Set only for `signAction` hook calls. */
  action?: PermissionsModuleAction
}

/**
 * Invokes the underlying BRC-100 method with module-transformed arguments.
 * A semantic module can omit this call and return its own conforming result.
 */
export type PermissionsModuleNext = (args: object) => Promise<unknown>

/**
 * A permissions module handles request/response transformation for a specific P-protocol or P-basket scheme under BRC-98/99.
 * Modules are registered in the config mapped by their scheme ID.
 *
 * Modules that handled a `createAction` returning a signable transaction also receive that action's
 * `signAction` through `onRequest` and `onResponse`, with method `signAction` and the `action` being
 * signed. A module may add `spends`
 * for inputs it supplied.
 */
// BRC-205 attribute grammar: key = lower *( lower / DIGIT / "-" ); value = 1*( unreserved / pct-encoded ).
const BRC205_KEY = /^[a-z][a-z0-9-]*$/
const BRC205_VALUE = /^(?:[A-Za-z0-9._~-]|%[0-9A-F]{2})+$/
const BRC205_MAX_KEY_BYTES = 64
const BRC205_MAX_VALUE_BYTES = 256
const BRC205_MAX_ATTRIBUTES = 24
const BRC205_MAX_BYTES = 2048

/** UTF-16 code-unit order: locale-independent, so the advertised attribute order is stable everywhere. */
const compareCodeUnits = (a: string, b: string): number => Number(a > b) - Number(a < b)

/**
 * @deprecated `getVersion` no longer advertises BRC-205 attributes; it advertises BRC-263 flags
 * (see `withBrc263Flags` and `PermissionsModule.flags`). Kept for compatibility only.
 *
 * Appends the BRC-205 capability attributes of `modules` to a wallet version string:
 * `base; key=value; key2=value2;`, one space after every nonterminal semicolon, no spaces around
 * `=`, a trailing semicolon when attributes are present. Modules are visited by scheme id and
 * their keys in order, so the result is deterministic. Attributes the underlying string already
 * carries are kept and their keys are not repeated; an invalid key or value, or one that would
 * exceed BRC-205's limits, is left out. With nothing to add the string is returned unchanged.
 */
export function withBrc205Capabilities(version: string, modules: Readonly<Record<string, PermissionsModule>>): string {
  const separator = version.indexOf(';')
  const base = separator === -1 ? version : version.slice(0, separator)
  const attributes =
    separator === -1
      ? []
      : version
          .slice(separator + 1)
          .split(';')
          .map(attribute => attribute.trim())
          .filter(attribute => attribute !== '')
  const keys = new Set(attributes.map(attribute => attribute.split('=')[0]))
  let added = 0
  for (const scheme of Object.keys(modules).sort(compareCodeUnits)) {
    const capabilities = modules[scheme]?.capabilities ?? {}
    for (const key of Object.keys(capabilities).sort(compareCodeUnits)) {
      const value = capabilities[key]
      if (
        !BRC205_KEY.test(key) ||
        key.length > BRC205_MAX_KEY_BYTES ||
        typeof value !== 'string' ||
        !BRC205_VALUE.test(value) ||
        value.length > BRC205_MAX_VALUE_BYTES ||
        keys.has(key) ||
        attributes.length >= BRC205_MAX_ATTRIBUTES
      ) {
        continue
      }
      const attribute = `${key}=${value}`
      const candidate = `${base}; ${[...attributes, attribute].join('; ')};`
      if (candidate.length > BRC205_MAX_BYTES) continue
      keys.add(key)
      attributes.push(attribute)
      added++
    }
  }
  if (added === 0) return version
  return `${base}; ${attributes.join('; ')};`
}

// BRC-263: `vendor-major.minor.patch`, then an optional `~` and base64url capability flags.
const BRC263_VERSION = /^[a-z0-9]{1,12}-((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:~([A-Za-z0-9_-]+))?$/
const BRC263_MAX_SEMVER_BYTES = 8
const BRC263_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const BRC100_MIN_VERSION_BYTES = 7
const BRC100_MAX_VERSION_BYTES = 30

/**
 * The BRC-263 §5 registry: every assigned flag index, with the BRC-205 attribute it replaces. A
 * wallet must not set any other index (§4.3), so only these indexes are ever emitted. All of them
 * fit in the first flag character; `withBrc263Flags` encodes one character, so an index of 6 or
 * more needs a multi-character encoder there.
 */
const BRC263_REGISTRY: ReadonlyMap<number, readonly [key: string, value: string]> = new Map([
  [0, ['brc207-color', '4']],
  [1, ['brc207-color-attested', '1']],
  [2, ['brc175-offline', '2']],
  [3, ['brc177-nosend', '2']]
])

/** Whether legacy BRC-205 `capabilities` carry the attribute that registered flag `index` replaces. */
function carriesAttribute(capabilities: Readonly<Record<string, string>>, index: number): boolean {
  const attribute = BRC263_REGISTRY.get(index)
  return (
    attribute !== undefined && Object.hasOwn(capabilities, attribute[0]) && capabilities[attribute[0]] === attribute[1]
  )
}

/**
 * The registered BRC-263 flags one permission module advertises:
 * - `flags` only: those flags.
 * - `capabilities` only (a module written before `flags`): the flags whose BRC-205 attribute it
 *   carries, so an older module keeps its advertisement.
 * - both: the flags whose attribute `capabilities` also carries, so a host that empties the
 *   legacy field to suppress an advertisement suppresses the flag too.
 * An index outside the registry is left out. A field that is not an array or an object (for
 * example `null` from a JavaScript host) counts as absent, so `getVersion` never throws on it.
 */
function moduleFlags(module: PermissionsModule | undefined): number[] {
  const rawCapabilities: unknown = module?.capabilities
  const capabilities =
    typeof rawCapabilities === 'object' && rawCapabilities !== null
      ? (rawCapabilities as Readonly<Record<string, string>>)
      : undefined
  const rawFlags: unknown = module?.flags
  // A module without flags is a candidate for every registered flag; its capabilities decide.
  let declared: readonly unknown[] = []
  if (Array.isArray(rawFlags)) declared = rawFlags
  else if (capabilities !== undefined) declared = [...BRC263_REGISTRY.keys()]
  return declared.filter(
    (index): index is number =>
      typeof index === 'number' &&
      BRC263_REGISTRY.has(index) &&
      (capabilities === undefined || carriesAttribute(capabilities, index))
  )
}

/**
 * Sets the BRC-263 capability flags of `modules` in a wallet version string:
 * `vendor-major.minor.patch~flags`. Each registered flag (BRC-263 §5, indexes 0-3) is one bit; six
 * bits make one base64url character, least significant bit first. Registered flags the underlying
 * string already sets are kept; unregistered flags it sets are cleared (§4.3). The result is
 * always normalised: no trailing `A` characters, and no `~` when no flag is set (§4.4, §4.5). A
 * string outside BRC-100's 7-30 bytes, or one that is not in the BRC-263 format (a legacy string),
 * is returned unchanged. The result is at most the 21-byte base plus `~` and one character.
 */
export function withBrc263Flags(version: string, modules: Readonly<Record<string, PermissionsModule>>): string {
  if (version.length < BRC100_MIN_VERSION_BYTES || version.length > BRC100_MAX_VERSION_BYTES) return version
  const match = BRC263_VERSION.exec(version)
  if (match === null || match[1].length > BRC263_MAX_SEMVER_BYTES) return version
  const existing = match[2] ?? ''
  const base = existing === '' ? version : version.slice(0, version.length - existing.length - 1)
  let mask = 0
  for (const index of BRC263_REGISTRY.keys()) {
    const digit = BRC263_ALPHABET.indexOf(existing.charAt(Math.floor(index / 6)))
    if (digit > 0 && (digit >> (index % 6)) & 1) mask |= 1 << index
  }
  for (const module of Object.values(modules)) {
    for (const index of moduleFlags(module)) mask |= 1 << index
  }
  return mask === 0 ? base : `${base}~${BRC263_ALPHABET[mask]}`
}

export interface PermissionsModule {
  /**
   * BRC-263 capability flags the module advertises through `getVersion`, as indexes from the
   * BRC-263 §5 registry (currently 0-3). An unregistered index is left out. When the module also
   * sets the legacy `capabilities`, a flag is advertised only if `capabilities` carries the
   * BRC-205 attribute that the flag replaces, so a host that suppresses `capabilities` suppresses
   * the flag too.
   */
  flags?: readonly number[]

  /**
   * Legacy BRC-205 capability attributes. `getVersion` no longer appends them; new modules set
   * `flags`. A module without `flags` advertises the registered BRC-263 flag of each BRC-205
   * attribute it carries here (`brc207-color=4` is flag 0, `brc207-color-attested=1` is flag 1,
   * `brc175-offline=2` is flag 2, `brc177-nosend=2` is flag 3). A module with `flags` advertises a
   * flag only while this carries its attribute, so a host can suppress a flag by emptying this.
   * The deprecated `withBrc205Capabilities` also reads it.
   */
  capabilities?: Readonly<Record<string, string>>

  /**
   * Optionally owns the complete execution of a P-module request.
   *
   * This is the semantic-extension hook for schemes whose behavior cannot be
   * expressed by argument and response transformation alone. The handler may
   * call `next` once to invoke the underlying BRC-100 method, or return a result
   * directly. When present, `onRequest` and `onResponse` are not invoked for the
   * delegated request.
   */
  handleRequest?: (req: PermissionsModuleRequest, next: PermissionsModuleNext) => Promise<unknown>

  /**
   * Transforms the request before it's passed to the underlying wallet.
   * Can check and enforce permissions, throw errors, or modify any arguments as needed prior to invocation.
   *
   * @param req - The incoming request with method, args, and originator
   * @returns Transformed arguments that will be passed to the underlying wallet
   */
  onRequest: (req: PermissionsModuleRequest) => Promise<{
    args: object
    /** Synchronous, request-local cleanup for a rejected, unfunded createAction preparation only. */
    onFundingRejected?: () => void
  }>

  /**
   * Transforms the response from the underlying wallet before returning to caller.
   *
   * @param res - The response from the underlying wallet
   * @param context - Metadata about the original request (method, originator, and for `signAction` the action)
   * @returns Transformed response to return to the caller
   */
  onResponse: (
    res: any,
    context: {
      method: string
      originator: string
      action?: PermissionsModuleAction
    }
  ) => Promise<any>
}

/**
 * Describes a group of permissions that can be requested together.
 * This structure is based on BRC-73.
 */
export interface GroupedPermissions {
  description?: string
  spendingAuthorization?: {
    amount: number
    description: string
  }
  protocolPermissions?: Array<{
    protocolID: WalletProtocol
    counterparty?: string
    description: string
  }>
  basketAccess?: Array<{
    basket: string
    description: string
  }>
  certificateAccess?: Array<{
    type: string
    fields: string[]
    verifierPublicKey: string
    description: string
  }>
}

/**
 * The object passed to the UI when a grouped permission is requested.
 */
export interface GroupedPermissionRequest {
  originator: string
  requestID: string
  permissions: GroupedPermissions
}

/**
 * Signature for functions that handle a grouped permission request event.
 */
export type GroupedPermissionEventHandler = (request: GroupedPermissionRequest) => void | Promise<void>

export interface CounterpartyPermissions {
  description?: string
  protocols: Array<{
    protocolName: string
    protocolID?: WalletProtocol
    description?: string
  }>
}

export interface CounterpartyPermissionRequest {
  originator: string
  requestID: string
  counterparty: PubKeyHex
  counterpartyLabel?: string
  permissions: CounterpartyPermissions
}

export type CounterpartyPermissionEventHandler = (request: CounterpartyPermissionRequest) => void | Promise<void>

/**
 * Describes a single requested permission that the user must either grant or deny.
 *
 * Four categories of permission are supported, each with a unique protocol:
 *  1) protocol - "DPACP" (Domain Protocol Access Control Protocol)
 *  2) basket   - "DBAP"  (Domain Basket Access Protocol)
 *  3) certificate - "DCAP" (Domain Certificate Access Protocol)
 *  4) spending - "DSAP"  (Domain Spending Authorization Protocol)
 *
 * This model underpins "requests" made to the user for permission, which the user can
 * either grant or deny. The manager can then create on-chain tokens (PushDrop outputs)
 * if permission is granted. Denying requests cause the underlying operation to throw,
 * and no token is created. An "ephemeral" grant is also possible, denoting a one-time
 * authorization without an associated persistent on-chain token.
 */
export interface PermissionRequest {
  type: 'protocol' | 'basket' | 'certificate' | 'spending'
  originator: string // The domain or FQDN of the requesting application
  displayOriginator?: string // Optional raw/original originator string for UI purposes
  /**
   * Prompt-coalescing context shown to the wallet UI.
   * Protocol checks use {@link ProtocolPermissionUsageType}.
   * `revealCounterpartyKeyLinkage` sends `counterpartyLinkageRevelation` and
   * `revealSpecificKeyLinkage` sends `specificLinkageRevelation`.
   * `ensureProtocolPermission` still accepts the legacy `linkageRevelation` usage.
   */
  usageType?: string
  moduleDetails?: { scheme: string; operation: string; point: string; keyID: string }
  actionLabel?: { label: string; operation: 'apply' | 'list' }
  privileged?: boolean // For "protocol" or "certificate" usage, indicating privileged key usage
  protocolID?: WalletProtocol // For type='protocol': BRC-43 style (securityLevel, protocolName)
  counterparty?: string // For type='protocol': e.g. target public key or "self"/"anyone"

  basket?: string // For type='basket': the basket name being requested

  certificate?: {
    // For type='certificate': details about the cert usage
    verifier: string
    certType: string
    fields: string[]
  }

  spending?: {
    // For type='spending': details about the requested spend
    satoshis: number
    lineItems?: Array<{
      type: LineItemType
      description: string
      satoshis: number
    }>
  }

  reason?: string // Human-readable explanation for requesting permission
  renewal?: boolean // Whether this request is for renewing an expired token
  previousToken?: PermissionToken // If renewing an expired permission, reference to the old token
  /**
   * Stored action this spending check is authorizing. Pass it to
   * `querySpentSince` to omit that one action. A bare `querySpentSince` still
   * counts it.
   */
  actionReference?: string
}

/**
 * Signature for functions that handle a permission request event, e.g. "Please ask the user to allow basket X".
 */
export type PermissionEventHandler = (request: PermissionRequest & { requestID: string }) => void | Promise<void>

/**
 * Data structure representing an on-chain permission token.
 * It is typically stored as a single unspent PushDrop output in a special "internal" admin basket belonging to
 * the user, held in their underlying wallet.
 *
 * It can represent any of the four permission categories by having the relevant fields:
 *  - DPACP: originator, privileged, protocol, securityLevel, counterparty
 *  - DBAP:  originator, basketName
 *  - DCAP:  originator, privileged, verifier, certType, certFields
 *  - DSAP:  originator, authorizedAmount
 */
export interface PermissionToken {
  /** The transaction ID where this token resides. */
  txid: string

  /** The current transaction encapsulating the token. */
  tx: number[]

  /** The output index within that transaction. */
  outputIndex: number

  /** The exact script hex for the locking script. */
  outputScript: string

  /** The amount of satoshis assigned to the permission output (often 1). */
  satoshis: number

  /** The originator domain or FQDN that is allowed to use this permission. */
  originator: string

  /**
   * The raw, unnormalized originator string captured at the time the permission
   * token was created. This is preserved so we can continue to recognize legacy
   * permissions that were stored with different casing or explicit default ports.
   */
  rawOriginator?: string

  /** The expiration time for this token in UNIX epoch seconds. (0 or omitted for spending authorizations, which are indefinite) */
  expiry: number

  /** Whether this token grants privileged usage (for protocol or certificate). */
  privileged?: boolean

  /** The protocol name, if this is a DPACP token. */
  protocol?: string

  /** The security level (0,1,2) for DPACP. */
  securityLevel?: SecurityLevel

  /** The counterparty, for DPACP. */
  counterparty?: string

  /** The name of a basket, if this is a DBAP token. */
  basketName?: string

  /** The certificate type, if this is a DCAP token. */
  certType?: string

  /** The certificate fields that this token covers, if DCAP token. */
  certFields?: string[]

  /** The "verifier" public key string, if DCAP. */
  verifier?: string

  /** For DSAP, the maximum authorized spending for the month. */
  authorizedAmount?: number
}

/**
 * A map from each permission type to a special "admin basket" name used for storing
 * the tokens. The tokens themselves are unspent transaction outputs (UTXOs) with a
 * specialized PushDrop script that references the originator, expiry, etc.
 */
const BASKET_MAP = {
  protocol: 'admin protocol-permission',
  basket: 'admin basket-access',
  certificate: 'admin certificate-access',
  spending: 'admin spending-authorization'
}

/**
 * Preserves the confidentiality of transaction descriptions, input/output descriptions and
 * custom instructions from lower storage layers. Always used with `keyID="1"` and `counterparty="self"`.
 */
const METADATA_ENCRYPTION_PROTOCOL: [2, 'admin metadata encryption'] = [2, 'admin metadata encryption']

/**
 * Encrypts metadata through `wallet` as a permissions manager with `encryptWalletMetadata` does.
 * Permission modules use this for metadata they store through the underlying wallet directly.
 */
export async function encryptMetadata(
  wallet: WalletInterface,
  plaintext: string,
  originator?: string
): Promise<Base64String> {
  const { ciphertext } = await wallet.encrypt(
    {
      plaintext: toArray(plaintext, 'utf8'),
      protocolID: METADATA_ENCRYPTION_PROTOCOL,
      keyID: '1'
    },
    originator
  )
  return toBase64(ciphertext)
}

/**
 * Decrypts metadata that a permissions manager with `encryptWalletMetadata` stored through `wallet`.
 * A value that does not decrypt, such as metadata stored without encryption, is returned unchanged.
 * Permission modules use this to read metadata from their own baskets through the underlying wallet.
 */
export async function maybeDecryptMetadata(
  wallet: WalletInterface,
  ciphertext: Base64String,
  originator?: string
): Promise<string> {
  try {
    const { plaintext } = await wallet.decrypt(
      {
        ciphertext: toArray(ciphertext, 'base64'),
        protocolID: METADATA_ENCRYPTION_PROTOCOL,
        keyID: '1'
      },
      originator
    )
    return toUTF8(plaintext)
  } catch {
    // Decryption failed (e.g. wrong key, unencrypted legacy value) — return original string unchanged
    return ciphertext
  }
}

/**
 * The set of callbacks that external code can bind to, e.g. to display UI prompts or logs
 * when a permission is requested.
 */
export interface WalletPermissionsManagerCallbacks {
  onProtocolPermissionRequested?: PermissionEventHandler[]
  onBasketAccessRequested?: PermissionEventHandler[]
  onCertificateAccessRequested?: PermissionEventHandler[]
  onSpendingAuthorizationRequested?: PermissionEventHandler[]
  onGroupedPermissionRequested?: GroupedPermissionEventHandler[]
  onCounterpartyPermissionRequested?: CounterpartyPermissionEventHandler[]
}

/**
 * Usage accepted by {@link WalletPermissionsManager.ensureProtocolPermission}.
 *
 * `linkageRevelation` is the legacy combined key-linkage usage and consults only
 * `seekPermissionsForKeyLinkageRevelation`. The two reveal methods send
 * `counterpartyLinkageRevelation` or `specificLinkageRevelation` so each can
 * follow its own flag.
 */
export type ProtocolPermissionUsageType =
  | 'signing'
  | 'encrypting'
  | 'hmac'
  | 'publicKey'
  | 'identityKey'
  | 'linkageRevelation'
  | 'counterpartyLinkageRevelation'
  | 'specificLinkageRevelation'
  | 'generic'

export interface GrantOptions {
  /** Local wallet host only. Review one durable token action. Never fall back to a session or split a charge. */
  review?: PermissionActionReview
  requestID: string
  /** UNIX epoch seconds. A standing spending authorization supports only zero (indefinite). */
  expiry?: number
  /** Grant local access without attempting a token transaction. */
  sessionDurationMs?: number
  /** Explicitly allow a temporary grant if a single new token batch cannot be funded. */
  unfundedSessionDurationMs?: number
}

export interface PermissionGrantOutcome {
  persistence: 'once' | 'session' | 'token'
  reason?: 'unfunded'
  /** Actual selected scope. Token bytes and key material are never included. */
  grants: Array<{ request: PermissionRequest; expiresAt: number }>
}

type PromptRequest =
  | PermissionRequest
  | (Omit<GroupedPermissionRequest, 'requestID'> & { displayOriginator?: string })
  | (Omit<CounterpartyPermissionRequest, 'requestID'> & { displayOriginator?: string })

type BasketUsage = 'insertion' | 'removal' | 'listing'

function requestedBasketUsage(request?: PermissionRequest): BasketUsage {
  if (request?.type === 'basket' && (request.usageType === 'listing' || request.usageType === 'removal'))
    return request.usageType
  return 'insertion'
}

type GrantItem = { request: PermissionRequest; expiry: number; amount?: number }
type RenewalItem = GrantItem & { oldToken: PermissionToken }
type IndividualGrant = GrantOptions & { ephemeral?: boolean; amount?: number }
type GroupGrant = GrantOptions & { granted: Partial<GroupedPermissions> }
type CounterpartyGrant = GrantOptions & { granted: Partial<CounterpartyPermissions> }

/**
 * Configuration object for the WalletPermissionsManager. If a given option is `false`,
 * the manager will skip or alter certain permission checks or behaviors.
 *
 * By default, all of these are `true` unless specified otherwise. This is the most secure configuration.
 * The two specific key-linkage flags are the exception: when they are omitted they
 * follow `seekPermissionsForKeyLinkageRevelation` rather than forcing their own default.
 */
export interface PermissionsManagerConfig {
  /** Always prompt separately for a spend, without reading or writing a standing allowance. */
  spendingAuthorizationMode?: 'token' | 'alwaysPrompt'
  /** Trusted host decision after reserved-name and exemption checks, before consulting any saved grant. */
  permissionPolicy?: (
    request: PermissionRequest & { seekPermission: boolean }
  ) => 'allow' | 'deny' | 'continue' | Promise<'allow' | 'deny' | 'continue'>
  /**
   * Optional provider-neutral permission timing. Originators, permission-token
   * contents, manifests, descriptions, labels, and transaction data are never
   * emitted by the generic instrumentation.
   */
  telemetry?: TelemetryConfig

  /**
   * A map of P-basket/protocol permission scheme modules.
   *
   * Keys are scheme IDs (e.g., "btms"), values are PermissionsModule instances.
   *
   * Each module handles basket/protocol names of the form: `p <schemeID> <rest...>`
   *
   * The WalletPermissionManager detects P-prefix baskets/protocols and delegates
   * request/response transformation to the corresponding module.
   *
   * If no module exists for a given schemeID, the wallet will reject access.
   */
  permissionModules?: Record<string, PermissionsModule>

  /**
   * For `createSignature` and `verifySignature`,
   * require a "protocol usage" permission check?
   */
  seekProtocolPermissionsForSigning?: boolean

  /**
   * For methods that perform encryption (encrypt/decrypt), require
   * a "protocol usage" permission check?
   */
  seekProtocolPermissionsForEncrypting?: boolean

  /**
   * For methods that perform HMAC creation or verification (createHmac, verifyHmac),
   * require a "protocol usage" permission check?
   */
  seekProtocolPermissionsForHMAC?: boolean

  /**
   * Legacy combined default for key-linkage revelation permission.
   *
   * When `true` (the default), both `revealCounterpartyKeyLinkage` and
   * `revealSpecificKeyLinkage` require permission unless the matching flag
   * below is explicitly `false`. When `false`, both skip permission unless the
   * matching flag below is explicitly `true`.
   *
   * Counterparty linkage reveals the root ECDH shared secret with a
   * counterparty. Every BRC-2 symmetric encryption key and HMAC for that pair,
   * for any protocol and any key ID, is computable from that secret. Specific
   * linkage reveals only one per-invoice HMAC. Set the two flags below when
   * those risks should be gated separately. Existing configs that set only
   * this flag keep their current behavior.
   */
  seekPermissionsForKeyLinkageRevelation?: boolean

  /**
   * Whether `revealCounterpartyKeyLinkage` requires permission.
   *
   * When this is omitted, the call follows
   * `seekPermissionsForKeyLinkageRevelation`. Counterparty linkage reveals the
   * root ECDH shared secret for that counterparty.
   */
  seekPermissionsForCounterpartyKeyLinkageRevelation?: boolean

  /**
   * Whether `revealSpecificKeyLinkage` requires permission.
   *
   * When this is omitted, the call follows
   * `seekPermissionsForKeyLinkageRevelation`. Specific linkage reveals one
   * per-invoice HMAC, not the root shared secret. The reserved-protocol guard
   * on that call is unchanged.
   */
  seekPermissionsForSpecificKeyLinkageRevelation?: boolean

  /**
   * For revealing any user public key (getPublicKey) **other** than the identity key,
   * should we require permission?
   */
  seekPermissionsForPublicKeyRevelation?: boolean

  /**
   * If getPublicKey is requested with `identityKey=true`, do we require permission?
   */
  seekPermissionsForIdentityKeyRevelation?: boolean

  /**
   * If discoverByIdentityKey / discoverByAttributes are called, do we require permission
   * for "identity resolution" usage? This covers both locally authoritative contact results and
   * third-party certificate-overlay results; permission does not change either source's trust
   * semantics.
   */
  seekPermissionsForIdentityResolution?: boolean

  /**
   * When we do internalizeAction with `basket insertion`, or include outputs in baskets
   * with `createAction, do we ask for basket permission?
   */
  seekBasketInsertionPermissions?: boolean

  /**
   * When relinquishOutput is called, do we ask for basket permission?
   */
  seekBasketRemovalPermissions?: boolean

  /**
   * When listOutputs is called, do we ask for basket permission?
   */
  seekBasketListingPermissions?: boolean

  /** Opt in to distinct label apply/list grants. Legacy broad tokens remain valid. */
  differentiateActionLabelOperations?: boolean
  /** Prefer a complete explicit manifest group over inferred per-peer grouping. */
  preferAppPermissionGroups?: boolean
  seekPermissionWhenApplyingActionLabels?: boolean

  /**
   * When listActions is called with labels, do we ask for "label usage" permission?
   */
  seekPermissionWhenListingActionsByLabel?: boolean

  /**
   * If proving a certificate (proveCertificate) or revealing certificate fields,
   * do we require a "certificate access" permission?
   */
  seekCertificateDisclosurePermissions?: boolean

  /**
   * If acquiring a certificate (acquireCertificate), do we require a permission check?
   */
  seekCertificateAcquisitionPermissions?: boolean

  /**
   * If relinquishing a certificate (relinquishCertificate), do we require a permission check?
   */
  seekCertificateRelinquishmentPermissions?: boolean

  /**
   * If listing a user's certificates (listCertificates), do we require a permission check?
   */
  seekCertificateListingPermissions?: boolean

  /**
   * Should transaction descriptions, input descriptions, and output descriptions be encrypted
   * when before they are passed to the underlying wallet, and transparently decrypted when retrieved?
   */
  encryptWalletMetadata?: boolean

  /**
   * If the originator tries to spend wallet funds (netSpent > 0 in createAction),
   * do we seek spending authorization?
   */
  seekSpendingPermissions?: boolean

  /**
   * If true, triggers a grouped permission request flow based on the originator's `manifest.json`.
   */
  seekGroupedPermission?: boolean

  /**
   * If false, permissions are checked without regard for whether we are in
   * privileged mode. Privileged status is ignored with respect to whether
   * permissions are granted. Internally, they are always sought and checked
   * with privileged=false, regardless of the actual value.
   */
  differentiatePrivilegedOperations?: boolean

  /**
   * An allowlist mapping counterparty identity public keys (hex)
   * to protocol names that are automatically permitted
   * without prompting the user.
   */
  whitelistedCounterparties?: { [counterparty: PubKeyHex]: string[] }
}

/**
 * @class WalletPermissionsManager
 *
 * Wraps an underlying BRC-100 `Wallet` implementation with permissions management capabilities.
 * The manager intercepts calls from external applications (identified by originators), checks if the request is allowed,
 * and if not, orchestrates user permission flows. It creates or renews on-chain tokens in special
 * admin baskets to track these authorizations. Finally, it proxies the actual call to the underlying wallet.
 *
 * ### Key Responsibilities:
 *  - **Permission Checking**: Before standard wallet operations (e.g. `encrypt`),
 *    the manager checks if a valid permission token exists. If not, it attempts to request permission from the user.
 *  - **On-Chain Tokens**: When permission is granted, the manager stores it as an unspent "PushDrop" output.
 *    This can be spent later to revoke or renew the permission.
 *  - **Callbacks**: The manager triggers user-defined callbacks on permission requests (to show a UI prompt),
 *    on grants/denials, and on internal processes.
 *
 * ### Implementation Notes:
 *  - The manager follows the BRC-100 `createAction` + `signAction` pattern for building or spending these tokens.
 *  - Token revocation or renewal uses standard BRC-100 flows: we build a transaction that consumes
 *    the old token UTXO and outputs a new one (or none, if fully revoked).
 */
/**
 * Signing changes the txid, so change outpoints the signable createAction
 * result named (by the unsigned txid) are moved onto the signed transaction.
 * Signing never reorders outputs, so each vout stays the same.
 */
function noSendChangeOnSignedTransaction(
  noSendChange: string[] | undefined,
  signedTxid: string | undefined
): string[] | undefined {
  if (noSendChange === undefined || signedTxid === undefined) return noSendChange
  return noSendChange.map(outpoint => `${signedTxid}.${outpoint.slice(outpoint.lastIndexOf('.') + 1)}`)
}

/**
 * The form in which the layers below the manager read a protocol, basket or
 * label name: the key deriver and the SDK identifier validation both trim and
 * lowercase it. Every reserved-name decision uses this form, so that a case or
 * whitespace variant of a reserved name cannot pass as an ordinary name.
 */
function canonicalReservedName(name: string): string {
  // A non-string (a String object, for example) has no canonical form here, but
  // the lower layers can still coerce it to a reserved name. Refuse it.
  if (typeof name !== 'string') throw new TypeError('A protocol, basket or label name must be a string.')
  return name.trim().toLowerCase()
}

/** Whether a protocol, basket or label name belongs to a permission module (`p <scheme> ...`). */
function isPermissionModuleName(name: string | undefined): boolean {
  return name != null && canonicalReservedName(name).startsWith('p ')
}

/** Modules match their own names exactly, so they receive the canonical spelling. */
function canonicalizeModuleLabels<T extends string[] | undefined>(labels: T): T {
  if (labels == null) return labels
  return labels.map(label => (isPermissionModuleName(label) ? canonicalReservedName(label) : label)) as T
}

/** Replaces the module-owned name in single-name wallet arguments by its canonical spelling. */
function withCanonicalModuleName(args: object, canonicalName: string): object {
  const named = args as { basket?: unknown; protocolID?: unknown }
  if (typeof named.basket === 'string' && isPermissionModuleName(named.basket)) {
    return { ...args, basket: canonicalName }
  }
  if (Array.isArray(named.protocolID) && isPermissionModuleName(named.protocolID[1])) {
    return { ...args, protocolID: [named.protocolID[0], canonicalName] }
  }
  return args
}

function canonicalizeCreateActionModuleNames(args: CreateActionArgs): void {
  if (args.labels != null) args.labels = canonicalizeModuleLabels(args.labels)
  for (const output of args.outputs ?? []) {
    if (isPermissionModuleName(output.basket)) output.basket = canonicalReservedName(output.basket!)
  }
}

function canonicalizeInternalizeActionModuleNames(args: InternalizeActionArgs): void {
  if (args.labels != null) args.labels = canonicalizeModuleLabels(args.labels)
  for (const outIndex in args.outputs) {
    const remittance = args.outputs[outIndex].insertionRemittance
    if (remittance != null && isPermissionModuleName(remittance.basket)) {
      remittance.basket = canonicalReservedName(remittance.basket)
    }
  }
}

export class WalletPermissionsManager implements WalletInterface {
  /** A reference to the BRC-100 wallet instance. */
  private readonly underlying: WalletInterface

  /** The "admin" domain or FQDN that is implicitly allowed to do everything. */
  private readonly adminOriginator: string

  /**
   * Event callbacks that external code can subscribe to, e.g. to show a UI prompt
   * or log events. Each event can have multiple handlers.
   */
  private readonly callbacks: WalletPermissionsManagerCallbacks = {
    onProtocolPermissionRequested: [],
    onBasketAccessRequested: [],
    onCertificateAccessRequested: [],
    onSpendingAuthorizationRequested: [],
    onGroupedPermissionRequested: [],
    onCounterpartyPermissionRequested: []
  }

  /**
   * We queue parallel requests for the same resource so that only one
   * user prompt is created for a single resource. If multiple calls come
   * in at once for the same "protocol:domain:privileged:counterparty" etc.,
   * they get merged.
   *
   * Only the operation key is reusable. The UI must return the exact ID of
   * its prompt, even if a replacement is open for the same operation.
   */
  private static promptSequence = 0
  private readonly activePromptIDs = new Map<string, string>()
  private readonly activeRequests: Map<
    string,
    {
      key: string
      request: PromptRequest
      pending: Array<{
        resolve: (val: any) => void
        reject: (err: any) => void
      }>
    }
  > = new Map()

  private readonly uncertainSubmissionErrors = new WeakSet<object>()
  private readonly unfundedPreparations = new WeakSet<object>()
  private readonly applyingGrants = new WeakSet<object>()
  // Host review callbacks can read the current permission. Do not make those reads await their own decision.
  private readonly reviewingScopes = new Set<string>()
  /** Managers using the same signer share one standing limit per normalized site. */
  private static readonly spendingGrants = new WeakMap<WalletInterface, Set<string>>()
  // Legacy grants can overlap each other. Only exclude a simultaneous reviewed write to the same scope.
  private readonly unreviewedMints = new Map<string, number>()
  private readonly submittingGrants = new WeakSet<object>()
  private readonly submittingReferences = new Set<string>()
  private readonly signingReferences = new Set<string>()
  private readonly abortingReferences = new Set<string>()
  private readonly sessionPermissions = new Map<string, { request: PermissionRequest; expiresAt: number }>()

  private readonly permissionCache: Map<string, { expiry: number; cachedAt: number; source?: string }> = new Map()
  private readonly recentGrants: Map<string, number> = new Map()

  /** Originator binding for partial actions issued through this manager. */
  private readonly pendingActionOriginators: Map<string, string> = new Map()
  /** Exact authorized transaction template for each pending action. */
  private readonly pendingActionTemplates: Map<string, Transaction> = new Map()
  /** References that failed authorization and could not be conclusively aborted. */
  private readonly blockedActionReferences: Set<string> = new Set()
  /** Pending references whose action was created with `noSend`. */
  private readonly pendingNoSendReferences: Set<string> = new Set()
  /** Snapshot of input limits, separate from the mutable arguments visible to modules. */
  private readonly pendingSpendLimits = new Map<string, ReadonlyMap<string, number>>()
  /** P-modules that handled each pending action's createAction, in request order. */
  private readonly pendingActionModules: Map<string, PermissionsModule[]> = new Map()
  /** The createAction arguments those P-modules returned, for their signAction hooks. */
  private readonly pendingActionCreateArgs: Map<string, CreateActionArgs> = new Map()
  /**
   * Originator binding for signed no-send actions, keyed by lowercase txid.
   * Signing drops the pending reference, so without this a non-admin caller
   * could not release the action it created.
   */
  private readonly noSendActions: Map<string, { originator: string; references: Set<string> }> = new Map()
  /** Reference a caller signed a no-send action under, to that action's txid key. */
  private readonly noSendActionReferences: Map<string, string> = new Map()
  private permissionTokenLockingKeyPromise?: Promise<string>

  /**
   * Token mints currently being written on-chain, keyed by permission cache
   * key. A granted permission is only cached once its token finishes minting
   * (network seconds); ensures arriving in that window await the in-flight
   * mint instead of re-prompting the user for a permission they just granted.
   * Stored promises never reject.
   */
  private readonly mintsInFlight: Map<string, Promise<void>> = new Map()

  /**
   * Monotonic nonce used to keep spending prompts one-to-one with the wallet
   * operations they authorize. Unlike capability permissions, spending
   * requests must never share a pending approval merely because their amounts
   * happen to match.
   */
  private spendingRequestSequence = 0

  private readonly manifestCache: Map<
    string,
    {
      groupPermissions: GroupedPermissions | null
      counterpartyPermissions: CounterpartyPermissions | null
      fetchedAt: number
    }
  > = new Map()

  private readonly manifestFetchInProgress: Map<
    string,
    Promise<{ groupPermissions: GroupedPermissions | null; counterpartyPermissions: CounterpartyPermissions | null }>
  > = new Map()

  private static readonly MANIFEST_CACHE_TTL_MS = 5 * 60 * 1000
  private static readonly MANIFEST_MAX_BYTES = 256 * 1024
  private static readonly MANIFEST_TIMEOUT_MS = 10_000

  private readonly groupedPermissionFlowTail: Map<string, Promise<void>> = new Map()

  private readonly pactEstablishedCache: Map<string, number> = new Map()

  /**
   * Parsed BEEF bundles keyed by the raw BEEF array of a `listOutputs`
   * result, so token scans parse each bundle once instead of once per output.
   * `null` records a bundle that failed to parse. WeakMap-keyed so entries
   * are released with their results.
   */
  private readonly parsedBeefCache = new WeakMap<number[] | Uint8Array, Beef | null>()

  /** Counts token-field decrypts so long scans can periodically yield. */
  private tokenFieldDecryptCount = 0

  /** How long a cached permission remains valid (5 minutes). */
  private static readonly CACHE_TTL_MS = 5 * 60 * 1000
  /** Window during which freshly granted permissions are auto-allowed (except spending). */
  private static readonly RECENT_GRANT_COVER_MS = 15 * 1000

  /**
   * Configuration that determines whether to skip or apply various checks and encryption.
   */
  private readonly config: PermissionsManagerConfig
  private readonly telemetry: Telemetry

  /**
   * Constructs a new Permissions Manager instance.
   *
   * @param underlyingWallet           The underlying BRC-100 wallet, where requests are forwarded after permission is granted
   * @param adminOriginator            The domain or FQDN that is automatically allowed everything
   * @param config                     A set of boolean flags controlling how strictly permissions are enforced
   */
  constructor(underlyingWallet: WalletInterface, adminOriginator: string, config: PermissionsManagerConfig = {}) {
    this.underlying = underlyingWallet
    this.adminOriginator = this.normalizeOriginator(adminOriginator) || adminOriginator
    this.telemetry = new Telemetry(config.telemetry)
    registerUMPActionReceiptReader(this, async (operationId, originator) => {
      if (this.normalizeOriginator(originator) !== this.adminOriginator)
        throw new Error('Only the wallet administrator can recover a UMP action.')
      return await readUMPActionReceipt(this.underlying, operationId, this.adminOriginator)
    })

    // Default all config options to true unless specified.
    // The two key-linkage flags stay unset so each inherits
    // seekPermissionsForKeyLinkageRevelation, which itself defaults to true.
    this.config = {
      seekProtocolPermissionsForSigning: true,
      seekProtocolPermissionsForEncrypting: true,
      seekProtocolPermissionsForHMAC: true,
      seekPermissionsForKeyLinkageRevelation: true,
      seekPermissionsForPublicKeyRevelation: true,
      seekPermissionsForIdentityKeyRevelation: true,
      seekPermissionsForIdentityResolution: true,
      seekBasketInsertionPermissions: true,
      seekBasketRemovalPermissions: true,
      seekBasketListingPermissions: true,
      seekPermissionWhenApplyingActionLabels: true,
      seekPermissionWhenListingActionsByLabel: true,
      seekCertificateDisclosurePermissions: true,
      seekCertificateAcquisitionPermissions: true,
      seekCertificateRelinquishmentPermissions: true,
      seekCertificateListingPermissions: true,
      encryptWalletMetadata: true,
      seekSpendingPermissions: true,
      seekGroupedPermission: true,
      differentiatePrivilegedOperations: true,
      whitelistedCounterparties: {},
      ...config,
      permissionModules: {
        ...config.permissionModules,
        // BRC-177 is a built-in reserved BRC-111 module in every Toolbox wallet.
        nosend: {
          // BRC-263 flag 3: BRC-177 revision 2, including batches and `never`.
          flags: [3],
          onRequest: async req => {
            // Signing an action this module already authorized at createAction needs nothing further.
            if (req.method === 'signAction') return { args: req.args }
            const labels = (req.args as { labels?: string[] }).labels
            parseBrc177NoSendExpiryLabels(labels)
            if (req.method !== 'createAction' && req.method !== 'listActions') {
              throw new Error('BRC-177 noSend expiry labels are only valid for createAction and listActions')
            }
            if (req.method === 'createAction') validateBrc177CreateActionShape(req.args)
            // Prefunding has a real miner fee, so authorize use of this
            // module before the underlying wallet can broadcast it. This is
            // deliberately separate from the later amount-specific spend
            // authorization for the protected transaction.
            await this.ensureLabelAccess({
              originator: req.originator,
              label: 'BRC-177 noSend expiry',
              reason: req.method,
              usageType: req.method === 'createAction' ? 'apply' : 'list',
              // CreateActionArgs has no seekPermission; ListActionsArgs does.
              seekPermission: req.method === 'listActions' ? (req.args as ListActionsArgs).seekPermission : undefined
            })
            if (req.method === 'createAction') {
              await this.ensureSpendingAuthorization({
                originator: req.originator,
                satoshis: brc177PreflightSatoshis(req.args),
                reason: 'BRC-177 protected action prefunding'
              })
            }
            return { args: req.args }
          },
          onResponse: res => promiseFromSync(() => res)
        }
      }
    }
  }

  /* ---------------------------------------------------------------------
   *  HELPER METHODS FOR P-MODULE DELEGATION
   * --------------------------------------------------------------------- */

  /**
   * Delegates a wallet method call to a P-module if the basket or protocol name uses a P-scheme.
   * Handles the full request/response transformation flow.
   *
   * @param basketOrProtocolName - The basket or protocol name to check for p-module delegation
   * @param method - The wallet method name being called
   * @param args - The original args passed to the method
   * @param originator - The originator of the request
   * @param underlyingCall - Callback that executes the underlying wallet method with transformed args
   * @returns The transformed response, or null if not a P-basket/protocol (caller should continue normal flow)
   */
  private async delegateToPModuleIfNeeded<T>(
    basketOrProtocolName: string,
    method: string,
    args: object,
    originator: string,
    underlyingCall: (transformedArgs: object, originator: string) => Promise<T>
  ): Promise<T | null> {
    // Check if this is a P-protocol/basket
    if (!isPermissionModuleName(basketOrProtocolName)) {
      return null // If not, caller should continue normal flow
    }

    const canonicalName = canonicalReservedName(basketOrProtocolName)
    const schemeID = canonicalName.split(' ')[1]
    args = withCanonicalModuleName(args, canonicalName)
    const module = this.config.permissionModules?.[schemeID]

    if (module == null) {
      throw new Error(`Unsupported P-module scheme: p ${schemeID}`)
    }

    const request = { method, args, originator }
    if (module.handleRequest != null) {
      let nextCalled = false
      return (await module.handleRequest(request, transformedArgs =>
        awaitFromSync(() => {
          if (nextCalled) {
            throw new Error(`P-module p ${schemeID} called its underlying wallet operation more than once`)
          }
          nextCalled = true
          return underlyingCall(transformedArgs, originator)
        })
      )) as T
    }

    // Transform request with module
    const transformedReq = await module.onRequest(request)

    // Call underlying method with transformed request
    const results = await underlyingCall(transformedReq.args, originator)

    // Transform response with module
    return await module.onResponse(results, {
      method,
      originator
    })
  }

  /**
   * Adds a permission module for the given schemeID if needed, throwing if unsupported.
   */
  private addPModuleByScheme(
    schemeID: string,
    kind: 'label' | 'basket',
    pModulesByScheme: Map<string, PermissionsModule>
  ): void {
    if (pModulesByScheme.has(schemeID)) return
    const module = this.config.permissionModules?.[schemeID]
    if (module == null) {
      throw new Error(`Unsupported P-${kind} scheme: p ${schemeID}`)
    }
    pModulesByScheme.set(schemeID, module)
  }

  /**
   * Splits labels into P and non-P lists, registering any P-modules encountered.
   *
   * P-labels follow BRC-111 format: `p <moduleId> <payload>`
   * - Must start with "p " (lowercase p + space) after the wallet trims and lowercases the label;
   *   a case or whitespace variant is the same label, and modules receive the canonical spelling
   * - Module ID must be at least 1 character with no spaces
   * - Single space separates module ID from payload
   * - Payload must be at least 1 character
   *
   * @example Valid: "p btms token123", "p invoicing invoice 2026-02-02"
   * @example Invalid: "p btms" (no payload), "p btms " (empty payload), "p  data" (empty moduleId)
   *
   * @param labels - Array of label strings to process
   * @param pModulesByScheme - Map to populate with discovered p-modules
   * @returns Array of non-P labels for normal permission checks
   * @throws Error if p-label format is invalid or module is unsupported
   */
  private splitLabelsByPermissionModule(
    labels: string[] | undefined,
    pModulesByScheme: Map<string, PermissionsModule>
  ): string[] {
    const nonPLabels: string[] = []
    if (labels == null) return nonPLabels

    for (const rawLabel of labels) {
      if (isPermissionModuleName(rawLabel)) {
        const label = canonicalReservedName(rawLabel)
        // Remove "p " prefix to get "moduleId payload"
        const remainder = label.slice(2)

        // Find the space that separates moduleId from payload
        const separatorIndex = remainder.indexOf(' ')

        // Validate: must have a space (separatorIndex > 0) and payload after it
        // separatorIndex <= 0 means no space found or moduleId is empty
        // separatorIndex === remainder.length - 1 means space is last char (no payload)
        if (separatorIndex <= 0 || separatorIndex === remainder.length - 1) {
          throw new Error(`Invalid P-label format: ${label}`)
        }

        // Reject double spaces after moduleId (payload can't start with space)
        if (remainder[separatorIndex + 1] === ' ') {
          throw new Error(`Invalid P-label format: ${label}`)
        }

        // Extract moduleId (substring before first space)
        const schemeID = remainder.slice(0, separatorIndex)

        // Register the module (throws if unsupported)
        this.addPModuleByScheme(schemeID, 'label', pModulesByScheme)
      } else {
        // Regular label - add to list for normal permission checks
        nonPLabels.push(rawLabel)
      }
    }

    return nonPLabels
  }

  /**
   * Decrypts custom instructions in listOutputs results if encryption is configured.
   */
  private async decryptListOutputsMetadata(results: ListOutputsResult): Promise<ListOutputsResult> {
    if (results.outputs) {
      for (const output of results.outputs) {
        if (output.customInstructions) {
          output.customInstructions = await this.maybeDecryptMetadata(output.customInstructions)
        }
      }
    }
    return results
  }

  /**
   * Decrypts metadata in listActions results if encryption is configured.
   */
  private async decryptListActionsMetadata(results: ListActionsResult): Promise<ListActionsResult> {
    if (results.actions) {
      for (const action of results.actions) {
        await this.decryptSingleActionMetadata(action)
      }
    }
    return results
  }

  private async decryptSingleActionMetadata(action: ListActionsResult['actions'][number]): Promise<void> {
    if (action.description) {
      action.description = await this.maybeDecryptMetadata(action.description)
    }
    if (action.inputs != null) {
      for (const input of action.inputs) {
        if (input.inputDescription) {
          input.inputDescription = await this.maybeDecryptMetadata(input.inputDescription)
        }
      }
    }
    if (action.outputs != null) {
      for (const output of action.outputs) {
        await this.decryptActionOutputMetadata(output)
      }
    }
  }

  private async decryptActionOutputMetadata(
    output: NonNullable<ListActionsResult['actions'][number]['outputs']>[number]
  ): Promise<void> {
    if (output.outputDescription) {
      output.outputDescription = await this.maybeDecryptMetadata(output.outputDescription)
    }
    if (output.customInstructions) {
      output.customInstructions = await this.maybeDecryptMetadata(output.customInstructions)
    }
  }

  /* ---------------------------------------------------------------------
   *  1) PUBLIC API FOR REGISTERING CALLBACKS (UI PROMPTS, LOGGING, ETC.)
   * --------------------------------------------------------------------- */

  /**
   * Binds a callback function to a named event, such as `onProtocolPermissionRequested`.
   *
   * @param eventName The name of the event to listen to
   * @param handler   A function that handles the event
   * @returns         A numeric ID you can use to unbind later
   */
  public bindCallback<Event extends keyof WalletPermissionsManagerCallbacks>(
    eventName: Event,
    handler: NonNullable<WalletPermissionsManagerCallbacks[Event]>[number]
  ): number
  // Retain the existing broad signature for callers with dynamic events or
  // explicitly supplied legacy handler unions. Runtime dispatch is unchanged.
  public bindCallback(
    eventName: keyof WalletPermissionsManagerCallbacks,
    handler: PermissionEventHandler | GroupedPermissionEventHandler | CounterpartyPermissionEventHandler
  ): number
  public bindCallback(
    eventName: keyof WalletPermissionsManagerCallbacks,
    handler: PermissionEventHandler | GroupedPermissionEventHandler | CounterpartyPermissionEventHandler
  ): number {
    const arr = this.callbacks[eventName]! as any[]
    arr.push(handler)
    return arr.length - 1
  }

  /**
   * Unbinds a previously registered callback by either its numeric ID (returned by `bindCallback`)
   * or by exact function reference.
   *
   * @param eventName  The event name, e.g. "onProtocolPermissionRequested"
   * @param reference  Either the numeric ID or the function reference
   * @returns          True if successfully unbound, false otherwise
   */
  public unbindCallback(eventName: keyof WalletPermissionsManagerCallbacks, reference: number | Function): boolean {
    if (this.callbacks[eventName] == null) return false
    const arr = this.callbacks[eventName] as any[]
    if (typeof reference === 'number') {
      if (arr[reference]) {
        arr[reference] = null
        return true
      }
      return false
    } else {
      const index = arr.indexOf(reference)
      if (index !== -1) {
        arr[index] = null
        return true
      }
      return false
    }
  }

  /**
   * Internally triggers a named event, calling all subscribed listeners.
   * Each callback is awaited in turn (though errors are swallowed so that
   * one failing callback doesn't prevent the others).
   *
   * @param eventName The event name
   * @param param     The parameter object passed to all listeners
   */
  private async callEvent(eventName: keyof WalletPermissionsManagerCallbacks, param: any): Promise<void> {
    const arr = this.callbacks[eventName] || []
    for (const [callbackIndex, cb] of arr.entries()) {
      if (typeof cb === 'function') {
        try {
          if (this.telemetry.enabled && typeof param === 'object' && param != null) {
            await this.telemetry.withSpan(
              'wallet.permission.callback',
              {
                component: 'wallet-permissions',
                carrier: param,
                attributes: {
                  'permission.callback': eventName,
                  'permission.callback_index': callbackIndex
                }
              },
              () => awaitFromSync(() => cb(param))
            )
          } else {
            await cb(param)
          }
        } catch {
          // Intentionally swallow errors from user-provided callbacks to prevent
          // a misbehaving callback from disrupting the event dispatch loop.
        }
      }
    }
  }

  /* ---------------------------------------------------------------------
   *  2) PERMISSION (GRANT / DENY) METHODS
   * --------------------------------------------------------------------- */

  private async allowByPolicy(request: PermissionRequest, seekPermission: boolean): Promise<boolean> {
    if (!this.config.permissionPolicy) return false
    const decision = await this.config.permissionPolicy({
      ...request,
      protocolID: request.protocolID && [...request.protocolID],
      certificate: request.certificate && { ...request.certificate, fields: [...request.certificate.fields] },
      seekPermission
    })
    if (decision === 'continue') return false
    if (decision === 'allow')
      return request.type !== 'spending' || this.config.spendingAuthorizationMode !== 'alwaysPrompt'
    throw Object.assign(new Error('Permission denied.'), { code: 'ERR_PERMISSION_DENIED' })
  }

  private async grantPersistentPermission(
    request: PermissionRequest,
    expiry: number,
    amount?: number,
    requestID?: string
  ): Promise<void> {
    const key = this.buildRequestKey(request)

    // Several first-contact prompts for the same permission can stack up
    // before any token exists (e.g. one per usage type). Granting them all
    // should yield ONE token: if an identical non-renewal grant just minted
    // (or is minting), don't mint a duplicate. Spending grants instead
    // revalidate the previously observed limit under the wallet's site lock.
    let skipDuplicateMint =
      !request.renewal &&
      request.type !== 'spending' &&
      (this.isPermissionCached(key) || this.isRecentlyGranted(key) || this.mintsInFlight.has(key))

    if (skipDuplicateMint) {
      const inFlight = this.mintsInFlight.get(key)
      if (inFlight != null) {
        await inFlight
        // The awaited mint may have failed; only skip if it landed.
        skipDuplicateMint = this.isPermissionCached(key) || this.isRecentlyGranted(key)
      }
    }

    if (!skipDuplicateMint) {
      const mint = request.renewal
        ? this.renewPermissionOnChain(request.previousToken!, request, expiry, amount)
        : this.createPermissionOnChain(request, expiry, amount)
      // Publish the in-flight mint so concurrent ensures for the same
      // permission wait for it instead of re-prompting (stored promise
      // never rejects; failures still propagate to this caller below).
      this.mintsInFlight.set(
        key,
        mint.then(
          () => {},
          () => {}
        )
      )
      try {
        await mint
      } finally {
        this.mintsInFlight.delete(key)
      }
    }

    if (requestID !== undefined && !this.activeRequests.has(requestID)) return
    if (request.type !== 'spending') this.cachePermission(key, expiry)
    this.markRecentGrant(request)
  }

  /**
   * Grants a previously requested permission. A standing spending approval
   * checks the saved limit and waits for persistence before releasing the
   * caller. Ordinary non-spending grants retain their early release behavior.
   *
   * @param params      requestID to identify which request is granted, plus optional expiry
   *                    or `ephemeral` usage, etc.
   */
  public async grantPermission(params: IndividualGrant): Promise<void> {
    const matching = this.pendingGrant(params.requestID)
    if (
      params.review !== undefined ||
      params.sessionDurationMs !== undefined ||
      params.unfundedSessionDurationMs !== undefined
    ) {
      // Existing callers can correct an invalid lifetime on the open dialog.
      if (params.review === undefined) this.validateGrantLifetime(params)
      await this.grantPermissionWithOutcome(params)
      return
    }
    // A stale spending approval must fail before the application is released.
    if (!('type' in matching.request)) throw new Error('Expected an individual permission request.')
    const request = matching.request
    if (request.type === 'spending' || this.reviewingScopes.has(this.grantScopeKey(request))) {
      await this.grantPermissionWithOutcome(params)
      return
    }
    const once = this.isOneTime(request, params)
    if (!once) this.beginGrantSubmission(params.requestID, matching)
    this.settleActiveGrant(params.requestID, matching, 'resolve', true)
    if (!once)
      await this.withUnreviewedMint([request], () =>
        this.grantPersistentPermission(request, params.expiry || 0, params.amount)
      )
  }

  private isOneTime(request: PermissionRequest, params: IndividualGrant): boolean {
    return (
      params.ephemeral === true ||
      (request.type === 'spending' && this.config.spendingAuthorizationMode === 'alwaysPrompt')
    )
  }

  /** Check the exact ID returned to this manager's host. IDs are not portable across wallet sessions. */
  public isPermissionRequestActive(requestID: string): boolean {
    return this.activeRequests.has(requestID)
  }

  /** Reject just this prompt and its waiters. Never reinterpret an in-flight submission as a cancellation. */
  public cancelPermissionRequest(requestID: string): boolean {
    const prompt = this.activeRequests.get(requestID)
    if (!prompt || this.submittingGrants.has(prompt)) return false
    this.endPrompt(requestID)
    return true
  }

  private assertActiveGrant(requestID: string, matching: object) {
    const prompt = this.activeRequests.get(requestID)
    if (!prompt || prompt !== matching) throw new Error('Permission session ended.')
    return prompt
  }

  /** Claim the exact prompt before committing a temporary grant or submitting a save. */
  private beginGrantSubmission(requestID: string, matching: object) {
    const prompt = this.assertActiveGrant(requestID, matching)
    this.submittingGrants.add(prompt)
    return prompt
  }

  private dismissiblePrompt(requestID: string) {
    const prompt = this.activeRequests.get(requestID)
    if (!prompt) throw new Error('Request ID not found.')
    if (this.submittingGrants.has(prompt)) throw new Error('Permission submission is already in progress.')
    return prompt
  }

  private pendingGrant(requestID: string) {
    const matching = this.activeRequests.get(requestID)
    if (matching == null) throw new Error('Request ID not found.')
    if (this.applyingGrants.has(matching)) throw new Error('Permission decision is already in progress.')
    return matching
  }

  private validateSpendingExpiry(expiry: number | undefined): void {
    if (expiry !== undefined && expiry !== 0)
      throw new Error('A standing spending authorization does not support expiry.')
  }

  private validateGrantLifetime(params: IndividualGrant): void {
    const { sessionDurationMs, unfundedSessionDurationMs, review } = params
    if (review !== undefined) {
      if (!review || typeof review.confirm !== 'function' || typeof review.beforeSubmit !== 'function')
        throw new Error('Invalid permission review.')
      if (params.ephemeral || sessionDurationMs !== undefined || unfundedSessionDurationMs !== undefined)
        throw new Error('A reviewed token grant cannot become a session grant.')
      const expiry = params.expiry ?? 0
      if (!Number.isSafeInteger(expiry) || expiry < 0 || this.isTokenExpired(expiry))
        throw new Error('Invalid reviewed permission expiry.')
    }
    if (sessionDurationMs !== undefined) {
      if (params.ephemeral || params.expiry !== undefined || unfundedSessionDurationMs !== undefined)
        throw new Error('Choose one permission lifetime.')
      this.validateSessionDuration(sessionDurationMs)
    }
    if (unfundedSessionDurationMs !== undefined) {
      if (params.ephemeral) throw new Error('Choose one permission lifetime.')
      this.validateSessionDuration(unfundedSessionDurationMs)
    }
  }

  private async reviewIndividualGrant(
    params: IndividualGrant,
    item: GrantItem,
    matching: object
  ): Promise<PermissionGrantOutcome> {
    const { request, amount } = item
    const previous = request.previousToken
    if (request.renewal && !previous) throw new Error('Missing prior permission token.')
    if (request.type === 'spending') {
      if (this.isOneTime(request, params)) throw new Error('Standing spending authorizations are disabled.')
      if (amount === undefined || !Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_MONEY_SATOSHIS)
        throw new Error('Review an explicit monthly spending limit.')
      const spent = await this.queryOriginatorSpend(previous ?? request, request.actionReference)
      const total = spent + validateSatoshis(request.spending?.satoshis, 'requested payment')
      if (!Number.isSafeInteger(total) || amount < total)
        throw new Error('The spending limit cannot cover this payment.')
    }
    return previous
      ? await this.applyGroup(params, [], [{ ...item, oldToken: previous }], matching)
      : await this.applyGroup(params, [item], [], matching)
  }

  /** Settle the host and the waiting application only after the grant outcome is known. */
  public async grantPermissionWithOutcome(params: IndividualGrant): Promise<PermissionGrantOutcome> {
    const matching = this.pendingGrant(params.requestID)
    this.applyingGrants.add(matching)
    try {
      this.validateGrantLifetime(params)
      if (!('type' in matching.request)) throw new Error('Expected an individual permission request.')
      params = { ...params }
      const request = matching.request
      if (request.type === 'spending' && params.sessionDurationMs !== undefined)
        throw new Error('Spending requires an explicit spending grant.')
      const once = this.isOneTime(request, params)
      if (request.type === 'spending' && !once) this.validateSpendingExpiry(params.expiry)
      const expiry = once ? 0 : (params.expiry ?? 0)
      const items = [{ request, expiry, amount: params.amount }]
      let outcome: PermissionGrantOutcome
      if (params.review) {
        outcome = await this.reviewIndividualGrant(params, items[0], matching)
      } else if (once) {
        outcome = this.grantOutcome('once', items)
      } else {
        outcome = await this.applyGrant(params, items, matching, () =>
          this.grantPersistentPermission(request, expiry, params.amount, params.requestID)
        )
      }
      this.settleActiveGrant(params.requestID, matching, 'resolve', true)
      return outcome
    } catch (error) {
      this.settleActiveGrant(params.requestID, matching, 'reject', error)
      throw error
    }
  }

  /**
   * Denies a previously requested permission.
   * This method rejects all pending promise calls waiting on that request
   *
   * @param requestID    requestID identifying which request to deny
   */
  public denyPermission(requestID: string): Promise<void> {
    return promiseFromSync(() => {
      // 1) Identify the matching requests
      const matching = this.dismissiblePrompt(requestID)

      // 2) Reject all matching requests, deleting the entry
      // Denials carry the canonical machine-readable code so applications can
      // distinguish user denial from other failures (matches denyActiveRequest).
      const err: Error & { code?: string } = new Error('Permission denied.')
      err.code = 'ERR_PERMISSION_DENIED'
      for (const x of matching.pending) {
        x.reject(err)
      }
      this.removePrompt(requestID)
    })
  }

  /**
   * Grants a previously requested grouped permission.
   * @param params.requestID The ID of the request being granted.
   * @param params.granted A subset of the originally requested permissions that the user has granted.
   * @param params.expiry An optional expiry time (in seconds) for the new permission tokens.
   */
  public async grantGroupedPermission(params: GroupGrant): Promise<void> {
    await this.grantGroupedPermissionWithOutcome(params)
  }

  public async grantGroupedPermissionWithOutcome(params: GroupGrant): Promise<PermissionGrantOutcome> {
    const matching = this.pendingGrant(params.requestID)
    this.applyingGrants.add(matching)
    try {
      this.validateGrantLifetime(params)
      if (!('permissions' in matching.request) || 'counterparty' in matching.request)
        throw new Error('Expected a grouped permission request.')
      const originalRequest = matching.request
      const { originator, permissions: requestedPermissions, displayOriginator } = originalRequest
      const originLookupValues = this.buildOriginatorLookupValues(displayOriginator, originator)

      // Detach the selected scopes before awaiting token lookups.
      const selected = params.granted
      params = {
        ...params,
        granted: {
          protocolPermissions: selected.protocolPermissions?.map(p => ({ ...p, protocolID: [...p.protocolID] })),
          basketAccess: selected.basketAccess?.map(b => ({ ...b })),
          certificateAccess: selected.certificateAccess?.map(c => ({ ...c, fields: [...c.fields] })),
          spendingAuthorization: selected.spendingAuthorization && { ...selected.spendingAuthorization }
        }
      }
      this.validateGrantedPermissionsSubset(params.granted, requestedPermissions)

      this.validateGroupedLifetime(params)
      const expiry = params.expiry || 0 // default: never expires

      const toCreate: GrantItem[] = []
      const toRenew: RenewalItem[] = []

      if (params.granted.spendingAuthorization != null) {
        toCreate.push({
          request: {
            type: 'spending',
            originator,
            spending: { satoshis: params.granted.spendingAuthorization.amount },
            reason: params.granted.spendingAuthorization.description
          },
          expiry: 0,
          amount: params.granted.spendingAuthorization.amount
        })
      }

      const grantedProtocols = params.granted.protocolPermissions || []
      const protocolTokens = await this.mapWithConcurrency(grantedProtocols, 8, async p => {
        const counterparty = (p.protocolID?.[0] ?? 0) === 1 ? '' : p.counterparty || 'self'
        const token =
          params.sessionDurationMs !== undefined
            ? undefined
            : await this.findProtocolToken(originator, false, p.protocolID, counterparty, true, originLookupValues)
        return { p, token, counterparty }
      })

      for (const { p, token, counterparty } of protocolTokens) {
        const request: PermissionRequest = {
          type: 'protocol',
          originator,
          privileged: false,
          protocolID: p.protocolID,
          counterparty,
          reason: p.description
        }
        if (token == null) {
          toCreate.push({ request, expiry })
        } else {
          toRenew.push({ oldToken: token, request, expiry })
        }
      }

      await this.addGroupedDataGrants(params, originator, originLookupValues, toCreate, toRenew)

      const outcome = await this.applyGroup(params, toCreate, toRenew, matching)
      this.settleActiveGrant(params.requestID, matching, 'resolve', true)
      return outcome
    } catch (error) {
      this.settleActiveGrant(params.requestID, matching, 'reject', error)
      throw error
    }
  }

  private async addGroupedDataGrants(
    params: GroupGrant,
    originator: string,
    originLookupValues: string[],
    toCreate: GrantItem[],
    toRenew: RenewalItem[]
  ): Promise<void> {
    const expiry = params.expiry || 0
    for (const b of params.granted.basketAccess || []) {
      const item: GrantItem = {
        request: { type: 'basket', originator, basket: b.basket, reason: b.description },
        expiry
      }
      const oldToken = params.review && (await this.findBasketToken(originator, b.basket, true, originLookupValues))
      if (oldToken) toRenew.push({ ...item, oldToken })
      else toCreate.push(item)
    }

    for (const c of params.granted.certificateAccess || []) {
      const item: GrantItem = {
        request: {
          type: 'certificate',
          originator,
          privileged: false,
          certificate: {
            verifier: c.verifierPublicKey,
            certType: c.type,
            fields: c.fields
          },
          reason: c.description
        },
        expiry
      }
      const oldToken =
        params.review &&
        (await this.findCertificateToken(
          originator,
          false,
          c.verifierPublicKey,
          c.type,
          c.fields,
          true,
          originLookupValues
        ))
      // A broader live token can satisfy a lookup but should never be spent to issue a narrower grant.
      if (
        oldToken &&
        !this.isTokenExpired(oldToken.expiry) &&
        oldToken.certFields?.some(field => !c.fields.includes(field))
      )
        throw new Error('A broader certificate permission is already active.')
      if (oldToken) toRenew.push({ ...item, oldToken })
      else toCreate.push(item)
    }
  }

  private validateGroupedLifetime(params: GroupGrant): void {
    if (params.review && params.granted.spendingAuthorization) throw new Error('Review spending separately.')
    if (params.granted.spendingAuthorization) this.validateSpendingExpiry(params.expiry)
    if (params.granted.spendingAuthorization && this.config.spendingAuthorizationMode === 'alwaysPrompt') {
      throw new Error('Standing spending authorizations are disabled.')
    }
    if (params.sessionDurationMs === undefined && params.unfundedSessionDurationMs === undefined) return
    if (params.granted.spendingAuthorization != null) throw new Error('Spending requires an explicit spending grant.')
    if (params.granted.protocolPermissions?.some(p => p.protocolID[0] === 2 && !p.counterparty)) {
      throw new Error('Level-2 session grants require an explicit counterparty.')
    }
  }

  private async applyGroup(
    params: GrantOptions,
    toCreate: GrantItem[],
    toRenew: RenewalItem[],
    matching: object
  ): Promise<PermissionGrantOutcome> {
    // No fallback after a partial mint, no split charges and no implicit retries.
    if (params.unfundedSessionDurationMs !== undefined) {
      if (toRenew.length !== 0 || toCreate.length === 0 || toCreate.length > 25)
        throw new Error('Expected one batch of new permissions.')
    }
    const items = [...toCreate, ...toRenew]
    if (!params.review)
      return await this.applyGrant(params, items, matching, () =>
        this.persistPermissionGrant(toCreate, toRenew, params.requestID)
      )
    const keys = this.reviewScopeKeys(items, toRenew)
    const active = () => this.activeRequests.get(params.requestID) === matching
    const current = () => {
      if (this.isTokenExpired(params.expiry ?? 0)) throw new Error('Reviewed permission expired before submission.')
      return active()
    }
    const review = params.review
    const confirm = review.confirm.bind(review)
    const beforeSubmit = review.beforeSubmit.bind(review)
    const guarded: PermissionActionReview = {
      label: review.label,
      confirm: async cost => current() && (await confirm(cost)) === true && current(),
      beforeSubmit: async cost => {
        if (!current() || (await beforeSubmit(cost)) !== true || !current()) return false
        this.beginGrantSubmission(params.requestID, matching)
        return true
      }
    }
    for (const key of keys) this.reviewingScopes.add(key)
    try {
      return await this.applyGrant(params, items, matching, async () => {
        await this.persistReviewedGrant(items, toRenew, guarded)
        if (!active()) return
        for (const { request, expiry } of items) this.markRecentGrant(request, expiry)
      })
    } finally {
      for (const key of keys) this.reviewingScopes.delete(key)
    }
  }

  private grantScopeKey(request: PermissionRequest): string {
    return request.type === 'spending' ? `spend:${request.originator}:limit` : this.buildRequestKey(request)
  }

  private async withSpendingGrant(
    items: GrantItem[],
    save: () => Promise<PermissionGrantOutcome>
  ): Promise<PermissionGrantOutcome> {
    // An individual or manifest grant can include at most one spending limit.
    const request = items.find(item => item.request.type === 'spending')?.request
    if (!request) return await save()
    const site = this.normalizeOriginator(request.originator)
    const grants = WalletPermissionsManager.spendingGrants
    const sites = grants.get(this.underlying) ?? new Set<string>()
    // Do not queue behind a host confirmation that may itself await this prompt.
    if (sites.has(site))
      throw new Error('A spending limit change is in progress. Refresh before making another change.')
    sites.add(site)
    grants.set(this.underlying, sites)
    try {
      // Read after any history or group lookups and keep the site reserved
      // through submission. A first approval expects no existing token.
      const previous = request.previousToken
      const saved = await this.findSpendingToken(site, this.buildOriginatorLookupValues(previous?.rawOriginator, site))
      if (saved?.txid !== previous?.txid || saved?.outputIndex !== previous?.outputIndex)
        throw new Error('The spending limit changed. Refresh before making another change.')
      return await save()
    } finally {
      sites.delete(site)
      if (sites.size === 0) grants.delete(this.underlying)
    }
  }

  private async withUnreviewedMint(requests: PermissionRequest[], persist: () => Promise<void>): Promise<void> {
    const keys = requests.filter(request => request.type !== 'spending').map(request => this.grantScopeKey(request))
    if (keys.some(key => this.reviewingScopes.has(key))) throw new Error('Permission review already in progress.')
    for (const key of keys) this.unreviewedMints.set(key, (this.unreviewedMints.get(key) ?? 0) + 1)
    try {
      await persist()
    } finally {
      for (const key of keys) {
        const remaining = this.unreviewedMints.get(key)! - 1
        if (remaining === 0) this.unreviewedMints.delete(key)
        else this.unreviewedMints.set(key, remaining)
      }
    }
  }

  private reviewScopeKeys(items: GrantItem[], toRenew: RenewalItem[]): string[] {
    if (items.length === 0 || items.length > 25 || toRenew.length > 15)
      throw new Error('Review one batch of up to 25 permissions and 15 existing tokens.')
    const keys = items.map(({ request }) => this.grantScopeKey(request))
    if (
      new Set(keys).size !== keys.length ||
      keys.some(key => this.reviewingScopes.has(key) || this.unreviewedMints.has(key))
    )
      throw new Error('Duplicate permission or grant already in progress.')
    if (
      items.some(({ request }) => request.type !== 'spending' && this.isRecentlyGranted(this.buildRequestKey(request)))
    )
      throw new Error('Permission was already granted. Refresh before making another change.')
    // Spending is reserved across managers by withSpendingGrant for every save path.
    return keys.filter((_, index) => items[index].request.type !== 'spending')
  }

  private async applyGrant(
    params: GrantOptions,
    items: GrantItem[],
    matching: object,
    persist: () => Promise<void>
  ): Promise<PermissionGrantOutcome> {
    if (params.sessionDurationMs !== undefined)
      return this.commitSessionGrant(params.requestID, matching, items, params.sessionDurationMs)
    return await this.withSpendingGrant(items, () => this.saveGrant(params, items, matching, persist))
  }

  private commitSessionGrant(
    requestID: string,
    matching: object,
    items: GrantItem[],
    duration: number,
    reason?: 'unfunded'
  ): PermissionGrantOutcome {
    // No await between claiming the prompt, installing the grants and releasing the app.
    const prompt = this.beginGrantSubmission(requestID, matching)
    const outcome = this.keepGrantForSession(items, duration, reason)
    this.settleActiveGrant(requestID, prompt, 'resolve', true)
    return outcome
  }

  private async saveGrant(
    params: GrantOptions,
    items: GrantItem[],
    matching: object,
    persist: () => Promise<void>
  ): Promise<PermissionGrantOutcome> {
    this.assertActiveGrant(params.requestID, matching)
    try {
      if (params.review) await persist()
      else
        await this.withUnreviewedMint(
          items.map(item => item.request),
          () => {
            this.beginGrantSubmission(params.requestID, matching)
            return persist()
          }
        )
    } catch (error) {
      if (
        params.unfundedSessionDurationMs === undefined ||
        !isUnfundedMint(error) ||
        this.uncertainSubmissionErrors.has(error) ||
        !this.unfundedPreparations.delete(error) ||
        items.some(({ request }) => request.type === 'spending' || request.privileged || request.renewal)
      )
        throw error
      return this.commitSessionGrant(params.requestID, matching, items, params.unfundedSessionDurationMs, 'unfunded')
    }
    // Ending the app session rejects its waiters, but cannot undo a submitted save.
    // Report the result to the host without changing a replacement session.
    if (this.activeRequests.get(params.requestID) !== matching) return this.grantOutcome('token', items)
    const saved = new Set(items.map(({ request }) => this.buildRequestKey(request)))
    for (const [key, grant] of this.sessionPermissions) {
      if (saved.has(this.buildRequestKey(grant.request))) this.sessionPermissions.delete(key)
    }
    return this.grantOutcome('token', items)
  }

  private grantOutcome(persistence: 'once' | 'token', items: GrantItem[]): PermissionGrantOutcome {
    return {
      persistence,
      grants: items.map(({ request, expiry, amount }) => {
        const scope = this.copySessionRequest(request)
        if (request.spending)
          scope.spending = {
            satoshis: persistence === 'once' ? request.spending.satoshis : (amount ?? request.spending.satoshis)
          }
        return { request: scope, expiresAt: expiry * 1000 }
      })
    }
  }

  /** Validates that every granted entry was part of the original request. */
  private validateGrantedPermissionsSubset(granted: Partial<GroupedPermissions>, requested: GroupedPermissions): void {
    if (granted.spendingAuthorization != null && requested.spendingAuthorization == null) {
      throw new Error('Granted spending authorization was not part of the original request.')
    }
    if (granted.protocolPermissions?.some(g => requested.protocolPermissions?.find(r => deepEqual(r, g)) == null)) {
      throw new Error('Granted protocol permissions are not a subset of the original request.')
    }
    if (granted.basketAccess?.some(g => requested.basketAccess?.find(r => deepEqual(r, g)) == null)) {
      throw new Error('Granted basket access permissions are not a subset of the original request.')
    }
    if (granted.certificateAccess?.some(g => requested.certificateAccess?.find(r => deepEqual(r, g)) == null)) {
      throw new Error('Granted certificate access permissions are not a subset of the original request.')
    }
  }

  private denyActiveRequest(requestID: string): void {
    const matching = this.dismissiblePrompt(requestID)
    const err = new Error('The user has denied the request for permission.')
    ;(err as any).code = 'ERR_PERMISSION_DENIED'
    for (const p of matching.pending) {
      p.reject(err)
    }
    this.removePrompt(requestID)
  }

  private settleActiveGrant(
    requestID: string,
    matching: { pending: Array<{ resolve: (value: any) => void; reject: (error: any) => void }> },
    method: 'resolve' | 'reject',
    value: any
  ): void {
    if (this.activeRequests.get(requestID) !== matching) return
    this.removePrompt(requestID)
    for (const pending of matching.pending) pending[method](value)
  }

  private async persistReviewedGrant(
    items: GrantItem[],
    renewals: RenewalItem[],
    review: PermissionActionReview
  ): Promise<void> {
    const tokens = renewals.map(({ oldToken }) => oldToken)
    await this.verifyPermissionInputs(tokens)
    const built = await this.mapWithConcurrency(items, 8, c =>
      this.buildPermissionOutput(c.request, c.expiry, c.amount)
    )
    await this.completePermissionTokenAction(
      {
        description: `Grant ${built.length} permissions`,
        ...this.renewalInputs(tokens),
        outputs: built.map(b => b.output),
        options: { acceptDelayedBroadcast: true, randomizeOutputs: false }
      },
      tokens,
      review
    )
  }

  private async persistPermissionGrant(
    toCreate: GrantItem[],
    toRenew: RenewalItem[],
    requestID: string
  ): Promise<void> {
    const created = await this.createPermissionTokensBestEffort(toCreate, true)
    const renewed = await this.renewPermissionTokensBestEffort(toRenew, true)
    if (!this.activeRequests.has(requestID)) return
    for (const request of [...created, ...renewed]) this.markRecentGrant(request)
  }

  /** Denies a previously requested grouped permission. */
  public denyGroupedPermission(requestID: string): Promise<void> {
    return promiseFromSync(() => {
      this.denyActiveRequest(requestID)
    })
  }

  public dismissGroupedPermission(requestID: string): Promise<void> {
    return promiseFromSync(() => {
      const matching = this.dismissiblePrompt(requestID)
      for (const p of matching.pending) {
        p.resolve(true)
      }
      this.removePrompt(requestID)
    })
  }

  public async grantCounterpartyPermission(params: CounterpartyGrant): Promise<void> {
    await this.grantCounterpartyPermissionWithOutcome(params)
  }

  public async grantCounterpartyPermissionWithOutcome(params: CounterpartyGrant): Promise<PermissionGrantOutcome> {
    const matching = this.pendingGrant(params.requestID)
    this.applyingGrants.add(matching)
    try {
      this.validateGrantLifetime(params)
      if (!('counterparty' in matching.request) || !('permissions' in matching.request))
        throw new Error('Expected a counterparty permission request.')
      const originalRequest = matching.request
      const { originator, counterparty, permissions: requestedPermissions, displayOriginator } = originalRequest
      const originLookupValues = this.buildOriginatorLookupValues(displayOriginator, originator)

      const getProtoName = (p: any): string | undefined => {
        if (!p) return undefined
        if (typeof p.protocolName === 'string') return p.protocolName
        if (Array.isArray(p.protocolID) && typeof p.protocolID[1] === 'string') return p.protocolID[1]
        return undefined
      }

      if (
        params.granted.protocols?.some(g => {
          const gName = getProtoName(g)
          if (!gName) return true
          return !requestedPermissions.protocols.some(r => r.protocolName === gName)
        })
      ) {
        throw new Error('Granted protocol permissions are not a subset of the original request.')
      }

      const expiry = params.expiry || 0

      const toCreate: Array<{ request: PermissionRequest; expiry: number; amount?: number }> = []
      const toRenew: Array<{ oldToken: PermissionToken; request: PermissionRequest; expiry: number; amount?: number }> =
        []

      params = { ...params }
      const grantedProtocols = (params.granted.protocols || []).map(p => ({
        protocolName: getProtoName(p),
        description: p.description
      }))
      const protocolTokens = await this.mapWithConcurrency(grantedProtocols, 8, async p => {
        const protocolName = getProtoName(p)
        if (!protocolName) {
          throw new Error('Invalid counterparty permission protocol entry: missing protocolName/protocolID.')
        }
        const protocolID: WalletProtocol = [2, protocolName]
        const token =
          params.sessionDurationMs !== undefined
            ? undefined
            : await this.findProtocolToken(originator, false, protocolID, counterparty, true, originLookupValues)
        return { p, token, protocolID }
      })

      for (const { p, token, protocolID } of protocolTokens) {
        const request: PermissionRequest = {
          type: 'protocol',
          originator,
          privileged: false,
          protocolID,
          counterparty,
          reason: p.description
        }
        if (token == null) {
          toCreate.push({ request, expiry })
        } else {
          toRenew.push({ oldToken: token, request, expiry })
        }
      }

      const outcome = await this.applyGroup(params, toCreate, toRenew, matching)
      this.settleActiveGrant(params.requestID, matching, 'resolve', true)
      return outcome
    } catch (error) {
      this.settleActiveGrant(params.requestID, matching, 'reject', error)
      throw error
    }
  }

  public denyCounterpartyPermission(requestID: string): Promise<void> {
    return promiseFromSync(() => {
      this.denyActiveRequest(requestID)
    })
  }

  /* ---------------------------------------------------------------------
   *  3) THE "ENSURE" METHODS: CHECK IF PERMISSION EXISTS, OTHERWISE PROMPT
   * --------------------------------------------------------------------- */

  /** Checks a bounded app declaration without granting it. Trusted hosts use this
   * to keep optional feature sessions separate from legacy per-payload approval. */
  public async hasDeclaredProtocolPermission(params: {
    originator: string
    protocolID: WalletProtocol
    counterparty: string
  }): Promise<boolean> {
    const { normalized } = this.prepareOriginator(params.originator)
    const group = await this.fetchManifestGroupPermissions(normalized)
    return (
      group != null &&
      this.isRequestIncludedInGroupPermissions(
        {
          type: 'protocol',
          originator: normalized,
          privileged: false,
          protocolID: params.protocolID,
          counterparty: params.protocolID[0] === 1 ? '' : params.counterparty
        },
        group
      )
    )
  }

  /**
   * Ensures the originator has protocol usage permission.
   * If no valid (unexpired) permission token is found, triggers a permission request flow.
   */
  public async ensureProtocolPermission({
    originator,
    privileged,
    protocolID,
    counterparty,
    reason,
    seekPermission = true,
    usageType,
    moduleDetails
  }: {
    originator: string
    privileged: boolean
    protocolID: WalletProtocol
    counterparty: string
    reason?: string
    seekPermission?: boolean
    usageType: ProtocolPermissionUsageType
    moduleDetails?: NonNullable<PermissionRequest['moduleDetails']>
  }): Promise<boolean> {
    const { normalized: normalizedOriginator, lookupValues } = this.prepareOriginator(originator)
    originator = normalizedOriginator
    // 1) adminOriginator can do anything
    if (this.isAdminOriginator(originator)) return true

    // 2) If security level=0, we consider it “open” usage
    const [level, protoName] = protocolID
    if (level === 0) return true
    if (level === 1) counterparty = ''

    // 3) If protocol is admin-reserved, block
    if (this.isAdminProtocol(protocolID)) {
      throw new Error(`Protocol “${protoName}” is admin-only.`)
    }

    // Allow the configured exceptions.
    if (this.isProtocolUsageTypeExempted(usageType)) return true
    if (!this.config.differentiatePrivilegedOperations) privileged = false
    if (!privileged && this.isWhitelistedCounterpartyProtocol(counterparty, protocolID)) return true

    const request: PermissionRequest = {
      type: 'protocol',
      originator,
      privileged,
      protocolID,
      counterparty,
      usageType,
      moduleDetails,
      reason
    }
    if (await this.allowByPolicy(request, seekPermission)) return true
    const cacheKey = this.buildRequestKey(request)
    if (await this.hasRecentOrPendingGrant(cacheKey, usageType)) return true

    const revision = this.inventoryRevision
    const token = await this.findProtocolToken(originator, privileged, protocolID, counterparty, true, lookupValues)
    this.requireCurrentInventory(revision)
    if (token == null || this.isTokenExpired(token.expiry)) {
      return await this.requestProtocolGrant(request, token, seekPermission)
    }

    // valid and unexpired
    this.cachePermission(cacheKey, token.expiry)
    return true
  }

  private async requestProtocolGrant(
    request: PermissionRequest,
    token: PermissionToken | undefined,
    seekPermission: boolean
  ): Promise<boolean> {
    if (!seekPermission) {
      if (token == null) throw new Error('No protocol permission token found (seekPermission=false).')
      throw new Error('Protocol permission expired and no further user consent allowed (seekPermission=false).')
    }
    if (token == null) return await this.requestPermissionFlow({ ...request, renewal: false })
    return await this.requestPermissionFlow({ ...request, renewal: true, previousToken: token })
  }

  /**
   * Ensures the originator has basket usage permission for the specified basket.
   * If not, triggers a permission request flow.
   */
  public async ensureBasketAccess({
    originator,
    basket,
    reason,
    seekPermission = true,
    usageType
  }: {
    originator: string
    basket: string
    reason?: string
    seekPermission?: boolean
    usageType: BasketUsage
  }): Promise<boolean> {
    const { normalized: normalizedOriginator, lookupValues } = this.prepareOriginator(originator)
    originator = normalizedOriginator
    if (this.isAdminOriginator(originator)) return true
    if (this.isAdminBasket(basket)) throw new Error(`Basket “${basket}” is admin-only.`)
    if (!this.isBasketUsageRequired(usageType)) return true

    if (await this.allowByPolicy({ type: 'basket', originator, basket, usageType, reason }, seekPermission)) return true
    const cacheKey = this.buildRequestKey({ type: 'basket', originator, basket })
    if (await this.hasRecentOrPendingGrant(cacheKey, usageType)) return true

    const revision = this.inventoryRevision
    const token = await this.findBasketToken(originator, basket, true, lookupValues)
    this.requireCurrentInventory(revision)
    if (token == null) {
      if (!seekPermission)
        throw new Error('No basket permission found, and no user consent allowed (seekPermission=false).')
      return await this.requestPermissionFlow({ type: 'basket', originator, basket, usageType, reason, renewal: false })
    }

    if (this.isTokenExpired(token.expiry)) {
      if (!seekPermission) throw new Error('Basket permission expired (seekPermission=false).')
      return await this.requestPermissionFlow({
        type: 'basket',
        originator,
        basket,
        usageType,
        reason,
        renewal: true,
        previousToken: token
      })
    }

    this.cachePermission(cacheKey, token.expiry)
    return true
  }

  /** Returns false when the basket usageType does NOT need a permission check (config-gated). */
  private isBasketUsageRequired(usageType: BasketUsage): boolean {
    if (usageType === 'insertion' && !this.config.seekBasketInsertionPermissions) return false
    if (usageType === 'removal' && !this.config.seekBasketRemovalPermissions) return false
    if (usageType === 'listing' && !this.config.seekBasketListingPermissions) return false
    return true
  }

  /**
   * Ensures the originator has a valid certificate permission.
   * This is relevant when revealing certificate fields in DCAP contexts.
   */
  public async ensureCertificateAccess({
    originator,
    privileged,
    verifier,
    certType,
    fields,
    reason,
    seekPermission = true,
    usageType
  }: {
    originator: string
    privileged: boolean
    verifier: string
    certType: string
    fields: string[]
    reason?: string
    seekPermission?: boolean
    usageType: 'disclosure'
  }): Promise<boolean> {
    const { normalized: normalizedOriginator, lookupValues } = this.prepareOriginator(originator)
    originator = normalizedOriginator
    if (this.isAdminOriginator(originator)) return true
    if (usageType === 'disclosure' && !this.config.seekCertificateDisclosurePermissions) {
      return true
    }
    if (!this.config.differentiatePrivilegedOperations) {
      privileged = false
    }
    if (
      await this.allowByPolicy(
        { type: 'certificate', originator, privileged, certificate: { verifier, certType, fields }, usageType, reason },
        seekPermission
      )
    )
      return true
    const cacheKey = this.buildRequestKey({
      type: 'certificate',
      originator,
      privileged,
      certificate: { verifier, certType, fields }
    })
    if (await this.hasRecentOrPendingGrant(cacheKey, usageType)) {
      return true
    }

    const revision = this.inventoryRevision
    const token = await this.findCertificateToken(
      originator,
      privileged,
      verifier,
      certType,
      fields,
      /* includeExpired= */ true,
      lookupValues
    )
    this.requireCurrentInventory(revision)
    if (token == null) {
      if (!seekPermission) {
        throw new Error('No certificate permission found (seekPermission=false).')
      }
      return await this.requestPermissionFlow({
        type: 'certificate',
        originator,
        privileged,
        certificate: { verifier, certType, fields },
        usageType,
        reason,
        renewal: false
      })
    }

    if (this.isTokenExpired(token.expiry)) {
      if (!seekPermission) {
        throw new Error('Certificate permission expired (seekPermission=false).')
      }
      return await this.requestPermissionFlow({
        type: 'certificate',
        originator,
        privileged,
        certificate: { verifier, certType, fields },
        usageType,
        reason,
        renewal: true,
        previousToken: token
      })
    }

    this.cachePermission(cacheKey, token.expiry, `${token.txid}.${token.outputIndex}`)
    return true
  }

  /**
   * Ensures the originator has spending authorization (DSAP) for a certain satoshi amount.
   * If the existing token limit is insufficient, attempts to renew. If no token, attempts to create one.
   */
  public async ensureSpendingAuthorization({
    originator,
    satoshis,
    lineItems,
    reason,
    seekPermission = true,
    excludeAction
  }: {
    originator: string
    satoshis: number
    lineItems?: Array<{
      type: LineItemType
      description: string
      satoshis: number
    }>
    reason?: string
    seekPermission?: boolean
    /**
     * @deprecated Retained for source compatibility. Spending grants are never
     * cached or reused, regardless of this value.
     */
    allowRecentGrant?: boolean
    /**
     * Reference of the stored action this check is authorizing. createAction
     * persists it before the monthly sum, so it is omitted and `satoshis` is
     * added once. Every other action, including other unsigned actions, still
     * counts. A check that does not pass this reference counts that action.
     */
    excludeAction?: { reference?: string }
  }): Promise<boolean> {
    const { normalized: normalizedOriginator, lookupValues } = this.prepareOriginator(originator)
    originator = normalizedOriginator
    if (this.isAdminOriginator(originator)) return true
    if (!this.config.seekSpendingPermissions && this.config.spendingAuthorizationMode !== 'alwaysPrompt') {
      // We skip spending permission entirely
      return true
    }
    const actionReference = this.spendingActionReference(excludeAction)
    if (
      await this.allowByPolicy(
        { type: 'spending', originator, spending: { satoshis, lineItems }, reason, actionReference },
        seekPermission
      )
    )
      return true
    const revision = this.inventoryRevision
    const token =
      this.config.spendingAuthorizationMode === 'alwaysPrompt'
        ? undefined
        : await this.findSpendingToken(originator, lookupValues)
    this.requireCurrentInventory(revision)
    if (token?.authorizedAmount) {
      // The stored action is already in the labeled history. Omit that one
      // action, then add this request's amount once.
      const spentSoFar = await this.querySpentSince(token, actionReference)
      this.requireCurrentInventory(revision)
      if (spentSoFar + satoshis <= token.authorizedAmount) return true
      return await this.requestSpendingAuthorization({
        originator,
        satoshis,
        lineItems,
        reason,
        seekPermission,
        renewal: true,
        previousToken: token,
        actionReference,
        missingConsent: `Spending authorization insufficient for ${satoshis}, no user consent (seekPermission=false).`
      })
    }
    return await this.requestSpendingAuthorization({
      originator,
      satoshis,
      lineItems,
      reason,
      seekPermission,
      renewal: false,
      actionReference,
      missingConsent: 'No spending authorization found, (seekPermission=false).'
    })
  }

  private spendingActionReference(excludeAction: { reference?: string } | undefined): string | undefined {
    const reference = excludeAction?.reference
    if (typeof reference !== 'string' || reference === '') return undefined
    return reference
  }

  private async requestSpendingAuthorization(params: {
    originator: string
    satoshis: number
    lineItems?: Array<{ type: LineItemType; description: string; satoshis: number }>
    reason?: string
    seekPermission: boolean
    renewal: boolean
    previousToken?: PermissionToken
    actionReference?: string
    missingConsent: string
  }): Promise<boolean> {
    if (!params.seekPermission) throw new Error(params.missingConsent)
    return await this.requestPermissionFlow({
      type: 'spending',
      originator: params.originator,
      spending: { satoshis: params.satoshis, lineItems: params.lineItems },
      reason: params.reason,
      renewal: params.renewal,
      ...(params.previousToken == null ? {} : { previousToken: params.previousToken }),
      ...(params.actionReference == null ? {} : { actionReference: params.actionReference })
    })
  }

  /**
   * Ensures the originator has label usage permission.
   * If no valid (unexpired) permission token is found, triggers a permission request flow.
   */
  public async ensureLabelAccess({
    originator,
    label,
    reason,
    seekPermission = true,
    usageType
  }: {
    originator: string
    label: string
    reason?: string
    seekPermission?: boolean
    usageType: 'apply' | 'list'
  }): Promise<boolean> {
    const { normalized: normalizedOriginator, lookupValues } = this.prepareOriginator(originator)
    originator = normalizedOriginator
    // 1) adminOriginator can do anything
    if (this.isAdminOriginator(originator)) return true

    // 2) If label is admin-reserved, block
    if (this.isAdminLabel(label)) {
      throw new Error(`Label “${label}” is admin-only.`)
    }

    if (usageType === 'apply' && !this.config.seekPermissionWhenApplyingActionLabels) {
      return true
    }
    if (usageType === 'list' && !this.config.seekPermissionWhenListingActionsByLabel) {
      return true
    }

    const broad: PermissionRequest = {
      type: 'protocol',
      originator,
      privileged: false,
      protocolID: [1, `action label ${label}`],
      counterparty: '',
      actionLabel: { label, operation: usageType },
      usageType: 'generic',
      reason
    }
    if (await this.allowByPolicy(broad, seekPermission)) return true
    const broadKey = this.buildRequestKey(broad)
    if (await this.hasRecentOrPendingGrant(broadKey, broad.usageType)) return true
    const revision = this.inventoryRevision
    const legacyToken = await this.findProtocolToken(originator, false, broad.protocolID!, '', true, lookupValues)
    this.requireCurrentInventory(revision)
    if (legacyToken && !this.isTokenExpired(legacyToken.expiry)) {
      this.cachePermission(broadKey, legacyToken.expiry)
      return true
    }
    if (!this.config.differentiateActionLabelOperations) {
      if (!seekPermission) throw new Error('No protocol permission token found (seekPermission=false).')
      return await this.requestPermissionFlow({ ...broad, renewal: legacyToken != null, previousToken: legacyToken })
    }

    return await this.ensureScopedLabelAccess(originator, label, usageType, reason, seekPermission)
  }

  private async ensureScopedLabelAccess(
    originator: string,
    label: string,
    usageType: 'apply' | 'list',
    reason: string | undefined,
    seekPermission: boolean
  ): Promise<boolean> {
    const protocolID: WalletProtocol = [1, `admin label ${usageType} ${label}`]
    const request: PermissionRequest = {
      type: 'protocol',
      originator,
      privileged: false,
      protocolID,
      counterparty: '',
      usageType: usageType === 'apply' ? 'labelApply' : 'labelList',
      actionLabel: { label, operation: usageType },
      reason
    }
    const cacheKey = this.buildRequestKey(request)
    if (await this.hasRecentOrPendingGrant(cacheKey, request.usageType)) return true
    const revision = this.inventoryRevision
    const token = await this.findProtocolToken(originator, false, protocolID, '', true)
    this.requireCurrentInventory(revision)
    if (token != null && !this.isTokenExpired(token.expiry)) {
      this.cachePermission(cacheKey, token.expiry)
      return true
    }
    if (!seekPermission) throw new Error('Action label permission required (seekPermission=false).')
    return await this.requestPermissionFlow({ ...request, renewal: token != null, previousToken: token })
  }

  /**
   * Returns true when the given usageType is configured to skip permission checks.
   */
  private isProtocolUsageTypeExempted(usageType: ProtocolPermissionUsageType): boolean {
    if (usageType === 'signing' && !this.config.seekProtocolPermissionsForSigning) return true
    if (usageType === 'encrypting' && !this.config.seekProtocolPermissionsForEncrypting) return true
    if (usageType === 'hmac' && !this.config.seekProtocolPermissionsForHMAC) return true
    if (usageType === 'publicKey' && !this.config.seekPermissionsForPublicKeyRevelation) return true
    if (usageType === 'identityKey' && !this.config.seekPermissionsForIdentityKeyRevelation) return true
    if (
      (usageType === 'linkageRevelation' ||
        usageType === 'counterpartyLinkageRevelation' ||
        usageType === 'specificLinkageRevelation') &&
      !this.keyLinkageRevelationSought(usageType)
    ) {
      return true
    }
    return false
  }

  /**
   * Whether this key-linkage usage still requires a permission check.
   * An omitted per-call flag inherits the legacy combined flag. The legacy
   * usage itself consults only that combined flag.
   */
  private keyLinkageRevelationSought(
    usageType: 'linkageRevelation' | 'counterpartyLinkageRevelation' | 'specificLinkageRevelation'
  ): boolean | undefined {
    const legacy = this.config.seekPermissionsForKeyLinkageRevelation
    if (usageType === 'counterpartyLinkageRevelation') {
      return this.config.seekPermissionsForCounterpartyKeyLinkageRevelation ?? legacy
    }
    if (usageType === 'specificLinkageRevelation') {
      return this.config.seekPermissionsForSpecificKeyLinkageRevelation ?? legacy
    }
    return legacy
  }

  private isProtocolInCounterpartyPermissions(
    protocolID: WalletProtocol,
    counterpartyPermissions: CounterpartyPermissions
  ): boolean {
    const [, name] = protocolID
    return counterpartyPermissions.protocols.some(p => p.protocolName === name)
  }

  private validateCounterpartyPermissions(raw: any): CounterpartyPermissions | null {
    if (!raw || !Array.isArray(raw.protocols) || raw.protocols.length === 0) return null

    const getCI = (obj: any, key: string): any => {
      if (!obj || typeof obj !== 'object') return undefined
      const lower = key.toLowerCase()
      const found = Object.keys(obj).find(k => k.toLowerCase() === lower)
      return found ? obj[found] : undefined
    }

    const parseProtocolId = (v: any): string | null => {
      if (!Array.isArray(v)) return null
      if (v[0] !== 2) return null
      if (typeof v[1] !== 'string') return null
      return v[1]
    }

    const validProtocols: CounterpartyPermissions['protocols'] = raw.protocols
      .map((p: any) => {
        const protocolName = getCI(p, 'protocolName')
        if (typeof protocolName === 'string') {
          return {
            protocolName,
            protocolID: [2, protocolName] as WalletProtocol,
            description: typeof p?.description === 'string' ? p.description : undefined
          }
        }

        const protocolIdRaw = getCI(p, 'protocolID') ?? getCI(p, 'protocolId') ?? getCI(p, 'protocolid')

        const parsed = parseProtocolId(protocolIdRaw)
        if (!parsed) return null

        return {
          protocolName: parsed,
          protocolID: [2, parsed] as WalletProtocol,
          description: typeof p?.description === 'string' ? p.description : undefined
        }
      })
      .filter(Boolean)

    if (validProtocols.length === 0) return null

    return {
      description: typeof raw.description === 'string' ? raw.description : undefined,
      protocols: validProtocols
    }
  }

  private async fetchManifestPermissions(originator: string): Promise<{
    groupPermissions: GroupedPermissions | null
    counterpartyPermissions: CounterpartyPermissions | null
  }> {
    const cached = this.manifestCache.get(originator)
    if (cached != null && Date.now() - cached.fetchedAt < WalletPermissionsManager.MANIFEST_CACHE_TTL_MS) {
      return {
        groupPermissions: cached.groupPermissions,
        counterpartyPermissions: cached.counterpartyPermissions
      }
    }

    const inProgress = this.manifestFetchInProgress.get(originator)
    if (inProgress != null) {
      return await inProgress
    }

    const fetchPromise = (async (): Promise<{
      groupPermissions: GroupedPermissions | null
      counterpartyPermissions: CounterpartyPermissions | null
    }> => {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), WalletPermissionsManager.MANIFEST_TIMEOUT_MS)
      try {
        const localDevelopment = originator === 'localhost' || originator.startsWith('localhost:')
        const proto = localDevelopment ? 'http' : 'https'
        const expectedOrigin = `${proto}://${originator}`
        // Localhost HTTP is an explicit development compatibility path. Every
        // public origin uses resolved-address validation and a DNS-pinned
        // connection so a manifest hostname cannot rebind to a private host.
        const manifestFetch = localDevelopment ? globalThis.fetch : createPublicHTTPSFetch(expectedOrigin)
        const response = await manifestFetch(`${expectedOrigin}/manifest.json`, {
          redirect: 'error',
          signal: controller.signal
        })
        if (response.ok) {
          const manifest = await this.readBoundedManifest(response)
          const namespace = manifest?.metanet || manifest?.babbage
          const groupPermissions: GroupedPermissions | null = namespace?.groupPermissions || null
          const counterpartyPermissionsDeclared: CounterpartyPermissions | null = this.validateCounterpartyPermissions(
            namespace?.counterpartyPermissions
          )
          this.manifestCache.set(originator, {
            groupPermissions,
            counterpartyPermissions: counterpartyPermissionsDeclared,
            fetchedAt: Date.now()
          })
          return { groupPermissions, counterpartyPermissions: counterpartyPermissionsDeclared }
        }
      } catch {
        // Manifest fetch or parse failed — fall through to return null/null defaults below
      } finally {
        clearTimeout(timeout)
      }

      const result = { groupPermissions: null, counterpartyPermissions: null }
      this.manifestCache.set(originator, { ...result, fetchedAt: Date.now() })
      return result
    })()

    this.manifestFetchInProgress.set(originator, fetchPromise)
    try {
      return await fetchPromise
    } finally {
      this.manifestFetchInProgress.delete(originator)
    }
  }

  private async readBoundedManifest(response: Response): Promise<any> {
    const declaredLength = response.headers?.get('content-length')
    if (declaredLength != null) {
      const parsedLength = Number(declaredLength)
      if (
        !Number.isSafeInteger(parsedLength) ||
        parsedLength < 0 ||
        parsedLength > WalletPermissionsManager.MANIFEST_MAX_BYTES
      ) {
        throw new Error('Manifest response exceeds the configured size limit.')
      }
    }

    if (response.body == null) {
      // Test and embedded fetch implementations may expose only json(). Bound
      // their parsed representation before accepting it.
      const parsed = await response.json()
      if (new TextEncoder().encode(JSON.stringify(parsed)).length > WalletPermissionsManager.MANIFEST_MAX_BYTES) {
        throw new Error('Manifest response exceeds the configured size limit.')
      }
      return parsed
    }

    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value == null) continue
      total += value.byteLength
      if (total > WalletPermissionsManager.MANIFEST_MAX_BYTES) {
        await reader.cancel()
        throw new Error('Manifest response exceeds the configured size limit.')
      }
      chunks.push(value)
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  }

  private async fetchManifestGroupPermissions(originator: string): Promise<GroupedPermissions | null> {
    const { groupPermissions } = await this.fetchManifestPermissions(originator)
    return groupPermissions
  }

  private async filterAlreadyGrantedPermissions(
    originator: string,
    groupPermissions: GroupedPermissions,
    currentRequest?: PermissionRequest
  ): Promise<GroupedPermissions> {
    const permissionsToRequest: GroupedPermissions = {
      description: groupPermissions.description,
      protocolPermissions: [],
      basketAccess: [],
      certificateAccess: []
    }

    const [spendingAuthorization, protocolPermissions, basketAccess, certificateAccess] = await Promise.all([
      (async () => {
        if (groupPermissions.spendingAuthorization == null || this.config.spendingAuthorizationMode === 'alwaysPrompt')
          return undefined
        // A standing authorization is a grant regardless of how much of the
        // monthly allowance has been used — exhaustion is handled by renewal
        // at spend time. Checking remaining headroom here re-requests (and,
        // if approved, re-mints) spending after any monthly usage.
        const { normalized, lookupValues } = this.prepareOriginator(originator)
        const token = await this.findSpendingToken(normalized, lookupValues)
        return token != null ? undefined : groupPermissions.spendingAuthorization
      })(),
      (() =>
        mapAwaitFromSync(
          () =>
            Promise.all(
              (groupPermissions.protocolPermissions || []).map(async p => {
                if (p.counterparty === '') return null
                const [level] = p.protocolID || [0]
                if (level === 2 && (p.counterparty === undefined || p.counterparty === null)) {
                  return null
                }
                const hasPerm = await this.hasProtocolPermission({
                  originator,
                  privileged: false,
                  protocolID: p.protocolID,
                  counterparty: p.counterparty ?? 'self'
                })
                return hasPerm ? null : p
              })
            ),
          protocolChecks => {
            return protocolChecks.filter(Boolean) as any
          }
        ))(),
      (() =>
        mapAwaitFromSync(
          () =>
            Promise.all(
              (groupPermissions.basketAccess || []).map(async b => {
                const hasAccess = await this.hasBasketAccess({
                  originator,
                  basket: b.basket,
                  usageType: requestedBasketUsage(currentRequest)
                })
                return hasAccess ? null : b
              })
            ),
          basketChecks => {
            return basketChecks.filter(Boolean) as any
          }
        ))(),
      (() =>
        mapAwaitFromSync(
          () =>
            Promise.all(
              (groupPermissions.certificateAccess || []).map(async c => {
                const hasAccess = await this.hasCertificateAccess({
                  originator,
                  privileged: false,
                  verifier: c.verifierPublicKey,
                  certType: c.type,
                  fields: c.fields
                })
                return hasAccess ? null : c
              })
            ),
          certChecks => {
            return certChecks.filter(Boolean) as any
          }
        ))()
    ])

    if (spendingAuthorization != null) {
      permissionsToRequest.spendingAuthorization = spendingAuthorization
    }
    permissionsToRequest.protocolPermissions = protocolPermissions
    permissionsToRequest.basketAccess = basketAccess
    permissionsToRequest.certificateAccess = certificateAccess

    return permissionsToRequest
  }

  private hasAnyPermissionsToRequest(permissions: GroupedPermissions): boolean {
    return !!(
      permissions.spendingAuthorization ||
      (permissions.protocolPermissions?.length ?? 0) > 0 ||
      (permissions.basketAccess?.length ?? 0) > 0 ||
      (permissions.certificateAccess?.length ?? 0) > 0
    )
  }

  private hasGroupedPermissionRequestedHandlers(): boolean {
    const handlers = this.callbacks.onGroupedPermissionRequested || []
    return handlers.some(h => typeof h === 'function')
  }

  private hasCounterpartyPermissionRequestedHandlers(): boolean {
    const handlers = this.callbacks.onCounterpartyPermissionRequested || []
    return handlers.some(h => typeof h === 'function')
  }

  private async hasPactEstablished(originator: string, counterparty: string): Promise<boolean> {
    if (counterparty === 'self' || counterparty === 'anyone') {
      return true
    }

    const cacheKey = `${originator}:${counterparty}`
    if (this.pactEstablishedCache.has(cacheKey)) {
      return true
    }

    const { counterpartyPermissions } = await this.fetchManifestPermissions(originator)
    if (!counterpartyPermissions?.protocols?.length) {
      return true
    }

    const firstProtocol = counterpartyPermissions.protocols[0]
    const hasToken = await this.hasProtocolPermission({
      originator,
      privileged: false,
      protocolID: [2, firstProtocol.protocolName],
      counterparty
    })

    if (hasToken) {
      this.pactEstablishedCache.set(cacheKey, Date.now())
      return true
    }

    return false
  }

  private markPactEstablished(originator: string, counterparty: string): void {
    const cacheKey = `${originator}:${counterparty}`
    this.pactEstablishedCache.set(cacheKey, Date.now())
  }

  private async maybeRequestPact(currentRequest: PermissionRequest): Promise<boolean | null> {
    if (!this.config.seekGroupedPermission) {
      return null
    }
    if (!this.hasCounterpartyPermissionRequestedHandlers()) {
      return null
    }
    if (currentRequest.type !== 'protocol') {
      return null
    }
    if (currentRequest.privileged) {
      return null
    }
    const [level] = currentRequest.protocolID!
    if (level !== 2) {
      return null
    }

    const originator = currentRequest.originator
    const counterparty = currentRequest.counterparty
    if (!counterparty || counterparty === 'self' || counterparty === 'anyone') {
      return null
    }
    if (!/^[0-9a-fA-F]{66}$/.test(counterparty)) {
      return null
    }

    const { counterpartyPermissions } = await this.fetchManifestPermissions(originator)
    if (!counterpartyPermissions?.protocols?.length) {
      return null
    }

    if (!this.isProtocolInCounterpartyPermissions(currentRequest.protocolID!, counterpartyPermissions)) {
      return null
    }

    if (await this.hasPactEstablished(originator, counterparty)) {
      return null
    }

    const protocolChecks = await Promise.all(
      counterpartyPermissions.protocols.map(p =>
        mapAwaitFromSync(
          () =>
            this.hasProtocolPermission({
              originator,
              privileged: false,
              protocolID: [2, p.protocolName],
              counterparty
            }),
          hasPerm => {
            return hasPerm ? null : p
          }
        )
      )
    )
    const protocolsToRequest: CounterpartyPermissions['protocols'] = protocolChecks.filter(Boolean) as any

    if (protocolsToRequest.length === 0) {
      this.markPactEstablished(originator, counterparty)
      return null
    }

    const permissionsToRequest: CounterpartyPermissions = {
      description: counterpartyPermissions.description,
      protocols: protocolsToRequest
    }

    const key = `pact:${originator}:${counterparty}`
    await this.joinOrCreatePactRequest(
      key,
      originator,
      counterparty,
      permissionsToRequest,
      currentRequest.displayOriginator
    )

    this.markPactEstablished(originator, counterparty)
    const satisfied = await this.hasProtocolPermission({
      originator,
      privileged: false,
      protocolID: currentRequest.protocolID!,
      counterparty
    })
    return satisfied ? true : null
  }

  private async joinOrCreatePactRequest(
    key: string,
    originator: string,
    counterparty: string,
    permissionsToRequest: CounterpartyPermissions,
    displayOriginator?: string
  ): Promise<void> {
    const existing = this.activePrompt(key)
    if (existing == null) {
      const request = { originator, counterparty, permissions: permissionsToRequest }
      await this.openPrompt(key, { ...request, displayOriginator }, requestID =>
        this.callEvent('onCounterpartyPermissionRequested', { ...request, requestID })
      )
    } else {
      const existingRequest = existing.request as {
        originator: string
        counterparty: PubKeyHex
        permissions: CounterpartyPermissions
        displayOriginator?: string
        counterpartyLabel?: string
      }
      for (const p of permissionsToRequest.protocols) {
        if (!existingRequest.permissions.protocols.some(x => x.protocolName === p.protocolName)) {
          existingRequest.permissions.protocols.push(p)
        }
      }
      await new Promise<boolean>((resolve, reject) => {
        existing.pending.push({ resolve, reject })
      })
    }
  }

  private async maybeRequestPeerGroupedLevel2ProtocolPermissions(
    currentRequest: PermissionRequest
  ): Promise<boolean | null> {
    if (!this.config.seekGroupedPermission) {
      return null
    }
    if (!this.hasGroupedPermissionRequestedHandlers()) {
      return null
    }
    if (currentRequest.type !== 'protocol') {
      return null
    }
    const [level] = currentRequest.protocolID!
    if (level !== 2) {
      return null
    }

    const originator = currentRequest.originator
    const privileged = currentRequest.privileged ?? false
    const counterparty = currentRequest.counterparty ?? 'self'

    const groupPermissions = await this.fetchManifestGroupPermissions(originator)
    if (groupPermissions == null) {
      return null
    }

    const normalizeManifestCounterparty = (cp: string | undefined): string => {
      if (cp === '') return ''
      if (cp === undefined || cp === null) return counterparty
      return cp
    }

    const manifestLevel2ForThisPeer = (groupPermissions.protocolPermissions || [])
      .filter(p => (p.protocolID?.[0] ?? 0) === 2)
      .map(p => ({
        protocolID: p.protocolID,
        counterparty: normalizeManifestCounterparty(p.counterparty),
        description: p.description
      }))
      .filter(p => p.counterparty !== '')
      .filter(p => p.counterparty === counterparty)

    const isCurrentRequestInManifest = manifestLevel2ForThisPeer.some(p =>
      deepEqual(p.protocolID, currentRequest.protocolID!)
    )
    if (!isCurrentRequestInManifest) {
      return null
    }

    const permissionsToRequest: GroupedPermissions = {
      protocolPermissions: []
    }

    const protocolChecks = await Promise.all(
      manifestLevel2ForThisPeer.map(p =>
        mapAwaitFromSync(
          () =>
            this.hasProtocolPermission({
              originator,
              privileged,
              protocolID: p.protocolID,
              counterparty: p.counterparty
            }),
          hasPerm => {
            return hasPerm
              ? null
              : {
                  protocolID: p.protocolID,
                  counterparty: p.counterparty,
                  description: p.description
                }
          }
        )
      )
    )
    permissionsToRequest.protocolPermissions = protocolChecks.filter(Boolean) as any

    if (!this.hasAnyPermissionsToRequest(permissionsToRequest)) {
      return null
    }

    const key = `group-peer:${originator}:${privileged}:${counterparty}`
    await this.joinOrCreateGroupedRequest(key, originator, permissionsToRequest, currentRequest.displayOriginator)

    const satisfied = await this.checkSpecificPermissionAfterGroupFlow(currentRequest)
    return satisfied ? true : null
  }

  private async withGroupedPermissionFlowLock<T>(originator: string, fn: () => Promise<T>): Promise<T> {
    const priorTail = this.groupedPermissionFlowTail.get(originator) || Promise.resolve()
    const safePriorTail = priorTail.catch(() => {})

    let release: (() => void) | undefined
    const gate = new Promise<void>(resolve => {
      release = resolve
    })

    const currentTail = safePriorTail.then(() => awaitFromSync(() => gate))
    this.groupedPermissionFlowTail.set(originator, currentTail)

    await safePriorTail
    try {
      return await fn()
    } finally {
      release?.()
      await currentTail
      if (this.groupedPermissionFlowTail.get(originator) === currentTail) {
        this.groupedPermissionFlowTail.delete(originator)
      }
    }
  }

  private async checkSpecificPermissionAfterGroupFlow(request: PermissionRequest): Promise<boolean> {
    switch (request.type) {
      case 'protocol':
        return await this.hasProtocolPermission({
          originator: request.originator,
          privileged: request.privileged ?? false,
          protocolID: request.protocolID!,
          counterparty: request.counterparty ?? 'self'
        })
      case 'basket':
        return await this.hasBasketAccess({
          originator: request.originator,
          basket: request.basket!,
          usageType: requestedBasketUsage(request)
        })
      case 'certificate':
        return await this.hasCertificateAccess({
          originator: request.originator,
          privileged: request.privileged ?? false,
          verifier: request.certificate!.verifier,
          certType: request.certificate!.certType,
          fields: request.certificate!.fields
        })
      case 'spending':
        return await this.hasSpendingAuthorization({
          originator: request.originator,
          satoshis: request.spending!.satoshis
        })
      default:
        return false
    }
  }

  private isRequestIncludedInGroupPermissions(
    request: PermissionRequest,
    groupPermissions: GroupedPermissions
  ): boolean {
    switch (request.type) {
      case 'protocol': {
        if (request.privileged) return false
        const pid = request.protocolID
        if (pid == null) return false
        const cp = request.counterparty ?? 'self'
        return !!groupPermissions.protocolPermissions?.some(p => {
          if (p.counterparty === '') return false
          const [level] = p.protocolID || [0]
          if (level === 2 && (p.counterparty === undefined || p.counterparty === null)) {
            return false
          }
          const manifestCp = level === 1 ? '' : (p.counterparty ?? 'self')
          return deepEqual(p.protocolID, pid) && manifestCp === cp
        })
      }
      case 'basket': {
        const basket = request.basket
        if (!basket) return false
        return !!groupPermissions.basketAccess?.some(b => b.basket === basket)
      }
      case 'certificate': {
        if (request.privileged) return false
        const cert = request.certificate
        if (cert == null) return false
        return !!groupPermissions.certificateAccess?.some(c => {
          const fieldsA = new Set(c.fields || [])
          const fieldsB = new Set(cert.fields || [])
          if (fieldsA.size !== fieldsB.size) return false
          for (const f of fieldsA) if (!fieldsB.has(f)) return false
          return c.type === cert.certType && c.verifierPublicKey === cert.verifier
        })
      }
      case 'spending':
        return groupPermissions.spendingAuthorization != null
      default:
        return false
    }
  }

  private async maybeRequestGroupedPermissions(currentRequest: PermissionRequest): Promise<boolean | null> {
    if (!this.config.seekGroupedPermission) {
      return null
    }

    const originator = currentRequest.originator

    const groupPermissions = await this.fetchManifestGroupPermissions(originator)
    if (groupPermissions == null) {
      return null
    }

    if (!this.isRequestIncludedInGroupPermissions(currentRequest, groupPermissions)) {
      return null
    }

    const permissionsToRequest = await this.filterAlreadyGrantedPermissions(
      originator,
      groupPermissions,
      currentRequest
    )
    if (!this.hasAnyPermissionsToRequest(permissionsToRequest)) {
      return null
    }

    const key = `group:${originator}`
    await this.joinOrCreateGroupedRequest(key, originator, permissionsToRequest, currentRequest.displayOriginator)

    const satisfied = await this.checkSpecificPermissionAfterGroupFlow(currentRequest)
    if (!satisfied && this.config.preferAppPermissionGroups)
      throw Object.assign(new Error('Permission was not selected in the app group.'), { code: 'ERR_PERMISSION_DENIED' })
    return satisfied ? true : null
  }

  /**
   * Joins an existing grouped permission request (piggybacks on the existing promise), or creates
   * a new one and fires the onGroupedPermissionRequested event.
   */
  private async joinOrCreateGroupedRequest(
    key: string,
    originator: string,
    permissionsToRequest: GroupedPermissions,
    displayOriginator?: string
  ): Promise<void> {
    const existing = this.activePrompt(key)
    if (existing == null) {
      const request = { originator, permissions: permissionsToRequest }
      await this.openPrompt(key, { ...request, displayOriginator }, requestID =>
        this.callEvent('onGroupedPermissionRequested', { ...request, requestID })
      )
    } else {
      const existingRequest = existing.request as {
        originator: string
        permissions: GroupedPermissions
        displayOriginator?: string
      }
      existingRequest.permissions.protocolPermissions ??= []
      for (const p of permissionsToRequest.protocolPermissions || []) {
        if (!existingRequest.permissions.protocolPermissions.some(x => deepEqual(x, p))) {
          existingRequest.permissions.protocolPermissions.push(p)
        }
      }
      await new Promise<boolean>((resolve, reject) => {
        existing.pending.push({ resolve, reject })
      })
    }
  }

  /**
   * A central method that triggers the permission request flow.
   * - It checks if there's already an active request for the same key
   * - If so, we wait on that existing request rather than creating a duplicative one
   * - Otherwise we create a new request queue, call the relevant "onXXXRequested" event,
   *   and return a promise that resolves once permission is granted or rejects if denied.
   */
  private async requestPermissionFlow(r: PermissionRequest): Promise<boolean> {
    if (!this.telemetry.enabled) return await this.requestPermissionFlowCore(r)
    return await this.telemetry.withSpan(
      'wallet.permission.request',
      {
        component: 'wallet-permissions',
        carrier: r,
        attributes: {
          'permission.type': r.type,
          'permission.renewal': r.renewal === true
        }
      },
      span =>
        mapAwaitFromSync(
          () => this.requestPermissionFlowCore(r, span.context),
          result => {
            span.end({
              attributes: {
                'permission.granted': result
              }
            })
            return result
          }
        )
    )
  }

  private async requestPermissionFlowCore(
    r: PermissionRequest,
    context?: { traceId: string; spanId: string; traceFlags?: number }
  ): Promise<boolean> {
    if (context != null) this.telemetry.bindContext(r, context)
    const normalizedOriginator = this.normalizeOriginator(r.originator) || r.originator
    const preparedRequest: PermissionRequest = {
      ...r,
      originator: normalizedOriginator,
      displayOriginator: r.displayOriginator ?? r.previousToken?.rawOriginator ?? r.originator
    }
    if (context != null) this.telemetry.bindContext(preparedRequest, context)

    if (preparedRequest.type === 'protocol' && preparedRequest.protocolID?.[0] === 1) {
      preparedRequest.counterparty = ''
    }

    const key = this.buildActiveRequestKey(preparedRequest)

    // If there's already a queue for the same resource, we piggyback on it
    if (this.isPiggybacking(key)) {
      return await this.piggybackOnExistingQueue(key)
    }

    if (preparedRequest.type === 'spending' && this.config.spendingAuthorizationMode === 'alwaysPrompt') {
      return await this.enqueueAndFireEvent(preparedRequest, key)
    }
    const pactResult = await this.maybeRequestPact(preparedRequest)
    if (pactResult !== null) return pactResult

    const grouped = await this.requestPreferredGroups(preparedRequest, key)
    if (grouped !== null) return grouped

    // Re-check after grouped flow — another waiter may have set up a queue
    if (this.isPiggybacking(key)) return await this.piggybackOnExistingQueue(key)

    return await this.enqueueAndFireEvent(preparedRequest, key)
  }

  private async requestPreferredGroups(preparedRequest: PermissionRequest, key: string): Promise<boolean | null> {
    if (this.config.preferAppPermissionGroups) {
      const appGroup = await this.resolveGroupedFlow(preparedRequest, key)
      if (appGroup !== null) return appGroup
    }

    const peerGroupResult = await this.maybeRequestPeerGroupedLevel2ProtocolPermissions(preparedRequest)
    if (peerGroupResult !== null) return peerGroupResult

    if (!this.config.preferAppPermissionGroups) {
      const groupResult = await this.resolveGroupedFlow(preparedRequest, key)
      if (groupResult !== null) return groupResult
    }

    return null
  }

  /** Returns true when an active-request queue already has pending waiters for this key. */
  private isPiggybacking(key: string): boolean {
    const q = this.activePrompt(key)
    return q != null && q.pending.length > 0
  }

  /** Appends to an existing request queue and waits for resolution. */
  private piggybackOnExistingQueue(key: string): Promise<boolean> {
    return awaitFromSync(() => {
      const q = this.activePrompt(key)!
      return new Promise<boolean>((resolve, reject) => {
        q.pending.push({ resolve, reject })
      })
    })
  }

  /** Runs the grouped-permission flow (with or without a lock) and checks post-group satisfaction. */
  private async resolveGroupedFlow(preparedRequest: PermissionRequest, _key: string): Promise<boolean | null> {
    const hadPendingGroupedFlowBefore =
      this.config.seekGroupedPermission && this.groupedPermissionFlowTail.has(preparedRequest.originator)

    let groupResult: boolean | null
    if (this.config.seekGroupedPermission) {
      groupResult = await this.withGroupedPermissionFlowLock(preparedRequest.originator, () =>
        awaitFromSync(() => this.maybeRequestGroupedPermissions(preparedRequest))
      )
    } else {
      groupResult = await this.maybeRequestGroupedPermissions(preparedRequest)
    }

    if (groupResult !== null) return groupResult

    if (hadPendingGroupedFlowBefore) {
      const satisfiedAfterGroup = await this.checkSpecificPermissionAfterGroupFlow(preparedRequest)
      if (satisfiedAfterGroup) return true
    }

    return null
  }

  private activePrompt(key: string) {
    const requestID = this.activePromptIDs.get(key)
    return requestID === undefined ? undefined : this.activeRequests.get(requestID)
  }

  private removePrompt(requestID: string): void {
    const prompt = this.activeRequests.get(requestID)
    if (prompt) this.activePromptIDs.delete(prompt.key)
    this.activeRequests.delete(requestID)
  }

  /** Observe the decision immediately, even when a host awaits a long-lived dialog. */
  private openPrompt(
    key: string,
    request: PromptRequest,
    dispatch: (requestID: string) => Promise<void>
  ): Promise<boolean> {
    WalletPermissionsManager.promptSequence += 1
    const requestID = `${key}:prompt:${WalletPermissionsManager.promptSequence}`
    const decision = new Promise<boolean>((resolve, reject) => {
      this.activePromptIDs.set(key, requestID)
      this.activeRequests.set(requestID, { key, request, pending: [{ resolve, reject }] })
    })
    void dispatch(requestID).catch(error => {
      const prompt = this.activeRequests.get(requestID)
      if (prompt) this.settleActiveGrant(requestID, prompt, 'reject', error)
    })
    return decision
  }

  private enqueueAndFireEvent(request: PermissionRequest, key: string): Promise<boolean> {
    // A host may retain or edit its view of a prompt. Do not let that change the grant or renewal input.
    const previous = request.previousToken
    const pending: PermissionRequest = {
      ...request,
      ...this.copySessionRequest(request),
      previousToken: previous && { ...previous, tx: previous.tx?.slice() },
      spending: request.spending && { ...request.spending }
    }
    return this.openPrompt(key, pending, requestID => this.firePermissionRequestEvent(request, requestID))
  }

  /** Fires the appropriate onXXXRequested event based on the request type. */
  private async firePermissionRequestEvent(request: PermissionRequest, requestID: string): Promise<void> {
    switch (request.type) {
      case 'protocol':
        await this.callPermissionEvent(request, 'onProtocolPermissionRequested', {
          ...request,
          counterparty: request.protocolID?.[0] === 1 ? undefined : request.counterparty,
          requestID
        })
        break
      case 'basket':
        await this.callPermissionEvent(request, 'onBasketAccessRequested', { ...request, requestID })
        break
      case 'certificate':
        await this.callPermissionEvent(request, 'onCertificateAccessRequested', { ...request, requestID })
        break
      case 'spending':
        await this.callPermissionEvent(request, 'onSpendingAuthorizationRequested', { ...request, requestID })
        break
    }
  }

  private async callPermissionEvent(
    request: PermissionRequest,
    eventName: keyof WalletPermissionsManagerCallbacks,
    param: object
  ): Promise<void> {
    this.telemetry.linkContext(request, param)
    await this.callEvent(eventName, param)
  }

  /* ---------------------------------------------------------------------
   *  4) SEARCH / DECODE / DECRYPT ON-CHAIN TOKENS (PushDrop Scripts)
   * --------------------------------------------------------------------- */

  /**
   * We will use a administrative "permission token encryption" protocol to store fields
   * in each permission's PushDrop script. This ensures that only the user's wallet
   * can decrypt them. In practice, this data is not super sensitive, but we still
   * follow the principle of least exposure.
   */
  private static readonly PERM_TOKEN_ENCRYPTION_PROTOCOL: [2, 'admin permission token encryption'] = [
    2,
    'admin permission token encryption'
  ]

  /** We always use `keyID="1"` and `counterparty="self"` for these encryption ops. */
  private async encryptPermissionTokenField(plaintext: string | number[]): Promise<number[]> {
    const data = typeof plaintext === 'string' ? toArray(plaintext, 'utf8') : plaintext
    const { ciphertext } = await this.underlying.encrypt(
      {
        plaintext: data,
        protocolID: WalletPermissionsManager.PERM_TOKEN_ENCRYPTION_PROTOCOL,
        keyID: '1'
      },
      this.adminOriginator
    )
    return ciphertext
  }

  /**
   * Extracts a transaction from a `listOutputs` result's BEEF bundle, parsing
   * the bundle only once per result. Calling
   * `Transaction.fromBEEF(result.BEEF, txid)` per output re-parses the entire
   * bundle every time — O(n²) in the number of outputs — which can block the
   * caller's thread (in browser wallets, the UI) for seconds on large
   * permission baskets.
   */
  private transactionFromResultBeef(result: { BEEF?: number[] | Uint8Array }, txid: string): Transaction {
    const beef = result.BEEF
    if (beef != null) {
      let parsed = this.parsedBeefCache.get(beef)
      if (parsed === undefined) {
        try {
          parsed = Beef.fromBinaryStrict(beef)
        } catch {
          parsed = null
        }
        this.parsedBeefCache.set(beef, parsed)
      }
      // findAtomicTransaction (not findTxid().tx) matches fromBEEF exactly:
      // it attaches merkle paths and sourceTransaction ancestry, which token
      // consumers rely on when re-serializing via tx.toBEEF().
      const tx = parsed?.findAtomicTransaction(txid)
      if (tx != null) return tx
    }
    // Preserve the original behavior (including throwing) for bundles the
    // fast path can't serve.
    return Transaction.fromBEEF(beef ?? [], txid)
  }

  private async permissionTokenLockingKey(): Promise<string> {
    const pending =
      this.permissionTokenLockingKeyPromise ??
      this.underlying
        .getPublicKey(
          {
            protocolID: WalletPermissionsManager.PERM_TOKEN_ENCRYPTION_PROTOCOL,
            keyID: '1',
            counterparty: 'self',
            forSelf: true
          },
          this.adminOriginator
        )
        .then(({ publicKey }) => {
          if (typeof publicKey !== 'string' || !/^(?:02|03)[0-9a-f]{64}$/i.test(publicKey)) {
            throw new Error('Wallet returned an invalid permission-token locking key.')
          }
          return publicKey.toLowerCase()
        })
    this.permissionTokenLockingKeyPromise = pending
    try {
      return await pending
    } catch (error) {
      if (this.permissionTokenLockingKeyPromise === pending) this.permissionTokenLockingKeyPromise = undefined
      throw error
    }
  }

  private async authenticatedPermissionTokenSource(
    result: ListOutputsResult,
    output: ListOutputsResult['outputs'][number],
    dataFieldCount: number
  ): Promise<{ tx: Transaction; txid: string; outputIndex: number; fields: number[][] } | undefined> {
    try {
      const [txid, outputIndex] = this.parseOutpoint(output.outpoint)
      const tx = this.transactionFromResultBeef(result, txid)
      if (tx.id('hex').toLowerCase() !== txid) throw new Error('Permission token transaction ID mismatch.')
      const txOutput = tx.outputs[outputIndex]
      if (txOutput == null || txOutput.satoshis !== 1 || output.satoshis !== 1) {
        throw new Error('Permission token source output is invalid.')
      }
      const decoded = decodeCanonicalPushDrop(txOutput.lockingScript, {
        fieldCount: dataFieldCount + 1,
        maximumFieldBytes: MAX_PERMISSION_TOKEN_FIELD_BYTES,
        maximumPayloadBytes: MAX_PERMISSION_TOKEN_PAYLOAD_BYTES
      })
      if (decoded.lockingPublicKey.toString().toLowerCase() !== (await this.permissionTokenLockingKey())) {
        throw new Error('Permission token is not controlled by this wallet.')
      }
      const fields = decoded.fields.slice(0, -1)
      const signature = Signature.fromDER(decoded.fields.at(-1)!)
      if (!signature.verify(fields.flat(), decoded.lockingPublicKey)) {
        throw new Error('Permission token field signature is invalid.')
      }
      return { tx, txid, outputIndex, fields }
    } catch {
      return undefined
    }
  }

  private async decryptPermissionTokenField(ciphertext: number[]): Promise<number[]> {
    // Field decrypts run in tight loops over every token in a basket; yield a
    // macrotask periodically so large scans don't starve the caller's event
    // loop (in browser wallets, that means blocking rendering and input).
    if (++this.tokenFieldDecryptCount % 8 === 0) {
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    try {
      const { plaintext } = await this.underlying.decrypt(
        {
          ciphertext,
          protocolID: WalletPermissionsManager.PERM_TOKEN_ENCRYPTION_PROTOCOL,
          keyID: '1'
        },
        this.adminOriginator
      )
      return plaintext
    } catch {
      // Decryption failed (e.g. wrong key, unencrypted legacy value) — return the raw bytes unchanged
      return ciphertext
    }
  }

  private async decryptPermissionTokenText(ciphertext: number[]): Promise<string> {
    return toUTF8Strict(await this.decryptPermissionTokenField(ciphertext))
  }

  /**
   * Encrypts wallet metadata if configured to do so, otherwise returns the original plaintext for storage.
   * @param plaintext The metadata to encrypt if configured to do so
   * @returns The encrypted metadata, or the original value if encryption was disabled.
   */
  private async maybeEncryptMetadata(plaintext: string): Promise<Base64String> {
    if (!this.config.encryptWalletMetadata) {
      return plaintext
    }
    return await encryptMetadata(this.underlying, plaintext, this.adminOriginator)
  }

  /**
   * Attempts to decrypt metadata. if decryption fails, assumes the value is already plaintext and returns it.
   * @param ciphertext The metadata to attempt decryption for.
   * @returns The decrypted metadata. If decryption fails, returns the original value instead.
   */
  private async maybeDecryptMetadata(ciphertext: Base64String): Promise<string> {
    return await maybeDecryptMetadata(this.underlying, ciphertext, this.adminOriginator)
  }

  /** Helper to see if a token's expiry is in the past. */
  private isTokenExpired(expiry: number): boolean {
    const now = Math.floor(Date.now() / 1000)
    return expiry > 0 && expiry < now
  }

  /** Decrypts the standard 6 fields from a protocol (DPACP) PushDrop script. */
  private async decryptProtocolTokenFields(fields: number[][]): Promise<{
    domainDecoded: string
    expiryDecoded: number
    privDecoded: boolean
    secLevelDecoded: 0 | 1 | 2
    protoNameDecoded: string
    cptyDecoded: string
  }> {
    const domainDecoded = await this.decryptPermissionTokenText(fields[0])
    const expiryDecoded = parseCanonicalPermissionInteger(
      await this.decryptPermissionTokenText(fields[1]),
      'Permission expiry'
    )
    const privDecoded = parsePermissionBoolean(
      await this.decryptPermissionTokenText(fields[2]),
      'Permission privileged flag'
    )
    const securityLevel = parseCanonicalPermissionInteger(
      await this.decryptPermissionTokenText(fields[3]),
      'Permission security level',
      2
    )
    const secLevelDecoded = securityLevel as 0 | 1 | 2
    const protoNameDecoded = await this.decryptPermissionTokenText(fields[4])
    const cptyDecoded = await this.decryptPermissionTokenText(fields[5])
    return { domainDecoded, expiryDecoded, privDecoded, secLevelDecoded, protoNameDecoded, cptyDecoded }
  }

  private protocolTokenTags(
    originator: string | undefined,
    privileged: boolean,
    securityLevel: SecurityLevel,
    protocolName: string,
    counterparty: string
  ): string[] {
    const tags = [
      `privileged ${!!privileged}`,
      `protocolName ${protocolName}`,
      `protocolSecurityLevel ${securityLevel}`
    ]
    if (originator !== undefined) tags.unshift(`originator ${originator}`)
    if (securityLevel === 2) tags.push(`counterparty ${counterparty}`)
    return tags
  }

  private async parseProtocolTokenOutput(
    result: ListOutputsResult,
    output: ListOutputsResult['outputs'][number],
    expected: {
      originator: string
      privileged: boolean
      securityLevel: SecurityLevel
      protocolName: string
      counterparty: string
    }
  ): Promise<PermissionToken | undefined> {
    const source = await this.authenticatedPermissionTokenSource(result, output, 6)
    if (source == null) return undefined
    const { tx, txid, outputIndex } = source
    const fields = await this.decryptProtocolTokenFields(source.fields)
    if (this.normalizeOriginator(fields.domainDecoded) !== expected.originator) return undefined
    const matches =
      fields.privDecoded === !!expected.privileged &&
      fields.secLevelDecoded === expected.securityLevel &&
      fields.protoNameDecoded === expected.protocolName &&
      (fields.secLevelDecoded !== 2 || fields.cptyDecoded === expected.counterparty)
    if (!matches) return undefined
    return {
      tx: tx.toBEEF(),
      txid,
      outputIndex,
      outputScript: tx.outputs[outputIndex].lockingScript.toHex(),
      satoshis: output.satoshis,
      originator: expected.originator,
      rawOriginator: fields.domainDecoded,
      privileged: expected.privileged,
      protocol: expected.protocolName,
      securityLevel: expected.securityLevel,
      expiry: fields.expiryDecoded,
      counterparty: fields.cptyDecoded
    }
  }

  private async parseBasketTokenOutput(
    result: ListOutputsResult,
    output: ListOutputsResult['outputs'][number],
    originator: string,
    basket: string
  ): Promise<PermissionToken | undefined> {
    const source = await this.authenticatedPermissionTokenSource(result, output, 3)
    if (source == null) return undefined
    const { tx, txid, outputIndex, fields } = source
    const domainDecoded = await this.decryptPermissionTokenText(fields[0])
    if (this.normalizeOriginator(domainDecoded) !== originator) return undefined
    const expiryDecoded = parseCanonicalPermissionInteger(
      await this.decryptPermissionTokenText(fields[1]),
      'Permission expiry'
    )
    const basketDecoded = await this.decryptPermissionTokenText(fields[2])
    if (basketDecoded !== basket) return undefined
    return {
      tx: tx.toBEEF(),
      txid,
      outputIndex,
      outputScript: tx.outputs[outputIndex].lockingScript.toHex(),
      satoshis: output.satoshis,
      originator,
      rawOriginator: domainDecoded,
      basketName: basketDecoded,
      expiry: expiryDecoded
    }
  }

  private async parseCertificateTokenOutput(
    result: ListOutputsResult,
    output: ListOutputsResult['outputs'][number],
    expected: {
      originator: string
      privileged: boolean
      verifier: string
      certType: string
      fields: string[]
    }
  ): Promise<PermissionToken | undefined> {
    const source = await this.authenticatedPermissionTokenSource(result, output, 6)
    if (source == null) return undefined
    const { tx, txid, outputIndex } = source
    const [domainRaw, expiryRaw, privRaw, typeRaw, fieldsRaw, verifierRaw] = source.fields
    const domainDecoded = await this.decryptPermissionTokenText(domainRaw)
    if (this.normalizeOriginator(domainDecoded) !== expected.originator) return undefined
    const expiryDecoded = parseCanonicalPermissionInteger(
      await this.decryptPermissionTokenText(expiryRaw),
      'Permission expiry'
    )
    const privileged = parsePermissionBoolean(
      await this.decryptPermissionTokenText(privRaw),
      'Permission privileged flag'
    )
    const certType = await this.decryptPermissionTokenText(typeRaw)
    const verifier = await this.decryptPermissionTokenText(verifierRaw)
    const allFields = parsePermissionCertificateFields(await this.decryptPermissionTokenText(fieldsRaw))
    const metadataMatches =
      privileged === !!expected.privileged && certType === expected.certType && verifier === expected.verifier
    if (!metadataMatches) return undefined
    const availableFields = new Set(allFields)
    if (expected.fields.some(field => !availableFields.has(field))) return undefined
    return {
      tx: tx.toBEEF(),
      txid,
      outputIndex,
      outputScript: tx.outputs[outputIndex].lockingScript.toHex(),
      satoshis: output.satoshis,
      originator: expected.originator,
      rawOriginator: domainDecoded,
      privileged: expected.privileged,
      verifier,
      certType,
      certFields: allFields,
      expiry: expiryDecoded
    }
  }

  /** Parses outpoint string "txid.vout" into [txid, outputIndex]. */
  private parseOutpoint(outpoint: string): [string, number] {
    const match = /^([0-9a-f]{64})\.(0|[1-9]\d*)$/i.exec(outpoint)
    if (match == null) throw new Error('Permission token outpoint is invalid.')
    const outputIndex = Number(match[2])
    if (!Number.isSafeInteger(outputIndex) || outputIndex > 0xffffffff) {
      throw new Error('Permission token outpoint is invalid.')
    }
    return [match[1].toLowerCase(), outputIndex]
  }

  // Coalesce only identical concurrent storage reads. Never retain a decision,
  // decrypted token, failed request or different wallet's result.
  private readonly permissionReads = new Map<string, Promise<ListOutputsResult>>()
  private inventoryRevision = 0

  private requireCurrentInventory(revision: number): void {
    if (revision !== this.inventoryRevision) throw new Error('Permission inventory changed during the request.')
  }

  private checkInventoryRows(page: ListOutputsResult, seen: Set<string>): void {
    for (const out of page.outputs) {
      if (seen.has(out.outpoint) && page.totalOutputs != null)
        throw new Error('Repeated output in permission inventory.')
      seen.add(out.outpoint)
    }
  }

  private async readPermissionPage(args: ListOutputsArgs): Promise<ListOutputsResult> {
    const key = JSON.stringify(args)
    const pending = this.permissionReads.get(key)
    if (pending) return await pending
    const read = this.underlying.listOutputs(args, this.adminOriginator)
    this.permissionReads.set(key, read)
    try {
      return await read
    } finally {
      if (this.permissionReads.get(key) === read) this.permissionReads.delete(key)
    }
  }

  /** Retain each page's own transaction evidence and the existing per-query work bound. */
  private async *permissionPages(basket: string, tags: string[]): AsyncGenerator<ListOutputsResult> {
    const revision = this.inventoryRevision
    const limit = 256
    let offset = 0
    let total: number | undefined
    const seen = new Set<string>()
    do {
      const page = await this.readPermissionPage({
        basket,
        tags,
        tagQueryMode: 'all',
        include: 'entire transactions',
        limit,
        ...(offset ? { offset } : {})
      })
      this.requireCurrentInventory(revision)
      const count = page.outputs.length
      // Legacy providers can omit a total for one short, complete response.
      const expected = page.totalOutputs ?? (offset === 0 && count < limit ? count : -1)
      total ??= expected
      if (
        !Number.isSafeInteger(total) ||
        total > 10000 ||
        expected !== total ||
        count > limit ||
        offset + count > total ||
        (count === 0 && offset !== total)
      ) {
        throw new Error('Incomplete or changing permission inventory.')
      }
      this.checkInventoryRows(page, seen)
      yield page
      this.requireCurrentInventory(revision)
      offset += count
    } while (offset < total)
  }

  private async *permissionRows(
    basket: string,
    origins: Array<string | undefined>,
    tags: (origin?: string) => string[]
  ) {
    for (const origin of origins) {
      for await (const page of this.permissionPages(basket, tags(origin))) {
        for (const output of page.outputs) yield { page, output }
      }
    }
  }

  private async findCurrentPermission(
    basket: string,
    origins: Array<string | undefined>,
    tags: (origin?: string) => string[],
    parse: (
      page: ListOutputsResult,
      output: ListOutputsResult['outputs'][number]
    ) => Promise<PermissionToken | undefined>,
    includeExpired: boolean
  ): Promise<PermissionToken | undefined> {
    let expired: PermissionToken | undefined
    for await (const { page, output } of this.permissionRows(basket, origins, tags)) {
      const token = await parse(page, output)
      if (!token) continue
      if (!this.isTokenExpired(token.expiry!)) return token
      expired ??= token
    }
    return includeExpired ? expired : undefined
  }

  /** Looks for a DPACP permission token matching origin/domain, privileged, protocol, cpty. */
  private async findProtocolToken(
    originator: string,
    privileged: boolean,
    protocolID: WalletProtocol,
    counterparty: string,
    includeExpired: boolean,
    originatorLookupValues?: Array<string | undefined>
  ): Promise<PermissionToken | undefined> {
    const [secLevel, protoName] = protocolID
    const originsToTry = originatorLookupValues?.length ? originatorLookupValues : [originator]

    return await this.findCurrentPermission(
      BASKET_MAP.protocol,
      originsToTry,
      origin => this.protocolTokenTags(origin, privileged, secLevel, protoName, counterparty),
      (page, out) =>
        this.parseProtocolTokenOutput(page, out, {
          originator,
          privileged,
          securityLevel: secLevel,
          protocolName: protoName,
          counterparty
        }),
      includeExpired
    )
  }

  /** Finds ALL DPACP permission tokens matching origin/domain, privileged, protocol, cpty. Never filters by expiry. */
  private async findAllProtocolTokens(
    originator: string,
    privileged: boolean,
    protocolID: WalletProtocol,
    counterparty: string,
    originatorLookupValues?: Array<string | undefined>
  ): Promise<PermissionToken[]> {
    const [secLevel, protoName] = protocolID
    const originsToTry = originatorLookupValues?.length ? originatorLookupValues : [originator]
    const matches: PermissionToken[] = []
    const seen = new Set<string>()

    for await (const { page: result, output: out } of this.permissionRows(BASKET_MAP.protocol, originsToTry, origin =>
      this.protocolTokenTags(origin, privileged, secLevel, protoName, counterparty)
    )) {
      if (seen.has(out.outpoint)) continue
      const token = await this.parseProtocolTokenOutput(result, out, {
        originator,
        privileged,
        securityLevel: secLevel,
        protocolName: protoName,
        counterparty
      })
      if (token == null) continue
      seen.add(out.outpoint)
      matches.push(token)
    }
    return matches
  }

  /** Looks for a DBAP token matching (originator, basket). */
  private async findBasketToken(
    originator: string,
    basket: string,
    includeExpired: boolean,
    originatorLookupValues?: Array<string | undefined>
  ): Promise<PermissionToken | undefined> {
    const originsToTry = originatorLookupValues?.length ? originatorLookupValues : [originator]

    return await this.findCurrentPermission(
      BASKET_MAP.basket,
      originsToTry,
      origin => (origin === undefined ? [`basket ${basket}`] : [`originator ${origin}`, `basket ${basket}`]),
      (page, out) => this.parseBasketTokenOutput(page, out, originator, basket),
      includeExpired
    )
  }

  /** Looks for a DCAP token matching (origin, privileged, verifier, certType, fields subset). */
  private async findCertificateToken(
    originator: string,
    privileged: boolean,
    verifier: string,
    certType: string,
    fields: string[],
    includeExpired: boolean,
    originatorLookupValues?: Array<string | undefined>
  ): Promise<PermissionToken | undefined> {
    const originsToTry = originatorLookupValues?.length ? originatorLookupValues : [originator]

    return await this.findCurrentPermission(
      BASKET_MAP.certificate,
      originsToTry,
      origin => [
        ...(origin === undefined ? [] : [`originator ${origin}`]),
        `privileged ${!!privileged}`,
        `type ${certType}`,
        `verifier ${verifier}`
      ],
      (page, out) =>
        this.parseCertificateTokenOutput(page, out, { originator, privileged, verifier, certType, fields }),
      includeExpired
    )
  }

  /** Looks for a DSAP token matching origin, returning the first one found. */
  private async findSpendingToken(
    originator: string,
    originatorLookupValues?: Array<string | undefined>
  ): Promise<PermissionToken | undefined> {
    // Reviewed updates may supply only the previously recorded tags. A legacy
    // grant on another port of the same host is still a standing limit.
    const { normalized, lookupValues } = this.prepareOriginator(originator)
    const originsToTry = Array.from(new Set([...(originatorLookupValues ?? []), ...lookupValues]))

    for await (const { page: result, output: out } of this.permissionRows(BASKET_MAP.spending, originsToTry, origin =>
      origin === undefined ? [] : [`originator ${origin}`]
    )) {
      const source = await this.authenticatedPermissionTokenSource(result, out, 2)
      if (source == null) continue
      const { tx, txid, outputIndex, fields } = source
      const domainRaw = fields[0]
      const amtRaw = fields[1]

      const domainDecoded = await this.decryptPermissionTokenText(domainRaw)
      const normalizedDomain = this.normalizeOriginator(domainDecoded)
      if (normalizedDomain !== normalized) continue
      const authorizedAmount = parseCanonicalPermissionInteger(
        await this.decryptPermissionTokenText(amtRaw),
        'Permission spending amount',
        MAX_MONEY_SATOSHIS
      )

      return {
        tx: tx.toBEEF(),
        txid,
        outputIndex,
        outputScript: tx.outputs[outputIndex].lockingScript.toHex(),
        satoshis: out.satoshis,
        originator: normalized,
        rawOriginator: domainDecoded,
        authorizedAmount,
        expiry: 0 // Not time-limited, monthly authorization
      }
    }
    return undefined
  }

  /**
   * Returns the current month and year in UTC as a string in the format "YYYY-MM".
   *
   * @returns {string} The current month and year in UTC.
   */
  private getCurrentMonthYearUTC(): string {
    const now = new Date()
    const year = now.getUTCFullYear()
    const month = (now.getUTCMonth() + 1).toString().padStart(2, '0') // Ensure 2-digit month
    return `${year}-${month}`
  }

  /**
   * Returns spending for an originator in the current calendar month.
   *
   * `excludeReference` omits one already-stored action, looked up by its
   * BRC-153 reference. createAction writes that action before authorization, so
   * the monthly check would otherwise count it twice. Every other labeled
   * action still counts. A call that omits `excludeReference` counts every
   * labeled action, including one another check is authorizing.
   */
  public async querySpentSince(token: PermissionToken, excludeReference?: string): Promise<number> {
    return await this.queryOriginatorSpend(token, excludeReference)
  }

  private async queryOriginatorSpend(
    token: Pick<PermissionToken, 'originator' | 'rawOriginator'>,
    excludeReference?: string
  ): Promise<number> {
    const reference = typeof excludeReference === 'string' && excludeReference !== '' ? excludeReference : undefined
    const labelOrigins = this.buildOriginatorLookupValues(token.rawOriginator, token.originator)
    // Originator variants are separate histories. Each query starts only after
    // the previous total is known, so one failure does not start the next.
    const included = await labelOrigins.reduce(
      async (pendingTotal, labelOrigin) => (await pendingTotal) + (await this.sumOriginatorMonthSatoshis(labelOrigin)),
      Promise.resolve(0)
    )
    if (reference == null) return included
    const excludedSatoshis = await this.labeledActionSatoshis(labelOrigins, reference)
    // Stored spend satoshis are negative. Adding them removes that action from
    // the positive total. An action that is not in this month's labels is left
    // in the total, which keeps the check strict.
    return excludedSatoshis == null ? included : included + excludedSatoshis
  }

  /** Pages one originator's current-month actions and returns their net satoshis. */
  private async sumOriginatorMonthSatoshis(labelOrigin: string): Promise<number> {
    let total = 0
    let offset = 0
    let totalActions = 0
    do {
      const page = await this.listMonthlyActions(labelOrigin, offset)
      for (const action of page.actions) total -= action.satoshis
      offset += page.actions.length
      totalActions = page.totalActions
      // A provider that reports more results but returns an empty page must
      // not trap the wallet in an infinite accounting loop.
      if (page.actions.length === 0) break
    } while (offset < totalActions)
    return total
  }

  /**
   * Satoshis of the single labeled action with this reference, or undefined
   * when it is absent or the lookup is ambiguous.
   */
  private async labeledActionSatoshis(labelOrigins: string[], reference: string): Promise<number | undefined> {
    const referenceLabel = makeBrc153ReferenceLabel(reference)
    const located = await labelOrigins.reduce(
      async (pending, labelOrigin) => {
        const prior = await pending
        if (prior !== 'searching') return prior
        const page = await this.listMonthlyActions(labelOrigin, 0, referenceLabel)
        if (page.actions.length > 1) return 'ambiguous' as const
        if (page.actions.length === 1) return page.actions[0].satoshis
        return prior
      },
      Promise.resolve('searching' as number | 'searching' | 'ambiguous')
    )
    return typeof located === 'number' ? located : undefined
  }

  private listMonthlyActions(
    labelOrigin: string,
    offset: number,
    referenceLabel?: string
  ): ReturnType<WalletInterface['listActions']> {
    const labels = [`admin originator ${labelOrigin}`, `admin month ${this.getCurrentMonthYearUTC()}`]
    if (referenceLabel != null) labels.push(referenceLabel)
    const args: ListActionsArgs = {
      labels,
      labelQueryMode: 'all',
      // The reference lookup must be able to see a second row and refuse it.
      limit: referenceLabel == null ? 10000 : 2,
      offset
    }
    return this.underlying.listActions(args, this.adminOriginator)
  }

  /* ---------------------------------------------------------------------
   *  5) CREATE / RENEW / REVOKE PERMISSION TOKENS ON CHAIN
   * --------------------------------------------------------------------- */

  /**
   * Creates a brand-new permission token as a single-output PushDrop script in the relevant admin basket.
   *
   * The main difference between each type of token is in the "fields" we store in the PushDrop script.
   *
   * @param r        The permission request
   * @param expiry   The expiry epoch time
   * @param amount   For DSAP, the authorized spending limit
   */
  private async createPermissionOnChain(r: PermissionRequest, expiry: number, amount?: number): Promise<void> {
    const normalizedOriginator = this.normalizeOriginator(r.originator) || r.originator
    r.originator = normalizedOriginator
    const basketName = BASKET_MAP[r.type]
    if (!basketName) return

    // Build the array of encrypted fields for the PushDrop script
    const fields: number[][] = await this.buildPushdropFields(r, expiry, amount)

    // Construct the script. We do a simple P2PK check. We ask `PushDrop.lock(...)`
    // to create a script with a single OP_CHECKSIG verifying ownership to redeem.
    const script = await new PushDrop(this.underlying).lock(
      fields,
      WalletPermissionsManager.PERM_TOKEN_ENCRYPTION_PROTOCOL,
      '1',
      'self',
      true,
      true
    )

    // Create tags
    const tags = this.buildTagsForRequest(r)

    // Build a transaction with exactly one output, no explicit inputs since the wallet
    // can internally fund it from its balance.
    await this.completePermissionTokenAction({
      description: `Grant ${r.type} permission`,
      outputs: [
        {
          lockingScript: script.toHex(),
          satoshis: 1,
          outputDescription: `${r.type} permission token`,
          basket: basketName,
          tags
        }
      ],
      options: {
        // Permission persistence must not inherit network-broadcast latency.
        // The managed-change planner keeps the queued output available as a
        // last-resort funding source for the resumed request.
        acceptDelayedBroadcast: true
      }
    })
  }

  private async mapWithConcurrency<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    if (items.length === 0) return []
    const results: R[] = Array.from({ length: items.length })
    let i = 0
    const worker = async () => {
      while (true) {
        const idx = i++
        if (idx >= items.length) return
        results[idx] = await fn(items[idx])
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => awaitFromSync(() => worker())))
    return results
  }

  private async runBestEffortBatches<T, R>(
    items: T[],
    chunkSize: number,
    runChunk: (chunk: T[]) => Promise<R[]>,
    strict = false
  ): Promise<R[]> {
    if (items.length === 0) return []
    const out: R[] = []
    for (let i = 0; i < items.length; i += chunkSize) {
      const chunk = items.slice(i, i + chunkSize)
      out.push(...(strict ? await runChunk(chunk) : await this.runBestEffortChunk(chunk, runChunk)))
    }
    return out
  }

  private async runBestEffortChunk<T, R>(chunk: T[], runChunk: (chunk: T[]) => Promise<R[]>): Promise<R[]> {
    try {
      return await runChunk(chunk)
    } catch (error) {
      if (this.uncertainSubmissionErrors.has(error as object)) throw error
      if (chunk.length <= 1) {
        return []
      }
      const mid = Math.ceil(chunk.length / 2)
      const left = await this.runBestEffortChunk(chunk.slice(0, mid), runChunk)
      const right = await this.runBestEffortChunk(chunk.slice(mid), runChunk)
      return [...left, ...right]
    }
  }

  private async buildPermissionOutput(
    r: PermissionRequest,
    expiry: number,
    amount?: number
  ): Promise<{
    output: { lockingScript: string; satoshis: number; outputDescription: string; basket: string; tags: string[] }
    request: PermissionRequest
  }> {
    const normalizedOriginator = this.normalizeOriginator(r.originator) || r.originator
    r.originator = normalizedOriginator
    const basketName = BASKET_MAP[r.type]
    if (!basketName) {
      throw new Error(`Unsupported permission type: ${r.type}`)
    }
    const fields: number[][] = await this.buildPushdropFields(r, expiry, amount)
    const script = await new PushDrop(this.underlying).lock(
      fields,
      WalletPermissionsManager.PERM_TOKEN_ENCRYPTION_PROTOCOL,
      '1',
      'self',
      true,
      true
    )
    const tags = this.buildTagsForRequest(r)
    return {
      request: r,
      output: {
        lockingScript: script.toHex(),
        satoshis: 1,
        outputDescription: `${r.type} permission token`,
        basket: basketName,
        tags
      }
    }
  }

  private async createPermissionTokensBestEffort(
    items: Array<{ request: PermissionRequest; expiry: number; amount?: number }>,
    strict = false
  ): Promise<PermissionRequest[]> {
    const CHUNK = 25
    return await this.runBestEffortBatches(
      items,
      CHUNK,
      async chunk => {
        const built = await this.mapWithConcurrency(chunk, 8, c =>
          awaitFromSync(() => this.buildPermissionOutput(c.request, c.expiry, c.amount))
        )
        await this.completePermissionTokenAction({
          description: `Grant ${built.length} permissions`,
          outputs: built.map(b => b.output),
          options: { acceptDelayedBroadcast: true }
        })
        return built.map(b => b.request)
      },
      strict
    )
  }

  private renewalInputs(tokens: PermissionToken[]): Pick<CreateActionArgs, 'inputs' | 'inputBEEF'> {
    if (!tokens.length) return {}
    const inputBeef = new Beef()
    for (const token of tokens) inputBeef.mergeBeef(Beef.fromBinaryStrict(token.tx))
    return {
      inputBEEF: inputBeef.toBinary(),
      inputs: tokens.map((token, i) => ({
        outpoint: `${token.txid}.${token.outputIndex}`,
        unlockingScriptLength: 73,
        inputDescription: `Consume old permission token #${i + 1}`
      }))
    }
  }

  private async renewPermissionTokensBestEffort(
    items: Array<{ oldToken: PermissionToken; request: PermissionRequest; expiry: number; amount?: number }>,
    strict = false
  ): Promise<PermissionRequest[]> {
    const CHUNK = 15
    return await this.runBestEffortBatches(
      items,
      CHUNK,
      async chunk => {
        const built = await this.mapWithConcurrency(chunk, 8, c =>
          awaitFromSync(() => this.buildPermissionOutput(c.request, c.expiry, c.amount))
        )

        const tokens = chunk.map(item => item.oldToken)
        await this.completePermissionTokenAction(
          {
            description: `Renew ${chunk.length} permissions`,
            ...this.renewalInputs(tokens),
            outputs: built.map(b => b.output),
            options: {
              acceptDelayedBroadcast: true,
              randomizeOutputs: false,
              signAndProcess: false
            }
          },
          tokens
        )
        return built.map(b => b.request)
      },
      strict
    )
  }

  private permissionTokenInputSigners(
    tokens: PermissionToken[]
  ): NonNullable<NonNullable<Parameters<typeof completeBoundAction>[2]>['inputSigners']> {
    const inputSigners = Object.create(null) as NonNullable<
      NonNullable<Parameters<typeof completeBoundAction>[2]>['inputSigners']
    >
    const pushdrop = new PushDrop(this.underlying)
    for (const token of tokens) {
      const outpoint = `${token.txid}.${token.outputIndex}`
      const unlocker = pushdrop.unlock(
        WalletPermissionsManager.PERM_TOKEN_ENCRYPTION_PROTOCOL,
        '1',
        'self',
        'all',
        false,
        1,
        LockingScript.fromHex(token.outputScript)
      )
      inputSigners[outpoint] = (transaction, inputIndex) => awaitFromSync(() => unlocker.sign(transaction, inputIndex))
    }
    return inputSigners
  }

  private async completePermissionTokenAction(
    args: CreateActionArgs,
    tokens: PermissionToken[] = [],
    review?: PermissionActionReview
  ): Promise<Transaction> {
    const inputSigners = this.permissionTokenInputSigners(tokens)
    if (!review) return await completeBoundAction(this, args, { inputSigners }, this.adminOriginator)
    if (
      Reflect.get(completeBoundAction, 'reviewVersion') !== 1 ||
      typeof review.confirm !== 'function' ||
      typeof review.beforeSubmit !== 'function'
    )
      throw new Error('Wallet action review is unavailable.')
    let quote: Readonly<ActionCost> | undefined
    let cancelled: (Error & { code: string }) | undefined
    const wallet = {
      createAction: this.createAction.bind(this),
      signAction: async (request: SignActionArgs) => {
        const cost = quote
        if (!cost || request.reference !== cost.reference) throw new Error('Missing or changed review reference.')
        return await this.signReviewedAction(request, this.adminOriginator, async () => {
          if ((await review.beforeSubmit(cost)) !== true) throw new Error('Permission review is no longer current.')
        })
      },
      abortAction: async (request: { reference: string }) => {
        const status = await this.abortAction(request, this.adminOriginator)
        if (cancelled && status.aborted) {
          cancelled.code = 'PERMISSION_ACTION_CANCELLED'
          cancelled.message = 'Permission change cancelled.'
        }
        return status
      }
    }
    return await completeBoundAction(
      wallet,
      { ...args, labels: review.label ? [review.label] : [], options: { ...args.options, signAndProcess: false } },
      {
        inputSigners,
        abortAfterSignFailure: false,
        authorizeAdditionalOutputs: result => {
          quote = readActionCost(result, args.outputs?.length ?? 0, tokens.length)
          const approved = getActionOutputAuthorizations(result)
          const partial = Transaction.fromAtomicBEEF(result.signableTransaction!.tx)
          const marker =
            !args.outputs?.length &&
            approved.length === 0 &&
            partial.outputs.length === 1 &&
            partial.outputs[0].satoshis === 0 &&
            partial.outputs[0].lockingScript.toHex() === '006a0142'
          if (!marker && partial.outputs.length !== approved.length + (args.outputs?.length ?? 0)) {
            throw new Error('Permission action includes an unverified output.')
          }
          return approved
        },
        onSignable: async (reference, _tx, networkFee) => {
          if (!quote || quote.reference !== reference || quote.networkFee !== networkFee)
            throw new Error('Permission action quote changed.')
          if ((await review.confirm(quote)) !== true) {
            cancelled = Object.assign(new Error('Cannot confirm cancellation of the permission change.'), {
              code: 'PERMISSION_ABORT_UNCONFIRMED'
            })
            throw cancelled
          }
        }
      },
      this.adminOriginator
    )
  }

  private async coalescePermissionTokens(
    oldTokens: PermissionToken[],
    newScript: LockingScript,
    opts?: {
      tags?: string[]
      basket?: string
      description?: string
    }
  ): Promise<string> {
    if (!oldTokens?.length) throw new Error('No permission tokens to coalesce')
    if (oldTokens.length < 2) throw new Error('Need at least 2 tokens to coalesce')
    // 1) Create a signable action with N inputs and a single renewed output
    // Merge all input token BEEFs into a single BEEF structure
    const inputBeef = new Beef()
    for (const token of oldTokens) {
      inputBeef.mergeBeef(Beef.fromBinaryStrict(token.tx))
    }

    const transaction = await this.completePermissionTokenAction(
      {
        description: opts?.description ?? `Coalesce ${oldTokens.length} permission tokens`,
        inputBEEF: inputBeef.toBinary(),
        inputs: oldTokens.map((t, i) => ({
          outpoint: `${t.txid}.${t.outputIndex}`,
          unlockingScriptLength: 74,
          inputDescription: `Consume permission token #${i + 1}`
        })),
        outputs: [
          {
            lockingScript: newScript.toHex(),
            satoshis: 1,
            outputDescription: 'Renewed permission token',
            ...(opts?.basket ? { basket: opts.basket } : {}),
            ...(opts?.tags == null ? {} : { tags: opts.tags })
          }
        ],
        options: {
          acceptDelayedBroadcast: true,
          randomizeOutputs: false,
          signAndProcess: false
        }
      },
      oldTokens
    )
    return transaction.id('hex')
  }

  /**
   * Renews a permission token by spending the old token as input and creating a new token output.
   * This invalidates the old token and replaces it with a new one.
   *
   * @param oldToken The old token to consume
   * @param r        The permission request being renewed
   * @param newExpiry The new expiry epoch time
   * @param newAmount For DSAP, the new authorized amount
   */
  private async renewPermissionOnChain(
    oldToken: PermissionToken,
    r: PermissionRequest,
    newExpiry: number,
    newAmount?: number
  ): Promise<void> {
    r.originator = this.normalizeOriginator(r.originator) || r.originator
    // 1) build new fields
    const newFields = await this.buildPushdropFields(r, newExpiry, newAmount)

    // 2) new script
    const newScript = await new PushDrop(this.underlying).lock(
      newFields,
      WalletPermissionsManager.PERM_TOKEN_ENCRYPTION_PROTOCOL,
      '1',
      'self',
      true,
      true
    )
    const tags = this.buildTagsForRequest(r)
    // Check if there are multiple old tokens for the same parameters (shouldn't usually happen)
    const oldTokens = await this.findAllProtocolTokens(
      oldToken.originator,
      oldToken.privileged!,
      [oldToken.securityLevel!, oldToken.protocol!],
      oldToken.counterparty!,
      this.buildOriginatorLookupValues(oldToken.rawOriginator, oldToken.originator)
    )

    // If so, coalesce them into a single token first, to avoid bloat
    if (oldTokens.length > 1) {
      await this.coalescePermissionTokens(oldTokens, newScript, {
        tags,
        basket: BASKET_MAP[r.type],
        description: `Coalesce ${r.type} permission tokens`
      })
    } else {
      // Otherwise, just proceed with the single-token renewal
      // 3) For BRC-100, we do a "createAction" with a partial input referencing oldToken
      //    plus a single new output. We'll hydrate the template, then signAction for the wallet to finalize.
      const oldOutpoint = `${oldToken.txid}.${oldToken.outputIndex}`
      await this.completePermissionTokenAction(
        {
          description: `Renew ${r.type} permission`,
          inputBEEF: oldToken.tx,
          inputs: [
            {
              outpoint: oldOutpoint,
              unlockingScriptLength: 73, // length of signature
              inputDescription: `Consume old ${r.type} token`
            }
          ],
          outputs: [
            {
              lockingScript: newScript.toHex(),
              satoshis: 1,
              outputDescription: `Renewed ${r.type} permission token`,
              basket: BASKET_MAP[r.type],
              tags
            }
          ],
          options: {
            acceptDelayedBroadcast: true
          }
        },
        [oldToken]
      )
    }
  }

  /**
   * Builds the encrypted array of fields for a PushDrop permission token
   * (protocol / basket / certificate / spending).
   */
  private async buildPushdropFields(r: PermissionRequest, expiry: number, amount?: number): Promise<number[][]> {
    switch (r.type) {
      case 'protocol': {
        const [secLevel, protoName] = r.protocolID!
        const counterparty = secLevel === 2 ? (r.counterparty ?? 'self') : ''
        return [
          await this.encryptPermissionTokenField(r.originator), // domain
          await this.encryptPermissionTokenField(String(expiry)), // expiry
          await this.encryptPermissionTokenField(r.privileged === true ? 'true' : 'false'),
          await this.encryptPermissionTokenField(String(secLevel)),
          await this.encryptPermissionTokenField(protoName),
          await this.encryptPermissionTokenField(counterparty)
        ]
      }
      case 'basket': {
        return [
          await this.encryptPermissionTokenField(r.originator),
          await this.encryptPermissionTokenField(String(expiry)),
          await this.encryptPermissionTokenField(r.basket!)
        ]
      }
      case 'certificate': {
        const { certType, fields, verifier } = r.certificate!
        return [
          await this.encryptPermissionTokenField(r.originator),
          await this.encryptPermissionTokenField(String(expiry)),
          await this.encryptPermissionTokenField(r.privileged ? 'true' : 'false'),
          await this.encryptPermissionTokenField(certType),
          await this.encryptPermissionTokenField(JSON.stringify(fields)),
          await this.encryptPermissionTokenField(verifier)
        ]
      }
      case 'spending': {
        // DSAP
        const authAmt = amount ?? (r.spending?.satoshis || 0)
        return [
          await this.encryptPermissionTokenField(r.originator),
          await this.encryptPermissionTokenField(String(authAmt))
        ]
      }
    }
  }

  /**
   * Helper to build an array of tags for the new output, matching the user request's
   * origin, basket, privileged, protocol name, etc.
   */
  private buildTagsForRequest(r: PermissionRequest): string[] {
    const tags: string[] = [`originator ${r.originator}`]
    switch (r.type) {
      case 'protocol': {
        tags.push(
          `privileged ${!!r.privileged}`,
          `protocolName ${r.protocolID![1]}`,
          `protocolSecurityLevel ${r.protocolID![0]}`
        )
        if (r.protocolID![0] === 2) {
          tags.push(`counterparty ${r.counterparty ?? 'self'}`)
        }
        break
      }
      case 'basket': {
        tags.push(`basket ${r.basket}`)
        break
      }
      case 'certificate': {
        tags.push(
          `privileged ${!!r.privileged}`,
          `type ${r.certificate!.certType}`,
          `verifier ${r.certificate!.verifier}`
        )
        break
      }
      case 'spending': {
        // Only 'originator' is strictly required as a tag.
        break
      }
    }
    return tags
  }

  /* ---------------------------------------------------------------------
   *  6) PUBLIC "LIST/HAS/REVOKE" METHODS
   * --------------------------------------------------------------------- */

  /**
   * Lists all protocol permission tokens (DPACP) with optional filters.
   * @param originator Optional originator domain to filter by
   * @param privileged Optional boolean to filter by privileged status
   * @param protocolName Optional protocol name to filter by
   * @param protocolSecurityLevel Optional protocol security level to filter by
   * @param counterparty Optional counterparty to filter by
   * @returns Array of permission tokens that match the filter criteria
   */
  public async listProtocolPermissions({
    originator,
    privileged,
    protocolName,
    protocolSecurityLevel,
    counterparty
  }: {
    originator?: string
    privileged?: boolean
    protocolName?: string
    protocolSecurityLevel?: number
    counterparty?: string
  } = {}): Promise<PermissionToken[]> {
    const baseTags = this.buildProtocolFilterTags({ privileged, protocolName, protocolSecurityLevel, counterparty })
    const originFilter = originator ? this.prepareOriginator(originator) : undefined
    const originVariants = originFilter == null ? [undefined] : originFilter.lookupValues
    const seen = new Set<string>()
    const tokens: PermissionToken[] = []

    for (const originTag of originVariants) {
      const tags = originTag != null ? [...baseTags, `originator ${originTag}`] : [...baseTags]
      for await (const result of this.permissionPages(BASKET_MAP.protocol, tags)) {
        await this.collectProtocolTokens(result, originFilter, seen, tokens)
      }
    }
    return tokens.filter(
      token =>
        (privileged === undefined || token.privileged === privileged) &&
        (protocolName === undefined || token.protocol === protocolName) &&
        (protocolSecurityLevel === undefined || token.securityLevel === protocolSecurityLevel) &&
        (counterparty === undefined || token.counterparty === counterparty)
    )
  }

  /** Builds the base tag array for protocol permission listing. */
  private buildProtocolFilterTags({
    privileged,
    protocolName,
    protocolSecurityLevel,
    counterparty
  }: {
    privileged?: boolean
    protocolName?: string
    protocolSecurityLevel?: number
    counterparty?: string
  }): string[] {
    const tags: string[] = []
    if (privileged !== undefined) tags.push(`privileged ${!!privileged}`)
    if (protocolName) tags.push(`protocolName ${protocolName}`)
    if (protocolSecurityLevel !== undefined) tags.push(`protocolSecurityLevel ${protocolSecurityLevel}`)
    if (counterparty) tags.push(`counterparty ${counterparty}`)
    return tags
  }

  /** Decodes and appends protocol permission tokens from a listOutputs result. */
  private async collectProtocolTokens(
    result: Awaited<ReturnType<WalletInterface['listOutputs']>>,
    originFilter: ReturnType<WalletPermissionsManager['prepareOriginator']> | undefined,
    seen: Set<string>,
    tokens: PermissionToken[]
  ): Promise<void> {
    for (const out of result.outputs) {
      if (seen.has(out.outpoint)) continue
      const source = await this.authenticatedPermissionTokenSource(result, out, 6)
      if (source == null) continue
      const { tx, txid, outputIndex } = source
      const f = await this.decryptProtocolTokenFields(source.fields)
      const normalizedDomain = this.normalizeOriginator(f.domainDecoded)
      if (originFilter != null && normalizedDomain !== originFilter.normalized) continue
      seen.add(out.outpoint)
      tokens.push({
        tx: tx.toBEEF(),
        txid,
        outputIndex,
        outputScript: tx.outputs[outputIndex].lockingScript.toHex(),
        satoshis: out.satoshis,
        originator: normalizedDomain,
        rawOriginator: f.domainDecoded,
        expiry: f.expiryDecoded,
        privileged: f.privDecoded,
        securityLevel: f.secLevelDecoded,
        protocol: f.protoNameDecoded,
        counterparty: f.cptyDecoded
      })
    }
  }

  /**
   * Returns true if the originator already holds a valid unexpired protocol permission.
   * This calls `ensureProtocolPermission` with `seekPermission=false`, so it won't prompt.
   * Like the other has* checks it can wait on an existing mint and returns false on lookup failure.
   * Hosts should discard stale results after a profile or site change.
   */
  public async hasProtocolPermission(params: {
    originator: string
    privileged: boolean
    protocolID: WalletProtocol
    counterparty: string
  }): Promise<boolean> {
    try {
      await this.ensureProtocolPermission({
        ...params,
        reason: 'hasProtocolPermission',
        seekPermission: false,
        usageType: 'generic'
      })
      return true
    } catch {
      return false
    }
  }

  /**
   * Lists basket permission tokens (DBAP) for a given originator or basket (or for all if not specified).
   * @param params.originator Optional originator to filter by
   * @param params.basket Optional basket name to filter by
   * @returns Array of permission tokens that match the filter criteria
   */
  public async listBasketAccess(params: { originator?: string; basket?: string } = {}): Promise<PermissionToken[]> {
    const basketName = BASKET_MAP.basket
    const baseTags: string[] = []

    if (params.basket) {
      baseTags.push(`basket ${params.basket}`)
    }

    const originFilter = params.originator ? this.prepareOriginator(params.originator) : undefined
    const originVariants = originFilter == null ? [undefined] : originFilter.lookupValues
    const seen = new Set<string>()
    const tokens: PermissionToken[] = []

    for (const originTag of originVariants) {
      const tags = [...baseTags]
      if (originTag) {
        tags.push(`originator ${originTag}`)
      }
      for await (const result of this.permissionPages(basketName, tags)) {
        await this.collectBasketTokens(result, originFilter, seen, tokens)
      }
    }
    return params.basket == null ? tokens : tokens.filter(token => token.basketName === params.basket)
  }

  /** Decodes and appends basket permission tokens from a listOutputs result. */
  private async collectBasketTokens(
    result: Awaited<ReturnType<WalletInterface['listOutputs']>>,
    originFilter: ReturnType<WalletPermissionsManager['prepareOriginator']> | undefined,
    seen: Set<string>,
    tokens: PermissionToken[]
  ): Promise<void> {
    for (const out of result.outputs) {
      if (seen.has(out.outpoint)) continue
      const source = await this.authenticatedPermissionTokenSource(result, out, 3)
      if (source == null) continue
      const { tx, txid, outputIndex } = source
      const [domainRaw, expiryRaw, basketRaw] = source.fields
      const domainDecoded = await this.decryptPermissionTokenText(domainRaw)
      const normalizedDomain = this.normalizeOriginator(domainDecoded)
      if (originFilter != null && normalizedDomain !== originFilter.normalized) continue
      const expiryDecoded = parseCanonicalPermissionInteger(
        await this.decryptPermissionTokenText(expiryRaw),
        'Permission expiry'
      )
      const basketDecoded = await this.decryptPermissionTokenText(basketRaw)
      seen.add(out.outpoint)
      tokens.push({
        tx: tx.toBEEF(),
        txid,
        outputIndex,
        satoshis: out.satoshis,
        outputScript: tx.outputs[outputIndex].lockingScript.toHex(),
        originator: normalizedDomain,
        rawOriginator: domainDecoded,
        basketName: basketDecoded,
        expiry: expiryDecoded
      })
    }
  }

  /**
   * Returns `true` if the originator already holds a valid unexpired basket permission for `basket`.
   */
  public async hasBasketAccess(params: {
    originator: string
    basket: string
    usageType?: BasketUsage
  }): Promise<boolean> {
    try {
      await this.ensureBasketAccess({
        originator: params.originator,
        basket: params.basket,
        seekPermission: false,
        usageType: params.usageType ?? 'insertion'
      })
      return true
    } catch {
      return false
    }
  }

  /**
   * Lists spending authorization tokens (DSAP) for a given originator (or all).
   */
  public async listSpendingAuthorizations(params: { originator?: string }): Promise<PermissionToken[]> {
    const filter = params.originator == null ? undefined : this.prepareOriginator(params.originator)
    const origins = filter?.lookupValues ?? [undefined]
    const seen = new Set<string>()
    const tokens: PermissionToken[] = []
    for await (const { page, output } of this.permissionRows(BASKET_MAP.spending, origins, origin =>
      origin === undefined ? [] : [`originator ${origin}`]
    )) {
      const source = await this.authenticatedPermissionTokenSource(page, output, 2)
      if (source == null) continue
      const { tx, txid, outputIndex, fields } = source
      const outpoint = `${txid}.${outputIndex}`
      if (seen.has(outpoint)) continue
      const domain = await this.decryptPermissionTokenText(fields[0])
      if (filter && this.normalizeOriginator(domain) !== filter.normalized) continue
      const authorizedAmount = parseCanonicalPermissionInteger(
        await this.decryptPermissionTokenText(fields[1]),
        'Permission spending amount',
        MAX_MONEY_SATOSHIS
      )
      seen.add(outpoint)
      tokens.push({
        tx: tx.toBEEF(),
        txid,
        outputIndex,
        satoshis: output.satoshis,
        outputScript: tx.outputs[outputIndex].lockingScript.toHex(),
        originator: domain,
        authorizedAmount,
        expiry: 0
      })
    }
    return tokens
  }

  /**
   * Returns `true` if the originator already holds a valid spending authorization token
   * with enough available monthly spend. We do not prompt (seekPermission=false).
   */
  public async hasSpendingAuthorization(params: { originator: string; satoshis: number }): Promise<boolean> {
    try {
      await this.ensureSpendingAuthorization({
        originator: params.originator,
        satoshis: params.satoshis,
        seekPermission: false
      })
      return true
    } catch {
      return false
    }
  }

  /**
   * Lists certificate permission tokens (DCAP) with optional filters.
   * @param originator Optional originator domain to filter by
   * @param privileged Optional boolean to filter by privileged status
   * @param certType Optional certificate type to filter by
   * @param verifier Optional verifier to filter by
   * @returns Array of permission tokens that match the filter criteria
   */
  public async listCertificateAccess(
    params: {
      originator?: string
      privileged?: boolean
      certType?: Base64String
      verifier?: PubKeyHex
    } = {}
  ): Promise<PermissionToken[]> {
    const baseTags: string[] = []
    if (params.privileged !== undefined) baseTags.push(`privileged ${!!params.privileged}`)
    if (params.certType) baseTags.push(`type ${params.certType}`)
    if (params.verifier) baseTags.push(`verifier ${params.verifier}`)

    const originFilter = params.originator ? this.prepareOriginator(params.originator) : undefined
    const originVariants = originFilter == null ? [undefined] : originFilter.lookupValues
    const seen = new Set<string>()
    const tokens: PermissionToken[] = []

    for (const originTag of originVariants) {
      const tags = originTag != null ? [...baseTags, `originator ${originTag}`] : [...baseTags]
      for await (const result of this.permissionPages(BASKET_MAP.certificate, tags)) {
        await this.collectCertificateTokens(result, originFilter, seen, tokens)
      }
    }
    return tokens.filter(
      token =>
        (params.privileged === undefined || token.privileged === params.privileged) &&
        (params.certType === undefined || token.certType === params.certType) &&
        (params.verifier === undefined || token.verifier === params.verifier)
    )
  }

  /** Decodes and appends certificate permission tokens from a listOutputs result. */
  private async collectCertificateTokens(
    result: Awaited<ReturnType<WalletInterface['listOutputs']>>,
    originFilter: ReturnType<WalletPermissionsManager['prepareOriginator']> | undefined,
    seen: Set<string>,
    tokens: PermissionToken[]
  ): Promise<void> {
    for (const out of result.outputs) {
      if (seen.has(out.outpoint)) continue
      const source = await this.authenticatedPermissionTokenSource(result, out, 6)
      if (source == null) continue
      const { tx, txid, outputIndex } = source
      const [domainRaw, expiryRaw, privRaw, typeRaw, fieldsRaw, verifierRaw] = source.fields
      const domainDecoded = await this.decryptPermissionTokenText(domainRaw)
      const normalizedDomain = this.normalizeOriginator(domainDecoded)
      if (originFilter != null && normalizedDomain !== originFilter.normalized) continue
      const expiryDecoded = parseCanonicalPermissionInteger(
        await this.decryptPermissionTokenText(expiryRaw),
        'Permission expiry'
      )
      const privDecoded = parsePermissionBoolean(
        await this.decryptPermissionTokenText(privRaw),
        'Permission privileged flag'
      )
      const typeDecoded = await this.decryptPermissionTokenText(typeRaw)
      const verifierDec = await this.decryptPermissionTokenText(verifierRaw)
      const allFields = parsePermissionCertificateFields(await this.decryptPermissionTokenText(fieldsRaw))
      seen.add(out.outpoint)
      tokens.push({
        tx: tx.toBEEF(),
        txid,
        outputIndex,
        satoshis: out.satoshis,
        outputScript: tx.outputs[outputIndex].lockingScript.toHex(),
        originator: normalizedDomain,
        rawOriginator: domainDecoded,
        privileged: privDecoded,
        certType: typeDecoded,
        certFields: allFields,
        verifier: verifierDec,
        expiry: expiryDecoded
      })
    }
  }

  /**
   * Returns `true` if the originator already holds a valid unexpired certificate access
   * for the given certType/fields. Does not prompt the user.
   */
  public async hasCertificateAccess(params: {
    originator: string
    privileged: boolean
    verifier: string
    certType: string
    fields: string[]
  }): Promise<boolean> {
    try {
      await this.ensureCertificateAccess({
        originator: params.originator,
        privileged: params.privileged,
        verifier: params.verifier,
        certType: params.certType,
        fields: params.fields,
        seekPermission: false,
        usageType: 'disclosure'
      })
      return true
    } catch {
      return false
    }
  }

  public async revokePermissions(
    oldTokens: PermissionToken[],
    review?: PermissionActionReview
  ): Promise<PermissionToken[]> {
    if (review !== undefined) {
      if (!review || oldTokens.length > 15) throw new Error('Review at most 15 permissions at once.')
      const selected = oldTokens.map(token => ({ ...token, tx: [...token.tx] }))
      await this.verifyPermissionInputs(selected)
      await this.revokePermissionTokensChunk(selected, review)
      this.clearTokenSessions(selected)
      return selected
    }
    return await this.revokePermissionTokensBestEffort(oldTokens)
  }

  /** Revoke only the authority represented by this token. An app-wide reset is explicit. */
  private tokenScope(token: PermissionToken): PermissionRequest | undefined {
    const originator = this.normalizeOriginator(token.originator)
    const privileged = token.privileged ?? false
    if (token.basketName !== undefined) return { type: 'basket', originator, basket: token.basketName }
    if (token.certType !== undefined && token.verifier !== undefined && token.certFields !== undefined) {
      return {
        type: 'certificate',
        originator,
        privileged,
        certificate: { verifier: token.verifier, certType: token.certType, fields: token.certFields }
      }
    }
    if (token.protocol !== undefined && token.securityLevel !== undefined) {
      return {
        type: 'protocol',
        originator,
        privileged,
        protocolID: [token.securityLevel, token.protocol],
        counterparty: token.securityLevel === 1 ? '' : token.counterparty
      }
    }
    // DSAP has neither cached nor session grants. A new payment is an independent decision.
    return undefined
  }

  private matchesTokenPrompt(request: PromptRequest, scope: PermissionRequest, key: string): boolean {
    if (request.originator !== scope.originator) return false
    if ('type' in request) return this.buildRequestKey(request) === key
    if ('counterparty' in request) {
      return (
        scope.type === 'protocol' &&
        !scope.privileged &&
        request.counterparty === scope.counterparty &&
        this.isProtocolInCounterpartyPermissions(scope.protocolID!, request.permissions)
      )
    }
    return this.isRequestIncludedInGroupPermissions(scope, request.permissions)
  }

  private clearTokenScope(scope: PermissionRequest): void {
    const key = this.buildRequestKey(scope)
    this.permissionCache.delete(key)
    this.recentGrants.delete(key)
    if (scope.type === 'protocol') this.pactEstablishedCache.delete(`${scope.originator}:${scope.counterparty}`)
    for (const [id, grant] of this.sessionPermissions) {
      if (this.buildRequestKey(grant.request) === key) this.sessionPermissions.delete(id)
    }
    for (const [id, active] of this.activeRequests) {
      if (this.matchesTokenPrompt(active.request, scope, key)) this.endPrompt(id)
    }
  }

  private clearTokenSessions(tokens: PermissionToken[]): void {
    this.inventoryRevision++
    this.permissionReads.clear()
    for (const token of tokens) {
      const scope = this.tokenScope(token)
      if (scope) this.clearTokenScope(scope)
    }
    // A certificate token can satisfy several cached subsets of its fields.
    const sources = new Set(tokens.map(token => `${token.txid}.${token.outputIndex}`))
    for (const [id, entry] of this.permissionCache) {
      if (entry.source && sources.has(entry.source)) this.permissionCache.delete(id)
    }
    for (const [id, { request }] of this.activeRequests) {
      if (!('type' in request)) continue
      const previous = request.previousToken
      if (previous && sources.has(`${previous.txid}.${previous.outputIndex}`)) this.endPrompt(id)
    }
  }

  private tokenFieldCount(token: PermissionToken): number {
    if (token.authorizedAmount !== undefined) return 2
    return token.basketName !== undefined ? 3 : 6
  }

  private async verifyPermissionInputs(tokens: PermissionToken[]): Promise<void> {
    const seen = new Set<string>()
    for (const token of tokens) {
      const outpoint = `${token.txid}.${token.outputIndex}`
      if (seen.has(outpoint)) throw new Error('Duplicate permission outpoint.')
      seen.add(outpoint)
      const fields = this.tokenFieldCount(token)
      const output = { outpoint, satoshis: token.satoshis, spendable: true }
      const source = await this.authenticatedPermissionTokenSource(
        { BEEF: token.tx, outputs: [output], totalOutputs: 1 },
        output,
        fields
      )
      const script = source?.tx.outputs[source.outputIndex].lockingScript.toHex()
      if (script === undefined || script !== token.outputScript) throw new Error('Unverified permission outpoint.')
    }
  }

  public async revokeAllForOriginator(
    originator: string,
    opts?: {
      protocol?: boolean
      basket?: boolean
      certificate?: boolean
      spending?: boolean
    }
  ): Promise<PermissionToken[]> {
    const preparedOriginator = this.prepareOriginator(originator)
    const include = {
      protocol: true,
      basket: true,
      certificate: true,
      spending: true,
      ...opts
    }
    const sessionTypes = new Set<PermissionRequest['type']>()
    if (include.protocol) sessionTypes.add('protocol')
    if (include.basket) sessionTypes.add('basket')
    if (include.certificate) sessionTypes.add('certificate')
    if (include.spending) sessionTypes.add('spending')
    this.revokeSessionPermissionsForTypes(preparedOriginator.normalized, sessionTypes)

    const [protocolTokens, basketTokens, certificateTokens, spendingTokens] = await Promise.all([
      include.protocol ? this.listProtocolPermissions({ originator }) : Promise.resolve([]),
      include.basket ? this.listBasketAccess({ originator }) : Promise.resolve([]),
      include.certificate ? this.listCertificateAccess({ originator }) : Promise.resolve([]),
      include.spending ? this.listSpendingAuthorizations({ originator }) : Promise.resolve([])
    ])

    const allTokens = [...protocolTokens, ...basketTokens, ...certificateTokens, ...spendingTokens]
    const seen = new Set<string>()
    const deduped = allTokens.filter(t => {
      const key = `${t.txid}.${t.outputIndex}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })

    return await this.revokePermissionTokensBestEffort(deduped)
  }

  private revokePermissionTokensBestEffort(items: PermissionToken[]): Promise<PermissionToken[]> {
    return awaitFromSync(() => {
      const CHUNK = 15
      return this.runBestEffortBatches(items, CHUNK, chunk =>
        mapAwaitFromSync(
          () => this.revokePermissionTokensChunk(chunk),
          () => {
            this.clearTokenSessions(chunk)
            return chunk
          }
        )
      )
    })
  }

  private async revokePermissionTokensChunk(
    oldTokens: PermissionToken[],
    review?: PermissionActionReview
  ): Promise<void> {
    if (oldTokens.length === 0) return

    const inputBeef = new Beef()
    for (const token of oldTokens) {
      inputBeef.mergeBeef(Beef.fromBinaryStrict(token.tx))
    }

    await this.completePermissionTokenAction(
      {
        description: `Revoke ${oldTokens.length} permissions`,
        inputBEEF: inputBeef.toBinary(),
        inputs: oldTokens.map((t, i) => ({
          outpoint: `${t.txid}.${t.outputIndex}`,
          unlockingScriptLength: 73,
          inputDescription: `Consume old permission token #${i + 1}`
        })),
        options: {
          acceptDelayedBroadcast: true,
          randomizeOutputs: false,
          signAndProcess: false
        }
      },
      oldTokens,
      review
    )
  }

  /**
   * Revokes a permission token by spending it with no replacement output.
   * The manager builds a BRC-100 transaction that consumes the token, effectively invalidating it.
   */
  public async revokePermission(oldToken: PermissionToken): Promise<void> {
    const oldOutpoint = `${oldToken.txid}.${oldToken.outputIndex}`
    await this.completePermissionTokenAction(
      {
        description: 'Revoke permission',
        inputBEEF: oldToken.tx,
        inputs: [
          {
            outpoint: oldOutpoint,
            unlockingScriptLength: 73, // length of signature
            inputDescription: 'Consume old permission token'
          }
        ],
        options: {
          acceptDelayedBroadcast: true
        }
      },
      [oldToken]
    )
    this.clearTokenSessions([oldToken])
  }

  /* ---------------------------------------------------------------------
   *  7) BRC-100 WALLET INTERFACE FORWARDING WITH PERMISSION CHECKS
   * --------------------------------------------------------------------- */

  public async createAction(
    args: Parameters<WalletInterface['createAction']>[0],
    originator?: string
  ): ReturnType<WalletInterface['createAction']> {
    const vargs = validateCreateActionArgs(args)
    canonicalizeCreateActionModuleNames(args)
    // 1) Identify unique P-modules involved (one per schemeID) from both baskets and labels
    const pModulesByScheme = new Map<string, PermissionsModule>()
    const nonPBaskets = this.collectNonPBaskets(args.outputs, pModulesByScheme)
    const nonPLabels = this.splitLabelsByPermissionModule(args.labels, pModulesByScheme)

    // 2) Check permissions for non-P baskets
    for (const basket of nonPBaskets) {
      await this.ensureBasketAccess({
        originator: originator!,
        basket,
        reason: args.description,
        usageType: 'insertion'
      })
    }
    // 3) Check permissions for non-P labels
    for (const lbl of nonPLabels) {
      await this.ensureLabelAccess({
        originator: originator!,
        label: lbl,
        reason: args.description,
        usageType: 'apply'
      })
    }

    // 4) Force signAndProcess=false unless the originator is admin and explicitly sets it to true.
    const modifiedOptions = this.enforceSignAndProcess(args.options, originator)

    // 5) Encrypt transaction metadata, saving originals for spending auth and line items.
    const originalDescription = args.description
    const { originalInputDescriptions, originalOutputDescriptions } = await this.encryptActionMetadata(args)

    // 6) Call the underlying wallet's createAction with P-module chaining as needed.
    const finalArgs = {
      ...args,
      options: modifiedOptions,
      labels: [...(args.labels || []), `admin originator ${originator}`, `admin month ${this.getCurrentMonthYearUTC()}`]
    }
    let createResult: CreateActionResult
    let moduleArgs: CreateActionArgs
    try {
      ;({ createResult, moduleArgs } = await this.callCreateActionWithPModules(finalArgs, pModulesByScheme, originator))
    } catch (error) {
      this.forgetSentNoSendActionsInError(error)
      throw error
    }
    this.forgetSentNoSendActions(createResult.sendWithResults)

    if (createResult.signableTransaction == null) return createResult

    // 7) Bind the action reference before parsing any storage-provided transaction
    // data. This ensures malformed BEEF is still aborted and cannot leave an
    // untracked action that may later be signed under another originator.
    const reference = createResult.signableTransaction.reference
    const pModules = Array.from(pModulesByScheme.values())
    this.bindPendingAction(reference, originator, vargs.isNoSend, pModules, moduleArgs)

    // 7a) Parse the signable tx to determine net spend, then gate on spending
    // authorization. SECURITY (GHSA-36f9-7rg5-cpf8) defense-in-depth: confirm every
    // caller-requested output actually appears in the transaction we are about to
    // authorize and sign. The locking scripts in the signable transaction
    // originate from storage; a malicious or compromised remote storage provider
    // could substitute a recipient script, which would then be signed and
    // broadcast while this manager's caller/UI still shows the requested
    // recipient. The signer (buildSignableTransaction) rejects this at the
    // source; this is an independent check at the permissions layer.
    try {
      const tx = Transaction.fromAtomicBEEF(createResult.signableTransaction.tx)
      // Modules can add or reorder explicit inputs and requested outputs. The
      // signer excludes those inputs from wallet funding, so use the final
      // request for this independent net-spend calculation.
      const resolvedOutputSatoshis = this.verifyRequestedOutputsPresent(tx, moduleArgs)
      let { netSpent, lineItems } = this.computeNetSpend(
        tx,
        moduleArgs,
        originalInputDescriptions,
        originalOutputDescriptions,
        resolvedOutputSatoshis
      )
      const exactWalletSpend = getExactActionSpend(createResult)
      if (exactWalletSpend !== undefined) {
        if (
          !Number.isSafeInteger(exactWalletSpend) ||
          exactWalletSpend < -MAX_MONEY_SATOSHIS ||
          exactWalletSpend > MAX_MONEY_SATOSHIS ||
          exactWalletSpend < netSpent
        ) {
          throw new Error('Wallet signer returned an invalid exact action-spend amount.')
        }
        const serviceCharge = exactWalletSpend - netSpent
        if (serviceCharge > 0) {
          lineItems = [...lineItems, { type: 'output', satoshis: serviceCharge, description: 'Storage service charge' }]
        }
        netSpent = exactWalletSpend
      }

      // 8) If netSpent > 0, require spending authorization. Abort if denied.
      if (netSpent > 0) {
        await this.ensureSpendingAuthorization({
          originator: originator!,
          satoshis: netSpent,
          lineItems,
          reason: originalDescription,
          allowRecentGrant: parseBrc177NoSendExpiryLabels(args.labels) == null,
          // The action was stored above, with these admin labels, before this
          // check. Omit that one reference so netSpent is not added twice.
          excludeAction: { reference }
        })
      }
      this.pendingActionTemplates.set(reference, tx)
    } catch (err) {
      await this.blockAndAbortAction(reference)
      throw err
    }

    // 9) Finalize or return the signable transaction based on whether more signatures are needed.
    if (vargs.isSignAction) return createResult

    let signResult: SignActionResult
    const action = this.signingAction(reference, vargs.isNoSend)
    this.startSigning(reference)
    try {
      const signArgs = await this.signActionArgsThroughPModules(
        pModules,
        {
          reference,
          spends: {},
          options: { ...args.options, returnTXIDOnly: false }
        },
        action,
        originator
      )
      this.beginSubmission(reference, signArgs)
      signResult = await this.underlying.signAction(signArgs, originator)
      this.assertAuthorizedSignResult(reference, signArgs.spends, signResult)
      this.clearPendingAction(reference)
      if (vargs.isNoSend && signResult.txid != null) {
        this.recordNoSendAction(signResult.txid, originator)
      }
      this.forgetSentNoSendActions(signResult.sendWithResults)
    } catch (error) {
      this.forgetSentNoSendActionsInError(error)
      await this.blockAndAbortAction(reference)
      throw error
    } finally {
      this.signingReferences.delete(reference)
    }
    signResult = await this.signActionResultThroughPModules(pModules, signResult, action, originator)
    return {
      ...createResult,
      ...signResult,
      noSendChange: noSendChangeOnSignedTransaction(createResult.noSendChange, signResult.txid),
      signableTransaction: undefined
    }
  }

  /** Scans outputs to split P-scheme baskets from regular baskets; registers P-modules as a side effect. */
  private collectNonPBaskets(
    outputs: Parameters<WalletInterface['createAction']>[0]['outputs'],
    pModulesByScheme: Map<string, PermissionsModule>
  ): string[] {
    const nonPBaskets: string[] = []
    if (outputs == null) return nonPBaskets
    for (const out of outputs) {
      if (!out.basket) continue
      if (isPermissionModuleName(out.basket)) {
        this.addPModuleByScheme(canonicalReservedName(out.basket).split(' ')[1], 'basket', pModulesByScheme)
      } else {
        nonPBaskets.push(out.basket)
      }
    }
    return nonPBaskets
  }

  /** Enforces signAndProcess=false for non-admin originators; throws if admin override is missing. */
  private enforceSignAndProcess(
    options: Parameters<WalletInterface['createAction']>[0]['options'],
    originator?: string
  ): typeof options {
    const modifiedOptions = { ...options }
    if (modifiedOptions.signAndProcess !== true) {
      modifiedOptions.signAndProcess = false
    } else if (!this.isAdminOriginator(originator!)) {
      throw new Error('Only the admin originator can set signAndProcess=true explicitly.')
    }
    return modifiedOptions
  }

  /** Encrypts all description/instruction fields in args in-place; returns original (plaintext) copies. */
  private async encryptActionMetadata(args: Parameters<WalletInterface['createAction']>[0]): Promise<{
    originalInputDescriptions: Record<string, string>
    originalOutputDescriptions: Map<string, string>
  }> {
    const originalInputDescriptions: Record<string, string> = {}
    const originalOutputDescriptions = new Map<string, string>()
    const inputEncryptionTasks = (args.inputs || []).map(async input => {
      if (!input.inputDescription) return
      // Modules can reorder inputs, so retain the caller's description by identity,
      // before any module transforms the request.
      originalInputDescriptions[input.outpoint.toLowerCase()] = input.inputDescription
      input.inputDescription = await this.maybeEncryptMetadata(input.inputDescription)
    })
    const outputEncryptionTasks = (args.outputs || []).map(async output => {
      if (output.outputDescription) {
        const description = output.outputDescription
        output.outputDescription = await this.maybeEncryptMetadata(description)
        // Retained metadata follows copied/reordered outputs, even when a module
        // changes their scripts or amounts. No additional decryption is needed.
        originalOutputDescriptions.set(output.outputDescription, description)
      }
      // P-basket custom instructions are encrypted after the permission modules run.
      if (output.customInstructions && !isPermissionModuleName(output.basket)) {
        output.customInstructions = await this.maybeEncryptMetadata(output.customInstructions)
      }
    })
    await Promise.all([
      (async () => {
        args.description = await this.maybeEncryptMetadata(args.description)
      })(),
      ...inputEncryptionTasks,
      ...outputEncryptionTasks
    ])
    return { originalInputDescriptions, originalOutputDescriptions }
  }

  /** Encrypts P-basket output custom instructions as the permission modules left them. */
  private async encryptCreateActionModuleMetadata(args: CreateActionArgs): Promise<CreateActionArgs> {
    if (args.outputs === undefined) return args
    const outputs = await Promise.all(
      args.outputs.map(async output =>
        !output.customInstructions || !isPermissionModuleName(output.basket)
          ? output
          : { ...output, customInstructions: await this.maybeEncryptMetadata(output.customInstructions) }
      )
    )
    return { ...args, outputs }
  }

  /** Calls underlying createAction, chaining P-module request/response transforms when needed. */
  private async callCreateActionWithPModules(
    finalArgs: CreateActionArgs & { labels: string[] },
    pModulesByScheme: Map<string, PermissionsModule>,
    originator?: string
  ): Promise<{ createResult: CreateActionResult; moduleArgs: CreateActionArgs }> {
    const pModules = Array.from(pModulesByScheme.values())
    const cleanup: Array<() => void> = []
    let transformedArgs: object = finalArgs
    for (const module of pModules) {
      const transformed = await module.onRequest({
        method: 'createAction',
        args: transformedArgs,
        originator: originator!
      })
      if (transformed.onFundingRejected) cleanup.push(transformed.onFundingRejected)
      transformedArgs = transformed.args
    }
    const moduleArgs = transformedArgs as CreateActionArgs
    const preparedArgs = await this.encryptCreateActionModuleMetadata(moduleArgs)
    let createResult: CreateActionResult
    try {
      createResult = await this.underlying.createAction(preparedArgs, originator)
    } catch (error) {
      if (isUnfundedMint(error)) {
        if (originator === this.adminOriginator) this.unfundedPreparations.add(error)
        if (preparedArgs.options?.signAndProcess === false && !this.uncertainSubmissionErrors.has(error)) {
          releaseUnfundedSelections(error, cleanup)
        }
      }
      throw error
    }
    const locallyAuthorizedResult = createResult
    const exactWalletSpend = getExactActionSpend(createResult)
    for (let i = pModules.length - 1; i >= 0; i--) {
      createResult = await pModules[i].onResponse(createResult, { method: 'createAction', originator: originator! })
    }
    // Older local wallets may still attach the legacy symbol. Consume it for
    // authorization, but never return it across a public BRC-100 boundary.
    const { [exactActionSpendSymbol]: _legacySpend, ...publicResult } = createResult as CreateActionResult &
      ExactActionSpendCarrier
    if (exactWalletSpend !== undefined) {
      setExactActionSpend(publicResult, exactWalletSpend)
    }
    copyActionOutputAuthorizations(locallyAuthorizedResult, publicResult)
    return { createResult: publicResult, moduleArgs }
  }

  /**
   * Computes the net satoshis the originator is spending in a createAction call,
   * accounting for foreign (originator-provided) inputs and outputs plus the fee.
   * Also builds the line items list for the spending authorization request.
   */
  /**
   * Defense-in-depth verification that each caller-requested output (locking
   * script + amount) is present in the transaction returned for signing.
   *
   * The scripts in the signable transaction originate from storage. A malicious
   * or compromised remote storage provider could substitute a different
   * recipient script for a caller-specified output. The signer
   * (buildSignableTransaction) rejects this at the source; this is an
   * independent check at the permissions layer so the substitution is caught
   * regardless of how the signable transaction was produced.
   *
   * Outputs are matched as a multiset on (lockingScript, satoshis): the
   * transaction also contains change/commission outputs and the output order is
   * randomized by default, and a caller may legitimately request the same
   * script+amount more than once.
   *
   * A sendMax output is requested with the `maxPossibleSatoshis` sentinel
   * (see storage/methods/generateChange); storage's funding step rewrites it
   * to the actual funded amount before returning the signable transaction, so
   * it can never be matched by amount. Fixed-amount outputs are matched first,
   * as an exact (script, satoshis) multiset exactly as before; any
   * sentinel-valued requested output is then matched by locking script alone
   * against whatever the fixed-amount pass left unused. Matching the sentinel
   * only after fixed-amount outputs are claimed keeps a fixed output that
   * happens to share the sentinel's locking script from being mis-paired with
   * it. `generateChange` permits at most one `maxPossibleSatoshis` output per
   * call; more than one sentinel-valued request is simply matched
   * independently, first-fit, in requested order.
   *
   * @returns the resolved actual satoshis for each requested output index
   * (identical to the request for a fixed-amount output; the real funded
   * amount for a sendMax sentinel), so callers can bill the real amount
   * instead of the sentinel.
   * @throws Error if any caller-requested output is absent from the transaction.
   */
  private verifyRequestedOutputsPresent(
    tx: Transaction,
    args: Parameters<WalletInterface['createAction']>[0]
  ): Map<number, number> {
    const requested = args.outputs || []
    const resolved = new Map<number, number>()
    if (requested.length === 0) return resolved

    // All transaction outputs as (script hex, satoshis); each may satisfy at
    // most one requested output.
    const available = tx.outputs.map(o => ({
      script: o.lockingScript.toHex().toLowerCase(),
      satoshis: o.satoshis,
      used: false
    }))

    const sentinelIndexes: number[] = []

    // Pass 1: every fixed-amount request must match an exact (script, satoshis) pair.
    for (let i = 0; i < requested.length; i++) {
      const wantSats = requested[i].satoshis
      if (wantSats === maxPossibleSatoshis) {
        sentinelIndexes.push(i)
        continue
      }
      const wantScript = (requested[i].lockingScript ?? '').toLowerCase()
      const match = available.find(a => !a.used && a.script === wantScript && a.satoshis === wantSats)
      if (match == null) {
        throw new Error(
          `The transaction returned for signing does not contain caller-requested output ${i} ` +
            `(locking script and amount). The recipient may have been substituted by storage.`
        )
      }
      match.used = true
      resolved.set(i, validateSatoshis(match.satoshis, `signable transaction output ${i} satoshis`))
    }

    // Pass 2: match each sendMax sentinel request by locking script only,
    // against whatever pass 1 left unused.
    for (const i of sentinelIndexes) {
      const wantScript = (requested[i].lockingScript ?? '').toLowerCase()
      const match = available.find(a => !a.used && a.script === wantScript)
      if (match == null) {
        throw new Error(
          `The transaction returned for signing does not contain caller-requested output ${i} ` +
            `(locking script and amount). The recipient may have been substituted by storage.`
        )
      }
      match.used = true
      resolved.set(i, validateSatoshis(match.satoshis, `signable transaction output ${i} satoshis`))
    }

    return resolved
  }

  private computeNetSpend(
    tx: Transaction,
    args: Parameters<WalletInterface['createAction']>[0],
    originalInputDescriptions: Record<string, string>,
    originalOutputDescriptions: Map<string, string>,
    resolvedOutputSatoshis: Map<number, number>
  ): { netSpent: number; lineItems: Array<{ type: LineItemType; description: string; satoshis: number }> } {
    const lineItems: Array<{ type: LineItemType; description: string; satoshis: number }> = []

    // Sum originator-provided inputs:
    let totalInputSatoshis = 0
    for (const input of tx.inputs) {
      const outpoint = this.inputOutpointForBinding(input)
      if ((args.inputs || []).some(i => i.outpoint.toLowerCase() === outpoint)) {
        if (input.sourceTransaction == null) {
          throw new Error('Caller-provided action input is missing its authenticated source transaction.')
        }
        const sourceOutput = input.sourceTransaction.outputs[input.sourceOutputIndex]
        if (sourceOutput == null) throw new Error('Caller-provided action input source output is missing.')
        const satoshis = validateSatoshis(sourceOutput.satoshis, 'caller input satoshis')
        totalInputSatoshis = this.checkedSatoshiTotal(totalInputSatoshis, satoshis, 'caller input total')
        lineItems.push({
          type: 'input',
          description: originalInputDescriptions[outpoint] || 'No input description provided',
          satoshis
        })
      }
    }

    // Sum originator-requested outputs. A sendMax output's requested satoshis
    // is the `maxPossibleSatoshis` sentinel, not its real cost; bill the
    // actual funded amount that verifyRequestedOutputsPresent already resolved
    // against the signable transaction instead of re-deriving it here (an
    // independent re-lookup by script could mis-pair a fixed output that
    // shares the sentinel's locking script).
    let totalOutputSatoshis = 0
    for (const outIndex in args.outputs || []) {
      const index = Number(outIndex)
      const resolvedSatoshis = resolvedOutputSatoshis.get(index)
      if (resolvedSatoshis == null) {
        throw new Error(`Internal error: requested output ${index} was not resolved against the signable transaction.`)
      }
      const satoshis = validateSatoshis(resolvedSatoshis, 'requested output satoshis')
      totalOutputSatoshis = this.checkedSatoshiTotal(totalOutputSatoshis, satoshis, 'requested output total')
      lineItems.push({
        type: 'output',
        satoshis,
        description:
          originalOutputDescriptions.get(args.outputs![index].outputDescription) || 'No output description provided'
      })
    }

    // Add an entry for the transaction fee:
    const fee = validateSatoshis(tx.getFee(), 'network fee')
    lineItems.push({ type: 'fee', satoshis: fee, description: 'Network fee' })

    /**
     * Net spend = total foreign outflows minus total foreign inflows plus fee.
     * Domestic wallet inputs/change outputs are not counted — they are internal.
     */
    const grossSpent = this.checkedSatoshiTotal(totalOutputSatoshis, fee, 'gross action spend')
    const netSpent = grossSpent - totalInputSatoshis
    if (!Number.isSafeInteger(netSpent) || netSpent < -MAX_MONEY_SATOSHIS || netSpent > MAX_MONEY_SATOSHIS) {
      throw new Error('Net action spend is outside the supported monetary range.')
    }
    return { netSpent, lineItems }
  }

  private checkedSatoshiTotal(left: number, right: number, label: string): number {
    const total = left + right
    if (!Number.isSafeInteger(total) || total < 0 || total > MAX_MONEY_SATOSHIS) {
      throw new Error(`${label} is outside the supported monetary range.`)
    }
    return total
  }

  private inputOutpointForBinding(input: Transaction['inputs'][number]): string {
    const embeddedTxid = input.sourceTransaction?.id('hex')
    const explicitTxid = input.sourceTXID?.toLowerCase()
    if (explicitTxid != null && embeddedTxid != null && explicitTxid !== embeddedTxid) {
      throw new Error('Wallet action input source transaction is inconsistent.')
    }
    const txid = explicitTxid ?? embeddedTxid
    if (txid == null || !/^[0-9a-f]{64}$/.test(txid)) {
      throw new Error('Wallet action input transaction ID is invalid.')
    }
    if (
      !Number.isSafeInteger(input.sourceOutputIndex) ||
      input.sourceOutputIndex < 0 ||
      input.sourceOutputIndex > 0xffffffff
    ) {
      throw new Error('Wallet action input output index is invalid.')
    }
    return `${txid}.${input.sourceOutputIndex}`
  }

  /**
   * Checks the caller's spends against the authorized template before the wallet
   * signs and sends, and returns the sequence each spend sets (BRC-100's
   * `spends[vin].sequenceNumber`). A spend may set the sequence of its own input;
   * it cannot add, drop or swap an input.
   */
  private authorizedSpendSequences(
    reference: string,
    spends: Parameters<WalletInterface['signAction']>[0]['spends']
  ): { authorized: Transaction; sequences: Map<number, number> } {
    const authorized = this.pendingActionTemplates.get(reference)
    if (authorized == null) throw new Error('The authorized action template is unavailable.')
    const sequences = new Map<number, number>()
    for (const [indexText, spend] of Object.entries(spends ?? {})) {
      if (!/^(0|[1-9]\d*)$/.test(indexText)) throw new Error('Signed input index is invalid.')
      const index = Number(indexText)
      if (!Number.isSafeInteger(index) || authorized.inputs[index] == null) {
        throw new Error('Signed input index is invalid.')
      }
      if (typeof spend?.unlockingScript !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(spend.unlockingScript)) {
        throw new Error('Wallet finalization substituted an authorized unlocking script.')
      }
      if (spend.sequenceNumber !== undefined) {
        if (
          !Number.isSafeInteger(spend.sequenceNumber) ||
          spend.sequenceNumber < 0 ||
          spend.sequenceNumber > 0xffffffff
        ) {
          throw new Error('Signed input sequence number is invalid.')
        }
        sequences.set(index, spend.sequenceNumber)
      }
    }
    return { authorized, sequences }
  }

  /** Binds a wallet's final result to the exact template that passed authorization. */
  private assertAuthorizedSignResult(
    reference: string,
    spends: Parameters<WalletInterface['signAction']>[0]['spends'],
    result: Awaited<ReturnType<WalletInterface['signAction']>>
  ): void {
    const { authorized, sequences } = this.authorizedSpendSequences(reference, spends)
    if (result.tx == null) throw new Error('Wallet finalization omitted transaction data required for binding.')
    const finalized = Transaction.fromAtomicBEEF(result.tx)
    if (
      finalized.version !== authorized.version ||
      finalized.lockTime !== authorized.lockTime ||
      finalized.inputs.length !== authorized.inputs.length ||
      finalized.outputs.length !== authorized.outputs.length
    ) {
      throw new Error('Wallet finalization substituted the authorized transaction template.')
    }
    for (let index = 0; index < authorized.inputs.length; index++) {
      if (
        this.inputOutpointForBinding(finalized.inputs[index]) !==
          this.inputOutpointForBinding(authorized.inputs[index]) ||
        (finalized.inputs[index].sequence ?? 0xffffffff) !==
          (sequences.get(index) ?? authorized.inputs[index].sequence ?? 0xffffffff)
      ) {
        throw new Error('Wallet finalization substituted an authorized transaction input.')
      }
      const authorizedScript = authorized.inputs[index].unlockingScript?.toHex() ?? ''
      if (authorizedScript !== '' && finalized.inputs[index].unlockingScript?.toHex() !== authorizedScript) {
        throw new Error('Wallet finalization substituted an existing unlocking script.')
      }
    }
    for (let index = 0; index < authorized.outputs.length; index++) {
      if (
        finalized.outputs[index].satoshis !== authorized.outputs[index].satoshis ||
        finalized.outputs[index].lockingScript.toHex() !== authorized.outputs[index].lockingScript.toHex()
      ) {
        throw new Error('Wallet finalization substituted an authorized transaction output.')
      }
    }
    for (const [indexText, spend] of Object.entries(spends ?? {})) {
      if (
        finalized.inputs[Number(indexText)].unlockingScript?.toHex().toLowerCase() !==
        spend.unlockingScript.toLowerCase()
      ) {
        throw new Error('Wallet finalization substituted an authorized unlocking script.')
      }
    }
    const finalizedTxid = finalized.id('hex')
    if (result.txid != null && result.txid.toLowerCase() !== finalizedTxid) {
      throw new Error('Wallet finalization transaction ID does not match its transaction data.')
    }
  }

  /** Submitted references with no verified response. Reconcile the originals through wallet history. */
  public listUnresolvedSubmissions(): string[] {
    return [...this.submittingReferences]
  }

  private startSigning(reference: string): void {
    if (
      this.signingReferences.has(reference) ||
      this.submittingReferences.has(reference) ||
      this.abortingReferences.has(reference)
    ) {
      throw new WERR_UNAUTHORIZED('This action already has a signing attempt.')
    }
    this.signingReferences.add(reference)
  }

  private beginSubmission(reference: string, args: SignActionArgs): void {
    this.validateSigningInputs(reference, args)
    this.submittingReferences.add(reference)
  }

  /** Mirror the signer's checks while the original unsigned action can still be aborted. */
  private validateSigningInputs(reference: string, args: SignActionArgs): void {
    if (args.reference !== reference) throw new WERR_UNAUTHORIZED('The action reference changed before signing.')
    const { spends, options } = args
    assertSpendRecord(spends)
    for (const spend of Object.values(spends)) assertSpendRecord(spend)
    if (validateSignActionOptions(options).sendWith.length >= MAXIMUM_SEND_WITH_TRANSACTIONS)
      throw new Error('sendWith must leave room for the signed transaction.')
    const { authorized } = this.authorizedSpendSequences(reference, spends)
    const limits = this.pendingSpendLimits.get(reference)
    for (const [index, spend] of Object.entries(spends)) {
      // A wallet can reorder inputs. Only the exact requested outpoint carries the declared limit.
      const input = authorized.inputs[Number(index)]
      const limit = limits?.get(this.inputOutpointForBinding(input))
      if (limit === undefined || !Number.isSafeInteger(limit)) {
        throw new Error('Spend requires a caller input with a declared unlockingScriptLength.')
      }
      if (spend.unlockingScript.length / 2 > limit) throw new Error('Spend exceeds the declared unlockingScriptLength.')
    }
  }

  /** Only the owner of an unsigned reference can release it. Never reinterpret a lost reply as a cancellation. */
  private async blockAndAbortAction(reference: string): Promise<void> {
    this.blockedActionReferences.add(reference)
    if (this.submittingReferences.has(reference)) {
      this.pendingActionTemplates.delete(reference)
      this.pendingSpendLimits.delete(reference)
      this.pendingActionModules.delete(reference)
      this.pendingActionCreateArgs.delete(reference)
      return
    }
    try {
      const result = await this.underlying.abortAction({ reference })
      if (result.aborted === true) this.clearPendingAction(reference)
    } catch {
      // Not aborted: the reference stays blocked and pending.
    }
  }

  private assertPendingActionOriginator(
    reference: string,
    originator: string | undefined,
    allowBlocked: boolean
  ): void {
    if (!allowBlocked && this.blockedActionReferences.has(reference)) {
      throw new WERR_UNAUTHORIZED('This action was blocked after a failed authorization check.')
    }
    const expected = this.pendingActionOriginators.get(reference)
    if (expected == null) {
      throw new WERR_UNAUTHORIZED('The action reference was not issued by this permissions manager.')
    }
    if (expected !== (originator ?? '')) {
      throw new WERR_UNAUTHORIZED('The action reference belongs to a different originator.')
    }
  }

  private bindPendingAction(
    reference: string,
    originator: string | undefined,
    noSend: boolean,
    pModules: PermissionsModule[],
    createArgs: CreateActionArgs
  ): void {
    if (this.pendingActionOriginators.has(reference)) {
      throw new WERR_UNAUTHORIZED('The action reference is already pending.')
    }
    this.pendingActionOriginators.set(reference, originator ?? '')
    if (noSend) this.pendingNoSendReferences.add(reference)
    const limits = new Map<string, number>()
    for (const input of createArgs.inputs ?? []) {
      if (!input.unlockingScript && input.unlockingScriptLength !== undefined) {
        limits.set(input.outpoint.toLowerCase(), input.unlockingScriptLength)
      }
    }
    if (limits.size) this.pendingSpendLimits.set(reference, limits)
    if (pModules.length > 0) {
      this.pendingActionModules.set(reference, pModules)
      this.pendingActionCreateArgs.set(reference, createArgs)
    }
  }

  private clearPendingAction(reference: string): void {
    this.submittingReferences.delete(reference)
    this.pendingActionOriginators.delete(reference)
    this.pendingActionTemplates.delete(reference)
    this.pendingSpendLimits.delete(reference)
    this.blockedActionReferences.delete(reference)
    this.pendingNoSendReferences.delete(reference)
    this.pendingActionModules.delete(reference)
    this.pendingActionCreateArgs.delete(reference)
  }

  /** Lets the originator that created a signed no-send action, and only it, abort it. */
  private recordNoSendAction(txid: string, originator: string | undefined, reference?: string): void {
    const key = txid.toLowerCase()
    const references = this.noSendActions.get(key)?.references ?? new Set<string>()
    this.noSendActions.set(key, { originator: originator ?? '', references })
    if (reference !== undefined) {
      references.add(reference)
      this.noSendActionReferences.set(reference, key)
    }
  }

  private forgetNoSendAction(key: string): void {
    const action = this.noSendActions.get(key)
    if (action == null) return
    for (const reference of action.references) {
      if (this.noSendActionReferences.get(reference) === key) this.noSendActionReferences.delete(reference)
    }
    this.noSendActions.delete(key)
  }

  /** Positive broadcast/queue results retire ownership; failures remain retryable. */
  private forgetSentNoSendActions(results: SendWithResult[] | undefined): void {
    for (const result of results ?? []) {
      if (result.status === 'sending' || result.status === 'unproven') {
        this.forgetNoSendAction(result.txid.toLowerCase())
      }
    }
  }

  private forgetSentNoSendActionsInError(error: unknown): void {
    // Undelayed mixed batches report successful members alongside failures in
    // this error. Preserve the error and every member without positive evidence.
    if (error instanceof WERR_REVIEW_ACTIONS || error instanceof SDK_WERR_REVIEW_ACTIONS) {
      this.forgetSentNoSendActions(error.sendWithResults)
    }
  }

  /** The action a signAction hook call signs, from the template bound at createAction. */
  private signingAction(reference: string, noSend: boolean): PermissionsModuleAction | undefined {
    const transaction = this.pendingActionTemplates.get(reference)
    if (transaction === undefined) return undefined
    const createArgs = this.pendingActionCreateArgs.get(reference)
    return createArgs === undefined
      ? { reference, transaction, noSend }
      : { reference, transaction, noSend, createArgs }
  }

  /** Passes signAction args through the P-modules that handled the action's createAction, in request order. */
  private async signActionArgsThroughPModules(
    pModules: PermissionsModule[],
    args: SignActionArgs,
    action: PermissionsModuleAction | undefined,
    originator?: string
  ): Promise<SignActionArgs> {
    return (await pModules.reduce<Promise<object>>(
      async (previous, module) =>
        (await module.onRequest({ method: 'signAction', args: await previous, originator: originator!, action })).args,
      Promise.resolve(args)
    )) as SignActionArgs
  }

  /** Passes a signAction result back through the same P-modules in reverse order. */
  private async signActionResultThroughPModules(
    pModules: PermissionsModule[],
    result: SignActionResult,
    action: PermissionsModuleAction | undefined,
    originator?: string
  ): Promise<SignActionResult> {
    return await pModules.reduceRight<Promise<SignActionResult>>(
      async (previous, module) =>
        await module.onResponse(await previous, { method: 'signAction', originator: originator!, action }),
      Promise.resolve(result)
    )
  }

  public async signAction(
    ...args: Parameters<WalletInterface['signAction']>
  ): ReturnType<WalletInterface['signAction']> {
    return await this.finalizeAction(...args)
  }

  /** Local host hook. Persist the original reference and verify the review is still current before submission. */
  public async signReviewedAction(
    args: SignActionArgs,
    originator: string,
    beforeSubmit: () => Promise<void>
  ): Promise<SignActionResult> {
    if (!originator || !this.isAdminOriginator(originator) || typeof beforeSubmit !== 'function') {
      throw new WERR_UNAUTHORIZED('A wallet administrator review is required.')
    }
    return await this.finalizeAction({ ...args }, originator, beforeSubmit)
  }

  private async finalizeAction(
    requestArgs: SignActionArgs,
    originator?: string,
    beforeSubmit?: () => Promise<void>
  ): Promise<SignActionResult> {
    const { reference } = requestArgs
    this.assertPendingActionOriginator(reference, originator, false)
    // The wallet takes noSend from signAction's options, else from createAction's.
    const noSend = (requestArgs.options?.noSend ?? this.pendingNoSendReferences.has(reference)) === true
    const pModules = this.pendingActionModules.get(reference) ?? []
    const action = this.signingAction(reference, noSend)
    let result: SignActionResult
    this.startSigning(reference)
    try {
      const signArgs = await this.signActionArgsThroughPModules(
        pModules,
        {
          ...requestArgs,
          options: { ...requestArgs.options, returnTXIDOnly: false }
        },
        action,
        originator
      )
      if (beforeSubmit) {
        this.validateSigningInputs(reference, signArgs)
        await beforeSubmit()
      }
      this.beginSubmission(reference, signArgs)
      result = await this.underlying.signAction(signArgs, originator)
      this.assertAuthorizedSignResult(reference, signArgs.spends, result)
      this.clearPendingAction(reference)
      if (noSend && result.txid != null) {
        this.recordNoSendAction(result.txid, originator, reference)
      }
      this.forgetSentNoSendActions(result.sendWithResults)
    } catch (error) {
      this.forgetSentNoSendActionsInError(error)
      await this.blockAndAbortAction(reference)
      if (this.submittingReferences.has(reference)) {
        const failed =
          error !== null && typeof error === 'object' ? error : new Error('Signing outcome unknown.', { cause: error })
        this.uncertainSubmissionErrors.add(failed)
        throw failed
      }
      throw error
    } finally {
      this.signingReferences.delete(reference)
    }
    return await this.signActionResultThroughPModules(pModules, result, action, originator)
  }

  public async abortAction(
    ...args: Parameters<WalletInterface['abortAction']>
  ): ReturnType<WalletInterface['abortAction']> {
    const [requestArgs, originator] = args
    // Pending references live in memory only. The admin may abort any of the
    // wallet's actions, including signed noSend actions and earlier sessions'.
    // A signed no-send action is found by the reference it was signed under or by its txid.
    const noSendKey =
      typeof requestArgs.reference === 'string'
        ? (this.noSendActionReferences.get(requestArgs.reference) ?? requestArgs.reference.toLowerCase())
        : ''
    const noSendOriginator = this.noSendActions.get(noSendKey)?.originator
    if (originator === undefined || !this.isAdminOriginator(originator)) {
      if (noSendOriginator === undefined) {
        this.assertPendingActionOriginator(requestArgs.reference, originator, true)
      } else if (noSendOriginator !== (originator ?? '')) {
        throw new WERR_UNAUTHORIZED('The action reference belongs to a different originator.')
      }
    }
    const { reference } = requestArgs
    if (
      this.signingReferences.has(reference) ||
      this.submittingReferences.has(reference) ||
      this.abortingReferences.has(reference)
    )
      return { aborted: false }
    this.abortingReferences.add(reference)
    try {
      const result = await this.underlying.abortAction(...args)
      if (result.aborted === true) {
        this.clearPendingAction(reference)
        this.forgetNoSendAction(noSendKey)
      }
      return result
    } finally {
      this.abortingReferences.delete(reference)
    }
  }

  public async listActions(
    ...args: Parameters<WalletInterface['listActions']>
  ): ReturnType<WalletInterface['listActions']> {
    const [requestArgs, originator] = args
    if (requestArgs.labels != null) requestArgs.labels = canonicalizeModuleLabels(requestArgs.labels)
    const { remainingLabels: labelsForPermissionChecks } = parseBrc114ActionTimeLabels(requestArgs.labels)

    // 1) Identify unique P-modules involved (one per schemeID, preserving label order)
    const pModulesByScheme = new Map<string, PermissionsModule>()
    const nonPLabels = this.splitLabelsByPermissionModule(labelsForPermissionChecks, pModulesByScheme)

    // 2) Check permissions for non-P labels
    for (const lbl of nonPLabels) {
      await this.ensureLabelAccess({
        originator: originator!,
        label: lbl,
        reason: 'listActions',
        seekPermission: requestArgs.seekPermission,
        usageType: 'list'
      })
    }

    // 3) Call underlying wallet, with P-module transformations if needed
    let results: ListActionsResult

    if (pModulesByScheme.size > 0) {
      // P-modules are involved - chain transformations
      const pModules = Array.from(pModulesByScheme.values())

      // Chain onRequest calls through all modules in order
      let transformedArgs: object = requestArgs
      for (const module of pModules) {
        const transformed = await module.onRequest({
          method: 'listActions',
          args: transformedArgs,
          originator: originator!
        })
        transformedArgs = transformed.args
      }

      // Call underlying wallet with transformed args
      results = await this.underlying.listActions(transformedArgs as ListActionsArgs, originator)

      // Chain onResponse calls in reverse order
      for (let i = pModules.length - 1; i >= 0; i--) {
        results = await pModules[i].onResponse(results, {
          method: 'listActions',
          originator: originator!
        })
      }
    } else {
      // No P-modules - call underlying wallet directly
      results = await this.underlying.listActions(...args)
    }

    // 4) Transparently decrypt transaction metadata, if configured to do so.
    return await this.decryptListActionsMetadata(results)
  }

  private collectInternalizeActionBaskets(
    requestArgs: InternalizeActionArgs,
    pModulesByScheme: Map<string, PermissionsModule>
  ): Array<{ outIndex: string; basket: string; customInstructions?: string }> {
    const nonPModuleBaskets: Array<{
      outIndex: string
      basket: string
      customInstructions?: string
    }> = []
    for (const outIndex in requestArgs.outputs) {
      const output = requestArgs.outputs[outIndex]
      if (output.protocol !== 'basket insertion') continue
      const { basket, customInstructions } = output.insertionRemittance!
      if (isPermissionModuleName(basket)) {
        this.addPModuleByScheme(canonicalReservedName(basket).split(' ')[1], 'basket', pModulesByScheme)
      } else {
        nonPModuleBaskets.push({ outIndex, basket, customInstructions })
      }
    }
    return nonPModuleBaskets
  }

  private async authorizeInternalizeActionBaskets(
    requestArgs: InternalizeActionArgs,
    originator: string,
    baskets: Array<{ outIndex: string; basket: string; customInstructions?: string }>
  ): Promise<void> {
    for (const { outIndex, basket, customInstructions } of baskets) {
      await this.ensureBasketAccess({
        originator,
        basket,
        reason: requestArgs.description,
        seekPermission: requestArgs.seekPermission,
        usageType: 'insertion'
      })
      if (customInstructions == null || customInstructions === '') continue
      requestArgs.outputs[outIndex as unknown as number].insertionRemittance!.customInstructions =
        await this.maybeEncryptMetadata(customInstructions)
    }
  }

  private async authorizeInternalizeActionLabels(
    requestArgs: InternalizeActionArgs,
    originator: string,
    labels: string[]
  ): Promise<void> {
    for (const label of labels) {
      await this.ensureLabelAccess({
        originator,
        label,
        reason: requestArgs.description,
        seekPermission: requestArgs.seekPermission,
        usageType: 'apply'
      })
    }
  }

  /**
   * Encrypts custom instructions that permission modules can still introduce.
   * Normal-basket instructions are already encrypted once by
   * authorizeInternalizeActionBaskets, before modules run. Encrypting them
   * again here wrapped ciphertext inside ciphertext whenever a registered
   * p-label or p-basket caused modules to run, and listOutputs decrypts only
   * one layer. Permission-module baskets are not covered by that earlier pass.
   */
  private async encryptInternalizeActionModuleMetadata(requestArgs: InternalizeActionArgs): Promise<void> {
    const encryptionTasks: Array<Promise<void>> = []
    for (const outIndex in requestArgs.outputs) {
      const output = requestArgs.outputs[outIndex]
      const remittance = output.insertionRemittance
      const customInstructions = remittance?.customInstructions
      if (output.protocol !== 'basket insertion' || remittance == null || !customInstructions) continue
      if (!isPermissionModuleName(remittance.basket)) continue
      encryptionTasks.push(
        this.maybeEncryptMetadata(customInstructions).then(encrypted => {
          remittance.customInstructions = encrypted
        })
      )
    }
    await Promise.all(encryptionTasks)
  }

  private async runInternalizeActionModules(
    requestArgs: InternalizeActionArgs,
    originator: string,
    modules: PermissionsModule[]
  ): Promise<Awaited<ReturnType<WalletInterface['internalizeAction']>>> {
    let transformedArgs: object = requestArgs
    for (const module of modules) {
      const transformed = await module.onRequest({
        method: 'internalizeAction',
        args: transformedArgs,
        originator
      })
      transformedArgs = transformed.args
    }
    await this.encryptInternalizeActionModuleMetadata(transformedArgs as InternalizeActionArgs)
    let result = await this.underlying.internalizeAction(transformedArgs as InternalizeActionArgs, originator)
    for (let index = modules.length - 1; index >= 0; index--) {
      result = await modules[index].onResponse(result, {
        method: 'internalizeAction',
        originator
      })
    }
    return result
  }

  public async internalizeAction(
    ...args: Parameters<WalletInterface['internalizeAction']>
  ): ReturnType<WalletInterface['internalizeAction']> {
    const [requestArgs, originator] = args
    canonicalizeInternalizeActionModuleNames(requestArgs)

    // 1) Identify unique P-modules involved (one per schemeID) from both baskets and labels
    const pModulesByScheme = new Map<string, PermissionsModule>()
    const nonPBaskets = this.collectInternalizeActionBaskets(requestArgs, pModulesByScheme)
    const nonPLabels = this.splitLabelsByPermissionModule(requestArgs.labels, pModulesByScheme)
    await this.authorizeInternalizeActionBaskets(requestArgs, originator!, nonPBaskets)
    await this.authorizeInternalizeActionLabels(requestArgs, originator!, nonPLabels)

    // 4) Call underlying wallet, with P-module transformations if needed
    if (pModulesByScheme.size > 0) {
      return await this.runInternalizeActionModules(requestArgs, originator!, Array.from(pModulesByScheme.values()))
    }

    // No P-modules - call underlying wallet directly
    return await this.underlying.internalizeAction(...args)
  }

  public async listOutputs(
    ...args: Parameters<WalletInterface['listOutputs']>
  ): ReturnType<WalletInterface['listOutputs']> {
    const [requestArgs, originator] = args

    // Delegate to permission module if needed
    const pModuleResult = await this.delegateToPModuleIfNeeded(
      requestArgs.basket,
      'listOutputs',
      requestArgs,
      originator!,
      async transformedArgs => {
        const result = await this.underlying.listOutputs(transformedArgs as ListOutputsArgs, originator)
        // Apply metadata decryption to permission module response
        return await this.decryptListOutputsMetadata(result)
      }
    )
    if (pModuleResult !== null) {
      return pModuleResult
    }

    // Ensure the originator has permission for the basket.
    await this.ensureBasketAccess({
      originator: originator!,
      basket: requestArgs.basket,
      reason: 'listOutputs',
      seekPermission: requestArgs.seekPermission,
      usageType: 'listing'
    })
    const results = await this.underlying.listOutputs(...args)

    // Apply metadata decryption to regular response
    return await this.decryptListOutputsMetadata(results)
  }

  public async relinquishOutput(
    ...args: Parameters<WalletInterface['relinquishOutput']>
  ): ReturnType<WalletInterface['relinquishOutput']> {
    const [requestArgs, originator] = args

    // Delegate to permission module if needed
    const pModuleResult = await this.delegateToPModuleIfNeeded(
      requestArgs.basket,
      'relinquishOutput',
      requestArgs,
      originator!,
      transformedArgs =>
        awaitFromSync(() => this.underlying.relinquishOutput(transformedArgs as RelinquishOutputArgs, originator))
    )
    if (pModuleResult !== null) {
      return pModuleResult
    }

    await this.ensureBasketAccess({
      originator: originator!,
      basket: requestArgs.basket,
      reason: 'relinquishOutput',
      usageType: 'removal'
    })
    return await this.underlying.relinquishOutput(...args)
  }

  public async getPublicKey(
    ...args: Parameters<WalletInterface['getPublicKey']>
  ): ReturnType<WalletInterface['getPublicKey']> {
    const [requestArgs, originator] = args

    if (requestArgs.protocolID != null) {
      // Delegate to permission module if needed
      const pModuleResult = await this.delegateToPModuleIfNeeded(
        requestArgs.protocolID[1],
        'getPublicKey',
        requestArgs,
        originator!,
        transformedArgs =>
          awaitFromSync(() => this.underlying.getPublicKey(transformedArgs as GetPublicKeyArgs, originator))
      )
      if (pModuleResult !== null) {
        return pModuleResult
      }

      // Not a P-protocol, continue with normal permission flow
      await this.ensureProtocolPermission({
        originator: originator!,
        privileged: requestArgs.privileged!,
        protocolID: requestArgs.protocolID,
        counterparty: requestArgs.counterparty || 'self',
        reason: requestArgs.privilegedReason,
        seekPermission: requestArgs.seekPermission,
        usageType: 'publicKey'
      })
    }

    if (requestArgs.identityKey) {
      // We also require a minimal protocol permission to retrieve the user's identity key
      await this.ensureProtocolPermission({
        originator: originator!,
        privileged: requestArgs.privileged!,
        protocolID: [1, 'identity key retrieval'],
        counterparty: 'self',
        reason: requestArgs.privilegedReason,
        seekPermission: requestArgs.seekPermission,
        usageType: 'identityKey'
      })
    }

    return await this.underlying.getPublicKey(...args)
  }

  public async revealCounterpartyKeyLinkage(
    ...args: Parameters<WalletInterface['revealCounterpartyKeyLinkage']>
  ): ReturnType<WalletInterface['revealCounterpartyKeyLinkage']> {
    const [requestArgs, originator] = args
    await this.ensureProtocolPermission({
      originator: originator!,
      privileged: requestArgs.privileged!,
      protocolID: [2, `counterparty key linkage revelation ${requestArgs.counterparty}`],
      counterparty: requestArgs.verifier,
      reason: requestArgs.privilegedReason,
      usageType: 'counterpartyLinkageRevelation'
    })
    return await this.underlying.revealCounterpartyKeyLinkage(...args)
  }

  public async revealSpecificKeyLinkage(
    ...args: Parameters<WalletInterface['revealSpecificKeyLinkage']>
  ): ReturnType<WalletInterface['revealSpecificKeyLinkage']> {
    const [requestArgs, originator] = args
    // Key linkage discloses the derived key. A permission module has no hook
    // for this method, and an admin protocol belongs to the wallet itself, so
    // neither namespace is open to an application.
    const linkedProtocolName = requestArgs.protocolID[1]
    if (
      !this.isAdminOriginator(originator!) &&
      (isPermissionModuleName(linkedProtocolName) || this.isAdminProtocol(requestArgs.protocolID))
    ) {
      throw new Error(`Key linkage for the reserved protocol “${linkedProtocolName}” is not available.`)
    }
    await this.ensureProtocolPermission({
      originator: originator!,
      privileged: requestArgs.privileged!,
      protocolID: [
        2,
        `specific key linkage revelation ${requestArgs.protocolID[1]} ${requestArgs.protocolID[0] === 2 ? requestArgs.keyID : 'all'}`
      ],
      counterparty: requestArgs.verifier,
      reason: requestArgs.privilegedReason,
      usageType: 'specificLinkageRevelation'
    })
    return await this.underlying.revealSpecificKeyLinkage(...args)
  }

  public async encrypt(...args: Parameters<WalletInterface['encrypt']>): ReturnType<WalletInterface['encrypt']> {
    const [requestArgs, originator] = args
    // Delegate to permission module if needed
    const pModuleResult = await this.delegateToPModuleIfNeeded(
      requestArgs.protocolID[1],
      'encrypt',
      requestArgs,
      originator!,
      transformedArgs => awaitFromSync(() => this.underlying.encrypt(transformedArgs as WalletEncryptArgs, originator))
    )
    if (pModuleResult !== null) {
      return pModuleResult
    }
    await this.ensureProtocolPermission({
      originator: originator!,
      protocolID: requestArgs.protocolID,
      privileged: requestArgs.privileged!,
      counterparty: requestArgs.counterparty || 'self',
      reason: requestArgs.privilegedReason,
      seekPermission: requestArgs.seekPermission,
      usageType: 'encrypting'
    })
    return await this.underlying.encrypt(...args)
  }

  public async decrypt(...args: Parameters<WalletInterface['decrypt']>): ReturnType<WalletInterface['decrypt']> {
    const [requestArgs, originator] = args
    // Delegate to permission module if needed
    const pModuleResult = await this.delegateToPModuleIfNeeded(
      requestArgs.protocolID[1],
      'decrypt',
      requestArgs,
      originator!,
      transformedArgs => awaitFromSync(() => this.underlying.decrypt(transformedArgs as WalletDecryptArgs, originator))
    )
    if (pModuleResult !== null) {
      return pModuleResult
    }
    await this.ensureProtocolPermission({
      originator: originator!,
      privileged: requestArgs.privileged!,
      protocolID: requestArgs.protocolID,
      counterparty: requestArgs.counterparty || 'self',
      reason: requestArgs.privilegedReason,
      seekPermission: requestArgs.seekPermission,
      usageType: 'encrypting'
    })
    return await this.underlying.decrypt(...args)
  }

  public async createHmac(
    ...args: Parameters<WalletInterface['createHmac']>
  ): ReturnType<WalletInterface['createHmac']> {
    const [requestArgs, originator] = args
    // Delegate to permission module if needed
    const pModuleResult = await this.delegateToPModuleIfNeeded(
      requestArgs.protocolID[1],
      'createHmac',
      requestArgs,
      originator!,
      transformedArgs => awaitFromSync(() => this.underlying.createHmac(transformedArgs as CreateHmacArgs, originator))
    )
    if (pModuleResult !== null) {
      return pModuleResult
    }
    await this.ensureProtocolPermission({
      originator: originator!,
      privileged: requestArgs.privileged!,
      protocolID: requestArgs.protocolID,
      counterparty: requestArgs.counterparty || 'self',
      reason: requestArgs.privilegedReason,
      seekPermission: requestArgs.seekPermission,
      usageType: 'hmac'
    })
    return await this.underlying.createHmac(...args)
  }

  public async verifyHmac(
    ...args: Parameters<WalletInterface['verifyHmac']>
  ): ReturnType<WalletInterface['verifyHmac']> {
    const [requestArgs, originator] = args
    // Delegate to permission module if needed
    const pModuleResult = await this.delegateToPModuleIfNeeded(
      requestArgs.protocolID[1],
      'verifyHmac',
      requestArgs,
      originator!,
      transformedArgs => awaitFromSync(() => this.underlying.verifyHmac(transformedArgs as VerifyHmacArgs, originator))
    )
    if (pModuleResult !== null) {
      return pModuleResult
    }
    await this.ensureProtocolPermission({
      originator: originator!,
      privileged: requestArgs.privileged!,
      protocolID: requestArgs.protocolID,
      counterparty: requestArgs.counterparty || 'self',
      reason: requestArgs.privilegedReason,
      seekPermission: requestArgs.seekPermission,
      usageType: 'hmac'
    })
    return await this.underlying.verifyHmac(...args)
  }

  public async createSignature(
    ...args: Parameters<WalletInterface['createSignature']>
  ): ReturnType<WalletInterface['createSignature']> {
    const [requestArgs, originator] = args
    // Delegate to permission module if needed
    const pModuleResult = await this.delegateToPModuleIfNeeded(
      requestArgs.protocolID[1],
      'createSignature',
      requestArgs,
      originator!,
      transformedArgs =>
        awaitFromSync(() => this.underlying.createSignature(transformedArgs as CreateSignatureArgs, originator))
    )
    if (pModuleResult !== null) {
      return pModuleResult
    }
    await this.ensureProtocolPermission({
      originator: originator!,
      privileged: requestArgs.privileged!,
      protocolID: requestArgs.protocolID,
      counterparty: requestArgs.counterparty || 'self',
      reason: requestArgs.privilegedReason,
      seekPermission: requestArgs.seekPermission,
      usageType: 'signing'
    })
    return await this.underlying.createSignature(...args)
  }

  public async verifySignature(
    ...args: Parameters<WalletInterface['verifySignature']>
  ): ReturnType<WalletInterface['verifySignature']> {
    const [requestArgs, originator] = args
    // Delegate to permission module if needed
    const pModuleResult = await this.delegateToPModuleIfNeeded(
      requestArgs.protocolID[1],
      'verifySignature',
      requestArgs,
      originator!,
      transformedArgs =>
        awaitFromSync(() => this.underlying.verifySignature(transformedArgs as VerifySignatureArgs, originator))
    )
    if (pModuleResult !== null) {
      return pModuleResult
    }
    await this.ensureProtocolPermission({
      originator: originator!,
      privileged: requestArgs.privileged!,
      protocolID: requestArgs.protocolID,
      counterparty: requestArgs.counterparty || 'self',
      reason: requestArgs.privilegedReason,
      seekPermission: requestArgs.seekPermission,
      usageType: 'signing'
    })
    return await this.underlying.verifySignature(...args)
  }

  public async acquireCertificate(
    ...args: Parameters<WalletInterface['acquireCertificate']>
  ): ReturnType<WalletInterface['acquireCertificate']> {
    const [requestArgs, originator] = args
    if (this.config.seekCertificateAcquisitionPermissions) {
      await this.ensureProtocolPermission({
        originator: originator!,
        privileged: requestArgs.privileged!,
        protocolID: [1, `certificate acquisition ${requestArgs.type}`],
        counterparty: 'self',
        reason: requestArgs.privilegedReason,
        usageType: 'generic'
      })
    }
    return await this.underlying.acquireCertificate(...args)
  }

  public async listCertificates(
    ...args: Parameters<WalletInterface['listCertificates']>
  ): ReturnType<WalletInterface['listCertificates']> {
    const [requestArgs, originator] = args
    if (this.config.seekCertificateListingPermissions) {
      await this.ensureProtocolPermission({
        originator: originator!,
        privileged: requestArgs.privileged!,
        protocolID: [1, 'certificate list'],
        counterparty: 'self',
        reason: requestArgs.privilegedReason,
        usageType: 'generic'
      })
    }
    return await this.underlying.listCertificates(...args)
  }

  public async proveCertificate(
    ...args: Parameters<WalletInterface['proveCertificate']>
  ): ReturnType<WalletInterface['proveCertificate']> {
    const [requestArgs, originator] = args
    await this.ensureCertificateAccess({
      originator: originator!,
      privileged: requestArgs.privileged!,
      verifier: requestArgs.verifier,
      certType: requestArgs.certificate.type!,
      fields: requestArgs.fieldsToReveal,
      reason: 'proveCertificate',
      usageType: 'disclosure'
    })
    return await this.underlying.proveCertificate(...args)
  }

  public async relinquishCertificate(
    ...args: Parameters<WalletInterface['relinquishCertificate']>
  ): ReturnType<WalletInterface['relinquishCertificate']> {
    const [requestArgs, originator] = args
    if (this.config.seekCertificateRelinquishmentPermissions) {
      await this.ensureProtocolPermission({
        originator: originator!,
        privileged: !!(requestArgs as any).privileged,
        protocolID: [1, `certificate relinquishment ${requestArgs.type}`],
        counterparty: 'self',
        reason: (requestArgs as any).privilegedReason || 'relinquishCertificate',
        usageType: 'generic'
      })
    }
    return await this.underlying.relinquishCertificate(...args)
  }

  public async discoverByIdentityKey(
    ...args: Parameters<WalletInterface['discoverByIdentityKey']>
  ): ReturnType<WalletInterface['discoverByIdentityKey']> {
    const [requestArgs, originator] = args
    if (this.config.seekPermissionsForIdentityResolution) {
      await this.ensureProtocolPermission({
        originator: originator!,
        privileged: false,
        protocolID: [1, 'identity resolution'],
        counterparty: 'self',
        reason: 'discoverByIdentityKey',
        seekPermission: requestArgs.seekPermission,
        usageType: 'generic'
      })
    }
    // The underlying wallet may satisfy this with a caller-installed local trust anchor or the
    // certificate overlay. This permission gate authorizes resolution, not external certification.
    return await this.underlying.discoverByIdentityKey(...args)
  }

  public async discoverByAttributes(
    ...args: Parameters<WalletInterface['discoverByAttributes']>
  ): ReturnType<WalletInterface['discoverByAttributes']> {
    const [requestArgs, originator] = args
    if (this.config.seekPermissionsForIdentityResolution) {
      await this.ensureProtocolPermission({
        originator: originator!,
        privileged: false,
        protocolID: [1, 'identity resolution'],
        counterparty: 'self',
        reason: 'discoverByAttributes',
        seekPermission: requestArgs.seekPermission,
        usageType: 'generic'
      })
    }
    // The underlying wallet may satisfy this with a caller-installed local trust anchor or the
    // certificate overlay. This permission gate authorizes resolution, not external certification.
    return await this.underlying.discoverByAttributes(...args)
  }

  public isAuthenticated(
    ...args: Parameters<WalletInterface['isAuthenticated']>
  ): ReturnType<WalletInterface['isAuthenticated']> {
    return awaitFromSync(() => this.underlying.isAuthenticated(...args))
  }

  public async waitForAuthentication(
    ...args: Parameters<WalletInterface['waitForAuthentication']>
  ): ReturnType<WalletInterface['waitForAuthentication']> {
    const [_, originator] = args
    if (this.config.seekGroupedPermission && originator) {
      const { normalized: normalizedOriginator } = this.prepareOriginator(originator)
      const normalized = normalizedOriginator

      await this.withGroupedPermissionFlowLock(normalized, async () => {
        // 1. Fetch manifest.json from the originator
        const groupPermissions = await this.fetchManifestGroupPermissions(normalized)
        if (groupPermissions != null) {
          // 2. Filter out already-granted permissions
          const permissionsToRequest = await this.filterAlreadyGrantedPermissions(normalized, groupPermissions)

          // 3. If any permissions are left to request, start the flow
          if (this.hasAnyPermissionsToRequest(permissionsToRequest)) {
            await this.joinOrCreateGroupedRequest(`group:${normalized}`, normalized, permissionsToRequest)
          }
        }
      })
    }

    // Finally, after handling grouped permissions, call the underlying method.
    return await this.underlying.waitForAuthentication(...args)
  }

  public getHeight(...args: Parameters<WalletInterface['getHeight']>): ReturnType<WalletInterface['getHeight']> {
    return awaitFromSync(() => this.underlying.getHeight(...args))
  }

  public getHeaderForHeight(
    ...args: Parameters<WalletInterface['getHeaderForHeight']>
  ): ReturnType<WalletInterface['getHeaderForHeight']> {
    return awaitFromSync(() => this.underlying.getHeaderForHeight(...args))
  }

  public getNetwork(...args: Parameters<WalletInterface['getNetwork']>): ReturnType<WalletInterface['getNetwork']> {
    return awaitFromSync(() => this.underlying.getNetwork(...args))
  }

  /**
   * The underlying wallet's version string with the BRC-263 capability flags of every configured
   * permission module set (see `withBrc263Flags`). A legacy underlying string is returned unchanged.
   */
  public async getVersion(
    ...args: Parameters<WalletInterface['getVersion']>
  ): ReturnType<WalletInterface['getVersion']> {
    const result = await awaitFromSync(() => this.underlying.getVersion(...args))
    return {
      ...result,
      version: withBrc263Flags(result.version, this.config.permissionModules ?? {})
    }
  }

  /* ---------------------------------------------------------------------
   *  8) INTERNAL HELPER UTILITIES
   * --------------------------------------------------------------------- */

  /** Returns true if the specified origin is the admin originator. */
  private isAdminOriginator(originator: string): boolean {
    return this.normalizeOriginator(originator) === this.adminOriginator
  }

  /**
   * Checks if the given protocol is admin-reserved per BRC-100 rules:
   *
   *  - Must not start with `admin` (admin-reserved)
   *  - Must not start with `p ` (allows for future specially permissioned protocols)
   *
   * If it violates these rules and the caller is not admin, we consider it "admin-only."
   */
  private isAdminProtocol(proto: WalletProtocol): boolean {
    const protocolName = canonicalReservedName(proto[1])
    if (protocolName.startsWith('admin')) {
      return true
    }
    return false
  }

  /**
   * Checks if the given label is admin-reserved per BRC-100 rules:
   *
   *  - Must not start with `admin` (admin-reserved)
   *  - Must not start with `p ` (permissioned labels requiring a permission module)
   *
   * If it violates these rules and the caller is not admin, we consider it "admin-only."
   */
  private isAdminLabel(label: string): boolean {
    label = canonicalReservedName(label)
    if (label.startsWith('admin')) {
      return true
    }
    if (label.startsWith('p ')) {
      return true
    }
    return false
  }

  /**
   * Checks if the given basket is admin-reserved per BRC-100 rules:
   *
   *  - Must not start with `admin`
   *  - Must not be `default` (some wallets use this for internal operations)
   *  - Must not start with `p ` (future specially permissioned baskets)
   */
  private isAdminBasket(basket: string): boolean {
    basket = canonicalReservedName(basket)
    if (basket === 'default') return true
    if (basket.startsWith('admin')) return true
    // Lists P-basket outputs past their permission modules.
    if (basket === specOpBasketPrefixOutputs) return true
    return false
  }

  /**
   * Whether the permission is satisfied without consulting on-chain tokens:
   * cached, recently granted, or — when the user just granted it and its
   * token is still minting — after the in-flight mint settles. Spares the
   * user a duplicate prompt for a grant they already made moments ago.
   */
  private async hasRecentOrPendingGrant(cacheKey: string, usageType?: string): Promise<boolean> {
    if (!this.telemetry.enabled) return await this.hasRecentOrPendingGrantCore(cacheKey, usageType)
    return await this.telemetry.withSpan(
      'wallet.permission.cache_check',
      {
        component: 'wallet-permissions'
      },
      span =>
        mapAwaitFromSync(
          () => this.hasRecentOrPendingGrantCore(cacheKey, usageType),
          result => {
            span.end({
              attributes: {
                'permission.cache_hit': result,
                'permission.mint_in_flight': this.mintsInFlight.has(cacheKey)
              }
            })
            return result
          }
        )
    )
  }

  private async hasRecentOrPendingGrantCore(cacheKey: string, usageType?: string): Promise<boolean> {
    if (this.isPermissionCached(cacheKey, usageType) || this.isRecentlyGranted(cacheKey)) return true
    const inFlight = this.mintsInFlight.get(cacheKey)
    if (inFlight == null) return false
    await inFlight
    return this.isPermissionCached(cacheKey, usageType) || this.isRecentlyGranted(cacheKey)
  }

  /**
   * Returns true if we have a cached record that the permission identified by
   * `key` is valid and unexpired.
   */
  private isPermissionCached(key: string, usageType?: string): boolean {
    // A manifest approval covers the declared scope. Individual requests
    // authorize only the approved usage. Durable mints skip the session store.
    if (usageType !== undefined) {
      for (const usage of [usageType, undefined]) {
        const sessionKey = JSON.stringify([key, usage])
        const session = this.sessionPermissions.get(sessionKey)
        if (!session) continue
        if (session.expiresAt > Date.now()) return true
        this.sessionPermissions.delete(sessionKey)
      }
    }
    const entry = this.permissionCache.get(key)
    if (entry == null) return false
    if (Date.now() - entry.cachedAt > WalletPermissionsManager.CACHE_TTL_MS) {
      this.permissionCache.delete(key)
      return false
    }
    if (this.isTokenExpired(entry.expiry)) {
      this.permissionCache.delete(key)
      return false
    }
    return true
  }

  private copySessionRequest(request: PermissionRequest): PermissionRequest {
    return {
      type: request.type,
      originator: request.originator,
      privileged: request.privileged,
      protocolID: request.protocolID == null ? undefined : [...request.protocolID],
      counterparty: request.counterparty,
      basket: request.basket,
      reason: request.reason,
      usageType: request.usageType,
      actionLabel: request.actionLabel == null ? undefined : { ...request.actionLabel },
      certificate:
        request.certificate == null ? undefined : { ...request.certificate, fields: [...request.certificate.fields] }
    }
  }

  private validateSessionDuration(duration: number): void {
    if (!this.config.differentiatePrivilegedOperations) {
      throw new Error('Session grants require privileged-operation differentiation.')
    }
    if (!Number.isSafeInteger(duration) || duration < 1 || duration > 30 * 60 * 1000) {
      throw new Error('Session duration must be between 1 ms and 30 minutes.')
    }
  }

  /** Share one store for explicit visits and unfunded mints. Install the entire scope or none. */
  private keepGrantForSession(items: GrantItem[], duration: number, reason?: 'unfunded'): PermissionGrantOutcome {
    const now = Date.now()
    const additions = new Map<string, { request: PermissionRequest; expiresAt: number }>()
    for (const { request, expiry } of items) {
      if (!['protocol', 'basket', 'certificate'].includes(request.type) || request.privileged)
        throw new Error('Spending and protected keys require a separate grant.')
      const expiresAt = expiry === 0 ? now + duration : Math.min(now + duration, expiry * 1000)
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) throw new Error('Permission expiry is invalid.')
      const scope = this.copySessionRequest(request)
      scope.originator = this.normalizeOriginator(scope.originator)
      additions.set(JSON.stringify([this.buildRequestKey(scope), scope.usageType]), { request: scope, expiresAt })
    }
    this.pruneSessionPermissions()
    if (new Set([...this.sessionPermissions.keys(), ...additions.keys()]).size > 1024)
      throw new Error('Too many active session permissions.')
    for (const [key, grant] of additions) this.sessionPermissions.set(key, grant)
    return {
      persistence: 'session',
      reason,
      grants: [...additions.values()].map(grant => ({
        ...grant,
        request: this.copySessionRequest(grant.request)
      }))
    }
  }

  private pruneSessionPermissions(): void {
    for (const [key, grant] of this.sessionPermissions)
      if (grant.expiresAt <= Date.now()) this.sessionPermissions.delete(key)
  }

  /** Active memory-only grants; never includes key material or on-chain tokens. */
  public listSessionPermissions(): Array<{ request: PermissionRequest; expiresAt: number }> {
    this.pruneSessionPermissions()
    return [...this.sessionPermissions.values()].map(grant => ({
      ...grant,
      request: this.copySessionRequest(grant.request)
    }))
  }

  /** Call on lock/logout and when the user revokes app access. Recreate the manager on profile or network change. */
  public revokeSessionPermissions(originator?: string, types?: readonly PermissionRequest['type'][]): number {
    this.pruneSessionPermissions()
    const before = this.sessionPermissions.size
    this.revokeSessionPermissionsForTypes(originator, types ? new Set(types) : undefined)
    return before - this.sessionPermissions.size
  }

  private revokeSessionPermissionsForTypes(originator?: string, types?: ReadonlySet<PermissionRequest['type']>): void {
    const origin = originator === undefined ? undefined : this.normalizeOriginator(originator)
    this.clearRevokedPermissionCaches(origin, types)
    this.clearRevokedPactCache(origin, types)
    this.clearRevokedSessionGrants(origin, types)
    this.rejectRevokedActiveRequests(origin, types)
  }

  private matchesRevokedCacheKey(
    key: string,
    origin: string | undefined,
    types: ReadonlySet<PermissionRequest['type']> | undefined
  ): boolean {
    const keyPrefixes: Array<[PermissionRequest['type'], string]> = [
      ['protocol', 'proto'],
      ['basket', 'basket'],
      ['certificate', 'cert'],
      ['spending', 'spend']
    ]
    for (const [type, prefix] of keyPrefixes) {
      if (types !== undefined && !types.has(type)) continue
      if (key.startsWith(origin === undefined ? `${prefix}:` : `${prefix}:${origin}:`)) return true
    }
    return false
  }

  private clearRevokedPermissionCaches(
    origin: string | undefined,
    types: ReadonlySet<PermissionRequest['type']> | undefined
  ): void {
    for (const key of this.permissionCache.keys()) {
      if (this.matchesRevokedCacheKey(key, origin, types)) this.permissionCache.delete(key)
    }
    for (const key of this.recentGrants.keys()) {
      if (this.matchesRevokedCacheKey(key, origin, types)) this.recentGrants.delete(key)
    }
  }

  private clearRevokedPactCache(
    origin: string | undefined,
    types: ReadonlySet<PermissionRequest['type']> | undefined
  ): void {
    if (types !== undefined && !types.has('protocol')) return
    for (const key of this.pactEstablishedCache.keys()) {
      if (origin === undefined || key.startsWith(`${origin}:`)) this.pactEstablishedCache.delete(key)
    }
  }

  private clearRevokedSessionGrants(
    origin: string | undefined,
    types: ReadonlySet<PermissionRequest['type']> | undefined
  ): void {
    for (const [key, grant] of this.sessionPermissions) {
      if (origin !== undefined && grant.request.originator !== origin) continue
      if (types !== undefined && !types.has(grant.request.type)) continue
      this.sessionPermissions.delete(key)
    }
  }

  private matchesRevokedActiveType(
    request: PermissionRequest | { originator: string; permissions: GroupedPermissions | CounterpartyPermissions },
    types: ReadonlySet<PermissionRequest['type']>
  ): boolean {
    if ('type' in request) return types.has(request.type)
    if ('protocols' in request.permissions) return types.has('protocol')
    const group = request.permissions
    return (
      (types.has('protocol') && (group.protocolPermissions?.length ?? 0) > 0) ||
      (types.has('basket') && (group.basketAccess?.length ?? 0) > 0) ||
      (types.has('certificate') && (group.certificateAccess?.length ?? 0) > 0) ||
      (types.has('spending') && group.spendingAuthorization != null)
    )
  }

  private rejectRevokedActiveRequests(
    origin: string | undefined,
    types: ReadonlySet<PermissionRequest['type']> | undefined
  ): void {
    for (const [key, active] of this.activeRequests) {
      if (origin !== undefined && active.request.originator !== origin) continue
      if (types !== undefined && !this.matchesRevokedActiveType(active.request, types)) continue
      this.endPrompt(key)
    }
  }

  private endPrompt(requestID: string): void {
    const active = this.activeRequests.get(requestID)
    if (!active) return
    const error = Object.assign(new Error('Permission session ended.'), { code: 'ERR_PERMISSION_DENIED' })
    this.settleActiveGrant(requestID, active, 'reject', error)
  }

  /** Caches the fact that the permission for `key` is valid until `expiry`. */
  private cachePermission(key: string, expiry: number, source?: string): void {
    this.permissionCache.set(key, { expiry, cachedAt: Date.now(), source })
  }

  /** Records that a non-spending permission was just granted so we can skip re-prompting briefly. */
  private markRecentGrant(request: PermissionRequest, expiry = 0): void {
    if (request.type === 'spending') return
    const key = this.buildRequestKey(request)
    if (!key) return
    const cover = Date.now() + WalletPermissionsManager.RECENT_GRANT_COVER_MS
    this.recentGrants.set(key, expiry > 0 ? Math.min(cover, expiry * 1000) : cover)
  }

  /** Returns true if we are inside the short "cover window" immediately after granting permission. */
  private isRecentlyGranted(key: string): boolean {
    const expiry = this.recentGrants.get(key)
    if (!expiry) return false
    if (Date.now() > expiry) {
      this.recentGrants.delete(key)
      return false
    }
    return true
  }

  /**
   * Normalizes originator domains to their lowercase hostname. BRC-100
   * permission authority is hostname-scoped, so every port shares the same
   * grants and admin status. Wallet admin checks use this same helper.
   */
  private normalizeOriginator(originator?: string): string {
    return normalizeOriginatorDomain(originator)
  }

  private isWhitelistedCounterpartyProtocol(counterparty: string, protocolID: WalletProtocol): boolean {
    const whitelist = this.config.whitelistedCounterparties
    if (whitelist == null) return false
    if (!counterparty || counterparty === 'self' || counterparty === 'anyone') return false

    const protocols =
      whitelist[counterparty] || whitelist[counterparty.toLowerCase()] || whitelist[counterparty.toUpperCase()]
    if (!protocols || protocols.length === 0) return false

    const protoName = (protocolID?.[1] ?? '').toString().toLowerCase()
    if (!protoName) return false
    return protocols.some(p => (p ?? '').toString().toLowerCase() === protoName)
  }

  /**
   * Produces a normalized originator value along with the set of legacy
   * representations that should be considered when searching for existing
   * permission tokens (for backwards compatibility).
   */
  private prepareOriginator(originator?: string): {
    normalized: string
    lookupValues: Array<string | undefined>
  } {
    const trimmed = originator?.trim()
    if (!trimmed) {
      throw new Error('Originator is required for permission checks.')
    }
    if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)) {
      throw new Error('Originator must be a domain name with an optional port, without a URL scheme.')
    }
    let parsed: URL
    try {
      parsed = new URL(`https://${trimmed}`)
    } catch {
      throw new Error('Originator must be a valid domain name with an optional port.')
    }
    if (
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      throw new Error('Originator must not contain credentials, a path, query parameters, or a fragment.')
    }
    const hostname = parsed.hostname.toLowerCase()
    if (hostname.includes(':') || /^\d+(?:\.\d+){3}$/u.test(hostname)) {
      throw new Error('IP address originators are not permitted.')
    }
    if (
      hostname !== 'localhost' &&
      !hostname.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/u.test(label))
    ) {
      throw new Error('Originator must be a valid DNS hostname.')
    }
    const normalized = this.normalizeOriginator(trimmed) || trimmed.toLowerCase()
    // Search both current canonical tags and exact legacy tags first. The
    // untagged bounded fallback lets a grant minted for another port on this
    // hostname remain usable; decoded token fields are still authenticated and
    // compared to `normalized` before acceptance.
    const lookupValues: Array<string | undefined> = Array.from(
      new Set<string | undefined>([trimmed, normalized, undefined])
    )
    return { normalized, lookupValues }
  }

  /**
   * Builds a unique list of originator variants that should be searched when
   * looking up on-chain tokens (e.g., legacy raw + normalized forms).
   */
  private buildOriginatorLookupValues(...origins: Array<string | undefined>): string[] {
    const variants = new Set<string>()
    for (const origin of origins) {
      const trimmed = origin?.trim()
      if (trimmed) {
        variants.add(trimmed)
      }
    }
    return Array.from(variants)
  }

  /**
   * Builds a "map key" string so that identical requests (e.g. "protocol:domain:true:protoName:counterparty")
   * do not produce multiple user prompts.
   */
  private buildRequestKey(r: PermissionRequest): string {
    const normalizedOriginator = this.normalizeOriginator(r.originator)
    switch (r.type) {
      case 'protocol':
        return `proto:${normalizedOriginator}:${!!r.privileged}:${r.protocolID?.join(',')}:${r.counterparty}`
      case 'basket':
        return `basket:${normalizedOriginator}:${r.basket}`
      case 'certificate':
        return `cert:${normalizedOriginator}:${JSON.stringify([
          !!r.privileged,
          r.certificate?.verifier,
          r.certificate?.certType,
          [...new Set(r.certificate?.fields ?? [])].sort((a, b) => {
            const localeOrder = a.localeCompare(b)
            if (localeOrder !== 0) return localeOrder
            if (a < b) return -1
            if (a > b) return 1
            return 0
          })
        ])}`
      case 'spending':
        return `spend:${normalizedOriginator}:${r.spending?.satoshis}`
    }
  }

  private buildActiveRequestKey(r: PermissionRequest): string {
    const base = this.buildRequestKey(r)
    if (r.type === 'spending') {
      this.spendingRequestSequence += 1
      return `${base}:request:${this.spendingRequestSequence}`
    }
    if (r.type === 'protocol' || r.type === 'basket' || r.type === 'certificate') {
      return `${base}:${r.usageType ?? ''}`
    }
    return base
  }
}
