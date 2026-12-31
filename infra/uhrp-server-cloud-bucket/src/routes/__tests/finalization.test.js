process.env.ADMIN_TOKEN = 'a'.repeat(32)
process.env.GCP_BUCKET_NAME = 'fixture-bucket'
process.env.HOSTING_DOMAIN = 'https://files.example'
process.env.BSV_NETWORK = 'testnet'

const { StorageUtils, PrivateKey, LookupResolver, Transaction, Script } = require('@bsv/sdk')
const mockCreate = jest.fn()
const mockList = jest.fn()
const mockBucket = { file: jest.fn() }
jest.mock('../../utils/googleCloudStorage', () => ({
  createGoogleCloudStorage: () => ({ bucket: () => mockBucket })
}))
jest.mock('../../utils/createUHRPAdvertisement', () => ({ __esModule: true, default: mockCreate }))
jest.mock('../../utils/storedAdvertisements', () => ({ listVerifiedAdvertisements: mockList }))
jest.mock('../../logger', () => ({ log: { error: jest.fn() } }))
const handle = require('../advertise').default.func
const expiry = Math.floor(Date.now() / 1000) + 3600
const owner = PrivateKey.fromRandom().toPublicKey().toString()
const url = StorageUtils.getURLForHash(Array(32).fill(2))
const generation = '9007199254740997'
const iso = t => new Date(t * 1000).toISOString()
let metadata
let file

async function send (fields = {}, route = handle) {
  const body = {
    objectIdentifier: '3mJr7AoUXx2Wqd', uploaderIdentityKey: owner, fileSize: 3,
    uhrpUrl: url, expiryTime: Date.parse(metadata.customTime) / 1000, ...fields
  }
  const response = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  await route({ body, get: () => 'Bearer ' + process.env.ADMIN_TOKEN }, response)
  return response.status.mock.calls[0][0]
}

function apply (patch, preconditions) {
  if ((preconditions.ifGenerationMatch !== undefined && preconditions.ifGenerationMatch !== generation) ||
      preconditions.ifMetagenerationMatch !== metadata.metageneration) {
    throw Object.assign(new Error('Precondition failed'), { code: 412 })
  }
  Object.assign(metadata, patch, { metageneration: String(Number(metadata.metageneration) + 1) })
  return [structuredClone(metadata)]
}

beforeEach(() => {
  jest.clearAllMocks()
  metadata = {
    generation, metageneration: '1', metadata: { uploaderidentitykey: owner, keep: 'yes' },
    size: '3', customTime: iso(expiry + 300)
  }
  file = { getMetadata: jest.fn(async () => [structuredClone(metadata)]), setMetadata: jest.fn(async (...args) => apply(...args)) }
  mockBucket.file.mockReturnValue(file)
  mockList.mockResolvedValue({ advertisements: [], legacyAdvertisementsPending: 0 })
  mockCreate.mockResolvedValue({ txid: '12'.repeat(32) })
})
afterEach(() => jest.restoreAllMocks())

test('a legacy callback uses the paid term once and retains one five-minute grace', async () => {
  expect(await send()).toBe(200)
  expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ expiryTime: expiry }))
  expect(metadata.customTime).toBe(iso(expiry + 300))
  expect(metadata.metadata.keep).toBe('yes')
  expect(file.setMetadata).toHaveBeenNthCalledWith(1, expect.anything(), {
    ifGenerationMatch: generation, ifMetagenerationMatch: '1'
  })
  expect(await send({ uhrpUrl: 'uhrp://' + url })).toBe(200)
  expect(await send({ objectGeneration: generation, expiryTime: expiry })).toBe(200)
  expect(mockCreate).toHaveBeenCalledTimes(1)
})

test('racing workers can claim the generation only once', async () => {
  const results = await Promise.all([send(), send()])
  expect(results).toContain(200)
  expect(mockCreate).toHaveBeenCalledTimes(1)
  expect(await send()).toBe(200)
  expect(mockCreate).toHaveBeenCalledTimes(1)
})

test('an ambiguous action survives restart without authorizing a second action', async () => {
  mockCreate.mockRejectedValueOnce(new Error('lost acknowledgment'))
  expect(await send()).toBeGreaterThanOrEqual(500)
  let restart
  jest.isolateModules(() => { restart = require('../advertise').default.func })
  expect(await send({}, restart)).toBeGreaterThanOrEqual(500)
  expect(mockCreate).toHaveBeenCalledTimes(1)
})

function existing (expiryTime = expiry) {
  const tx = new Transaction()
  tx.addInput({ sourceTXID: '11'.repeat(32), sourceOutputIndex: 0, unlockingScript: Script.fromASM('OP_0') })
  tx.addOutput({ satoshis: 1, lockingScript: Script.fromASM('OP_TRUE') })
  const record = {
    outpoint: tx.id('hex') + '.0', txid: tx.id('hex'), outputIndex: 0, satoshis: 1,
    metadata: { objectIdentifier: '3mJr7AoUXx2Wqd', hostedFileLocation: 'https://files.example/cdn/3mJr7AoUXx2Wqd', uploaderIdentityKey: owner, fileSize: 3, uhrpUrl: url, expiryTime }
  }
  const output = { beef: tx.toBEEF(true), outputIndex: 0 }
  mockList.mockResolvedValue({ advertisements: [record], legacyAdvertisementsPending: 0 })
  const lookup = jest.spyOn(LookupResolver.prototype, 'query').mockResolvedValue({ type: 'output-list', outputs: [output] })
  return { lookup, record, output }
}

test('a committed receipt survives a lost HTTP response, a later renewal and a restart', async () => {
  expect(await send()).toBe(200)
  metadata.customTime = iso(expiry + 3900)
  metadata.metageneration = '4'
  let restart
  jest.isolateModules(() => { restart = require('../advertise').default.func })
  expect(await send({ expiryTime: expiry + 300 }, restart)).toBe(200)
  expect(metadata.customTime).toBe(iso(expiry + 3900))
  expect(mockCreate).toHaveBeenCalledTimes(1)
  expect(file.setMetadata).toHaveBeenCalledTimes(2)
})

test('a claim survives a missing acceptance write and can recover only the original acknowledged outpoint', async () => {
  file.setMetadata.mockImplementationOnce(apply).mockRejectedValueOnce(new Error('receipt interrupted'))
  expect(await send()).toBe(500)
  const { lookup, output, record } = existing()
  lookup.mockResolvedValueOnce({ type: 'output-list', outputs: [] })
  lookup.mockResolvedValueOnce({ type: 'output-list', outputs: [{ ...output, outputIndex: 1 }] })
  lookup.mockResolvedValueOnce({ type: 'output-list', outputs: [{ ...output, txid: '99'.repeat(32) }] })
  for (let n = 0; n < 3; n++) expect(await send()).toBe(500)
  expect(await send()).toBe(200)
  expect(await send()).toBe(200)
  expect(lookup).toHaveBeenCalledTimes(4)
  expect(lookup).toHaveBeenCalledWith({ service: 'ls_uhrp', query: { outpoint: record.outpoint } }, 5000)
  expect(mockCreate).toHaveBeenCalledTimes(1)
})

test('an earlier advertisement can finish retention after interruption without a new action', async () => {
  const { lookup } = existing(expiry + 300)
  file.setMetadata.mockImplementationOnce(apply).mockRejectedValueOnce(new Error('retention interrupted'))
  expect(await send()).toBe(500)
  expect(metadata.customTime).toBe(iso(expiry + 300))
  expect(await send()).toBe(200)
  expect(metadata.customTime).toBe(iso(expiry + 600))
  expect(await send()).toBe(200)
  expect(metadata.customTime).toBe(iso(expiry + 600))
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(mockCreate).not.toHaveBeenCalled()
})

test('a historical renewal is recognized by its verified output and keeps its longer term', async () => {
  metadata.customTime = iso(expiry + 3900)
  metadata.metageneration = '3'
  existing(expiry + 3600)
  expect(await send({ expiryTime: expiry + 300 })).toBe(200)
  expect(metadata.customTime).toBe(iso(expiry + 3900))
  expect(mockCreate).not.toHaveBeenCalled()
})

test('an advanced deadline without evidence, or an incomplete wallet page, never creates a new commitment', async () => {
  metadata.customTime = iso(expiry + 3900)
  metadata.metageneration = '3'
  expect(await send()).toBe(500)
  metadata.metageneration = '1'
  mockList.mockResolvedValueOnce({ advertisements: [], legacyAdvertisementsPending: 1 })
  mockList.mockResolvedValueOnce({ advertisements: [], legacyAdvertisementsPending: 0, nextOffset: 1 })
  mockList.mockRejectedValueOnce(new Error('wallet unavailable'))
  for (let n = 0; n < 3; n++) expect(await send()).toBe(500)
  expect(mockCreate).not.toHaveBeenCalled()
  expect(file.setMetadata).not.toHaveBeenCalled()
})

test('replacing a generation or submitting incompatible identity, size or expiry cannot authorize a new action', async () => {
  expect(await send({ objectGeneration: '8' })).toBe(500)
  expect(await send({ fileSize: 4 })).toBe(500)
  expect(await send({ expiryTime: expiry + 600 })).toBe(500)
  expect(await send({ uploaderIdentityKey: PrivateKey.fromRandom().toPublicKey().toString() })).toBe(500)
  metadata.metadata.uhrpfinalization = 'broken'
  expect(await send()).toBe(500)
  expect(mockCreate).not.toHaveBeenCalled()
})

test('changes to the phase or term invalidate a receipt and cannot extend the deadline', async () => {
  mockCreate.mockRejectedValueOnce(new Error('interrupted'))
  expect(await send()).toBe(500)
  const pending = metadata.metadata.uhrpfinalization
  metadata.metadata.uhrpfinalization = pending.replace('pending', 'accepted')
  expect(await send()).toBe(500)
  metadata.metadata.uhrpfinalization = pending.replace(String(expiry), String(expiry + 900))
  expect(await send()).toBe(500)
  expect(file.setMetadata).toHaveBeenCalledTimes(1)
  expect(mockCreate).toHaveBeenCalledTimes(1)
})

test('receipt cannot be moved to different content, owner, generation or URL', async () => {
  expect(await send()).toBe(200)
  expect(await send({ uhrpUrl: StorageUtils.getURLForHash(Array(32).fill(4)) })).toBe(500)
  expect(await send({ objectIdentifier: 'other' })).toBe(500)
  metadata.generation = '71'
  expect(await send()).toBe(500)
  expect(mockCreate).toHaveBeenCalledTimes(1)
})

test('a conflicting verified record or an unconfirmed metadata claim cannot spend', async () => {
  const { record } = existing()
  record.metadata.uhrpUrl = 'different'
  expect(await send()).toBe(500)
  mockList.mockResolvedValue({ advertisements: [], legacyAdvertisementsPending: 0 })
  file.setMetadata.mockImplementationOnce(async (...args) => {
    apply(...args)
    throw Error('lost claim acknowledgment')
  })
  expect(await send()).toBe(500)
  expect(await send()).toBe(500)
  expect(mockCreate).not.toHaveBeenCalled()
})

test('replacement after authorization cannot inherit a finalization receipt', async () => {
  file.setMetadata.mockImplementationOnce(async () => {
    metadata.generation = '8'
    throw Object.assign(new Error('changed generation'), { code: 412 })
  })
  expect(await send()).toBe(500)
  expect(await send({ objectGeneration: generation })).toBe(500)
  expect(mockCreate).not.toHaveBeenCalled()
})

test('expired original metadata and inaccessible storage do not authorize a new spend', async () => {
  file.getMetadata.mockRejectedValueOnce(new Error('provider unavailable'))
  expect(await send()).toBe(500)
  metadata.customTime = iso(Math.floor(Date.now() / 1000) + 30)
  expect(await send()).toBe(500)
  expect(mockCreate).not.toHaveBeenCalled()
})

test('the installed storage client sends both generation guards on each metadata PATCH', async () => {
  const { Storage } = require('@google-cloud/storage')
  const client = new Storage({ projectId: 'offline-fixture' })
  const patches = []
  client.makeAuthenticatedRequest = (options, callback) => {
    if (options.method === 'PATCH') {
      patches.push(options.qs)
      apply(options.json, options.qs)
    }
    callback(null, structuredClone(metadata), {})
  }
  mockBucket.file.mockReturnValue(client.bucket('fixture-bucket').file('cdn/3mJr7AoUXx2Wqd'))
  expect(await send({ objectGeneration: generation })).toBe(200)
  expect(patches).toEqual(['1', '2'].map(ifMetagenerationMatch =>
    expect.objectContaining({ ifGenerationMatch: generation, ifMetagenerationMatch })
  ))
  expect(mockCreate).toHaveBeenCalledTimes(1)
})
