/**
 * Deprecated import path. Arcade was renamed to BSV Broadcaster; import from
 * `./BsvBroadcasterProvider.js` instead. This module keeps
 * `@bsv/overlay-express/ArcadeProvider.ts` imports working.
 * remove-arcade-alias: delete this module if the deprecated Arcade names are ever removed.
 */
import type {
  BsvBroadcasterMerkleProof,
  BsvBroadcasterProviderConfig
} from './BsvBroadcasterProvider.js'

export * from './BsvBroadcasterProvider.js'

// Keep the old interface declarations at their original import path so consumers
// can continue to extend them through TypeScript module augmentation.
/** @deprecated Use BsvBroadcasterProviderConfig. Arcade was renamed to BSV Broadcaster. */
export interface ArcadeProviderConfig extends BsvBroadcasterProviderConfig {}
/** @deprecated Use BsvBroadcasterMerkleProof. Arcade was renamed to BSV Broadcaster. */
export interface ArcadeMerkleProof extends BsvBroadcasterMerkleProof {}
