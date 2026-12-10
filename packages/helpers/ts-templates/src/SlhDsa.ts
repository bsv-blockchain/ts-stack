/**
 * SLH-DSA-SHA2 (FIPS 205) key generation, signing and verification with the
 * internal interface (slh_sign_internal / slh_verify_internal): the message is
 * signed as given, with no 0x00 || len(ctx) || ctx prefix. This is the
 * interface that the Runar `verifySLHDSA_SHA2_*` builtins check on chain.
 *
 * Ported from the MIT-licensed Runar reference implementation
 * (packages/runar-testing/src/crypto/slh-dsa.ts, commit
 * f906b348a244c953f98212ce98e3515813afa278). The only changes are SHA-256 and
 * HMAC-SHA-256 from @bsv/sdk in place of node:crypto, a required key seed, only
 * the SLH-DSA-SHA2-128s parameter set (the other five sets are removed), and the
 * removal of a debug helper. Signing uses opt_rand = PK.seed, the
 * deterministic variant of FIPS 205.
 */

import { sha256 as sha256Bytes, sha256hmac } from '@bsv/sdk/primitives/Hash'

// ---------------------------------------------------------------------------
// Parameter set (FIPS 205 Table 1). Only SLH-DSA-SHA2-128s is kept: it is the
// set the Runar SPHINCSWallet contract verifies, and a FIPS 205 set that
// Bitcoin Script can express with SHA-256 alone.
// ---------------------------------------------------------------------------

export interface SLHParams {
  name: string
  n: number // Security parameter (hash output bytes): 16, 24, or 32
  h: number // Total tree height
  d: number // Number of hypertree layers
  hp: number // Height of each subtree: h/d
  a: number // FORS tree height
  k: number // Number of FORS trees
  w: number // Winternitz parameter (always 16)
  len: number // WOTS+ chain count
}

function wotsLen(n: number, w: number): number {
  const len1 = Math.ceil((8 * n) / Math.log2(w))
  const len2 = Math.floor(Math.log2(len1 * (w - 1)) / Math.log2(w)) + 1
  return len1 + len2
}

export const SLH_SHA2_128s: SLHParams = {
  name: 'SLH-DSA-SHA2-128s',
  n: 16,
  h: 63,
  d: 7,
  hp: 9,
  a: 12,
  k: 14,
  w: 16,
  len: wotsLen(16, 16)
}

// ---------------------------------------------------------------------------
// ADRS (Address) — 32-byte domain separator (FIPS 205 Section 4.2)
// ---------------------------------------------------------------------------

const ADRS_SIZE = 32

// Address types
const ADRS_WOTS_HASH = 0
const ADRS_WOTS_PK = 1
const ADRS_TREE = 2
const ADRS_FORS_TREE = 3
const ADRS_FORS_ROOTS = 4
const ADRS_WOTS_PRF = 5
const ADRS_FORS_PRF = 6

function newADRS(): Uint8Array {
  return new Uint8Array(ADRS_SIZE)
}

function setLayerAddress(adrs: Uint8Array, layer: number): void {
  adrs[0] = (layer >> 24) & 0xff
  adrs[1] = (layer >> 16) & 0xff
  adrs[2] = (layer >> 8) & 0xff
  adrs[3] = layer & 0xff
}

function setTreeAddress(adrs: Uint8Array, tree: bigint): void {
  // Bytes 4-15 (12 bytes for tree address)
  for (let i = 0; i < 12; i++) {
    adrs[4 + 11 - i] = Number((tree >> BigInt(8 * i)) & 0xffn)
  }
}

function setType(adrs: Uint8Array, type: number): void {
  // Byte 16-19: type (big-endian u32), also zeroes bytes 20-31
  adrs[16] = (type >> 24) & 0xff
  adrs[17] = (type >> 16) & 0xff
  adrs[18] = (type >> 8) & 0xff
  adrs[19] = type & 0xff
  for (let i = 20; i < 32; i++) adrs[i] = 0
}

function setKeyPairAddress(adrs: Uint8Array, kp: number): void {
  adrs[20] = (kp >> 24) & 0xff
  adrs[21] = (kp >> 16) & 0xff
  adrs[22] = (kp >> 8) & 0xff
  adrs[23] = kp & 0xff
}

function setChainAddress(adrs: Uint8Array, chain: number): void {
  adrs[24] = (chain >> 24) & 0xff
  adrs[25] = (chain >> 16) & 0xff
  adrs[26] = (chain >> 8) & 0xff
  adrs[27] = chain & 0xff
}

function setHashAddress(adrs: Uint8Array, hash: number): void {
  adrs[28] = (hash >> 24) & 0xff
  adrs[29] = (hash >> 16) & 0xff
  adrs[30] = (hash >> 8) & 0xff
  adrs[31] = hash & 0xff
}

function setTreeHeight(adrs: Uint8Array, height: number): void {
  // Uses same bytes as chain address (24-27)
  setChainAddress(adrs, height)
}

function setTreeIndex(adrs: Uint8Array, index: number): void {
  // Uses same bytes as hash address (28-31)
  setHashAddress(adrs, index)
}

/** Compressed ADRS for SHA2 (22 bytes): drop bytes 3..6 */
function compressADRS(adrs: Uint8Array): Uint8Array {
  const c = new Uint8Array(22)
  c[0] = adrs[3]! // layer (1 byte)
  // tree address bytes 8-15 (8 bytes)
  c.set(adrs.subarray(8, 16), 1)
  // type (1 byte)
  c[9] = adrs[19]!
  // bytes 20-31 (12 bytes)
  c.set(adrs.subarray(20, 32), 10)
  return c
}

// ---------------------------------------------------------------------------
// Hash functions (FIPS 205 Section 11.1 — SHA2 instantiation)
// ---------------------------------------------------------------------------

function sha256(data: Uint8Array): Uint8Array {
  return Uint8Array.from(sha256Bytes(data))
}

function concat(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((s, a) => s + a.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const a of arrays) {
    result.set(a, offset)
    offset += a.length
  }
  return result
}

function trunc(data: Uint8Array, n: number): Uint8Array {
  return data.slice(0, n)
}

function toByte(value: number, n: number): Uint8Array {
  const b = new Uint8Array(n)
  for (let i = n - 1; i >= 0 && value > 0; i--) {
    b[i] = value & 0xff
    value >>= 8
  }
  return b
}

/** Tweakable hash: T_l(PK.seed, ADRS, M) = trunc_n(SHA-256(PK.seed || pad || ADRSc || M)) */
function T(pkSeed: Uint8Array, adrs: Uint8Array, msg: Uint8Array, n: number): Uint8Array {
  const adrsC = compressADRS(adrs)
  const pad = new Uint8Array(64 - n) // zero padding to fill SHA-256 block
  const input = concat(pkSeed, pad, adrsC, msg)
  return trunc(sha256(input), n)
}

/** PRF: PRF(PK.seed, SK.seed, ADRS) = trunc_n(SHA-256(PK.seed || pad || ADRSc || SK.seed)) */
function PRF(pkSeed: Uint8Array, skSeed: Uint8Array, adrs: Uint8Array, n: number): Uint8Array {
  return T(pkSeed, adrs, skSeed, n)
}

/**
 * PRFmsg: for randomized message hashing.
 *
 * FIPS 205 Section 11.2.1: PRF_msg(SK.prf, opt_rand, M) =
 *   Trunc_n(HMAC-SHA-256(SK.prf, opt_rand || M))
 * This is an HMAC keyed by SK.prf — NOT a plain padded SHA-256 over the
 * concatenation. See issue #137.
 */
function PRFmsg(skPrf: Uint8Array, optRand: Uint8Array, msg: Uint8Array, n: number): Uint8Array {
  return trunc(Uint8Array.from(sha256hmac(skPrf, concat(optRand, msg))), n)
}

/**
 * Hmsg: hash message to get FORS + tree indices (MGF1-SHA-256).
 *
 * FIPS 205 Section 11.2.1: H_msg(R, PK.seed, PK.root, M) =
 *   MGF1-SHA-256(R || PK.seed || SHA-256(R || PK.seed || PK.root || M), m)
 * The `R || PK.seed` prefix on the MGF1 seed is mandatory — it mitigates
 * multi-target long-message second-preimage attacks. See issue #137.
 */
function Hmsg(
  R: Uint8Array,
  pkSeed: Uint8Array,
  pkRoot: Uint8Array,
  msg: Uint8Array,
  outLen: number
): Uint8Array {
  const inner = sha256(concat(R, pkSeed, pkRoot, msg))
  const seed = concat(R, pkSeed, inner)
  const result = new Uint8Array(outLen)
  let offset = 0
  let counter = 0
  while (offset < outLen) {
    const block = sha256(concat(seed, toByte(counter, 4)))
    const copyLen = Math.min(32, outLen - offset)
    result.set(block.subarray(0, copyLen), offset)
    offset += copyLen
    counter++
  }
  return result
}

// ---------------------------------------------------------------------------
// WOTS+ (FIPS 205 Section 5)
// ---------------------------------------------------------------------------

function wotsChain(
  x: Uint8Array,
  start: number,
  steps: number,
  pkSeed: Uint8Array,
  adrs: Uint8Array,
  n: number
): Uint8Array {
  let tmp = x
  for (let j = start; j < start + steps; j++) {
    setHashAddress(adrs, j)
    tmp = T(pkSeed, adrs, tmp, n)
  }
  return tmp
}

function wotsLen1(n: number, w: number): number {
  return Math.ceil((8 * n) / Math.log2(w))
}

function wotsLen2(n: number, w: number): number {
  const l1 = wotsLen1(n, w)
  return Math.floor(Math.log2(l1 * (w - 1)) / Math.log2(w)) + 1
}

function baseW(msg: Uint8Array, w: number, outLen: number): number[] {
  const logW = Math.log2(w)
  const bits: number[] = []
  for (const byte of msg) {
    for (let j = 8 - logW; j >= 0; j -= logW) {
      bits.push((byte >> j) & (w - 1))
    }
  }
  return bits.slice(0, outLen)
}

function wotsPkFromSig(
  sig: Uint8Array,
  msg: Uint8Array,
  pkSeed: Uint8Array,
  adrs: Uint8Array,
  params: SLHParams
): Uint8Array {
  const { n, w, len } = params
  const l1 = wotsLen1(n, w)
  const l2 = wotsLen2(n, w)

  const msgDigits = baseW(msg, w, l1)

  // Compute checksum
  let csum = 0
  for (const d of msgDigits) csum += w - 1 - d
  // Encode checksum in base-w
  const csumBytes = toByte(
    csum << (8 - ((l2 * Math.log2(w)) % 8)),
    Math.ceil((l2 * Math.log2(w)) / 8)
  )
  const csumDigits = baseW(csumBytes, w, l2)

  const allDigits = [...msgDigits, ...csumDigits]

  const kpAddr = getKeyPairAddress(adrs)
  const tmpAdrs = new Uint8Array(adrs)
  setType(tmpAdrs, ADRS_WOTS_HASH) // Note: setType zeros bytes 20-31
  setKeyPairAddress(tmpAdrs, kpAddr) // Restore keypair address

  const parts: Uint8Array[] = []
  for (let i = 0; i < len; i++) {
    setChainAddress(tmpAdrs, i)
    const sigI = sig.slice(i * n, (i + 1) * n)
    parts.push(wotsChain(sigI, allDigits[i]!, w - 1 - allDigits[i]!, pkSeed, tmpAdrs, n))
  }

  // Compress: T_len(PK.seed, ADRS_pk, pk_0 || pk_1 || ... || pk_{len-1})
  // FIPS 205 Algorithm 8 lines 8-11: setTypeAndClear(WOTS_PK) zeroes bytes
  // 20-31, so the key pair address MUST be restored afterwards. See #137.
  const pkAdrs = new Uint8Array(adrs)
  setType(pkAdrs, ADRS_WOTS_PK)
  setKeyPairAddress(pkAdrs, getKeyPairAddress(adrs))
  return T(pkSeed, pkAdrs, concat(...parts), n)
}

function wotsSign(
  msg: Uint8Array,
  skSeed: Uint8Array,
  pkSeed: Uint8Array,
  adrs: Uint8Array,
  params: SLHParams
): Uint8Array {
  const { n, w, len } = params
  const l1 = wotsLen1(n, w)
  const l2 = wotsLen2(n, w)

  const msgDigits = baseW(msg, w, l1)
  let csum = 0
  for (const d of msgDigits) csum += w - 1 - d
  const csumBytes = toByte(
    csum << (8 - ((l2 * Math.log2(w)) % 8)),
    Math.ceil((l2 * Math.log2(w)) / 8)
  )
  const csumDigits = baseW(csumBytes, w, l2)
  const allDigits = [...msgDigits, ...csumDigits]

  const sigParts: Uint8Array[] = []
  for (let i = 0; i < len; i++) {
    const skAdrs = new Uint8Array(adrs)
    setType(skAdrs, ADRS_WOTS_PRF)
    setKeyPairAddress(skAdrs, getKeyPairAddress(adrs))
    setChainAddress(skAdrs, i)
    setHashAddress(skAdrs, 0)
    const sk = PRF(pkSeed, skSeed, skAdrs, n)

    const chainAdrs = new Uint8Array(adrs)
    setType(chainAdrs, ADRS_WOTS_HASH)
    setKeyPairAddress(chainAdrs, getKeyPairAddress(adrs))
    setChainAddress(chainAdrs, i)
    sigParts.push(wotsChain(sk, 0, allDigits[i]!, pkSeed, chainAdrs, n))
  }
  return concat(...sigParts)
}

function getKeyPairAddress(adrs: Uint8Array): number {
  return (adrs[20]! << 24) | (adrs[21]! << 16) | (adrs[22]! << 8) | adrs[23]!
}

// ---------------------------------------------------------------------------
// XMSS (FIPS 205 Section 6) — Merkle tree with WOTS+ leaves
// ---------------------------------------------------------------------------

function xmssNode(
  skSeed: Uint8Array,
  pkSeed: Uint8Array,
  idx: number,
  height: number,
  adrs: Uint8Array,
  params: SLHParams
): Uint8Array {
  const { n } = params

  if (height === 0) {
    // Leaf: WOTS+ public key
    const leafAdrs = new Uint8Array(adrs)
    setType(leafAdrs, ADRS_WOTS_HASH)
    setKeyPairAddress(leafAdrs, idx)
    return wotsPk(skSeed, pkSeed, leafAdrs, params)
  }

  const left = xmssNode(skSeed, pkSeed, 2 * idx, height - 1, adrs, params)
  const right = xmssNode(skSeed, pkSeed, 2 * idx + 1, height - 1, adrs, params)

  const nodeAdrs = new Uint8Array(adrs)
  setType(nodeAdrs, ADRS_TREE)
  setTreeHeight(nodeAdrs, height)
  setTreeIndex(nodeAdrs, idx)
  return T(pkSeed, nodeAdrs, concat(left, right), n)
}

function wotsPk(
  skSeed: Uint8Array,
  pkSeed: Uint8Array,
  adrs: Uint8Array,
  params: SLHParams
): Uint8Array {
  const { n, w, len } = params
  const parts: Uint8Array[] = []

  for (let i = 0; i < len; i++) {
    const skAdrs = new Uint8Array(adrs)
    setType(skAdrs, ADRS_WOTS_PRF)
    setKeyPairAddress(skAdrs, getKeyPairAddress(adrs))
    setChainAddress(skAdrs, i)
    setHashAddress(skAdrs, 0)
    const sk = PRF(pkSeed, skSeed, skAdrs, n)

    const chainAdrs = new Uint8Array(adrs)
    setType(chainAdrs, ADRS_WOTS_HASH)
    setKeyPairAddress(chainAdrs, getKeyPairAddress(adrs))
    setChainAddress(chainAdrs, i)
    parts.push(wotsChain(sk, 0, w - 1, pkSeed, chainAdrs, n))
  }

  // FIPS 205 Algorithm 6 lines 9-11: setTypeAndClear(WOTS_PK) zeroes bytes
  // 20-31, so the key pair address MUST be restored afterwards. See #137.
  const pkAdrs = new Uint8Array(adrs)
  setType(pkAdrs, ADRS_WOTS_PK)
  setKeyPairAddress(pkAdrs, getKeyPairAddress(adrs))
  return T(pkSeed, pkAdrs, concat(...parts), n)
}

function xmssSign(
  msg: Uint8Array,
  skSeed: Uint8Array,
  pkSeed: Uint8Array,
  idx: number,
  adrs: Uint8Array,
  params: SLHParams
): Uint8Array {
  const { hp } = params

  // WOTS+ signature
  const sigAdrs = new Uint8Array(adrs)
  setType(sigAdrs, ADRS_WOTS_HASH)
  setKeyPairAddress(sigAdrs, idx)
  const sig = wotsSign(msg, skSeed, pkSeed, sigAdrs, params)

  // Authentication path
  const authParts: Uint8Array[] = []
  for (let j = 0; j < hp; j++) {
    const sibling = (idx >> j) ^ 1
    authParts.push(xmssNode(skSeed, pkSeed, sibling, j, adrs, params))
  }

  return concat(sig, ...authParts)
}

function xmssPkFromSig(
  idx: number,
  sigXmss: Uint8Array,
  msg: Uint8Array,
  pkSeed: Uint8Array,
  adrs: Uint8Array,
  params: SLHParams
): Uint8Array {
  const { n, hp, len } = params
  const wotsSigLen = len * n
  const wotsSig = sigXmss.slice(0, wotsSigLen)
  const auth = sigXmss.slice(wotsSigLen)

  // Reconstruct WOTS+ public key from signature
  const wAdrs = new Uint8Array(adrs)
  setType(wAdrs, ADRS_WOTS_HASH)
  setKeyPairAddress(wAdrs, idx)
  let node = wotsPkFromSig(wotsSig, msg, pkSeed, wAdrs, params)

  // Walk the authentication path up the Merkle tree
  const treeAdrs = new Uint8Array(adrs)
  setType(treeAdrs, ADRS_TREE)
  for (let j = 0; j < hp; j++) {
    const authJ = auth.slice(j * n, (j + 1) * n)
    setTreeHeight(treeAdrs, j + 1)
    if (((idx >> j) & 1) === 0) {
      setTreeIndex(treeAdrs, idx >> (j + 1))
      node = T(pkSeed, treeAdrs, concat(node, authJ), n)
    } else {
      setTreeIndex(treeAdrs, idx >> (j + 1))
      node = T(pkSeed, treeAdrs, concat(authJ, node), n)
    }
  }
  return node
}

// ---------------------------------------------------------------------------
// FORS (FIPS 205 Section 8)
// ---------------------------------------------------------------------------

function forsSign(
  md: Uint8Array,
  skSeed: Uint8Array,
  pkSeed: Uint8Array,
  adrs: Uint8Array,
  params: SLHParams
): Uint8Array {
  const { n, a, k } = params
  const parts: Uint8Array[] = []

  for (let i = 0; i < k; i++) {
    const idx = extractForsIdx(md, i, a)

    // Secret value
    const skAdrs = new Uint8Array(adrs)
    setType(skAdrs, ADRS_FORS_PRF)
    setKeyPairAddress(skAdrs, getKeyPairAddress(adrs))
    setTreeHeight(skAdrs, 0)
    setTreeIndex(skAdrs, i * (1 << a) + idx)
    const sk = PRF(pkSeed, skSeed, skAdrs, n)
    parts.push(sk)

    // Authentication path: sibling nodes at each height
    for (let j = 0; j < a; j++) {
      const siblingIdx = (idx >> j) ^ 1
      parts.push(forsNode(skSeed, pkSeed, siblingIdx, j, adrs, i, params))
    }
  }

  return concat(...parts)
}

function forsNode(
  skSeed: Uint8Array,
  pkSeed: Uint8Array,
  idx: number,
  height: number,
  adrs: Uint8Array,
  treeIdx: number,
  params: SLHParams
): Uint8Array {
  const { n, a } = params

  if (height === 0) {
    const skAdrs = new Uint8Array(adrs)
    setType(skAdrs, ADRS_FORS_PRF)
    setKeyPairAddress(skAdrs, getKeyPairAddress(adrs))
    setTreeHeight(skAdrs, 0)
    setTreeIndex(skAdrs, treeIdx * (1 << a) + idx)
    const sk = PRF(pkSeed, skSeed, skAdrs, n)

    const leafAdrs = new Uint8Array(adrs)
    setType(leafAdrs, ADRS_FORS_TREE)
    setKeyPairAddress(leafAdrs, getKeyPairAddress(adrs))
    setTreeHeight(leafAdrs, 0)
    setTreeIndex(leafAdrs, treeIdx * (1 << a) + idx)
    return T(pkSeed, leafAdrs, sk, n)
  }

  const left = forsNode(skSeed, pkSeed, 2 * idx, height - 1, adrs, treeIdx, params)
  const right = forsNode(skSeed, pkSeed, 2 * idx + 1, height - 1, adrs, treeIdx, params)

  const nodeAdrs = new Uint8Array(adrs)
  setType(nodeAdrs, ADRS_FORS_TREE)
  setKeyPairAddress(nodeAdrs, getKeyPairAddress(adrs))
  setTreeHeight(nodeAdrs, height)
  setTreeIndex(nodeAdrs, treeIdx * (1 << (a - height)) + idx)
  return T(pkSeed, nodeAdrs, concat(left, right), n)
}

function forsPkFromSig(
  forsSignature: Uint8Array,
  md: Uint8Array,
  pkSeed: Uint8Array,
  adrs: Uint8Array,
  params: SLHParams
): Uint8Array {
  const { n, a, k } = params
  const roots: Uint8Array[] = []
  let offset = 0

  for (let i = 0; i < k; i++) {
    const idx = extractForsIdx(md, i, a)

    // Secret value → leaf
    const sk = forsSignature.slice(offset, offset + n)
    offset += n

    const leafAdrs = new Uint8Array(adrs)
    setType(leafAdrs, ADRS_FORS_TREE)
    setKeyPairAddress(leafAdrs, getKeyPairAddress(adrs))
    setTreeHeight(leafAdrs, 0)
    setTreeIndex(leafAdrs, i * (1 << a) + idx)
    let node = T(pkSeed, leafAdrs, sk, n)

    // Walk auth path
    const authAdrs = new Uint8Array(adrs)
    setType(authAdrs, ADRS_FORS_TREE)
    setKeyPairAddress(authAdrs, getKeyPairAddress(adrs))

    for (let j = 0; j < a; j++) {
      const authJ = forsSignature.slice(offset, offset + n)
      offset += n

      setTreeHeight(authAdrs, j + 1)
      if (((idx >> j) & 1) === 0) {
        setTreeIndex(authAdrs, i * (1 << (a - j - 1)) + (idx >> (j + 1)))
        node = T(pkSeed, authAdrs, concat(node, authJ), n)
      } else {
        setTreeIndex(authAdrs, i * (1 << (a - j - 1)) + (idx >> (j + 1)))
        node = T(pkSeed, authAdrs, concat(authJ, node), n)
      }
    }
    roots.push(node)
  }

  // Compress FORS roots into public key
  const forsPkAdrs = new Uint8Array(adrs)
  setType(forsPkAdrs, ADRS_FORS_ROOTS)
  setKeyPairAddress(forsPkAdrs, getKeyPairAddress(adrs))
  return T(pkSeed, forsPkAdrs, concat(...roots), n)
}

function extractForsIdx(md: Uint8Array, treeIdx: number, a: number): number {
  const bitStart = treeIdx * a
  const byteStart = Math.floor(bitStart / 8)
  const bitOffset = bitStart % 8

  // Read enough bytes to cover `a` bits starting at bitOffset.
  let value = 0
  const bitsNeeded = a
  let bitsRead = 0
  let index = byteStart

  while (bitsRead < bitsNeeded) {
    const byte = md[index] ?? 0
    const availBits = index === byteStart ? 8 - bitOffset : 8
    const bitsToTake = Math.min(availBits, bitsNeeded - bitsRead)
    const shift = index === byteStart ? availBits - bitsToTake : 8 - bitsToTake
    const mask = (1 << bitsToTake) - 1
    value = (value << bitsToTake) | ((byte >> shift) & mask)
    bitsRead += bitsToTake
    index += 1
  }

  return value
}

// ---------------------------------------------------------------------------
// Top-level: keygen, sign, verify (FIPS 205 Sections 9-10)
// ---------------------------------------------------------------------------

export interface SLHKeyPair {
  sk: Uint8Array // SK.seed || SK.prf || PK.seed || PK.root
  pk: Uint8Array // PK.seed || PK.root
}

export function slhKeygen(params: SLHParams, seed: Uint8Array): SLHKeyPair {
  const { n } = params
  const s = seed

  const skSeed = s.slice(0, n)
  const skPrf = s.slice(n, 2 * n)
  const pkSeed = s.slice(2 * n, 3 * n)

  // Compute root of the top XMSS tree
  const adrs = newADRS()
  setLayerAddress(adrs, params.d - 1)
  const root = xmssNode(skSeed, pkSeed, 0, params.hp, adrs, params)

  const sk = concat(skSeed, skPrf, pkSeed, root)
  const pk = concat(pkSeed, root)
  return { sk, pk }
}

export function slhSign(params: SLHParams, msg: Uint8Array, sk: Uint8Array): Uint8Array {
  const { n, d, hp, k, a } = params
  const skSeed = sk.slice(0, n)
  const skPrf = sk.slice(n, 2 * n)
  const pkSeed = sk.slice(2 * n, 3 * n)
  const pkRoot = sk.slice(3 * n, 4 * n)

  // Randomize
  const optRand = pkSeed // deterministic for now
  const R = PRFmsg(skPrf, optRand, msg, n)

  // Compute message digest
  const mdLen = Math.ceil((k * a) / 8)
  const treeIdxLen = Math.ceil((params.h - hp) / 8)
  const leafIdxLen = Math.ceil(hp / 8)
  const digestLen = mdLen + treeIdxLen + leafIdxLen
  const digest = Hmsg(R, pkSeed, pkRoot, msg, digestLen)

  const md = digest.slice(0, mdLen)
  let treeIdx = 0n
  for (let i = 0; i < treeIdxLen; i++) {
    treeIdx = (treeIdx << 8n) | BigInt(digest[mdLen + i]!)
  }
  treeIdx &= (1n << BigInt(params.h - hp)) - 1n

  let leafIdx = 0
  for (let i = 0; i < leafIdxLen; i++) {
    leafIdx = (leafIdx << 8) | digest[mdLen + treeIdxLen + i]!
  }
  leafIdx &= (1 << hp) - 1

  // FORS signature
  const forsAdrs = newADRS()
  setTreeAddress(forsAdrs, treeIdx)
  setType(forsAdrs, ADRS_FORS_TREE)
  setKeyPairAddress(forsAdrs, leafIdx)
  const forsSig = forsSign(md, skSeed, pkSeed, forsAdrs, params)

  // Get FORS public key to sign with hypertree
  const forsPk = forsPkFromSig(forsSig, md, pkSeed, forsAdrs, params)

  // Hypertree signature
  const htSigParts: Uint8Array[] = []
  let currentMsg = forsPk
  let currentTreeIdx = treeIdx
  let currentLeafIdx = leafIdx

  for (let layer = 0; layer < d; layer++) {
    const layerAdrs = newADRS()
    setLayerAddress(layerAdrs, layer)
    setTreeAddress(layerAdrs, currentTreeIdx)

    const xmssSig = xmssSign(currentMsg, skSeed, pkSeed, currentLeafIdx, layerAdrs, params)
    htSigParts.push(xmssSig)

    // Move to next layer
    currentMsg = xmssPkFromSig(currentLeafIdx, xmssSig, currentMsg, pkSeed, layerAdrs, params)
    currentLeafIdx = Number(currentTreeIdx & BigInt((1 << hp) - 1))
    currentTreeIdx = currentTreeIdx >> BigInt(hp)
  }

  return concat(R, forsSig, ...htSigParts)
}

export function slhVerify(
  params: SLHParams,
  msg: Uint8Array,
  sig: Uint8Array,
  pk: Uint8Array
): boolean {
  const { n, d, hp, k, a, len } = params

  if (pk.length !== 2 * n) return false

  // BUG-011: exact-length guard. Without this, signatures with trailing bytes
  // past the d-th hypertree layer verify as true because the parsing loop only
  // consumes the canonical layout and silently drops the tail. FIPS-205 mandates
  // rejecting any signature whose byte length isn't exactly:
  //   n + k*(1+a)*n + d*(len+hp)*n
  const forsSigLen = k * (1 + a) * n
  const xmssSigLen = (len + hp) * n
  const expectedSigLen = n + forsSigLen + d * xmssSigLen
  if (sig.length !== expectedSigLen) return false

  const pkSeed = pk.slice(0, n)
  const pkRoot = pk.slice(n, 2 * n)

  // Parse signature
  let offset = 0
  const R = sig.slice(offset, offset + n)
  offset += n
  const forsSig = sig.slice(offset, offset + forsSigLen)
  offset += forsSigLen

  // Compute message digest
  const mdLen = Math.ceil((k * a) / 8)
  const treeIdxLen = Math.ceil((params.h - hp) / 8)
  const leafIdxLen = Math.ceil(hp / 8)
  const digestLen = mdLen + treeIdxLen + leafIdxLen
  const digest = Hmsg(R, pkSeed, pkRoot, msg, digestLen)

  const md = digest.slice(0, mdLen)
  let treeIdx = 0n
  for (let i = 0; i < treeIdxLen; i++) {
    treeIdx = (treeIdx << 8n) | BigInt(digest[mdLen + i]!)
  }
  treeIdx &= (1n << BigInt(params.h - hp)) - 1n

  let leafIdx = 0
  for (let i = 0; i < leafIdxLen; i++) {
    leafIdx = (leafIdx << 8) | digest[mdLen + treeIdxLen + i]!
  }
  leafIdx &= (1 << hp) - 1

  // Verify FORS
  const forsAdrs = newADRS()
  setTreeAddress(forsAdrs, treeIdx)
  setType(forsAdrs, ADRS_FORS_TREE)
  setKeyPairAddress(forsAdrs, leafIdx)
  let currentMsg = forsPkFromSig(forsSig, md, pkSeed, forsAdrs, params)

  // Verify hypertree
  let currentTreeIdx = treeIdx
  let currentLeafIdx = leafIdx

  for (let layer = 0; layer < d; layer++) {
    const xmssSig = sig.slice(offset, offset + xmssSigLen)
    offset += xmssSigLen

    const layerAdrs = newADRS()
    setLayerAddress(layerAdrs, layer)
    setTreeAddress(layerAdrs, currentTreeIdx)

    currentMsg = xmssPkFromSig(currentLeafIdx, xmssSig, currentMsg, pkSeed, layerAdrs, params)
    currentLeafIdx = Number(currentTreeIdx & BigInt((1 << hp) - 1))
    currentTreeIdx = currentTreeIdx >> BigInt(hp)
  }

  // Compare computed root to PK.root
  if (currentMsg.length !== pkRoot.length) return false
  for (let i = 0; i < pkRoot.length; i++) {
    if (currentMsg[i] !== pkRoot[i]) return false
  }
  return true
}
