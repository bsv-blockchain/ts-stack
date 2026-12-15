import { MerklePath } from '@bsv/sdk'
import type { WalletServices } from '../../sdk/WalletServices.interfaces'
import type { StorageProvider } from '../StorageProvider'

/** Keep the lookup bound to the caller's service view. Only the public body
 * and proof are offered as hints. The service must revalidate both and obtain
 * a current observation, including after a long period offline. */
export function retainedOutpointLookup(
  storage: StorageProvider,
  services: WalletServices
): WalletServices['getOutpointStatuses'] {
  const lookup = services.getOutpointStatuses?.bind(services)
  if (!lookup || !services.hasOutpointProvider) return lookup
  return (points, signal) =>
    lookup(points, signal, async txid => {
      const [record] = await storage.findProvenTxs({ partial: { txid } })
      if (record == null) return undefined
      return { rawTx: record.rawTx, merklePath: MerklePath.fromBinary(record.merklePath) }
    })
}
