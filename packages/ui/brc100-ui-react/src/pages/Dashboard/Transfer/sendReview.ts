import { Hash, Utils } from '@bsv/sdk'
import { PeerPaySettlementError } from '@bsv/message-box-client'

export function reviewScope(network: string, sender: string, recipient: string) {
  return Utils.toHex(
    Hash.sha256(JSON.stringify([network, sender.toLowerCase(), recipient.toLowerCase()]))
  )
}

// The SDK asks only for an unsigned proposal during wallet-create. Never infer a
// cancellation from prose, a lost signing reply or an error during delivery.
export function beforeSigning(error: unknown) {
  return (
    error instanceof PeerPaySettlementError &&
    ['option-validation', 'key-derivation', 'wallet-create'].includes(error.stage ?? '')
  )
}

// A single opaque marker per profile pair. Do not store amounts, keys or signed tokens.
// Read and compare in the same transaction so a second tab cannot reserve twice
// or dismiss a newer review. Closing the app leaves an interrupted send marked.
export async function reviewMarker(
  scope: string,
  change?: { expected: string | undefined; next?: string }
) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('brc100-transfer-reviews', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('reviews')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () =>
      reject(new Error('Could not open transfer reviews', { cause: request.error }))
  })
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      const tx = db.transaction('reviews', change ? 'readwrite' : 'readonly')
      const store = tx.objectStore('reviews')
      const read = store.get(scope)
      let marker: string | undefined
      read.onsuccess = () => {
        marker = read.result
        if (change && marker === change.expected) {
          marker = change.next
          if (marker) store.put(marker, scope)
          else store.delete(scope)
        }
      }
      tx.oncomplete = () => resolve(marker)
      tx.onabort = () => reject(new Error('Transfer review was interrupted', { cause: tx.error }))
    })
  } finally {
    db.close()
  }
}

// Do not let a tab dismiss an in-flight review in another tab. Never queue a
// second send behind the first. Older hosts still use the atomic reservation.
export async function withTransferLock(scope: string, run: () => Promise<void>): Promise<boolean> {
  if (!navigator.locks) {
    await run()
    return true
  }
  return await navigator.locks.request(
    'brc100-transfer:' + scope,
    { ifAvailable: true },
    async lock => {
      if (!lock) return false
      await run()
      return true
    }
  )
}
