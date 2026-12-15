import { PaymailClient } from '@bsv/paymail'
import { mockUser1, mockUser2, type MockUser } from '../mockUser.js'
import { requireSingleDestination } from './sendP2P.js'

export interface SendP2PBeefExampleOptions {
  client?: PaymailClient
  sender?: MockUser
  receiver?: MockUser
}

export async function runSendP2PBeefExample(
  options: SendP2PBeefExampleOptions = {}
): Promise<void> {
  const client = options.client ?? new PaymailClient()
  const sender = options.sender ?? mockUser1
  const receiverUser = options.receiver ?? mockUser2
  const receiver = receiverUser.getPaymail()
  await sender.initWallet()
  const startingBalance = sender.getSatoshiBalance()
  console.log('sender starting balance', startingBalance)

  if (startingBalance < 3) {
    throw new Error('insufficient balance')
  }

  const p2pDestination = await client.getP2pPaymentDestination(receiver, startingBalance - 1)
  const destination = requireSingleDestination(p2pDestination.outputs)
  const { tx, reference } = await sender.getSpendingTransactionToScript(
    destination.script,
    startingBalance - 1
  )

  const [firstInput] = tx.inputs
  if (!firstInput?.sourceTransaction) throw new Error('Transaction input has no source transaction')
  await client.sendBeefTransactionP2P(receiver, tx.toHexBEEF(), p2pDestination.reference, {
    sender: sender.getPaymail(),
    pubkey: sender.getIdentityKey(),
    signature: client.createP2PSignature(tx.id('hex') as string, sender.getIdentityPrivateKey()),
    note: 'hello world'
  })
  await sender.broadcastTransaction(tx)
  sender.processTransaction(tx, reference)
  console.log('sender updated balance', sender.getSatoshiBalance())
  await sender.closeWallet()
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  void runSendP2PBeefExample()
}
