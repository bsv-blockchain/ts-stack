// Shared types
export type { UTXOReference } from './any/types.js'

// any
export type { AnyRecord, AnyQuery } from './any/types.js'
export { default as AnyTopicManager } from './any/AnyTopicManager.js'
export { default as createAnyLookupService } from './any/AnyLookupService.js'

// btms
export type { BTMSQuery, BTMSRecord, BTMSLookupResult } from './btms/types.js'
export { btmsProtocol } from './btms/types.js'
export { default as BTMSTopicManager } from './btms/BTMSTopicManager.js'
export { default as createBTMSLookupService } from './btms/BTMSLookupService.js'

// apps
export type { AppCatalogQuery, PublishedAppMetadata, AppCatalogRecord } from './apps/types.js'
export { default as AppsTopicManager } from './apps/AppsTopicManager.js'
export { default as createAppsLookupService } from './apps/AppsLookupService.js'

// basketmap
export type { BasketMapRegistration, BasketMapRecord, BasketMapQuery } from './basketmap/types.js'
export { default as BasketMapTopicManager } from './basketmap/BasketMapTopicManager.js'
export { default as createBasketMapLookupService } from './basketmap/BasketMapLookupService.js'

// certmap
export type { CertMapRegistration, CertMapRecord, CertMapQuery } from './certmap/types.js'
export { default as CertMapTopicManager } from './certmap/CertMapTopicManager.js'
export { default as createCertMapLookupService } from './certmap/CertMapLookupService.js'

// desktopintegrity
export type { DesktopIntegrityRecord } from './desktopintegrity/types.js'
export { default as DesktopIntegrityTopicManager } from './desktopintegrity/DesktopIntegrityTopicManager.js'
export { default as createDesktopIntegrityLookupService } from './desktopintegrity/DesktopIntegrityLookupService.js'

// fractionalize
export type { FractionalizeRecord, FractionalizeQuery } from './fractionalize/types.js'
export { default as FractionalizeTopicManager } from './fractionalize/FractionalizeTopicManager.js'
export { default as createFractionalizeLookupService } from './fractionalize/FractionalizeLookupService.js'

// hello
export type { HelloWorldRecord } from './hello/types.js'
export { default as HelloWorldTopicManager } from './hello/HelloWorldTopicManager.js'
export { default as createHelloWorldLookupService } from './hello/HelloWorldLookupService.js'

// identity
export type { IdentityAttributes, IdentityRecord, IdentityQuery } from './identity/types.js'
export { default as IdentityTopicManager } from './identity/IdentityTopicManager.js'
export { default as createIdentityLookupService } from './identity/IdentityLookupService.js'

// kvstore
export type { KVStoreQuery, KVStoreRecord, KVStoreLookupResult } from './kvstore/types.js'
export { kvProtocol } from './kvstore/types.js'
export { default as KVStoreTopicManager } from './kvstore/KVStoreTopicManager.js'
export { default as createKVStoreLookupService } from './kvstore/KVStoreLookupService.js'

// message-box
export { default as MessageBoxTopicManager } from './message-box/MessageBoxTopicManager.js'
export { default as createMessageBoxLookupService } from './message-box/MessageBoxLookupService.js'

// monsterbattle
export type { MonsterBattleRecord } from './monsterbattle/types.js'
export { default as MonsterBattleTopicManager } from './monsterbattle/MonsterBattleTopicManager.js'
export { default as createMonsterBattleLookupService } from './monsterbattle/MonsterBattleLookupService.js'

// protomap
export type { ProtoMapRegistration, ProtoMapRecord, ProtoMapQuery } from './protomap/types.js'
export { default as ProtoMapTopicManager } from './protomap/ProtoMapTopicManager.js'
export { deserializeWalletProtocol } from './protomap/ProtoMapTopicManager.js'
export { default as createProtoMapLookupService } from './protomap/ProtoMapLookupService.js'

// slackthreads
export type { SlackThreadRecord } from './slackthreads/types.js'
export { default as SlackThreadsTopicManager } from './slackthreads/SlackThreadsTopicManager.js'
export { default as createSlackThreadsLookupService } from './slackthreads/SlackThreadsLookupService.js'

// supplychain
export type { SupplyChainRecord } from './supplychain/types.js'
export { default as SupplyChainTopicManager } from './supplychain/SupplyChainTopicManager.js'
export { default as createSupplyChainLookupService } from './supplychain/SupplyChainLookupService.js'

// uoradpp
export type { UoraDppRecord, UoraDppQuery } from './uoradpp/types.js'
// `assertAnchorSignature` is exported alongside `readUoraAnchor` on purpose.
// `readUoraAnchor` checks that an output is well formed and that its locking key
// derives from the service it names, which anybody can reproduce; the signature
// is the only step needing that service's private key. A consumer given the
// first without the second would believe it had checked authorship when it had
// not, which is precisely how the v2 format's guarantee was overstated.
export {
  UORA_ANCHOR_PREFIX,
  UORA_ANCHOR_PROTOCOL,
  anchorSigningPreimage,
  assertAnchorSignature,
  didKeyFromIdentityKey,
  expectedLockingKey,
  identityKeyFromDidKey,
  readUoraAnchor
} from './uoradpp/anchorFormat.js'
export type { UoraAnchor } from './uoradpp/anchorFormat.js'
export { default as UoraDppTopicManager } from './uoradpp/UoraDppTopicManager.js'
export { default as createUoraDppLookupService } from './uoradpp/UoraDppLookupService.js'

// uhrp
export type { UHRPRecord } from './uhrp/types.js'
export { default as UHRPTopicManager } from './uhrp/UHRPTopicManager.js'
export { default as createUHRPLookupService } from './uhrp/UHRPLookupService.js'

// ump
export type { UMPRecord } from './ump/types.js'
export { default as UMPTopicManager } from './ump/UMPTopicManager.js'
export { default as createUMPLookupService } from './ump/UMPLookupService.js'
export {
  InMemoryUMPIdentityStore,
  MongoUMPIdentityStore,
  UMPIdentityConflictError
} from './ump/UMPIdentityStore.js'
export type { UMPIdentityClaim, UMPIdentityReservationStore } from './ump/UMPIdentityStore.js'

// utility-tokens
export type { TokenDemoDetails, TokenDemoRecord, TokenDemoQuery } from './utility-tokens/types.js'
export { default as TokenDemoTopicManager } from './utility-tokens/TokenDemoTopicManager.js'
export { default as createTokenDemoLookupService } from './utility-tokens/TokenDemoLookupService.js'

// walletconfig
export type {
  WalletConfigRegistration,
  WalletConfigRecord,
  WalletConfigQuery
} from './walletconfig/WalletConfigTypes.js'
export { default as WalletConfigTopicManager } from './walletconfig/WalletConfigTopicManager.js'
export { default as createWalletConfigLookupService } from './walletconfig/WalletConfigLookupService.js'

// token issuer-authority policy (shared by stas / bsv21 / dstas topic managers)
export type { TokenIssuerPolicy } from './admission/issuerPolicy.js'
export { allowlistIssuerPolicy } from './admission/issuerPolicy.js'

// stas (classic STAS / P2STAS)
export { StasTopicManager } from './stas/StasTopicManager.js'
export { StasLookupService, createStasLookupService } from './stas/StasLookupService.js'
export { StasStorageManager } from './stas/StasStorageManager.js'
export type {
  StasTokenRecord,
  StasQuery,
  UTXOReference as StasUTXOReference
} from './stas/types.js'

// bsv21 (1Sat fungible tokens)
export { Bsv21TopicManager } from './bsv21/Bsv21TopicManager.js'
export { Bsv21LookupService, createBsv21LookupService } from './bsv21/Bsv21LookupService.js'
export { Bsv21StorageManager } from './bsv21/Bsv21StorageManager.js'
export type {
  Bsv21TokenRecord,
  Bsv21Query,
  UTXOReference as Bsv21UTXOReference
} from './bsv21/types.js'

// dstas (Divisible STAS / STAS 3.0)
export { DstasTopicManager } from './dstas/DstasTopicManager.js'
export { DstasLookupService, createDstasLookupService } from './dstas/DstasLookupService.js'
export { DstasStorageManager } from './dstas/DstasStorageManager.js'
export type {
  DstasTokenRecord,
  DstasQuery,
  UTXOReference as DstasUTXOReference
} from './dstas/types.js'

// mandala (BRC-162)
export {
  classifyOutputs,
  classifyAdmittedInputs,
  buildLedger,
  specVerdicts
} from './brc162/ledger.js'
export type {
  Brc162Output,
  Brc162Input,
  InvalidTokenOutput,
  TokenLedger,
  SpecVerdict,
  Brc162Classification
} from './brc162/ledger.js'
export { MandalaTopicManager, MANDALA_TOPIC } from './mandala/MandalaTopicManager.js'
export type { MandalaTopicManagerDeps } from './mandala/MandalaTopicManager.js'
export { MandalaLookupService, createMandalaLookupService } from './mandala/MandalaLookupService.js'
export { MandalaStorageManager } from './mandala/MandalaStorageManager.js'
export type { MandalaStateStore } from './mandala/MandalaStorageManager.js'
export { reconcileOwnerIndex } from './mandala/reconcile.js'
export type { ReconcileResult } from './mandala/reconcile.js'
export { MandalaReject, isMandalaReject, Reasons } from './mandala/reject.js'
export type { MandalaRejectCode } from './mandala/reject.js'
export { InMemoryScreeningProvider, encodeEnvelope, decodeEnvelope } from './mandala/types.js'
export type {
  ScreeningProvider,
  MembershipProvider,
  EngineOutputReader,
  SpecificLinkage,
  MandalaEnvelope,
  MandalaOwnerRecord,
  MandalaTokenRecord,
  MandalaAuthorityRecord,
  MandalaMetadataRecord,
  AdminHistoryEntry,
  MandalaLinkageRecord
} from './mandala/types.js'
export {
  encodeAdminDetails,
  decodeAdminDetails,
  deployMetadata,
  commitmentOf
} from './mandala/details.js'
export type { AdminDetails, AdminKind, RegistryKind } from './mandala/details.js'
export { deployDigest, verifyDeploySig } from './mandala/deploySig.js'
export { verifyKeyLinkage } from './mandala/verifyKeyLinkage.js'
export { foldAction, defaultAssetState } from './mandala/AssetStateReducer.js'
export type { AssetAdminState, FoldContext, FrozenRef } from './mandala/AssetStateReducer.js'

// mandala registry (BRC-162)
export { RegistryTopicManager, REGISTRY_TOPIC } from './mandala-registry/RegistryTopicManager.js'
export {
  RegistryLookupService,
  createRegistryLookupService,
  REGISTRY_LOOKUP
} from './mandala-registry/RegistryLookupService.js'
export { RegistryStorage, registryMembership } from './mandala-registry/RegistryStorage.js'

// Generic 1Color admission and historical/current BRC-207 lookup
export { admitColor, answerColor, readColorQuestion } from './color/ColorOverlay.js'
export type { ColorAdmission, ColorCoin, ColorOutput, ColorQuery } from './color/ColorOverlay.js'
