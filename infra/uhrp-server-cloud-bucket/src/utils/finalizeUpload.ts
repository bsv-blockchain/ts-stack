import type { File, FileMetadata } from '@google-cloud/storage'
import { LookupResolver, PublicKey, StorageUtils, Transaction } from '@bsv/sdk'
import { createHash } from 'node:crypto'
import createUHRPAdvertisement from './createUHRPAdvertisement'
import { extendObjectRetention, RETENTION_GRACE_SECONDS } from './extendObjectRetention'
import { uhrpNetwork } from './network'
import { listVerifiedAdvertisements, type VerifiedStoredAdvertisement } from './storedAdvertisements'

export interface FinalizedUpload {
  objectIdentifier: string
  uhrpUrl: string
  uploaderIdentityKey: string
  fileSize: number
  expiryTime: number
  objectGeneration?: string
}

function generation(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)) return value
  throw new Error('Missing or invalid storage generation')
}

function identify(file: FileMetadata, request: FinalizedUpload, url: string) {
  const version = generation(file.generation)
  const revision = generation(file.metageneration)
  if (!/^(?:02|03)[0-9a-f]{64}$/i.test(request.uploaderIdentityKey)) throw new Error('Invalid upload owner')
  const owner = PublicKey.fromString(request.uploaderIdentityKey).toString().toLowerCase()
  const deadline = Date.parse(file.customTime ?? '') / 1000
  if (
    (request.objectGeneration !== undefined && request.objectGeneration !== version) ||
    !Number.isSafeInteger(request.fileSize) || request.fileSize < 1 || String(request.fileSize) !== String(file.size) ||
    file.metadata?.uploaderidentitykey !== owner || !Number.isSafeInteger(deadline) || deadline <= RETENTION_GRACE_SECONDS
  ) throw new Error('Finalized object does not match the storage receipt')
  const receipt = (phase: string, expiry: number) => {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([phase, expiry, version, url, owner, request.uhrpUrl, request.fileSize])).digest('hex')
    return `v1:${phase}:${expiry}:${fingerprint}`
  }
  return { version, revision, owner, receipt, deadline }
}

// A wallet output proves creation, not acceptance. Require the same verified outpoint
// in a bounded lookup before recovering a missing or ambiguous callback receipt.
async function confirmAdvertisement(existing: VerifiedStoredAdvertisement): Promise<void> {
  const resolver = new LookupResolver({ networkPreset: uhrpNetwork().lookupPreset })
  const reply = await resolver.query({
    service: 'ls_uhrp', query: { outpoint: existing.outpoint }
  }, 5000)
  if (reply.type !== 'output-list' || !Array.isArray(reply.outputs) || reply.outputs.length > 100) {
    throw new Error('Invalid advertisement lookup result')
  }
  let bytes = 0
  for (const output of reply.outputs) {
    if (output.outputIndex !== existing.outputIndex || (output.txid && output.txid !== existing.txid)) continue
    if (!(output.beef instanceof Uint8Array) && !Array.isArray(output.beef)) {
      throw new TypeError('Invalid UHRP lookup evidence')
    }
    bytes += output.beef.length
    if (bytes > 32 * 1024 * 1024) break
    const tx = Transaction.fromBEEF(output.beef, output.txid)
    if (tx.id('hex') === existing.txid) return
  }
  throw new Error('Advertisement acceptance is unconfirmed')
}

async function writeReceipt(file: File, snapshot: FileMetadata, receipt: string): Promise<void> {
  await file.setMetadata({
    metadata: { ...snapshot.metadata, uhrpfinalization: receipt }
  }, {
    ifGenerationMatch: generation(snapshot.generation),
    ifMetagenerationMatch: generation(snapshot.metageneration)
  })
}

async function previousAdvertisement(objectIdentifier: string): Promise<VerifiedStoredAdvertisement | undefined> {
  const page = await listVerifiedAdvertisements({ objectIdentifier, limit: 2, offset: 0 })
  if (page.nextOffset !== undefined || page.legacyAdvertisementsPending || page.advertisements.length > 1) {
    throw new Error('Ambiguous advertisement history')
  }
  return page.advertisements[0]
}

// The claim is never timed out or cleared. After an uncertain wallet call, a
// later attempt can only reconcile a proven result, never create a second one.
export async function finalizeUpload(file: File, request: FinalizedUpload, url: string): Promise<void> {
  if (typeof request.uhrpUrl !== 'string' || request.uhrpUrl.length > 128) throw new Error('Invalid upload URL')
  const hash = StorageUtils.getHashFromURL(request.uhrpUrl)
  const canonical = { ...request, uhrpUrl: StorageUtils.getURLForHash(hash) }
  const [snapshot] = await file.getMetadata()
  const { version, revision, owner, receipt, deadline } = identify(snapshot, canonical, url)
  const original = snapshot.metadata?.uhrpfinalization
  const claim = typeof original === 'string' && /^v1:(pending|accepted):[1-9]\d{0,12}:[0-9a-f]{64}$/.test(original)
    ? original.split(':') : undefined
  if (original !== undefined && (!claim || original !== receipt(claim[1], Number(claim[2])) || revision === '1')) {
    throw new Error('Advertisement receipt does not match this upload')
  }
  const term = claim ? Number(claim[2]) : deadline - RETENTION_GRACE_SECONDS
  if (claim?.[1] === 'accepted') {
    await extendObjectRetention(file, term, version)
    return
  }
  const existing = await previousAdvertisement(request.objectIdentifier)
  let expiry = term
  if (existing) {
    const m = existing.metadata
    if (
      m.uhrpUrl !== canonical.uhrpUrl || m.hostedFileLocation !== url || m.uploaderIdentityKey !== owner ||
      m.fileSize !== request.fileSize || m.objectIdentifier !== request.objectIdentifier ||
      m.expiryTime < term || existing.satoshis !== 1
    ) throw new Error('A different commitment exists for this object')
    await confirmAdvertisement(existing)
    expiry = m.expiryTime
    await writeReceipt(file, snapshot, receipt('accepted', expiry))
  } else {
    // Only the untouched upload carries the original deadline. Renewals and
    // historical finalizations may have advanced customTime any number of times.
    if (original !== undefined || revision !== '1' || term * 1000 <= Date.now() ||
        ![term, deadline].includes(Number(request.expiryTime))) {
      throw new Error('Cannot establish an unclaimed, current upload')
    }
    const pending = receipt('pending', term)
    await writeReceipt(file, snapshot, pending)
    await createUHRPAdvertisement({
      hash, objectIdentifier: request.objectIdentifier, url, uploaderIdentityKey: owner,
      expiryTime: term, contentLength: request.fileSize
    })
    const [current] = await file.getMetadata()
    if (identify(current, canonical, url).version !== version || current.metadata?.uhrpfinalization !== pending) {
      throw new Error('Finalized upload changed while advertising')
    }
    await writeReceipt(file, current, receipt('accepted', term))
  }
  await extendObjectRetention(file, expiry, version)
}
