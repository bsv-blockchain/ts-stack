# API

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

## Interfaces

|                                                                                 |                                                                                 |                                                                             |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [ArcadeMerkleProof](#interface-arcademerkleproof)                               | [OverlayAnchorProbeResult](#interface-overlayanchorproberesult)                 | [PrivatePurchaseHTTPDisclosure](#interface-privatepurchasehttpdisclosure)   |
| [ArcadeProviderConfig](#interface-arcadeproviderconfig)                         | [OverlayLookupOutputSummary](#interface-overlaylookupoutputsummary)             | [PrivatePurchaseHTTPPrepared](#interface-privatepurchasehttpprepared)       |
| [BannedRecord](#interface-bannedrecord)                                         | [OverlayLookupProbe](#interface-overlaylookupprobe)                             | [PrivatePurchaseHTTPService](#interface-privatepurchasehttpservice)         |
| [ChaintracksHeader](#interface-chaintracksheader)                               | [OverlayLookupProbeResult](#interface-overlaylookupproberesult)                 | [PrivatePurchaseRouteOptions](#interface-privatepurchaserouteoptions)       |
| [ChaintracksProviderConfig](#interface-chaintracksproviderconfig)               | [OverlayMaintenanceConfig](#interface-overlaymaintenanceconfig)                 | [ProposalHTTPBinding](#interface-proposalhttpbinding)                       |
| [CorsPolicyOptions](#interface-corspolicyoptions)                               | [OverlayMaintenanceResult](#interface-overlaymaintenanceresult)                 | [ProposalHTTPCaller](#interface-proposalhttpcaller)                         |
| [EdgePolicyConfig](#interface-edgepolicyconfig)                                 | [OverlayMonitorConfig](#interface-overlaymonitorconfig)                         | [ProposalHTTPControl](#interface-proposalhttpcontrol)                       |
| [EngineConfig](#interface-engineconfig)                                         | [OverlayMonitorLogger](#interface-overlaymonitorlogger)                         | [ProposalHTTPDisclosure](#interface-proposalhttpdisclosure)                 |
| [HealthCheckDefinition](#interface-healthcheckdefinition)                       | [OverlayMonitorReport](#interface-overlaymonitorreport)                         | [ProposalHTTPJournal](#interface-proposalhttpjournal)                       |
| [HealthCheckResult](#interface-healthcheckresult)                               | [OverlayMonitorTarget](#interface-overlaymonitortarget)                         | [ProposalHTTPService](#interface-proposalhttpservice)                       |
| [HealthConfig](#interface-healthconfig)                                         | [OverlayMonitorThresholds](#interface-overlaymonitorthresholds)                 | [ProposalResponseGuardOptions](#interface-proposalresponseguardoptions)     |
| [HealthReport](#interface-healthreport)                                         | [OverlayMonitorWarning](#interface-overlaymonitorwarning)                       | [ProposalRouteOptions](#interface-proposalrouteoptions)                     |
| [HostHealthResult](#interface-hosthealthresult)                                 | [PrivateAcquisitionHTTPCaller](#interface-privateacquisitionhttpcaller)         | [RegisteredRouterContext](#interface-registeredroutercontext)               |
| [HttpServerPolicyDefaults](#interface-httpserverpolicydefaults)                 | [PrivateAcquisitionHTTPDisclosure](#interface-privateacquisitionhttpdisclosure) | [ReorgHandlerInput](#interface-reorghandlerinput)                           |
| [JanitorConfig](#interface-janitorconfig)                                       | [PrivateAcquisitionHTTPPrepared](#interface-privateacquisitionhttpprepared)     | [ReorgSseAdapterOptions](#interface-reorgsseadapteroptions)                 |
| [JanitorReport](#interface-janitorreport)                                       | [PrivateAcquisitionHTTPService](#interface-privateacquisitionhttpservice)       | [ResourceProfileValues](#interface-resourceprofilevalues)                   |
| [NamedBroadcaster](#interface-namedbroadcaster)                                 | [PrivateAcquisitionRouteOptions](#interface-privateacquisitionrouteoptions)     | [RootAdvertisementResponseGuard](#interface-rootadvertisementresponseguard) |
| [OutputLookupCaller](#interface-outputlookupcaller)                             | [PrivateOverlayHostLimits](#interface-privateoverlayhostlimits)                 | [RootAdvertisementSendJournal](#interface-rootadvertisementsendjournal)     |
| [OutputLookupCompanion](#interface-outputlookupcompanion)                       | [PrivateOverlayHostOptions](#interface-privateoverlayhostoptions)               | [RootEvictionHTTPAccess](#interface-rootevictionhttpaccess)                 |
| [OutputLookupDisclosure](#interface-outputlookupdisclosure)                     | [PrivatePublicationHTTPCaller](#interface-privatepublicationhttpcaller)         | [RootEvictionHTTPCompanion](#interface-rootevictionhttpcompanion)           |
| [OutputLookupHTTPResponse](#interface-outputlookuphttpresponse)                 | [PrivatePublicationHTTPDisclosure](#interface-privatepublicationhttpdisclosure) | [RootEvictionHTTPJournal](#interface-rootevictionhttpjournal)               |
| [OutputLookupResponseBinding](#interface-outputlookupresponsebinding)           | [PrivatePublicationHTTPPrepared](#interface-privatepublicationhttpprepared)     | [RootEvictionHTTPResponse](#interface-rootevictionhttpresponse)             |
| [OutputLookupResponseGuardOptions](#interface-outputlookupresponseguardoptions) | [PrivatePublicationHTTPService](#interface-privatepublicationhttpservice)       | [RootEvictionRouteOptions](#interface-rootevictionrouteoptions)             |
| [OutputLookupRouteOptions](#interface-outputlookuprouteoptions)                 | [PrivatePublicationRouteOptions](#interface-privatepublicationrouteoptions)     | [SecurityHeadersOptions](#interface-securityheadersoptions)                 |
| [OverlayAnchorProbe](#interface-overlayanchorprobe)                             | [PrivatePurchaseHTTPCaller](#interface-privatepurchasehttpcaller)               | [UIConfig](#interface-uiconfig)                                             |

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ArcadeMerkleProof

```ts
export interface ArcadeMerkleProof {
  txid: string
  merklePath: MerklePath
  blockHeight?: number
  blockHash?: string
  merkleRoot: string
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ArcadeProviderConfig

```ts
export interface ArcadeProviderConfig {
  apiKey?: string
  callbackUrl?: string
  callbackToken?: string
  deploymentId?: string
  headers?: Record<string, string>
  fetch?: typeof fetch
  allowPrivateHosts?: boolean
  requestTimeoutMs?: number
}
```

<details>

<summary>Interface ArcadeProviderConfig Details</summary>

#### Property allowPrivateHosts

Permit HTTP/private endpoints only for isolated local development.

```ts
allowPrivateHosts?: boolean
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: BannedRecord

Represents a banned record in the persistent ban list.
Bans survive server restarts, GASP re-syncs, and janitor runs.

```ts
export interface BannedRecord {
  type: 'domain' | 'outpoint'
  value: string
  domain?: string
  reason?: string
  bannedAt: Date
  bannedBy?: string
}
```

<details>

<summary>Interface BannedRecord Details</summary>

#### Property bannedAt

When the ban was created

```ts
bannedAt: Date
```

#### Property bannedBy

Identity key of the admin who created the ban

```ts
bannedBy?: string
```

#### Property domain

For outpoint bans, the associated domain (for reference)

```ts
domain?: string
```

#### Property reason

Human-readable reason for the ban

```ts
reason?: string
```

#### Property value

For domain bans: the domain URL. For outpoint bans: "txid.outputIndex"

```ts
value: string
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ChaintracksHeader

```ts
export interface ChaintracksHeader {
  height: number
  hash: string
  merkleRoot: string
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ChaintracksProviderConfig

```ts
export interface ChaintracksProviderConfig {
  apiPrefix?: string
  fetch?: typeof fetch
  allowPrivateHosts?: boolean
  requestTimeoutMs?: number
}
```

<details>

<summary>Interface ChaintracksProviderConfig Details</summary>

#### Property allowPrivateHosts

Permit HTTP/private endpoints only for isolated local development.

```ts
allowPrivateHosts?: boolean
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: CorsPolicyOptions

```ts
export interface CorsPolicyOptions {
  environmentPrefix: string
  methods: string[]
  allowedOrigins?: string[]
  defaultMode?: CorsMode
  allowedHeaders?: string[]
  exposedHeaders?: string[]
  allowCredentials?: boolean
  maxAgeSeconds?: number
}
```

See also: [CorsMode](#type-corsmode)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: EdgePolicyConfig

```ts
export interface EdgePolicyConfig {
  environmentPrefix: string
  allowedOrigins?: string[]
  jsonBodyLimitBytes: number
  binaryBodyLimitBytes: number
  maxConcurrentRequests: number
  http: HttpServerPolicyDefaults
  securityHeaders: SecurityHeadersOptions
}
```

See also: [HttpServerPolicyDefaults](#interface-httpserverpolicydefaults), [SecurityHeadersOptions](#interface-securityheadersoptions), [securityHeaders](#function-securityheaders)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: EngineConfig

```ts
export interface EngineConfig {
  chainTracker?: ChainTracker | 'scripts only'
  shipTrackers?: string[]
  slapTrackers?: string[]
  broadcaster?: Broadcaster
  advertiser?: Advertiser
  syncConfiguration?: SyncConfigurationMap
  logTime?: boolean
  logPrefix?: string
  throwOnBroadcastFailure?: boolean
  overlayBroadcastFacilitator?: OverlayBroadcastFacilitator
  suppressDefaultSyncAdvertisements?: boolean
  topicAnchorHeaderResolver?: TopicAnchorHeaderResolver
  enableBASMSync?: boolean
  unprovenEvictionBlocks?: number
  reorgStreamUrl?: string
  reorgStreamAllowPrivateHosts?: boolean
  reorgScanDepth?: number
  unprovenMaintenanceIntervalMs?: number
  maxLookupResults?: number
  scriptVerifier?: BdkVerifierInterface
}
```

See also: [SyncConfigurationMap](#type-syncconfigurationmap), [TopicAnchorHeaderResolver](#type-topicanchorheaderresolver)

<details>

<summary>Interface EngineConfig Details</summary>

#### Property maxLookupResults

Maximum lookup formulas hydrated by the engine. Use -1 to opt out.

```ts
maxLookupResults?: number
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: HealthCheckDefinition

```ts
export interface HealthCheckDefinition {
  name: string
  scope?: 'live' | 'ready'
  critical?: boolean
  handler: HealthCheckHandler
}
```

See also: [HealthCheckHandler](#type-healthcheckhandler)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: HealthCheckResult

```ts
export interface HealthCheckResult {
  name: string
  scope: 'live' | 'ready'
  status: HealthStatus
  critical: boolean
  message?: string
  details?: Record<string, any>
  durationMs: number
}
```

See also: [HealthStatus](#type-healthstatus)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: HealthConfig

```ts
export interface HealthConfig {
  includeDetails: boolean
  timeoutMs: number
  contextProvider?: () => Promise<Record<string, any> | undefined> | Record<string, any> | undefined
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: HealthReport

```ts
export interface HealthReport {
  status: HealthStatus
  live: boolean
  ready: boolean
  service: {
    name: string
    advertisableFQDN: string
    port: number
    network: OverlayNetwork
    startedAt?: string
    uptimeMs: number
    topicManagerCount: number
    lookupServiceCount: number
  }
  checks: HealthCheckResult[]
  context?: Record<string, any>
}
```

See also: [HealthCheckResult](#interface-healthcheckresult), [HealthStatus](#type-healthstatus), [OverlayNetwork](#type-overlaynetwork)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: HostHealthResult

Health status of a single record

```ts
export interface HostHealthResult {
  txid: string
  outputIndex: number
  domain: string
  topic?: string
  service?: string
  identityKey?: string
  createdAt?: Date
  healthy: boolean
  downCount: number
  responseTimeMs?: number
  statusCode?: number
  error?: string
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: HttpServerPolicyDefaults

```ts
export interface HttpServerPolicyDefaults {
  requestTimeoutMs: number
  headersTimeoutMs: number
  keepAliveTimeoutMs: number
  socketTimeoutMs: number
  maxRequestsPerSocket: number
  maxConnections?: number
}
```

<details>

<summary>Interface HttpServerPolicyDefaults Details</summary>

#### Property maxConnections

Open TCP/WebSocket connections retained by one process. Default: 1,000.

```ts
maxConnections?: number
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: JanitorConfig

Configuration for the Janitor Service

```ts
export interface JanitorConfig {
  mongoDb: Db
  logger?: typeof console
  requestTimeoutMs?: number
  hostDownRevokeScore?: number
  banService?: BanService
  autoBanOnRemoval?: boolean
  allowPrivateHosts?: boolean
  batchSize?: number
  maxReportResults?: number
  fetchImpl?: typeof fetch
}
```

See also: [BanService](#class-banservice)

<details>

<summary>Interface JanitorConfig Details</summary>

#### Property allowPrivateHosts

Permit loopback/private IPs, HTTP, and non-standard ports for isolated
development environments. Never enable this on an internet-facing node.

```ts
allowPrivateHosts?: boolean
```

#### Property autoBanOnRemoval

Whether to auto-ban domains when they exceed the down threshold (default: true)

```ts
autoBanOnRemoval?: boolean
```

#### Property banService

Optional BanService for persisting bans when hosts are removed

```ts
banService?: BanService
```

See also: [BanService](#class-banservice)

#### Property batchSize

Mongo cursor batch size. This controls retained scan memory, not coverage.

```ts
batchSize?: number
```

#### Property fetchImpl

Injectable fetch for tests or an explicitly controlled transport.

```ts
fetchImpl?: typeof fetch
```

#### Property maxReportResults

Maximum detailed results retained in a report. Use -1 to retain all results.

```ts
maxReportResults?: number
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: JanitorReport

Summary report from a janitor run

```ts
export interface JanitorReport {
  startedAt: Date
  completedAt: Date
  durationMs: number
  shipResults: HostHealthResult[]
  slapResults: HostHealthResult[]
  resultsTruncated: boolean
  summary: {
    totalChecked: number
    healthy: number
    unhealthy: number
    removed: number
    banned: number
  }
}
```

See also: [HostHealthResult](#interface-hosthealthresult)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: NamedBroadcaster

```ts
export interface NamedBroadcaster {
  name: string
  broadcaster: Broadcaster
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OutputLookupCaller

```ts
export interface OutputLookupCaller {
  principal: string | null
  capabilityDigest: string
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OutputLookupCompanion

Structural companion port: no ESM-only runtime dependency in this dual-format package.

```ts
export interface OutputLookupCompanion {
  open(
    input: unknown,
    caller: OutputLookupCaller,
    signal?: AbortSignal
  ): Promise<OutputLookupHTTPResponse>
  read(
    input: unknown,
    caller: OutputLookupCaller,
    signal?: AbortSignal
  ): Promise<OutputLookupHTTPResponse>
  close(
    input: unknown,
    caller: OutputLookupCaller,
    signal?: AbortSignal
  ): Promise<OutputLookupHTTPResponse>
}
```

See also: [OutputLookupCaller](#interface-outputlookupcaller), [OutputLookupHTTPResponse](#interface-outputlookuphttpresponse)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OutputLookupDisclosure

```ts
export interface OutputLookupDisclosure {
  bind(
    operation: 'open' | 'read',
    body: string,
    caller: OutputLookupCaller
  ): OutputLookupResponseBinding
  control(body: string, caller: OutputLookupCaller): OutputLookupResponseBinding
}
```

See also: [OutputLookupCaller](#interface-outputlookupcaller), [OutputLookupResponseBinding](#interface-outputlookupresponsebinding)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OutputLookupHTTPResponse

```ts
export interface OutputLookupHTTPResponse {
  body: string
  headers: {
    'x-bsv-overlay-capability': string
    'x-bsv-overlay-profile': string
  }
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OutputLookupResponseBinding

Structural private host port. Implementations own current session/access checks and native enqueue.

```ts
export interface OutputLookupResponseBinding {
  enqueue(
    bytes: Uint8Array,
    identity: string,
    enqueue: (bytes: Uint8Array) => undefined,
    signal: AbortSignal
  ): Promise<void>
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OutputLookupResponseGuardOptions

```ts
export interface OutputLookupResponseGuardOptions {
  disclosure: OutputLookupDisclosure
  caller: OutputLookupCaller
  initial:
    | {
        operation: 'open' | 'read' | 'close'
        body: string
      }
    | {
        error: unknown
      }
  controlHeaders: Readonly<Record<string, string>>
}
```

See also: [OutputLookupCaller](#interface-outputlookupcaller), [OutputLookupDisclosure](#interface-outputlookupdisclosure)

<details>

<summary>Interface OutputLookupResponseGuardOptions Details</summary>

#### Property controlHeaders

Complete safe CORS/profile headers; never copied from the signed candidate.

```ts
controlHeaders: Readonly<Record<string, string>>
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OutputLookupRouteOptions

```ts
export interface OutputLookupRouteOptions {
  companion: OutputLookupCompanion
  disclosure?: OutputLookupDisclosure
  service: string
  baseURL: string
  identity: string
  chain: {
    network: string
    genesisHash: string
  }
  authentication: 'none' | 'brc103'
  authenticate?: RequestHandler
  handleHandshake?: boolean
  manifest(): unknown
  now(): string
  allowedOrigins: readonly string[]
  allowLocalHTTP?: boolean
  maximumRequests?: number
  maximumRequestBytes?: number
  maximumResponseBytes?: number
}
```

See also: [OutputLookupCompanion](#interface-outputlookupcompanion), [OutputLookupDisclosure](#interface-outputlookupdisclosure)

<details>

<summary>Interface OutputLookupRouteOptions Details</summary>

#### Property authenticate

The same middleware instance must handle the root handshake and these signed requests.

```ts
authenticate?: RequestHandler
```

#### Property disclosure

Optional post-signing native session/access gate. Requires BRC-103 authentication.

```ts
disclosure?: OutputLookupDisclosure
```

See also: [OutputLookupDisclosure](#interface-outputlookupdisclosure)

#### Property handleHandshake

Include the root handshake route only once per HTTP origin. Defaults to true.

```ts
handleHandshake?: boolean
```

#### Property service

One service binding per concrete base path. Separate paths may host other companions.

```ts
service: string
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayAnchorProbe

```ts
export interface OverlayAnchorProbe {
  name?: string
  topic: string
  expectedTac?: string
  expectedBlockHeight?: number
  currentHeight?: number
  maxTipLagBlocks?: number
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayAnchorProbeResult

```ts
export interface OverlayAnchorProbeResult {
  target: string
  url: string
  probe: string
  topic: string
  status: number
  ok: boolean
  responseBytes: number
  blockHeight?: number
  tac?: string
  warnings: OverlayMonitorWarning[]
  durationMs: number
  error?: string
}
```

See also: [OverlayMonitorWarning](#interface-overlaymonitorwarning)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayLookupOutputSummary

```ts
export interface OverlayLookupOutputSummary {
  outputIndex: number
  txid?: string
  beefBytes: number
  txCount?: number
  proofCount?: number
  txsWithoutProof?: number
  subjectHasProof?: boolean
  subjectRawTxBytes?: number
  currentToSubjectRawRatio?: number
  contextBytes?: number
  error?: string
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayLookupProbe

```ts
export interface OverlayLookupProbe {
  name?: string
  service: string
  query: unknown
  maxOutputs?: number
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayLookupProbeResult

```ts
export interface OverlayLookupProbeResult {
  target: string
  url: string
  probe: string
  service: string
  status: number
  ok: boolean
  responseBytes: number
  outputCount: number
  analyzedOutputCount: number
  outputs: OverlayLookupOutputSummary[]
  warnings: OverlayMonitorWarning[]
  durationMs: number
  error?: string
}
```

See also: [OverlayLookupOutputSummary](#interface-overlaylookupoutputsummary), [OverlayMonitorWarning](#interface-overlaymonitorwarning)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayMaintenanceConfig

```ts
export interface OverlayMaintenanceConfig {
  adminToken?: string
  headers?: Record<string, string>
  maintainUnproven?:
    | boolean
    | {
        topics?: string[]
        thresholdBlocks?: number
      }
  startBASMSync?: boolean
  janitor?: boolean
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayMaintenanceResult

```ts
export interface OverlayMaintenanceResult {
  target: string
  url: string
  operation: 'maintain-unproven' | 'start-basm-sync' | 'janitor'
  topic?: string
  status: number
  ok: boolean
  responseBytes: number
  durationMs: number
  data?: unknown
  error?: string
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayMonitorConfig

```ts
export interface OverlayMonitorConfig {
  targets: OverlayMonitorTarget[]
  thresholds?: OverlayMonitorThresholds
  intervalMs?: number
  timeoutMs?: number
  maxResponseBytes?: number
  maxAnalyzedOutputs?: number
  fetchImpl?: typeof fetch
  logger?: OverlayMonitorLogger
  onReport?: (report: OverlayMonitorReport) => Promise<void> | void
  now?: () => Date
}
```

See also: [OverlayMonitorLogger](#interface-overlaymonitorlogger), [OverlayMonitorReport](#interface-overlaymonitorreport), [OverlayMonitorTarget](#interface-overlaymonitortarget), [OverlayMonitorThresholds](#interface-overlaymonitorthresholds)

<details>

<summary>Interface OverlayMonitorConfig Details</summary>

#### Property maxAnalyzedOutputs

Default cap for BEEF outputs analyzed per probe. Defaults to 100.

```ts
maxAnalyzedOutputs?: number
```

#### Property maxResponseBytes

Hard cap for each response body. Defaults to 64 MiB.

```ts
maxResponseBytes?: number
```

#### Property timeoutMs

Per-probe request timeout in milliseconds. Defaults to 30000.

```ts
timeoutMs?: number
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayMonitorLogger

```ts
export interface OverlayMonitorLogger {
  log: (...args: any[]) => void
  warn: (...args: any[]) => void
  error: (...args: any[]) => void
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayMonitorReport

```ts
export interface OverlayMonitorReport {
  startedAt: Date
  completedAt: Date
  durationMs: number
  results: OverlayLookupProbeResult[]
  anchorResults: OverlayAnchorProbeResult[]
  maintenanceResults: OverlayMaintenanceResult[]
  summary: {
    targetCount: number
    probeCount: number
    anchorProbeCount: number
    maintenanceActionCount: number
    failedProbeCount: number
    failedMaintenanceActionCount: number
    responseBytes: number
    outputCount: number
    analyzedOutputCount: number
    outputsMissingSubjectProof: number
    warningCount: number
  }
}
```

See also: [OverlayAnchorProbeResult](#interface-overlayanchorproberesult), [OverlayLookupProbeResult](#interface-overlaylookupproberesult), [OverlayMaintenanceResult](#interface-overlaymaintenanceresult)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayMonitorTarget

```ts
export interface OverlayMonitorTarget {
  name: string
  baseUrl: string
  allowPrivateHosts?: boolean
  probes: OverlayLookupProbe[]
  anchorProbes?: OverlayAnchorProbe[]
  maintenance?: OverlayMaintenanceConfig
  headers?: Record<string, string>
}
```

See also: [OverlayAnchorProbe](#interface-overlayanchorprobe), [OverlayLookupProbe](#interface-overlaylookupprobe), [OverlayMaintenanceConfig](#interface-overlaymaintenanceconfig)

<details>

<summary>Interface OverlayMonitorTarget Details</summary>

#### Property allowPrivateHosts

Permit HTTP/private targets for isolated local development only.

```ts
allowPrivateHosts?: boolean
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayMonitorThresholds

```ts
export interface OverlayMonitorThresholds {
  responseBytes?: number
  beefBytes?: number
  txsWithoutProof?: number
  requireSubjectProof?: boolean
  anchorTipLagBlocks?: number
  expiredUnprovenCount?: number
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: OverlayMonitorWarning

```ts
export interface OverlayMonitorWarning {
  code:
    | 'response-bytes'
    | 'beef-bytes'
    | 'txs-without-proof'
    | 'subject-proof-missing'
    | 'anchor-tip-mismatch'
    | 'anchor-stale-height'
    | 'expired-unproven-state'
  message: string
  value: number | boolean
  threshold?: number | boolean
  outputIndex?: number
  txid?: string
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivateAcquisitionHTTPCaller

Supplied only after BRC-103 authentication and exact selector validation.

```ts
export interface PrivateAcquisitionHTTPCaller {
  buyer: string
  capability: string
  profile: string
  current: () => boolean
  signal: AbortSignal
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivateAcquisitionHTTPDisclosure

```ts
export interface PrivateAcquisitionHTTPDisclosure {
  prepare(
    acquisitionId: string,
    caller: PrivateAcquisitionHTTPCaller,
    options?: {
      challenge?: boolean
    }
  ): PrivateAcquisitionHTTPPrepared
  enqueueControl(input: unknown, caller: PrivateAcquisitionHTTPCaller, send: () => void): void
}
```

See also: [PrivateAcquisitionHTTPCaller](#interface-privateacquisitionhttpcaller), [PrivateAcquisitionHTTPPrepared](#interface-privateacquisitionhttpprepared)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivateAcquisitionHTTPPrepared

```ts
export interface PrivateAcquisitionHTTPPrepared {
  readonly statusCode: 200 | 402
  readonly body: string
  readonly headers: Readonly<Record<string, string>>
  enqueue(send: (body: string, headers: Readonly<Record<string, string>>) => void): void
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivateAcquisitionHTTPService

```ts
export interface PrivateAcquisitionHTTPService {
  acquire(input: unknown, payment: unknown, caller: PrivateAcquisitionHTTPCaller): Promise<string>
  recover(acquisitionId: string, caller: PrivateAcquisitionHTTPCaller): Promise<string>
}
```

See also: [PrivateAcquisitionHTTPCaller](#interface-privateacquisitionhttpcaller)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivateAcquisitionRouteOptions

```ts
export interface PrivateAcquisitionRouteOptions {
  service: PrivateAcquisitionHTTPService
  disclosure: PrivateAcquisitionHTTPDisclosure
  baseURL: string
  authenticate: RequestHandler
  handleHandshake?: boolean
  allowedOrigins?: readonly string[]
  maximumRequests?: number
  maximumWork?: number
  maximumWorkPerPrincipal?: number
  requestTimeoutMs?: number
  maximumRequestBytes?: number
  maximumResponseBytes?: number
}
```

See also: [PrivateAcquisitionHTTPDisclosure](#interface-privateacquisitionhttpdisclosure), [PrivateAcquisitionHTTPService](#interface-privateacquisitionhttpservice)

<details>

<summary>Interface PrivateAcquisitionRouteOptions Details</summary>

#### Property allowedOrigins

Omitted preserves credential-free public CORS.

```ts
allowedOrigins?: readonly string[]
```

#### Property authenticate

Share the origin's single bounded BRC-103/104 authentication instance.

```ts
authenticate: RequestHandler
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivateOverlayHostLimits

```ts
export interface PrivateOverlayHostLimits {
  request: number
  response: number
  origins?: readonly string[] | '*'
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivateOverlayHostOptions

```ts
export interface PrivateOverlayHostOptions {
  acquisition?: PrivateAcquisitionHostOptions
  publication?: PrivatePublicationHostOptions
  purchase?: PrivatePurchaseHostOptions
}
```

See also: [PrivateAcquisitionHostOptions](#type-privateacquisitionhostoptions), [PrivatePublicationHostOptions](#type-privatepublicationhostoptions), [PrivatePurchaseHostOptions](#type-privatepurchasehostoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivatePublicationHTTPCaller

Supplied only after BRC-103 authentication and exact selector validation.

```ts
export interface PrivatePublicationHTTPCaller {
  publisher: string
  capability: string
  profile: string
  current: () => boolean
  signal: AbortSignal
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivatePublicationHTTPDisclosure

```ts
export interface PrivatePublicationHTTPDisclosure {
  prepare(input: unknown, caller: PrivatePublicationHTTPCaller): PrivatePublicationHTTPPrepared
  enqueueControl(input: unknown, caller: PrivatePublicationHTTPCaller, send: () => void): void
}
```

See also: [PrivatePublicationHTTPCaller](#interface-privatepublicationhttpcaller), [PrivatePublicationHTTPPrepared](#interface-privatepublicationhttpprepared)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivatePublicationHTTPPrepared

```ts
export interface PrivatePublicationHTTPPrepared {
  readonly body: string
  readonly headers: Readonly<Record<string, string>>
  enqueue(send: (body: string, headers: Readonly<Record<string, string>>) => void): void
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivatePublicationHTTPService

```ts
export interface PrivatePublicationHTTPService {
  publish(input: unknown, caller: PrivatePublicationHTTPCaller): Promise<unknown>
  status(input: unknown, caller: PrivatePublicationHTTPCaller): Promise<unknown>
}
```

See also: [PrivatePublicationHTTPCaller](#interface-privatepublicationhttpcaller)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivatePublicationRouteOptions

```ts
export interface PrivatePublicationRouteOptions {
  service: PrivatePublicationHTTPService
  disclosure: PrivatePublicationHTTPDisclosure
  baseURL: string
  authenticate: RequestHandler
  handleHandshake?: boolean
  allowedOrigins?: readonly string[]
  maximumRequests?: number
  maximumWork?: number
  maximumWorkPerPrincipal?: number
  requestTimeoutMs?: number
  maximumRequestBytes?: number
  maximumResponseBytes?: number
}
```

See also: [PrivatePublicationHTTPDisclosure](#interface-privatepublicationhttpdisclosure), [PrivatePublicationHTTPService](#interface-privatepublicationhttpservice)

<details>

<summary>Interface PrivatePublicationRouteOptions Details</summary>

#### Property allowedOrigins

Omitted preserves credential-free public CORS.

```ts
allowedOrigins?: readonly string[]
```

#### Property authenticate

Share the origin's single bounded BRC-103/104 authentication instance.

```ts
authenticate: RequestHandler
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivatePurchaseHTTPCaller

```ts
export interface PrivatePurchaseHTTPCaller {
  buyer: string
  capability: string
  profile: string
  current: () => boolean
  signal: AbortSignal
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivatePurchaseHTTPDisclosure

```ts
export interface PrivatePurchaseHTTPDisclosure {
  prepareAsync?(
    acquisitionId: string,
    caller: PrivatePurchaseHTTPCaller,
    options?: {
      terms?: boolean
    }
  ): Promise<PrivatePurchaseHTTPPrepared>
  prepare(
    acquisitionId: string,
    caller: PrivatePurchaseHTTPCaller,
    options?: {
      terms?: boolean
    }
  ): PrivatePurchaseHTTPPrepared
  enqueueControl(input: unknown, caller: PrivatePurchaseHTTPCaller, send: () => void): void
}
```

See also: [PrivatePurchaseHTTPCaller](#interface-privatepurchasehttpcaller), [PrivatePurchaseHTTPPrepared](#interface-privatepurchasehttpprepared)

<details>

<summary>Interface PrivatePurchaseHTTPDisclosure Details</summary>

#### Method prepareAsync

Opt-in fresh alias assessment. The prepared response must retain the native
synchronous enqueue fence; this await never releases physical work capacity.

```ts
prepareAsync?(acquisitionId: string, caller: PrivatePurchaseHTTPCaller, options?: {
    terms?: boolean;
}): Promise<PrivatePurchaseHTTPPrepared>
```

See also: [PrivatePurchaseHTTPCaller](#interface-privatepurchasehttpcaller), [PrivatePurchaseHTTPPrepared](#interface-privatepurchasehttpprepared)

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivatePurchaseHTTPPrepared

```ts
export interface PrivatePurchaseHTTPPrepared {
  readonly statusCode: 200
  readonly body: string
  readonly headers: Readonly<Record<string, string>>
  enqueue(send: (body: string, headers: Readonly<Record<string, string>>) => void): void
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivatePurchaseHTTPService

```ts
export interface PrivatePurchaseHTTPService {
  prepare(input: unknown, caller: PrivatePurchaseHTTPCaller): Promise<string>
  submit(input: unknown, caller: PrivatePurchaseHTTPCaller): Promise<string>
  recover(acquisitionId: string, caller: PrivatePurchaseHTTPCaller): Promise<string>
}
```

See also: [PrivatePurchaseHTTPCaller](#interface-privatepurchasehttpcaller)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: PrivatePurchaseRouteOptions

```ts
export interface PrivatePurchaseRouteOptions {
  service: PrivatePurchaseHTTPService
  disclosure: PrivatePurchaseHTTPDisclosure
  baseURL: string
  identity: string
  authenticate: RequestHandler
  handleHandshake?: boolean
  allowedOrigins?: readonly string[]
  maximumRequests?: number
  maximumWork?: number
  maximumWorkPerPrincipal?: number
  requestTimeoutMs?: number
  maximumRequestBytes?: number
  maximumResponseBytes?: number
}
```

See also: [PrivatePurchaseHTTPDisclosure](#interface-privatepurchasehttpdisclosure), [PrivatePurchaseHTTPService](#interface-privatepurchasehttpservice)

<details>

<summary>Interface PrivatePurchaseRouteOptions Details</summary>

#### Property identity

Installed seller, independently matched to the host authentication wallet.

```ts
identity: string
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ProposalHTTPBinding

```ts
export interface ProposalHTTPBinding<Entry = unknown> {
  readonly body: string
  readonly reference: Readonly<
    Exclude<
      ProposalHTTPReference,
      {
        kind: 'control'
      }
    >
  >
  validate(entry: Entry | undefined, bytes: Uint8Array, authenticatedIdentity: string): boolean
}
```

See also: [ProposalHTTPReference](#type-proposalhttpreference)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ProposalHTTPCaller

```ts
export interface ProposalHTTPCaller {
  caller: string
  capabilityDigest: string
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ProposalHTTPControl

```ts
export interface ProposalHTTPControl {
  statusCode: number
  body: Uint8Array
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ProposalHTTPDisclosure

```ts
export interface ProposalHTTPDisclosure<Entry = unknown> {
  bind(
    operation: ProposalHTTPOperation,
    text: string,
    response: unknown,
    caller: ProposalHTTPCaller
  ): ProposalHTTPBinding<Entry>
}
```

See also: [ProposalHTTPBinding](#interface-proposalhttpbinding), [ProposalHTTPCaller](#interface-proposalhttpcaller), [ProposalHTTPOperation](#type-proposalhttpoperation)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ProposalHTTPJournal

The transport treats local journal records as opaque; their owner validates them.

```ts
export interface ProposalHTTPJournal<Entry = unknown> {
  readonly responseEnqueue: 'proposal-journal-send/1'
  enqueueResponse(
    candidate: {
      reference: ProposalHTTPReference
      bytes: Uint8Array
    },
    validate: (entry: Entry | undefined, bytes: Uint8Array) => boolean,
    enqueue: (bytes: Uint8Array) => undefined
  ): Promise<void>
}
```

See also: [ProposalHTTPReference](#type-proposalhttpreference)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ProposalHTTPService

```ts
export interface ProposalHTTPService {
  put(input: unknown, caller: ProposalHTTPCaller): Promise<unknown>
  get(input: unknown, caller: ProposalHTTPCaller): Promise<unknown>
  finalize(input: unknown, caller: ProposalHTTPCaller): Promise<unknown>
}
```

See also: [ProposalHTTPCaller](#interface-proposalhttpcaller)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ProposalResponseGuardOptions

```ts
export interface ProposalResponseGuardOptions<Entry = unknown> {
  journal: ProposalHTTPJournal<Entry>
  caller: ProposalHTTPCaller
  initial:
    | {
        binding: ProposalHTTPBinding<Entry>
      }
    | {
        error: unknown
      }
  authorizeControl(identity: string): boolean
  controlHeaders: Readonly<Record<string, string>>
}
```

See also: [ProposalHTTPBinding](#interface-proposalhttpbinding), [ProposalHTTPCaller](#interface-proposalhttpcaller), [ProposalHTTPJournal](#interface-proposalhttpjournal)

<details>

<summary>Interface ProposalResponseGuardOptions Details</summary>

#### Property controlHeaders

Locally constructed CORS/profile fields only. Candidate headers are never copied.

```ts
controlHeaders: Readonly<Record<string, string>>
```

#### Property initial

Exactly one initial data binding or sanitized control packet.

```ts
initial: {
    binding: ProposalHTTPBinding<Entry>;
} | {
    error: unknown;
}
```

See also: [ProposalHTTPBinding](#interface-proposalhttpbinding)

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ProposalRouteOptions

```ts
export interface ProposalRouteOptions<Entry = unknown> {
  service: ProposalHTTPService
  disclosure: ProposalHTTPDisclosure<Entry>
  journal: ProposalHTTPJournal<Entry>
  baseURL: string
  authenticate: RequestHandler
  handleHandshake?: boolean
  authorizeControl(identity: string): boolean
  allowedOrigins?: readonly string[]
  maximumRequests?: number
  maximumWork?: number
  maximumWorkPerPrincipal?: number
  requestTimeoutMs?: number
  maximumRequestBytes?: number
  maximumResponseBytes?: number
}
```

See also: [ProposalHTTPDisclosure](#interface-proposalhttpdisclosure), [ProposalHTTPJournal](#interface-proposalhttpjournal), [ProposalHTTPService](#interface-proposalhttpservice)

<details>

<summary>Interface ProposalRouteOptions Details</summary>

#### Property allowedOrigins

Omitted means credential-free public CORS; explicit lists opt into exact origins.

```ts
allowedOrigins?: readonly string[]
```

#### Property authenticate

Share the origin's single bounded BRC-103/104 authentication instance.

```ts
authenticate: RequestHandler
```

#### Property journal

Must be the same durable journal used by the service and every proposal writer.

```ts
journal: ProposalHTTPJournal<Entry>
```

See also: [ProposalHTTPJournal](#interface-proposalhttpjournal)

#### Method authorizeControl

Synchronous permission for sanitized control errors only, rechecked inside the journal gate.

```ts
authorizeControl(identity: string): boolean
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: RegisteredRouterContext

```ts
export interface RegisteredRouterContext {
  engine: Engine
  wallet: WalletInterface | undefined
}
```

<details>

<summary>Interface RegisteredRouterContext Details</summary>

#### Property wallet

The server wallet behind BRC-103 authentication, or undefined when it failed to start. It has
no storage provider: it signs and verifies, but it cannot create or internalize actions, so
`createAction` and `internalizeAction` throw. A router that takes payment must build its own
storage-backed wallet from the same root key, so its identity matches the BRC-103 session key.

```ts
wallet: WalletInterface | undefined
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ReorgHandlerInput

Input shape accepted by `Engine.handleReorg`.

```ts
export interface ReorgHandlerInput {
  orphanedBlockHashes: string[]
  rebuildFromHeight: number
  newTipHeight: number
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ReorgSseAdapterOptions

```ts
export interface ReorgSseAdapterOptions {
  url: string
  onReorg: (input: ReorgHandlerInput) => Promise<void>
  onConnect?: () => Promise<void>
  logger?: Pick<typeof console, 'log' | 'warn' | 'error'>
  reconnectDelayMs?: number
  fetchImpl?: typeof fetch
  allowPrivateHosts?: boolean
  connectTimeoutMs?: number
  idleTimeoutMs?: number
}
```

See also: [ReorgHandlerInput](#interface-reorghandlerinput)

<details>

<summary>Interface ReorgSseAdapterOptions Details</summary>

#### Property allowPrivateHosts

Permit HTTP/private endpoints only for isolated local development.

```ts
allowPrivateHosts?: boolean
```

#### Property connectTimeoutMs

Deadline for establishing each SSE response.

```ts
connectTimeoutMs?: number
```

#### Property fetchImpl

Injectable fetch (defaults to global fetch); aids testing.

```ts
fetchImpl?: typeof fetch
```

#### Property idleTimeoutMs

Maximum interval between SSE bytes before reconnecting.

```ts
idleTimeoutMs?: number
```

#### Property onConnect

Invoked on every (re)connect for catch-up, since the stream has no replay.

```ts
onConnect?: () => Promise<void>
```

#### Property onReorg

Invoked for each parsed reorg event.

```ts
onReorg: (input: ReorgHandlerInput) => Promise<void>
```

See also: [ReorgHandlerInput](#interface-reorghandlerinput)

#### Property reconnectDelayMs

Delay before reconnecting after the stream ends or errors.

```ts
reconnectDelayMs?: number
```

#### Property url

Reorg SSE URL, e.g. `https://arcade.example/v2/reorg/stream`.

```ts
url: string
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: ResourceProfileValues

```ts
export interface ResourceProfileValues {
  small: number
  standard: number
  highThroughput: number
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: RootAdvertisementResponseGuard

```ts
export interface RootAdvertisementResponseGuard {
  journal: RootAdvertisementSendJournal
  revision: string
  targets: readonly ServingTarget[]
  authorize(identityKey: string, kind: 'data' | 'control'): boolean
  controlHeaders: Readonly<Record<string, string>>
}
```

See also: [RootAdvertisementSendJournal](#interface-rootadvertisementsendjournal)

<details>

<summary>Interface RootAdvertisementResponseGuard Details</summary>

#### Property controlHeaders

Complete safe CORS/profile headers for an error; candidate headers are never copied.

```ts
controlHeaders: Readonly<Record<string, string>>
```

#### Property revision

Capture before reading or hydrating the complete response.

```ts
revision: string
```

#### Property targets

Every disclosed advertisement, including references disclosed in headers.

```ts
targets: readonly ServingTarget[]
```

#### Method authorize

Runs synchronously under the journal's shared decision/send gate. Access
writers must use that same gate or an explicitly coherent local policy port.
Control permission authorizes only the sanitized, empty-target error.

```ts
authorize(identityKey: string, kind: "data" | "control"): boolean
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: RootAdvertisementSendJournal

Structural companion port; the transport does not import a particular database.

```ts
export interface RootAdvertisementSendJournal {
  head(): Promise<{
    revision: string
  }>
  enqueue(
    candidate: {
      revision: string
      targets: ServingTarget[]
      bytes: Uint8Array
    },
    authorize: () => boolean,
    enqueue: (bytes: Uint8Array) => undefined
  ): Promise<void>
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: RootEvictionHTTPAccess

```ts
export interface RootEvictionHTTPAccess {
  operation: 'submit' | 'status'
  principal: string
  requester: string
  requestId: string
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: RootEvictionHTTPCompanion

Structural port preserves this package's ESM and CommonJS support.

```ts
export interface RootEvictionHTTPCompanion {
  submit(
    text: string,
    caller: {
      principal: string
      capabilityDigest: string
    },
    manifest: unknown,
    signal?: AbortSignal
  ): Promise<RootEvictionHTTPResponse>
  status(
    text: string,
    caller: {
      principal: string
      capabilityDigest: string
    },
    signal?: AbortSignal
  ): Promise<RootEvictionHTTPResponse>
}
```

See also: [RootEvictionHTTPResponse](#interface-rootevictionhttpresponse)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: RootEvictionHTTPJournal

Structural journal port: main host declarations do not require optional SDK types.

```ts
export interface RootEvictionHTTPJournal {
  head(): Promise<{
    revision: string
  }>
  enqueue(
    candidate: {
      revision: string
      targets: {
        service: 'ls_ship' | 'ls_slap'
        outpoint: {
          chain: {
            network: string
            genesisHash: string
          }
          txid: string
          outputIndex: number
        }
        advertisementDigest: string
      }[]
      bytes: Uint8Array
    },
    authorize: () => boolean,
    enqueue: (bytes: Uint8Array) => undefined
  ): Promise<void>
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: RootEvictionHTTPResponse

```ts
export interface RootEvictionHTTPResponse {
  body: string
  headers: Record<string, string>
  head: {
    revision: string
  }
  access: RootEvictionHTTPAccess
}
```

See also: [RootEvictionHTTPAccess](#interface-rootevictionhttpaccess)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: RootEvictionRouteOptions

```ts
export interface RootEvictionRouteOptions {
  companion: RootEvictionHTTPCompanion
  journal: RootEvictionHTTPJournal
  baseURL: string
  authenticate: RequestHandler
  handleHandshake?: boolean
  manifest(): unknown
  authorize(identity: string, access: Readonly<RootEvictionHTTPAccess> | undefined): boolean
  allowedOrigins?: readonly string[]
  maximumRequests?: number
  maximumRequestBytes?: number
  maximumResponseBytes?: number
}
```

See also: [RootEvictionHTTPAccess](#interface-rootevictionhttpaccess), [RootEvictionHTTPCompanion](#interface-rootevictionhttpcompanion), [RootEvictionHTTPJournal](#interface-rootevictionhttpjournal)

<details>

<summary>Interface RootEvictionRouteOptions Details</summary>

#### Property allowedOrigins

Omit for public credential-free CORS. An explicit list opts into exact origins.

```ts
allowedOrigins?: readonly string[]
```

#### Property authenticate

Must be the same BRC-103/104 middleware instance used for this origin's handshake.

```ts
authenticate: RequestHandler
```

#### Property companion

Share one bounded service instance across requests.

```ts
companion: RootEvictionHTTPCompanion
```

See also: [RootEvictionHTTPCompanion](#interface-rootevictionhttpcompanion)

#### Property handleHandshake

Defaults to true; mount the origin's handshake exactly once.

```ts
handleHandshake?: boolean
```

#### Property journal

The same durable journal and gate used by the companion and all serving paths.

```ts
journal: RootEvictionHTTPJournal
```

See also: [RootEvictionHTTPJournal](#interface-rootevictionhttpjournal)

#### Method authorize

Synchronous current authority at native enqueue, including current policy/context.
Undefined access requests permission for a sanitized control error only.
Coordinate authorization changes with the journal's decision/send gate.

```ts
authorize(identity: string, access: Readonly<RootEvictionHTTPAccess> | undefined): boolean
```

See also: [RootEvictionHTTPAccess](#interface-rootevictionhttpaccess)

#### Method manifest

Synchronous local snapshot only. Return undefined during discovery unavailability.

```ts
manifest(): unknown
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: SecurityHeadersOptions

```ts
export interface SecurityHeadersOptions {
  environmentPrefix?: string
  contentSecurityPolicy?: string | false
  crossOriginResourcePolicy?: 'same-origin' | 'same-site' | 'cross-origin' | false
  crossOriginOpenerPolicy?: 'same-origin' | 'same-origin-allow-popups' | 'unsafe-none' | false
  frameOptions?: 'DENY' | 'SAMEORIGIN' | false
  permissionsPolicy?: string | false
  strictTransportSecurity?: boolean
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Interface: UIConfig

```ts
export interface UIConfig {
  host?: string
  faviconUrl?: string
  backgroundColor?: string
  primaryColor?: string
  secondaryColor?: string
  fontFamily?: string
  headingFontFamily?: string
  additionalStyles?: string
  sectionBackgroundColor?: string
  primaryTextColor?: string
  linkColor?: string
  hoverColor?: string
  borderColor?: string
  secondaryBackgroundColor?: string
  secondaryTextColor?: string
  defaultContent?: string
  adminIdentityKey?: string
  scriptNonce?: string
}
```

<details>

<summary>Interface UIConfig Details</summary>

#### Property adminIdentityKey

Admin identity key for wallet-based admin detection

```ts
adminIdentityKey?: string
```

#### Property scriptNonce

Per-response CSP nonce supplied by OverlayExpress.

```ts
scriptNonce?: string
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

## Classes

|                                                       |                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------- |
| [ArcadeProvider](#class-arcadeprovider)               | [JanitorService](#class-janitorservice)                             |
| [BanAwareLookupWrapper](#class-banawarelookupwrapper) | [OverlayExpress](#class-overlayexpress)                             |
| [BanAwareSHIPStorage](#class-banawareshipstorage)     | [OverlayMonitor](#class-overlaymonitor)                             |
| [BanAwareSLAPStorage](#class-banawareslapstorage)     | [PrivateOverlayHost](#class-privateoverlayhost)                     |
| [BanAwareTopicManager](#class-banawaretopicmanager)   | [ProviderChainBroadcaster](#class-providerchainbroadcaster)         |
| [BanService](#class-banservice)                       | [ReorgSseAdapter](#class-reorgsseadapter)                           |
| [ChaintracksProvider](#class-chaintracksprovider)     | [ResourceBoundedLookupWrapper](#class-resourceboundedlookupwrapper) |

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: ArcadeProvider

Broadcaster/proof client for bsv-blockchain/arcade.

Arcade exposes transaction propagation at `/tx` and status/proofs at
`/tx/{txid}`. It returns terminal validation and double-spend statuses in the
body, so callers must classify those as failed broadcasts even when HTTP
accepted the request.

```ts
export class ArcadeProvider implements Broadcaster {
  readonly name = 'Arcade'
  constructor(url: string, config: ArcadeProviderConfig = {})
  async broadcast(tx: Transaction): Promise<BroadcastResponse | BroadcastFailure>
  async fetchMerkleProof(txid: string): Promise<ArcadeMerkleProof | undefined>
}
```

See also: [ArcadeMerkleProof](#interface-arcademerkleproof), [ArcadeProviderConfig](#interface-arcadeproviderconfig)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: BanAwareLookupWrapper

Wraps a SHIP or SLAP LookupService to intercept outputAdmittedByTopic calls
and block outputs whose domain or outpoint appears in the persistent ban list.

This prevents GASP from re-syncing stale or banned tokens that were previously
removed by the Janitor or an admin.

```ts
export class BanAwareLookupWrapper implements LookupService {
    readonly admissionMode: AdmissionMode;
    readonly spendNotificationMode: SpendNotificationMode;
    constructor(private readonly wrapped: LookupService, private readonly banService: BanService, private readonly protocol: "SHIP" | "SLAP", private readonly logger: typeof console = console)
    async outputAdmittedByTopic(payload: OutputAdmittedByTopic): Promise<void>
    async outputSpent(payload: OutputSpent): Promise<void>
    async outputNoLongerRetainedInHistory(txid: string, outputIndex: number, topic: string): Promise<void>
    async outputEvicted(txid: string, outputIndex: number): Promise<void>
    async lookup(question: LookupQuestion): Promise<LookupFormula>
    async getDocumentation(): Promise<string>
    async getMetaData(): Promise<LookupServiceMetaData>
}
```

See also: [BanService](#class-banservice)

<details>

<summary>Class BanAwareLookupWrapper Details</summary>

#### Method outputAdmittedByTopic

Intercepts admission to check the ban list before delegating to the wrapped service.
If the output's domain or outpoint is banned, the admission is silently blocked.

```ts
async outputAdmittedByTopic(payload: OutputAdmittedByTopic): Promise<void>
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: BanAwareSHIPStorage

Prevents banned SHIP records from being written to discovery storage.

```ts
export class BanAwareSHIPStorage {
    constructor(private readonly wrapped: SHIPStorage, private readonly banService: BanService, private readonly logger: typeof console = console)
    async ensureIndexes(): Promise<void>
    async hasDuplicateRecord(identityKey: string, domain: string, topic: string): Promise<boolean>
    async storeSHIPRecord(txid: string, outputIndex: number, identityKey: string, domain: string, topic: string): Promise<void>
    async deleteSHIPRecord(txid: string, outputIndex: number): Promise<void>
    async findRecord(...args: Parameters<SHIPStorage["findRecord"]>): ReturnType<SHIPStorage["findRecord"]>
    async findAll(...args: Parameters<SHIPStorage["findAll"]>): ReturnType<SHIPStorage["findAll"]>
}
```

See also: [BanService](#class-banservice)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: BanAwareSLAPStorage

Prevents banned SLAP records from being written to discovery storage.

```ts
export class BanAwareSLAPStorage {
    constructor(private readonly wrapped: SLAPStorage, private readonly banService: BanService, private readonly logger: typeof console = console)
    async ensureIndexes(): Promise<void>
    async hasDuplicateRecord(identityKey: string, domain: string, service: string): Promise<boolean>
    async storeSLAPRecord(txid: string, outputIndex: number, identityKey: string, domain: string, service: string): Promise<void>
    async deleteSLAPRecord(txid: string, outputIndex: number): Promise<void>
    async findRecord(...args: Parameters<SLAPStorage["findRecord"]>): ReturnType<SLAPStorage["findRecord"]>
    async findAll(...args: Parameters<SLAPStorage["findAll"]>): ReturnType<SLAPStorage["findAll"]>
}
```

See also: [BanService](#class-banservice)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: BanAwareTopicManager

Filters banned SHIP or SLAP advertisement outputs before the overlay engine
admits them into topic storage.

```ts
export class BanAwareTopicManager implements TopicManager {
    constructor(private readonly wrapped: TopicManager, private readonly banService: BanService, private readonly protocol: "SHIP" | "SLAP", private readonly logger: typeof console = console)
    async identifyAdmissibleOutputs(beef: number[], previousCoins: number[], offChainValues?: number[], mode?: "historical-tx" | "current-tx" | "historical-tx-no-spv"): Promise<AdmittanceInstructions>
    async identifyNeededInputs(beef: number[], offChainValues?: number[]): Promise<Array<{
        txid: string;
        outputIndex: number;
    }>>
    async getDocumentation(): Promise<string>
    async getMetaData(): Promise<{
        name: string;
        shortDescription: string;
        iconURL?: string;
        version?: string;
        informationURL?: string;
    }>
}
```

See also: [BanService](#class-banservice)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: BanService

BanService provides a persistent ban list stored in MongoDB.

When the Janitor or an admin removes a SHIP/SLAP token, the associated
domain or outpoint can be added to the ban list. The BanAwareLookupWrapper
checks this list before admitting new outputs, preventing GASP from
re-syncing previously removed stale tokens.

```ts
export class BanService {
  constructor(db: Db)
  async ensureIndexes(): Promise<void>
  async banDomain(domain: string, reason?: string, bannedBy?: string): Promise<void>
  async unbanDomain(domain: string): Promise<void>
  async isDomainBanned(domain: string): Promise<boolean>
  async banOutpoint(
    txid: string,
    outputIndex: number,
    reason?: string,
    domain?: string,
    bannedBy?: string
  ): Promise<void>
  async unbanOutpoint(txid: string, outputIndex: number): Promise<void>
  async isOutpointBanned(txid: string, outputIndex: number): Promise<boolean>
  async listBans(
    type?: 'domain' | 'outpoint',
    limit: number = 1000,
    skip: number = 0
  ): Promise<BannedRecord[]>
  async removeBan(type: 'domain' | 'outpoint', value: string): Promise<void>
  async getStats(): Promise<{
    domainBans: number
    outpointBans: number
    totalBans: number
  }>
}
```

See also: [BannedRecord](#interface-bannedrecord)

<details>

<summary>Class BanService Details</summary>

#### Method banDomain

Bans a domain, preventing any SHIP/SLAP tokens referencing it from being stored.

```ts
async banDomain(domain: string, reason?: string, bannedBy?: string): Promise<void>
```

#### Method banOutpoint

Bans a specific outpoint (txid.outputIndex), preventing it from being re-admitted.

```ts
async banOutpoint(txid: string, outputIndex: number, reason?: string, domain?: string, bannedBy?: string): Promise<void>
```

#### Method ensureIndexes

Creates indexes for efficient ban lookups.

```ts
async ensureIndexes(): Promise<void>
```

#### Method getStats

Returns ban statistics.

```ts
async getStats(): Promise<{
    domainBans: number;
    outpointBans: number;
    totalBans: number;
}>
```

#### Method isDomainBanned

Checks if a domain is banned.

```ts
async isDomainBanned(domain: string): Promise<boolean>
```

#### Method isOutpointBanned

Checks if a specific outpoint is banned.

```ts
async isOutpointBanned(txid: string, outputIndex: number): Promise<boolean>
```

#### Method listBans

Lists bans in newest-first order using an operator-bounded page.

```ts
async listBans(type?: "domain" | "outpoint", limit: number = 1000, skip: number = 0): Promise<BannedRecord[]>
```

See also: [BannedRecord](#interface-bannedrecord)

#### Method removeBan

Removes a ban by type and value.

```ts
async removeBan(type: "domain" | "outpoint", value: string): Promise<void>
```

#### Method unbanDomain

Removes a domain ban.

```ts
async unbanDomain(domain: string): Promise<void>
```

#### Method unbanOutpoint

Removes an outpoint ban.

```ts
async unbanOutpoint(txid: string, outputIndex: number): Promise<void>
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: ChaintracksProvider

Minimal go-chaintracks HTTP client for Overlay Express.

It intentionally implements the SDK ChainTracker surface plus header lookup,
which is enough for proof validation, BASM headers, and reorg stream URL
construction without depending on wallet-toolbox client export timing.

```ts
export class ChaintracksProvider implements ChainTracker {
  constructor(url: string, config: ChaintracksProviderConfig = {})
  async currentHeight(): Promise<number>
  async isValidRootForHeight(root: string, height: number): Promise<boolean>
  async findHeaderForHeight(height: number): Promise<ChaintracksHeader | undefined>
  reorgStreamUrl(): string
}
```

See also: [ChaintracksHeader](#interface-chaintracksheader), [ChaintracksProviderConfig](#interface-chaintracksproviderconfig)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: JanitorService

JanitorService runs health checks on SHIP and SLAP outputs.
It validates domain names and checks /health endpoints to ensure services are operational.

When a service is down, it increments a "down" counter. When healthy, it decrements.
If the down counter reaches hostDownRevokeScore, the output is deleted and optionally
the domain is added to the persistent ban list to prevent GASP re-sync.

```ts
export class JanitorService {
  constructor(config: JanitorConfig)
  async run(): Promise<JanitorReport>
  async checkHost(url: string): Promise<{
    healthy: boolean
    responseTimeMs: number
    statusCode?: number
    error?: string
  }>
  async getHealthStatus(): Promise<{
    ship: HostHealthResult[]
    slap: HostHealthResult[]
  }>
}
```

See also: [HostHealthResult](#interface-hosthealthresult), [JanitorConfig](#interface-janitorconfig), [JanitorReport](#interface-janitorreport)

<details>

<summary>Class JanitorService Details</summary>

#### Method checkHost

Checks a single URL's health endpoint. Used by the admin dashboard for on-demand checks.

```ts
async checkHost(url: string): Promise<{
    healthy: boolean;
    responseTimeMs: number;
    statusCode?: number;
    error?: string;
}>
```

#### Method getHealthStatus

Gets health status for all records without modifying them.
Used by the dashboard to display current state.

```ts
async getHealthStatus(): Promise<{
    ship: HostHealthResult[];
    slap: HostHealthResult[];
}>
```

See also: [HostHealthResult](#interface-hosthealthresult)

#### Method run

Runs a full pass of health checks on all SHIP and SLAP outputs.
Returns a detailed report of the results.

```ts
async run(): Promise<JanitorReport>
```

See also: [JanitorReport](#interface-janitorreport)

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: OverlayExpress

OverlayExpress class provides an Express-based server for hosting Overlay Services.
It allows configuration of various components like databases, topic managers, and lookup services.
It encapsulates an Express application and provides methods to start the server.

```ts
export default class OverlayExpress {
    app: express.Application;
    port: number = 3000;
    logger: typeof console = console;
    knex?: Knex.Knex;
    migrationsToRun: Migration[] = [];
    mongoDb?: Db;
    mongoClient?: MongoClient;
    network: OverlayNetwork = "main";
    chainTracker: ChainTracker | "scripts only" = publicChaintracks("main");
    engine?: Engine;
    managers: Record<string, TopicManager> = Object.create(null) as Record<string, TopicManager>;
    services: Record<string, LookupService> = Object.create(null) as Record<string, LookupService>;
    enableGASPSync: boolean = true;
    enableBASMSync: boolean = false;
    unprovenEvictionBlocks: number = 144;
    basmBlockPollIntervalMs: number = 10 * 60 * 1000;
    unprovenMaintenanceIntervalMs: number = 0;
    reorgStreamUrl?: string;
    reorgStreamAllowPrivateHosts: boolean = false;
    reorgScanDepth: number = 3;
    topicAnchorHeaderResolver?: TopicAnchorHeaderResolver;
    arcApiKey: string | undefined = undefined;
    arcCallbackToken: string | undefined = undefined;
    arcadeUrl: string | undefined = undefined;
    arcadeApiKey: string | undefined = undefined;
    arcadeDeploymentId: string | undefined = undefined;
    arcadeChaintracksApiPrefix: string = "/chaintracks/v2";
    arcadeAllowPrivateHosts: boolean = false;
    verboseRequestLogging: boolean = false;
    webUIConfig: UIConfig = {};
    engineConfig: EngineConfig = {};
    janitorConfig: {
        requestTimeoutMs: number;
        hostDownRevokeScore: number;
        autoBanOnRemoval: boolean;
        allowPrivateHosts: boolean;
        batchSize?: number;
        maxReportResults?: number;
    } = {
        requestTimeoutMs: 10000,
        hostDownRevokeScore: 3,
        autoBanOnRemoval: true,
        allowPrivateHosts: false,
        batchSize: undefined,
        maxReportResults: undefined
    };
    banService?: BanService;
    adminIdentityKey?: string;
    serverWallet?: WalletInterface;
    authSessionManager?: SessionManager | AsyncSessionManager;
    healthConfig: HealthConfig = {
        includeDetails: false,
        timeoutMs: 5000
    };
    healthChecks: HealthCheckDefinition[] = [];
    isListening: boolean = false;
    server?: Server;
    edgePolicyConfig: EdgePolicyConfig = {
        environmentPrefix: "OVERLAY",
        jsonBodyLimitBytes: 8 * 1024 * 1024,
        binaryBodyLimitBytes: 64 * 1024 * 1024,
        maxConcurrentRequests: 200,
        http: {
            requestTimeoutMs: 2 * 60 * 1000,
            headersTimeoutMs: 15000,
            keepAliveTimeoutMs: 5000,
            socketTimeoutMs: 2 * 60 * 1000,
            maxRequestsPerSocket: 1000
        },
        securityHeaders: {
            contentSecurityPolicy: "default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; img-src 'self' data: https:; connect-src 'self' https:; font-src 'self' https://cdn.jsdelivr.net; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        }
    };
    constructor(public name: string, public privateKey: string, public advertisableFQDN: string, adminToken?: string)
    getAdminToken(): string
    configurePort(port: number): void
    configureWebUI(config: UIConfig): void
    configureJanitor(config: Partial<typeof this.janitorConfig>): void
    configureHealth(config: Partial<HealthConfig>): void
    configureEdgePolicy(config: Partial<Omit<EdgePolicyConfig, "http" | "securityHeaders">> & {
        http?: Partial<HttpServerPolicyDefaults>;
        securityHeaders?: SecurityHeadersOptions;
    }): void
    registerHealthCheck(definition: HealthCheckDefinition): void
    registerRouter(path: string, factory: RegisteredRouterFactory): this
    configureAdminIdentityKey(identityKey: string): void
    configureAuthSessionManager(sessionManager: SessionManager | AsyncSessionManager): void
    configureOutputLookup(options: Omit<OutputLookupRouteOptions, "authenticate" | "handleHandshake">): void
    configureRootEviction(options: Omit<RootEvictionRouteOptions, "authenticate" | "handleHandshake"> & {
        identity: string;
    }): void
    configureProposals<Entry>(options: Omit<ProposalRouteOptions<Entry>, "authenticate" | "handleHandshake"> & {
        identity: string;
    }): void
    configurePrivateAcquisition(options: PrivateAcquisitionHostOptions): void
    configurePrivatePublication(options: PrivatePublicationHostOptions): void
    configurePrivatePurchase(options: PrivatePurchaseHostOptions): void
    configureLogger(logger: typeof console): void
    configureNetwork(network: OverlayNetwork): void
    configureChainTracker(chainTracker?: ChainTracker | "scripts only"): void
    configureArcApiKey(apiKey: string): void
    configureArcCallbackToken(token: string): void
    configureArcade(url: string, config: {
        apiKey?: string;
        deploymentId?: string;
        chaintracksApiPrefix?: string;
        allowPrivateHosts?: boolean;
    } = {}): void
    configureChaintracks(url: string, config: {
        apiPrefix?: string;
        reorgStream?: boolean;
        scanDepth?: number;
        allowPrivateHosts?: boolean;
    } = {}): void
    configureEnableGASPSync(enable: boolean): void
    configureEnableBASMSync(enable: boolean): void
    configureTopicAnchorHeaderResolver(resolver: TopicAnchorHeaderResolver): void
    configureReorgStream(url: string, scanDepth?: number, allowPrivateHosts = false): void
    configureUnprovenEviction(config: {
        thresholdBlocks?: number;
    }): void
    configureProofRecovery(config: {
        intervalMs: number;
        fallbackUrl?: string;
    }): void
    configureUnprovenMaintenance(config: {
        intervalMs?: number;
        thresholdBlocks?: number;
    }): void
    configureBASMBlockPollInterval(intervalMs: number): void
    configureVerboseRequestLogging(enable: boolean): void
    async configureKnex(config: Knex.Knex.Config | string): Promise<void>
    async configureMongo(connectionString: string): Promise<void>
    configureTopicManager(name: string, manager: TopicManager): void
    configureLookupService(name: string, service: LookupService): void
    configureLookupServiceWithKnex(name: string, serviceFactory: (knex: Knex.Knex) => {
        service: LookupService;
        migrations: Migration[];
    }): void
    configureLookupServiceWithMongo(name: string, serviceFactory: (mongoDb: Db) => LookupService): void
    configureEngineParams(params: EngineConfig): void
    configureScriptVerifier(verifier: BdkVerifierInterface): void
    async configureEngine(autoConfigureShipSlap = true): Promise<void>
    async start(): Promise<void>
    async close(): Promise<void>
}
```

See also: [BanService](#class-banservice), [EdgePolicyConfig](#interface-edgepolicyconfig), [EngineConfig](#interface-engineconfig), [HealthCheckDefinition](#interface-healthcheckdefinition), [HealthConfig](#interface-healthconfig), [HttpServerPolicyDefaults](#interface-httpserverpolicydefaults), [OutputLookupRouteOptions](#interface-outputlookuprouteoptions), [OverlayNetwork](#type-overlaynetwork), [PrivateAcquisitionHostOptions](#type-privateacquisitionhostoptions), [PrivatePublicationHostOptions](#type-privatepublicationhostoptions), [PrivatePurchaseHostOptions](#type-privatepurchasehostoptions), [ProposalRouteOptions](#interface-proposalrouteoptions), [RegisteredRouterFactory](#type-registeredrouterfactory), [RootEvictionRouteOptions](#interface-rootevictionrouteoptions), [SecurityHeadersOptions](#interface-securityheadersoptions), [TopicAnchorHeaderResolver](#type-topicanchorheaderresolver), [UIConfig](#interface-uiconfig), [securityHeaders](#function-securityheaders)

<details>

<summary>Class OverlayExpress Details</summary>

#### Constructor

Constructs an instance of OverlayExpress.

```ts
constructor(public name: string, public privateKey: string, public advertisableFQDN: string, adminToken?: string)
```

Argument Details

- **name**
  - The name of the service
- **privateKey**
  - Private key used for signing advertisements
- **advertisableFQDN**
  - The fully qualified domain name where this service is available. Does not include "https://".
- **adminToken**
  - Optional. An administrative Bearer token used to protect admin routes.
    If not provided, a random token will be generated at runtime.

#### Method close

Stops new HTTP work, background synchronization, and database clients.

The operation is idempotent so multiple signal handlers or embedding
runtimes can share shutdown ownership safely.

```ts
async close(): Promise<void>
```

#### Method configureAdminIdentityKey

Configures the admin identity key for wallet-based admin detection.
When set, the frontend can compare the user's wallet identity key against this
to determine whether to show the admin dashboard.

```ts
configureAdminIdentityKey(identityKey: string): void
```

Argument Details

- **identityKey**
  - The hex-encoded public key of the admin

#### Method configureArcApiKey

```ts
configureArcApiKey(apiKey: string): void
```

Argument Details

- **apiKey**
  - The ARC API key

#### Method configureArcCallbackToken

Configures the ARC callback token expected by /arc-ingest.

```ts
configureArcCallbackToken(token: string): void
```

Argument Details

- **token**
  - The token ARC should present when posting callback notifications.

#### Method configureArcade

Configures Arcade for first-choice transaction propagation and proof lookup.

```ts
configureArcade(url: string, config: {
    apiKey?: string;
    deploymentId?: string;
    chaintracksApiPrefix?: string;
    allowPrivateHosts?: boolean;
} = {}): void
```

#### Method configureAuthSessionManager

Configures BRC-103 session storage for the administrative mutual-auth
middleware. Horizontally scaled services should supply a shared
AsyncSessionManager rather than use the default process-local store.

```ts
configureAuthSessionManager(sessionManager: SessionManager | AsyncSessionManager): void
```

#### Method configureBASMBlockPollInterval

Configures how often the BASM anchor chain is extended with empty anchors to
follow the chain tip. Set to 0 to disable periodic polling.

```ts
configureBASMBlockPollInterval(intervalMs: number): void
```

#### Method configureChainTracker

Configures the ChainTracker to be used.
If 'scripts only' is used, it implies no full SPV chain tracking in the Engine.

```ts
configureChainTracker(chainTracker?: ChainTracker | "scripts only"): void
```

Argument Details

- **chainTracker**
  - An instance of ChainTracker or 'scripts only'

#### Method configureChaintracks

Configures a go-chaintracks compatible service for header validation and
BASM reorg streaming. Arcade exposes this at `/chaintracks/v2`.

```ts
configureChaintracks(url: string, config: {
    apiPrefix?: string;
    reorgStream?: boolean;
    scanDepth?: number;
    allowPrivateHosts?: boolean;
} = {}): void
```

#### Method configureEdgePolicy

Configures explicit browser origins and bounded request/resource policy.
Public cross-origin access is the default; pass allowedOrigins or set
OVERLAY_CORS_MODE=allowlist to restrict browser callers.

```ts
configureEdgePolicy(config: Partial<Omit<EdgePolicyConfig, "http" | "securityHeaders">> & {
    http?: Partial<HttpServerPolicyDefaults>;
    securityHeaders?: SecurityHeadersOptions;
}): void
```

See also: [EdgePolicyConfig](#interface-edgepolicyconfig), [HttpServerPolicyDefaults](#interface-httpserverpolicydefaults), [SecurityHeadersOptions](#interface-securityheadersoptions), [securityHeaders](#function-securityheaders)

#### Method configureEnableBASMSync

Enables or disables BRC-136 BASM synchronization.
BASM is opt-in because it requires direct proofs and block hash resolution.

```ts
configureEnableBASMSync(enable: boolean): void
```

#### Method configureEnableGASPSync

Enables or disables GASP synchronization (high-level setting).
This is a broad toggle that can be overridden or customized through syncConfiguration.

```ts
configureEnableGASPSync(enable: boolean): void
```

Argument Details

- **enable**
  - true to enable, false to disable

#### Method configureEngine

Configures the Overlay Engine itself.
By default, auto-configures SHIP and SLAP unless autoConfigureShipSlap = false
Then it merges in any advanced engine config from `this.engineConfig`.

When a BanService is available (from configureMongo), auto-configured SHIP
and SLAP managers, discovery storage, and lookup services are wrapped so
banned outputs are not admitted or indexed.

```ts
async configureEngine(autoConfigureShipSlap = true): Promise<void>
```

Argument Details

- **autoConfigureShipSlap**
  - Whether to auto-configure SHIP and SLAP services (default: true)

#### Method configureEngineParams

Advanced configuration method for setting or overriding any
Engine constructor parameters via an EngineConfig object.

Example usage:
configureEngineParams({
logTime: true,
throwOnBroadcastFailure: true,
overlayBroadcastFacilitator: new MyCustomFacilitator()
})

These fields will be respected when we finally build/configure the Engine
in the `configureEngine()` method below.

```ts
configureEngineParams(params: EngineConfig): void
```

See also: [EngineConfig](#interface-engineconfig)

#### Method configureHealth

Configures health-report behavior.

```ts
configureHealth(config: Partial<HealthConfig>): void
```

See also: [HealthConfig](#interface-healthconfig)

#### Method configureJanitor

Configures the janitor service parameters

```ts
configureJanitor(config: Partial<typeof this.janitorConfig>): void
```

Argument Details

- **config**
  - Janitor configuration options

* requestTimeoutMs: Timeout for health check requests (default: 10000ms)
* hostDownRevokeScore: Number of consecutive failures before deleting output (default: 3)
* autoBanOnRemoval: Whether to auto-ban domains when removed by janitor (default: true)
* allowPrivateHosts: Permit private/HTTP targets for isolated local development (default: false)
* batchSize: Mongo scan batch size; -1 uses the driver default
* maxReportResults: Maximum retained result details; -1 retains all

#### Method configureKnex

Configure Knex (SQL) database connection.

```ts
async configureKnex(config: Knex.Knex.Config | string): Promise<void>
```

Argument Details

- **config**
  - Knex configuration object, or a MySQL connection string loaded from configuration.

#### Method configureLogger

Configures the logger to be used by the server.

```ts
configureLogger(logger: typeof console): void
```

Argument Details

- **logger**
  - A logger object (e.g., console)

#### Method configureLookupService

Configures a Lookup Service.

```ts
configureLookupService(name: string, service: LookupService): void
```

Argument Details

- **name**
  - The name of the Lookup Service
- **service**
  - An instance of LookupService

#### Method configureLookupServiceWithKnex

Configures a Lookup Service using Knex (SQL) database.

```ts
configureLookupServiceWithKnex(name: string, serviceFactory: (knex: Knex.Knex) => {
    service: LookupService;
    migrations: Migration[];
}): void
```

Argument Details

- **name**
  - The name of the Lookup Service
- **serviceFactory**
  - A factory function that creates a LookupService instance using Knex

#### Method configureLookupServiceWithMongo

Configures a Lookup Service using MongoDB.

```ts
configureLookupServiceWithMongo(name: string, serviceFactory: (mongoDb: Db) => LookupService): void
```

Argument Details

- **name**
  - The name of the Lookup Service
- **serviceFactory**
  - A factory function that creates a LookupService instance using MongoDB

#### Method configureMongo

Configures the MongoDB database connection.
Also initializes the BanService for persistent ban tracking.

```ts
async configureMongo(connectionString: string): Promise<void>
```

Argument Details

- **connectionString**
  - MongoDB connection string

#### Method configureNetwork

Configures the BSV Blockchain network to be used.
Each supported network uses its BSVA ChainTracks v2 endpoint by default.

```ts
configureNetwork(network: OverlayNetwork): void
```

See also: [OverlayNetwork](#type-overlaynetwork)

Argument Details

- **network**
  - The network ('main', 'test', or 'ttn')

#### Method configureOutputLookup

Opt in to a durable BRC-193 companion at its signed concrete base path.
This never upgrades an existing finite LookupService or changes /lookup.
Configure before start; the host retains ownership of provider storage.

```ts
configureOutputLookup(options: Omit<OutputLookupRouteOptions, "authenticate" | "handleHandshake">): void
```

See also: [OutputLookupRouteOptions](#interface-outputlookuprouteoptions)

#### Method configurePort

Configures the port on which the server will listen.

```ts
configurePort(port: number): void
```

Argument Details

- **port**
  - The port number

#### Method configurePrivateAcquisition

Optional private acquisition; the application owns durable storage and workers.

```ts
configurePrivateAcquisition(options: PrivateAcquisitionHostOptions): void
```

See also: [PrivateAcquisitionHostOptions](#type-privateacquisitionhostoptions)

#### Method configurePrivatePublication

Optional private publication using the same authentication and native response gate.

```ts
configurePrivatePublication(options: PrivatePublicationHostOptions): void
```

See also: [PrivatePublicationHostOptions](#type-privatepublicationhostoptions)

#### Method configurePrivatePurchase

Optional selected-host covenant purchases. The application owns durable
preparation, exact transaction validation, release and physical disclosure.

```ts
configurePrivatePurchase(options: PrivatePurchaseHostOptions): void
```

See also: [PrivatePurchaseHostOptions](#type-privatepurchasehostoptions)

#### Method configureProposals

Opt-in non-final proposal routes; storage, policy and admission remain caller-owned.
The closure retains the journal's record type without adding SDK types to legacy
host declarations. No proposal enters ordinary admission except explicit finalize.

```ts
configureProposals<Entry>(options: Omit<ProposalRouteOptions<Entry>, "authenticate" | "handleHandshake"> & {
    identity: string;
}): void
```

See also: [ProposalRouteOptions](#interface-proposalrouteoptions)

#### Method configureReorgStream

Configures the go-chaintracks (Arcade) reorg SSE stream used to reconcile
BASM anchors with blockchain reorganizations in real time.

```ts
configureReorgStream(url: string, scanDepth?: number, allowPrivateHosts = false): void
```

Argument Details

- **url**
  - The reorg stream URL, e.g. `https://arcade.example/v2/reorg/stream`.
- **scanDepth**
  - Optional revalidation-sweep depth in blocks (default 3).

#### Method configureRootEviction

Explicit root coordination routes sharing this host's authentication wallet.
Configure before start. The caller retains database and worker ownership;
this does not publish capabilities or retrofit existing serving paths.

```ts
configureRootEviction(options: Omit<RootEvictionRouteOptions, "authenticate" | "handleHandshake"> & {
    identity: string;
}): void
```

See also: [RootEvictionRouteOptions](#interface-rootevictionrouteoptions)

#### Method configureScriptVerifier

Configures a script backend for the engine's SPV verification of submitted
and GASP-synced transactions, such as `BdkVerifier` from `@bsv/verifast`.
Without one, the SDK's JavaScript interpreter verifies scripts.

Preload the verifier before serving traffic. Its default adaptive mode
keeps using the JavaScript interpreter until the WASM module has loaded:

const verifier = new BdkVerifier()
await verifier.preload()
server.configureScriptVerifier(verifier)

```ts
configureScriptVerifier(verifier: BdkVerifierInterface): void
```

#### Method configureTopicAnchorHeaderResolver

Configures the block header resolver used to derive BASM block hashes.

```ts
configureTopicAnchorHeaderResolver(resolver: TopicAnchorHeaderResolver): void
```

See also: [TopicAnchorHeaderResolver](#type-topicanchorheaderresolver)

#### Method configureTopicManager

Configures a Topic Manager.

```ts
configureTopicManager(name: string, manager: TopicManager): void
```

Argument Details

- **name**
  - The name of the Topic Manager
- **manager**
  - An instance of TopicManager

#### Method configureUnprovenEviction

Configures the opt-in unproven state eviction threshold.

```ts
configureUnprovenEviction(config: {
    thresholdBlocks?: number;
}): void
```

#### Method configureProofRecovery

Follow local proof anchors independently of peer sync and retry missed
callbacks after one block. The optional fallback receives only a transaction ID.

```ts
configureProofRecovery(config: {
    intervalMs: number;
    fallbackUrl?: string;
}): void
```

#### Method configureUnprovenMaintenance

Retry proofs at the configured age. Only explicit eviction can remove aged rows.

```ts
configureUnprovenMaintenance(config: {
    intervalMs?: number;
    thresholdBlocks?: number;
}): void
```

#### Method configureVerboseRequestLogging

Enables or disables verbose request logging.

```ts
configureVerboseRequestLogging(enable: boolean): void
```

Argument Details

- **enable**
  - true to enable, false to disable

#### Method configureWebUI

Configures the web user interface

```ts
configureWebUI(config: UIConfig): void
```

See also: [UIConfig](#interface-uiconfig)

Argument Details

- **config**
  - Web UI configuration options

#### Method getAdminToken

Returns the current admin token in case you need to programmatically retrieve or display it.

```ts
getAdminToken(): string
```

#### Method registerHealthCheck

Registers an application-specific health check.

```ts
registerHealthCheck(definition: HealthCheckDefinition): void
```

See also: [HealthCheckDefinition](#interface-healthcheckdefinition)

#### Method registerRouter

Registers an application router. Its factory runs during `start()`, after the BRC-103
authentication middleware is mounted and before the admin routes and the 404 handler, so
the router inherits CORS, body parsing, response limits, and `req.auth`.

```ts
registerRouter(path: string, factory: RegisteredRouterFactory): this
```

See also: [RegisteredRouterFactory](#type-registeredrouterfactory)

Argument Details

- **path**
  - Mount path, beginning with "/"
- **factory**
  - Receives the engine and server wallet and returns the router

#### Method start

Starts the Express server.
Sets up routes and begins listening on the configured port.

```ts
async start(): Promise<void>
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: OverlayMonitor

OverlayMonitor runs generic Overlay Express /lookup probes and reports response
size plus BEEF proof shape. It is intended for long-running monitor workers or
scheduled jobs, analogous to a storage monitor but scoped to overlay health.

```ts
export class OverlayMonitor {
  constructor(config: OverlayMonitorConfig)
  async runOnce(): Promise<OverlayMonitorReport>
  start(): void
  stop(): void
}
```

See also: [OverlayMonitorConfig](#interface-overlaymonitorconfig), [OverlayMonitorReport](#interface-overlaymonitorreport)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: PrivateOverlayHost

Selected only by explicit host configuration; legacy imports do not load these profiles.

```ts
export class PrivateOverlayHost {
  readonly maximumHeaderBytes: number | undefined
  constructor(options: PrivateOverlayHostOptions)
  requireIdentity(identity: string): void
  routes(
    authenticate: RequestHandler,
    handleHandshake: boolean,
    limits: PrivateOverlayHostLimits
  ): Router[]
}
```

See also: [PrivateOverlayHostLimits](#interface-privateoverlayhostlimits), [PrivateOverlayHostOptions](#interface-privateoverlayhostoptions)

<details>

<summary>Class PrivateOverlayHost Details</summary>

#### Property maximumHeaderBytes

BRC-105 payment evidence travels in a bounded header; ordinary startup keeps Node's default.

```ts
readonly maximumHeaderBytes: number | undefined
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: ProviderChainBroadcaster

Tries transaction propagation providers in priority order.

Transient provider failures fall through to the next provider. Terminal
validation states, including double spends, stop immediately so a conflicting
transaction is not retried against a second propagation surface.

```ts
export class ProviderChainBroadcaster implements Broadcaster {
    constructor(private readonly providers: NamedBroadcaster[])
    async broadcast(tx: Transaction): Promise<BroadcastResponse | BroadcastFailure>
}
```

See also: [NamedBroadcaster](#interface-namedbroadcaster)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: ReorgSseAdapter

Long-lived SSE client that keeps the overlay's BASM anchors reconciled with
chain reorgs. Auto-reconnects with a fixed delay and runs a catch-up on connect.

```ts
export class ReorgSseAdapter {
  constructor(options: ReorgSseAdapterOptions)
  start(): void
  stop(): void
}
```

See also: [ReorgSseAdapterOptions](#interface-reorgsseadapteroptions)

<details>

<summary>Class ReorgSseAdapter Details</summary>

#### Method start

Begins consuming the stream in the background.

```ts
start(): void
```

#### Method stop

Stops consuming and aborts any in-flight connection.

```ts
stop(): void
```

</details>

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Class: ResourceBoundedLookupWrapper

Pushes the engine lookup ceiling into the built-in SHIP/SLAP services so a
remote lookup cannot materialize an unbounded MongoDB result before Engine
gets a chance to enforce its response limit.

One extra row is requested deliberately. Engine turns that row into a clear
range error instead of returning a silently truncated discovery result.

```ts
export class ResourceBoundedLookupWrapper implements LookupService {
    readonly admissionMode: AdmissionMode;
    readonly spendNotificationMode: SpendNotificationMode;
    constructor(private readonly wrapped: LookupService, private readonly maxLookupResults: number)
    async outputAdmittedByTopic(payload: OutputAdmittedByTopic): Promise<void>
    async outputSpent(payload: OutputSpent): Promise<void>
    async outputNoLongerRetainedInHistory(txid: string, outputIndex: number, topic: string): Promise<void>
    async outputEvicted(txid: string, outputIndex: number): Promise<void>
    async lookup(question: LookupQuestion): Promise<LookupFormula>
    async getDocumentation(): Promise<string>
    async getMetaData(): Promise<LookupServiceMetaData>
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

## Functions

|                                                                              |                                                                              |                                                                              |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [analyzeOverlayAnchorTip](#function-analyzeoverlayanchortip)                 | [guardPrivatePurchaseResponse](#function-guardprivatepurchaseresponse)       | [proposalHTTPError](#function-proposalhttperror)                             |
| [analyzeOverlayLookupResponse](#function-analyzeoverlaylookupresponse)       | [guardProposalResponse](#function-guardproposalresponse)                     | [readAllowedOrigins](#function-readallowedorigins)                           |
| [assertBoundedHex](#function-assertboundedhex)                               | [guardRootAdvertisementResponse](#function-guardrootadvertisementresponse)   | [readBodyLimitBytes](#function-readbodylimitbytes)                           |
| [assertBoundedString](#function-assertboundedstring)                         | [hasControlCharacters](#function-hascontrolcharacters)                       | [readBoundedJson](#function-readboundedjson)                                 |
| [assertHash](#function-asserthash)                                           | [initialDoubleSlashCompatibility](#function-initialdoubleslashcompatibility) | [readBoundedText](#function-readboundedtext)                                 |
| [assertNonnegativeSafeInteger](#function-assertnonnegativesafeinteger)       | [isRecord](#function-isrecord)                                               | [readCorsOriginSetting](#function-readcorsoriginsetting)                     |
| [bodyParserErrorHandler](#function-bodyparsererrorhandler)                   | [isTerminalArcStatus](#function-isterminalarcstatus)                         | [readResourceLimit](#function-readresourcelimit)                             |
| [concurrencyLimit](#function-concurrencylimit)                               | [lookupCORS](#function-lookupcors)                                           | [readResourceProfile](#function-readresourceprofile)                         |
| [configureHttpServer](#function-configurehttpserver)                         | [lookupHTTPError](#function-lookuphttperror)                                 | [responseSizeLimit](#function-responsesizelimit)                             |
| [corsPolicy](#function-corspolicy)                                           | [lookupOrigins](#function-lookuporigins)                                     | [rootHTTPCORS](#function-roothttpcors)                                       |
| [createOutputLookupRouter](#function-createoutputlookuprouter)               | [lookupPrivateHeaders](#function-lookupprivateheaders)                       | [rootHTTPControlHeaders](#function-roothttpcontrolheaders)                   |
| [createPrivateAcquisitionRouter](#function-createprivateacquisitionrouter)   | [lookupResponseControl](#function-lookupresponsecontrol)                     | [rootHTTPOrigins](#function-roothttporigins)                                 |
| [createPrivatePublicationRouter](#function-createprivatepublicationrouter)   | [lookupResponseControlHeaders](#function-lookupresponsecontrolheaders)       | [secureServiceFetch](#function-secureservicefetch)                           |
| [createPrivatePurchaseRouter](#function-createprivatepurchaserouter)         | [makeUserInterface](#function-makeuserinterface)                             | [securityHeaders](#function-securityheaders)                                 |
| [createProposalRouter](#function-createproposalrouter)                       | [parseReorgEvent](#function-parsereorgevent)                                 | [sendLookupHTTPError](#function-sendlookuphttperror)                         |
| [createRootEvictionRouter](#function-createrootevictionrouter)               | [privateAcquisitionHTTPCORS](#function-privateacquisitionhttpcors)           | [sendPrivateAcquisitionHTTPError](#function-sendprivateacquisitionhttperror) |
| [extractSseFrames](#function-extractsseframes)                               | [privateAcquisitionHTTPError](#function-privateacquisitionhttperror)         | [sendPrivatePublicationHTTPError](#function-sendprivatepublicationhttperror) |
| [fetchWithDeadline](#function-fetchwithdeadline)                             | [privatePublicationHTTPError](#function-privatepublicationhttperror)         | [sendPrivatePurchaseHTTPError](#function-sendprivatepurchasehttperror)       |
| [guardOutputLookupResponse](#function-guardoutputlookupresponse)             | [privatePurchaseHTTPCORS](#function-privatepurchasehttpcors)                 | [sendProposalHTTPError](#function-sendproposalhttperror)                     |
| [guardPrivateAcquisitionResponse](#function-guardprivateacquisitionresponse) | [privatePurchaseHTTPError](#function-privatepurchasehttperror)               | [sendRootHTTPError](#function-sendroothttperror)                             |
| [guardPrivatePublicationResponse](#function-guardprivatepublicationresponse) | [profileValue](#function-profilevalue)                                       | [snapshotOwnDataRecord](#function-snapshotowndatarecord)                     |

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: analyzeOverlayAnchorTip

```ts
export function analyzeOverlayAnchorTip(options: {
  target: string
  url: string
  probe: string
  topic: string
  status: number
  ok: boolean
  responseBody: Record<string, unknown>
  responseBytes: number
  durationMs: number
  thresholds?: OverlayMonitorThresholds
  expectedTac?: string
  expectedBlockHeight?: number
  currentHeight?: number
  maxTipLagBlocks?: number
}): OverlayAnchorProbeResult
```

See also: [OverlayAnchorProbeResult](#interface-overlayanchorproberesult), [OverlayMonitorThresholds](#interface-overlaymonitorthresholds)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: analyzeOverlayLookupResponse

```ts
export function analyzeOverlayLookupResponse(options: AnalyzeOptions): OverlayLookupProbeResult
```

See also: [OverlayLookupProbeResult](#interface-overlaylookupproberesult)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: assertBoundedHex

```ts
export function assertBoundedHex(
  value: unknown,
  label: string,
  maxBytes: number
): asserts value is string
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: assertBoundedString

```ts
export function assertBoundedString(
  value: unknown,
  label: string,
  maxBytes: number,
  allowEmpty = true
): asserts value is string
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: assertHash

```ts
export function assertHash(value: unknown, label: string): asserts value is string
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: assertNonnegativeSafeInteger

```ts
export function assertNonnegativeSafeInteger(value: unknown, label: string): asserts value is number
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: bodyParserErrorHandler

Convert body-parser/Express parser failures into stable, non-sensitive
protocol errors. Install immediately after all body parsers.

```ts
export function bodyParserErrorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
): void
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: concurrencyLimit

A local concurrency ceiling prevents a single process from accepting
unbounded in-flight application work. Distributed/global quotas remain the
responsibility of the deployment's shared rate-limit store or gateway.

```ts
export function concurrencyLimit(environmentPrefix: string, fallback: number): RequestHandler
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: configureHttpServer

```ts
export function configureHttpServer(
  server: Server,
  environmentPrefix: string,
  defaults: HttpServerPolicyDefaults
): void
```

See also: [HttpServerPolicyDefaults](#interface-httpserverpolicydefaults)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: corsPolicy

Public protocol services accept browser origins by default and return
Access-Control-Allow-Origin: * without cookie credentials. Operators can
opt into an exact allowlist or disable cross-origin browser calls with
<PREFIX>_CORS_MODE.

```ts
export function corsPolicy(options: CorsPolicyOptions): RequestHandler
```

See also: [CorsPolicyOptions](#interface-corspolicyoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: createOutputLookupRouter

Mount at the application root BEFORE generic parsers, compression, caches and
payload logging. The exact configured paths and malformed lookup paths are
handled here. TLS termination, Node header/body deadlines and authentication
middleware capacity remain host responsibilities. No payment middleware runs.

```ts
export function createOutputLookupRouter(options: OutputLookupRouteOptions): Router
```

See also: [OutputLookupRouteOptions](#interface-outputlookuprouteoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: createPrivateAcquisitionRouter

Opt-in authenticated BRC-195 acquisition/recovery routes. Mount before body parsers.

```ts
export function createPrivateAcquisitionRouter(options: PrivateAcquisitionRouteOptions): Router
```

See also: [PrivateAcquisitionRouteOptions](#interface-privateacquisitionrouteoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: createPrivatePublicationRouter

Opt-in authenticated BRC-195 publication/status routes. Mount before body parsers.

```ts
export function createPrivatePublicationRouter(options: PrivatePublicationRouteOptions): Router
```

See also: [PrivatePublicationRouteOptions](#interface-privatepublicationrouteoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: createPrivatePurchaseRouter

Opt-in authenticated BRC-196 preparation/submission/recovery routes. Mount before body parsers.

```ts
export function createPrivatePurchaseRouter(options: PrivatePurchaseRouteOptions): Router
```

See also: [PrivatePurchaseRouteOptions](#interface-privatepurchaserouteoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: createProposalRouter

Optional BRC-194 endpoints; mount before parsers, compression, caches or body logs.
Hosts own TLS, pre-authentication rate limits, bounded authentication/signing,
capability publication and expiry workers. Recording never invokes a wallet.

```ts
export function createProposalRouter<Entry>(options: ProposalRouteOptions<Entry>): Router
```

See also: [ProposalRouteOptions](#interface-proposalrouteoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: createRootEvictionRouter

Mount at the app root before body parsers, compression, caches and payload logs.
Provides exact request/status paths and optionally the shared handshake only.
Capability publication, TLS, pre-auth rate limits and server deadlines belong
to the host. Installing these routes alone does not enable the complete profile.

```ts
export function createRootEvictionRouter(options: RootEvictionRouteOptions): Router
```

See also: [RootEvictionRouteOptions](#interface-rootevictionrouteoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: extractSseFrames

Splits an SSE byte buffer into complete event payloads. Frames are delimited by
a blank line (`\n\n`); within a frame, `data:` lines are concatenated and
comment lines (starting with `:`) are ignored. Any trailing partial frame is
returned in `rest` for the next read.

```ts
export function extractSseFrames(buffer: string): {
  events: string[]
  rest: string
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: fetchWithDeadline

```ts
export async function fetchWithDeadline(
  fetchImpl: typeof fetch,
  input: string | URL,
  init: RequestInit = {},
  timeoutMs = OUTBOUND_REQUEST_TIMEOUT_MS
): Promise<Response>
```

See also: [OUTBOUND_REQUEST_TIMEOUT_MS](#variable-outbound_request_timeout_ms)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: guardOutputLookupResponse

Signing stays outside storage; the bound owner admits exactly one native enqueue afterward.

```ts
export function guardOutputLookupResponse(
  res: Response,
  options: OutputLookupResponseGuardOptions
): void
```

See also: [OutputLookupResponseGuardOptions](#interface-outputlookupresponseguardoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: guardPrivateAcquisitionResponse

Exact signed response and current authority are checked inside the native send gate.

```ts
export function guardPrivateAcquisitionResponse(
  res: Response,
  options: {
    disclosure: PrivateAcquisitionHTTPDisclosure
    caller: PrivateAcquisitionHTTPCaller
    initial:
      | {
          prepared: PrivateAcquisitionHTTPPrepared
        }
      | {
          error: unknown
        }
    controlHeaders: Readonly<Record<string, string>>
  }
): void
```

See also: [PrivateAcquisitionHTTPCaller](#interface-privateacquisitionhttpcaller), [PrivateAcquisitionHTTPDisclosure](#interface-privateacquisitionhttpdisclosure), [PrivateAcquisitionHTTPPrepared](#interface-privateacquisitionhttpprepared)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: guardPrivatePublicationResponse

Exact signed response and current authority are checked inside the native send gate.

```ts
export function guardPrivatePublicationResponse(
  res: Response,
  options: {
    disclosure: PrivatePublicationHTTPDisclosure
    caller: PrivatePublicationHTTPCaller
    initial:
      | {
          prepared: PrivatePublicationHTTPPrepared
        }
      | {
          error: unknown
        }
    controlHeaders: Readonly<Record<string, string>>
  }
): void
```

See also: [PrivatePublicationHTTPCaller](#interface-privatepublicationhttpcaller), [PrivatePublicationHTTPDisclosure](#interface-privatepublicationhttpdisclosure), [PrivatePublicationHTTPPrepared](#interface-privatepublicationhttpprepared)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: guardPrivatePurchaseResponse

Exact signed response and current authority are checked inside the native send gate.

```ts
export function guardPrivatePurchaseResponse(
  res: Response,
  options: {
    disclosure: PrivatePurchaseHTTPDisclosure
    caller: PrivatePurchaseHTTPCaller
    seller: string
    initial:
      | {
          prepared: PrivatePurchaseHTTPPrepared
        }
      | {
          error: unknown
        }
    controlHeaders: Readonly<Record<string, string>>
  }
): void
```

See also: [PrivatePurchaseHTTPCaller](#interface-privatepurchasehttpcaller), [PrivatePurchaseHTTPDisclosure](#interface-privatepurchasehttpdisclosure), [PrivatePurchaseHTTPPrepared](#interface-privatepurchasehttpprepared)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: guardProposalResponse

Current record/access and native enqueue share one gate after BRC-104 signing.

```ts
export function guardProposalResponse<Entry>(
  res: Response,
  options: ProposalResponseGuardOptions<Entry>
): void
```

See also: [ProposalResponseGuardOptions](#interface-proposalresponseguardoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: guardRootAdvertisementResponse

Install after authentication and before sending. Hydration and signing finish
outside the root lock; actual native enqueue and current access/target checks
happen together inside it. A stale snapshot/live replay is reset in full.
This companion does not infer the response's target inventory or mount routes.

```ts
export function guardRootAdvertisementResponse(
  res: Response,
  options: RootAdvertisementResponseGuard
): void
```

See also: [RootAdvertisementResponseGuard](#interface-rootadvertisementresponseguard)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: hasControlCharacters

```ts
export function hasControlCharacters(value: string): boolean
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: initialDoubleSlashCompatibility

Preserve compatibility with clients that accidentally emit two or more
initial slashes. Only the initial slash run is normalized; the remainder of
the path and query string is unchanged.

```ts
export function initialDoubleSlashCompatibility(
  req: Request,
  _res: Response,
  next: NextFunction
): void
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: isRecord

```ts
export function isRecord(value: unknown): value is JsonRecord
```

See also: [JsonRecord](#type-jsonrecord)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: isTerminalArcStatus

```ts
export function isTerminalArcStatus(status: unknown, extraInfo?: unknown): boolean
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: lookupCORS

```ts
export function lookupCORS(req: Request, res: Response, origins: ReadonlySet<string>): boolean
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: lookupHTTPError

Do not expose exception messages, queries, private rows, cursor material or storage paths.

```ts
export function lookupHTTPError(error: unknown): OutputServiceError
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: lookupOrigins

Exact configured origins only; no cookie credentials or environment-driven wildcard.

```ts
export function lookupOrigins(input: readonly string[]): ReadonlySet<string>
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: lookupPrivateHeaders

```ts
export function lookupPrivateHeaders(res: Response): void
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: lookupResponseControl

```ts
export function lookupResponseControl(error: unknown): {
  statusCode: number
  body: Uint8Array
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: lookupResponseControlHeaders

Copy only response fields owned by this router, with no row/cursor-derived headers.

```ts
export function lookupResponseControlHeaders(res: Response): Record<string, string>
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: makeUserInterface

```ts
export default function makeUserInterface(config: UIConfig = {}): string
```

See also: [UIConfig](#interface-uiconfig)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: parseReorgEvent

Parses a single SSE data frame (a go-chaintracks `ReorgEvent` JSON document)
into `handleReorg` input. Returns `null` for malformed frames.

`ReorgEvent` = { orphanedHashes: string[], commonAncestor: BlockHeader|null,
newTip: BlockHeader, depth: number }. Block hashes are go-sdk `chainhash.Hash`
values marshaled as reversed (display) hex; they are lower-cased here to match
the overlay's stored block hashes.

```ts
export function parseReorgEvent(frame: string): ReorgHandlerInput | null
```

See also: [ReorgHandlerInput](#interface-reorghandlerinput)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: privateAcquisitionHTTPCORS

Explicit paid-header support without changing any legacy route's public CORS.

```ts
export function privateAcquisitionHTTPCORS(
  req: Request,
  res: Response,
  origins?: ReadonlySet<string>
): boolean
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: privateAcquisitionHTTPError

Fixed public diagnostics; never serialize a domain validator's error text.

```ts
export function privateAcquisitionHTTPError(error: unknown)
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: privatePublicationHTTPError

Fixed public diagnostics; never serialize a domain validator's error text.

```ts
export function privatePublicationHTTPError(error: unknown)
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: privatePurchaseHTTPCORS

Covenant purchase never advertises an additional BRC105 payment challenge.

```ts
export function privatePurchaseHTTPCORS(
  req: Request,
  res: Response,
  origins?: ReadonlySet<string>
): boolean
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: privatePurchaseHTTPError

Validator diagnostics stay local. Public controls have a fixed vocabulary.

```ts
export function privatePurchaseHTTPError(error: unknown)
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: profileValue

```ts
export function profileValue(profile: ResourceProfileName, values: ResourceProfileValues): number
```

See also: [ResourceProfileName](#type-resourceprofilename), [ResourceProfileValues](#interface-resourceprofilevalues)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: proposalHTTPError

Only fixed public diagnostics leave the transport; no private reason, row or path.

```ts
export function proposalHTTPError(error: unknown): ProposalHTTPControl
```

See also: [ProposalHTTPControl](#interface-proposalhttpcontrol)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: readAllowedOrigins

```ts
export function readAllowedOrigins(environmentPrefix: string): string[]
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: readBodyLimitBytes

```ts
export function readBodyLimitBytes(
  environmentPrefix: string,
  fallback: number,
  maximum: number = MAX_BODY_BYTES
): number
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: readBoundedJson

```ts
export async function readBoundedJson(
  response: Response,
  maxBytes: number,
  label: string,
  timeoutMs = OUTBOUND_REQUEST_TIMEOUT_MS
): Promise<unknown>
```

See also: [OUTBOUND_REQUEST_TIMEOUT_MS](#variable-outbound_request_timeout_ms)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: readBoundedText

```ts
export async function readBoundedText(
  response: Response,
  maxBytes: number,
  label: string,
  timeoutMs = OUTBOUND_REQUEST_TIMEOUT_MS
): Promise<string>
```

See also: [OUTBOUND_REQUEST_TIMEOUT_MS](#variable-outbound_request_timeout_ms)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: readCorsOriginSetting

Socket.IO and similar transports can consume the same public/allowlist/
disabled policy as the HTTP middleware.

```ts
export function readCorsOriginSetting(
  environmentPrefix: string,
  defaultMode: CorsMode = 'public'
): '*' | string[]
```

See also: [CorsMode](#type-corsmode)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: readResourceLimit

Reads an operator resource limit. `-1` and `unlimited` are explicit opt-outs;
omitting the setting always retains the service's tested safe default.

```ts
export function readResourceLimit(
  environmentPrefix: string,
  suffix: string,
  fallback: number,
  maximum: number = Number.MAX_SAFE_INTEGER
): number
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: readResourceProfile

```ts
export function readResourceProfile(
  environmentPrefix: string,
  fallback: ResourceProfileName = 'standard'
): ResourceProfileName
```

See also: [ResourceProfileName](#type-resourceprofilename)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: responseSizeLimit

Bounds materialized JSON/text/binary Express responses before downstream
authentication middleware signs or serializes them again. Streaming
endpoints must enforce their own byte budget while producing chunks.

```ts
export function responseSizeLimit(
  environmentPrefix: string,
  fallback: number,
  maximum: number = MAX_BODY_BYTES
): RequestHandler
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: rootHTTPCORS

```ts
export function rootHTTPCORS(req: Request, res: Response, origins?: ReadonlySet<string>): boolean
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: rootHTTPControlHeaders

Allow only locally constructed CORS/profile fields onto a replacement response.

```ts
export function rootHTTPControlHeaders(res: Response): Record<string, string>
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: rootHTTPOrigins

Default public, credential-free access; an explicit array opts into exact origins.

```ts
export function rootHTTPOrigins(input?: readonly string[]): ReadonlySet<string> | undefined
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: secureServiceFetch

```ts
export function secureServiceFetch(
  endpoint: string,
  suppliedFetch?: typeof fetch,
  allowPrivateHosts = false
): {
  baseUrl: string
  fetchImpl: typeof fetch
}
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: securityHeaders

```ts
export function securityHeaders(options: SecurityHeadersOptions = {}): RequestHandler
```

See also: [SecurityHeadersOptions](#interface-securityheadersoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: sendLookupHTTPError

```ts
export function sendLookupHTTPError(res: Response, error: unknown): void
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: sendPrivateAcquisitionHTTPError

```ts
export function sendPrivateAcquisitionHTTPError(res: Response, error: unknown): void
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: sendPrivatePublicationHTTPError

```ts
export function sendPrivatePublicationHTTPError(res: Response, error: unknown): void
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: sendPrivatePurchaseHTTPError

```ts
export function sendPrivatePurchaseHTTPError(res: Response, error: unknown): void
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: sendProposalHTTPError

Pre-authentication/selection errors are transport failures, not trusted proposal observations.

```ts
export function sendProposalHTTPError(res: Response, error: unknown): void
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: sendRootHTTPError

```ts
export function sendRootHTTPError(res: Response, error: unknown): void
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Function: snapshotOwnDataRecord

```ts
export function snapshotOwnDataRecord<T extends object>(
  value: T,
  label: string,
  maxProperties = 64
): Readonly<T>
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

## Types

|                                                                          |                                                                    |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| [CorsMode](#type-corsmode)                                               | [PrivatePurchaseHTTPOperation](#type-privatepurchasehttpoperation) |
| [HealthCheckHandler](#type-healthcheckhandler)                           | [PrivatePurchaseHostOptions](#type-privatepurchasehostoptions)     |
| [HealthStatus](#type-healthstatus)                                       | [ProposalHTTPOperation](#type-proposalhttpoperation)               |
| [JsonRecord](#type-jsonrecord)                                           | [ProposalHTTPReference](#type-proposalhttpreference)               |
| [OverlayNetwork](#type-overlaynetwork)                                   | [RegisteredRouterFactory](#type-registeredrouterfactory)           |
| [PrivateAcquisitionHTTPOperation](#type-privateacquisitionhttpoperation) | [ResourceProfileName](#type-resourceprofilename)                   |
| [PrivateAcquisitionHostOptions](#type-privateacquisitionhostoptions)     | [SyncConfigurationEntry](#type-syncconfigurationentry)             |
| [PrivatePublicationHTTPOperation](#type-privatepublicationhttpoperation) | [SyncConfigurationMap](#type-syncconfigurationmap)                 |
| [PrivatePublicationHostOptions](#type-privatepublicationhostoptions)     | [TopicAnchorHeaderResolver](#type-topicanchorheaderresolver)       |

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: CorsMode

```ts
export type CorsMode = 'public' | 'allowlist' | 'disabled'
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: HealthCheckHandler

```ts
export type HealthCheckHandler = () =>
  | Promise<Omit<HealthCheckResult, 'name' | 'scope' | 'critical' | 'durationMs'> | void>
  | Omit<HealthCheckResult, 'name' | 'scope' | 'critical' | 'durationMs'>
  | void
```

See also: [HealthCheckResult](#interface-healthcheckresult)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: HealthStatus

```ts
export type HealthStatus = 'ok' | 'degraded' | 'error'
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: JsonRecord

```ts
export type JsonRecord = Record<string, unknown>
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: OverlayNetwork

```ts
export type OverlayNetwork = 'main' | 'test' | 'ttn'
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: PrivateAcquisitionHTTPOperation

```ts
export type PrivateAcquisitionHTTPOperation = 'acquire' | 'recover'
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: PrivateAcquisitionHostOptions

```ts
export type PrivateAcquisitionHostOptions = Omit<
  PrivateAcquisitionRouteOptions,
  'authenticate' | 'handleHandshake'
> & {
  identity: string
}
```

See also: [PrivateAcquisitionRouteOptions](#interface-privateacquisitionrouteoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: PrivatePublicationHTTPOperation

```ts
export type PrivatePublicationHTTPOperation = 'publish' | 'status'
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: PrivatePublicationHostOptions

```ts
export type PrivatePublicationHostOptions = Omit<
  PrivatePublicationRouteOptions,
  'authenticate' | 'handleHandshake'
> & {
  identity: string
}
```

See also: [PrivatePublicationRouteOptions](#interface-privatepublicationrouteoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: PrivatePurchaseHTTPOperation

```ts
export type PrivatePurchaseHTTPOperation = 'prepare' | 'submit' | 'recover'
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: PrivatePurchaseHostOptions

```ts
export type PrivatePurchaseHostOptions = Omit<
  PrivatePurchaseRouteOptions,
  'authenticate' | 'handleHandshake'
>
```

See also: [PrivatePurchaseRouteOptions](#interface-privatepurchaserouteoptions)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: ProposalHTTPOperation

```ts
export type ProposalHTTPOperation = 'put' | 'get' | 'finalize'
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: ProposalHTTPReference

```ts
export type ProposalHTTPReference =
  | {
      kind: 'channel'
      channelKey: string
    }
  | {
      kind: 'proposal'
      proposalId: string
    }
  | {
      kind: 'control'
    }
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: RegisteredRouterFactory

Builds a router once the engine and server wallet exist.

```ts
export type RegisteredRouterFactory = (
  context: RegisteredRouterContext
) => express.RequestHandler | Promise<express.RequestHandler>
```

See also: [RegisteredRouterContext](#interface-registeredroutercontext)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: ResourceProfileName

```ts
export type ResourceProfileName = 'small' | 'standard' | 'high-throughput'
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: SyncConfigurationEntry

Configuration options that map to Engine constructor parameters.

```ts
export type SyncConfigurationEntry = string[] | 'SHIP' | false
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: SyncConfigurationMap

```ts
export type SyncConfigurationMap = Record<string, SyncConfigurationEntry>
```

See also: [SyncConfigurationEntry](#type-syncconfigurationentry)

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Type: TopicAnchorHeaderResolver

```ts
export type TopicAnchorHeaderResolver = (blockHeight: number) => Promise<
  | {
      blockHeight: number
      blockHash: string
      merkleRoot?: string
      blockTransactionCount?: number
    }
  | undefined
>
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

## Variables

|                                                                      |
| -------------------------------------------------------------------- |
| [MAX_PROVIDER_ERROR_BYTES](#variable-max_provider_error_bytes)       |
| [MAX_PROVIDER_JSON_BYTES](#variable-max_provider_json_bytes)         |
| [OUTBOUND_REQUEST_TIMEOUT_MS](#variable-outbound_request_timeout_ms) |

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Variable: MAX_PROVIDER_ERROR_BYTES

```ts
MAX_PROVIDER_ERROR_BYTES = 1024
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Variable: MAX_PROVIDER_JSON_BYTES

```ts
MAX_PROVIDER_JSON_BYTES = 32 * 1024 * 1024
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---

### Variable: OUTBOUND_REQUEST_TIMEOUT_MS

```ts
OUTBOUND_REQUEST_TIMEOUT_MS = 30000
```

Links: [API](#api), [Interfaces](#interfaces), [Classes](#classes), [Functions](#functions), [Types](#types), [Variables](#variables)

---
