import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BigNumber,
  ECDSA,
  Hash,
  LockingScript,
  OP,
  PrivateKey,
  Signature,
  Spend,
  Transaction,
  UnlockingScript,
  Utils
} from '@bsv/sdk'
import { R1C_VERIFY_FLAGS } from '../R1Comb.js'
import {
  SLHDSA_SIGNATURE_LENGTH,
  SPHINCSWallet,
  slhDsaKeyPair,
  slhDsaSign,
  slhDsaVerify
} from '../SPHINCSWallet.js'

// SLH-DSA-SHA2-128s signing runs about 2.2 million SHA-256 operations, so the
// suite signs a few times only and shares the results.
jest.setTimeout(180_000)

// Reference vectors from the Runar compiler and the runar-testing SLH-DSA
// implementation on node:crypto, at the commit named in SPHINCSWallet.artifact.ts.
const vectors = JSON.parse(
  readFileSync(join(__dirname, '../../test/vectors/sphincs-wallet.json'), 'utf8')
) as {
  baked: Array<{
    ecdsaPublicKeyHash: string
    slhDsaPublicKeyHash: string
    byteLength: number
    sha256: string
  }>
  mainnet: {
    txid: string
    vout: number
    ecdsaPublicKey: string
    slhDsaPublicKey: string
    ecdsaPublicKeyHash: string
    slhDsaPublicKeyHash: string
    lockingScriptSha256: string
  }
  slhdsa: Array<{
    skSeed: string
    skPrf: string
    pkSeed: string
    publicKey: string
    message: string
    signatureSha256: string
    signature?: string
  }>
}

const ecdsaKey = PrivateKey.fromHex('07'.padStart(64, '0'))
const ecdsaPublicKey = ecdsaKey.toPublicKey().encode(true) as number[]
const slhKey = slhDsaKeyPair('11'.repeat(16), '22'.repeat(16), '33'.repeat(16))
const otherSlhKey = slhDsaKeyPair('44'.repeat(16), '55'.repeat(16), '66'.repeat(16))
const template = new SPHINCSWallet()
const lockingScript = template.lock(
  Hash.hash160(ecdsaPublicKey),
  SPHINCSWallet.slhDsaPublicKeyHash(slhKey.publicKey)
)

function transactionFor(
  script: LockingScript,
  outputSatoshis = 900
): { source: Transaction; spending: Transaction } {
  const source = new Transaction()
  source.addOutput({ lockingScript: script, satoshis: 1000 })
  const spending = new Transaction()
  spending.addInput({ sourceTransaction: source, sourceOutputIndex: 0, sequence: 0xffffffff })
  spending.addOutput({
    lockingScript: new LockingScript([{ op: OP.OP_TRUE }]),
    satoshis: outputSatoshis
  })
  return { source, spending }
}

function validates(
  script: LockingScript,
  unlockingScript: UnlockingScript,
  source: Transaction,
  spending: Transaction,
  verifyFlags?: string[]
): boolean {
  const spend = new Spend({
    sourceTXID: source.id('hex'),
    sourceOutputIndex: 0,
    sourceSatoshis: 1000,
    lockingScript: script,
    transactionVersion: spending.version,
    otherInputs: [],
    outputs: spending.outputs,
    unlockingScript,
    inputIndex: 0,
    inputSequence: 0xffffffff,
    lockTime: spending.lockTime,
    ...(verifyFlags === undefined ? {} : { verifyFlags })
  })
  try {
    return spend.validate()
  } catch {
    return false
  }
}

/** Signs a 32-byte digest directly, as a wallet's hashToDirectlySign does. */
function signDigest(key: PrivateKey, digest: Uint8Array): Signature {
  return ECDSA.sign(new BigNumber(Array.from(digest)), key, true)
}

/** The four pushes of an unlocking script: slhSig, slhPubKey, ecdsaSig, ecdsaPubKey. */
function pushes(unlockingScript: UnlockingScript): number[][] {
  // Copies, so a test that tampers with a push does not change the shared spend.
  return unlockingScript.chunks.map(chunk => [...(chunk.data ?? [])])
}

function rebuild(parts: number[][]): UnlockingScript {
  const script = new UnlockingScript()
  for (const part of parts) script.writeBin(part)
  return script
}

let signed: { unlockingScript: UnlockingScript; source: Transaction; spending: Transaction }

beforeAll(async () => {
  const { source, spending } = transactionFor(lockingScript)
  const unlockingScript = await template
    .unlock({
      ecdsaPrivateKey: ecdsaKey,
      slhDsaPublicKey: slhKey.publicKey,
      signSlhDsa: message => slhDsaSign(message, slhKey.secretKey)
    })
    .sign(spending, 0)
  signed = { unlockingScript, source, spending }
})

describe('SLH-DSA-SHA2-128s', () => {
  it('matches the Runar reference key generation and signatures', () => {
    for (const vector of vectors.slhdsa) {
      const { secretKey, publicKey } = slhDsaKeyPair(vector.skSeed, vector.skPrf, vector.pkSeed)
      expect(Utils.toHex(publicKey)).toBe(vector.publicKey)
      const signature = slhDsaSign(vector.message, secretKey)
      expect(signature).toHaveLength(SLHDSA_SIGNATURE_LENGTH)
      expect(Utils.toHex(Hash.sha256(signature))).toBe(vector.signatureSha256)
      expect(slhDsaVerify(vector.message, signature, publicKey)).toBe(true)
    }
  })

  it('rejects a changed message, signature or public key', () => {
    const vector = vectors.slhdsa[1]!
    const signature = Utils.toArray(vector.signature!, 'hex')
    expect(slhDsaVerify(vector.message, signature, vector.publicKey)).toBe(true)
    const tampered = [...signature]
    tampered[100]! ^= 0xff
    expect(slhDsaVerify(vector.message, tampered, vector.publicKey)).toBe(false)
    expect(slhDsaVerify(vector.message + '00', signature, vector.publicKey)).toBe(false)
    expect(slhDsaVerify(vector.message, signature, vectors.slhdsa[0]!.publicKey)).toBe(false)
    expect(slhDsaVerify(vector.message, [...signature, 0], vector.publicKey)).toBe(false)
    expect(slhDsaVerify(vector.message, signature.slice(1), vector.publicKey)).toBe(false)
  })

  it('rejects a signature over the FIPS 205 external-interface message', () => {
    // slh_sign with an empty context signs 0x00 || 0x00 || M. The on-chain
    // verifier checks M itself, so such a signature must not verify.
    const vector = vectors.slhdsa[1]!
    const external = slhDsaSign(
      '0000' + vector.message,
      slhDsaKeyPair(vector.skSeed, vector.skPrf, vector.pkSeed).secretKey
    )
    expect(slhDsaVerify(vector.message, external, vector.publicKey)).toBe(false)
  })

  it('rejects seeds and keys of the wrong length', () => {
    expect(() => slhDsaKeyPair('00'.repeat(15), '00'.repeat(16), '00'.repeat(16))).toThrow(
      '16 bytes'
    )
    expect(() => slhDsaSign('00', slhKey.secretKey.slice(1))).toThrow('64 bytes')
  })
})

describe('SPHINCSWallet locking script', () => {
  it('equals the Runar compiler output for baked constructor arguments', () => {
    for (const vector of vectors.baked) {
      const bytes = template.lock(vector.ecdsaPublicKeyHash, vector.slhDsaPublicKeyHash).toBinary()
      expect(bytes).toHaveLength(vector.byteLength)
      expect(Utils.toHex(Hash.sha256(bytes))).toBe(vector.sha256)
    }
    expect(SPHINCSWallet.lockingScriptByteLength).toBe(188631)
  })

  it('rebuilds the locking script of mainnet output a28f63fa…:0', () => {
    const { mainnet } = vectors
    expect(Utils.toHex(Hash.hash160(Utils.toArray(mainnet.ecdsaPublicKey, 'hex')))).toBe(
      mainnet.ecdsaPublicKeyHash
    )
    expect(Utils.toHex(SPHINCSWallet.slhDsaPublicKeyHash(mainnet.slhDsaPublicKey))).toBe(
      mainnet.slhDsaPublicKeyHash
    )
    const script = template.lock(mainnet.ecdsaPublicKeyHash, mainnet.slhDsaPublicKeyHash)
    expect(Utils.toHex(Hash.sha256(script.toBinary()))).toBe(mainnet.lockingScriptSha256)
  })

  it('decodes its own commitments and refuses other scripts', () => {
    const decoded = SPHINCSWallet.decode(lockingScript)
    expect(decoded.ecdsaPublicKeyHash).toEqual(Hash.hash160(ecdsaPublicKey))
    expect(decoded.slhDsaPublicKeyHash).toEqual(Hash.hash160(slhKey.publicKey))
    expect(SPHINCSWallet.isSPHINCSWallet(lockingScript)).toBe(true)

    const bytes = Array.from(lockingScript.toBinary())
    bytes[bytes.length - 1]! ^= 1
    expect(SPHINCSWallet.isSPHINCSWallet(LockingScript.fromBinary(bytes))).toBe(false)
    expect(SPHINCSWallet.isSPHINCSWallet(new LockingScript([{ op: OP.OP_TRUE }]))).toBe(false)
  })

  it('requires 20-byte commitments', () => {
    expect(() => template.lock('00'.repeat(19), '00'.repeat(20))).toThrow('20 bytes')
    expect(() => template.lock('00'.repeat(20), '00'.repeat(21))).toThrow('20 bytes')
  })
})

describe('SPHINCSWallet spend', () => {
  it('produces a hybrid ECDSA + SLH-DSA spend that the interpreter accepts', async () => {
    const { unlockingScript, source, spending } = signed
    expect(validates(lockingScript, unlockingScript, source, spending)).toBe(true)
    expect(unlockingScript.toBinary().length).toBeLessThanOrEqual(
      SPHINCSWallet.maxUnlockingScriptLength
    )
    expect(SPHINCSWallet.maxUnlockingScriptLength).toBe(8000)
  })

  it('passes the strict flags that the Vault checks before signAction', () => {
    const { unlockingScript, source, spending } = signed
    expect(validates(lockingScript, unlockingScript, source, spending, [...R1C_VERIFY_FLAGS])).toBe(
      true
    )
  })

  it('accepts an external digest signer and signs again for another transaction', async () => {
    const signSlhDsa = jest.fn((message: Uint8Array) => slhDsaSign(message, slhKey.secretKey))
    const unlocker = template.unlock({
      ecdsaPublicKey,
      slhDsaPublicKey: slhKey.publicKey,
      signEcdsaDigest: digest => {
        // A high-S signature must be normalized before SLH-DSA signs it.
        const signature = signDigest(ecdsaKey, digest)
        const n = new BigNumber(
          'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141',
          16
        )
        const highS = signature.s.cmp(n.ushrn(1)) > 0 ? signature.s : n.sub(signature.s)
        return new Signature(signature.r, highS).toDER() as number[]
      },
      signSlhDsa
    })
    // SLH-DSA is stateless: the same unlocker signs two different transactions.
    const first = transactionFor(lockingScript, 850)
    const second = transactionFor(lockingScript, 840)
    const firstUnlock = await unlocker.sign(first.spending, 0)
    const secondUnlock = await unlocker.sign(second.spending, 0)
    expect(validates(lockingScript, firstUnlock, first.source, first.spending)).toBe(true)
    expect(validates(lockingScript, secondUnlock, second.source, second.spending)).toBe(true)
    expect(firstUnlock.toHex()).not.toBe(secondUnlock.toHex())
    expect(signSlhDsa).toHaveBeenCalledTimes(2)
  })

  it('refuses keys that do not match the commitments before signing', async () => {
    const signSlhDsa = jest.fn((message: Uint8Array) => slhDsaSign(message, slhKey.secretKey))
    const { spending } = transactionFor(lockingScript)
    await expect(
      template
        .unlock({ ecdsaPrivateKey: ecdsaKey, slhDsaPublicKey: otherSlhKey.publicKey, signSlhDsa })
        .sign(spending, 0)
    ).rejects.toThrow('SLH-DSA public key does not match')
    await expect(
      template
        .unlock({
          ecdsaPrivateKey: PrivateKey.fromHex('08'.padStart(64, '0')),
          slhDsaPublicKey: slhKey.publicKey,
          signSlhDsa
        })
        .sign(spending, 0)
    ).rejects.toThrow('ECDSA public key does not match')
    expect(signSlhDsa).not.toHaveBeenCalled()
  })

  it('refuses a digest signer whose signature does not verify', async () => {
    const signSlhDsa = jest.fn((message: Uint8Array) => slhDsaSign(message, slhKey.secretKey))
    const { spending } = transactionFor(lockingScript)
    await expect(
      template
        .unlock({
          ecdsaPublicKey,
          slhDsaPublicKey: slhKey.publicKey,
          signEcdsaDigest: () => signDigest(ecdsaKey, new Uint8Array(32)).toDER() as number[],
          signSlhDsa
        })
        .sign(spending, 0)
    ).rejects.toThrow('does not verify for the transaction digest')
    expect(signSlhDsa).not.toHaveBeenCalled()
  })

  it('refuses an SLH-DSA signer that returns a signature over other bytes', async () => {
    // A different output amount gives a different ECDSA signature, so the
    // shared spend's SLH-DSA signature is over other bytes.
    const { spending } = transactionFor(lockingScript, 800)
    const [wrong] = pushes(signed.unlockingScript)
    await expect(
      template
        .unlock({
          ecdsaPrivateKey: ecdsaKey,
          slhDsaPublicKey: slhKey.publicKey,
          signSlhDsa: () => wrong!
        })
        .sign(spending, 0)
    ).rejects.toThrow('SLH-DSA signature does not verify over the ECDSA signature')
  })

  describe('interpreter rejects', () => {
    it('a tampered SLH-DSA signature', () => {
      const { unlockingScript, source, spending } = signed
      const parts = pushes(unlockingScript)
      parts[0]![100]! ^= 0xff
      expect(validates(lockingScript, rebuild(parts), source, spending)).toBe(false)
    })

    it('an SLH-DSA signature with extra bytes', () => {
      const { unlockingScript, source, spending } = signed
      const parts = pushes(unlockingScript)
      parts[0] = [...parts[0]!, 0]
      expect(validates(lockingScript, rebuild(parts), source, spending)).toBe(false)
    })

    it('a different SLH-DSA key that signed the same ECDSA signature', () => {
      const { unlockingScript, source, spending } = signed
      const parts = pushes(unlockingScript)
      parts[0] = slhDsaSign(parts[2]!, otherSlhKey.secretKey)
      parts[1] = otherSlhKey.publicKey
      expect(validates(lockingScript, rebuild(parts), source, spending)).toBe(false)
    })

    it('a valid unlocking script moved to a different transaction', () => {
      const { unlockingScript } = signed
      const { source, spending } = transactionFor(lockingScript, 899)
      expect(validates(lockingScript, unlockingScript, source, spending)).toBe(false)
    })
  })

  it('assembles the same unlocking script from the preimage and finished parts', () => {
    const { unlockingScript, spending } = signed
    const preimage = SPHINCSWallet.sighashPreimage(spending, 0)
    const [slhDsaSignature, slhDsaPublicKey, ecdsaSignature] = pushes(unlockingScript)
    const der = ecdsaSignature!.slice(0, -1)
    expect(SPHINCSWallet.ecdsaChecksigSignature(der, preimage, ecdsaPublicKey)).toEqual(
      ecdsaSignature
    )
    const rebuilt = SPHINCSWallet.unlockingScript({
      ecdsaSignature: ecdsaSignature!,
      ecdsaPublicKey,
      slhDsaSignature: slhDsaSignature!,
      slhDsaPublicKey: slhDsaPublicKey!
    })
    expect(rebuilt.toHex()).toBe(unlockingScript.toHex())
  })
})

describe('SPHINCSWallet refusals', () => {
  it('refuses malformed signatures, keys and bytes', () => {
    const [slhDsaSignature, slhDsaPublicKey, ecdsaSignature] = pushes(signed.unlockingScript)
    const parts = {
      ecdsaSignature: ecdsaSignature!,
      ecdsaPublicKey,
      slhDsaSignature: slhDsaSignature!,
      slhDsaPublicKey: slhDsaPublicKey!
    }
    expect(() =>
      SPHINCSWallet.unlockingScript({ ...parts, slhDsaSignature: slhDsaSignature!.slice(1) })
    ).toThrow('7856 bytes')
    expect(() =>
      SPHINCSWallet.unlockingScript({ ...parts, slhDsaPublicKey: slhDsaPublicKey!.slice(1) })
    ).toThrow('32 bytes')
    expect(() => SPHINCSWallet.unlockingScript({ ...parts, ecdsaSignature: [1, 2, 3] })).toThrow(
      '9 to 73 bytes'
    )
    const wrongScope = [...ecdsaSignature!]
    wrongScope[wrongScope.length - 1] = 0x43
    expect(() => SPHINCSWallet.unlockingScript({ ...parts, ecdsaSignature: wrongScope })).toThrow(
      'sighash byte must be 0x41'
    )
    const altered = [...ecdsaSignature!]
    altered[2]! ^= 1
    expect(altered[altered.length - 1]).toBe(0x41)
    expect(() => SPHINCSWallet.unlockingScript({ ...parts, ecdsaSignature: altered })).toThrow(
      'does not verify'
    )
    expect(() =>
      SPHINCSWallet.unlockingScript({ ...parts, ecdsaPublicKey: ecdsaPublicKey.slice(1) })
    ).toThrow('33 bytes')
    expect(() =>
      SPHINCSWallet.unlockingScript({
        ...parts,
        ecdsaPublicKey: [0x04, ...ecdsaPublicKey.slice(1)]
      })
    ).toThrow('compressed')
    expect(() => SPHINCSWallet.slhDsaPublicKeyHash([256, ...slhKey.publicKey.slice(1)])).toThrow(
      'only bytes'
    )
    expect(() =>
      SPHINCSWallet.ecdsaChecksigSignature(
        ecdsaSignature!.slice(0, -1),
        [1, 0, 0, 0],
        ecdsaPublicKey
      )
    ).toThrow('SIGHASH_ALL | FORKID')
  })

  it('refuses a digest signer that returns something other than DER', async () => {
    const { spending } = transactionFor(lockingScript)
    await expect(
      template
        .unlock({
          ecdsaPublicKey,
          slhDsaPublicKey: slhKey.publicKey,
          signEcdsaDigest: () => [1, 2, 3],
          signSlhDsa: () => []
        })
        .sign(spending, 0)
    ).rejects.toThrow('DER signature')
  })
})
