const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { PassThrough, Readable } = require('node:stream')

process.env.SERVER_PRIVATE_KEY = '11'.repeat(32)
process.env.BSV_NETWORK = 'testnet'
process.env.WALLET_STORAGE_URL = 'http://localhost:3000'

const {
  PrivateKey,
  ProtoWallet,
  Script,
  SHIPBroadcaster,
  StorageUtils,
  Transaction
} = require('@bsv/sdk')

const serverKey = new PrivateKey(process.env.SERVER_PRIVATE_KEY, 'hex')
const cryptoWallet = new ProtoWallet(serverKey)
let partial

const mockWallet = {
  getPublicKey: async args => await cryptoWallet.getPublicKey(args),
  createSignature: async args => await cryptoWallet.createSignature(args),
  verifySignature: async args => await cryptoWallet.verifySignature(args),
  createAction: jest.fn(async args => {
    partial = new Transaction()
    partial.addInput({
      sourceTXID: '44'.repeat(32),
      sourceOutputIndex: 0,
      unlockingScript: Script.fromASM('OP_0')
    })
    for (const output of args.outputs ?? []) {
      partial.addOutput({
        satoshis: output.satoshis,
        lockingScript: Script.fromHex(output.lockingScript)
      })
    }
    return {
      signableTransaction: {
        reference: 'dWhycC1hZC10ZXN0',
        tx: partial.toAtomicBEEF(true)
      }
    }
  }),
  signAction: jest.fn(async () => ({
    tx: partial.toAtomicBEEF(true),
    txid: partial.id('hex')
  })),
  abortAction: jest.fn(async () => ({ aborted: true }))
}

jest.mock('../out/src/utils/walletSingleton', () => ({
  getWallet: jest.fn(async () => mockWallet)
}))

const {
  default: createUHRPAdvertisement,
  createUHRPAdvertisementWithResult
} = require('../out/src/utils/createUHRPAdvertisement')

const valid = {
  hash: Array.from({ length: 32 }, (_, index) => index),
  objectIdentifier: '2NEpo7TZRRrLZSi2U',
  url: 'https://files.example/cdn/2NEpo7TZRRrLZSi2U',
  expiryTime: 2_000_000_000,
  contentLength: 100,
  uploaderIdentityKey: PrivateKey.fromRandom().toPublicKey().toString(),
  contentType: 'application/octet-stream'
}

beforeEach(() => {
  jest.restoreAllMocks()
  jest.clearAllMocks()
  jest.spyOn(SHIPBroadcaster.prototype, 'broadcast').mockImplementation(async tx => ({
    status: 'success',
    txid: tx.id('hex'),
    message: 'accepted'
  }))
})

test('returns an authenticated bound advertisement after positive overlay acknowledgement', async () => {
  const result = await createUHRPAdvertisement(valid)
  expect(result.txid).toMatch(/^[0-9a-f]{64}$/)
  expect(mockWallet.createAction).toHaveBeenCalledTimes(1)
  expect(mockWallet.signAction).toHaveBeenCalledTimes(1)
})

test('advertises a CHIRP root at its committed-object location, as the commit route asks', async () => {
  const root = StorageUtils.getURLForHash(valid.hash)
  const result = await createUHRPAdvertisementWithResult({
    ...valid,
    objectIdentifier: root,
    url: `https://files.example/chirp/v1/${root}/objects/${root}`,
    contentType: 'application/vnd.bsv.chirp-node'
  })
  expect(result.broadcastResult.status).toBe('success')
  expect(result.txid).toMatch(/^[0-9a-f]{64}$/)
})

test('exposes a broadcast failure to CHIRP callers and fails the legacy success wrapper closed', async () => {
  const broadcastResult = {
    status: 'error',
    code: 'ERR_NO_HOSTS_INTERESTED',
    description: 'No hosts accepted the advertisement.'
  }
  jest.spyOn(SHIPBroadcaster.prototype, 'broadcast').mockResolvedValue(broadcastResult)

  await expect(createUHRPAdvertisementWithResult(valid)).resolves.toMatchObject({ broadcastResult })
  await expect(createUHRPAdvertisement(valid)).rejects.toThrow('was not accepted')
})

test('rejects malformed advertisement fields before asking the wallet to create an action', async () => {
  await expect(createUHRPAdvertisementWithResult({ ...valid, hash: [1, 2, 3] })).rejects.toThrow(
    'Invalid UHRP advertisement'
  )
})

test('commits a staged CHIRP root, serves its signed location and reuses the advertisement on retry', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chirp-advertisement-'))
  process.env.CHIRP_DATA_DIR = dataRoot
  process.env.HOSTING_DOMAIN = 'https://files.example'
  try {
    const { getChirpStore } = require('../out/src/chirp/store')
    const { chirpPostAuthRoutes, chirpPreAuthRoutes } = require('../out/src/chirp/routes')
    const { encodeRootNode } = require('../out/src/chirp/core/codec')
    const { objectIdentifierForBytes, sha256 } = require('../out/src/chirp/core/hash')
    const { verifyAdvertisementMetadata } = require('../out/src/utils/advertisementMetadata')
    const identityKey = valid.uploaderIdentityKey
    const store = getChirpStore()
    const blob = Buffer.from('CHIRP advertisement')
    const logicalLength = BigInt(blob.length)
    const root = encodeRootNode({
      chunkingProfile: 1,
      logicalLength,
      contentHash: sha256(blob),
      children: [{ childKind: 0, logicalLength, objectHash: sha256(blob) }],
      extensions: []
    })
    const rootIdentifier = objectIdentifierForBytes(root)
    const { uploadId } = await store.createSession(identityKey, '3600', String(logicalLength))
    for (const bytes of [blob, root]) {
      await expect(
        store.stageObject(
          uploadId,
          identityKey,
          objectIdentifierForBytes(bytes),
          Readable.from([bytes]),
          bytes.length,
          4_194_304
        )
      ).resolves.toBe('created')
    }

    const commit = chirpPostAuthRoutes.find(route => route.path.endsWith('/commit')).func
    const req = { auth: { identityKey }, body: { rootIdentifier }, params: { uploadId } }
    const hostedFileLocation = `https://files.example/chirp/v1/${rootIdentifier}/objects/${rootIdentifier}`
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
      await commit(req, res)
      expect(res.status).toHaveBeenCalledWith(201)
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ hostedFileLocation }))
    }
    expect(mockWallet.createAction).toHaveBeenCalledTimes(1)
    expect(SHIPBroadcaster.prototype.broadcast).toHaveBeenCalledTimes(1)
    const [output] = mockWallet.createAction.mock.calls[0][0].outputs
    await expect(
      verifyAdvertisementMetadata(output.customInstructions, Script.fromHex(output.lockingScript))
    ).resolves.toMatchObject({ hostedFileLocation, objectIdentifier: rootIdentifier })

    const get = chirpPreAuthRoutes.find(
      route => route.type === 'get' && route.path.includes('/objects/')
    ).func
    const response = new PassThrough()
    response.status = jest.fn()
    response.setHeader = jest.fn()
    const chunks = []
    response.on('data', chunk => chunks.push(chunk))
    await get({ params: { rootIdentifier, objectIdentifier: rootIdentifier } }, response)
    expect(response.status).toHaveBeenCalledWith(200)
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(root))
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true })
    delete process.env.CHIRP_DATA_DIR
    delete process.env.HOSTING_DOMAIN
  }
})
