import { Buffer } from 'node:buffer'
import { Beef, CachedKeyDeriver, P2PKH, PrivateKey, Script, Transaction, Utils } from '@bsv/sdk'
import { knex as makeKnex, type Knex } from 'knex'
import { MockServices } from '../../src/mockchain/MockServices'
import { Monitor } from '../../src/monitor/Monitor'
import { TaskCheckForProofs } from '../../src/monitor/tasks/TaskCheckForProofs'
import { TaskReviewStatus } from '../../src/monitor/tasks/TaskReviewStatus'
import { StorageKnex } from '../../src/storage/StorageKnex'
import { WalletStorageManager } from '../../src/storage/WalletStorageManager'
import { transactionInputSize, transactionOutputSize } from '../../src/storage/methods/utils'
import { ScriptTemplateBRC29 } from '../../src/utility/ScriptTemplateBRC29'
import { asArray } from '../../src/utility/utilityHelpers.noBuffer'
import { Wallet } from '../../src/Wallet'
import { hashSeed, mulberry32, randomBlock } from './prng'
import { type PaymentEvent } from './timeline'

/** Fixed root key so every run spends the same BRC-29 paths. Valid secp256k1 scalar. */
const ROOT_KEY_HEX = '11'.repeat(32)

const RECIPIENT_KEYS: Record<string, string> = {
  cafe: '21'.repeat(32),
  friend: '22'.repeat(32),
  grocer: '23'.repeat(32),
  landlord: '24'.repeat(32),
  merchant: '25'.repeat(32),
  publisher: '26'.repeat(32),
  employer: '27'.repeat(32)
}

export type ToolboxConfigId = 'single-change' | 'default-inventory'

export interface ToolboxConfig {
  id: ToolboxConfigId
  numberOfDesiredUTXOs: number
  minimumDesiredUTXOValue: number
}

export const TOOLBOX_CONFIGS: ToolboxConfig[] = [
  { id: 'single-change', numberOfDesiredUTXOs: 1, minimumDesiredUTXOValue: 5000 },
  { id: 'default-inventory', numberOfDesiredUTXOs: 144, minimumDesiredUTXOValue: 5000 }
]

export interface TxRecord {
  eventIndex: number
  day: number
  kind: 'in' | 'out'
  label: string
  recipient: string
  paidSatoshis: number
  inputSatoshis: number
  inputCount: number
  changeOutputCount: number
  feeSatoshis: number
  inventoryCreationFeeSatoshis: number
  txBytes: number
  txid: string
  status: string
  ratio: number | null
  inputValues: number[]
  outputValues: number[]
  paymentOutputIndex: number
  inventoryInputs: number
  inventoryInputMarginalFee: number
}

export interface UtxoPoint {
  eventIndex: number
  day: number
  label: string
  utxoCount: number
  confirmedUtxoCount: number
}

export interface ScenarioRun {
  config: ToolboxConfigId
  mix: string
  feeRate: number
  transactions: TxRecord[]
  utxoSeries: UtxoPoint[]
}

function memoryKnex(): Knex {
  return makeKnex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    pool: {
      min: 1,
      max: 1,
      idleTimeoutMillis: 60 * 60 * 1000,
      afterCreate: (
        connection: { pragma: (sql: string) => void },
        done: (error: Error | null, connection: unknown) => void
      ) => {
        connection.pragma('foreign_keys = ON')
        done(null, connection)
      }
    }
  })
}

function recipientScript(recipient: string): string {
  const hex = RECIPIENT_KEYS[recipient]
  if (hex == null) throw new Error(`unknown recipient ${recipient}`)
  const publicKey = PrivateKey.fromHex(hex).toPublicKey()
  return new P2PKH().lock(publicKey.toAddress()).toHex()
}

function requiredFee(bytes: number, satsPerKb: number): number {
  return Math.ceil((bytes / 1000) * satsPerKb)
}

interface LiveWallet {
  wallet: Wallet
  provider: StorageKnex
  services: MockServices
  monitor: Monitor
  chainDb: Knex
  userId: number
  rng: () => number
  feeRate: number
  /** Outpoints created beside at least one other change output. */
  inventoryOutpoints: Set<string>
}

async function mineBlocks(services: MockServices, count: number): Promise<void> {
  if (count <= 0) return
  await services.mineBlock()
  await mineBlocks(services, count - 1)
}

async function openChain(): Promise<MockServices> {
  const chainDb = memoryKnex()
  const services = new MockServices(chainDb)
  await services.initialize()
  await mineBlocks(services, 160)
  return services
}

async function openWallet(
  services: MockServices,
  config: ToolboxConfig,
  feeRate: number,
  seed: string
): Promise<LiveWallet> {
  const rootKey = PrivateKey.fromHex(ROOT_KEY_HEX)
  const keyDeriver = new CachedKeyDeriver(rootKey)
  const identityKey = rootKey.toPublicKey().toString()
  const db = memoryKnex()
  const provider = new StorageKnex({
    chain: 'mock',
    knex: db,
    commissionSatoshis: 0,
    feeModel: { model: 'sat/kb', value: feeRate }
  })
  await provider.migrate(`utxo_inventory_${config.id}`, 'ab'.repeat(33))
  await provider.makeAvailable()
  const storage = new WalletStorageManager(identityKey, provider)
  await storage.makeAvailable()
  storage.setServices(services)
  const monitor = new Monitor({
    chain: 'mock',
    storage,
    services,
    chaintracks: services.tracker,
    msecsWaitPerMerkleProofServiceReq: 0,
    taskRunWaitMsecs: 1000,
    abandonedMsecs: 300_000,
    unprovenAttemptsLimitTest: 100,
    unprovenAttemptsLimitMain: 144,
    maxRebroadcastAttempts: 0,
    startupTaskMode: 'none'
  })
  const wallet = new Wallet({ chain: 'mock', keyDeriver, storage, services, monitor, actionBatchMode: 'auto' })
  const userId = await storage.getUserId()
  const basket = (await provider.findOutputBaskets({ partial: { userId, name: 'default' } }))[0]
  if (basket == null) throw new Error('default change basket was not created')
  if (
    basket.numberOfDesiredUTXOs !== config.numberOfDesiredUTXOs ||
    basket.minimumDesiredUTXOValue !== config.minimumDesiredUTXOValue
  ) {
    await provider.updateOutputBasket(basket.basketId, {
      numberOfDesiredUTXOs: config.numberOfDesiredUTXOs,
      minimumDesiredUTXOValue: config.minimumDesiredUTXOValue
    })
  }
  return {
    wallet,
    provider,
    services,
    monitor,
    chainDb: services.knex,
    userId,
    rng: mulberry32(hashSeed(seed)),
    feeRate,
    inventoryOutpoints: new Set()
  }
}

async function closeWallet(live: LiveWallet): Promise<void> {
  await live.wallet.destroy()
  await live.chainDb.destroy().catch(() => undefined)
}

async function settle(live: LiveWallet): Promise<string> {
  const header = await live.services.mineBlock()
  live.monitor.lastNewHeader = {
    version: header.version,
    previousHash: header.previousHash,
    merkleRoot: header.merkleRoot,
    time: header.time,
    bits: header.bits,
    nonce: header.nonce,
    height: header.height,
    hash: header.hash
  }
  TaskCheckForProofs.checkNow = true
  const proofLog = await new TaskCheckForProofs(live.monitor, 0).runTask()
  const reviewLog = await new TaskReviewStatus(live.monitor, 1, 0).runTask()
  return `${proofLog}\n${reviewLog}`
}

async function transactionStatus(live: LiveWallet, txid: string): Promise<string> {
  const rows = await live.provider.findTransactions({ partial: { userId: live.userId, txid }, noRawTx: true })
  return rows[0]?.status ?? 'missing'
}

async function snapshotUtxos(live: LiveWallet, event: PaymentEvent, eventIndex: number): Promise<UtxoPoint> {
  const outputs = await live.provider.findOutputs({
    partial: { userId: live.userId, spendable: true }
  })
  const unspent = outputs.filter(output => output.spentBy == null && output.change === true)
  const txids = [...new Set(unspent.flatMap(output => (output.txid == null ? [] : [output.txid])))]
  const statuses = new Map(
    await Promise.all(txids.map(async txid => [txid, await transactionStatus(live, txid)] as const))
  )
  const confirmed = unspent.filter(output => output.txid != null && statuses.get(output.txid) === 'completed').length
  return {
    eventIndex,
    day: event.day,
    label: event.label,
    utxoCount: unspent.length,
    confirmedUtxoCount: confirmed
  }
}

interface FundedPayment {
  txid: string
  inputValues: number[]
  outputValues: number[]
  paymentOutputIndex: number
}

async function payFromCoinbase(live: LiveWallet, event: PaymentEvent, eventIndex: number): Promise<FundedPayment> {
  const height = await live.services.getHeight()
  const [utxo] = await live.services.storage
    .knex('mockchain_utxos')
    .where({ isCoinbase: true, spentByTxid: null })
    .where('blockHeight', '<=', height - 100)
    .orderBy('blockHeight', 'asc')
    .limit(1)
  if (utxo == null) throw new Error(`no mature coinbase for incoming ${event.label}`)
  const sourceRow = await live.services.storage.getTransaction(String(utxo.txid))
  if (sourceRow == null) throw new Error('missing coinbase transaction')
  const sourceRaw = asArray(sourceRow.rawTx)
  const source = Transaction.fromBinary(sourceRaw)
  const coinbaseValue = source.outputs[0].satoshis ?? 0
  if (event.satoshis >= coinbaseValue) throw new Error(`${event.label} does not fit in one coinbase`)
  const prefix = Utils.toBase64(
    Array.from(Buffer.from(`in-${eventIndex.toString().padStart(4, '0')}-pref`)).slice(0, 16)
  )
  const suffix = Utils.toBase64(
    Array.from(Buffer.from(`in-${eventIndex.toString().padStart(4, '0')}-suff`)).slice(0, 16)
  )
  const keys = live.wallet.getClientChangeKeyPair()
  const template = new ScriptTemplateBRC29({
    derivationPrefix: prefix,
    derivationSuffix: suffix,
    keyDeriver: live.wallet.keyDeriver
  })
  const payment = new Transaction()
  payment.addInput({
    sourceTransaction: source,
    sourceOutputIndex: 0,
    unlockingScript: new Script(),
    sequence: 0xffffffff
  })
  payment.addOutput({
    satoshis: event.satoshis,
    lockingScript: template.lock(keys.privateKey, keys.publicKey)
  })
  const change = coinbaseValue - event.satoshis - 1
  payment.addOutput({ satoshis: change, lockingScript: Script.fromHex('51') })
  const sourceProof = await live.services.getMerklePath(String(utxo.txid))
  if (sourceProof.merklePath == null) throw new Error('coinbase has no merkle path')
  const submit = new Beef()
  submit.mergeRawTx(sourceRaw, submit.mergeBump(sourceProof.merklePath))
  submit.mergeRawTx(payment.toBinary())
  const txid = payment.id('hex')
  const posted = await live.services.postBeef(submit, [txid])
  if (posted[0]?.status !== 'success') throw new Error(`faucet broadcast failed for ${event.label}`)
  await settle(live)
  const paymentProof = await live.services.getMerklePath(txid)
  if (paymentProof.merklePath == null) throw new Error(`incoming ${event.label} was not mined`)
  const atomic = new Beef()
  atomic.mergeRawTx(payment.toBinary(), atomic.mergeBump(paymentProof.merklePath))
  const internalized = await live.wallet.internalizeAction({
    tx: atomic.toBinaryAtomic(txid),
    outputs: [
      {
        outputIndex: 0,
        protocol: 'wallet payment',
        paymentRemittance: {
          derivationPrefix: prefix,
          derivationSuffix: suffix,
          senderIdentityKey: live.wallet.identityKey
        }
      }
    ],
    description: `Receive ${event.label}`
  })
  if (internalized.accepted !== true) throw new Error(`internalize rejected ${event.label}`)
  return {
    txid,
    inputValues: [coinbaseValue],
    outputValues: [event.satoshis, change],
    paymentOutputIndex: 0
  }
}

function inputTotals(
  live: LiveWallet,
  tx: Transaction,
  txBytes: number
): { inputSatoshis: number; inventoryInputs: number; inventoryInputMarginalFee: number } {
  let inputSatoshis = 0
  let inventoryInputs = 0
  let inventoryInputMarginalFee = 0
  for (const input of tx.inputs) {
    const sourceTxid = input.sourceTXID || input.sourceTransaction?.id('hex')
    const sourceOutput = input.sourceTransaction?.outputs[input.sourceOutputIndex]
    inputSatoshis += sourceOutput?.satoshis ?? 0
    const outpoint = `${sourceTxid ?? ''}.${input.sourceOutputIndex}`
    if (!live.inventoryOutpoints.has(outpoint)) continue
    inventoryInputs++
    const scriptLength = input.unlockingScript?.toBinary().length ?? 0
    const inputBytes = transactionInputSize(scriptLength)
    inventoryInputMarginalFee +=
      requiredFee(txBytes, live.feeRate) - requiredFee(Math.max(0, txBytes - inputBytes), live.feeRate)
  }
  return { inputSatoshis, inventoryInputs, inventoryInputMarginalFee }
}

function changeRecords(
  live: LiveWallet,
  storedOutputs: Awaited<ReturnType<StorageKnex['findOutputs']>>
): { extraBytes: number; changeOutputCount: number } {
  const changeOutputs = storedOutputs.filter(output => output.change === true && output.purpose === 'change')
  if (changeOutputs.length > 1) {
    for (const output of changeOutputs) {
      if (output.txid != null) live.inventoryOutpoints.add(`${output.txid}.${output.vout}`)
    }
  }
  const extraBytes =
    changeOutputs.length > 1
      ? changeOutputs
          .slice(1)
          .reduce((sum, output) => sum + transactionOutputSize(output.lockingScript?.length ?? 25), 0)
      : 0
  return { extraBytes, changeOutputCount: changeOutputs.length }
}

async function payRecipient(live: LiveWallet, event: PaymentEvent): Promise<TxRecord> {
  live.wallet.randomVals = randomBlock(live.rng, 2048)
  const lockingScript = recipientScript(event.recipient)
  const created = await live.wallet.createAction({
    description: `Pay ${event.label}`,
    outputs: [
      {
        satoshis: event.satoshis,
        lockingScript,
        outputDescription: event.label.slice(0, 50)
      }
    ],
    options: { acceptDelayedBroadcast: false }
  })
  if (created.tx == null) throw new Error(`createAction returned no transaction for ${event.label}`)
  const tx = Transaction.fromAtomicBEEF(created.tx)
  const txid = tx.id('hex')
  const known = await live.services.storage.getTransaction(txid)
  if (known == null) {
    const beef = new Beef()
    beef.mergeRawTx(tx.toBinary())
    const posted = await live.services.postBeef(beef, [txid])
    if (posted[0]?.status !== 'success') throw new Error(`wallet broadcast failed for ${event.label}`)
  }
  const settleLog = await settle(live)
  const status = await transactionStatus(live, txid)
  if (status !== 'completed') {
    throw new Error(`payment ${event.label} status ${status} after proof synthesis\n${settleLog}`)
  }
  const txBytes = tx.toBinary().length
  const { inputSatoshis, inventoryInputs, inventoryInputMarginalFee } = inputTotals(live, tx, txBytes)
  const paymentOutputIndex = tx.outputs.findIndex(
    output => output.satoshis === event.satoshis && output.lockingScript.toHex() === lockingScript
  )
  if (paymentOutputIndex < 0) throw new Error(`expected one payment output for ${event.label}`)
  const duplicatePayment = tx.outputs.findIndex(
    (output, index) =>
      index !== paymentOutputIndex &&
      output.satoshis === event.satoshis &&
      output.lockingScript.toHex() === lockingScript
  )
  if (duplicatePayment >= 0) throw new Error(`expected one payment output for ${event.label}`)
  const outputSatoshis = tx.outputs.reduce((sum, output) => sum + (output.satoshis ?? 0), 0)
  const feeSatoshis = inputSatoshis - outputSatoshis
  const storedTx = (await live.provider.findTransactions({ partial: { userId: live.userId, txid }, noRawTx: true }))[0]
  const storedOutputs =
    storedTx == null
      ? []
      : await live.provider.findOutputs({ partial: { userId: live.userId, transactionId: storedTx.transactionId } })
  const { extraBytes, changeOutputCount } = changeRecords(live, storedOutputs)
  const inputValues = tx.inputs.map(input => input.sourceTransaction?.outputs[input.sourceOutputIndex]?.satoshis ?? 0)
  const outputValues = tx.outputs.map(output => output.satoshis ?? 0)
  const inventoryCreationFeeSatoshis =
    extraBytes === 0
      ? 0
      : requiredFee(txBytes, live.feeRate) - requiredFee(Math.max(0, txBytes - extraBytes), live.feeRate)
  return {
    eventIndex: 0,
    day: event.day,
    kind: 'out',
    label: event.label,
    recipient: event.recipient,
    paidSatoshis: event.satoshis,
    inputSatoshis,
    inputCount: tx.inputs.length,
    changeOutputCount,
    feeSatoshis,
    inventoryCreationFeeSatoshis,
    txBytes,
    txid,
    status,
    ratio: event.satoshis === 0 ? null : inputSatoshis / event.satoshis,
    inputValues,
    outputValues,
    paymentOutputIndex,
    inventoryInputs,
    inventoryInputMarginalFee
  }
}

function incomingRecord(event: PaymentEvent, eventIndex: number, funded: FundedPayment, status: string): TxRecord {
  return {
    eventIndex,
    day: event.day,
    kind: 'in',
    label: event.label,
    recipient: event.recipient,
    paidSatoshis: event.satoshis,
    inputSatoshis: funded.inputValues.reduce((sum, value) => sum + value, 0),
    inputCount: funded.inputValues.length,
    changeOutputCount: 0,
    feeSatoshis: 0,
    inventoryCreationFeeSatoshis: 0,
    txBytes: 0,
    txid: funded.txid,
    status,
    ratio: null,
    inputValues: funded.inputValues,
    outputValues: funded.outputValues,
    paymentOutputIndex: funded.paymentOutputIndex,
    inventoryInputs: 0,
    inventoryInputMarginalFee: 0
  }
}

async function applyEvent(
  live: LiveWallet,
  event: PaymentEvent,
  eventIndex: number,
  transactions: TxRecord[],
  utxoSeries: UtxoPoint[]
): Promise<void> {
  if (event.kind === 'in') {
    const funded = await payFromCoinbase(live, event, eventIndex)
    const status = await transactionStatus(live, funded.txid)
    transactions.push(incomingRecord(event, eventIndex, funded, status))
  } else {
    const record = await payRecipient(live, event)
    record.eventIndex = eventIndex
    transactions.push(record)
  }
  utxoSeries.push(await snapshotUtxos(live, event, eventIndex))
}

async function applyEvents(
  live: LiveWallet,
  events: PaymentEvent[],
  eventIndex: number,
  transactions: TxRecord[],
  utxoSeries: UtxoPoint[]
): Promise<void> {
  const event = events[eventIndex]
  if (event == null) return
  await applyEvent(live, event, eventIndex, transactions, utxoSeries)
  await applyEvents(live, events, eventIndex + 1, transactions, utxoSeries)
}

export async function runToolboxScenario(
  config: ToolboxConfig,
  mix: string,
  feeRate: number,
  events: PaymentEvent[]
): Promise<ScenarioRun> {
  const seed = `${config.id}/${mix}/${feeRate}`
  const services = await openChain()
  const live = await openWallet(services, config, feeRate, seed)
  const transactions: TxRecord[] = []
  const utxoSeries: UtxoPoint[] = []
  try {
    await applyEvents(live, events, 0, transactions, utxoSeries)
  } finally {
    await closeWallet(live)
  }
  return {
    config: config.id,
    mix,
    feeRate,
    transactions,
    utxoSeries
  }
}
