import { jest } from '@jest/globals'
import {
  AuthFetch,
  Beef,
  Hash,
  MerklePath,
  PrivateKey,
  ProtoWallet,
  Script,
  Transaction,
  Utils,
  type WalletInterface,
  type ListActionsResult,
  type CreateActionArgs
} from '@bsv/sdk'
import { encryptedBodyFits, MAX_MESSAGE_BODY_BYTES } from '../messageBodySize.js'
import { MessageBoxClient } from '../MessageBoxClient.js'
import {
  PeerPayCleanupRequiredError,
  PeerPayClient,
  PeerPaySettlementError
} from '../PeerPayClient.js'
import type {
  PeerPayCredit,
  PeerPayIntent,
  PeerPayJournal,
  PeerPayReceipt,
  PeerPayReceiptJournal,
  PreparedPeerPayment,
  PeerPayCheckpoint
} from '../PeerPayRecovery.js'
import type { PeerMessage, SendMessageParams } from '../types.js'

const host = 'https://relay.example.org'
const id = 'wallet-payment-v1-26cebee5-2660-4f74-a271-130df769217f'
const senderKey = new PrivateKey(101)
const receiverKey = new PrivateKey(102)
const sender = senderKey.toPublicKey().toString()
const recipient = receiverKey.toPublicKey().toString()
const intent: PeerPayIntent = { id, sender, recipient, amount: 25, host, network: 'main' }

function wallet(key: PrivateKey) {
  let pending: Transaction
  const account = Object.assign(new ProtoWallet(key), {
    getNetwork: jest.fn(async () => ({ network: 'mainnet' })),
    createAction: jest.fn(async (args: CreateActionArgs) => {
      const funding = new Transaction()
      funding.addOutput({ satoshis: 1_000, lockingScript: Script.fromASM('OP_1') })
      pending = new Transaction()
      pending.addInput({
        sourceTransaction: funding,
        sourceOutputIndex: 0,
        unlockingScript: Script.fromASM('OP_1')
      })
      for (const output of args.outputs ?? []) {
        pending.addOutput({
          satoshis: output.satoshis,
          lockingScript: Script.fromHex(output.lockingScript)
        })
      }
      return {
        signableTransaction: { reference: 'cGVlcnBheS11bml0', tx: pending.toAtomicBEEF(true) }
      }
    }),
    signAction: jest.fn(async () => ({ tx: pending.toAtomicBEEF(true), txid: pending.id('hex') })),
    listActions: jest.fn(async (): Promise<ListActionsResult> => ({
      totalActions: 1,
      actions: [
        {
          txid: pending.id('hex'),
          labels: [id],
          status: 'sending',
          isOutgoing: true,
          satoshis: -25,
          description: 'PeerPay payment',
          version: 1,
          lockTime: 0
        }
      ]
    })),
    original: () => pending.toAtomicBEEF(true),
    abortAction: jest.fn(async () => ({ aborted: true })),
    internalizeAction: jest.fn(async () => ({ accepted: true }))
  })
  return account as unknown as WalletInterface & typeof account
}

function setup() {
  const payer = wallet(senderKey),
    payee = wallet(receiverKey)
  const makeClient = () => new PeerPayClient({ walletClient: payer })
  const receiver = new PeerPayClient({ walletClient: payee })
  const records = new Map<string, PreparedPeerPayment | undefined>()
  const checkpoints = new Map<string, PeerPayCheckpoint>()
  const journal: PeerPayJournal = {
    async reserve({ id }) {
      if (records.has(id)) return false
      records.set(id, undefined)
      return true
    },
    async checkpoint(pending) {
      checkpoints.set(pending.id, pending)
    },
    async loadCheckpoint(id) {
      return checkpoints.get(id)
    },
    async save(payment) {
      records.set(payment.id, JSON.parse(JSON.stringify(payment)))
    },
    async load(id) {
      return records.get(id)
    }
  }
  const inbox = new Map<string, PeerMessage[]>()
  let lostReply: string | undefined
  const loseNextReply = (messageBox: string) => {
    lostReply = messageBox
  }
  const send = jest
    .spyOn(MessageBoxClient.prototype, 'sendMessage')
    .mockImplementation(async (message: SendMessageParams, target) => {
      expect(target).toEqual(host)
      expect(message.maximumPayment).toBe(0)
      const messageId = message.messageId!
      // The relay enforces global message ID uniqueness until acknowledgement.
      if ([...inbox.values()].some(rows => rows.some(row => row.messageId === messageId)))
        throw new Error('ERR_DUPLICATE_MESSAGE')
      inbox.set(message.messageBox, [
        {
          messageId,
          sender: message.recipient === recipient ? sender : recipient,
          body: JSON.parse(String(message.body)),
          created_at: '',
          updated_at: ''
        }
      ])
      if (lostReply === message.messageBox) {
        lostReply = undefined
        throw new Error('reply lost after storage')
      }
      return { status: 'success', messageId }
    })
  jest.spyOn(MessageBoxClient.prototype, 'listMessagesLite').mockImplementation(async request => {
    expect(request.host).toBe(host)
    expect(request.limit).toBe(2)
    expect(request.maxPages).toBe(1)
    return inbox.get(request.messageBox) ?? []
  })
  const acknowledge = jest
    .spyOn(MessageBoxClient.prototype, 'acknowledgeMessage')
    .mockImplementation(async ({ messageIds }) => {
      const removed = messageIds.some(messageId =>
        inbox.get('payment_inbox')?.some(row => row.messageId === messageId)
      )
      if (!removed) throw new Error('ERR_INVALID_ACKNOWLEDGMENT')
      inbox.delete('payment_inbox')
      return 'success'
    })
  const receipts = new Map<string, PeerPayReceipt>()
  const receiptJournal: PeerPayReceiptJournal = {
    async load(key) {
      return receipts.get(key.messageId)
    },
    async save(receipt) {
      receipts.set(receipt.messageId, JSON.parse(JSON.stringify(receipt)))
    }
  }
  const credits: PeerPayCredit[] = []
  async function readCredits() {
    return credits
  }
  const accept = () =>
    new PeerPayClient({ walletClient: payee }).acceptPaymentWithReceipt(
      id,
      'main',
      host,
      readCredits,
      receiptJournal
    )
  async function sendOriginal() {
    const payment = await makeClient().prepareRecoverablePayment(intent, journal)
    await makeClient().deliverRecoverablePayment(intent, journal)
    return payment
  }
  async function acceptOriginal() {
    const payment = await sendOriginal()
    const credit: PeerPayCredit = {
      sender,
      recipient,
      network: 'main',
      amount: intent.amount,
      txid: payment.txid,
      outputIndex: 0
    }
    payee.internalizeAction.mockImplementation(async () => {
      credits.push(credit)
      return { accepted: true }
    })
    const result = await accept()
    return { payment, result, credit }
  }
  return {
    journal,
    records,
    makeClient,
    receiver,
    payer,
    payee,
    send,
    inbox,
    acknowledge,
    receipts,
    receiptJournal,
    loseNextReply,
    credits,
    accept,
    sendOriginal,
    acceptOriginal
  }
}

afterEach(() => {
  jest.restoreAllMocks()
})

test('a paged encrypted payment survives a restart, fresh lookup and acknowledgement on its original relay', async () => {
  const { sendOriginal, inbox, payer, payee, receiver } = setup()
  await sendOriginal()
  const body = inbox.get('payment_inbox')![0].body
  const { ciphertext } = await payer.encrypt({
    protocolID: [1, 'messagebox'],
    keyID: '1',
    counterparty: recipient,
    plaintext: Utils.toArray(JSON.stringify(body), 'utf8')
  })
  const row = {
    sender,
    messageId: id,
    ackRevision: 'ab'.repeat(32),
    body: JSON.stringify({ encryptedMessage: Utils.toBase64(ciphertext) })
  }
  const headers = { 'x-bsv-auth-identity-key': sender }
  const fetch = jest
    .spyOn(AuthFetch.prototype, 'fetch')
    .mockImplementation(async (url, options) => {
      const request = JSON.parse(String(options?.body))
      if (url === host + '/acknowledgeMessage')
        return Response.json({ status: 'success' }, { headers })
      const messages = request.offset === 0 ? [row] : []
      return Response.json(
        {
          status: 'success',
          messages,
          hasMore: false,
          limit: request.limit,
          offset: request.offset,
          nextOffset: request.offset + messages.length
        },
        { headers }
      )
    })
  const page = await receiver.listIncomingPaymentsPage({ host: host + '/', limit: 10 })
  expect(page).toMatchObject({ host, skipped: 0, nextOffset: 1, hasMore: false })
  expect(page.payments[0]).toMatchObject({ messageId: id, sender, token: { amount: 25 } })
  const restarted = new PeerPayClient({
    walletClient: payee,
    messageBoxHost: 'https://other.example'
  })
  const restored = await restarted.listIncomingPaymentsPage({ host: page.host, messageId: id })
  expect(restored.payments).toEqual(page.payments)
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  await restarted.acceptPayment(restored.payments[0])
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  expect(payee.createAction).not.toHaveBeenCalled()
  expect(payer.createAction).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    host + '/listMessages',
    host + '/listMessages',
    host + '/listMessages',
    host + '/acknowledgeMessage'
  ])
  for (const [, options] of fetch.mock.calls) {
    expect(options).toMatchObject({ allowPayments: false, requireMutualAuth: true })
  }
  expect(JSON.parse(String(fetch.mock.calls[2][1]?.body))).toEqual({
    messageBox: 'payment_inbox',
    includeAckRevision: true,
    messageId: id,
    limit: 2,
    offset: 0
  })
  expect(JSON.parse(String(fetch.mock.calls[3][1]?.body))).toEqual({
    expectedMessage: { messageId: id, ackRevision: row.ackRevision }
  })
  expect(payee.internalizeAction.mock.invocationCallOrder[0]).toBeLessThan(
    fetch.mock.invocationCallOrder[3]
  )
})

test('lost transport response and restart resend only the original BRC-29 output', async () => {
  const { makeClient, payer, journal, send } = setup()
  const original = await makeClient().prepareRecoverablePayment(intent, journal)
  expect(payer.createAction.mock.calls[0][0].labels).toEqual(['peerpay', id])
  expect(payer.createAction.mock.calls[0][0].options).toMatchObject({
    signAndProcess: false,
    knownTxids: [],
    returnTXIDOnly: false
  })
  expect(send).not.toHaveBeenCalled()
  send.mockRejectedValueOnce(new Error('reply lost'))
  await expect(makeClient().deliverRecoverablePayment(intent, journal)).rejects.toThrow(
    'reply lost'
  )
  await makeClient().deliverRecoverablePayment(intent, journal)
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1])
  const [message] = send.mock.calls[1]
  expect(message).toMatchObject({
    recipient,
    messageBox: 'payment_inbox',
    messageId: id,
    maximumPayment: 0,
    checkPermissions: true
  })
  expect(JSON.parse(String(message.body))).toEqual({
    ...original.token,
    ...original.token.customInstructions
  })
  expect(payer.createAction).toHaveBeenCalledTimes(1)
  expect(payer.signAction).toHaveBeenCalledTimes(1)
  expect(payer.abortAction).not.toHaveBeenCalled()
  await expect(makeClient().verifyPaymentReceipt(intent, journal)).resolves.toBe(false)
})

test('concurrent clients and an interrupted journal save cannot fund the intent twice', async () => {
  const { makeClient, payer, journal, send } = setup()
  journal.save = async () => {
    throw new Error('write failed')
  }
  const prepare = () => makeClient().prepareRecoverablePayment(intent, journal)
  const outcomes = await Promise.allSettled([prepare(), prepare()])
  expect(outcomes.map(o => o.status)).toEqual(['rejected', 'rejected'])
  await expect(prepare()).rejects.toThrow('already reserved')
  await expect(makeClient().deliverRecoverablePayment(intent, journal)).rejects.toThrow('journal')
  expect(payer.createAction).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})

test('two independent wallet identities derive, credit, sign and verify the exact original, including duplicate delivery', async () => {
  const { payee, payer, acceptOriginal, accept, send, acknowledge, makeClient, journal } = setup()
  const { payment, credit, result } = await acceptOriginal()
  expect(result).toEqual({ credit, receiptSent: true, acknowledged: true })
  expect(acknowledge).toHaveBeenCalledWith({ host, messageIds: [id] })
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  expect(payee.internalizeAction.mock.invocationCallOrder[0]).toBeLessThan(
    send.mock.invocationCallOrder[1]
  )
  expect(send.mock.invocationCallOrder[1]).toBeLessThan(acknowledge.mock.invocationCallOrder[0])
  const [receipt] = send.mock.calls[1]
  const inbox = 'wallet-payment-receipts-v1'
  const data = Utils.toArray(
    JSON.stringify([inbox, 'main', id, sender, recipient, payment.txid, 0, 25]),
    'utf8'
  )
  expect(receipt).toMatchObject({
    recipient: sender,
    messageBox: inbox,
    maximumPayment: 0,
    messageId: Utils.toHex(Hash.sha256(data))
  })
  const signature = JSON.parse(String(receipt.body)).signature
  await expect(
    payer.verifySignature({
      protocolID: [1, 'wallet payment receipt'],
      keyID: 'v1',
      counterparty: recipient,
      data,
      signature
    })
  ).resolves.toEqual({ valid: true })
  await expect(makeClient().verifyPaymentReceipt(intent, journal)).resolves.toBe(true)
  // The ACK deleted the original. Redelivery can now reinsert it, but
  // must not resend the receipt that is still in the sender's inbox.
  await makeClient().deliverRecoverablePayment(intent, journal)
  await expect(accept()).resolves.toMatchObject({ receiptSent: true, acknowledged: true })
  expect(send).toHaveBeenCalledTimes(3)
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  expect(payee.createAction).not.toHaveBeenCalled()
  expect(payer.createAction).toHaveBeenCalledTimes(1)
})

test('rejects a second payment in the authenticated envelope before internalization', async () => {
  const { sendOriginal, inbox, accept, payee, acknowledge } = setup()
  await sendOriginal()
  Object.assign(inbox.get('payment_inbox')![0], { payment: {} })
  await expect(accept()).rejects.toThrow('without additional payments')
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(acknowledge).not.toHaveBeenCalled()
})

test('unconfirmed credit leaves the original unacknowledged and sends no receipt', async () => {
  const { accept, sendOriginal, send, acknowledge } = setup()
  await sendOriginal()
  await expect(accept()).rejects.toThrow('not confirmed')
  expect(send).toHaveBeenCalledTimes(1)
  expect(acknowledge).not.toHaveBeenCalled()
})

test('uncertain receipt delivery retains the inbox without losing or re-applying the credit', async () => {
  const { accept, sendOriginal, send, acknowledge, credits, payee } = setup()
  const { txid } = await sendOriginal()
  credits.push({ network: 'main', sender, recipient, amount: 25, txid, outputIndex: 0 })
  send.mockRejectedValueOnce(new Error('offline'))
  await expect(accept()).resolves.toMatchObject({ receiptSent: false, acknowledged: false })
  expect(acknowledge).not.toHaveBeenCalled()
  acknowledge.mockRejectedValueOnce(new Error('unavailable'))
  await expect(accept()).resolves.toMatchObject({ receiptSent: true, acknowledged: false })
  await expect(accept()).resolves.toMatchObject({ receiptSent: true, acknowledged: true })
  expect(send).toHaveBeenCalledTimes(3)
  expect(payee.internalizeAction).not.toHaveBeenCalled()
})

test('a lost relay reply after storing the original cannot create a second payment or imply credit', async () => {
  const { makeClient, journal, loseNextReply, inbox, payer, payee, acknowledge } = setup()
  await makeClient().prepareRecoverablePayment(intent, journal)
  loseNextReply('payment_inbox')
  await expect(makeClient().deliverRecoverablePayment(intent, journal)).rejects.toThrow(
    'reply lost after storage'
  )
  await expect(makeClient().deliverRecoverablePayment(intent, journal)).rejects.toThrow(
    'ERR_DUPLICATE_MESSAGE'
  )
  expect(inbox.get('payment_inbox')).toHaveLength(1)
  await expect(makeClient().readVerifiedPaymentReceipt(intent, journal)).resolves.toBeUndefined()
  expect(payer.createAction).toHaveBeenCalledTimes(1)
  expect(payer.signAction).toHaveBeenCalledTimes(1)
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(acknowledge).not.toHaveBeenCalled()
})

test('a lost receipt reply needs independent sender read-back before inbox cleanup', async () => {
  const {
    makeClient,
    payer,
    payee,
    journal,
    accept,
    sendOriginal,
    loseNextReply,
    acknowledge,
    receipts,
    receiptJournal,
    send,
    credits,
    inbox
  } = setup()
  const { txid } = await sendOriginal()
  payee.internalizeAction.mockImplementation(async () => {
    credits.push({ network: 'main', sender, recipient, amount: 25, txid, outputIndex: 0 })
    return { accepted: true }
  })
  loseNextReply('wallet-payment-receipts-v1')
  await expect(accept()).resolves.toMatchObject({ receiptSent: false, acknowledged: false })
  expect(receipts.size).toBe(0)
  // Retrying the receipt hits ERR_DUPLICATE_MESSAGE. This alone proves nothing.
  await expect(accept()).resolves.toMatchObject({ receiptSent: false, acknowledged: false })
  expect(acknowledge).not.toHaveBeenCalled()
  expect(receipts.size).toBe(0)
  expect(inbox.has('payment_inbox')).toBe(true)
  const verified = await makeClient().readVerifiedPaymentReceipt(intent, journal)
  expect(verified).toMatchObject({ intentId: id, host, messageBox: 'payment_inbox' })
  for (const invalid of [
    { ...verified!, host: 'https://other.example.org' },
    { ...verified!, intentId: id + 'x' },
    { ...verified!, messageBox: 'other' },
    { ...verified!, signature: verified!.signature.slice(1) }
  ]) {
    await receiptJournal.save(invalid)
    await expect(accept()).resolves.toMatchObject({ receiptSent: false, acknowledged: false })
  }
  expect(acknowledge).not.toHaveBeenCalled()
  await receiptJournal.save(verified!)
  await expect(accept()).resolves.toMatchObject({ receiptSent: true, acknowledged: true })
  expect(send).toHaveBeenCalledTimes(3)
  expect(acknowledge).toHaveBeenCalledTimes(1)
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  expect(payer.createAction).toHaveBeenCalledTimes(1)
  expect(inbox.has('payment_inbox')).toBe(false)
})

test('failure persisting an accepted receipt keeps the inbox for recovery', async () => {
  const { accept, sendOriginal, credits, receiptJournal, acknowledge, inbox } = setup()
  const { txid } = await sendOriginal()
  credits.push({ network: 'main', sender, recipient, amount: 25, txid, outputIndex: 0 })
  receiptJournal.save = async () => {
    throw new Error('write failed')
  }
  await expect(accept()).resolves.toMatchObject({ receiptSent: true, acknowledged: false })
  expect(acknowledge).not.toHaveBeenCalled()
  expect(inbox.has('payment_inbox')).toBe(true)
})

test.each(['unknown', 'ambiguous', 'wrong-output', 'wrong-sender', 'wrong-amount', 'wrong-chain'])(
  'refuses %s wallet evidence',
  async fault => {
    const { credits, sendOriginal, accept, payee, acknowledge, send } = setup()
    const { txid } = await sendOriginal()
    const credit: PeerPayCredit = {
      network: 'main',
      recipient,
      sender,
      amount: 25,
      txid,
      outputIndex: 0
    }
    if (fault === 'unknown') credit.txid = '00'.repeat(32)
    if (fault === 'wrong-output') credit.outputIndex = 1
    if (fault === 'wrong-sender') credit.sender = recipient
    if (fault === 'wrong-amount') credit.amount = 26
    if (fault === 'wrong-chain') credit.network = 'test'
    if (fault === 'ambiguous') credits.push(credit)
    credits.push(credit)
    await expect(accept()).rejects.toThrow('Ambiguous')
    expect(payee.internalizeAction).not.toHaveBeenCalled()
    expect(acknowledge).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(1)
  }
)

test.each(['id', 'signature', 'sender', 'duplicate', 'oversized', 'missing'])(
  'rejects a %s receipt mismatch',
  async fault => {
    const { acceptOriginal, makeClient, journal, inbox } = setup()
    await acceptOriginal()
    const receipts = inbox.get('wallet-payment-receipts-v1')!
    const body = receipts[0].body as { signature: number[] }
    if (fault === 'id') receipts[0].messageId = 'ff'.repeat(32)
    if (fault === 'signature') body.signature[body.signature.length - 1] ^= 1
    if (fault === 'sender') receipts[0].sender = sender
    if (fault === 'duplicate') receipts.push(receipts[0])
    if (fault === 'oversized') body.signature.push(...Array(73).fill(0))
    if (fault === 'missing') receipts[0].body = 'unreadable'
    await expect(makeClient().verifyPaymentReceipt(intent, journal)).resolves.toBe(false)
  }
)

test.each(['recipient', 'id', 'host', 'amount', 'chain', 'hash', 'txid', 'outputIndex', 'token'])(
  'cannot send a changed %s from the journal',
  async fault => {
    const { makeClient, journal, send, records } = setup()
    await makeClient().prepareRecoverablePayment(intent, journal)
    const saved = records.get(id)!
    if (fault === 'recipient') saved.recipient = sender
    if (fault === 'id') saved.id = id + 'x'
    if (fault === 'host') saved.host = 'https://relay2.example.org'
    if (fault === 'amount') saved.amount = 26
    if (fault === 'chain') saved.network = 'test'
    if (fault === 'hash') saved.tokenHash = '00'.repeat(32)
    if (fault === 'txid') saved.txid = '00'.repeat(32)
    if (fault === 'outputIndex') saved.outputIndex = 1
    if (fault === 'token') saved.token.customInstructions.derivationSuffix = 'Yg=='
    await expect(makeClient().deliverRecoverablePayment(intent, journal)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  }
)

test('fails closed on identity and exact chain before reserving or paying', async () => {
  const { payer, journal, makeClient, records } = setup()
  await expect(
    makeClient().prepareRecoverablePayment({ ...intent, sender: recipient }, journal)
  ).rejects.toThrow('identity')
  await expect(
    makeClient().prepareRecoverablePayment({ ...intent, network: 'ttn' }, journal)
  ).rejects.toThrow('network')
  payer.getNetwork.mockResolvedValue({ network: 'testnet' })
  await expect(
    makeClient().prepareRecoverablePayment({ ...intent, network: 'ttn' }, journal)
  ).rejects.toThrow('network')
  await expect(
    makeClient().prepareRecoverablePayment({ ...intent, network: 'test' }, journal)
  ).rejects.toThrow('currentNetwork reader')
  const ttn = new PeerPayClient({ walletClient: payer, currentNetwork: async () => 'ttn' })
  await expect(
    ttn.prepareRecoverablePayment({ ...intent, network: 'test' }, journal)
  ).rejects.toThrow('network')
  expect(records.size).toEqual(0)
  expect(payer.createAction).not.toHaveBeenCalled()
  await expect(
    ttn.prepareRecoverablePayment({ ...intent, network: 'ttn' }, journal)
  ).resolves.toMatchObject({ network: 'ttn' })
})

test('a relay payment challenge cannot spend from the delivery wallet', async () => {
  const { makeClient, journal, payer, send } = setup()
  await makeClient().prepareRecoverablePayment(intent, journal)
  send.mockImplementationOnce(async function (this: MessageBoxClient) {
    const wallet = (this as unknown as { walletClient: WalletInterface }).walletClient
    await wallet.createAction({ description: 'relay fee' })
    throw new Error('unexpected charge')
  })
  await expect(makeClient().deliverRecoverablePayment(intent, journal)).rejects.toThrow(
    'cannot move funds'
  )
  expect(payer.createAction).toHaveBeenCalledTimes(1)
})

test('durably checkpoints before signing and aborts only an unsigned reference if the save fails', async () => {
  const { makeClient, journal, payer, send } = setup()
  journal.checkpoint = async () => {
    throw new Error('disk unavailable')
  }
  await expect(makeClient().prepareRecoverablePayment(intent, journal)).rejects.toThrow()
  expect(payer.signAction).not.toHaveBeenCalled()
  expect(payer.abortAction).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})

test('does not sign or abort through a different network after checkpointing', async () => {
  const { makeClient, journal, payer } = setup()
  const save = journal.checkpoint
  journal.checkpoint = async checkpoint => {
    await save(checkpoint)
    payer.getNetwork.mockResolvedValue({ network: 'testnet' })
  }
  const failure = await makeClient()
    .prepareRecoverablePayment(intent, journal)
    .catch(error => error)
  expect(failure).toBeInstanceOf(PeerPaySettlementError)
  expect(failure).not.toBeInstanceOf(PeerPayCleanupRequiredError)
  expect(payer.signAction).not.toHaveBeenCalled()
  expect(payer.abortAction).not.toHaveBeenCalled()
  expect(await journal.loadCheckpoint(id)).toMatchObject({
    ...intent,
    reference: 'cGVlcnBheS11bml0'
  })
})

test('refuses two matching outputs before requesting a signature', async () => {
  const { makeClient, journal, payer } = setup()
  const create = payer.createAction.getMockImplementation()!
  payer.createAction.mockImplementationOnce(async args => {
    return await create({ ...args, outputs: [args.outputs![0], args.outputs![0]] })
  })
  const failure = await makeClient()
    .prepareRecoverablePayment(intent, journal)
    .catch(error => error)
  expect(failure).toBeInstanceOf(PeerPaySettlementError)
  expect(failure).not.toBeInstanceOf(PeerPayCleanupRequiredError)
  expect(payer.signAction).not.toHaveBeenCalled()
  expect(payer.abortAction).toHaveBeenCalledTimes(1)
  expect(payer.abortAction).toHaveBeenCalledWith({ reference: 'cGVlcnBheS11bml0' }, undefined)
})

test('after a lost signing reply, reattach only the labelled original without any new financial operation', async () => {
  const { makeClient, journal, payer, send } = setup()
  payer.signAction.mockImplementationOnce(async () => {
    expect(await journal.loadCheckpoint(id)).toMatchObject({ ...intent, outputIndex: 0 })
    throw new Error('response lost')
  })
  await expect(makeClient().prepareRecoverablePayment(intent, journal)).rejects.toThrow()
  expect(payer.abortAction).not.toHaveBeenCalled()
  const lookup = jest.fn(async () => payer.original())
  const saved = await makeClient().recoverOriginalPayment(intent, journal, lookup)
  expect(lookup).toHaveBeenCalledWith(id, saved.txid)
  expect(payer.listActions).toHaveBeenCalledWith(
    { labels: [id], includeLabels: true, limit: 2, seekPermission: false },
    undefined
  )
  expect(send).not.toHaveBeenCalled()
  await makeClient().deliverRecoverablePayment(intent, journal)
  expect(send).toHaveBeenCalledTimes(1)
  expect(payer.signAction).toHaveBeenCalledTimes(1)
  expect(payer.createAction).toHaveBeenCalledTimes(1)
  await expect(makeClient().recoverOriginalPayment(intent, journal, lookup)).rejects.toThrow(
    'already retained'
  )
})

test.each(['missing', 'template', 'txid', 'unsigned', 'ambiguous', 'sender', 'intent'])(
  'recovery refuses %s evidence',
  async fault => {
    const { makeClient, journal, payer, send } = setup()
    payer.signAction.mockRejectedValueOnce(new Error('lost'))
    await expect(makeClient().prepareRecoverablePayment(intent, journal)).rejects.toThrow()
    const original = (await journal.loadCheckpoint(id))!
    const history = await payer.listActions({ labels: [id] })
    if (fault === 'template')
      journal.loadCheckpoint = async () => ({ ...original, templateHash: 'ff'.repeat(32) })
    if (fault === 'sender')
      journal.loadCheckpoint = async () => ({ ...original, sender: recipient })
    if (fault === 'intent') journal.loadCheckpoint = async () => ({ ...original, id: 'different' })
    if (fault === 'unsigned') history.actions[0].status = 'unsigned'
    if (fault === 'txid') history.actions[0].txid = 'ff'.repeat(32)
    if (fault === 'ambiguous') history.totalActions = 2
    payer.listActions.mockResolvedValueOnce(history)
    const read = async () => (fault === 'missing' ? undefined : payer.original())
    await expect(makeClient().recoverOriginalPayment(intent, journal, read)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
    expect(await journal.load(id)).toBeUndefined()
    expect(payer.signAction).toHaveBeenCalledTimes(1)
    expect(payer.abortAction).not.toHaveBeenCalled()
  }
)

test('legacy IDs stay on the established acceptance path', async () => {
  const { receiver, payee, send } = setup()
  await expect(
    receiver.acceptPaymentWithReceipt('ff'.repeat(32), 'main', host, async () => [])
  ).rejects.toThrow('intent ID')
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

test.each([true, false])(
  'keeps a failed internalization local with logging enabled = %s',
  async enabled => {
    const logger = await import('../Utils/logger.js')
    const { payee, accept, sendOriginal, acknowledge } = setup()
    await sendOriginal()
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const failure = Object.assign(new Error('private failure data'), { code: 'WERR_INTERNAL' })
    payee.internalizeAction.mockRejectedValueOnce(failure)
    try {
      if (enabled) logger.enable()
      else logger.disable()
      await expect(accept()).rejects.toMatchObject({
        name: 'PeerPaySettlementError',
        code: 'brc29.internalize_failed',
        stage: 'wallet-internalize',
        walletCode: 'WERR_INTERNAL'
      })
      expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
      expect(acknowledge).not.toHaveBeenCalled()
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private failure data|WERR_INTERNAL/)
    } finally {
      logger.disable()
    }
  }
)

test('malformed signable bytes are rejected inside the unsigned cleanup scope', async () => {
  const { makeClient, journal, payer } = setup()
  payer.createAction.mockResolvedValueOnce({
    signableTransaction: { reference: 'YWN0aW9u', tx: [0] }
  })
  await expect(makeClient().prepareRecoverablePayment(intent, journal)).rejects.toThrow()
  expect(payer.abortAction).toHaveBeenCalledWith({ reference: 'YWN0aW9u' }, undefined)
  expect(payer.signAction).not.toHaveBeenCalled()
  expect(await journal.loadCheckpoint(id)).toBeUndefined()
})

test('a wallet switch during an invalid proposal cannot abort another identity’s action', async () => {
  const { makeClient, journal, payer } = setup()
  const create = payer.createAction.getMockImplementation()!
  payer.createAction.mockImplementationOnce(async args => {
    const result = await create({ ...args, outputs: [args.outputs![0], args.outputs![0]] })
    jest.spyOn(payer, 'getPublicKey').mockResolvedValue({ publicKey: recipient })
    return result
  })
  await expect(makeClient().prepareRecoverablePayment(intent, journal)).rejects.toMatchObject({
    name: 'PeerPayCleanupRequiredError',
    reference: 'cGVlcnBheS11bml0'
  })
  expect(payer.signAction).not.toHaveBeenCalled()
  expect(payer.abortAction).not.toHaveBeenCalled()
})

test.each(['refused', 'lost reply', 'network switch', 'checkpoint unavailable'])(
  'retains the unsigned reference locally when cancellation is unconfirmed (%s)',
  async fault => {
    const { payer, journal, send } = setup()
    const reference = 'cGVlcnBheS11bml0'
    const client = new PeerPayClient({ walletClient: payer, enableLogging: true })
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    const logger = await import('../Utils/logger.js')
    try {
      if (fault === 'checkpoint unavailable') {
        journal.checkpoint = async () => {
          throw new Error('private journal failure')
        }
      } else {
        payer.createAction.mockImplementationOnce(async () => {
          if (fault === 'network switch') payer.getNetwork.mockResolvedValue({ network: 'testnet' })
          return { signableTransaction: { reference, tx: [0] } }
        })
      }
      if (fault === 'lost reply')
        payer.abortAction.mockRejectedValueOnce(new Error('private wallet failure'))
      else payer.abortAction.mockResolvedValueOnce({ aborted: false })
      const failure: unknown = await client
        .prepareRecoverablePayment(intent, journal)
        .catch(reason => reason)
      expect(failure).toBeInstanceOf(PeerPaySettlementError)
      expect(failure).toBeInstanceOf(PeerPayCleanupRequiredError)
      if (!(failure instanceof PeerPayCleanupRequiredError))
        throw new Error('Missing local cleanup error')
      expect(failure.code).toBe('peerpay.cleanup_required')
      expect(failure.reference).toBe(reference)
      expect(failure.cause).toBeUndefined()
      const output = JSON.stringify([
        failure,
        failure.message,
        failure.stack,
        log.mock.calls,
        warn.mock.calls,
        error.mock.calls
      ])
      expect(output).not.toMatch(/cGVlcnBheS11bml0|private wallet failure|private journal failure/)
      expect(payer.abortAction).toHaveBeenCalledTimes(fault === 'network switch' ? 0 : 1)
      expect(payer.signAction).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
      expect(await journal.loadCheckpoint(id)).toBeUndefined()
      expect(await journal.reserve(intent)).toBe(false)
    } finally {
      logger.disable()
    }
  }
)

test('refuses a compact signing preview with an unreported grandparent', async () => {
  const { makeClient, payer, journal } = setup()
  const create = payer.createAction.getMockImplementation()!
  payer.createAction.mockImplementationOnce(async args => {
    const { signableTransaction } = await create(args)
    const template = Transaction.fromAtomicBEEF(signableTransaction.tx)
    const parent = template.inputs[0].sourceTransaction!
    parent.addInput({
      sourceTXID: 'ab'.repeat(32),
      sourceOutputIndex: 0,
      unlockingScript: Script.fromASM('OP_1')
    })
    template.inputs[0].sourceTXID = parent.id('hex')
    return {
      tx: undefined,
      txid: undefined,
      signableTransaction: { ...signableTransaction, tx: template.toAtomicBEEF(true) }
    }
  })
  await expect(makeClient().prepareRecoverablePayment(intent, journal)).rejects.toThrow()
  expect(payer.abortAction).toHaveBeenCalledTimes(1)
  expect(payer.signAction).not.toHaveBeenCalled()
  expect(await journal.loadCheckpoint(id)).toBeUndefined()
})

test.each([1_100_000, 800_000])(
  'rejects a %i-byte ancestor before signing an undeliverable token',
  async size => {
    const { makeClient, journal, payer, send } = setup()
    const create = payer.createAction.getMockImplementation()!
    payer.createAction.mockImplementationOnce(async args => {
      const result = await create(args)
      const template = Transaction.fromAtomicBEEF(result.signableTransaction.tx)
      const ancestor = new Transaction()
      ancestor.addOutput({ satoshis: 1_000, lockingScript: Script.fromHex('ff'.repeat(size)) })
      template.inputs[0].sourceTransaction = ancestor
      template.inputs[0].sourceTXID = ancestor.id('hex')
      const tx = template.toAtomicBEEF(true)
      expect(tx.length).toBeLessThan(MAX_MESSAGE_BODY_BYTES)
      expect(JSON.stringify(tx).length > MAX_MESSAGE_BODY_BYTES).toBe(size > 1_000_000)
      return { signableTransaction: { ...result.signableTransaction, tx } }
    })
    await expect(makeClient().prepareRecoverablePayment(intent, journal)).rejects.toThrow()
    expect(payer.abortAction).toHaveBeenCalledTimes(1)
    expect(payer.signAction).not.toHaveBeenCalled()
    expect(await journal.load(id)).toBeUndefined()
    expect(send).not.toHaveBeenCalled()
  }
)

test('wire budget matches the real encrypted serializer at its last valid UTF-8 byte', async () => {
  const account = wallet(senderKey)
  const client = new MessageBoxClient({ host, walletClient: account })
  const request = jest.spyOn(client.authFetch, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers({
      'x-bsv-auth-identity-key': new PrivateKey(103).toPublicKey().toString()
    }),
    bodyUsed: false,
    json: async () => ({ status: 'success', results: [{ recipient, messageId: id }] })
  } as Response)
  const available =
    3 * Math.floor((MAX_MESSAGE_BODY_BYTES - '{"encryptedMessage":""}'.length) / 4) - 48
  const body = 'é'.repeat(Math.floor(available / 2)) + 'x'.repeat(available % 2)
  expect(new TextEncoder().encode(body)).toHaveLength(available)
  const message = { messageBox: 'payment_inbox', recipient, messageId: id, body }
  expect(encryptedBodyFits(available)).toBe(true)
  await expect(client.sendMessage(message, host)).resolves.toMatchObject({ messageId: id })
  const envelope = JSON.parse(String(request.mock.calls[0][1]?.body)).message.body
  expect(envelope.length).toBeLessThanOrEqual(MAX_MESSAGE_BODY_BYTES)
  expect(envelope.length).toBeGreaterThan(MAX_MESSAGE_BODY_BYTES - 4)
  expect(encryptedBodyFits(available + 1)).toBe(false)
  await expect(client.sendMessage({ ...message, body: body + 'x' }, host)).rejects.toThrow(
    'Encrypted Message Box body'
  )
  expect(request).toHaveBeenCalledTimes(1)
}, 30_000)

async function minedOriginal() {
  const fixture = setup()
  const { payer, makeClient, journal } = fixture
  payer.signAction.mockRejectedValueOnce(new Error('response lost'))
  await expect(makeClient().prepareRecoverablePayment(intent, journal)).rejects.toThrow()
  const original = Transaction.fromAtomicBEEF(payer.original())
  const txid = original.id('hex')
  const height = 850_000
  const proof = new MerklePath(height, [
    [
      { offset: 0, hash: '11'.repeat(32) },
      { offset: 1, hash: txid, txid: true }
    ]
  ])
  original.merklePath = proof
  const bytes = original.toAtomicBEEF()
  const root = Utils.toHex(Utils.toArray(proof.computeRoot(txid), 'hex').reverse())
  const header = '00'.repeat(36) + root + '00'.repeat(12)
  const getHeaderForHeight = jest.fn(async () => ({ header }))
  const getHeight = jest.fn(async () => ({ height }))
  Object.assign(payer, { getHeaderForHeight, getHeight })
  expect(Transaction.fromAtomicBEEF(bytes).inputs[0].sourceTransaction).toBeUndefined()
  const recover = () => makeClient().recoverOriginalPayment(intent, journal, async () => bytes)
  return { ...fixture, txid, height, header, bytes, getHeight, getHeaderForHeight, recover }
}

test('recovers the same signed original when its verified proof has replaced its ancestors', async () => {
  const { journal, txid, height, bytes, getHeaderForHeight, recover, payer, send } =
    await minedOriginal()
  await expect(recover()).resolves.toMatchObject({ txid, token: { transaction: bytes } })
  expect(getHeaderForHeight).toHaveBeenCalledWith({ height }, undefined)
  expect(await journal.load(id)).toMatchObject({ txid, outputIndex: 0 })
  expect(payer.signAction).toHaveBeenCalledTimes(1)
  expect(payer.abortAction).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

test.each(['unavailable', 'wrong-root', 'future-height', 'identity', 'network'])(
  'refuses %s evidence during proof recovery',
  async fault => {
    const { journal, payer, getHeaderForHeight, getHeight, height, header, recover, send } =
      await minedOriginal()
    if (fault === 'unavailable') getHeaderForHeight.mockRejectedValueOnce(new Error('unavailable'))
    if (fault === 'wrong-root')
      getHeaderForHeight.mockResolvedValueOnce({ header: '00'.repeat(80) })
    if (fault === 'future-height') getHeight.mockResolvedValueOnce({ height: height - 1 })
    if (fault === 'identity' || fault === 'network')
      getHeaderForHeight.mockImplementationOnce(async () => {
        if (fault === 'identity')
          jest.spyOn(payer, 'getPublicKey').mockResolvedValue({ publicKey: recipient })
        else payer.getNetwork.mockResolvedValue({ network: 'testnet' })
        return { header }
      })
    await expect(recover()).rejects.toThrow()
    expect(await journal.load(id)).toBeUndefined()
    expect(await journal.loadCheckpoint(id)).toMatchObject(intent)
    expect(payer.createAction).toHaveBeenCalledTimes(1)
    expect(payer.signAction).toHaveBeenCalledTimes(1)
    expect(payer.abortAction).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  }
)

test('receives a complete legacy BEEF as the same BRC-29 output, with no new funding', async () => {
  const { sendOriginal, inbox, payee, receiver, acknowledge } = setup()
  const payment = await sendOriginal()
  const row = inbox.get('payment_inbox')![0]
  const tx = Transaction.fromAtomicBEEF(payment.token.transaction)
  row.body = { ...payment.token, transaction: tx.toBEEF() }
  const [notice] = await receiver.findIncomingPaymentsByMessageId(id, host)
  expect(Transaction.fromAtomicBEEF(notice.token.transaction).id('hex')).toBe(payment.txid)
  await receiver.acceptPayment(notice)
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  expect(payee.createAction).not.toHaveBeenCalled()
  expect(acknowledge).toHaveBeenCalledWith({ host, messageIds: [id] })
})

test('a detached notice cannot accept or reject a replacement using its relay ID', async () => {
  const { sendOriginal, inbox, payee, receiver, makeClient, journal, acknowledge } = setup()
  const a = await sendOriginal()
  const [notice] = await receiver.findIncomingPaymentsByMessageId(id, host)
  const b = await makeClient().prepareRecoverablePayment(
    { ...intent, id: id.slice(0, -1) + '0' },
    journal
  )
  expect(b.txid).not.toEqual(a.txid)
  inbox.get('payment_inbox')![0].body = { ...b.token }
  jest.spyOn(receiver, 'listMessagesLite').mockResolvedValue(inbox.get('payment_inbox')!)
  const detached = JSON.parse(JSON.stringify(notice))
  await expect(receiver.acceptPayment(detached)).rejects.toThrow('authenticated inbox')
  await expect(receiver.rejectPayment(detached)).rejects.toThrow('authenticated inbox')
  expect(acknowledge).not.toHaveBeenCalled()
  expect(payee.internalizeAction).not.toHaveBeenCalled()
})

test('a malformed sibling cannot disappear from the indexed uniqueness check', async () => {
  const { sendOriginal, inbox, payee, receiver, acknowledge } = setup()
  await sendOriginal()
  const [notice] = await receiver.findIncomingPaymentsByMessageId(id, host)
  const messages = inbox.get('payment_inbox')!
  messages.push({ ...messages[0], body: 'invalid' })
  await expect(receiver.acceptPayment(notice)).rejects.toThrow('authenticated inbox')
  expect(acknowledge).not.toHaveBeenCalled()
  expect(payee.internalizeAction).not.toHaveBeenCalled()
})

test('legacy acknowledgement rechecks the original after custody without undoing credit', async () => {
  const { sendOriginal, inbox, payee, receiver, acknowledge } = setup()
  await sendOriginal()
  const [notice] = await receiver.findIncomingPaymentsByMessageId(id, host)
  payee.internalizeAction.mockImplementation(async () => {
    inbox.get('payment_inbox')![0].body = { ...notice.token, note: 'replacement' }
    return { accepted: true }
  })
  await expect(receiver.acceptPayment(notice)).resolves.toMatchObject({ payment: notice })
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  expect(acknowledge).not.toHaveBeenCalled()
})

test('a receipt does not authorize deleting a replacement on the same legacy relay', async () => {
  const { sendOriginal, inbox, payee, acknowledge, credits, accept } = setup()
  const payment = await sendOriginal()
  payee.internalizeAction.mockImplementation(async () => {
    credits.push({
      recipient,
      sender,
      network: 'main',
      txid: payment.txid,
      outputIndex: 0,
      amount: intent.amount
    })
    inbox.get('payment_inbox')![0].body = { ...payment.token, note: 'replacement' }
    return { accepted: true }
  })
  await expect(accept()).resolves.toMatchObject({ receiptSent: true, acknowledged: false })
  expect(acknowledge).not.toHaveBeenCalled()
})

test('rejects incomplete, duplicated, unrelated, trailing and ambiguous legacy data without wallet work', async () => {
  const { sendOriginal, inbox, payee, receiver, acknowledge } = setup()
  const payment = await sendOriginal()
  const row = inbox.get('payment_inbox')![0]
  const tx = Transaction.fromAtomicBEEF(payment.token.transaction)
  const partial = Transaction.fromBinary(tx.toBinary()).toBEEF(true)
  const complete = tx.toBEEF(false)
  const duplicate = Beef.fromBinaryStrict(complete)
  duplicate.txs.push(duplicate.txs[0])
  const unrelated = Beef.fromBinaryStrict(complete)
  unrelated.mergeTransaction(new Transaction())
  for (const transaction of [
    partial,
    duplicate.toBinary(),
    unrelated.toBinary(),
    [...complete, 0]
  ]) {
    row.body = { ...payment.token, transaction }
    await expect(receiver.findIncomingPaymentsByMessageId(id, host)).resolves.toEqual([])
  }
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(acknowledge).not.toHaveBeenCalled()
})

test('a complete BEEF v2 is upgraded without guessing another output or sender', async () => {
  const { sendOriginal, inbox, payee, receiver, acknowledge } = setup()
  const payment = await sendOriginal()
  const row = inbox.get('payment_inbox')![0]
  const graph = new Beef()
  graph.mergeTransaction(Transaction.fromAtomicBEEF(payment.token.transaction))
  const transaction = graph.toBinary()
  row.body = { ...payment.token, transaction }
  const [notice] = await receiver.findIncomingPaymentsByMessageId(id, host)
  expect(Transaction.fromAtomicBEEF(notice.token.transaction).id('hex')).toBe(payment.txid)
  for (const invalid of [{ amount: 99 }, { outputIndex: 100 }, { sender: recipient }]) {
    row.body = { ...payment.token, transaction, ...invalid }
    await expect(receiver.acceptPayment(notice)).rejects.toThrow('authenticated inbox')
  }
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(acknowledge).not.toHaveBeenCalled()
})

test('a changed or missing revision cannot downgrade a previously bound payment', async () => {
  const { sendOriginal, inbox, payee, receiver, acknowledge } = setup()
  await sendOriginal()
  const row = inbox.get('payment_inbox')![0]
  Object.assign(row, { ackRevision: 'ab'.repeat(32) })
  const [notice] = await receiver.findIncomingPaymentsByMessageId(id, host)
  for (const ackRevision of ['cd'.repeat(32), 'invalid', null]) {
    Object.assign(row, { ackRevision })
    await expect(receiver.acceptPayment(notice)).rejects.toThrow()
  }
  Reflect.deleteProperty(row, 'ackRevision')
  await expect(receiver.acceptPayment(notice)).rejects.toThrow('authenticated inbox')
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(acknowledge).not.toHaveBeenCalled()
})

test('a stale conditional ACK cannot fall back to ID-only after successful wallet import', async () => {
  const { sendOriginal, inbox, payee, receiver, acknowledge } = setup()
  await sendOriginal()
  const ackRevision = 'ab'.repeat(32)
  acknowledge.mockRestore()
  Object.assign(inbox.get('payment_inbox')![0], { ackRevision })
  const [notice] = await receiver.findIncomingPaymentsByMessageId(id, host)
  const fetch = jest
    .spyOn(AuthFetch.prototype, 'fetch')
    .mockImplementation(async () =>
      Response.json(
        { status: 'error', code: 'ERR_MESSAGE_CHANGED' },
        { status: 409, headers: { 'x-bsv-auth-identity-key': sender } }
      )
    )
  await expect(receiver.acceptPayment(notice)).resolves.toMatchObject({ payment: notice })
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  expect(acknowledge).not.toHaveBeenCalled()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0][0]).toBe(host + '/acknowledgeMessage')
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
    expectedMessage: { messageId: id, ackRevision }
  })
})

test('distinct relay rows with one ID both remain available to the recipient', async () => {
  const { sendOriginal, makeClient, journal, payee, acknowledge } = setup()
  const original = await sendOriginal()
  const second = await makeClient().prepareRecoverablePayment(
    { ...intent, id: id.slice(0, -1) + '0' },
    journal
  )
  const other = 'https://second.example.org'
  const client = new PeerPayClient({ walletClient: payee, messageBoxHost: host })
  jest.spyOn(client, 'queryAdvertisements').mockResolvedValue([{ host: other }] as never)
  const fetch = jest.spyOn(AuthFetch.prototype, 'fetch').mockImplementation(async url => {
    const { token } = String(url) === other + '/listMessages' ? second : original
    const response = Response.json({}, { headers: { 'x-bsv-auth-identity-key': sender } })
    // Keep the fetched rows in the test realm, just like a browser JSON response.
    jest.spyOn(response, 'json').mockResolvedValue({
      status: 'success',
      messages: [{ messageId: id, sender, body: JSON.stringify(token) }]
    })
    return response
  })
  const payments = await client.listIncomingPayments()
  expect(
    payments.map(p => Transaction.fromAtomicBEEF(p.token.transaction).id('hex')).sort()
  ).toEqual([original.txid, second.txid].sort())
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(acknowledge).not.toHaveBeenCalled()
})

async function creditedDelivery() {
  const { sendOriginal, payee, acknowledge, send } = setup()
  const original = await sendOriginal()
  const revision = '41'.repeat(32)
  const row: { messageId: string; sender: string; body: string; ackRevision?: string } = {
    messageId: id,
    sender,
    body: JSON.stringify(original.token),
    ackRevision: revision
  }
  const client = () =>
    new PeerPayClient({ walletClient: payee, messageBoxHost: 'https://default.example.org' })
  const headers = { 'x-bsv-auth-identity-key': sender }
  const fetch = jest
    .spyOn(AuthFetch.prototype, 'fetch')
    .mockImplementation(async (url, options) => {
      if (url === host + '/acknowledgeMessage')
        return Response.json({ status: 'success' }, { headers })
      const { limit } = JSON.parse(String(options?.body))
      return Response.json(
        { status: 'success', messages: [row], hasMore: false, limit, offset: 0, nextOffset: 1 },
        { headers }
      )
    })
  const credit: PeerPayCredit = {
    sender,
    recipient,
    network: 'main',
    txid: original.txid,
    outputIndex: 0,
    amount: intent.amount
  }
  return { client, payee, row, fetch, credit, acknowledge, send }
}

test('after restart, only one proven durable credit can remove the original without paying again', async () => {
  const { client, payee, row, fetch, credit, acknowledge, send } = await creditedDelivery()
  const listed = await client().listIncomingPaymentsPage({ host })
  const resumed = client()
  const readCredits = jest.fn(async () => [credit])
  await expect(
    resumed.acknowledgeCreditedPayment(listed.payments[0], 'main', readCredits)
  ).rejects.toThrow('Re-list')
  const [payment] = (await resumed.listIncomingPaymentsPage({ host, messageId: id })).payments
  await resumed.acknowledgeCreditedPayment(payment, 'main', readCredits)
  expect(readCredits).toHaveBeenCalledTimes(1)
  expect(readCredits).toHaveBeenCalledWith(credit)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    host + '/listMessages',
    host + '/listMessages',
    host + '/listMessages',
    host + '/acknowledgeMessage'
  ])
  for (const [, options] of fetch.mock.calls) {
    expect(options).toMatchObject({ allowPayments: false, requireMutualAuth: true })
  }
  expect(JSON.parse(String(fetch.mock.calls[3][1]?.body))).toEqual({
    expectedMessage: { messageId: id, ackRevision: row.ackRevision }
  })
  expect(acknowledge).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(1)
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(payee.createAction).not.toHaveBeenCalled()
})

test('cleanup rejects changed, unproven and unversioned deliveries without falling back to IDs', async () => {
  const { client, payee, row, fetch, credit, acknowledge } = await creditedDelivery()
  const receiver = client()
  const [payment] = (await receiver.listIncomingPaymentsPage({ host })).payments
  for (const evidence of [
    [],
    [credit, credit],
    [{ ...credit, txid: 'ee'.repeat(32) }],
    [{ ...credit, outputIndex: 1 }]
  ]) {
    await expect(
      receiver.acknowledgeCreditedPayment(payment, 'main', async () => evidence)
    ).rejects.toThrow('credit')
  }
  const readCredits = jest.fn(async () => [credit])
  row.ackRevision = '42'.repeat(32)
  await expect(receiver.acknowledgeCreditedPayment(payment, 'main', readCredits)).rejects.toThrow(
    'authenticated inbox'
  )
  delete row.ackRevision
  const [legacy] = (await receiver.listIncomingPaymentsPage({ host })).payments
  await expect(receiver.acknowledgeCreditedPayment(legacy, 'main', readCredits)).rejects.toThrow(
    'conditional'
  )
  await expect(receiver.acceptPayment({ messageId: id } as typeof legacy)).rejects.toThrow(
    'Re-list'
  )
  await expect(receiver.rejectPayment({ messageId: id } as typeof legacy)).rejects.toThrow(
    'Re-list'
  )
  expect(readCredits).not.toHaveBeenCalled()
  expect(fetch.mock.calls.every(([url]) => url === host + '/listMessages')).toBe(true)
  expect(acknowledge).not.toHaveBeenCalled()
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(payee.createAction).not.toHaveBeenCalled()
})

test('a confirmed v1 receipt uses only the authenticated revision for deletion', async () => {
  const { sendOriginal, inbox, payee, credits, accept, acknowledge } = setup()
  const payment = await sendOriginal()
  const ackRevision = '51'.repeat(32)
  Object.assign(inbox.get('payment_inbox')![0], { ackRevision })
  credits.push({
    recipient,
    sender,
    network: 'main',
    txid: payment.txid,
    outputIndex: 0,
    amount: intent.amount
  })
  const fetch = jest
    .spyOn(AuthFetch.prototype, 'fetch')
    .mockImplementation(async () =>
      Response.json({ status: 'success' }, { headers: { 'x-bsv-auth-identity-key': sender } })
    )
  await expect(accept()).resolves.toMatchObject({ receiptSent: true, acknowledged: true })
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(acknowledge).not.toHaveBeenCalled()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0][0]).toBe(host + '/acknowledgeMessage')
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
    expectedMessage: { messageId: id, ackRevision }
  })
})

test.each(['default index', 'key order', 'nested order', 'plain BEEF'])(
  'a copied payment with equivalent %s matches the same authenticated output',
  async variant => {
    const { sendOriginal, receiver, inbox, payee, acknowledge } = setup()
    const original = await sendOriginal()
    const { amount, transaction, customInstructions, outputIndex } = original.token
    const { derivationSuffix, derivationPrefix } = customInstructions
    const token = {
      'default index': { customInstructions, transaction, amount },
      'key order': { amount, transaction, customInstructions, outputIndex },
      'nested order': {
        customInstructions: { derivationSuffix, derivationPrefix },
        transaction,
        amount,
        outputIndex
      },
      'plain BEEF': {
        customInstructions,
        transaction: Transaction.fromAtomicBEEF(transaction).toBEEF(false),
        amount,
        outputIndex
      }
    }[variant]!
    jest.spyOn(receiver, 'listMessagesLite').mockResolvedValue(inbox.get('payment_inbox')!)
    await receiver.acceptPayment({ messageId: id, sender, token })
    expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
    expect(acknowledge).toHaveBeenCalledTimes(1)
  }
)

test('canonicalization cannot replace sender, instructions, amount or selected output', async () => {
  const { sendOriginal, receiver, inbox, payee, acknowledge } = setup()
  const { token } = await sendOriginal()
  jest.spyOn(receiver, 'listMessagesLite').mockResolvedValue(inbox.get('payment_inbox')!)
  const incoming = { messageId: id, sender, token }
  for (const change of [
    { sender: recipient },
    { token: { ...token, amount: token.amount + 1 } },
    { token: { ...token, outputIndex: 1 } },
    {
      token: {
        ...token,
        customInstructions: { ...token.customInstructions, derivationSuffix: 'YQ==' }
      }
    }
  ]) {
    await expect(receiver.acceptPayment({ ...incoming, ...change })).rejects.toThrow(
      'authenticated inbox'
    )
  }
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(acknowledge).not.toHaveBeenCalled()
})

test.each([
  'forward',
  'spread',
  'refuse',
  'drop revision',
  'drop host',
  'change relay',
  'wrong revision',
  'different ID',
  'multiple IDs'
])(
  'a conditional nonpaged ACK respects the public wrapper and cannot downgrade on %s',
  async mode => {
    const { sendOriginal, inbox, receiver, payee, acknowledge } = setup()
    await sendOriginal()
    const ackRevision = '6a'.repeat(32)
    Object.assign(inbox.get('payment_inbox')![0], { ackRevision })
    const [notice] = await receiver.findIncomingPaymentsByMessageId(id, host)
    acknowledge.mockRestore()
    const fetch = jest
      .spyOn(AuthFetch.prototype, 'fetch')
      .mockImplementation(async () =>
        Response.json({ status: 'success' }, { headers: { 'x-bsv-auth-identity-key': sender } })
      )
    const sendAck = receiver.acknowledgeMessage.bind(receiver)
    const hook = jest.spyOn(receiver, 'acknowledgeMessage').mockImplementation(async args => {
      if (mode === 'refuse') throw new Error('No durable credit')
      if (mode === 'drop revision') return await sendAck({ host, messageIds: args.messageIds })
      if (mode === 'drop host') return await sendAck({ ...args, host: undefined })
      if (mode === 'change relay')
        return await sendAck({ ...args, host: 'https://other.example.org' })
      if (mode === 'wrong revision') return await sendAck({ ...args, ackRevision: '99'.repeat(32) })
      if (mode === 'different ID') return await sendAck({ ...args, messageIds: ['other'] })
      if (mode === 'multiple IDs') return await sendAck({ ...args, messageIds: [id, 'extra'] })
      return await sendAck(mode === 'forward' ? args : { ...args })
    })
    await expect(receiver.acceptPayment(notice)).resolves.toMatchObject({ payment: notice })
    expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
    expect(hook).toHaveBeenCalledTimes(1)
    expect(hook).toHaveBeenCalledWith({ messageIds: [id], host, ackRevision })
    if (mode === 'forward' || mode === 'spread') {
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(fetch.mock.calls[0][0]).toBe(host + '/acknowledgeMessage')
      expect(fetch.mock.calls[0][1]).toMatchObject({
        allowPayments: false,
        requireMutualAuth: true
      })
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
        expectedMessage: { messageId: id, ackRevision }
      })
    } else {
      expect(fetch).not.toHaveBeenCalled()
    }
  }
)

test('conditional protection is scoped to the active notice and expires after the hook', async () => {
  const { sendOriginal, inbox, receiver, acknowledge } = setup()
  await sendOriginal()
  const ackRevision = '61'.repeat(32)
  Object.assign(inbox.get('payment_inbox')![0], { ackRevision })
  const [notice] = await receiver.findIncomingPaymentsByMessageId(id, host)
  acknowledge.mockRestore()
  const fetch = jest
    .spyOn(AuthFetch.prototype, 'fetch')
    .mockImplementation(async () =>
      Response.json({ status: 'success' }, { headers: { 'x-bsv-auth-identity-key': sender } })
    )
  const sendAck = receiver.acknowledgeMessage.bind(receiver)
  jest.spyOn(receiver, 'acknowledgeMessage').mockImplementation(async () => {
    await sendAck({ messageIds: ['other'], host })
    return await sendAck({ messageIds: [id], host })
  })
  await receiver.acceptPayment(notice)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ messageIds: ['other'] })
  await expect(sendAck({ messageIds: [id], host, ackRevision })).rejects.toThrow('Conditional')
  expect(fetch).toHaveBeenCalledTimes(1)
})

const idOnly = { messageId: id } as Parameters<PeerPayClient['acceptPayment']>[0]

async function configuredInbox() {
  const fixture = setup()
  const original = await fixture.sendOriginal()
  const client = new PeerPayClient({ walletClient: fixture.payee, messageBoxHost: host })
  const rows = fixture.inbox.get('payment_inbox')!
  return { ...fixture, client, original, rows }
}

describe('legacy JavaScript payment selection', () => {
  for (const operation of ['acceptPayment', 'rejectPayment'] as const) {
    test.each(['list', 'indexed', 'live', 'page'])(
      operation + ' verifies the original after %s delivery',
      async path => {
        const { payee, row, fetch, acknowledge } = await creditedDelivery()
        const client = new PeerPayClient({ walletClient: payee, messageBoxHost: host })
        jest.mocked(MessageBoxClient.prototype.listMessagesLite).mockRestore()
        acknowledge.mockRestore()
        const request = fetch.getMockImplementation()!
        fetch.mockImplementation(async (...args) => {
          const response = await request(...args)
          const payload = JSON.parse(await response.text())
          jest.spyOn(response, 'json').mockResolvedValue(payload)
          return response
        })
        if (path === 'list') await client.listIncomingPayments(host)
        if (path === 'indexed') await client.findIncomingPaymentsByMessageId(id)
        if (path === 'page') await client.listIncomingPaymentsPage()
        if (path === 'live') {
          const listen = jest.spyOn(client, 'listenForLiveMessages').mockResolvedValue()
          const onPayment = jest.fn()
          await client.listenForLivePayments({ onPayment })
          listen.mock.calls[0][0].onMessage({
            messageId: id,
            sender,
            body: row.body,
            created_at: '',
            updated_at: ''
          })
          expect(onPayment).toHaveBeenCalledTimes(1)
        }
        expect(payee.getNetwork).not.toHaveBeenCalled()
        fetch.mockClear()
        await client[operation]({ ...idOnly })
        expect(payee.internalizeAction).toHaveBeenCalledTimes(operation === 'acceptPayment' ? 1 : 0)
        expect(payee.createAction).not.toHaveBeenCalled()
        expect(fetch.mock.calls.map(([url]) => url)).toEqual([
          host + '/listMessages',
          host + '/acknowledgeMessage'
        ])
        expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({
          messageId: id,
          limit: 2,
          includeAckRevision: true
        })
        expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
          expectedMessage: { messageId: id, ackRevision: row.ackRevision }
        })
        await client.findIncomingPaymentsByMessageId(id)
        await expect(client[operation](idOnly)).rejects.toThrow('Re-list')
      }
    )

    test(operation + ' refuses to follow a reassigned relay ID', async () => {
      const { client, original, makeClient, journal, payee, rows, acknowledge } =
        await configuredInbox()
      await client.findIncomingPaymentsByMessageId(id, host)
      const second = await makeClient().prepareRecoverablePayment(
        { ...intent, id: id.slice(0, -1) + '0' },
        journal
      )
      expect(second.txid).not.toBe(original.txid)
      rows[0].body = { ...second.token }
      await expect(client[operation](idOnly)).rejects.toThrow()
      const [fresh] = await client.findIncomingPaymentsByMessageId(id, host)
      await expect(client[operation](idOnly)).rejects.toThrow('Re-list')
      expect(acknowledge).not.toHaveBeenCalled()
      expect(payee.internalizeAction).not.toHaveBeenCalled()
      expect(payee.createAction).not.toHaveBeenCalled()
      await client.acceptPayment(fresh)
      expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
      expect(payee.getNetwork).not.toHaveBeenCalled()
    })
  }
})

test.each(['wrong relay', 'changed relay', 'another relay', 'duplicate', 'malformed', 'revision'])(
  'ID selection remains unavailable after an ambiguous listing (%s)',
  async fault => {
    const { client, rows, payee, acknowledge } = await configuredInbox()
    const other = 'https://elsewhere.example.org'
    const list = jest.spyOn(client, 'listMessages').mockResolvedValue(rows)
    if (fault !== 'wrong relay') await client.listIncomingPayments(host)
    if (fault === 'wrong relay' || fault === 'another relay')
      await client.listIncomingPayments(other)
    if (fault === 'changed relay') await client.init(other)
    if (fault === 'duplicate' || fault === 'malformed') {
      list.mockResolvedValueOnce([
        rows[0],
        { ...rows[0], body: fault === 'duplicate' ? rows[0].body : '' }
      ])
      await client.listIncomingPayments(host)
    }
    if (fault === 'revision') {
      list.mockResolvedValueOnce([{ ...rows[0], ackRevision: 'c1'.repeat(32) } as PeerMessage])
      await client.listIncomingPayments(host)
    }
    await client.listIncomingPayments(host)
    await expect(client.rejectPayment(idOnly)).rejects.toThrow('Re-list')
    expect(payee.internalizeAction).not.toHaveBeenCalled()
    expect(acknowledge).not.toHaveBeenCalled()
  }
)

test.each([
  ['wallet', 'mainnet'],
  ['network', 'mainnet'],
  ['ambiguous testnet', 'testnet'],
  ['ttn', 'testnet'],
  ['unknown', 'local']
] as const)(
  'an ID-only small rejection must still prove wallet and network (%s)',
  async (fault, networkPreset) => {
    const { payee, acknowledge } = await configuredInbox()
    const client = new PeerPayClient({
      walletClient: payee,
      messageBoxHost: host,
      networkPreset,
      currentNetwork: fault === 'ttn' ? async () => 'ttn' : undefined
    })
    await client.findIncomingPaymentsByMessageId(id, host)
    if (fault === 'wallet') {
      const changed = wallet(new PrivateKey(108))
      jest.spyOn(payee, 'getPublicKey').mockImplementation(changed.getPublicKey.bind(changed))
    } else payee.getNetwork.mockResolvedValue({ network: 'testnet' })
    await expect(client.rejectPayment(idOnly)).rejects.toThrow()
    expect(acknowledge).not.toHaveBeenCalled()
    expect(payee.internalizeAction).not.toHaveBeenCalled()
    expect(payee.createAction).not.toHaveBeenCalled()
  }
)

test('unbound, partial and copied selections never use an observed ID as a substitute', async () => {
  const { client, payee, acknowledge, rows } = await configuredInbox()
  jest.spyOn(client, 'listMessagesLite').mockResolvedValue(rows)
  const [notice] = await client.findIncomingPaymentsByMessageId(id, host)
  const restarted = new PeerPayClient({ walletClient: payee, messageBoxHost: host })
  await expect(restarted.rejectPayment(idOnly)).rejects.toThrow('Re-list')
  const copy = JSON.parse(JSON.stringify(notice))
  copy.token.amount += 1
  await expect(client.acceptPayment(copy)).rejects.toThrow('authenticated inbox')
  for (const invalid of [
    { ...idOnly, sender },
    { ...idOnly, token: undefined },
    { ...idOnly, host },
    Object.create(idOnly)
  ]) {
    const second = new PeerPayClient({ walletClient: payee, messageBoxHost: host })
    await second.findIncomingPaymentsByMessageId(id, host)
    await expect(second.rejectPayment(invalid)).rejects.toThrow('Re-list')
  }
  expect(acknowledge).not.toHaveBeenCalled()
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(payee.getNetwork).not.toHaveBeenCalled()
})

test('overflow never evicts or reassigns an earlier ID and exposes no payment records', async () => {
  const { client, rows, payee, acknowledge } = await configuredInbox()
  const name = 'private-selection-sample'
  const listed = jest
    .spyOn(client, 'listMessages')
    .mockResolvedValueOnce(
      Array.from({ length: 1000 }, (_, i) => ({ ...rows[0], messageId: i ? name + i : id }))
    )
  await client.listIncomingPayments(host)
  const overflow = { ...rows[0], messageId: name }
  listed.mockResolvedValue([overflow])
  await client.listIncomingPayments(host)
  await expect(client.rejectPayment({ messageId: name } as typeof idOnly)).rejects.toThrow(
    'Re-list'
  )
  expect(JSON.stringify(Object.keys(client))).not.toContain('legacySelections')
  expect(JSON.stringify(client)).not.toContain(name)
  await client.rejectPayment(idOnly)
  expect(acknowledge).toHaveBeenCalledTimes(1)
  listed.mockResolvedValue(rows)
  await client.listIncomingPayments(host)
  await expect(client.rejectPayment(idOnly)).rejects.toThrow('Re-list')
  expect(acknowledge).toHaveBeenCalledTimes(1)
  expect(payee.internalizeAction).not.toHaveBeenCalled()
})

test('a legacy decision still respects an exact old relay reread after import', async () => {
  const { client, rows, payee, acknowledge, original } = await configuredInbox()
  const [first] = await client.findIncomingPaymentsByMessageId(id, host)
  payee.internalizeAction.mockImplementation(async () => {
    rows[0].body = { ...original.token, note: 'replacement delivery' }
    return { accepted: true }
  })
  await expect(client.acceptPayment(idOnly)).resolves.toMatchObject({ payment: first })
  expect(acknowledge).not.toHaveBeenCalled()
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  await expect(client.acceptPayment(idOnly)).rejects.toThrow('Re-list')
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
})

test.each([
  'missing delivery',
  'no longer configured',
  'duplicate at lookup',
  'profile changed during verification'
])('an ID lookup with %s cannot silently authorize another attempt', async fault => {
  const { client, payee, acknowledge, rows } = await configuredInbox()
  const lookup = jest.spyOn(client, 'listMessagesLite').mockResolvedValue(rows)
  await client.findIncomingPaymentsByMessageId(id, host)
  if (fault === 'missing delivery') lookup.mockResolvedValueOnce([])
  if (fault === 'no longer configured') await client.init('https://elsewhere.example.org')
  if (fault === 'duplicate at lookup') lookup.mockResolvedValueOnce([...rows, ...rows])
  if (fault === 'profile changed during verification') {
    const read = payee.getPublicKey.bind(payee)
    let identities = 0
    jest.spyOn(payee, 'getPublicKey').mockImplementation(async args => {
      if (args.identityKey && ++identities === 2) return { publicKey: sender }
      return await read(args)
    })
  }
  await expect(client.acceptPayment(idOnly)).rejects.toThrow()
  await client.findIncomingPaymentsByMessageId(id, host)
  await expect(client.rejectPayment(idOnly)).rejects.toThrow('Re-list')
  expect(acknowledge).not.toHaveBeenCalled()
  expect(payee.internalizeAction).not.toHaveBeenCalled()
})

test('a matching test chain preserves the non-paged acknowledgement interceptor', async () => {
  const { payee, rows, acknowledge } = await configuredInbox()
  const client = new PeerPayClient({
    walletClient: payee,
    messageBoxHost: host,
    networkPreset: 'teratestnet',
    currentNetwork: async () => 'ttn'
  })
  payee.getNetwork.mockResolvedValue({ network: 'testnet' })
  const ackRevision = 'ce'.repeat(32)
  Object.assign(rows[0], { ackRevision })
  await client.findIncomingPaymentsByMessageId(id, host)
  acknowledge.mockRejectedValueOnce(new Error('Credit not recorded'))
  await client.acceptPayment(idOnly)
  expect(acknowledge).toHaveBeenCalledTimes(1)
  expect(acknowledge).toHaveBeenCalledWith({ messageIds: [id], host, ackRevision })
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  await expect(client.acceptPayment(idOnly)).rejects.toThrow('Re-list')
})

test('a conflicting observation during recipient verification prevents wallet work', async () => {
  const { client, payee, acknowledge, rows } = await configuredInbox()
  await client.findIncomingPaymentsByMessageId(id, host)
  jest.spyOn(client, 'listMessages').mockResolvedValue(rows)
  payee.getNetwork.mockImplementationOnce(async () => {
    await client.listIncomingPayments('https://elsewhere.example.org')
    return { network: 'mainnet' }
  })
  await expect(client.acceptPayment(idOnly)).rejects.toThrow('Re-list')
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(acknowledge).not.toHaveBeenCalled()
})

test('a refused cold decision cannot attach itself to the next payment listed under that ID', async () => {
  const { client, payee, acknowledge } = await configuredInbox()
  await expect(client.rejectPayment(idOnly)).rejects.toThrow('Re-list')
  const [payment] = await client.findIncomingPaymentsByMessageId(id, host)
  await expect(client.rejectPayment(idOnly)).rejects.toThrow('Re-list')
  expect(acknowledge).not.toHaveBeenCalled()
  await client.acceptPayment(payment)
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  expect(acknowledge).toHaveBeenCalledTimes(1)
})

async function receiptOnlyFixture() {
  const fixture = setup()
  const { sendOriginal, inbox, receiver, payee, receiptJournal } = fixture
  const { txid } = await sendOriginal()
  const row = inbox.get('payment_inbox')![0]
  const credit: PeerPayCredit = {
    sender,
    recipient,
    amount: intent.amount,
    outputIndex: 0,
    network: 'main',
    txid
  }
  const page = jest.spyOn(AuthFetch.prototype, 'fetch').mockImplementation(async (url, options) => {
    expect(url).toBe(host + '/listMessages')
    expect(options).toMatchObject({ allowPayments: false, requireMutualAuth: true })
    const { limit, messageId } = JSON.parse(String(options?.body))
    expect(messageId).toBe(id)
    const messages = (inbox.get('payment_inbox') ?? []).map(message => ({
      ...message,
      body: JSON.stringify(message.body)
    }))
    return Response.json(
      {
        status: 'success',
        limit,
        offset: 0,
        nextOffset: messages.length,
        hasMore: false,
        messages
      },
      { headers: { 'x-bsv-auth-identity-key': sender } }
    )
  })
  const [selected] = await receiver.findIncomingPaymentsByMessageId(id, host)
  const sign = jest.spyOn(payee, 'createSignature')
  const read = jest.fn(async () => [credit])
  const issue = () => receiver.sendCreditedPaymentReceipt(selected, 'main', read, receiptJournal)
  return { ...fixture, page, credit, selected, row, issue, read, sign }
}

test('separate a single import, durable credit, v1 receipt and later cleanup', async () => {
  const {
    receiver,
    selected,
    payee,
    acknowledge,
    send,
    issue,
    journal,
    makeClient,
    receipts,
    read,
    credit,
    sign
  } = await receiptOnlyFixture()
  await expect(receiver.acceptPaymentWithoutAcknowledgement(selected)).resolves.toMatchObject({
    paymentResult: { accepted: true }
  })
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  expect(acknowledge).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(1)
  expect(sign).not.toHaveBeenCalled()
  expect(await issue()).toEqual({ credit, receiptSent: true, acknowledged: false })
  expect(read).toHaveBeenCalledWith(credit)
  expect(await makeClient().verifyPaymentReceipt(intent, journal)).toBe(true)
  expect(receipts.size).toBe(1)
  expect(send).toHaveBeenCalledTimes(2)
  expect(acknowledge).not.toHaveBeenCalled()
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  expect(payee.createAction).not.toHaveBeenCalled()
})

test('a lost receipt response leaves a confirmed wallet credit and its original notice untouched', async () => {
  const {
    issue,
    makeClient,
    journal,
    loseNextReply,
    receipts,
    receiptJournal,
    send,
    payee,
    credit,
    acknowledge,
    inbox
  } = await receiptOnlyFixture()
  loseNextReply('wallet-payment-receipts-v1')
  for (let i = 0; i < 2; i++) {
    expect(await issue()).toEqual({ credit, receiptSent: false, acknowledged: false })
    expect(receipts.size).toBe(0)
  }
  const verified = await makeClient().readVerifiedPaymentReceipt(intent, journal)
  expect(verified).toBeDefined()
  await receiptJournal.save(verified!)
  const restarted = new PeerPayClient({ walletClient: payee })
  const [fresh] = (await restarted.listIncomingPaymentsPage({ host, messageId: id })).payments
  expect(
    await restarted.sendCreditedPaymentReceipt(fresh, 'main', async () => [credit], receiptJournal)
  ).toEqual({ credit, receiptSent: true, acknowledged: false })
  expect(send).toHaveBeenCalledTimes(3)
  expect(acknowledge).not.toHaveBeenCalled()
  expect(inbox.has('payment_inbox')).toBe(true)
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(payee.createAction).not.toHaveBeenCalled()
})

test.each([
  'copied',
  'cold',
  'amount',
  'output',
  'sender',
  'derivation',
  'vanished',
  'replaced',
  'duplicate',
  'revision'
])('separate import and receipt refuse a %s selection', async fault => {
  const { selected, receiver, credit, row, inbox, send, payee, acknowledge, sign } =
    await receiptOnlyFixture()
  let reviewed = selected
  if (fault === 'copied') reviewed = JSON.parse(JSON.stringify(selected))
  if (fault === 'cold') reviewed = idOnly
  if (fault === 'amount') reviewed.token.amount += 1
  if (fault === 'output') reviewed.token.outputIndex = 1
  if (fault === 'sender') reviewed.sender = recipient
  if (fault === 'derivation') reviewed.token.customInstructions.derivationPrefix = 'dGVzdA=='
  if (fault === 'vanished') inbox.delete('payment_inbox')
  if (fault === 'replaced') row.body = { ...selected.token, note: 'different' }
  if (fault === 'duplicate') inbox.set('payment_inbox', [row, row])
  if (fault === 'revision') {
    Object.assign(row, { ackRevision: 'ca'.repeat(32) })
    ;[reviewed] = (await receiver.listIncomingPaymentsPage({ host, messageId: id })).payments
    Object.assign(row, { ackRevision: 'db'.repeat(32) })
  }
  const read = jest.fn(async () => [credit])
  await expect(receiver.acceptPaymentWithoutAcknowledgement(reviewed)).rejects.toThrow()
  await expect(receiver.sendCreditedPaymentReceipt(reviewed, 'main', read)).rejects.toThrow()
  expect(read).not.toHaveBeenCalled()
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(sign).not.toHaveBeenCalled()
  expect(acknowledge).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(1)
})

test('a receipt requires a unique accepted outpoint for the active sender, recipient and chain', async () => {
  const { selected, receiver, credit, send, payee, sign, acknowledge } = await receiptOnlyFixture()
  for (const evidence of [
    [],
    [credit, credit],
    [{ ...credit, txid: '00'.repeat(32) }],
    [{ ...credit, sender: recipient }],
    [{ ...credit, recipient: sender }],
    [{ ...credit, outputIndex: 1 }],
    [{ ...credit, amount: 23 }],
    [{ ...credit, network: 'test' as const }]
  ]) {
    await expect(
      receiver.sendCreditedPaymentReceipt(selected, 'main', async () => evidence)
    ).rejects.toThrow('credit')
  }
  await expect(
    receiver.sendCreditedPaymentReceipt(selected, 'ttn', async () => [credit])
  ).rejects.toThrow('currentNetwork')
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(sign).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(1)
  expect(acknowledge).not.toHaveBeenCalled()
})

test.each(['vanished', 'replaced', 'switched'])(
  'a notice %s during credit readback cannot receive a receipt',
  async fault => {
    const { issue, credit, row, selected, read, inbox, payee, send, acknowledge, receipts } =
      await receiptOnlyFixture()
    read.mockImplementationOnce(async () => {
      if (fault === 'vanished') inbox.delete('payment_inbox')
      if (fault === 'replaced') row.body = { ...selected.token, amount: 26 }
      if (fault === 'switched') payee.getNetwork.mockResolvedValue({ network: 'testnet' })
      return [credit]
    })
    if (fault === 'switched') await expect(issue()).rejects.toThrow('network')
    else expect(await issue()).toEqual({ credit, receiptSent: false, acknowledged: false })
    expect(receipts.size).toBe(0)
    expect(send).toHaveBeenCalledTimes(1)
    expect(payee.internalizeAction).not.toHaveBeenCalled()
    expect(acknowledge).not.toHaveBeenCalled()
  }
)

test('lost import response can be followed by a receipt and conditional cleanup without another import', async () => {
  const { receiver, payee, row, send, acknowledge, credit, receiptJournal, page, read } =
    await receiptOnlyFixture()
  const ackRevision = '31'.repeat(32)
  Object.assign(row, { ackRevision })
  const [payment] = (await receiver.listIncomingPaymentsPage({ host, messageId: id })).payments
  payee.internalizeAction.mockRejectedValueOnce(new Error('reply lost after wallet committed'))
  await expect(receiver.acceptPaymentWithoutAcknowledgement(payment)).rejects.toThrow()
  expect(send).toHaveBeenCalledTimes(1)
  expect(acknowledge).not.toHaveBeenCalled()
  const deliver = () => receiver.sendCreditedPaymentReceipt(payment, 'main', read, receiptJournal)
  for (let i = 0; i < 2; i++)
    expect(await deliver()).toEqual({ credit, receiptSent: true, acknowledged: false })
  expect(send).toHaveBeenCalledTimes(2)
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  expect(acknowledge).not.toHaveBeenCalled()
  const list = page.getMockImplementation()!
  page.mockImplementation(async (url, options) => {
    if (url === host + '/listMessages') return await list(url, options)
    expect(url).toBe(host + '/acknowledgeMessage')
    expect(JSON.parse(String(options?.body))).toEqual({
      expectedMessage: { messageId: id, ackRevision }
    })
    return Response.json({ status: 'success' }, { headers: { 'x-bsv-auth-identity-key': sender } })
  })
  await receiver.acknowledgeCreditedPayment(payment, 'main', read)
  expect(page.mock.calls.filter(([url]) => url === host + '/acknowledgeMessage')).toHaveLength(1)
  expect(acknowledge).not.toHaveBeenCalled()
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
})

test.each(['wrong ID', 'refused', 'journal unavailable', 'wrong sender evidence'])(
  'receipt-only delivery stays unconfirmed after %s',
  async fault => {
    const { issue, send, credit, receiptJournal, receipts, payee, acknowledge } =
      await receiptOnlyFixture()
    if (fault === 'wrong ID')
      send.mockResolvedValueOnce({ status: 'success', messageId: 'another' })
    if (fault === 'refused') send.mockResolvedValueOnce({ status: 'error', messageId: id })
    if (fault === 'journal unavailable')
      jest.spyOn(receiptJournal, 'save').mockRejectedValueOnce(new Error('unavailable'))
    if (fault === 'wrong sender evidence')
      jest
        .spyOn(receiptJournal, 'load')
        .mockImplementationOnce(async key => ({ ...key, signature: [1, 2, 3] }))
    expect(await issue()).toEqual({ credit, receiptSent: false, acknowledged: false })
    expect(receipts.size).toBe(0)
    expect(send).toHaveBeenCalledTimes(fault === 'wrong sender evidence' ? 1 : 2)
    expect(payee.internalizeAction).not.toHaveBeenCalled()
    expect(acknowledge).not.toHaveBeenCalled()
  }
)

describe('relay storage evidence', () => {
  test.each(['accept', 'receipt only'])(
    '%s requires the exact receipt result before recording delivery or acknowledging',
    async mode => {
      const { issue, accept, send, page, credits, credit, receipts, acknowledge, payee, inbox } =
        await receiptOnlyFixture()
      credits.push(credit)
      send.mockRestore()
      const read = page.getMockImplementation()!
      const deliver = mode === 'accept' ? accept : issue
      const posts: string[] = []
      let result = 'missing'
      page.mockImplementation(async (url, options) => {
        if (url !== host + '/sendMessage') return await read(url, options)
        const { message } = JSON.parse(String(options?.body))
        posts.push(message.messageId)
        const row = {
          recipient: result === 'wrong recipient' ? recipient : sender,
          messageId: result === 'wrong id' ? id : message.messageId
        }
        return Response.json(
          {
            status: 'success',
            messageId: message.messageId,
            ...(result === 'missing'
              ? {}
              : { results: result === 'duplicate' ? [row, row] : [row] })
          },
          { headers: { 'x-bsv-auth-identity-key': sender } }
        )
      })
      for (result of ['missing', 'wrong recipient', 'wrong id', 'duplicate']) {
        expect(await deliver()).toEqual({ credit, receiptSent: false, acknowledged: false })
        expect(receipts.size).toBe(0)
        expect(acknowledge).not.toHaveBeenCalled()
        expect(inbox.has('payment_inbox')).toBe(true)
      }
      result = 'matching'
      expect(await deliver()).toEqual({
        credit,
        receiptSent: true,
        acknowledged: mode === 'accept'
      })
      expect(posts).toHaveLength(5)
      expect(new Set(posts).size).toBe(1)
      expect(receipts.has(posts[0])).toBe(true)
      expect(acknowledge).toHaveBeenCalledTimes(mode === 'accept' ? 1 : 0)
      expect(payee.internalizeAction).not.toHaveBeenCalled()
    }
  )
})

async function paidLegacyDelivery() {
  const { row, payee, fetch, acknowledge } = await creditedDelivery()
  jest.mocked(MessageBoxClient.prototype.listMessagesLite).mockRestore()
  acknowledge.mockRestore()
  const client = new PeerPayClient({ walletClient: payee, messageBoxHost: host })
  const envelope = {
    message: row.body,
    payment: {
      tx: [1, 2, 3, 4],
      outputs: [
        {
          outputIndex: 0,
          protocol: 'wallet payment',
          paymentRemittance: {
            derivationPrefix: 'cHJlZml4',
            derivationSuffix: 'c3VmZml4',
            senderIdentityKey: sender
          }
        }
      ]
    }
  }
  row.body = JSON.stringify(envelope)
  const request = fetch.getMockImplementation()!
  fetch.mockImplementation(async (...args) => {
    const response = await request(...args)
    const payload = JSON.parse(await response.text())
    jest.spyOn(response, 'json').mockResolvedValue(payload)
    return response
  })
  const acks = () => fetch.mock.calls.filter(([url]) => url === host + '/acknowledgeMessage')
  return { client, row, envelope, payee, acks }
}

describe('legacy paid envelope', () => {
  test.each(['conditional', 'old relay', 'ID only', 'reject'])(
    'uses the fee import once and checks the same notice again (%s)',
    async mode => {
      const { client, row, payee, acks } = await paidLegacyDelivery()
      if (mode === 'old relay') delete row.ackRevision
      const [notice] = await client.listIncomingPayments(host)
      expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
      if (mode === 'reject') await client.rejectPayment(notice)
      else await client.acceptPayment(mode === 'ID only' ? idOnly : notice)
      expect(payee.internalizeAction).toHaveBeenCalledTimes(mode === 'reject' ? 1 : 2)
      expect(payee.createAction).not.toHaveBeenCalled()
      expect(acks()).toHaveLength(1)
      const body = JSON.parse(String(acks()[0][1]?.body))
      expect(body).toEqual(
        mode === 'old relay'
          ? { messageIds: [id] }
          : { expectedMessage: { messageId: id, ackRevision: row.ackRevision } }
      )
    }
  )

  test.each(['changed fee', 'no fee', 'failed fee', 'new revision', 'detached'])(
    'keeps the notice without settling or returning after %s',
    async fault => {
      const { client, row, envelope, payee, acks } = await paidLegacyDelivery()
      if (fault === 'failed fee')
        payee.internalizeAction.mockRejectedValueOnce(new Error('offline'))
      const notices = await client.listIncomingPayments(host)
      if (fault === 'failed fee') {
        expect(notices).toEqual([])
        await expect(client.acceptPayment(idOnly)).rejects.toThrow()
      } else {
        if (fault === 'changed fee') {
          envelope.payment.tx[0]++
          row.body = JSON.stringify(envelope)
        }
        if (fault === 'no fee') row.body = envelope.message
        if (fault === 'new revision') row.ackRevision = 'aa'.repeat(32)
        const notice = fault === 'detached' ? JSON.parse(JSON.stringify(notices[0])) : notices[0]
        await expect(client.acceptPayment(notice)).rejects.toThrow()
      }
      expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
      expect(payee.createAction).not.toHaveBeenCalled()
      expect(acks()).toHaveLength(0)
    }
  )

  test('indexed and paged reads leave the extra payment untouched', async () => {
    const { client, payee, acks } = await paidLegacyDelivery()
    expect(await client.findIncomingPaymentsByMessageId(id, host)).toEqual([])
    expect(await client.listIncomingPaymentsPage({ host })).toMatchObject({
      payments: [],
      skipped: 1
    })
    expect(payee.internalizeAction).not.toHaveBeenCalled()
    expect(acks()).toHaveLength(0)
  })
})

test('duplicate paid notices keep each relay source but import the same fee only once per listing', async () => {
  const { client, payee, acks } = await paidLegacyDelivery()
  const other = 'https://elsewhere.example.org'
  jest.spyOn(client, 'queryAdvertisements').mockResolvedValue([{ host: other }] as never)
  const notices = await client.listIncomingPayments()
  expect(notices).toHaveLength(2)
  expect(payee.internalizeAction).toHaveBeenCalledTimes(1)
  await expect(client.acceptPayment(idOnly)).rejects.toThrow('Re-list')
  await client.acceptPayment(notices[0])
  expect(payee.internalizeAction).toHaveBeenCalledTimes(2)
  expect(acks()).toHaveLength(1)
})

test('a live notice cannot claim a fee that the client never imported', async () => {
  const { client, row, envelope, payee, acks } = await paidLegacyDelivery()
  const listen = jest.spyOn(client, 'listenForLiveMessages').mockResolvedValue()
  const onPayment = jest.fn()
  await client.listenForLivePayments({ onPayment })
  const message = { ...row, created_at: '', updated_at: '' }
  listen.mock.calls[0][0].onMessage(message)
  listen.mock.calls[0][0].onMessage({
    ...message,
    body: envelope.message,
    payment: envelope.payment,
    paymentOutcome: 'internalized'
  })
  expect(onPayment).not.toHaveBeenCalled()
  expect(payee.internalizeAction).not.toHaveBeenCalled()
  expect(acks()).toHaveLength(0)
})
