import { Hash, PublicKey, Utils } from '@bsv/sdk/primitives'
import { P2PKH } from '@bsv/sdk/script/templates'
import { Transaction } from '@bsv/sdk/transaction'
import { stringifyBRC100, toBRC100PortableByteArray } from '@bsv/sdk/wallet/BRC100ByteEncoding'
import type {
  AtomicBEEF,
  CreateActionArgs,
  CreateActionResult,
  SignActionArgs,
  WalletInterface,
  WalletProtocol
} from '@bsv/sdk/wallet/Wallet.interfaces'
import { validateBase64String } from '@bsv/sdk/wallet/validationHelpers'
import { validateWalletResult } from '@bsv/sdk/wallet/WalletResultValidation'
import { encryptedBodyFits } from './messageBodySize.js'
import { MessageBoxClient } from './MessageBoxClient.js'
import { transportWallet } from './Utils/transportWallet.js'
import { serializePaymentNotice } from './Utils/paymentNotice.js'
import type { IncomingPayment, PaymentToken } from './PeerPayClient.js'
import { normalizeMessageBoxHost } from './host.js'

/** Exact network tag in the signed receipt. A testnet wallet can serve more than one test chain. */
export type PeerPayNetwork = 'main' | 'test' | 'ttn'

/** A single, immutable customer decision. Both peers explicitly opt into v1 receipts. */
export interface PeerPayIntent {
  id: string
  network: PeerPayNetwork
  host: string
  sender: string
  recipient: string
  amount: number
}

/**
 * Persisted after validation of the wallet template and before entering signAction.
 * The template excludes unlocking scripts, which change during signing.
 */
export interface PeerPayCheckpoint extends PeerPayIntent {
  messageBox: string
  reference: string
  templateHash: string
  outputIndex: number
  derivationPrefix: string
  derivationSuffix: string
}

/** Read exactly one wallet-owned, verified signed transaction from durable storage. */
export type PeerPayOriginalReader = (
  intentId: string,
  txid: string
) => Promise<AtomicBEEF | undefined>

/** Persist this complete record in protected application storage before attempting delivery. */
export interface PreparedPeerPayment extends PeerPayIntent {
  messageBox: string
  txid: string
  outputIndex: number
  token: PaymentToken
  tokenHash: string
}

/**
 * Durable reservation keyed by intent ID. One caller may acquire a new ID, even across
 * concurrent processes. Unresolved reservations survive restarts and cannot be re-issued.
 */
export interface PeerPayJournal {
  reserve(intent: Readonly<PeerPayIntent>): Promise<boolean>
  checkpoint(pending: Readonly<PeerPayCheckpoint>): Promise<void>
  loadCheckpoint(id: string): Promise<PeerPayCheckpoint | undefined>
  save(payment: Readonly<PreparedPeerPayment>): Promise<void>
  load(id: string): Promise<PreparedPeerPayment | undefined>
}

/** An independently read, accepted wallet credit, including previously spent outputs. */
export interface PeerPayCredit {
  sender: string
  recipient: string
  network: PeerPayNetwork
  txid: string
  outputIndex: number
  amount: number
}

export type PeerPayCreditReader = (
  output: Readonly<PeerPayCredit>
) => Promise<readonly PeerPayCredit[]>

/** The receipt ID commits to both identities, network, original outpoint, intent and amount. */
export interface PeerPayReceiptKey {
  host: string
  messageBox: string
  intentId: string
  messageId: string
}

/** Retain only after a successful relay response or authenticated sender read-back. */
export interface PeerPayReceipt extends PeerPayReceiptKey {
  signature: number[]
}

export interface PeerPayReceiptJournal {
  load(key: Readonly<PeerPayReceiptKey>): Promise<PeerPayReceipt | undefined>
  save(receipt: Readonly<PeerPayReceipt>): Promise<void>
}

/** A credited payment can still be waiting for delivery of its receipt or inbox cleanup. */
export interface PeerPayAcceptance {
  credit: PeerPayCredit
  receiptSent: boolean
  acknowledged: boolean
}

const networkPresets = { main: 'mainnet', test: 'testnet', ttn: 'teratestnet' } as const
const receiptInbox = 'wallet-payment-receipts-v1'
const maxAtomicBytes = 4 * 1024 * 1024
const intentPattern = /^wallet-payment-v1-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

export function validatePeerPayId(id: string): void {
  if (typeof id !== 'string' || !intentPattern.test(id))
    throw new TypeError('Invalid PeerPay intent ID')
}

function hash(bytes: number[]): string {
  return Utils.toHex(Hash.sha256(bytes))
}

function templateHash(tx: Transaction): string {
  const inputs = tx.inputs.map(input => [input.sourceTXID, input.sourceOutputIndex, input.sequence])
  const outputs = tx.outputs.map(output => [output.satoshis, output.lockingScript.toHex()])
  return hash(Utils.toArray(JSON.stringify([tx.version, tx.lockTime, inputs, outputs]), 'utf8'))
}

/** Each wallet-funded P2PKH input can gain a signature and public key.
 * Reserve up to 256 bytes per input including length growth. Each additional
 * byte needs at most four JSON characters, including its separator. Signing
 * also replaces the 32-byte Atomic BEEF subject ID. */
function checkDeliveryBudget(template: Transaction, checkpoint: PeerPayCheckpoint): void {
  const { amount, outputIndex, derivationPrefix, derivationSuffix } = checkpoint
  // The recipient cannot rely on the sender's cache. Refuse a partial
  // ancestry that would acquire unknown proof bytes only after signing.
  const transaction = template.toAtomicBEEF(false)
  const token: PaymentToken = {
    amount,
    outputIndex,
    transaction,
    customInstructions: { derivationPrefix, derivationSuffix }
  }
  const growth = 256 * template.inputs.length
  if (transaction.length + growth > maxAtomicBytes) throw new Error('PeerPay transaction too large')
  const bodyBytes = new TextEncoder().encode(serializePaymentNotice(token)).length
  const signedBytes = bodyBytes + 4 * growth + 2 * 32
  if (!encryptedBodyFits(signedBytes)) throw new Error('PeerPay encrypted message too large')
}

/** Capture an unambiguous, canonical unsigned reference before decoding
 * the wallet's transaction. Never invoke accessors or cancel mixed results. */
function unsignedReference(result: CreateActionResult): string {
  for (const key of ['tx', 'txid']) {
    const field = Object.getOwnPropertyDescriptor(result, key)
    if (field && (!Object.hasOwn(field, 'value') || field.value !== undefined))
      throw new Error('Expected an unsigned PeerPay proposal')
  }
  const signable = Object.getOwnPropertyDescriptor(result, 'signableTransaction')?.value
  if (signable == null || typeof signable !== 'object') throw new Error('Expected signable payment')
  const reference = Object.getOwnPropertyDescriptor(signable, 'reference')?.value
  if (
    typeof reference !== 'string' ||
    reference.length > 4096 ||
    validateBase64String(reference, 'reference') !== reference
  )
    throw new Error('Invalid PeerPay reference')
  return reference
}

function paymentCheckpoint(
  intent: PeerPayIntent,
  messageBox: string,
  requestedScript: string,
  metadata: { derivationPrefix: string; derivationSuffix: string },
  signable: NonNullable<CreateActionResult['signableTransaction']>
): PeerPayCheckpoint {
  const tx = Transaction.fromAtomicBEEF(signable.tx)
  const matches = tx.outputs.filter(row => row.lockingScript.toHex() === requestedScript)
  if (matches.length !== 1 || matches[0].satoshis !== intent.amount)
    throw new Error('Expected exactly one payment output')
  const checkpoint = Object.freeze({
    ...intent,
    messageBox,
    reference: signable.reference,
    templateHash: templateHash(tx),
    outputIndex: tx.outputs.indexOf(matches[0]),
    derivationPrefix: metadata.derivationPrefix,
    derivationSuffix: metadata.derivationSuffix
  })
  checkDeliveryBudget(tx, checkpoint)
  return checkpoint
}

function receiptRequest(credit: PeerPayCredit, id: string) {
  const { network, sender, recipient, txid, outputIndex, amount } = credit
  const data = Utils.toArray(
    JSON.stringify([receiptInbox, network, id, sender, recipient, txid, outputIndex, amount]),
    'utf8'
  )
  return { data, protocolID: [1, 'wallet payment receipt'] as WalletProtocol, keyID: 'v1' }
}

function matchesCredit(expected: PeerPayCredit, row: PeerPayCredit): boolean {
  return (
    row.sender === expected.sender &&
    row.recipient === expected.recipient &&
    row.network === expected.network &&
    row.txid === expected.txid &&
    row.outputIndex === expected.outputIndex &&
    row.amount === expected.amount
  )
}

async function credited(
  readCredits: PeerPayCreditReader,
  expected: PeerPayCredit
): Promise<boolean> {
  const rows = await readCredits(Object.freeze({ ...expected }))
  if (Array.isArray(rows) && rows.length === 0) return false
  if (!Array.isArray(rows) || rows.length !== 1 || !matchesCredit(expected, rows[0])) {
    throw new Error('Ambiguous or mismatched PeerPay credit')
  }
  return true
}

class RecoveryTransport extends MessageBoxClient {
  protected override isPaymentInbox(): boolean {
    return true
  }

  async acknowledgeOriginal(messageId: string, host: string, revision: string): Promise<string> {
    return await this.acknowledgeInboxMessage(messageId, host, revision)
  }
}

/** A fresh transport per operation keeps cached wallet identities out of recovery. */
export class PeerPayRecovery {
  readonly transport: RecoveryTransport
  readonly host: string

  constructor(
    private readonly wallet: WalletInterface,
    private readonly originator: string | undefined,
    readonly network: PeerPayNetwork,
    host: string,
    private readonly currentNetwork?: () => Promise<PeerPayNetwork>
  ) {
    if (network !== 'main' && network !== 'test' && network !== 'ttn')
      throw new TypeError('Invalid PeerPay network')
    if (network !== 'main' && typeof currentNetwork !== 'function')
      throw new TypeError(
        'PeerPay test network requires a currentNetwork reader to distinguish test from ttn'
      )
    this.host = normalizeMessageBoxHost(host)
    this.transport = new RecoveryTransport({
      walletClient: transportWallet(wallet),
      host: this.host,
      originator,
      networkPreset: networkPresets[network]
    })
  }

  async identity(expected?: string): Promise<string> {
    const { network } = validateWalletResult(
      'getNetwork',
      await this.wallet.getNetwork({}, this.originator)
    )
    const declared = await this.currentNetwork?.()
    if (
      network !== (this.network === 'main' ? 'mainnet' : 'testnet') ||
      ((this.network !== 'main' || this.currentNetwork !== undefined) && declared !== this.network)
    ) {
      throw new Error('PeerPay network changed or unavailable')
    }
    const request = { identityKey: true as const }
    const { publicKey } = validateWalletResult(
      'getPublicKey',
      await this.wallet.getPublicKey(request, this.originator),
      request
    )
    if (expected !== undefined && publicKey !== expected)
      throw new Error('PeerPay wallet identity changed')
    return publicKey
  }

  fundingWallet(
    intent: PeerPayIntent,
    messageBox: string,
    journal: PeerPayJournal
  ): { wallet: WalletInterface; unsignedReference: () => string | undefined } {
    let pending: PeerPayCheckpoint | undefined
    let unsigned: string | undefined
    let signing = false
    let cancelled = false
    const cancel = async (reference: string, origin?: string) => {
      if (signing || cancelled) return { aborted: false }
      cancelled = true
      await this.identity(intent.sender)
      const result = validateWalletResult(
        'abortAction',
        await this.wallet.abortAction({ reference }, origin)
      )
      if (result.aborted) unsigned = undefined
      return result
    }
    const create = async (args: CreateActionArgs, origin?: string) => {
      const output = args.outputs?.[0]
      if (
        args.options?.signAndProcess !== false ||
        output?.satoshis !== intent.amount ||
        args.outputs?.length !== 1 ||
        pending !== undefined
      )
        throw new Error('Expected one signable payment')
      const metadata = JSON.parse(output.customInstructions ?? 'null')
      if (
        metadata?.payee !== intent.recipient ||
        metadata.threadId !== intent.id ||
        typeof metadata.derivationPrefix !== 'string' ||
        typeof metadata.derivationSuffix !== 'string'
      ) {
        throw new Error('Missing PeerPay derivation')
      }
      const requestedScript = output.lockingScript
      await this.identity(intent.sender)
      const proposal = await this.wallet.createAction(
        { ...args, options: { ...args.options, knownTxids: [], returnTXIDOnly: false } },
        origin
      )
      const reference = unsignedReference(proposal)
      unsigned = reference
      try {
        const result = validateWalletResult('createAction', proposal, args)
        const signable = result.signableTransaction
        if (signable?.reference !== reference) throw new Error('Expected signable payment')
        pending = paymentCheckpoint(intent, messageBox, requestedScript, metadata, signable)
        return result
      } catch (error) {
        // The SDK has not yet seen the reference. Clean up the validated
        // unsigned action here while the original wallet is still selected.
        await cancel(reference, origin)
        throw error
      }
    }
    const sign = async (args: SignActionArgs, origin?: string) => {
      if (signing || pending == null || args.reference !== pending.reference)
        throw new Error('Missing PeerPay checkpoint')
      try {
        await journal.checkpoint(pending)
      } catch (error) {
        await cancel(pending.reference, origin)
        throw error
      }
      // Keep the checkpoint on a wallet switch. Even if an older SDK then
      // requests an abort, the original reference must stay recoverable.
      signing = true
      unsigned = undefined
      await this.identity(intent.sender)
      return await this.wallet.signAction(args, origin)
    }
    const wallet = new Proxy(this.wallet, {
      get(target, property) {
        if (property === 'createAction') return create
        if (property === 'signAction') return sign
        // Older BRC-29 modules may request abort after a lost signing reply.
        if (property === 'abortAction')
          return ({ reference }: { reference: string }, origin?: string) => {
            if (reference !== pending?.reference) return Promise.resolve({ aborted: false })
            return cancel(reference, origin)
          }
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      }
    })
    // Keep the reference local to this attempt. BRC-29 intentionally strips raw wallet errors.
    return { wallet, unsignedReference: () => unsigned }
  }

  private async verifyOriginalProof(tx: Transaction, sender: string): Promise<void> {
    const path = tx.merklePath
    if (!path) {
      if (tx.inputs.some(input => input.sourceTransaction == null))
        throw new Error('PeerPay original lacks an input parent or a verified proof')
      return
    }
    await this.identity(sender)
    const { height } = validateWalletResult(
      'getHeight',
      await this.wallet.getHeight({}, this.originator)
    )
    if (path.blockHeight > height) throw new Error('PeerPay proof is above the current chain')
    const valid = await path.verify(tx.id('hex'), {
      currentHeight: () => Promise.resolve(height),
      isValidRootForHeight: async (root, blockHeight) => {
        const args = { height: blockHeight }
        const { header } = validateWalletResult(
          'getHeaderForHeight',
          await this.wallet.getHeaderForHeight(args, this.originator),
          args
        )
        return root === Utils.toHex(Utils.toArray(header, 'hex').slice(36, 68).reverse())
      }
    })
    await this.identity(sender)
    if (!valid) throw new Error('Unverified PeerPay proof')
  }

  async recover(
    checkpoint: PeerPayCheckpoint,
    readOriginal: PeerPayOriginalReader
  ): Promise<PaymentToken> {
    const query = { labels: [checkpoint.id], includeLabels: true, limit: 2, seekPermission: false }
    const history = validateWalletResult(
      'listActions',
      await this.wallet.listActions(query, this.originator),
      query
    )
    const action = history.actions[0]
    if (
      history.totalActions !== 1 ||
      history.actions.length !== 1 ||
      !action.isOutgoing ||
      !action.labels?.includes(checkpoint.id) ||
      !['sending', 'unprocessed', 'unproven', 'completed'].includes(action.status)
    ) {
      throw new Error('PeerPay original is unresolved')
    }
    const bytes = await readOriginal(checkpoint.id, action.txid)
    const transaction = toBRC100PortableByteArray(bytes)
    if (!transaction?.length || transaction.length > maxAtomicBytes)
      throw new Error('Missing signed PeerPay transaction')
    const tx = Transaction.fromAtomicBEEF(transaction)
    if (
      !tx.inputs.length ||
      tx.id('hex') !== action.txid ||
      templateHash(tx) !== checkpoint.templateHash ||
      tx.inputs.some(input => !input.unlockingScript?.toHex())
    ) {
      throw new Error('PeerPay original differs from the authorized transaction')
    }
    await this.verifyOriginalProof(tx, checkpoint.sender)
    const { derivationPrefix, derivationSuffix, outputIndex, amount } = checkpoint
    return {
      transaction,
      outputIndex,
      amount,
      customInstructions: { derivationPrefix, derivationSuffix }
    }
  }

  async original(
    intent: PeerPayIntent,
    token: PaymentToken,
    messageBox: string,
    receiving = false
  ): Promise<PreparedPeerPayment> {
    const bytes = toBRC100PortableByteArray(token.transaction)
    if (bytes == null || bytes.length > maxAtomicBytes || token.amount !== intent.amount) {
      throw new TypeError('Invalid retained PeerPay token')
    }
    const tx = Transaction.fromAtomicBEEF(bytes)
    const outputIndex = token.outputIndex ?? 0
    const output = tx.outputs[outputIndex]
    const { derivationPrefix, derivationSuffix } = token.customInstructions
    const keyID = derivationPrefix + ' ' + derivationSuffix
    if (output?.satoshis !== intent.amount || keyID.length > 800) {
      throw new Error('Invalid retained PeerPay output')
    }
    const key = {
      protocolID: [2, '3241645161d8'] as WalletProtocol,
      keyID,
      counterparty: receiving ? intent.sender : intent.recipient,
      forSelf: receiving
    }
    const { publicKey } = validateWalletResult(
      'getPublicKey',
      await this.wallet.getPublicKey(key, this.originator),
      key
    )
    const script = new P2PKH().lock(PublicKey.fromString(publicKey).toAddress()).toHex()
    if (output.lockingScript.toHex() !== script) throw new Error('PeerPay recipient output differs')
    const body = Utils.toArray(stringifyBRC100(token), 'utf8')
    // An external wallet can return a different proof graph at signing.
    // Keep the checkpoint recoverable until a deliverable original exists.
    if (
      !receiving &&
      !encryptedBodyFits(new TextEncoder().encode(serializePaymentNotice(token)).length)
    )
      throw new Error('PeerPay encrypted message too large')
    const tokenHash = hash(body)
    return { ...intent, token, messageBox, outputIndex, txid: tx.id('hex'), tokenHash }
  }

  async send(payment: PreparedPeerPayment): Promise<void> {
    await this.identity(payment.sender)
    await this.transport.sendMessage(
      {
        messageId: payment.id,
        recipient: payment.recipient,
        messageBox: payment.messageBox,
        maximumPayment: 0,
        checkPermissions: true,
        body: serializePaymentNotice(payment.token)
      },
      this.host
    )
  }

  async readReceipt(payment: PreparedPeerPayment): Promise<PeerPayReceipt | undefined> {
    await this.identity(payment.sender)
    const request = receiptRequest(payment, payment.id)
    const messageId = hash(request.data)
    const rows = await this.transport.listMessagesLite({
      host: this.host,
      messageBox: receiptInbox,
      messageId,
      limit: 2,
      pageSize: 2,
      maxPages: 1
    })
    if (
      rows.length !== 1 ||
      rows[0].messageId !== messageId ||
      rows[0].sender !== payment.recipient ||
      rows[0].payment !== undefined
    )
      return undefined
    const body = rows[0].body
    if (body == null || typeof body !== 'object' || !Object.hasOwn(body, 'signature'))
      return undefined
    const signature = await this.verifyReceiptSignature(
      request,
      payment.recipient,
      Object.getOwnPropertyDescriptor(body, 'signature')?.value,
      false
    )
    if (!signature) return undefined
    await this.identity(payment.sender)
    return {
      host: this.host,
      messageBox: payment.messageBox,
      intentId: payment.id,
      messageId,
      signature
    }
  }

  private async verifyReceiptSignature(
    request: ReturnType<typeof receiptRequest>,
    counterparty: string,
    bytes: unknown,
    forSelf: boolean
  ): Promise<number[] | undefined> {
    try {
      if (!Array.isArray(bytes) || bytes.length < 8 || bytes.length > 72) return undefined
      const { signature } = validateWalletResult('createSignature', { signature: bytes })
      const retained = Array.from(signature)
      const result = await this.wallet.verifySignature(
        { ...request, counterparty, signature, ...(forSelf ? { forSelf } : {}) },
        this.originator
      )
      return validateWalletResult('verifySignature', result).valid === true ? retained : undefined
    } catch {
      return undefined
    }
  }

  private async ensureReceipt(
    credit: PeerPayCredit,
    id: string,
    messageBox: string,
    journal?: PeerPayReceiptJournal,
    delivery?: { client: MessageBoxClient; verify: () => Promise<void> }
  ): Promise<PeerPayReceipt | undefined> {
    await this.identity(credit.recipient)
    const request = receiptRequest(credit, id)
    const messageId = hash(request.data)
    const key = Object.freeze({ host: this.host, messageBox, intentId: id, messageId })
    const prior = await journal?.load(key)
    if (prior !== undefined) {
      if (
        prior.host !== key.host ||
        prior.messageBox !== key.messageBox ||
        prior.intentId !== id ||
        prior.messageId !== messageId ||
        !(await this.verifyReceiptSignature(request, credit.sender, prior.signature, true))
      )
        throw new Error('Mismatched PeerPay delivery evidence')
      await delivery?.verify()
      return
    }
    if (journal) await this.identity(credit.recipient)
    const result = await this.wallet.createSignature(
      { ...request, counterparty: credit.sender },
      this.originator
    )
    const { signature } = validateWalletResult('createSignature', result)
    await this.identity(credit.recipient)
    await delivery?.verify()
    const response = await (delivery?.client ?? this.transport).sendMessage(
      {
        messageId,
        recipient: credit.sender,
        messageBox: receiptInbox,
        maximumPayment: 0,
        body: stringifyBRC100({ signature })
      },
      this.host
    )
    if (delivery && (response.status !== 'success' || response.messageId !== messageId))
      throw new Error('Unconfirmed receipt delivery')
    // A duplicate or a lost response is inconclusive. Never record an
    // unsent signature as delivery evidence or acknowledge on that basis.
    return { ...key, signature: Array.from(signature) }
  }

  async sendReceipt(
    credit: PeerPayCredit,
    id: string,
    messageBox: string,
    receipts: PeerPayReceiptJournal | undefined,
    client: MessageBoxClient,
    verify: () => Promise<void>
  ): Promise<boolean> {
    try {
      const delivered = await this.ensureReceipt(credit, id, messageBox, receipts, {
        client,
        verify
      })
      if (delivered) await receipts?.save(delivered)
      await this.identity(credit.recipient)
      return true
    } catch {
      // Confirmed credit survives an interrupted receipt or journal write.
      return false
    }
  }

  /** Independently derive the recipient output before comparing wallet credit. */
  async incomingCredit(
    incoming: IncomingPayment,
    messageBox: string,
    recipient: string
  ): Promise<PeerPayCredit> {
    const { network, host } = this
    const { messageId: id, sender, token } = incoming
    const { amount } = token
    const { txid, outputIndex } = await this.original(
      { id, network, host, recipient, sender, amount },
      token,
      messageBox,
      true
    )
    return { network, recipient, sender, amount, txid, outputIndex }
  }

  async requireCredit(credit: PeerPayCredit, readCredits: PeerPayCreditReader): Promise<void> {
    if (!(await credited(readCredits, credit))) {
      throw new Error('PeerPay credit not confirmed. Keep the original message.')
    }
    await this.identity(credit.recipient)
  }

  async accept(
    id: string,
    credit: PeerPayCredit,
    readCredits: PeerPayCreditReader,
    internalize: () => Promise<unknown>,
    acknowledge: () => Promise<string>,
    messageBox: string,
    receipts?: PeerPayReceiptJournal
  ): Promise<PeerPayAcceptance> {
    if (!(await credited(readCredits, credit))) {
      await this.identity(credit.recipient)
      await internalize()
      await this.requireCredit(credit, readCredits)
    }
    const result = { credit, receiptSent: false, acknowledged: false }
    try {
      const delivered = await this.ensureReceipt(credit, id, messageBox, receipts)
      result.receiptSent = true
      if (delivered) await receipts?.save(delivered)
      await this.identity(credit.recipient)
      const status = await acknowledge()
      result.acknowledged = status === 'success'
    } catch {
      // A failure after confirmed custody cannot undo the credit. Retain the
      // message for recovery; a later attempt must read back this same outpoint.
    }
    return result
  }
}
