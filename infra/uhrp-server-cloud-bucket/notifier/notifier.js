const crypto = require('node:crypto')
const { StorageUtils } = require('@bsv/sdk')
const { Storage } = require('@google-cloud/storage')
const axios = require('axios')

const {
  HOSTING_DOMAIN,
  ADMIN_TOKEN
} = process.env
const storage = new Storage()

const hashToUhrpUrl = (hash) => StorageUtils.getURLForHash([...hash])
exports.hashToUhrpUrl = hashToUhrpUrl

const buildAdvertiseRequest = ({
  hostingDomain,
  adminToken,
  uhrpUrl,
  uploaderIdentityKey,
  objectIdentifier,
  objectGeneration,
  expiryTime,
  fileSize
}) => {
  if (typeof adminToken !== 'string' || adminToken.length < 32) {
    throw new Error('ADMIN_TOKEN must contain at least 32 characters')
  }
  const origin = new URL(hostingDomain)
  if (
    origin.protocol !== 'https:' || origin.username !== '' || origin.password !== '' ||
    origin.pathname !== '/' || origin.search !== '' || origin.hash !== ''
  ) {
    throw new Error('HOSTING_DOMAIN must be a credential-free HTTPS origin')
  }
  return {
    url: `${origin.origin}/advertise`,
    body: {
      uhrpUrl,
      uploaderIdentityKey,
      objectIdentifier,
      ...(objectGeneration === undefined ? {} : { objectGeneration }),
      expiryTime,
      fileSize
    },
    config: {
      headers: {
        Authorization: `Bearer ${adminToken}`
      },
      maxRedirects: 0,
      timeout: 15_000,
      maxContentLength: 1024 * 1024,
      maxBodyLength: 64 * 1024,
      validateStatus: status => status >= 200 && status < 300
    }
  }
}
exports.buildAdvertiseRequest = buildAdvertiseRequest

async function hashFinalizedObject(storageFile, fileSize) {
  const digest = crypto.createHash('sha256')
  let bytes = 0
  for await (const chunk of storageFile.createReadStream({ decompress: false })) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > fileSize) throw new Error('Finalized object size changed while reading')
    digest.update(chunk)
  }
  if (bytes !== fileSize) throw new Error('Incomplete finalized object read')
  return hashToUhrpUrl(digest.digest())
}

function finalizedSize(file, metadata) {
  const fileSize = typeof file.size === 'string' && /^(?:0|[1-9]\d*)$/.test(file.size)
    ? Number(file.size)
    : file.size
  if (!Number.isSafeInteger(fileSize) || fileSize < 1) throw new Error('Invalid finalized object size')
  if (metadata.size !== undefined && String(metadata.size) !== String(fileSize)) {
    throw new Error('Finalized object size changed')
  }
  return fileSize
}

async function readFinalizedObject(file) {
  const objectGeneration = file.generation
  if (objectGeneration !== undefined &&
      (typeof objectGeneration !== 'string' || !/^[1-9]\d{0,19}$/.test(objectGeneration))) {
    throw new Error('Invalid finalized object generation')
  }
  const storageFile = storage.bucket(file.bucket).file(file.name)
  if (objectGeneration !== undefined) {
    // File's generation option casts to Number, and read streams do not copy
    // preconditionOpts. Keep the original decimal string for both requests.
    storageFile.interceptors.push({
      request: options => ({
        ...options,
        qs: { ...options.qs, ifGenerationMatch: objectGeneration }
      })
    })
  }
  const [metadata] = await storageFile.getMetadata()
  if (objectGeneration !== undefined && metadata.generation !== objectGeneration) {
    throw new Error('Finalized object generation changed')
  }
  const uploaderIdentityKey = metadata.metadata?.uploaderidentitykey
  const expiryTime = Math.round(new Date(metadata.customTime).getTime() / 1000)
  const fileSize = finalizedSize(file, metadata)
  const uhrpUrl = await hashFinalizedObject(storageFile, fileSize)
  if (objectGeneration !== undefined) {
    const [current] = await storageFile.getMetadata()
    if (current.generation !== objectGeneration || current.metadata?.uploaderidentitykey !== uploaderIdentityKey ||
        current.size !== metadata.size) throw new Error('Finalized object changed while reading')
  }
  return { uhrpUrl, uploaderIdentityKey, objectGeneration, expiryTime, fileSize }
}

/**
 * UHRP Storage Notifier to be triggered by Cloud Storage.
 *
 * @param {object} file The Cloud Storage file metadata.
 * @param {object} context The event metadata.
 */
exports.notifier = async (file, context) => {
  if (file == null || typeof file !== 'object' || typeof file.name !== 'string' ||
      typeof file.bucket !== 'string') {
    throw new Error('Malformed Cloud Storage event')
  }
  const objectIdentifier = file.name.split('/').pop()
  console.log(`  Event: ${context.eventId}`)
  console.log(`  Event Type: ${context.eventType}`)
  console.log(`  Bucket: ${file.bucket}`)
  console.log(`  File: ${file.name}`)
  console.log(`  Metageneration: ${file.metageneration}`)
  console.log(`  Created: ${file.timeCreated}`)
  console.log(`  Updated: ${file.updated}`)
  console.log(`  Object ID: ${objectIdentifier}`)

  if (!file.name.startsWith('cdn/')) {
    // Only files uploaded to the CDN folder are advertised this way.
    return
  }
  if (
    typeof objectIdentifier !== 'string' ||
    file.name !== `cdn/${objectIdentifier}` ||
    !/^[1-9A-HJ-NP-Za-km-z]{1,128}$/.test(objectIdentifier)
  ) {
    throw new Error('Invalid finalized UHRP object name')
  }

  const { uhrpUrl, uploaderIdentityKey, objectGeneration, expiryTime, fileSize } = await readFinalizedObject(file)
  const request = buildAdvertiseRequest({
    hostingDomain: HOSTING_DOMAIN,
    adminToken: ADMIN_TOKEN,
    uhrpUrl,
    uploaderIdentityKey,
    objectIdentifier,
    objectGeneration,
    expiryTime,
    fileSize
  })
  await axios.post(request.url, request.body, request.config)
  return true
}
