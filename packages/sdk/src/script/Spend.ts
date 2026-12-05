import LockingScript from './LockingScript.js'
import UnlockingScript from './UnlockingScript.js'
import Script from './Script.js'
import BigNumber from '../primitives/BigNumber.js'
import OP from './OP.js'
import ScriptChunk from './ScriptChunk.js'
import { minimallyEncode, toArray, WriterUint8Array } from '../primitives/utils.js'
import ScriptEvaluationError from './ScriptEvaluationError.js'
import { hash160, hash256, ripemd160, sha1, sha256 } from '../primitives/Hash.js'
import TransactionSignature, {
  type SignatureHashCache
} from '../primitives/TransactionSignature.js'
import PublicKey from '../primitives/PublicKey.js'
import { verify } from '../primitives/ECDSA.js'
import TransactionInput from '../transaction/TransactionInput.js'
import TransactionOutput from '../transaction/TransactionOutput.js'
import type SpendVerifierInterface from './SpendVerifierInterface.js'
import type SpendVerificationContext from './SpendVerificationContext.js'
import ScriptResourceLimitError from './ScriptResourceLimitError.js'
import { scriptVerificationBackend } from '../transaction/ScriptVerificationBackend.js'

// These constants control the current behavior of the interpreter.
const maxScriptElementSizeBeforeGenesis = 520
const maxScriptSizeBeforeGenesis = 10000
const maxOpsBeforeGenesis = 500
const maxNodeNum2BinSize = 0x7fffffffn
const maxScriptNumLengthAfterGenesis = 750000
const maxScriptNumLengthAfterChronicle = 32000000
// Checked int64 splice operands: eight magnitude bytes plus one sign byte.
const spliceOperandMaxBytes = 9
const int64Min = -(1n << 63n)
const int64Max = (1n << 63n) - 1n
const int32Min = -(1n << 31n)
const int32Max = (1n << 31n) - 1n
const maxStackItemsBeforeGenesis = 1000
const maxMultisigKeyCount = Math.pow(2, 31) - 1
const maxMultisigKeyCountBigInt = BigInt(maxMultisigKeyCount)
const maxMultisigKeyCountBeforeGenesis = 20
const sequenceLocktimeDisableFlag = 0x80000000
const sequenceLocktimeTypeFlag = 0x00400000
const sequenceLocktimeMask = 0x0000ffff
const locktimeThreshold = 500000000

// --- Optimization: Pre-computed script numbers ---
const SCRIPTNUM_NEG_1 = Object.freeze(new BigNumber(-1).toScriptNum())
const SCRIPTNUMS_0_TO_16: ReadonlyArray<Readonly<number[]>> = Object.freeze(
  Array.from({ length: 17 }, (_, i) => Object.freeze(new BigNumber(i).toScriptNum()))
)

// --- Helper functions ---

function compareNumberArrays(a: Readonly<number[]>, b: Readonly<number[]>): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function scriptBoolean(value: boolean): BigNumber {
  return new BigNumber(value ? 1 : 0)
}

function scriptBooleanAnd(left: boolean, right: boolean): BigNumber {
  return scriptBoolean(left && right)
}

function scriptBooleanOr(left: boolean, right: boolean): BigNumber {
  return scriptBoolean(left || right)
}

function smallerBigNumber(left: BigNumber, right: BigNumber): BigNumber {
  return left.cmp(right) < 0 ? left : right
}

function largerBigNumber(left: BigNumber, right: BigNumber): BigNumber {
  return left.cmp(right) > 0 ? left : right
}

function parseSpendVerificationFlags(
  flags: string | string[] | undefined
): Set<string> | undefined {
  if (flags === undefined) return undefined
  const names = Array.isArray(flags) ? flags : flags.split(',')
  return new Set(names.map(name => name.trim()).filter(name => name.length > 0))
}

function snapshotSpendVerificationContext(
  context: SpendVerificationContext
): SpendVerificationContext {
  if (typeof context.consensus !== 'boolean') {
    throw new TypeError('Spend verification consensus must be boolean')
  }
  for (const [label, value] of [
    ['blockHeight', context.blockHeight],
    ['utxoHeight', context.utxoHeight]
  ] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff)) {
      throw new RangeError(`Spend verification ${label} must be an unsigned 32-bit integer`)
    }
  }
  const verifyFlags = Array.isArray(context.verifyFlags)
    ? Array.from(context.verifyFlags)
    : context.verifyFlags
  if (
    verifyFlags !== undefined &&
    typeof verifyFlags !== 'string' &&
    (!Array.isArray(verifyFlags) || verifyFlags.some(flag => typeof flag !== 'string'))
  ) {
    throw new TypeError('Spend verification flags must be a string or an array of strings')
  }
  return {
    consensus: context.consensus,
    blockHeight: context.blockHeight,
    utxoHeight: context.utxoHeight,
    verifyFlags
  }
}

function isMinimallyEncodedHelper(
  buf: Readonly<number[]>,
  maxNumSize: number = Number.MAX_SAFE_INTEGER
): boolean {
  if (buf.length > maxNumSize) {
    return false
  }
  if (buf.length > 0) {
    if ((buf.at(-1)! & 0x7f) === 0) {
      if (buf.length <= 1 || (buf.at(-2)! & 0x80) === 0) {
        return false
      }
    }
  }
  return true
}

function isChecksigFormatHelper(buf: Readonly<number[]>): boolean {
  // This is a simplified check. The full DER check is more complex and typically
  // done by TransactionSignature.fromChecksigFormat which can throw.
  // This helper is mostly for early bailout or non-throwing checks if needed.
  if (buf.length < 9 || buf.length > 73) return false
  if (buf[0] !== 0x30) return false // DER SEQUENCE
  if (buf[1] !== buf.length - 3) return false // Total length (excluding type and length byte for sequence, and hash type)

  const rMarker = buf[2]
  const rLen = buf[3]
  if (rMarker !== 0x02) return false // DER INTEGER
  if (rLen === 0) return false // R length is zero
  if (5 + rLen >= buf.length) return false // S length misplaced or R too long

  const sMarkerOffset = 4 + rLen
  const sMarker = buf[sMarkerOffset]
  const sLen = buf[sMarkerOffset + 1]
  if (sMarker !== 0x02) return false // DER INTEGER
  if (sLen === 0) return false // S length is zero

  // Check R value negative or excessively padded
  if ((buf[4] & 0x80) !== 0) return false // R value negative
  if (rLen > 1 && buf[4] === 0x00 && (buf[5] & 0x80) === 0) return false // R value excessively padded

  // Check S value negative or excessively padded
  const sValueOffset = sMarkerOffset + 2
  if ((buf[sValueOffset] & 0x80) !== 0) return false // S value negative
  if (sLen > 1 && buf[sValueOffset] === 0x00 && (buf[sValueOffset + 1] & 0x80) === 0) return false // S value excessively padded

  if (rLen + sLen + 7 !== buf.length) return false // Final length check including hash type

  return true
}

function isChunkMinimalPushHelper(chunk: ScriptChunk): boolean {
  const data = chunk.data
  const op = chunk.op
  if (!Array.isArray(data)) return true
  if (data.length === 0) return op === OP.OP_0
  if (data.length === 1 && data[0] >= 1 && data[0] <= 16) return op === OP.OP_1 + (data[0] - 1)
  if (data.length === 1 && data[0] === 0x81) return op === OP.OP_1NEGATE
  if (data.length <= 75) return op === data.length
  if (data.length <= 255) return op === OP.OP_PUSHDATA1
  if (data.length <= 65535) return op === OP.OP_PUSHDATA2
  return true
}

/**
 * The Spend class represents a spend action within a Bitcoin SV transaction.
 * It encapsulates all the necessary data required for spending a UTXO (Unspent Transaction Output)
 * and includes details about the source transaction, output, and the spending transaction itself.
 *
 * @property {string} sourceTXID - The transaction ID of the source UTXO.
 * @property {number} sourceOutputIndex - The index of the output in the source transaction.
 * @property {BigNumber} sourceSatoshis - The amount of satoshis in the source UTXO.
 * @property {LockingScript} lockingScript - The locking script associated with the UTXO.
 * @property {number} transactionVersion - The version of the current transaction.
 * @property {Array<{ sourceTXID: string, sourceOutputIndex: number, sequence: number }>} otherInputs -
 *           An array of other inputs in the transaction, each with a txid, outputIndex, and sequence number.
 * @property {Array<{ satoshis: BigNumber, lockingScript: LockingScript }>} outputs -
 *           An array of outputs of the current transaction, including the satoshi value and locking script for each.
 * @property {number} inputIndex - The index of this input in the current transaction.
 * @property {UnlockingScript} unlockingScript - The unlocking script that unlocks the UTXO for spending.
 * @property {number} inputSequence - The sequence number of this input.
 * @property {number} lockTime - The lock time of the transaction.
 * @property {number} memoryLimit - Optional caller-supplied local interpreter
 *           budget. Omit it to avoid imposing a non-consensus post-Genesis cap.
 * @property {boolean} isRelaxed - Optional. If true, disables all the unlocking script maleability restrictions consitent with Chronicle release. Maleability restrictions are neve appliced to locking scripts.
 */
export default class Spend {
  sourceTXID: string
  sourceOutputIndex: number
  sourceSatoshis: number
  lockingScript: LockingScript
  transactionVersion: number
  otherInputs: TransactionInput[]
  allInputs?: TransactionInput[]
  outputs: TransactionOutput[]
  inputIndex: number
  unlockingScript: UnlockingScript
  inputSequence: number
  lockTime: number

  context!: 'UnlockingScript' | 'LockingScript'
  programCounter!: number
  lastCodeSeparator!: number | null
  stack: number[][]
  altStack: number[][]
  ifStack: boolean[]
  elseStack: boolean[]
  memoryLimit: number
  readonly hasExplicitMemoryLimit: boolean
  stackMem: number
  altStackMem: number
  isRelaxedOverride: boolean
  verifyFlags?: Set<string>
  executedOpCount: number
  returningFromConditional: boolean

  readonly #sigHashCache: SignatureHashCache
  readonly #ownsSigHashCache: boolean

  /**
   * @constructor
   * Constructs the Spend object with necessary transaction details.
   * @param {string} params.sourceTXID - The transaction ID of the source UTXO.
   * @param {number} params.sourceOutputIndex - The index of the output in the source transaction.
   * @param {BigNumber} params.sourceSatoshis - The amount of satoshis in the source UTXO.
   * @param {LockingScript} params.lockingScript - The locking script associated with the UTXO.
   * @param {number} params.transactionVersion - The version of the current transaction.
   * @param {Array<{ sourceTXID: string, sourceOutputIndex: number, sequence: number }>} params.otherInputs -
   *        An array of other inputs in the transaction.
   * @param {Array<{ satoshis: BigNumber, lockingScript: LockingScript }>} params.outputs -
   *        The outputs of the current transaction.
   * @param {number} params.inputIndex - The index of this input in the current transaction.
   * @param {UnlockingScript} params.unlockingScript - The unlocking script for this spend.
   * @param {number} params.inputSequence - The sequence number of this input.
   * @param {number} params.lockTime - The lock time of the transaction.
   * @param {number} params.memoryLimit - Optional caller-supplied local
   *        interpreter budget. Resource exhaustion is reported separately from
   *        script invalidity.
   * @param {boolean} params.isRelaxed - Optional. If true, disables all the unlocking script maleability restrictions consitent with Chronicle release. Maleability restrictions are neve appliced to locking scripts.
   *
   * @example
   * const spend = new Spend({
   *   sourceTXID: "abcd1234", // sourceTXID
   *   sourceOutputIndex: 0, // sourceOutputIndex
   *   sourceSatoshis: new BigNumber(1000), // sourceSatoshis
   *   lockingScript: LockingScript.fromASM("OP_DUP OP_HASH160 abcd1234... OP_EQUALVERIFY OP_CHECKSIG"),
   *   transactionVersion: 1, // transactionVersion
   *   otherInputs: [{ sourceTXID: "abcd1234", sourceOutputIndex: 1, sequence: 0xffffffff }], // otherInputs
   *   outputs: [{ satoshis: new BigNumber(500), lockingScript: LockingScript.fromASM("OP_DUP...") }], // outputs
   *   inputIndex: 0, // inputIndex
   *   unlockingScript: UnlockingScript.fromASM("3045... 02ab..."),
   *   inputSequence: 0xffffffff // inputSequence
   *   memoryLimit: 100000 // memoryLimit
   * });
   */
  constructor(params: {
    sourceTXID: string
    sourceOutputIndex: number
    sourceSatoshis: number
    lockingScript: LockingScript
    transactionVersion: number
    otherInputs: TransactionInput[]
    allInputs?: TransactionInput[]
    outputs: TransactionOutput[]
    unlockingScript: UnlockingScript
    inputSequence: number
    inputIndex: number
    lockTime: number
    memoryLimit?: number
    isRelaxed?: boolean
    verifyFlags?: string | string[]
    /**
     * Cache shared across Spend instances for one immutable transaction pass.
     * A supplied cache is externally owned and is not cleared by reset().
     */
    sigHashCache?: SignatureHashCache
  }) {
    this.sourceTXID = params.sourceTXID
    this.sourceOutputIndex = params.sourceOutputIndex
    this.sourceSatoshis = params.sourceSatoshis
    this.lockingScript = params.lockingScript
    this.transactionVersion = params.transactionVersion
    this.otherInputs = params.otherInputs
    this.allInputs = params.allInputs
    this.outputs = params.outputs
    this.inputIndex = params.inputIndex
    this.unlockingScript = params.unlockingScript
    this.inputSequence = params.inputSequence
    this.lockTime = params.lockTime
    this.hasExplicitMemoryLimit = params.memoryLimit !== undefined
    this.memoryLimit = params.memoryLimit ?? Number.POSITIVE_INFINITY
    this.isRelaxedOverride = params.isRelaxed === true
    this.verifyFlags = parseSpendVerificationFlags(params.verifyFlags)
    this.stack = []
    this.altStack = []
    this.ifStack = []
    this.elseStack = []
    this.stackMem = 0
    this.altStackMem = 0
    this.executedOpCount = 0
    this.returningFromConditional = false
    this.#ownsSigHashCache = params.sigHashCache == null
    this.#sigHashCache = params.sigHashCache ?? { hashOutputsSingle: new Map() }
    this.reset()
  }

  #isRelaxed(): boolean {
    return this.isRelaxedOverride || this.transactionVersion > 1
  }

  #hasExplicitFlags(): boolean {
    return this.verifyFlags !== undefined
  }

  #hasFlag(flag: string): boolean {
    return this.verifyFlags?.has(flag) === true
  }

  #isAfterGenesis(): boolean {
    if (this.#hasExplicitFlags()) {
      return this.#hasFlag('UTXO_AFTER_GENESIS') || this.#hasFlag('UTXO_AFTER_CHRONICLE')
    }
    return this.#isRelaxed()
  }

  #isAfterChronicle(): boolean {
    if (this.#hasExplicitFlags()) return this.#hasFlag('UTXO_AFTER_CHRONICLE')
    return this.#isRelaxed()
  }

  #enforceNonMalleability(): boolean {
    return !(this.#hasFlag('CHRONICLE') && this.transactionVersion > 1)
  }

  #shouldEnforceMinimalData(): boolean {
    if (this.#hasExplicitFlags())
      return this.#hasFlag('MINIMALDATA') && this.#enforceNonMalleability()
    return !this.#isRelaxed()
  }

  #shouldEnforceLowS(): boolean {
    if (this.#hasExplicitFlags()) return this.#hasFlag('LOW_S') && this.#enforceNonMalleability()
    return !this.#isRelaxed()
  }

  #shouldEnforceNullDummy(): boolean {
    if (this.#hasExplicitFlags())
      return this.#hasFlag('NULLDUMMY') && this.#enforceNonMalleability()
    return !this.#isRelaxed()
  }

  #shouldEnforceSigPushOnly(): boolean {
    if (this.#hasExplicitFlags())
      return this.#hasFlag('SIGPUSHONLY') && this.#enforceNonMalleability()
    return !this.#isRelaxed()
  }

  #shouldEnforceCleanStack(): boolean {
    if (this.#hasExplicitFlags())
      return this.#hasFlag('CLEANSTACK') && this.#enforceNonMalleability()
    return !this.#isRelaxed()
  }

  #shouldEnforceDerSignatures(): boolean {
    if (this.#hasExplicitFlags()) {
      return (
        this.#hasFlag('DERSIG') ||
        this.#hasFlag('STRICTENC') ||
        this.#hasFlag('LOW_S') ||
        this.#hasFlag('SIGHASH_FORKID')
      )
    }
    return true
  }

  #shouldEnforceStrictEncoding(): boolean {
    if (this.#hasExplicitFlags()) {
      return this.#hasFlag('STRICTENC') || this.#hasFlag('SIGHASH_FORKID')
    }
    return true
  }

  #scriptNumMaxSize(): number | undefined {
    if (this.#hasExplicitFlags()) {
      if (!this.#isAfterGenesis()) return 4
      return this.#isAfterChronicle()
        ? maxScriptNumLengthAfterChronicle
        : maxScriptNumLengthAfterGenesis
    }
    return undefined
  }

  #maxPushSize(): number {
    if (this.#hasExplicitFlags() && !this.#isAfterGenesis())
      return maxScriptElementSizeBeforeGenesis
    return Number.POSITIVE_INFINITY
  }

  reset(): void {
    if (this.#ownsSigHashCache) {
      delete this.#sigHashCache.hashPrevouts
      delete this.#sigHashCache.hashSequence
      delete this.#sigHashCache.hashOutputsAll
      this.#sigHashCache.hashOutputsSingle?.clear()
    }
    this.context = 'UnlockingScript'
    this.programCounter = 0
    this.lastCodeSeparator = null
    this.stack = []
    this.altStack = []
    this.ifStack = []
    this.elseStack = []
    this.stackMem = 0
    this.altStackMem = 0
    this.executedOpCount = 0
    this.returningFromConditional = false
  }

  #ensureStackMem(additional: number): void {
    if (this.stackMem + additional > this.memoryLimit) {
      throw new ScriptResourceLimitError('stack', this.memoryLimit, this.stackMem + additional)
    }
  }

  #ensureAltStackMem(additional: number): void {
    if (this.altStackMem + additional > this.memoryLimit) {
      throw new ScriptResourceLimitError(
        'alt-stack',
        this.memoryLimit,
        this.altStackMem + additional
      )
    }
  }

  #pushStack(item: number[]): void {
    this.#ensureStackMem(item.length)
    this.stack.push(item)
    this.stackMem += item.length
  }

  #pushStackCopy(item: Readonly<number[]>): void {
    this.#ensureStackMem(item.length)
    const copy = item.slice()
    this.stack.push(copy)
    this.stackMem += copy.length
  }

  #popStack(): number[] {
    if (this.stack.length === 0) {
      this.#scriptEvaluationError('Attempted to pop from an empty stack.')
    }
    const item = this.stack.pop()
    if (item === undefined) {
      this.#scriptEvaluationError('Attempted to pop from an empty stack.')
      return [] // unreachable; scriptEvaluationError always throws
    }
    this.stackMem -= item.length
    return item
  }

  #stackTop(index: number = -1): number[] {
    // index = -1 for top, -2 for second top, etc.
    // stack.length + index provides 0-based index from start
    if (
      this.stack.length === 0 ||
      this.stack.length < Math.abs(index) ||
      (index >= 0 && index >= this.stack.length)
    ) {
      this.#scriptEvaluationError(
        `Stack underflow accessing element at index ${index}. Stack length is ${this.stack.length}.`
      )
    }
    return this.stack[this.stack.length + index]
  }

  #requireStackItems(minimum: number, message: string): void {
    if (this.stack.length < minimum) this.#scriptEvaluationError(message)
  }

  #requireAltStackItems(minimum: number, message: string): void {
    if (this.altStack.length < minimum) this.#scriptEvaluationError(message)
  }

  #setStack(items: number[][]): void {
    this.stack = items.map(item => item.slice())
    this.stackMem = this.stack.reduce((total, item) => total + item.length, 0)
  }

  #clearAltStack(): void {
    this.altStack = []
    this.altStackMem = 0
  }

  #pushAltStack(item: number[]): void {
    this.#ensureAltStackMem(item.length)
    this.altStack.push(item)
    this.altStackMem += item.length
  }

  #popAltStack(): number[] {
    if (this.altStack.length === 0) {
      this.#scriptEvaluationError('Attempted to pop from an empty alt stack.')
    }
    const item = this.altStack.pop()
    if (item === undefined) {
      this.#scriptEvaluationError('Attempted to pop from an empty alt stack.')
      return [] // unreachable; scriptEvaluationError always throws
    }
    this.altStackMem -= item.length
    return item
  }

  #readScriptNumber(buf: number[]): BigNumber {
    try {
      return BigNumber.fromScriptNum(
        buf,
        this.#shouldEnforceMinimalData(),
        this.#scriptNumMaxSize()
      )
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      this.#scriptEvaluationError(message)
    }
    return new BigNumber(0)
  }

  // OP_SUBSTR, OP_LEFT and OP_RIGHT operands go through the node's checked
  // int64 CScriptNum path (bitcoin-sv v1.2.3, int_serialization.h
  // deserialize<int64_t>), in the node's order: the era length limit, the
  // minimal-encoding check, then a length above nine bytes is rejected before
  // anything is decoded, then a sign-magnitude value outside the signed 64-bit
  // range is a script number overflow. The decoded value is saturated to int32
  // like CScriptNum::getint().
  #readSpliceOperand(buf: number[]): number {
    const maxSize = this.#scriptNumMaxSize()
    if (maxSize !== undefined && buf.length > maxSize) {
      this.#scriptEvaluationError('script number overflow')
    }
    if (this.#shouldEnforceMinimalData() && !isMinimallyEncodedHelper(buf)) {
      this.#scriptEvaluationError('non-minimally encoded script number')
    }
    if (buf.length > spliceOperandMaxBytes) {
      this.#scriptEvaluationError('script number overflow')
    }
    const value = BigNumber.fromSm(buf, 'little').toBigInt()
    if (value < int64Min || value > int64Max) {
      this.#scriptEvaluationError('script number overflow')
    }
    if (value > int32Max) return Number(int32Max)
    if (value < int32Min) return Number(int32Min)
    return Number(value)
  }

  #readLockTimeOperand(buf: number[]): bigint {
    try {
      return BigNumber.fromScriptNum(buf, this.#shouldEnforceMinimalData(), 5).toBigInt()
    } catch (error) {
      this.#scriptEvaluationError(error instanceof Error ? error.message : String(error))
    }
    return 0n
  }

  #isDefinedHashType(scope: number): boolean {
    const baseType = scope & 0x1f
    return (
      baseType >= TransactionSignature.SIGHASH_ALL &&
      baseType <= TransactionSignature.SIGHASH_SINGLE
    )
  }

  #enforceSignatureHashType(sig: TransactionSignature): void {
    if (!this.#shouldEnforceStrictEncoding()) return
    if (!this.#isDefinedHashType(sig.scope)) {
      this.#scriptEvaluationError('The signature hash type is invalid.')
    }
    const usesChronicle = (sig.scope & TransactionSignature.SIGHASH_CHRONICLE) !== 0
    const chronicleEnabled = this.#hasExplicitFlags()
      ? this.#hasFlag('CHRONICLE')
      : this.#isAfterChronicle()
    if (usesChronicle && !chronicleEnabled) {
      this.#scriptEvaluationError('The signature hash type is invalid before Chronicle.')
    }
  }

  #enforceSignatureForkId(sig: TransactionSignature): void {
    const hasForkId = (sig.scope & TransactionSignature.SIGHASH_FORKID) !== 0
    // Callers that omit verifyFlags, including Transaction.verify(), follow the
    // network rule that every signature sets SIGHASH_FORKID. An explicit flag
    // set stays authoritative and can omit that requirement.
    if (!this.#hasExplicitFlags()) {
      if (!hasForkId) {
        this.#scriptEvaluationError('The signature must use SIGHASH_FORKID.')
      }
      return
    }
    if (!this.#shouldEnforceStrictEncoding()) return
    if (this.#hasFlag('SIGHASH_FORKID') && !hasForkId) {
      this.#scriptEvaluationError('The signature must use SIGHASH_FORKID.')
    }
    if (!this.#hasFlag('SIGHASH_FORKID') && !this.#isAfterGenesis() && hasForkId) {
      this.#scriptEvaluationError('The signature must not use SIGHASH_FORKID.')
    }
  }

  #checkSignatureEncoding(buf: Readonly<number[]>): boolean {
    if (buf.length === 0) return true

    const enforceDer = this.#shouldEnforceDerSignatures()
    if (enforceDer && !isChecksigFormatHelper(buf)) {
      this.#scriptEvaluationError('The signature format is invalid.') // Generic message like original
      return false
    }
    try {
      const sig = TransactionSignature.fromChecksigFormat(buf as number[]) // This can throw for stricter DER rules
      this.#enforceSignatureHashType(sig)
      this.#enforceSignatureForkId(sig)
      if (this.#shouldEnforceLowS() && !sig.hasLowS()) {
        this.#scriptEvaluationError('The signature must have a low S value.')
        return false
      }
    } catch (error) {
      if (error instanceof ScriptEvaluationError) throw error
      if (enforceDer) {
        this.#scriptEvaluationError('The signature format is invalid.')
        return false
      }
    }
    return true
  }

  #parseChecksigSignature(buf: number[]): TransactionSignature {
    try {
      return TransactionSignature.fromChecksigFormat(buf)
    } catch (e) {
      if (this.#shouldEnforceDerSignatures()) throw e
      return this.#parseLaxChecksigSignature(buf)
    }
  }

  #readLaxDERLength(buf: number[], position: { value: number }): number {
    const first = buf[position.value++]
    if (first === undefined) throw new Error('Invalid DER length')
    if ((first & 0x80) === 0) return first

    const lengthBytes = first & 0x7f
    if (lengthBytes === 0 || position.value + lengthBytes > buf.length) {
      throw new Error('Invalid DER length')
    }

    let length = 0
    for (let i = 0; i < lengthBytes; i++) {
      length = (length << 8) | (buf[position.value++] ?? 0)
    }
    return length
  }

  #parseLaxDERInteger(buf: number[], position: { value: number }, sequenceEnd: number): BigNumber {
    if (position.value >= sequenceEnd || buf[position.value++] !== 0x02) {
      throw new Error('Invalid DER integer')
    }
    const length = this.#readLaxDERLength(buf, position)
    if (position.value + length > sequenceEnd) {
      throw new Error('Invalid DER integer length')
    }
    let bytes = buf.slice(position.value, position.value + length)
    position.value += length

    while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.slice(1)
    if (bytes.length === 0) bytes = [0]
    return new BigNumber(bytes)
  }

  #parseLaxChecksigSignature(buf: number[]): TransactionSignature {
    if (buf.length === 0) return TransactionSignature.fromChecksigFormat(buf)

    const scope = buf.at(-1)!
    const der = buf.slice(0, -1)
    const position = { value: 0 }
    if (der[position.value++] !== 0x30) throw new Error('Signature DER must start with 0x30')
    const sequenceLength = this.#readLaxDERLength(der, position)
    const sequenceEnd = Math.min(position.value + sequenceLength, der.length)
    const r = this.#parseLaxDERInteger(der, position, sequenceEnd)
    const s = this.#parseLaxDERInteger(der, position, sequenceEnd)
    return new TransactionSignature(r, s, scope)
  }

  #checkPublicKeyEncoding(buf: Readonly<number[]>): boolean {
    if (!this.#shouldEnforceStrictEncoding()) return true
    if (buf.length === 0) {
      this.#scriptEvaluationError('Public key is empty.')
      return false
    }
    if (buf.length < 33) {
      this.#scriptEvaluationError('The public key is too short, it must be at least 33 bytes.')
      return false
    }
    if (buf[0] === 0x04) {
      if (buf.length !== 65) {
        this.#scriptEvaluationError('The non-compressed public key must be 65 bytes.')
        return false
      }
    } else if (buf[0] === 0x02 || buf[0] === 0x03) {
      if (buf.length !== 33) {
        this.#scriptEvaluationError('The compressed public key must be 33 bytes.')
        return false
      }
    } else {
      this.#scriptEvaluationError('The public key is in an unknown format.')
      return false
    }
    try {
      PublicKey.fromDER(buf as number[]) // This can throw for stricter DER rules
    } catch {
      this.#scriptEvaluationError('The public key is in an unknown format.')
      return false
    }
    return true
  }

  #verifySignature(sig: TransactionSignature, pubkey: PublicKey, subscript: Script): boolean {
    const params = {
      sourceTXID: this.sourceTXID,
      sourceOutputIndex: this.sourceOutputIndex,
      sourceSatoshis: this.sourceSatoshis,
      transactionVersion: this.transactionVersion,
      otherInputs: this.otherInputs,
      allInputs: this.allInputs,
      outputs: this.outputs,
      inputIndex: this.inputIndex,
      subscript,
      inputSequence: this.inputSequence,
      lockTime: this.lockTime,
      scope: sig.scope,
      sighashForkIdEnabled: !this.#hasExplicitFlags() || this.#hasFlag('SIGHASH_FORKID'),
      cache: this.#sigHashCache
    }
    const hash = TransactionSignature.usesOtdaSingleBug(params)
      ? new BigNumber([1, ...Array.from({ length: 31 }, () => 0)])
      : new BigNumber(hash256(TransactionSignature.formatBytes(params)))
    return verify(hash, sig, pubkey)
  }

  #enforceStepResourceLimits(): void {
    if (this.stackMem > this.memoryLimit) {
      throw new ScriptResourceLimitError('stack', this.memoryLimit, this.stackMem)
    }
    if (this.altStackMem > this.memoryLimit) {
      throw new ScriptResourceLimitError('alt-stack', this.memoryLimit, this.altStackMem)
    }
  }

  #currentScriptForStep(): Script {
    if (
      this.context === 'UnlockingScript' &&
      this.programCounter >= this.unlockingScript.chunks.length
    ) {
      if (this.ifStack.length > 0) {
        this.#scriptEvaluationError(
          'Every OP_IF, OP_NOTIF, or OP_ELSE must be terminated with OP_ENDIF prior to the end of the unlocking script.'
        )
      }
      this.#clearAltStack()
      this.ifStack = []
      this.elseStack = []
      this.returningFromConditional = false
      this.lastCodeSeparator = null
      this.context = 'LockingScript'
      this.programCounter = 0
    }
    return this.context === 'UnlockingScript' ? this.unlockingScript : this.lockingScript
  }

  #opcodeForOperation(operation: ScriptChunk): number {
    const currentOpcode = operation.op
    if (currentOpcode === undefined) {
      this.#scriptEvaluationError(`Missing opcode in ${this.context} at pc=${this.programCounter}.`)
      return 0
    }
    if (operation.invalidLength === true) {
      this.#scriptEvaluationError(
        `Malformed push data in ${this.context} at pc=${this.programCounter}.`
      )
    }
    if (Array.isArray(operation.data) && operation.data.length > this.#maxPushSize()) {
      this.#scriptEvaluationError(
        `Data push > ${this.#maxPushSize()} bytes (pc=${this.programCounter}).`
      )
    }
    return currentOpcode
  }

  #enforceChronicleOnlyOpcode(currentOpcode: number): void {
    if (
      this.#hasExplicitFlags() &&
      !this.#isAfterGenesis() &&
      !this.#isAfterChronicle() &&
      (currentOpcode === OP.OP_2MUL ||
        currentOpcode === OP.OP_2DIV ||
        currentOpcode === OP.OP_VERIF ||
        currentOpcode === OP.OP_VERNOTIF)
    ) {
      this.#scriptEvaluationError(`${OP[currentOpcode] as string} is disabled until Chronicle.`)
    }
  }

  #executeDataPush(operation: ScriptChunk): void {
    if (this.#shouldEnforceMinimalData() && !isChunkMinimalPushHelper(operation)) {
      this.#scriptEvaluationError(
        `This data is not minimally-encoded. (PC: ${this.programCounter})`
      )
    }
    this.#pushStackCopy(Array.isArray(operation.data) ? operation.data : [])
  }

  #countExecutedOpcode(currentOpcode: number, isScriptExecuting: boolean): void {
    if (!isScriptExecuting || currentOpcode <= OP.OP_16) return
    this.executedOpCount++
    if (
      this.#hasExplicitFlags() &&
      !this.#isAfterGenesis() &&
      this.executedOpCount > maxOpsBeforeGenesis
    ) {
      this.#scriptEvaluationError(`Script executed more than ${maxOpsBeforeGenesis} opcodes.`)
    }
  }

  #skipUnavailablePreChronicleOpcode(currentOpcode: number, isScriptExecuting: boolean): boolean {
    if (!this.#hasExplicitFlags() || this.#isAfterChronicle()) return false
    if (
      isScriptExecuting &&
      (currentOpcode === OP.OP_SUBSTR ||
        currentOpcode === OP.OP_LEFT ||
        currentOpcode === OP.OP_RIGHT ||
        currentOpcode === OP.OP_LSHIFTNUM ||
        currentOpcode === OP.OP_RSHIFTNUM)
    ) {
      if (this.#hasFlag('DISCOURAGE_UPGRADABLE_NOPS')) {
        this.#scriptEvaluationError(
          `${OP[currentOpcode] as string} is discouraged by verification flags.`
        )
      }
      this.programCounter++
      return true
    }
    if (
      (isScriptExecuting || !this.#isAfterGenesis()) &&
      (currentOpcode === OP.OP_2MUL || currentOpcode === OP.OP_2DIV)
    ) {
      this.#scriptEvaluationError(`${OP[currentOpcode] as string} is disabled until Chronicle.`)
    }
    if (
      (isScriptExecuting || !this.#isAfterGenesis()) &&
      (currentOpcode === OP.OP_VER ||
        currentOpcode === OP.OP_VERIF ||
        currentOpcode === OP.OP_VERNOTIF)
    ) {
      this.#scriptEvaluationError(`${OP[currentOpcode] as string} is disabled until Chronicle.`)
    }
    if (
      !isScriptExecuting &&
      this.#isAfterGenesis() &&
      (currentOpcode === OP.OP_VERIF || currentOpcode === OP.OP_VERNOTIF)
    ) {
      this.programCounter++
      return true
    }
    return false
  }

  #enforceDiscouragedNop(currentOpcode: number, isScriptExecuting: boolean): void {
    const inactiveLocktime =
      currentOpcode === OP.OP_CHECKLOCKTIMEVERIFY &&
      (!this.#hasFlag('CHECKLOCKTIMEVERIFY') || this.#isAfterGenesis())
    const inactiveSequence =
      currentOpcode === OP.OP_CHECKSEQUENCEVERIFY &&
      (!this.#hasFlag('CHECKSEQUENCEVERIFY') || this.#isAfterGenesis())
    if (
      isScriptExecuting &&
      this.#hasFlag('DISCOURAGE_UPGRADABLE_NOPS') &&
      (currentOpcode === OP.OP_NOP1 ||
        inactiveLocktime ||
        inactiveSequence ||
        currentOpcode === OP.OP_NOP9 ||
        currentOpcode === OP.OP_NOP10)
    ) {
      this.#scriptEvaluationError(
        `${OP[currentOpcode] as string} is discouraged by verification flags.`
      )
    }
  }

  #verifyCheckLockTime(): void {
    if (!this.#hasFlag('CHECKLOCKTIMEVERIFY') || this.#isAfterGenesis()) return
    this.#requireStackItems(1, 'OP_CHECKLOCKTIMEVERIFY requires one stack item.')
    const required = this.#readLockTimeOperand(this.#stackTop())
    if (required < 0n) this.#scriptEvaluationError('Negative lock time.')
    const requiredIsHeight = required < BigInt(locktimeThreshold)
    const transactionIsHeight = this.lockTime < locktimeThreshold
    if (
      requiredIsHeight !== transactionIsHeight ||
      required > BigInt(this.lockTime) ||
      this.inputSequence === 0xffffffff
    ) {
      this.#scriptEvaluationError('OP_CHECKLOCKTIMEVERIFY lock time is unsatisfied.')
    }
  }

  #verifyCheckSequence(): void {
    if (!this.#hasFlag('CHECKSEQUENCEVERIFY') || this.#isAfterGenesis()) return
    this.#requireStackItems(
      1,
      'OP_CHECKSEQUENCEVERIFY requires at least one item to be on the stack.'
    )
    // BIP112 permits five bytes so the disable flag can be represented.
    const sequenceLock = this.#readLockTimeOperand(this.#stackTop())
    if (sequenceLock < 0n) {
      this.#scriptEvaluationError('OP_CHECKSEQUENCEVERIFY requires a non-negative lock time.')
    }
    if ((sequenceLock & BigInt(sequenceLocktimeDisableFlag)) !== 0n) return
    const sequence = BigInt(this.inputSequence >>> 0)
    const mask = BigInt(sequenceLocktimeTypeFlag | sequenceLocktimeMask)
    const required = sequenceLock & mask
    const actual = sequence & mask
    if (
      this.transactionVersion >>> 0 < 2 ||
      (sequence & BigInt(sequenceLocktimeDisableFlag)) !== 0n ||
      (required & BigInt(sequenceLocktimeTypeFlag)) !==
        (actual & BigInt(sequenceLocktimeTypeFlag)) ||
      required > actual
    ) {
      this.#scriptEvaluationError('OP_CHECKSEQUENCEVERIFY lock time is unsatisfied.')
    }
  }

  #advanceAfterStep(currentScript: Script): void {
    if (this.returningFromConditional && this.ifStack.length === 0) {
      this.programCounter = currentScript.chunks.length
    } else {
      this.programCounter++
    }
    if (
      this.#hasExplicitFlags() &&
      !this.#isAfterGenesis() &&
      this.stack.length + this.altStack.length > maxStackItemsBeforeGenesis
    ) {
      this.#scriptEvaluationError(`Stack item count has exceeded ${maxStackItemsBeforeGenesis}.`)
    }
  }

  step(): boolean {
    this.#enforceStepResourceLimits()
    const currentScript = this.#currentScriptForStep()
    if (this.programCounter >= currentScript.chunks.length) {
      return false
    }
    const operation = currentScript.chunks[this.programCounter]
    const currentOpcode = this.#opcodeForOperation(operation)
    const isScriptExecuting = !this.returningFromConditional && !this.ifStack.includes(false)
    this.#enforceChronicleOnlyOpcode(currentOpcode)

    if (isScriptExecuting && currentOpcode >= 0 && currentOpcode <= OP.OP_PUSHDATA4) {
      this.#executeDataPush(operation)
    } else if (isScriptExecuting || (currentOpcode >= OP.OP_IF && currentOpcode <= OP.OP_ENDIF)) {
      let buf: number[], buf1: number[], buf2: number[], buf3: number[]
      let x1: number[], x2: number[], x3: number[]
      let bn: BigNumber, bn1: BigNumber, bn2: BigNumber, bn3: BigNumber
      let n: number, size: number, fValue: boolean, fSuccess: boolean, subscript: Script
      let bufSig: number[], bufPubkey: number[]
      let sig: TransactionSignature, pubkey: PublicKey
      let i: number,
        ikey: number,
        isig: number,
        nKeysCount: number,
        nSigsCount: number,
        fOk: boolean

      this.#countExecutedOpcode(currentOpcode, isScriptExecuting)
      if (this.#skipUnavailablePreChronicleOpcode(currentOpcode, isScriptExecuting)) return true
      this.#enforceDiscouragedNop(currentOpcode, isScriptExecuting)

      switch (currentOpcode) {
        case OP.OP_VER: {
          // Node v1.2.0: pushes tx_version as a 4-byte little-endian integer (to_le encoding)
          const ver = this.transactionVersion
          this.#pushStack([
            ver & 0xff,
            (ver >>> 8) & 0xff,
            (ver >>> 16) & 0xff,
            (ver >>> 24) & 0xff
          ])
          break
        }
        case OP.OP_SUBSTR: {
          ;(() => {
            if (this.stack.length < 3)
              this.#scriptEvaluationError(
                'OP_SUBSTR requires at least three items to be on the stack.'
              )
            const len = this.#readSpliceOperand(this.#popStack())
            const offset = this.#readSpliceOperand(this.#popStack())
            buf = this.#popStack()
            const size = buf.length

            if (offset < 0 || offset >= size || len < 0 || len > size - offset) {
              this.#scriptEvaluationError(
                `OP_SUBSTR offset (${offset}) must be in range [0, ${size}) and length (${len}) must be in range [0, ${size - offset}]`
              )
            }

            this.#pushStack(buf.slice(offset, offset + len))
          })()
          break
        }
        case OP.OP_LEFT: {
          ;(() => {
            if (this.stack.length < 2)
              this.#scriptEvaluationError('OP_LEFT requires at least two items to be on the stack.')
            const len = this.#readSpliceOperand(this.#popStack())
            buf = this.#popStack()
            const size = buf.length

            if (len < 0 || len > size) {
              this.#scriptEvaluationError(`OP_LEFT length (${len}) must be in range [0, ${size}]`)
            }

            this.#pushStack(buf.slice(0, len))
          })()
          break
        }
        case OP.OP_RIGHT: {
          ;(() => {
            if (this.stack.length < 2)
              this.#scriptEvaluationError(
                'OP_RIGHT requires at least two items to be on the stack.'
              )
            const len = this.#readSpliceOperand(this.#popStack())
            buf = this.#popStack()
            const size = buf.length

            if (len < 0 || len > size) {
              this.#scriptEvaluationError(`OP_RIGHT length (${len}) must be in range [0, ${size}]`)
            }

            this.#pushStack(buf.slice(size - len))
          })()
          break
        }
        case OP.OP_LSHIFTNUM: {
          ;(() => {
            if (this.stack.length < 2)
              this.#scriptEvaluationError(
                'OP_LSHIFTNUM requires at least two items to be on the stack.'
              )
            const bits = this.#readScriptNumber(this.#popStack()).toBigInt()
            if (bits < 0) {
              this.#scriptEvaluationError('OP_LSHIFTNUM bits to shift must not be negative.')
            }
            if (bits > 0x7fffffffn) {
              this.#scriptEvaluationError('OP_LSHIFTNUM shift count exceeds INT_MAX.')
            }
            const value = this.#readScriptNumber(this.#popStack()).toBigInt()
            const maxBytes = this.#scriptNumMaxSize()
            if (maxBytes !== undefined && value !== 0n && bits >= BigInt(maxBytes) * 8n) {
              this.#scriptEvaluationError('script number overflow')
            }
            const resultBytes = new BigNumber(value << bits).toScriptNum()
            if (maxBytes !== undefined && resultBytes.length > maxBytes) {
              this.#scriptEvaluationError('script number overflow')
            }
            this.#pushStack(resultBytes)
          })()
          break
        }
        case OP.OP_RSHIFTNUM: {
          ;(() => {
            if (this.stack.length < 2)
              this.#scriptEvaluationError(
                'OP_RSHIFTNUM requires at least two items to be on the stack.'
              )
            const bits = this.#readScriptNumber(this.#popStack()).toBigInt()
            if (bits < 0) {
              this.#scriptEvaluationError('OP_RSHIFTNUM bits to shift must not be negative.')
            }
            if (bits > 0x7fffffffn) {
              this.#scriptEvaluationError('OP_RSHIFTNUM shift count exceeds INT_MAX.')
            }
            const value = this.#readScriptNumber(this.#popStack()).toBigInt()
            let resultBn: BigNumber
            if (value < 0) {
              resultBn = new BigNumber(-(-value >> bits))
            } else {
              resultBn = new BigNumber(value >> bits)
            }
            this.#pushStack(resultBn.toScriptNum())
          })()
          break
        }

        case OP.OP_1NEGATE:
          this.#pushStackCopy(SCRIPTNUM_NEG_1)
          break
        case OP.OP_0:
          this.#pushStackCopy(SCRIPTNUMS_0_TO_16[0])
          break
        case OP.OP_1:
        case OP.OP_2:
        case OP.OP_3:
        case OP.OP_4:
        case OP.OP_5:
        case OP.OP_6:
        case OP.OP_7:
        case OP.OP_8:
        case OP.OP_9:
        case OP.OP_10:
        case OP.OP_11:
        case OP.OP_12:
        case OP.OP_13:
        case OP.OP_14:
        case OP.OP_15:
        case OP.OP_16:
          n = currentOpcode - (OP.OP_1 - 1)
          this.#pushStackCopy(SCRIPTNUMS_0_TO_16[n])
          break

        case OP.OP_NOP:
        // OP_NOP1 (0xb0), OP_NOP9 (0xb8), OP_NOP10 (0xb9) are the only defined upgrade-NOP slots
        // in node v1.2.0. All other values above 0xb9 are FIRST_UNDEFINED_OP_VALUE and invalid.
        // falls through
        case OP.OP_NOP1:
          break
        case OP.OP_CHECKLOCKTIMEVERIFY:
          this.#verifyCheckLockTime()
          break
        case OP.OP_CHECKSEQUENCEVERIFY:
          this.#verifyCheckSequence()
          break
        case OP.OP_NOP9:
        case OP.OP_NOP10:
          break

        case OP.OP_VERIF:
        case OP.OP_VERNOTIF:
          ;(() => {
            fValue = false
            if (isScriptExecuting) {
              if (this.stack.length < 1)
                this.#scriptEvaluationError(
                  'OP_VERIF and OP_VERNOTIF require at least one item on the stack when they are used!'
                )
              buf1 = this.#popStack()
              // Node v1.2.0: compares against 4-byte little-endian tx_version (only matches when item is exactly 4 bytes)
              if (buf1.length === 4) {
                const ver = this.transactionVersion
                buf2 = [ver & 0xff, (ver >>> 8) & 0xff, (ver >>> 16) & 0xff, (ver >>> 24) & 0xff]
                fValue = compareNumberArrays(buf1, buf2)
              }
              if (currentOpcode === OP.OP_VERNOTIF) fValue = !fValue
            }
            this.ifStack.push(fValue)
            this.elseStack.push(false)
          })()
          break
        case OP.OP_IF:
        case OP.OP_NOTIF:
          ;(() => {
            fValue = false
            if (isScriptExecuting) {
              if (this.stack.length < 1)
                this.#scriptEvaluationError(
                  'OP_IF and OP_NOTIF require at least one item on the stack when they are used!'
                )
              buf = this.#popStack()
              if (
                this.#hasFlag('MINIMALIF') &&
                this.#enforceNonMalleability() &&
                buf.length > 0 &&
                !(buf.length === 1 && buf[0] === 1)
              ) {
                this.#scriptEvaluationError('OP_IF and OP_NOTIF require minimal truth values.')
              }
              fValue = this.#castToBool(buf)
              if (currentOpcode === OP.OP_NOTIF) fValue = !fValue
            }
            this.ifStack.push(fValue)
            this.elseStack.push(false)
          })()
          break
        case OP.OP_ELSE:
          ;(() => {
            if (this.ifStack.length === 0)
              this.#scriptEvaluationError('OP_ELSE requires a preceeding OP_IF.')
            if (
              this.#hasExplicitFlags() &&
              this.#isAfterGenesis() &&
              this.elseStack.at(-1) === true
            ) {
              this.#scriptEvaluationError(
                'OP_ELSE may only be used once for each OP_IF or OP_NOTIF after Genesis.'
              )
            }
            this.elseStack[this.elseStack.length - 1] = true
            this.ifStack[this.ifStack.length - 1] = this.ifStack.at(-1) !== true
          })()
          break
        case OP.OP_ENDIF:
          ;(() => {
            if (this.ifStack.length === 0)
              this.#scriptEvaluationError('OP_ENDIF requires a preceeding OP_IF.')
            this.ifStack.pop()
            this.elseStack.pop()
          })()
          break
        case OP.OP_VERIFY:
          ;(() => {
            if (this.stack.length < 1)
              this.#scriptEvaluationError(
                'OP_VERIFY requires at least one item to be on the stack.'
              )
            buf1 = this.#stackTop()
            fValue = this.#castToBool(buf1)
            if (!fValue)
              this.#scriptEvaluationError('OP_VERIFY requires the top stack value to be truthy.')
            this.#popStack()
          })()
          break
        case OP.OP_RETURN:
          ;(() => {
            if (this.#hasExplicitFlags() && !this.#isAfterGenesis()) {
              this.#scriptEvaluationError('OP_RETURN is invalid before Genesis.')
            }
            if (this.ifStack.length > 0) {
              this.returningFromConditional = true
            } else {
              if (this.context === 'UnlockingScript')
                this.programCounter = this.unlockingScript.chunks.length
              else this.programCounter = this.lockingScript.chunks.length
              this.programCounter-- // To counteract the final increment and ensure loop termination
            }
          })()
          break

        case OP.OP_TOALTSTACK:
          this.#requireStackItems(1, 'OP_TOALTSTACK requires at oeast one item to be on the stack.')
          this.#pushAltStack(this.#popStack())
          break
        case OP.OP_FROMALTSTACK:
          this.#requireAltStackItems(
            1,
            'OP_FROMALTSTACK requires at least one item to be on the stack.'
          ) // "stack" here means altstack
          this.#pushStack(this.#popAltStack())
          break
        case OP.OP_2DROP:
          this.#requireStackItems(2, 'OP_2DROP requires at least two items to be on the stack.')
          this.#popStack()
          this.#popStack()
          break
        case OP.OP_2DUP:
          this.#requireStackItems(2, 'OP_2DUP requires at least two items to be on the stack.')
          buf1 = this.#stackTop(-2)
          buf2 = this.#stackTop(-1)
          this.#pushStackCopy(buf1)
          this.#pushStackCopy(buf2)
          break
        case OP.OP_3DUP:
          this.#requireStackItems(3, 'OP_3DUP requires at least three items to be on the stack.')
          buf1 = this.#stackTop(-3)
          buf2 = this.#stackTop(-2)
          buf3 = this.#stackTop(-1)
          this.#pushStackCopy(buf1)
          this.#pushStackCopy(buf2)
          this.#pushStackCopy(buf3)
          break
        case OP.OP_2OVER:
          this.#requireStackItems(4, 'OP_2OVER requires at least four items to be on the stack.')
          buf1 = this.#stackTop(-4)
          buf2 = this.#stackTop(-3)
          this.#pushStackCopy(buf1)
          this.#pushStackCopy(buf2)
          break
        case OP.OP_2ROT: {
          this.#requireStackItems(6, 'OP_2ROT requires at least six items to be on the stack.')
          const rot6 = this.#popStack()
          const rot5 = this.#popStack()
          const rot4 = this.#popStack()
          const rot3 = this.#popStack()
          const rot2 = this.#popStack()
          const rot1 = this.#popStack()
          this.#pushStack(rot3)
          this.#pushStack(rot4)
          this.#pushStack(rot5)
          this.#pushStack(rot6)
          this.#pushStack(rot1)
          this.#pushStack(rot2)
          break
        }
        case OP.OP_2SWAP: {
          this.#requireStackItems(4, 'OP_2SWAP requires at least four items to be on the stack.')
          const swap4 = this.#popStack()
          const swap3 = this.#popStack()
          const swap2 = this.#popStack()
          const swap1 = this.#popStack()
          this.#pushStack(swap3)
          this.#pushStack(swap4)
          this.#pushStack(swap1)
          this.#pushStack(swap2)
          break
        }
        case OP.OP_IFDUP:
          ;(() => {
            this.#requireStackItems(1, 'OP_IFDUP requires at least one item to be on the stack.')
            buf1 = this.#stackTop()
            if (this.#castToBool(buf1)) {
              this.#pushStackCopy(buf1)
            }
          })()
          break
        case OP.OP_DEPTH:
          this.#pushStack(new BigNumber(this.stack.length).toScriptNum())
          break
        case OP.OP_DROP:
          this.#requireStackItems(1, 'OP_DROP requires at least one item to be on the stack.')
          this.#popStack()
          break
        case OP.OP_DUP:
          this.#requireStackItems(1, 'OP_DUP requires at least one item to be on the stack.')
          this.#pushStackCopy(this.#stackTop())
          break
        case OP.OP_NIP:
          this.#requireStackItems(2, 'OP_NIP requires at least two items to be on the stack.')
          buf2 = this.#popStack()
          this.#popStack()
          this.#pushStack(buf2)
          break
        case OP.OP_OVER:
          this.#requireStackItems(2, 'OP_OVER requires at least two items to be on the stack.')
          this.#pushStackCopy(this.#stackTop(-2))
          break
        case OP.OP_PICK:
        case OP.OP_ROLL: {
          ;(() => {
            this.#requireStackItems(
              2,
              `${OP[currentOpcode] as string} requires at least two items to be on the stack.`
            )
            bn = this.#readScriptNumber(this.#popStack())
            const nBigInt = bn.toBigInt()
            if (nBigInt < 0n || nBigInt >= BigInt(this.stack.length)) {
              this.#scriptEvaluationError(
                `${OP[currentOpcode] as string} requires the top stack element to be 0 or a positive number less than the current size of the stack.`
              )
            }
            const nIndex = Number(nBigInt)
            const itemToMoveOrCopy = this.stack[this.stack.length - 1 - nIndex]
            if (currentOpcode === OP.OP_ROLL) {
              this.stack.splice(this.stack.length - 1 - nIndex, 1)
              this.stackMem -= itemToMoveOrCopy.length
              this.#pushStack(itemToMoveOrCopy)
            } else {
              // OP_PICK
              this.#pushStackCopy(itemToMoveOrCopy)
            }
          })()
          break
        }
        case OP.OP_ROT:
          this.#requireStackItems(3, 'OP_ROT requires at least three items to be on the stack.')
          x3 = this.#popStack()
          x2 = this.#popStack()
          x1 = this.#popStack()
          this.#pushStack(x2)
          this.#pushStack(x3)
          this.#pushStack(x1)
          break
        case OP.OP_SWAP:
          this.#requireStackItems(2, 'OP_SWAP requires at least two items to be on the stack.')
          x2 = this.#popStack()
          x1 = this.#popStack()
          this.#pushStack(x2)
          this.#pushStack(x1)
          break
        case OP.OP_TUCK:
          this.#requireStackItems(2, 'OP_TUCK requires at least two items to be on the stack.')
          buf1 = this.#stackTop(-1) // Top element (x2)
          // stack is [... rest, x1, x2]
          // We want [... rest, x2_copy, x1, x2]
          this.#ensureStackMem(buf1.length)
          this.stack.splice(-2, 0, buf1.slice()) // Insert copy of x2 before x1
          this.stackMem += buf1.length // Account for the new copy
          break
        case OP.OP_SIZE:
          this.#requireStackItems(1, 'OP_SIZE requires at least one item to be on the stack.')
          this.#pushStack(new BigNumber(this.#stackTop().length).toScriptNum())
          break

        case OP.OP_AND:
        case OP.OP_OR:
        case OP.OP_XOR: {
          ;(() => {
            this.#requireStackItems(
              2,
              `${OP[currentOpcode] as string} requires at least two items on the stack.`
            )
            buf2 = this.#popStack()
            buf1 = this.#popStack()
            if (buf1.length !== buf2.length)
              this.#scriptEvaluationError(
                `${OP[currentOpcode] as string} requires the top two stack items to be the same size.`
              )

            const resultBufBitwiseOp = Array.from({ length: buf1.length }, () => 0)
            for (let k = 0; k < buf1.length; k++) {
              if (currentOpcode === OP.OP_AND) resultBufBitwiseOp[k] = buf1[k] & buf2[k]
              else if (currentOpcode === OP.OP_OR) resultBufBitwiseOp[k] = buf1[k] | buf2[k]
              else resultBufBitwiseOp[k] = buf1[k] ^ buf2[k]
            }
            this.#pushStack(resultBufBitwiseOp)
          })()
          break
        }
        case OP.OP_INVERT: {
          ;(() => {
            this.#requireStackItems(1, 'OP_INVERT requires at least one item to be on the stack.')
            buf = this.#popStack()
            const invertedBufOp = Array.from({ length: buf.length }, () => 0)
            for (let k = 0; k < buf.length; k++) {
              invertedBufOp[k] = ~buf[k] & 0xff
            }
            this.#pushStack(invertedBufOp)
          })()
          break
        }
        case OP.OP_LSHIFT:
        case OP.OP_RSHIFT: {
          ;(() => {
            this.#requireStackItems(
              2,
              `${OP[currentOpcode] as string} requires at least two items to be on the stack.`
            )
            bn2 = this.#readScriptNumber(this.#popStack()) // n (shift amount)
            buf1 = this.#popStack() // value to shift
            const shiftBits = bn2.toBigInt()
            if (shiftBits < 0n)
              this.#scriptEvaluationError(
                `${OP[currentOpcode] as string} requires the top item on the stack not to be negative.`
              )
            if (buf1.length === 0) {
              this.#pushStack([])
              return
            }
            // Byte shifts retain their input width. The node returns zero once
            // every bit has shifted out; avoid constructing a huge BigInt first.
            if (shiftBits >= BigInt(buf1.length) * 8n) {
              this.#pushStack(Array.from({ length: buf1.length }, () => 0))
              return
            }
            bn1 = new BigNumber(buf1)
            let shiftedBn: BigNumber
            if (currentOpcode === OP.OP_LSHIFT) {
              shiftedBn = bn1.ushln(shiftBits)
              // Truncate to original byte length by masking off the overflow MSBs
              const mask = new BigNumber(1).ushln(buf1.length * 8).isubn(1)
              shiftedBn = shiftedBn.iand(mask)
            } else {
              shiftedBn = bn1.ushrn(shiftBits)
            }

            const shiftedArr = shiftedBn.toArray('be', buf1.length)
            this.#pushStack(shiftedArr)
          })()
          break
        }
        case OP.OP_EQUAL:
        case OP.OP_EQUALVERIFY:
          ;(() => {
            this.#requireStackItems(
              2,
              `${OP[currentOpcode] as string} requires at least two items to be on the stack.`
            )
            buf2 = this.#popStack()
            buf1 = this.#popStack()
            fValue = compareNumberArrays(buf1, buf2)
            this.#pushStack(fValue ? [1] : [])
            if (currentOpcode === OP.OP_EQUALVERIFY) {
              if (!fValue)
                this.#scriptEvaluationError(
                  'OP_EQUALVERIFY requires the top two stack items to be equal.'
                )
              this.#popStack()
            }
          })()
          break

        case OP.OP_1ADD:
        case OP.OP_1SUB:
        case OP.OP_2MUL:
        case OP.OP_2DIV:
        case OP.OP_NEGATE:
        case OP.OP_ABS:
        case OP.OP_NOT:
        case OP.OP_0NOTEQUAL:
          ;(() => {
            this.#requireStackItems(
              1,
              `${OP[currentOpcode] as string} requires at least one item to be on the stack.`
            )
            bn = this.#readScriptNumber(this.#popStack())
            switch (currentOpcode) {
              case OP.OP_1ADD:
                bn = bn.add(new BigNumber(1))
                break
              case OP.OP_1SUB:
                bn = bn.sub(new BigNumber(1))
                break
              case OP.OP_2MUL:
                bn = bn.mul(new BigNumber(2))
                break
              case OP.OP_2DIV:
                bn = bn.div(new BigNumber(2))
                break
              case OP.OP_NEGATE:
                bn = bn.neg()
                break
              case OP.OP_ABS:
                if (bn.isNeg()) bn = bn.neg()
                break
              case OP.OP_NOT:
                bn = new BigNumber(bn.cmpn(0) === 0 ? 1 : 0)
                break
              case OP.OP_0NOTEQUAL:
                bn = new BigNumber(bn.cmpn(0) === 0 ? 0 : 1)
                break
            }
            this.#pushStack(bn.toScriptNum())
          })()
          break
        case OP.OP_ADD:
        case OP.OP_SUB:
        case OP.OP_MUL:
        case OP.OP_DIV:
        case OP.OP_MOD:
        case OP.OP_BOOLAND:
        case OP.OP_BOOLOR:
        case OP.OP_NUMEQUAL:
        case OP.OP_NUMEQUALVERIFY:
        case OP.OP_NUMNOTEQUAL:
        case OP.OP_LESSTHAN:
        case OP.OP_GREATERTHAN:
        case OP.OP_LESSTHANOREQUAL:
        case OP.OP_GREATERTHANOREQUAL:
        case OP.OP_MIN:
        case OP.OP_MAX: {
          ;(() => {
            this.#requireStackItems(
              2,
              `${OP[currentOpcode] as string} requires at least two items to be on the stack.`
            )
            buf2 = this.#popStack()
            buf1 = this.#popStack()
            bn2 = this.#readScriptNumber(buf2)
            bn1 = this.#readScriptNumber(buf1)
            const predictedLen = (() => {
              switch (currentOpcode) {
                case OP.OP_MUL:
                  return bn1.byteLength() + bn2.byteLength()
                case OP.OP_ADD:
                case OP.OP_SUB:
                  return Math.max(bn1.byteLength(), bn2.byteLength()) + 1
                default:
                  return Math.max(bn1.byteLength(), bn2.byteLength())
              }
            })()
            this.#ensureStackMem(predictedLen)
            const resultBnArithmetic = (() => {
              switch (currentOpcode) {
                case OP.OP_ADD:
                  return bn1.add(bn2)
                case OP.OP_SUB:
                  return bn1.sub(bn2)
                case OP.OP_MUL:
                  return bn1.mul(bn2)
                case OP.OP_DIV:
                  if (bn2.cmpn(0) === 0)
                    this.#scriptEvaluationError('OP_DIV cannot divide by zero!')
                  return bn1.div(bn2)
                case OP.OP_MOD:
                  if (bn2.cmpn(0) === 0)
                    this.#scriptEvaluationError('OP_MOD cannot divide by zero!')
                  return bn1.mod(bn2)
                case OP.OP_BOOLAND:
                  return scriptBooleanAnd(bn1.cmpn(0) !== 0, bn2.cmpn(0) !== 0)
                case OP.OP_BOOLOR:
                  return scriptBooleanOr(bn1.cmpn(0) !== 0, bn2.cmpn(0) !== 0)
                case OP.OP_NUMEQUAL:
                case OP.OP_NUMEQUALVERIFY:
                  return scriptBoolean(bn1.cmp(bn2) === 0)
                case OP.OP_NUMNOTEQUAL:
                  return scriptBoolean(bn1.cmp(bn2) !== 0)
                case OP.OP_LESSTHAN:
                  return scriptBoolean(bn1.cmp(bn2) < 0)
                case OP.OP_GREATERTHAN:
                  return scriptBoolean(bn1.cmp(bn2) > 0)
                case OP.OP_LESSTHANOREQUAL:
                  return scriptBoolean(bn1.cmp(bn2) <= 0)
                case OP.OP_GREATERTHANOREQUAL:
                  return scriptBoolean(bn1.cmp(bn2) >= 0)
                case OP.OP_MIN:
                  return smallerBigNumber(bn1, bn2)
                case OP.OP_MAX:
                  return largerBigNumber(bn1, bn2)
                default:
                  return new BigNumber(0)
              }
            })()
            this.#pushStack(resultBnArithmetic.toScriptNum())
            if (currentOpcode === OP.OP_NUMEQUALVERIFY) {
              if (!this.#castToBool(this.#stackTop()))
                this.#scriptEvaluationError(
                  'OP_NUMEQUALVERIFY requires the top stack item to be truthy.'
                )
              this.#popStack()
            }
          })()
          break
        }
        case OP.OP_WITHIN:
          this.#requireStackItems(3, 'OP_WITHIN requires at least three items to be on the stack.')
          bn3 = this.#readScriptNumber(this.#popStack()) // max
          bn2 = this.#readScriptNumber(this.#popStack()) // min
          bn1 = this.#readScriptNumber(this.#popStack()) // x
          fValue = bn1.cmp(bn2) >= 0 && bn1.cmp(bn3) < 0
          this.#pushStack(fValue ? [1] : [])
          break

        case OP.OP_RIPEMD160:
        case OP.OP_SHA1:
        case OP.OP_SHA256:
        case OP.OP_HASH160:
        case OP.OP_HASH256: {
          ;(() => {
            this.#requireStackItems(
              1,
              `${OP[currentOpcode] as string} requires at least one item to be on the stack.`
            )
            buf = this.#popStack()
            let hashResult: number[] = [] // Initialize to empty, to satisfy TS compiler
            if (currentOpcode === OP.OP_RIPEMD160) hashResult = ripemd160(buf)
            else if (currentOpcode === OP.OP_SHA1) hashResult = sha1(buf)
            else if (currentOpcode === OP.OP_SHA256) hashResult = sha256(buf)
            else if (currentOpcode === OP.OP_HASH160) hashResult = hash160(buf)
            else if (currentOpcode === OP.OP_HASH256) hashResult = hash256(buf)
            this.#pushStack(hashResult)
          })()
          break
        }
        case OP.OP_CODESEPARATOR:
          this.lastCodeSeparator = this.programCounter
          break
        case OP.OP_CHECKSIG:
        case OP.OP_CHECKSIGVERIFY: {
          ;(() => {
            this.#requireStackItems(
              2,
              `${OP[currentOpcode] as string} requires at least two items to be on the stack.`
            )
            bufPubkey = this.#popStack()
            bufSig = this.#popStack()

            if (!this.#checkSignatureEncoding(bufSig) || !this.#checkPublicKeyEncoding(bufPubkey)) {
              // Error already thrown by helpers
              this.#scriptEvaluationError(
                `${OP[currentOpcode] as string} requires correct encoding for the public key and signature.`
              ) // Fallback, should be unreachable
            }

            fSuccess = (() => {
              if (bufSig.length === 0) return false
              try {
                sig = this.#parseChecksigSignature(bufSig)

                const scriptForChecksig: Script =
                  this.context === 'UnlockingScript' ? this.unlockingScript : this.lockingScript
                let scriptCodeChunks = scriptForChecksig.chunks.slice(
                  this.lastCodeSeparator === null ? 0 : this.lastCodeSeparator + 1
                )
                // When an OP_CODESEPARATOR appears in the unlocking script, the CHECKSIG subscript
                // continues across the unlock/lock boundary into the full locking script (legacy
                // combined-script semantics; matches BSV node consensus). Without this, signatures
                // taken over such a subscript (e.g. OP_PUSH_TX-style contracts) are wrongly rejected.
                if (this.context === 'UnlockingScript') {
                  scriptCodeChunks = scriptCodeChunks.concat(this.lockingScript.chunks)
                }
                subscript = new Script(scriptCodeChunks)
                if (
                  (sig.scope & TransactionSignature.SIGHASH_FORKID) === 0 ||
                  (this.#hasExplicitFlags() && !this.#hasFlag('SIGHASH_FORKID'))
                ) {
                  subscript.findAndDelete(new Script().writeBin(bufSig))
                }

                pubkey = PublicKey.fromDER(bufPubkey)
                return this.#verifySignature(sig, pubkey, subscript)
              } catch {
                return false
              }
            })()

            if (
              !fSuccess &&
              this.#hasFlag('NULLFAIL') &&
              this.#enforceNonMalleability() &&
              bufSig.length > 0
            ) {
              this.#scriptEvaluationError(
                `${OP[currentOpcode] as string} requires failing signatures to be empty.`
              )
            }
            this.#pushStack(fSuccess ? [1] : [])
            if (currentOpcode === OP.OP_CHECKSIGVERIFY) {
              if (!fSuccess)
                this.#scriptEvaluationError(
                  'OP_CHECKSIGVERIFY requires that a valid signature is provided.'
                )
              this.#popStack()
            }
          })()
          break
        }
        case OP.OP_CHECKMULTISIG:
        case OP.OP_CHECKMULTISIGVERIFY: {
          ;(() => {
            i = 1
            if (this.stack.length < i) {
              this.#scriptEvaluationError(
                `${OP[currentOpcode] as string} requires at least 1 item for nKeys.`
              )
            }

            const nKeysCountBN = this.#readScriptNumber(this.#stackTop(-i))
            const nKeysCountBigInt = nKeysCountBN.toBigInt()
            const multisigKeyLimitBigInt =
              this.#hasExplicitFlags() && !this.#isAfterGenesis()
                ? BigInt(maxMultisigKeyCountBeforeGenesis)
                : maxMultisigKeyCountBigInt
            if (nKeysCountBigInt < 0n || nKeysCountBigInt > multisigKeyLimitBigInt) {
              this.#scriptEvaluationError(
                `${OP[currentOpcode] as string} requires a key count between 0 and ${multisigKeyLimitBigInt.toString()}.`
              )
            }
            nKeysCount = Number(nKeysCountBigInt)
            const declaredKeyCount = nKeysCount
            ikey = ++i
            i += nKeysCount

            if (this.stack.length < i) {
              this.#scriptEvaluationError(
                `${OP[currentOpcode] as string} stack too small for nKeys and keys. Need ${i}, have ${this.stack.length}.`
              )
            }

            const nSigsCountBN = this.#readScriptNumber(this.#stackTop(-i))
            const nSigsCountBigInt = nSigsCountBN.toBigInt()
            if (nSigsCountBigInt < 0n || nSigsCountBigInt > BigInt(nKeysCount)) {
              this.#scriptEvaluationError(
                `${OP[currentOpcode] as string} requires the number of signatures to be no greater than the number of keys.`
              )
            }
            nSigsCount = Number(nSigsCountBigInt)
            const declaredSigCount = nSigsCount
            isig = ++i
            i += nSigsCount
            if (this.stack.length < i) {
              this.#scriptEvaluationError(
                `${OP[currentOpcode] as string} stack too small for N, keys, M, sigs, and dummy. Need ${i}, have ${this.stack.length}.`
              )
            }

            const baseScriptCMS =
              this.context === 'UnlockingScript' ? this.unlockingScript : this.lockingScript
            const subscriptChunksCMS = baseScriptCMS.chunks.slice(
              this.lastCodeSeparator === null ? 0 : this.lastCodeSeparator + 1
            )
            subscript = new Script(subscriptChunksCMS)

            let hasNonEmptySignature = false
            for (let k = 0; k < nSigsCount; k++) {
              bufSig = this.#stackTop(-isig - k) // Sigs are closer to top than keys
              if (bufSig.length > 0) hasNonEmptySignature = true
              if (
                (bufSig.at(-1)! & TransactionSignature.SIGHASH_FORKID) === 0 ||
                (this.#hasExplicitFlags() && !this.#hasFlag('SIGHASH_FORKID'))
              ) {
                subscript.findAndDelete(new Script().writeBin(bufSig))
              }
            }

            ;(() => {
              fSuccess = true
              while (fSuccess && nSigsCount > 0) {
                if (nKeysCount === 0) {
                  // No more keys to check against but still sigs left
                  fSuccess = false
                  break
                }
                bufSig = this.#stackTop(-isig)
                bufPubkey = this.#stackTop(-ikey)

                if (
                  !this.#checkSignatureEncoding(bufSig) ||
                  !this.#checkPublicKeyEncoding(bufPubkey)
                ) {
                  this.#scriptEvaluationError(
                    `${OP[currentOpcode] as string} requires correct encoding for the public key and signature.`
                  )
                }

                fOk = false
                if (bufSig.length > 0) {
                  try {
                    sig = this.#parseChecksigSignature(bufSig)
                    pubkey = PublicKey.fromDER(bufPubkey)
                    fOk = this.#verifySignature(sig, pubkey, subscript)
                  } catch {
                    fOk = false
                  }
                }

                if (fOk) {
                  isig++
                  nSigsCount--
                }
                ikey++
                nKeysCount--

                if (nSigsCount > nKeysCount) {
                  fSuccess = false
                }
              }
            })()

            ;(() => {
              if (
                !fSuccess &&
                this.#hasFlag('NULLFAIL') &&
                this.#enforceNonMalleability() &&
                hasNonEmptySignature
              ) {
                this.#scriptEvaluationError(
                  `${OP[currentOpcode] as string} requires failing signatures to be empty.`
                )
              }

              // Correct total items consumed by op (N_val, keys, M_val, sigs, dummy)
              const itemsConsumedByOp =
                1 + // N_val
                declaredKeyCount + // keys
                1 + // M_val
                declaredSigCount + // sigs
                1 // dummy

              let popCount = itemsConsumedByOp - 1 // Pop all except dummy
              while (popCount > 0) {
                this.#popStack()
                popCount--
              }

              // Check and pop dummy
              this.#requireStackItems(
                1,
                `${OP[currentOpcode] as string} requires an extra item (dummy) to be on the stack.`
              )
              const dummyBuf = this.#popStack()
              if (this.#shouldEnforceNullDummy() && dummyBuf.length > 0) {
                // SCRIPT_VERIFY_NULLDUMMY
                this.#scriptEvaluationError(
                  `${OP[currentOpcode] as string} requires the extra stack item (dummy) to be empty.`
                )
              }

              this.#pushStack(fSuccess ? [1] : [])
              if (currentOpcode === OP.OP_CHECKMULTISIGVERIFY) {
                if (!fSuccess)
                  this.#scriptEvaluationError(
                    'OP_CHECKMULTISIGVERIFY requires that a sufficient number of valid signatures are provided.'
                  )
                this.#popStack()
              }
            })()
          })()
          break
        }

        case OP.OP_CAT: {
          ;(() => {
            this.#requireStackItems(2, 'OP_CAT requires at least two items to be on the stack.')
            buf2 = this.#popStack()
            buf1 = this.#popStack()
            const catResult = buf1.concat(buf2)
            if (catResult.length > this.#maxPushSize())
              this.#scriptEvaluationError(
                `It's not currently possible to push data larger than ${this.#maxPushSize()} bytes.`
              )
            this.#pushStack(catResult)
          })()
          break
        }
        case OP.OP_SPLIT: {
          ;(() => {
            this.#requireStackItems(2, 'OP_SPLIT requires at least two items to be on the stack.')
            const posBuf = this.#popStack()
            const dataToSplit = this.#popStack()

            // bitcoin-sv v1.2.3 bounds the position by INT32_MAX as well as by
            // the element size (a post-Genesis element may exceed INT32_MAX bytes).
            const splitIndexBigInt = this.#readScriptNumber(posBuf).toBigInt()
            if (
              splitIndexBigInt < 0n ||
              splitIndexBigInt > int32Max ||
              splitIndexBigInt > BigInt(dataToSplit.length)
            ) {
              this.#scriptEvaluationError(
                'OP_SPLIT requires the first stack item to be a non-negative number no greater than INT32_MAX and less than or equal to the size of the second-from-top stack item.'
              )
            }
            const splitIndex = Number(splitIndexBigInt)

            this.#pushStack(dataToSplit.slice(0, splitIndex))
            this.#pushStack(dataToSplit.slice(splitIndex))
          })()
          break
        }
        case OP.OP_NUM2BIN: {
          ;(() => {
            this.#requireStackItems(2, 'OP_NUM2BIN requires at least two items to be on the stack.')

            const sizeBigInt = this.#readScriptNumber(this.#popStack()).toBigInt()
            const maxPushSize = this.#maxPushSize()
            if (
              (Number.isFinite(maxPushSize) && sizeBigInt > BigInt(maxPushSize)) ||
              sizeBigInt < 0n
            ) {
              // size can be 0
              this.#scriptEvaluationError(
                `It's not currently possible to push data larger than ${maxPushSize} bytes or negative size.`
              )
            }
            if (sizeBigInt > maxNodeNum2BinSize) {
              this.#scriptEvaluationError('OP_NUM2BIN size exceeds the node int32 push limit.')
            }
            // A caller-supplied local budget must be checked before Array.from;
            // #pushStack would otherwise check only after the allocation.
            if (this.hasExplicitMemoryLimit && Number.isFinite(this.memoryLimit)) {
              const allocationLimit = Math.max(0, Math.floor(this.memoryLimit))
              if (sizeBigInt > BigInt(allocationLimit)) {
                throw new ScriptResourceLimitError('element-size', allocationLimit, sizeBigInt)
              }
            }
            size = Number(sizeBigInt)

            let rawnum = this.#popStack() // This is the number to convert
            rawnum = minimallyEncode(rawnum) // Get its minimal scriptnum form

            if (rawnum.length > size) {
              this.#scriptEvaluationError(
                'OP_NUM2BIN requires that the size expressed in the top stack item is large enough to hold the value expressed in the second-from-top stack item.'
              )
            }

            if (rawnum.length === size) {
              this.#pushStack(rawnum)
              return
            }

            const resultN2B = Array.from({ length: size }, () => 0x00)
            let signbit = 0x00

            if (rawnum.length > 0) {
              signbit = rawnum.at(-1)! & 0x80 // Store sign bit
              rawnum[rawnum.length - 1] &= 0x7f // Remove sign bit for padding
            }

            // Copy rawnum (now positive magnitude) into the result
            for (let k = 0; k < rawnum.length; k++) {
              resultN2B[k] = rawnum[k]
            }

            // If the original number was negative, the sign bit must be set on the new MSB
            if (signbit !== 0) {
              resultN2B[size - 1] |= 0x80
            }
            this.#pushStack(resultN2B)
          })()
          break
        }
        case OP.OP_BIN2NUM: {
          ;(() => {
            this.#requireStackItems(1, 'OP_BIN2NUM requires at least one item to be on the stack.')
            buf1 = this.#popStack()
            const b2nResult = minimallyEncode(buf1)
            if (!isMinimallyEncodedHelper(b2nResult)) {
              this.#scriptEvaluationError('OP_BIN2NUM requires that the resulting number is valid.')
            }
            this.#pushStack(b2nResult)
          })()
          break
        }

        default:
          this.#scriptEvaluationError(
            `Invalid opcode ${currentOpcode} (pc=${this.programCounter}).`
          )
      }
    }

    this.#advanceAfterStep(currentScript)
    return true
  }

  /**
   * @method validate
   * Validates the spend action by interpreting the locking and unlocking scripts.
   * @param {SpendVerificationContext} context - Optional explicit consensus or
   *        policy context. Its explicit flags also apply in TypeScript.
   * @returns {boolean} Returns true when the spend is valid.
   * @throws {ScriptEvaluationError} If script validation fails.
   * @throws {ScriptResourceLimitError} If a local interpreter resource is
   *         exhausted before validity can be determined.
   * @example
   * spend.validate()
   * console.log("Spend is valid!")
   */
  validate(context?: SpendVerificationContext): boolean {
    const verifier = scriptVerificationBackend()
    const spend = this.#snapshotForVerifier()
    const ownedContext =
      context === undefined ? undefined : snapshotSpendVerificationContext(context)
    const flags = parseSpendVerificationFlags(ownedContext?.verifyFlags)
    if (
      verifier?.verifySpendSync !== undefined &&
      (verifier.isReady?.() ?? true) &&
      (ownedContext === undefined
        ? verifier.shouldVerifySpend?.(spend)
        : verifier.shouldVerifySpend?.(spend, ownedContext)) !== false
    ) {
      const valid =
        ownedContext === undefined
          ? verifier.verifySpendSync(spend)
          : verifier.verifySpendSync(spend, ownedContext)
      if (valid !== true) {
        this.#scriptEvaluationError('The selected script-verification backend rejected the spend.')
      }
      return true
    }
    // The backend only sees the owned snapshot. If it declines (or is not
    // installed), validate the original locally owned Spend so malformed
    // pushdata markers and caller-owned signature-hash caches retain their
    // established semantics.
    return this.#validateJavaScriptWithFlags(flags)
  }

  #validateJavaScriptWithFlags(flags: Set<string> | undefined): boolean {
    if (flags === undefined) return this.validateJavaScript()
    const original = this.verifyFlags
    this.verifyFlags = flags
    try {
      return this.validateJavaScript()
    } finally {
      this.verifyFlags = original
    }
  }

  /**
   * Runs the original TypeScript interpreter explicitly, bypassing any
   * registered optional backend.
   */
  validateJavaScript(): boolean {
    this.reset()
    if (this.#shouldEnforceSigPushOnly() && !this.unlockingScript.isPushOnly()) {
      this.#scriptEvaluationError(
        'Unlocking scripts can only contain push operations, and no other opcodes.'
      )
    }

    const originalLockingScript = this.lockingScript
    const shouldEvaluateP2SH =
      this.#hasFlag('P2SH') &&
      !this.#isAfterGenesis() &&
      this.#isP2SHLockingScript(this.lockingScript)

    if (shouldEvaluateP2SH && !this.unlockingScript.isPushOnly()) {
      this.#scriptEvaluationError('P2SH unlocking scripts can only contain push operations.')
    }

    this.#runScript('UnlockingScript')
    const stackAfterUnlockingScript = this.stack.map(item => item.slice())

    this.#runScript('LockingScript')
    this.#requireTruthyTopStack()

    try {
      if (shouldEvaluateP2SH) {
        if (stackAfterUnlockingScript.length === 0) {
          this.#scriptEvaluationError('P2SH evaluation requires a redeem script on the stack.')
        }
        const redeemScriptBytes = stackAfterUnlockingScript.pop()
        if (redeemScriptBytes === undefined) {
          this.#scriptEvaluationError('P2SH evaluation requires a redeem script on the stack.')
          return false
        }
        this.#setStack(stackAfterUnlockingScript)
        const redeemScript = Script.fromBinary(redeemScriptBytes)
        this.lockingScript = new LockingScript(redeemScript.chunks)
        this.#runScript('LockingScript')
      }
    } finally {
      this.lockingScript = originalLockingScript
    }

    if (this.#shouldEnforceCleanStack() && this.stack.length !== 1) {
      this.#scriptEvaluationError(
        `The clean stack rule requires exactly one item to be on the stack after script execution, found ${this.stack.length}.`
      )
    }

    this.#requireTruthyTopStack()
    return true
  }

  #snapshotForVerifier(): Spend {
    const cloneLockingScript = (script: LockingScript): LockingScript =>
      new LockingScript(
        script.chunks.map(chunk => ({
          op: chunk.op,
          data: chunk.data === undefined ? undefined : Array.from(chunk.data),
          invalidLength: chunk.invalidLength
        }))
      )
    const cloneUnlockingScript = (script: UnlockingScript): UnlockingScript =>
      new UnlockingScript(
        script.chunks.map(chunk => ({
          op: chunk.op,
          data: chunk.data === undefined ? undefined : Array.from(chunk.data),
          invalidLength: chunk.invalidLength
        }))
      )
    const cloneInput = (input: TransactionInput): TransactionInput => ({
      sourceTXID: input.sourceTXID ?? input.sourceTransaction?.id('hex'),
      sourceOutputIndex: input.sourceOutputIndex,
      unlockingScript:
        input.unlockingScript === undefined
          ? undefined
          : cloneUnlockingScript(input.unlockingScript),
      sequence: input.sequence
    })
    return new Spend({
      sourceTXID: this.sourceTXID,
      sourceOutputIndex: this.sourceOutputIndex,
      sourceSatoshis: this.sourceSatoshis,
      lockingScript: cloneLockingScript(this.lockingScript),
      transactionVersion: this.transactionVersion,
      otherInputs: this.otherInputs.map(cloneInput),
      allInputs: this.allInputs?.map(cloneInput),
      outputs: this.outputs.map(output => ({
        satoshis: output.satoshis,
        lockingScript: cloneLockingScript(output.lockingScript),
        change: output.change
      })),
      inputIndex: this.inputIndex,
      unlockingScript: cloneUnlockingScript(this.unlockingScript),
      inputSequence: this.inputSequence,
      lockTime: this.lockTime,
      memoryLimit: this.hasExplicitMemoryLimit ? this.memoryLimit : undefined,
      isRelaxed: this.isRelaxedOverride,
      verifyFlags: this.verifyFlags === undefined ? undefined : Array.from(this.verifyFlags)
    })
  }

  /**
   * Validates this spend with an asynchronous pluggable backend. This is the
   * native/WASM counterpart to {@link validate}. An adaptive backend may decline
   * the Spend before execution, in which case the existing JavaScript validator
   * is used. Once selected, backend errors remain authoritative and propagate.
   * @param verifier - The backend used when it accepts this Spend.
   * @param context - Optional explicit consensus or policy context. Transaction
   * version is never used as a substitute for this context.
   */
  async validateWith(
    verifier: SpendVerifierInterface,
    context?: SpendVerificationContext
  ): Promise<boolean> {
    const spend = this.#snapshotForVerifier()
    const ownedContext =
      context === undefined ? undefined : snapshotSpendVerificationContext(context)
    const flags = parseSpendVerificationFlags(ownedContext?.verifyFlags)
    const fallbackSpend = flags === undefined ? spend : this.#snapshotForVerifier()
    const shouldVerify =
      ownedContext === undefined
        ? verifier.shouldVerifySpend?.(spend)
        : verifier.shouldVerifySpend?.(spend, ownedContext)
    if (shouldVerify !== undefined && typeof shouldVerify !== 'boolean') {
      throw new TypeError('Spend verifier selection must be boolean')
    }
    if (shouldVerify === false) {
      return fallbackSpend.#validateJavaScriptWithFlags(flags)
    }
    const verdict =
      ownedContext === undefined
        ? await verifier.verifySpend(spend)
        : await verifier.verifySpend(spend, ownedContext)
    if (typeof verdict !== 'boolean') {
      throw new TypeError('Spend verifier returned a non-boolean verdict')
    }
    return verdict
  }

  /**
   * Serializes the ordinary transaction represented by this Spend. The source
   * output is intentionally excluded and is supplied separately to a Spend
   * verifier, avoiding an EF construction and parse for one-input validation.
   */
  toTransactionUint8Array(): Uint8Array {
    const currentInput: TransactionInput = {
      sourceTXID: this.sourceTXID,
      sourceOutputIndex: this.sourceOutputIndex,
      unlockingScript: this.unlockingScript,
      sequence: this.inputSequence
    }
    const inputs = this.allInputs ?? [
      ...this.otherInputs.slice(0, this.inputIndex),
      currentInput,
      ...this.otherInputs.slice(this.inputIndex)
    ]
    if (this.inputIndex < 0 || this.inputIndex >= inputs.length) {
      throw new RangeError('Spend input index is out of range')
    }

    const writer = new WriterUint8Array()
    writer.writeUInt32LE(this.transactionVersion)
    writer.writeVarIntNum(inputs.length)
    for (let index = 0; index < inputs.length; index++) {
      const input = index === this.inputIndex ? currentInput : inputs[index]
      const sourceTXID = input.sourceTXID ?? input.sourceTransaction?.id('hex')
      if (sourceTXID === undefined)
        throw new Error(`Input ${index} is missing its source transaction ID`)
      if (input.unlockingScript === undefined)
        throw new Error(`Input ${index} is missing its unlocking script`)
      writer.writeReverse(toArray(sourceTXID, 'hex'))
      writer.writeUInt32LE(input.sourceOutputIndex)
      const unlockingScript = input.unlockingScript.toUint8Array()
      writer.writeVarIntNum(unlockingScript.length)
      writer.write(unlockingScript)
      writer.writeUInt32LE(input.sequence ?? 0xffffffff)
    }
    writer.writeVarIntNum(this.outputs.length)
    for (const output of this.outputs) {
      writer.writeUInt64LE(output.satoshis ?? 0)
      const lockingScript = output.lockingScript.toUint8Array()
      writer.writeVarIntNum(lockingScript.length)
      writer.write(lockingScript)
    }
    writer.writeUInt32LE(this.lockTime)
    return writer.toUint8Array()
  }

  #runScript(context: 'UnlockingScript' | 'LockingScript'): void {
    this.context = context
    this.programCounter = 0
    this.ifStack = []
    this.elseStack = []
    this.returningFromConditional = false
    this.#clearAltStack()
    this.lastCodeSeparator = null
    const script = context === 'UnlockingScript' ? this.unlockingScript : this.lockingScript
    if (
      this.#hasExplicitFlags() &&
      !this.#isAfterGenesis() &&
      script.toUint8Array().length > maxScriptSizeBeforeGenesis
    ) {
      this.#scriptEvaluationError(`Script size exceeds ${maxScriptSizeBeforeGenesis} bytes.`)
    }
    while (this.programCounter < script.chunks.length) {
      this.step()
    }
    if (this.ifStack.length > 0) {
      this.#scriptEvaluationError(
        'Every OP_IF, OP_NOTIF, or OP_ELSE must be terminated with OP_ENDIF prior to the end of the script.'
      )
    }
    this.ifStack = []
    this.elseStack = []
    this.#clearAltStack()
    this.lastCodeSeparator = null
  }

  #isP2SHLockingScript(script: LockingScript): boolean {
    const chunks = script.chunks
    return (
      chunks.length === 3 &&
      chunks[0].op === OP.OP_HASH160 &&
      chunks[1].op === 20 &&
      Array.isArray(chunks[1].data) &&
      chunks[1].data.length === 20 &&
      chunks[2].op === OP.OP_EQUAL
    )
  }

  #requireTruthyTopStack(): void {
    if (this.stack.length === 0) {
      this.#scriptEvaluationError(
        'The top stack element must be truthy after script evaluation (stack is empty).'
      )
    } else if (!this.#castToBool(this.#stackTop())) {
      this.#scriptEvaluationError('The top stack element must be truthy after script evaluation.')
    }
  }

  #castToBool(val: Readonly<number[]>): boolean {
    if (val.length === 0) return false
    for (let i = 0; i < val.length; i++) {
      if (val[i] !== 0) {
        return !(i === val.length - 1 && val[i] === 0x80)
      }
    }
    return false
  }

  #scriptEvaluationError(str: string): void {
    throw new ScriptEvaluationError({
      message: str,
      txid: this.sourceTXID,
      outputIndex: this.sourceOutputIndex,
      context: this.context,
      programCounter: this.programCounter,
      stackState: this.stack,
      altStackState: this.altStack,
      ifStackState: this.ifStack,
      stackMem: this.stackMem,
      altStackMem: this.altStackMem
    })
  }
}
