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
import { WotsPlusRfc8391 } from '../WotsPlusRfc8391.js'
import { R1C_VERIFY_FLAGS } from '../R1Comb.js'
import { bakeTwoSlots } from '../hybrid-ecdsa-lock.js'
import {
  WOTS_PLUS_PUBLIC_KEY_LENGTH,
  WOTS_PLUS_SIGNATURE_LENGTH,
  wotsPlusAddresses,
  wotsPlusChainEnds,
  wotsPlusKeygen,
  wotsPlusSign,
  wotsPlusVerify
} from '../Rfc8391WotsPlus.js'

// Conformance vectors of the canonical wots-plus-rfc8391 script template,
// copied from script-templates (see test/vectors/wots-plus-rfc8391/SOURCE.md).
const VECTORS = join(__dirname, '../../test/vectors/wots-plus-rfc8391')
const json = (file: string) => JSON.parse(readFileSync(join(VECTORS, file), 'utf8'))
const hex = (bytes: ArrayLike<number>): string => Utils.toHex(Array.from(bytes))

const ecdsaKey = PrivateKey.fromHex('07'.padStart(64, '0'))
const ecdsaPublicKey = ecdsaKey.toPublicKey().encode(true) as number[]
const wotsSeed = Array.from({ length: 32 }, (_, i) => i + 1)
const wotsPubSeed = Array.from({ length: 32 }, (_, i) => 0xa0 ^ i)
const wotsKey = wotsPlusKeygen(wotsSeed, wotsPubSeed)
const wotsPublicKey = wotsKey.publicKey
// Another key: the seeds swapped.
const otherWotsKey = wotsPlusKeygen(wotsPubSeed, wotsSeed)
const template = new WotsPlusRfc8391()
const lockingScript = template.lock(
  Hash.hash160(ecdsaPublicKey),
  WotsPlusRfc8391.wotsPublicKeyHash(wotsPublicKey)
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
  return jest.fn((message: Uint8Array) => wotsPlusSign(message, wotsKey))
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

describe('wots-plus-rfc8391 conformance (SPEC section 8)', () => {
  it('pins the template bytes, hash and lengths', () => {
    expect(WotsPlusRfc8391.templateId).toBe('wots-plus-rfc8391')
    expect(WotsPlusRfc8391.compiledTemplateByteLength).toBe(39567)
    expect(WotsPlusRfc8391.templateSha256).toBe(
      '4abc163a4cbe11f158f7a19abb91b674574b103ecd1be09e379c33099dea1747'
    )
    expect(WotsPlusRfc8391.lockingScriptByteLength).toBe(39619)
    expect(WotsPlusRfc8391.maxUnlockingScriptLength).toBe(2361)
    expect(WOTS_PLUS_PUBLIC_KEY_LENGTH).toBe(104)
    expect(WOTS_PLUS_SIGNATURE_LENGTH).toBe(2144)
    // SPEC 2.3: hash256 of bytes 0..2, 23..29 and 62..end of a filled script.
    const bytes = Array.from(template.lock('11'.repeat(20), '22'.repeat(32)).toBinary())
    const kept = [...bytes.slice(0, 3), ...bytes.slice(23, 30), ...bytes.slice(62)]
    expect(Utils.toHex(Hash.hash256(kept))).toBe(WotsPlusRfc8391.templateHash)
  })

  it('reproduces locking-scripts.json and refuses its invalid lengths', () => {
    const vectors = json('locking-scripts.json')
    for (const c of vectors.cases) {
      const bytes = template.lock(c.ecdsaHash, c.wotsHash).toBinary()
      expect(bytes).toHaveLength(c.lockingScriptLength)
      expect(hex(bytes.slice(0, 62))).toBe(c.lockingScriptHead)
      expect(Utils.toHex(Hash.sha256(bytes))).toBe(c.lockingScriptSha256)
    }
    for (const c of vectors.invalid) {
      expect(() => template.lock(c.ecdsaHash, c.wotsHash)).toThrow()
    }
  })

  it('reproduces the worked example (example.json)', () => {
    const ex = json('example.json')
    const key = PrivateKey.fromHex(ex.input.ecdsaPrivateKey)
    const ecdsaPub = key.toPublicKey().encode(true) as number[]
    expect(Utils.toHex(ecdsaPub)).toBe(ex.ecdsaPublicKey)
    expect(Utils.toHex(Hash.hash160(ecdsaPub))).toBe(ex.ecdsaHash)
    const k = wotsPlusKeygen(ex.input.skSeed, ex.input.pubSeed, {
      index: ex.input.index,
      layer: ex.input.layer,
      tree: BigInt(ex.input.tree)
    })
    expect(Utils.toHex(k.otsAddress)).toBe(ex.wots.otsAddress)
    expect(Utils.toHex(k.ltreeAddress)).toBe(ex.wots.ltreeAddress)
    expect(Utils.toHex(k.publicKey)).toBe(ex.wots.publicKey)
    expect(Utils.toHex(WotsPlusRfc8391.wotsPublicKeyHash(k.publicKey))).toBe(ex.wotsHash)
    const script = template.lock(ex.ecdsaHash, ex.wotsHash)
    expect(script.toHex()).toBe(
      readFileSync(join(VECTORS, 'example-locking-script.hex'), 'utf8').trim()
    )
    expect(WotsPlusRfc8391.toAddress(ex.ecdsaHash, ex.wotsHash)).toBe(ex.address)
  })

  it('reproduces wots-keys.json: keys, signatures and unlocking scripts', () => {
    for (const c of json('wots-keys.json').cases) {
      const { input, expected } = c
      const k = wotsPlusKeygen(input.skSeed, input.pubSeed, {
        index: input.index,
        layer: input.layer,
        tree: BigInt(input.tree)
      })
      expect(Utils.toHex(k.otsAddress)).toBe(expected.otsAddress)
      expect(Utils.toHex(k.ltreeAddress)).toBe(expected.ltreeAddress)
      expect(Utils.toHex(k.publicKey)).toBe(expected.publicKey)
      expect(Utils.toHex(WotsPlusRfc8391.wotsPublicKeyHash(k.publicKey))).toBe(
        expected.publicKeyHash
      )
      const script = template.lock(input.ecdsaPubKeyHash, expected.publicKeyHash)
      expect(Utils.toHex(Hash.sha256(script.toBinary()))).toBe(expected.lockingScriptSha256)
      const digest = WotsPlusRfc8391.wotsMessage(input.ecdsaSig)
      expect(Utils.toHex(digest)).toBe(expected.digest)
      const sig = wotsPlusSign(digest, k)
      expect(Utils.toHex(sig)).toBe(expected.wotsSig)
      expect(wotsPlusVerify(digest, sig, k.publicKey)).toBe(true)
      expect(
        WotsPlusRfc8391.unlockingScript({
          wotsSignature: sig,
          wotsPublicKey: k.publicKey,
          ecdsaSignature: input.ecdsaSig,
          ecdsaPublicKey: input.ecdsaPubKey
        }).toHex()
      ).toBe(expected.unlockingScript)
    }
  })

  it('reproduces the RFC 8391 xmss-reference vectors', () => {
    let count = 0
    for (const file of ['xmss-reference-vectors.json', 'xmss-reference-random-vectors.json']) {
      for (const v of json(`rfc8391/${file}`)) {
        const otsAddress = Utils.toArray(v.otsAddr, 'hex').slice(0, 20)
        const ltreeAddress = Utils.toArray(v.ltreeAddr, 'hex').slice(0, 20)
        const key = { skSeed: v.skSeed, pubSeed: v.pubSeed, otsAddress }
        expect(Utils.toHex(wotsPlusChainEnds(key))).toBe(v.pk)
        expect(Utils.toHex(wotsPlusSign(v.msg, key))).toBe(v.sig)
        const publicKey = [
          ...Utils.toArray(v.pubSeed, 'hex'),
          ...otsAddress,
          ...ltreeAddress,
          ...Utils.toArray(v.leaf, 'hex')
        ]
        expect(wotsPlusVerify(v.msg, v.sig, publicKey)).toBe(true)
        count++
      }
    }
    expect(count).toBe(29)
  })

  it('reproduces spends.json in the script interpreter', () => {
    const cases = json('spends.json').cases
    for (const c of cases) {
      const tx = Transaction.fromHex(c.tx)
      const input = tx.inputs[c.inputIndex]!
      expect(input.sourceTXID).toBe(c.prevout.txid)
      expect(input.sourceOutputIndex).toBe(c.prevout.vout)
      const script = template.lock(c.prevout.ecdsaHash, c.prevout.wotsHash)
      let accepted: boolean
      try {
        accepted = new Spend({
          sourceTXID: input.sourceTXID!,
          sourceOutputIndex: input.sourceOutputIndex,
          sourceSatoshis: c.prevout.satoshis,
          lockingScript: script,
          transactionVersion: tx.version,
          otherInputs: tx.inputs.filter((_, i) => i !== c.inputIndex),
          outputs: tx.outputs,
          unlockingScript: UnlockingScript.fromBinary(input.unlockingScript!.toBinary()),
          inputIndex: c.inputIndex,
          inputSequence: input.sequence ?? 0xffffffff,
          lockTime: tx.lockTime
        }).validate()
      } catch {
        accepted = false
      }
      expect({ name: c.name, accepted }).toEqual({ name: c.name, accepted: c.expect === 'accept' })
    }
    expect(cases).toHaveLength(12)
  })

  it('reproduces addresses.json (BRC-269, type 0x02)', () => {
    const vectors = json('addresses.json')
    expect(vectors.prefix).toBe('0c07')
    expect(vectors.type).toBe('02')
    for (const c of vectors.cases) {
      expect(WotsPlusRfc8391.toAddress(c.ecdsaHash, c.wotsHash)).toBe(c.address)
      const decoded = WotsPlusRfc8391.fromAddress(c.address)
      expect(Utils.toHex(decoded.ecdsaPublicKeyHash)).toBe(c.ecdsaHash)
      expect(Utils.toHex(decoded.wotsPublicKeyHash)).toBe(c.wotsHash)
    }
    for (const c of vectors.invalid) {
      expect(() => WotsPlusRfc8391.fromAddress(c.address)).toThrow()
    }
  })
})

describe('WOTS+', () => {
  it('rejects a changed digest, signature or public key', () => {
    const digest = Hash.sha256([1, 2, 3])
    const signature = wotsPlusSign(digest, wotsKey)
    expect(wotsPlusVerify(digest, signature, wotsPublicKey)).toBe(true)
    const tampered = [...signature]
    tampered[100]! ^= 0xff
    expect(wotsPlusVerify(digest, tampered, wotsPublicKey)).toBe(false)
    expect(wotsPlusVerify([...digest, 0], signature, wotsPublicKey)).toBe(false)
    expect(wotsPlusVerify(digest, signature, otherWotsKey.publicKey)).toBe(false)
    expect(wotsPlusVerify(digest, [...signature, 0], wotsPublicKey)).toBe(false)
    expect(wotsPlusVerify(digest, signature.slice(1), wotsPublicKey)).toBe(false)
  })

  it('refuses seeds, digests and positions of the wrong size', () => {
    expect(() => wotsPlusKeygen(wotsSeed.slice(1), wotsPubSeed)).toThrow('32 bytes')
    expect(() => wotsPlusKeygen(wotsSeed, [...wotsPubSeed, 0])).toThrow('32 bytes')
    expect(() => wotsPlusSign('00', wotsKey)).toThrow('32 bytes')
    expect(() => wotsPlusAddresses({ index: -1 })).toThrow('[0, 2^32)')
    expect(() => wotsPlusAddresses({ layer: 2 ** 32 })).toThrow('[0, 2^32)')
    expect(() => wotsPlusAddresses({ tree: 1n << 64n })).toThrow('64 bits')
  })

  it('uses layer 0, tree 0 and index 0 when no position is given', () => {
    const { wots } = json('example.json')
    const { otsAddress, ltreeAddress } = wotsPlusAddresses()
    expect(Utils.toHex(otsAddress)).toBe(wots.otsAddress)
    expect(Utils.toHex(ltreeAddress)).toBe(wots.ltreeAddress)
  })

  it('makes a different key for another pubSeed or index with the same skSeed', () => {
    const other = wotsPlusKeygen(wotsSeed, wotsSeed)
    expect(other.publicKey.slice(72)).not.toEqual(wotsPublicKey.slice(72))
    const nextLeaf = wotsPlusKeygen(wotsSeed, wotsPubSeed, { index: 1 })
    expect(nextLeaf.publicKey.slice(72)).not.toEqual(wotsPublicKey.slice(72))
  })
})

describe('WotsPlusRfc8391 locking script', () => {
  it('decodes its own commitments and refuses other scripts', () => {
    const decoded = WotsPlusRfc8391.decode(lockingScript)
    expect(decoded.ecdsaPublicKeyHash).toEqual(Hash.hash160(ecdsaPublicKey))
    expect(decoded.wotsPublicKeyHash).toEqual(Hash.sha256(wotsPublicKey))
    expect(WotsPlusRfc8391.isWotsPlusRfc8391(lockingScript)).toBe(true)

    const bytes = Array.from(lockingScript.toBinary())
    bytes[bytes.length - 1]! ^= 1
    expect(WotsPlusRfc8391.isWotsPlusRfc8391(LockingScript.fromBinary(bytes))).toBe(false)
    expect(WotsPlusRfc8391.isWotsPlusRfc8391(new LockingScript([{ op: OP.OP_TRUE }]))).toBe(false)
  })

  it('never bakes a commitment of another width into a slot', () => {
    const lock = {
      name: 'Test',
      base64: '',
      byteLength: 4,
      sha256: '',
      firstSlotOffset: 1,
      secondSlotOffset: 2,
      secondSlotLength: 32
    }
    const bytes = Uint8Array.of(0x76, 0, 0, 0x88)
    const hash = (length: number) => Array.from({ length }, () => 0x11)
    expect(() => bakeTwoSlots(lock, bytes, hash(19), hash(32))).toThrow('must be 20 and 32 bytes')
    expect(() => bakeTwoSlots(lock, bytes, hash(20), hash(20))).toThrow('must be 20 and 32 bytes')
    expect(bakeTwoSlots(lock, bytes, hash(20), hash(32)).toBinary()).toHaveLength(56)
  })

  it('requires a 20-byte ECDSA hash and a 32-byte WOTS+ hash', () => {
    expect(() => template.lock('00'.repeat(19), '00'.repeat(32))).toThrow('20 bytes')
    expect(() => template.lock('00'.repeat(20), '00'.repeat(20))).toThrow('32 bytes')
    expect(() => template.lock('00'.repeat(20), '00'.repeat(33))).toThrow('32 bytes')
  })
})

describe('WotsPlusRfc8391 spend', () => {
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

    // WOTS+ signed SHA-256 of the exact pushed ECDSA signature.
    const signed = Array.from(signWots.mock.calls[0]![0])
    const pushedEcdsa = pushes(unlockingScript)[2]!
    expect(signed).toEqual(Hash.sha256(pushedEcdsa))
    expect(pushedEcdsa.at(-1)).toBe(0x41)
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
          wotsPublicKey: otherWotsKey.publicKey,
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
          signWots: () => wotsPlusSign('00'.repeat(32), wotsKey)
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
      parts[1] = otherWotsKey.publicKey
      parts[0] = wotsPlusSign(Hash.sha256(parts[2]!), otherWotsKey)
      expect(validates(lockingScript, rebuild(parts), source, spending)).toBe(false)
    })

    it('a WOTS+ signature over a different ECDSA signature', async () => {
      const { unlockingScript, source, spending } = await signedSpend()
      const parts = pushes(unlockingScript)
      const otherEcdsa = [...parts[2]!]
      otherEcdsa[10]! ^= 1
      parts[0] = wotsPlusSign(Hash.sha256(otherEcdsa), wotsKey)
      expect(validates(lockingScript, rebuild(parts), source, spending)).toBe(false)
    })

    it('a WOTS+ signature over the raw ECDSA bytes instead of their SHA-256', async () => {
      const { unlockingScript, source, spending } = await signedSpend()
      const parts = pushes(unlockingScript)
      // The first 32 raw bytes of the ECDSA signature, signed as if they were the digest.
      parts[0] = wotsPlusSign(parts[2]!.slice(0, 32), wotsKey)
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
    const preimage = WotsPlusRfc8391.sighashPreimage(spending, 0)
    const digest = Uint8Array.from(Hash.hash256(preimage))
    const n = new Curve().n
    const low = signDigest(ecdsaKey, digest)
    const highDer = new Signature(low.r, n.sub(low.s)).toDER() as number[]
    const ecdsaSignature = WotsPlusRfc8391.ecdsaChecksigSignature(highDer, preimage, ecdsaPublicKey)
    expect(ecdsaSignature).toEqual([...(low.toDER() as number[]), 0x41])
    const unlockingScript = WotsPlusRfc8391.unlockingScript({
      ecdsaSignature,
      ecdsaPublicKey,
      wotsSignature: wotsPlusSign(WotsPlusRfc8391.wotsMessage(ecdsaSignature), wotsKey),
      wotsPublicKey
    })
    expect(validates(lockingScript, unlockingScript, source, spending)).toBe(true)

    const viaTemplate = await template
      .unlock({ ecdsaPrivateKey: ecdsaKey, wotsPublicKey, signWots: wotsSigner() })
      .sign(spending, 0)
    expect(viaTemplate.toHex()).toBe(unlockingScript.toHex())

    expect(() =>
      WotsPlusRfc8391.ecdsaChecksigSignature(
        highDer,
        preimage.map((byte, i) => (i === 10 ? byte ^ 1 : byte)),
        ecdsaPublicKey
      )
    ).toThrow('does not verify')
    for (const scope of [0x01, 0x42, 0x43, 0xc1]) {
      const other = [...preimage.slice(0, -4), scope, 0, 0, 0]
      expect(() => WotsPlusRfc8391.ecdsaChecksigSignature(highDer, other, ecdsaPublicKey)).toThrow(
        'scope must be SIGHASH_ALL | FORKID'
      )
    }
    expect(() =>
      WotsPlusRfc8391.ecdsaChecksigSignature(highDer, [...preimage.slice(0, -1), 1], ecdsaPublicKey)
    ).toThrow('scope must be')
    const { spending: plain } = transactionFor(new LockingScript([{ op: OP.OP_TRUE }]))
    expect(() => WotsPlusRfc8391.sighashPreimage(plain, 0)).toThrow('must be 39619 bytes')
  })

  it('assembles an unlocking script from finished parts', async () => {
    const { unlockingScript } = await signedSpend()
    const [wotsSignature, wotsKeyBytes, ecdsaSignature, ecdsaKeyBytes] = pushes(unlockingScript)
    const rebuilt = WotsPlusRfc8391.unlockingScript({
      wotsSignature: wotsSignature!,
      wotsPublicKey: wotsKeyBytes!,
      ecdsaSignature: ecdsaSignature!,
      ecdsaPublicKey: ecdsaKeyBytes!
    })
    expect(rebuilt.toHex()).toBe(unlockingScript.toHex())
    const wrongScope = [...ecdsaSignature!.slice(0, -1), 0x43]
    expect(() =>
      WotsPlusRfc8391.unlockingScript({
        wotsSignature: wotsPlusSign(Hash.sha256(wrongScope), wotsKey),
        wotsPublicKey: wotsKeyBytes!,
        ecdsaSignature: wrongScope,
        ecdsaPublicKey: ecdsaKeyBytes!
      })
    ).toThrow('sighash byte must be 0x41')
    const altered = [...ecdsaSignature!]
    altered[2]! ^= 1
    expect(altered[altered.length - 1]).toBe(0x41)
    expect(() =>
      WotsPlusRfc8391.unlockingScript({
        wotsSignature: wotsSignature!,
        wotsPublicKey: wotsKeyBytes!,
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

type ArtifactModule = typeof import('../WotsPlusRfc8391.artifact.js')

function walletWithArtifact(overrides: Partial<Record<keyof ArtifactModule, unknown>>): {
  WotsPlusRfc8391: typeof WotsPlusRfc8391
} {
  let loaded: typeof WotsPlusRfc8391 | undefined
  jest.isolateModules(() => {
    jest.doMock('../WotsPlusRfc8391.artifact.js', () => ({
      ...jest.requireActual<ArtifactModule>('../WotsPlusRfc8391.artifact.js'),
      ...overrides
    }))
    loaded =
      jest.requireActual<typeof import('../WotsPlusRfc8391.js')>(
        '../WotsPlusRfc8391.js'
      ).WotsPlusRfc8391
  })
  jest.dontMock('../WotsPlusRfc8391.artifact.js')
  if (loaded === undefined) throw new Error('Failed to load isolated WotsPlusRfc8391 module')
  return { WotsPlusRfc8391: loaded }
}

describe('WotsPlusRfc8391 refusals', () => {
  const actual = jest.requireActual<ArtifactModule>('../WotsPlusRfc8391.artifact.js')
  const hashes = ['11'.repeat(20), '22'.repeat(32)] as const

  it('refuses an artifact with the wrong length, digest or slots', () => {
    const shorter = Utils.toBase64(
      Utils.toArray(actual.WOTS_RFC8391_TEMPLATE_BASE64, 'base64').slice(0, -1)
    )
    const changed = Utils.toArray(actual.WOTS_RFC8391_TEMPLATE_BASE64, 'base64')
    changed[changed.length - 1]! ^= 1
    for (const [overrides, message] of [
      [{ WOTS_RFC8391_TEMPLATE_BASE64: shorter }, 'length mismatch'],
      [{ WOTS_RFC8391_TEMPLATE_BASE64: Utils.toBase64(changed) }, 'checksum mismatch'],
      [{ WOTS_RFC8391_ECDSA_SLOT_OFFSET: 3 }, 'constructor slots are invalid']
    ] as const) {
      const isolated = walletWithArtifact(overrides)
      expect(() => new isolated.WotsPlusRfc8391().lock(...hashes)).toThrow(message)
    }
  })

  it('refuses malformed signatures, keys and bytes', () => {
    const parts = {
      ecdsaSignature: '00'.repeat(8),
      ecdsaPublicKey,
      wotsSignature: '00'.repeat(WOTS_PLUS_SIGNATURE_LENGTH),
      wotsPublicKey
    }
    expect(() => WotsPlusRfc8391.unlockingScript(parts)).toThrow('9 to 73 bytes')
    expect(() =>
      WotsPlusRfc8391.unlockingScript({ ...parts, ecdsaSignature: '00'.repeat(74) })
    ).toThrow('9 to 73 bytes')
    expect(() =>
      WotsPlusRfc8391.unlockingScript({
        ...parts,
        ecdsaSignature: `${'00'.repeat(69)}41`,
        ecdsaPublicKey: [0x04, ...ecdsaPublicKey.slice(1)]
      })
    ).toThrow('compressed secp256k1')
    expect(() =>
      WotsPlusRfc8391.unlockingScript({ ...parts, ecdsaSignature: '00'.repeat(70) })
    ).toThrow('sighash byte must be 0x41')
    expect(() => template.lock([256, ...Array.from({ length: 19 }, () => 0)], hashes[1])).toThrow(
      'only bytes'
    )
    expect(() => wotsPlusVerify([0.5], parts.wotsSignature, wotsPublicKey)).toThrow('only bytes')
    expect(wotsPlusVerify('00'.repeat(32), parts.wotsSignature, wotsPublicKey.slice(1))).toBe(false)
    expect(() => WotsPlusRfc8391.fromAddress('1BoatSLRHtKNngkdXEeobR76b53LETtpyT')).toThrow()

    const preimage = [...Array.from({ length: 100 }, () => 0), 0x41, 0, 0, 0]
    expect(() => WotsPlusRfc8391.ecdsaChecksigSignature('3000', preimage, ecdsaPublicKey)).toThrow(
      'must return a DER signature'
    )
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
