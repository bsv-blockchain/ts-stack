import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BigNumber,
  Curve,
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
import { PostQuantumWallet } from '../PostQuantumWallet.js'
import { R1C_VERIFY_FLAGS } from '../R1Comb.js'
import {
  WOTS_PLUS_SIGNATURE_LENGTH,
  wotsPlusPublicKey,
  wotsPlusSign,
  wotsPlusVerify
} from '../WotsPlus.js'

// Reference vectors produced by the Runar compiler and the runar-testing WOTS+
// implementation at the source commit named in PostQuantumWallet.artifact.ts.
const vectors = JSON.parse(
  readFileSync(join(__dirname, '../../test/vectors/post-quantum-wallet.json'), 'utf8')
) as {
  baked: Array<{
    ecdsaPublicKeyHash: string
    wotsPublicKeyHash: string
    byteLength: number
    sha256: string
  }>
  wots: Array<{
    seed: string
    pubSeed: string
    publicKey: string
    message: string
    signature: string
  }>
}

const ecdsaKey = PrivateKey.fromHex('07'.padStart(64, '0'))
const ecdsaPublicKey = ecdsaKey.toPublicKey().encode(true) as number[]
const wotsSeed = Array.from({ length: 32 }, (_, i) => i + 1)
const wotsPubSeed = Array.from({ length: 32 }, (_, i) => 0xa0 ^ i)
const wotsPublicKey = wotsPlusPublicKey(wotsSeed, wotsPubSeed)
const template = new PostQuantumWallet()
const lockingScript = template.lock(
  Hash.hash160(ecdsaPublicKey),
  PostQuantumWallet.wotsPublicKeyHash(wotsPublicKey)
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

function wotsSigner(): jest.Mock<number[], [Uint8Array]> {
  return jest.fn((message: Uint8Array) => wotsPlusSign(message, wotsSeed, wotsPubSeed))
}

async function signedSpend(): Promise<{
  unlockingScript: UnlockingScript
  source: Transaction
  spending: Transaction
}> {
  const { source, spending } = transactionFor(lockingScript)
  const unlockingScript = await template
    .unlock({ ecdsaPrivateKey: ecdsaKey, wotsPublicKey, signWots: wotsSigner() })
    .sign(spending, 0)
  return { unlockingScript, source, spending }
}

/** The four pushes of an unlocking script: wotsSig, wotsPubKey, ecdsaSig, ecdsaPubKey. */
function pushes(unlockingScript: UnlockingScript): number[][] {
  return unlockingScript.chunks.map(chunk => chunk.data ?? [])
}

function rebuild(parts: number[][]): UnlockingScript {
  const script = new UnlockingScript()
  for (const part of parts) script.writeBin(part)
  return script
}

describe('WOTS+', () => {
  it('matches the Runar reference key generation and signatures', () => {
    for (const vector of vectors.wots) {
      expect(Utils.toHex(wotsPlusPublicKey(vector.seed, vector.pubSeed))).toBe(vector.publicKey)
      expect(Utils.toHex(wotsPlusSign(vector.message, vector.seed, vector.pubSeed))).toBe(
        vector.signature
      )
      expect(wotsPlusVerify(vector.message, vector.signature, vector.publicKey)).toBe(true)
    }
  })

  it('rejects a changed message, signature or public key', () => {
    const vector = vectors.wots[1]!
    const signature = Utils.toArray(vector.signature, 'hex')
    const tampered = [...signature]
    tampered[100]! ^= 0xff
    expect(wotsPlusVerify(vector.message, tampered, vector.publicKey)).toBe(false)
    expect(wotsPlusVerify(vector.message + '00', signature, vector.publicKey)).toBe(false)
    expect(wotsPlusVerify(vector.message, signature, vectors.wots[2]!.publicKey)).toBe(false)
    expect(wotsPlusVerify(vector.message, [...signature, 0], vector.publicKey)).toBe(false)
    expect(wotsPlusVerify(vector.message, signature.slice(1), vector.publicKey)).toBe(false)
  })

  it('rejects seeds that are not 32 bytes', () => {
    expect(() => wotsPlusPublicKey(wotsSeed.slice(1), wotsPubSeed)).toThrow('32 bytes')
    expect(() => wotsPlusSign('00', wotsSeed, [...wotsPubSeed, 0])).toThrow('32 bytes')
  })
})

describe('PostQuantumWallet locking script', () => {
  it('equals the Runar compiler output for baked constructor arguments', () => {
    for (const vector of vectors.baked) {
      const bytes = template.lock(vector.ecdsaPublicKeyHash, vector.wotsPublicKeyHash).toBinary()
      expect(bytes).toHaveLength(vector.byteLength)
      expect(Utils.toHex(Hash.sha256(bytes))).toBe(vector.sha256)
    }
    expect(PostQuantumWallet.lockingScriptByteLength).toBe(19636)
  })

  it('decodes its own commitments and refuses other scripts', () => {
    const decoded = PostQuantumWallet.decode(lockingScript)
    expect(decoded.ecdsaPublicKeyHash).toEqual(Hash.hash160(ecdsaPublicKey))
    expect(decoded.wotsPublicKeyHash).toEqual(Hash.hash160(wotsPublicKey))
    expect(PostQuantumWallet.isPostQuantumWallet(lockingScript)).toBe(true)

    const bytes = Array.from(lockingScript.toBinary())
    bytes[bytes.length - 1]! ^= 1
    expect(PostQuantumWallet.isPostQuantumWallet(LockingScript.fromBinary(bytes))).toBe(false)
    expect(PostQuantumWallet.isPostQuantumWallet(new LockingScript([{ op: OP.OP_TRUE }]))).toBe(
      false
    )
  })

  it('requires 20-byte commitments', () => {
    expect(() => template.lock('00'.repeat(19), '00'.repeat(20))).toThrow('20 bytes')
    expect(() => template.lock('00'.repeat(20), '00'.repeat(21))).toThrow('20 bytes')
  })
})

describe('PostQuantumWallet spend', () => {
  it('produces a hybrid ECDSA + WOTS+ spend that the interpreter accepts', async () => {
    const { unlockingScript, source, spending } = await signedSpend()
    expect(validates(lockingScript, unlockingScript, source, spending)).toBe(true)
    expect(unlockingScript.toBinary().length).toBeLessThanOrEqual(
      await template
        .unlock({ ecdsaPrivateKey: ecdsaKey, wotsPublicKey, signWots: wotsSigner() })
        .estimateLength()
    )
  })

  it('passes the strict flags that the Vault checks before signAction', async () => {
    const { unlockingScript, source, spending } = await signedSpend()
    expect(validates(lockingScript, unlockingScript, source, spending, [...R1C_VERIFY_FLAGS])).toBe(
      true
    )
  })

  it('accepts an external digest signer and normalizes a high-S signature', async () => {
    const { source, spending } = transactionFor(lockingScript)
    const n = new Curve().n
    const signWots = wotsSigner()
    const signEcdsaDigest = jest.fn((digest: Uint8Array) => {
      const low = signDigest(ecdsaKey, digest)
      return new Signature(low.r, n.sub(low.s)).toDER() as number[]
    })
    const unlockingScript = await template
      .unlock({ ecdsaPublicKey, signEcdsaDigest, wotsPublicKey, signWots })
      .sign(spending, 0)
    expect(validates(lockingScript, unlockingScript, source, spending)).toBe(true)

    // The pushed ECDSA signature is the exact message that WOTS+ signed.
    const signed = Array.from(signWots.mock.calls[0]![0])
    expect(pushes(unlockingScript)[2]).toEqual(signed)
    expect(signed[signed.length - 1]).toBe(0x41)
  })

  it('refuses a digest signer whose signature does not verify', async () => {
    const { spending } = transactionFor(lockingScript)
    const signWots = wotsSigner()
    const other = PrivateKey.fromHex('08'.padStart(64, '0'))
    await expect(
      template
        .unlock({
          ecdsaPublicKey,
          signEcdsaDigest: digest => signDigest(other, digest).toDER() as number[],
          wotsPublicKey,
          signWots
        })
        .sign(spending, 0)
    ).rejects.toThrow('does not verify')
    expect(signWots).not.toHaveBeenCalled()
  })

  it('signs with WOTS+ once per unlocker and refuses a second transaction', async () => {
    const signWots = wotsSigner()
    const unlocker = template.unlock({ ecdsaPrivateKey: ecdsaKey, wotsPublicKey, signWots })
    const { spending } = transactionFor(lockingScript)
    const first = await unlocker.sign(spending, 0)
    const again = await unlocker.sign(spending, 0)
    expect(again.toHex()).toBe(first.toHex())
    expect(signWots).toHaveBeenCalledTimes(1)

    const { spending: other } = transactionFor(lockingScript, 800)
    await expect(unlocker.sign(other, 0)).rejects.toThrow('already bound')
    expect(signWots).toHaveBeenCalledTimes(1)
  })

  it('lets an unlocker try again when the ECDSA step fails before WOTS+ runs', async () => {
    const signWots = wotsSigner()
    let fail = true
    const unlocker = template.unlock({
      ecdsaPublicKey,
      signEcdsaDigest: digest => {
        if (fail) throw new Error('card removed')
        return signDigest(ecdsaKey, digest).toDER() as number[]
      },
      wotsPublicKey,
      signWots
    })
    const { source, spending } = transactionFor(lockingScript)
    await expect(unlocker.sign(spending, 0)).rejects.toThrow('card removed')
    fail = false
    const unlockingScript = await unlocker.sign(spending, 0)
    expect(validates(lockingScript, unlockingScript, source, spending)).toBe(true)
    expect(signWots).toHaveBeenCalledTimes(1)
  })

  it('keeps the binding when the WOTS+ signer fails', async () => {
    const unlocker = template.unlock({
      ecdsaPrivateKey: ecdsaKey,
      wotsPublicKey,
      signWots: () => {
        throw new Error('device error')
      }
    })
    const { spending } = transactionFor(lockingScript)
    await expect(unlocker.sign(spending, 0)).rejects.toThrow('device error')
    const { spending: other } = transactionFor(lockingScript, 800)
    await expect(unlocker.sign(other, 0)).rejects.toThrow('already bound')
  })

  it('refuses keys that do not match the commitments before signing', async () => {
    const { spending } = transactionFor(lockingScript)
    const signWots = wotsSigner()
    await expect(
      template
        .unlock({
          ecdsaPrivateKey: PrivateKey.fromHex('08'.padStart(64, '0')),
          wotsPublicKey,
          signWots
        })
        .sign(spending, 0)
    ).rejects.toThrow('ECDSA public key does not match')
    await expect(
      template
        .unlock({
          ecdsaPrivateKey: ecdsaKey,
          wotsPublicKey: wotsPlusPublicKey(wotsPubSeed, wotsSeed),
          signWots
        })
        .sign(spending, 0)
    ).rejects.toThrow('WOTS+ public key does not match')
    expect(signWots).not.toHaveBeenCalled()
  })

  it('refuses a WOTS+ signer that returns a signature over other bytes', async () => {
    const { spending } = transactionFor(lockingScript)
    await expect(
      template
        .unlock({
          ecdsaPrivateKey: ecdsaKey,
          wotsPublicKey,
          signWots: () => wotsPlusSign('00', wotsSeed, wotsPubSeed)
        })
        .sign(spending, 0)
    ).rejects.toThrow('WOTS+ signature does not verify')
  })

  describe('interpreter rejects', () => {
    it('a tampered WOTS+ signature', async () => {
      const { unlockingScript, source, spending } = await signedSpend()
      const parts = pushes(unlockingScript)
      parts[0]![100]! ^= 0xff
      expect(validates(lockingScript, rebuild(parts), source, spending)).toBe(false)
    })

    it('a WOTS+ signature with extra bytes', async () => {
      const { unlockingScript, source, spending } = await signedSpend()
      const parts = pushes(unlockingScript)
      parts[0] = [...parts[0]!, 0]
      expect(parts[0]).toHaveLength(WOTS_PLUS_SIGNATURE_LENGTH + 1)
      expect(validates(lockingScript, rebuild(parts), source, spending)).toBe(false)
    })

    it('a different ECDSA public key', async () => {
      const { unlockingScript, source, spending } = await signedSpend()
      const parts = pushes(unlockingScript)
      parts[3] = PrivateKey.fromHex('08'.padStart(64, '0')).toPublicKey().encode(true) as number[]
      expect(validates(lockingScript, rebuild(parts), source, spending)).toBe(false)
    })

    it('a different WOTS+ key that signed the same ECDSA signature', async () => {
      const { unlockingScript, source, spending } = await signedSpend()
      const parts = pushes(unlockingScript)
      parts[1] = wotsPlusPublicKey(wotsPubSeed, wotsSeed)
      parts[0] = wotsPlusSign(parts[2]!, wotsPubSeed, wotsSeed)
      expect(validates(lockingScript, rebuild(parts), source, spending)).toBe(false)
    })

    it('a WOTS+ signature over a different ECDSA signature', async () => {
      const { unlockingScript, source, spending } = await signedSpend()
      const parts = pushes(unlockingScript)
      const otherEcdsa = [...parts[2]!]
      otherEcdsa[10]! ^= 1
      parts[0] = wotsPlusSign(otherEcdsa, wotsSeed, wotsPubSeed)
      expect(validates(lockingScript, rebuild(parts), source, spending)).toBe(false)
    })

    it('a valid unlocking script moved to a different transaction', async () => {
      const { unlockingScript, source } = await signedSpend()
      const { spending: other } = transactionFor(lockingScript, 800)
      expect(validates(lockingScript, unlockingScript, source, other)).toBe(false)
    })
  })

  it('builds the same spend one step at a time from the preimage', async () => {
    const { source, spending } = transactionFor(lockingScript)
    const preimage = PostQuantumWallet.sighashPreimage(spending, 0)
    const digest = Uint8Array.from(Hash.hash256(preimage))
    const n = new Curve().n
    const low = signDigest(ecdsaKey, digest)
    const highDer = new Signature(low.r, n.sub(low.s)).toDER() as number[]
    const ecdsaSignature = PostQuantumWallet.ecdsaChecksigSignature(
      highDer,
      preimage,
      ecdsaPublicKey
    )
    expect(ecdsaSignature).toEqual([...(low.toDER() as number[]), 0x41])
    const unlockingScript = PostQuantumWallet.unlockingScript({
      ecdsaSignature,
      ecdsaPublicKey,
      wotsSignature: wotsPlusSign(ecdsaSignature, wotsSeed, wotsPubSeed),
      wotsPublicKey
    })
    expect(validates(lockingScript, unlockingScript, source, spending)).toBe(true)

    const viaTemplate = await template
      .unlock({ ecdsaPrivateKey: ecdsaKey, wotsPublicKey, signWots: wotsSigner() })
      .sign(spending, 0)
    expect(viaTemplate.toHex()).toBe(unlockingScript.toHex())

    expect(() =>
      PostQuantumWallet.ecdsaChecksigSignature(
        highDer,
        preimage.map((byte, i) => (i === 10 ? byte ^ 1 : byte)),
        ecdsaPublicKey
      )
    ).toThrow('does not verify')
    for (const scope of [0x01, 0x42, 0x43, 0xc1]) {
      const other = [...preimage.slice(0, -4), scope, 0, 0, 0]
      expect(() =>
        PostQuantumWallet.ecdsaChecksigSignature(highDer, other, ecdsaPublicKey)
      ).toThrow('scope must be SIGHASH_ALL | FORKID')
    }
    expect(() =>
      PostQuantumWallet.ecdsaChecksigSignature(
        highDer,
        [...preimage.slice(0, -1), 1],
        ecdsaPublicKey
      )
    ).toThrow('scope must be')
    const { spending: plain } = transactionFor(new LockingScript([{ op: OP.OP_TRUE }]))
    expect(() => PostQuantumWallet.sighashPreimage(plain, 0)).toThrow('must be 19636 bytes')
  })

  it('assembles an unlocking script from finished parts', async () => {
    const { unlockingScript } = await signedSpend()
    const [wotsSignature, wotsKey, ecdsaSignature, ecdsaKeyBytes] = pushes(unlockingScript)
    const rebuilt = PostQuantumWallet.unlockingScript({
      wotsSignature: wotsSignature!,
      wotsPublicKey: wotsKey!,
      ecdsaSignature: ecdsaSignature!,
      ecdsaPublicKey: ecdsaKeyBytes!
    })
    expect(rebuilt.toHex()).toBe(unlockingScript.toHex())
    const wrongScope = [...ecdsaSignature!.slice(0, -1), 0x43]
    expect(() =>
      PostQuantumWallet.unlockingScript({
        wotsSignature: wotsPlusSign(wrongScope, wotsSeed, wotsPubSeed),
        wotsPublicKey: wotsKey!,
        ecdsaSignature: wrongScope,
        ecdsaPublicKey: ecdsaKeyBytes!
      })
    ).toThrow('sighash byte must be 0x41')
    const altered = [...ecdsaSignature!]
    altered[2]! ^= 1
    expect(altered[altered.length - 1]).toBe(0x41)
    expect(() =>
      PostQuantumWallet.unlockingScript({
        wotsSignature: wotsSignature!,
        wotsPublicKey: wotsKey!,
        ecdsaSignature: altered,
        ecdsaPublicKey: ecdsaKeyBytes!
      })
    ).toThrow('does not verify')
  })

  it('gives a deterministic digest signer and the private key the same WOTS+ message', async () => {
    const { spending } = transactionFor(lockingScript)
    const fromKey = wotsSigner()
    const fromDigest = wotsSigner()
    await template
      .unlock({ ecdsaPrivateKey: ecdsaKey, wotsPublicKey, signWots: fromKey })
      .sign(spending, 0)
    await template
      .unlock({
        ecdsaPublicKey,
        signEcdsaDigest: digest => signDigest(ecdsaKey, digest).toDER() as number[],
        wotsPublicKey,
        signWots: fromDigest
      })
      .sign(spending, 0)
    expect(fromKey).toHaveBeenCalledTimes(1)
    expect(fromDigest).toHaveBeenCalledTimes(1)
    expect(Array.from(fromDigest.mock.calls[0]![0] as Uint8Array)).toEqual(
      Array.from(fromKey.mock.calls[0]![0] as Uint8Array)
    )
  })
})

type ArtifactModule = typeof import('../PostQuantumWallet.artifact.js')

function walletWithArtifact(overrides: Partial<Record<keyof ArtifactModule, unknown>>): {
  PostQuantumWallet: typeof PostQuantumWallet
} {
  let loaded: typeof PostQuantumWallet | undefined
  jest.isolateModules(() => {
    jest.doMock('../PostQuantumWallet.artifact.js', () => ({
      ...jest.requireActual<ArtifactModule>('../PostQuantumWallet.artifact.js'),
      ...overrides
    }))
    loaded =
      jest.requireActual<typeof import('../PostQuantumWallet.js')>(
        '../PostQuantumWallet.js'
      ).PostQuantumWallet
  })
  jest.dontMock('../PostQuantumWallet.artifact.js')
  if (loaded === undefined) throw new Error('Failed to load isolated PostQuantumWallet module')
  return { PostQuantumWallet: loaded }
}

describe('PostQuantumWallet refusals', () => {
  const actual = jest.requireActual<ArtifactModule>('../PostQuantumWallet.artifact.js')
  const hashes = ['11'.repeat(20), '22'.repeat(20)] as const

  it('refuses an artifact with the wrong length, digest or slots', () => {
    const shorter = Utils.toBase64(
      Utils.toArray(actual.PQ_WALLET_TEMPLATE_BASE64, 'base64').slice(0, -1)
    )
    const changed = Utils.toArray(actual.PQ_WALLET_TEMPLATE_BASE64, 'base64')
    changed[changed.length - 1]! ^= 1
    for (const [overrides, message] of [
      [{ PQ_WALLET_TEMPLATE_BASE64: shorter }, 'length mismatch'],
      [{ PQ_WALLET_TEMPLATE_BASE64: Utils.toBase64(changed) }, 'checksum mismatch'],
      [{ PQ_WALLET_ECDSA_SLOT_OFFSET: 3 }, 'constructor slots are invalid']
    ] as const) {
      const isolated = walletWithArtifact(overrides)
      expect(() => new isolated.PostQuantumWallet().lock(...hashes)).toThrow(message)
    }
  })

  it('refuses malformed signatures, keys and bytes', () => {
    const parts = {
      ecdsaSignature: '00'.repeat(8),
      ecdsaPublicKey,
      wotsSignature: '00'.repeat(WOTS_PLUS_SIGNATURE_LENGTH),
      wotsPublicKey
    }
    expect(() => PostQuantumWallet.unlockingScript(parts)).toThrow('9 to 73 bytes')
    expect(() =>
      PostQuantumWallet.unlockingScript({ ...parts, ecdsaSignature: '00'.repeat(74) })
    ).toThrow('9 to 73 bytes')
    expect(() =>
      PostQuantumWallet.unlockingScript({
        ...parts,
        ecdsaSignature: `${'00'.repeat(69)}41`,
        ecdsaPublicKey: [0x04, ...ecdsaPublicKey.slice(1)]
      })
    ).toThrow('compressed secp256k1')
    expect(() =>
      PostQuantumWallet.unlockingScript({ ...parts, ecdsaSignature: '00'.repeat(70) })
    ).toThrow('sighash byte must be 0x41')
    expect(() => template.lock([256, ...Array.from({ length: 19 }, () => 0)], hashes[1])).toThrow(
      'only bytes'
    )
    expect(() => wotsPlusVerify([0.5], parts.wotsSignature, wotsPublicKey)).toThrow('only bytes')
    expect(wotsPlusVerify('00', parts.wotsSignature, wotsPublicKey.slice(1))).toBe(false)

    const preimage = [...Array.from({ length: 100 }, () => 0), 0x41, 0, 0, 0]
    expect(() =>
      PostQuantumWallet.ecdsaChecksigSignature('3000', preimage, ecdsaPublicKey)
    ).toThrow('must return a DER signature')
  })

  it('refuses a digest signer that returns something other than DER', async () => {
    const { spending } = transactionFor(lockingScript)
    const signWots = wotsSigner()
    await expect(
      template
        .unlock({ ecdsaPublicKey, signEcdsaDigest: () => '00'.repeat(64), wotsPublicKey, signWots })
        .sign(spending, 0)
    ).rejects.toThrow('must return a DER signature')
    expect(signWots).not.toHaveBeenCalled()
  })
})
