import { defaultHttpClient, type HttpClient } from '@bsv/sdk'

/** Configuration options shared by ARC-compatible broadcasters. */
export interface ArcConfig {
  /** Only report success after the provider observes network acceptance. Defaults to false. */
  requireNetworkAcceptance?: boolean
  /** Authentication token for the ARC API. */
  apiKey?: string
  /** The explicitly trusted HTTP adapter used to make provider requests. */
  httpClient?: HttpClient
  /** Deployment id sent in the XDeployment-ID header. */
  deploymentId?: string
  /** Notification callback endpoint for proofs and double-spend notifications. */
  callbackUrl?: string
  /** Access token sent to the configured notification callback. */
  callbackToken?: string
  /** Additional request headers, snapshotted when the provider is constructed. */
  headers?: Record<string, string>
}

export interface NormalizedArcProviderConfig {
  requireNetworkAcceptance: boolean
  apiKey?: string
  httpClient: HttpClient
  deploymentId: string
  callbackUrl?: string
  callbackToken?: string
  headers?: Readonly<Record<string, string>>
}

const MAX_CONFIGURATION_PROPERTIES = 32
const MAX_CUSTOM_HEADERS = 64

function containsControlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0)!
    if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) return true
  }
  return false
}

function plainOwnDataProperties(
  value: unknown,
  label: string,
  maximumProperties: number
): Record<string, PropertyDescriptor> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an accessor-free plain data object.`)
  }
  const prototype = Object.getPrototypeOf(value)
  const properties = Object.getOwnPropertyDescriptors(value)
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Object.getOwnPropertySymbols(value).length !== 0 ||
    Object.keys(properties).length > maximumProperties ||
    Object.values(properties).some(property => property.get != null || property.set != null)
  ) {
    throw new TypeError(`${label} must be an accessor-free plain data object.`)
  }
  return properties
}

function optionalHeaderText(value: unknown, label: string, maximumBytes: number): string | undefined {
  if (value === undefined) return undefined
  if (
    typeof value !== 'string' ||
    new TextEncoder().encode(value).byteLength > maximumBytes ||
    containsControlCharacter(value)
  ) {
    throw new TypeError(`${label} must be bounded text without control characters.`)
  }
  return value
}

function snapshotHeaders(value: unknown): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return undefined
  const properties = plainOwnDataProperties(value, 'ARC headers', MAX_CUSTOM_HEADERS)
  const headers = Object.create(null) as Record<string, string>
  for (const [name, property] of Object.entries(properties)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(name)) {
      throw new TypeError(`ARC header name is invalid: ${name}`)
    }
    const headerValue = optionalHeaderText(property.value, `ARC header ${name}`, 8192)
    if (headerValue === undefined) {
      throw new TypeError(`ARC header ${name} must be a string.`)
    }
    headers[name] = headerValue
  }
  return Object.freeze(headers)
}

function validateHttpClient(value: unknown): HttpClient {
  const client = value ?? defaultHttpClient()
  if (client == null || typeof client !== 'object' || typeof (client as HttpClient).request !== 'function') {
    throw new TypeError('ARC httpClient must provide request().')
  }
  return client as HttpClient
}

/** Snapshot security-relevant ARC/BSV Broadcaster constructor configuration exactly once. */
export function normalizeArcProviderConfig(
  config: string | ArcConfig | undefined,
  defaultDeploymentId: () => string
): NormalizedArcProviderConfig {
  if (typeof config === 'string') {
    return Object.freeze({
      requireNetworkAcceptance: false,
      apiKey: optionalHeaderText(config, 'ARC API key', 16 * 1024),
      httpClient: defaultHttpClient(),
      deploymentId: defaultDeploymentId()
    })
  }

  const properties = plainOwnDataProperties(config ?? {}, 'ARC config', MAX_CONFIGURATION_PROPERTIES)
  const read = (name: string): unknown => properties[name]?.value
  const requireNetworkAcceptance = read('requireNetworkAcceptance')
  if (requireNetworkAcceptance !== undefined && typeof requireNetworkAcceptance !== 'boolean')
    throw new TypeError('ARC requireNetworkAcceptance must be a boolean.')
  return Object.freeze({
    requireNetworkAcceptance: requireNetworkAcceptance === true,
    apiKey: optionalHeaderText(read('apiKey'), 'ARC API key', 16 * 1024),
    httpClient: validateHttpClient(read('httpClient')),
    deploymentId: optionalHeaderText(read('deploymentId'), 'ARC deployment ID', 256) ?? defaultDeploymentId(),
    callbackUrl: optionalHeaderText(read('callbackUrl'), 'ARC callback URL', 2048),
    callbackToken: optionalHeaderText(read('callbackToken'), 'ARC callback token', 16 * 1024),
    headers: snapshotHeaders(read('headers'))
  })
}
