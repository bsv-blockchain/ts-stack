import { decodeCode, encodeCode } from '@bsv/epic'
import { EpicWalletClient } from '@bsv/epic/wallet'
import { EpicKnowledgeResolver } from '@bsv/epic/overlay'
const code = encodeCode(Uint8Array.of(1, ...Array(19).fill(0)), 'epic-unsafe')
if (
  decodeCode(code).digest[0] !== 1 ||
  typeof EpicWalletClient.connect !== 'function' ||
  typeof EpicKnowledgeResolver !== 'function'
)
  throw Error('EPIC mobile exports failed')
globalThis.epicMobileVerified = true
