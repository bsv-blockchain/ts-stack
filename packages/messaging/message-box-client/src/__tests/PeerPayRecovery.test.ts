import { jest } from '@jest/globals'
import {
  Hash,
  PrivateKey,
  ProtoWallet,
  Script,
  Transaction,
  Utils,
  type WalletInterface,
  type CreateActionArgs
} from '@bsv/sdk'
import { MessageBoxClient } from '../MessageBoxClient.js'
import { PeerPayClient } from '../PeerPayClient.js'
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
    listActions: jest.fn(async () => ({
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

test('lost transport response and restart resend only the original BRC-29 output', async () => {
  const { makeClient, payer, journal, send } = setup()
  const original = await makeClient().prepareRecoverablePayment(intent, journal)
  expect(payer.createAction.mock.calls[0][0].labels).toEqual(['peerpay', id])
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
    maximumPayment: 0
  })
  expect(JSON.parse(String(message.body))).toEqual(original.token)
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
  journal.checkpoint = async () => {
    payer.getNetwork.mockResolvedValue({ network: 'testnet' })
  }
  await expect(makeClient().prepareRecoverablePayment(intent, journal)).rejects.toThrow()
  expect(payer.signAction).not.toHaveBeenCalled()
  expect(payer.abortAction).not.toHaveBeenCalled()
})

test('refuses two matching outputs before requesting a signature', async () => {
  const { makeClient, journal, payer } = setup()
  const create = payer.createAction.getMockImplementation()!
  payer.createAction.mockImplementationOnce(async args => {
    return await create({ ...args, outputs: [args.outputs![0], args.outputs![0]] })
  })
  await expect(makeClient().prepareRecoverablePayment(intent, journal)).rejects.toThrow()
  expect(payer.signAction).not.toHaveBeenCalled()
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
