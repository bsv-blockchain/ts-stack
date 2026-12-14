import { Hash, PublicKey, Utils } from '@bsv/sdk/primitives'
import { P2PKH } from '@bsv/sdk/script/templates'
import { Transaction } from '@bsv/sdk/transaction'
import { stringifyBRC100, toBRC100PortableByteArray } from '@bsv/sdk/wallet/BRC100ByteEncoding'
import type {
  AtomicBEEF,
  CreateActionArgs,
  SignActionArgs,
  WalletInterface,
  WalletProtocol
} from '@bsv/sdk/wallet/Wallet.interfaces'
import { validateWalletResult } from '@bsv/sdk/wallet/WalletResultValidation'
import { MessageBoxClient } from './MessageBoxClient.js'
import type { PaymentToken } from './PeerPayClient.js'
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

function receiptRequest(credit: PeerPayCredit, id: string) {
  const { network, sender, recipient, txid, outputIndex, amount } = credit
  const data = Utils.toArray(
    JSON.stringify([receiptInbox, network, id, sender, recipient, txid, outputIndex, amount]),
    'utf8'
  )
  return { data, protocolID: [1, 'wallet payment receipt'] as WalletProtocol, keyID: 'v1' }
}

// Transport-level maximumPayment also applies to permission quotes. Restrict the
// underlying wallet separately so an HTTP 402 challenge cannot create a payment.
function transportWallet(wallet: WalletInterface): WalletInterface {
  return new Proxy(wallet, {
    get(target, property) {
      if (
        property === 'createAction' ||
        property === 'signAction' ||
        property === 'abortAction' ||
        property === 'internalizeAction'
      ) {
        return () => Promise.reject(new Error('PeerPay recovery transport cannot move funds'))
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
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

/** A fresh transport per operation keeps cached wallet identities out of recovery. */
export class PeerPayRecovery {
  readonly transport: MessageBoxClient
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
    this.host = normalizeMessageBoxHost(host)
    this.transport = new MessageBoxClient({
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
  ): WalletInterface {
    let pending: PeerPayCheckpoint | undefined
    let signing = false
    let cancelled = false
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
      const result = validateWalletResult(
        'createAction',
        await this.wallet.createAction(args, origin),
        args
      )
      const signable = result.signableTransaction
      if (signable == null) throw new Error('Expected signable payment')
      const tx = Transaction.fromAtomicBEEF(signable.tx)
      const matches = tx.outputs.filter(row => row.lockingScript.toHex() === requestedScript)
      if (matches.length !== 1 || matches[0].satoshis !== intent.amount)
        throw new Error('Expected exactly one payment output')
      const index = tx.outputs.indexOf(matches[0])
      pending = Object.freeze({
        ...intent,
        messageBox,
        reference: signable.reference,
        templateHash: templateHash(tx),
        outputIndex: index,
        derivationPrefix: metadata.derivationPrefix,
        derivationSuffix: metadata.derivationSuffix
      })
      return result
    }
    const sign = async (args: SignActionArgs, origin?: string) => {
      if (signing || pending == null || args.reference !== pending.reference)
        throw new Error('Missing PeerPay checkpoint')
      try {
        await journal.checkpoint(pending)
        await this.identity(intent.sender)
      } catch (error) {
        // The signing boundary has not been crossed. Abort only this unsigned reference.
        cancelled = true
        await this.identity(intent.sender)
        await this.wallet.abortAction({ reference: pending.reference }, origin)
        throw error
      }
      signing = true
      return await this.wallet.signAction(args, origin)
    }
    return new Proxy(this.wallet, {
      get(target, property) {
        if (property === 'createAction') return create
        if (property === 'signAction') return sign
        // Older BRC-29 modules may request abort after a lost signing reply.
        if (property === 'abortAction' && (signing || cancelled))
          return () => Promise.resolve({ aborted: false })
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      }
    })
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
      tx.inputs.some(input => !input.unlockingScript?.toHex() || input.sourceTransaction == null)
    ) {
      throw new Error('PeerPay original differs from the authorized transaction')
    }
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
    const tokenHash = hash(Utils.toArray(stringifyBRC100(token), 'utf8'))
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
        body: stringifyBRC100(payment.token)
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
    journal?: PeerPayReceiptJournal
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
      return
    }
    if (journal) await this.identity(credit.recipient)
    const result = await this.wallet.createSignature(
      { ...request, counterparty: credit.sender },
      this.originator
    )
    const { signature } = validateWalletResult('createSignature', result)
    await this.identity(credit.recipient)
    await this.transport.sendMessage(
      {
        messageId,
        recipient: credit.sender,
        messageBox: receiptInbox,
        maximumPayment: 0,
        body: stringifyBRC100({ signature })
      },
      this.host
    )
    // A duplicate or a lost response is inconclusive. Never record an
    // unsent signature as delivery evidence or acknowledge on that basis.
    return { ...key, signature: Array.from(signature) }
  }

  async accept(
    id: string,
    credit: PeerPayCredit,
    readCredits: PeerPayCreditReader,
    internalize: () => Promise<unknown>,
    messageBox: string,
    receipts?: PeerPayReceiptJournal
  ): Promise<PeerPayAcceptance> {
    if (!(await credited(readCredits, credit))) {
      await this.identity(credit.recipient)
      await internalize()
      if (!(await credited(readCredits, credit)))
        throw new Error('PeerPay credit not confirmed. Keep the original message.')
    }
    const result = { credit, receiptSent: false, acknowledged: false }
    try {
      const delivered = await this.ensureReceipt(credit, id, messageBox, receipts)
      result.receiptSent = true
      if (delivered) await receipts?.save(delivered)
      await this.identity(credit.recipient)
      const status = await this.transport.acknowledgeMessage({ messageIds: [id], host: this.host })
      result.acknowledged = status === 'success'
    } catch {
      // A failure after confirmed custody cannot undo the credit. Retain the
      // message for recovery; a later attempt must read back this same outpoint.
    }
    return result
  }
}
