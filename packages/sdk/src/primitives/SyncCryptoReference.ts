import BigNumber from './BigNumber.js'
import Curve from './Curve.js'
import { sign, verify } from './ECDSA.js'
import { AESGCM, AESGCMDecrypt } from './AESGCM.js'
import {
  RIPEMD160,
  SHA1,
  SHA256,
  SHA256HMAC,
  SHA512,
  SHA512HMAC,
  pbkdf2,
  ripemd160,
  sha1,
  sha256,
  sha256hmac,
  sha512,
  sha512hmac
} from './Hash.js'
import PrivateKey from './PrivateKey.js'
import PublicKey from './PublicKey.js'
import Signature from './Signature.js'
import {
  runWithoutSyncCryptoBackend,
  type IncrementalHash,
  type SyncCryptoBackend,
  type SyncHashAlgorithm
} from './SyncCryptoBackend.js'

const curve = new Curve()

const bn = (bytes: Uint8Array): BigNumber => new BigNumber(Array.from(bytes))
const out = (bytes: number[]): Uint8Array => Uint8Array.from(bytes)
const js = <T>(fn: () => T): T => runWithoutSyncCryptoBackend(fn)

function hashObject(algorithm: SyncHashAlgorithm): {
  update: (m: number[]) => unknown
  digest: () => number[]
} {
  switch (algorithm) {
    case 'sha1':
      return new SHA1()
    case 'sha256':
      return new SHA256()
    case 'sha512':
      return new SHA512()
    case 'ripemd160':
      return new RIPEMD160()
  }
}

function incremental(object: {
  update: (m: number[]) => unknown
  digest: () => number[]
}): IncrementalHash {
  return {
    update: data => {
      object.update(Array.from(data))
    },
    digest: () => out(object.digest())
  }
}

function tweakPoint(publicKey: Uint8Array, tweak: Uint8Array): PublicKey {
  const t = bn(tweak)
  if (t.cmp(curve.n) >= 0) throw new Error('tweak out of range')
  const sum = PublicKey.fromDER(Array.from(publicKey)).add(curve.g.mul(t))
  if (sum.isInfinity()) throw new Error('tweak produced the point at infinity')
  return new PublicKey(sum.x, sum.y)
}

function tweakKey(privateKey: Uint8Array, tweak: Uint8Array): BigNumber {
  const t = bn(tweak)
  if (t.cmp(curve.n) >= 0) throw new Error('tweak out of range')
  const sum = bn(privateKey).add(t).mod(curve.n)
  if (sum.isZero()) throw new Error('tweak produced a zero key')
  return sum
}

function brcTweak(privateKey: Uint8Array, publicKey: Uint8Array, invoice: Uint8Array): Uint8Array {
  const shared = PublicKey.fromDER(Array.from(publicKey)).mulCT(bn(privateKey))
  return out(sha256hmac(shared.encode(true) as number[], Array.from(invoice)))
}

/**
 * A backend that runs the SDK's own JavaScript implementations. It exists so that
 * tests (yours and the SDK's) have a backend that is correct by construction, and
 * so the conformance checker can prove that it detects a wrong one.
 * Every method runs with the synchronous registry cleared, so registering this
 * backend does not recurse.
 */
export function createJavaScriptSyncCryptoBackend(): SyncCryptoBackend {
  return {
    name: 'sdk-javascript-reference',
    signDigest: (key, digest) => js(() => out(sign(bn(digest), bn(key), true).toDER() as number[])),
    verifyDigest: (publicKey, digest, signature) =>
      js(() =>
        verify(
          bn(digest),
          Signature.fromDER(Array.from(signature)),
          PublicKey.fromDER(Array.from(publicKey))
        )
      ),
    publicKeyFromPrivate: key =>
      js(() => out(new PrivateKey(Array.from(key)).toPublicKey().encode(false) as number[])),
    multiplyPublicKey: (publicKey, scalar) =>
      js(() =>
        out(PublicKey.fromDER(Array.from(publicKey)).mulCT(bn(scalar)).encode(false) as number[])
      ),
    tweakPrivateKeyAdd: (key, tweak) => js(() => out(tweakKey(key, tweak).toArray('be', 32))),
    tweakPublicKeyAdd: (publicKey, tweak) =>
      js(() => out(tweakPoint(publicKey, tweak).encode(false) as number[])),
    recoverPublicKey: (digest, signature, recoveryId) =>
      js(() =>
        out(
          new Signature(bn(signature.subarray(0, 32)), bn(signature.subarray(32, 64)))
            .RecoverPublicKey(recoveryId, bn(digest))
            .encode(false) as number[]
        )
      ),
    deriveChildPrivateKey: (key, counterparty, invoice) =>
      js(() => {
        const h = bn(brcTweak(key, counterparty, invoice))
        if (h.cmp(curve.n) >= 0) throw new Error('tweak out of range')
        const child = bn(key).add(h).mod(curve.n)
        if (child.isZero()) throw new Error('child key is zero')
        return out(child.toArray('be', 32))
      }),
    deriveChildPublicKey: (privateKey, publicKey, invoice) =>
      js(() => {
        const h = brcTweak(privateKey, publicKey, invoice)
        return out(tweakPoint(publicKey, h).encode(false) as number[])
      }),
    sha1: data => js(() => out(sha1(Array.from(data)))),
    sha256: data => js(() => out(sha256(data))),
    sha512: data => js(() => out(sha512(data))),
    ripemd160: data => js(() => out(ripemd160(Array.from(data)))),
    hmacSha256: (key, data) => js(() => out(sha256hmac(key, data))),
    hmacSha512: (key, data) => js(() => out(sha512hmac(key, data))),
    pbkdf2Sha512: (password, salt, iterations, length) =>
      js(() => out(pbkdf2(Array.from(password), Array.from(salt), iterations, length, 'sha512'))),
    createHash: algorithm => js(() => incremental(hashObject(algorithm))),
    createHmac: (algorithm, key) =>
      js(() => {
        const hmac = algorithm === 'sha256' ? new SHA256HMAC(key) : new SHA512HMAC(key)
        return incremental(
          hmac as unknown as { update: (m: number[]) => unknown; digest: () => number[] }
        )
      }),
    aes256GcmEncrypt: (key, iv, plaintext) =>
      js(() => {
        const { result, authenticationTag } = AESGCM(plaintext, iv, key)
        const sealed = new Uint8Array(result.length + authenticationTag.length)
        sealed.set(result, 0)
        sealed.set(authenticationTag, result.length)
        return sealed
      }),
    aes256GcmDecrypt: (key, iv, sealed) =>
      js(() => {
        const tagStart = sealed.length - 16
        return AESGCMDecrypt(sealed.slice(0, tagStart), iv, sealed.slice(tagStart), key)
      })
  }
}
