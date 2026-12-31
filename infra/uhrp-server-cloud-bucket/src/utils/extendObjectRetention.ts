import type { File, FileMetadata } from '@google-cloud/storage'

export const RETENTION_GRACE_SECONDS = 300

function retentionDeadline(expiryTime: number): number {
  const proposed = (expiryTime + RETENTION_GRACE_SECONDS) * 1000
  if (!Number.isSafeInteger(expiryTime) || expiryTime < 0 || !Number.isFinite(proposed) ||
      !Number.isFinite(new Date(proposed).getTime())) {
    throw new RangeError('Object retention expiry is outside the supported range')
  }
  return proposed
}

function retentionPreconditions(metadata: FileMetadata, proposed: number, generation?: string) {
  if (generation !== undefined && String(metadata.generation) !== generation) {
    throw new Error('Upload generation changed during retention')
  }
  const current = metadata.customTime == null ? 0 : Date.parse(metadata.customTime)
  if (!Number.isFinite(current)) throw new TypeError('Object retention metadata is invalid')
  if (proposed <= current) return
  if (metadata.metageneration == null || !/^[1-9]\d*$/.test(String(metadata.metageneration))) {
    throw new TypeError('Object retention metageneration is invalid')
  }
  return {
    ...(generation === undefined ? {} : { ifGenerationMatch: generation }),
    ifMetagenerationMatch: metadata.metageneration
  }
}

/** Retention only advances; preconditions prevent overwriting a concurrent lease. */
export async function extendObjectRetention(file: File, expiryTime: number, generation?: string): Promise<void> {
  const proposed = retentionDeadline(expiryTime)
  for (let attempt = 0; attempt < 3; attempt++) {
    const [metadata] = await file.getMetadata()
    const options = retentionPreconditions(metadata, proposed, generation)
    if (!options) return
    try {
      await file.setMetadata({ customTime: new Date(proposed).toISOString() }, options)
      return
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 412 || attempt === 2) throw error
    }
  }
}
