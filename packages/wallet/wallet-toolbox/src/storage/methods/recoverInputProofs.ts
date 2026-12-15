import { Beef, MerklePath, Transaction } from '@bsv/sdk'
import type { FindProvenTxReqsArgs } from '../../sdk/WalletStorage.interfaces'
import { doubleSha256BE } from '../../utility/utilityHelpers'
import { asString } from '../../utility/utilityHelpers.noBuffer'
import { verifyUnlockScripts } from '../../signer/methods/verifyUnlockScripts'
import type { StorageProvider } from '../StorageProvider'
import type { TableProvenTxReq } from '../schema/tables/TableProvenTxReq'
import { validateSyncProof } from './validateSyncProof'

const emptyBeef = new Beef().toBinary()
const maxBytes = 256 * 1024
const maxInputs = 12
const maxConcurrent = 4
const pending = new WeakMap<StorageProvider, number>()
const eligibleStates = new Set(['unprocessed', 'unsent', 'sending', 'unmined', 'unconfirmed', 'callback', 'completed'])

function eligible(request: TableProvenTxReq): boolean {
  const bytes = request.inputBEEF
  return (
    eligibleStates.has(request.status) &&
    request.rawTx?.length > 0 &&
    request.rawTx.length <= maxBytes &&
    (bytes == null ||
      bytes.length === 0 ||
      (emptyBeef.length === bytes.length && emptyBeef.every((value, index) => value === bytes[index])))
  )
}

function parentIds(tx: Transaction, txid: string): Set<string> | undefined {
  const ids = new Set<string>()
  const outpoints = new Set<string>()
  for (const input of tx.inputs) {
    const id = input.sourceTXID
    const outpoint = id + '.' + input.sourceOutputIndex
    if (!id || id === txid || outpoints.has(outpoint)) return
    outpoints.add(outpoint)
    ids.add(id)
  }
  return ids
}

/** Read-only reconstruction for a single sender. Every parent must already have
 * local proof bytes and a matching canonical header. No ancestor publication,
 * proof import, new transaction or update of the original request is allowed. */
async function resolveInputs(storage: StorageProvider, userId: number, request: TableProvenTxReq) {
  const raw = Array.from(request.rawTx)
  if (asString(doubleSha256BE(raw)) !== request.txid) return
  const tx = Transaction.fromBinary(raw)
  if (tx.id('hex') !== request.txid || tx.inputs.length < 1 || tx.inputs.length > maxInputs) return
  const outgoing = await storage.findTransactions({
    partial: { userId, txid: request.txid, isOutgoing: true },
    paged: { limit: 2 },
    noRawTx: true
  })
  if (
    outgoing.length !== 1 ||
    outgoing[0].userId !== userId ||
    !outgoing[0].isOutgoing ||
    outgoing[0].txid !== request.txid ||
    !['sending', 'unprocessed', 'unproven', 'completed'].includes(outgoing[0].status)
  )
    return
  const ids = parentIds(tx, request.txid)
  if (!ids) return
  const services = storage.getServices()
  if (services.chain !== storage.chain) return
  const parents = await storage.findProvenTxs({ partial: {}, txids: [...ids], paged: { limit: ids.size } })
  if (parents.length !== ids.size) return
  let size = raw.length
  const beef = new Beef()
  for (const parent of parents) {
    size += parent.rawTx.length + parent.merklePath.length
    if (size > maxBytes || !ids.delete(parent.txid)) return
    // validateSyncProof normalizes its argument and marks it as checked. Keep
    // that authority entirely local to this read.
    await validateSyncProof({ getServices: () => services }, { ...parent })
    const bump = MerklePath.fromBinary(Array.from(parent.merklePath))
    if (beef.mergeRawTx(Array.from(parent.rawTx), beef.mergeBump(bump)).txid !== parent.txid) return
  }
  const inputBEEF = beef.toBinary()
  if (inputBEEF.length + raw.length > maxBytes || beef.mergeRawTx(raw).txid !== request.txid) return
  const checked = await verifyUnlockScripts(request.txid, beef, storage.scriptVerifier)
  if (checked.verifiedInputs !== tx.inputs.length || checked.skippedInputs !== 0) return
  if (!(await beef.verify(await services.getChainTracker())) || storage.getServices() !== services) return
  return inputBEEF
}

/** Enrich an already authorized lookup only. Incomplete evidence leaves the
 * stored result unchanged so existing callers can preserve a pending outcome. */
export async function recoverInputProofs(
  storage: StorageProvider,
  userId: number,
  args: FindProvenTxReqsArgs,
  rows: TableProvenTxReq[]
): Promise<TableProvenTxReq[]> {
  if (
    storage.recoverMissingInputProofs !== true ||
    rows.length !== 1 ||
    args.trx != null ||
    args.txids != null ||
    (args.paged?.offset ?? 0) !== 0 ||
    Object.keys(args.partial).length !== 1 ||
    args.partial.txid !== rows[0].txid ||
    !/^[a-f0-9]{64}$/.test(rows[0].txid) ||
    !eligible(rows[0])
  )
    return rows
  const active = pending.get(storage) ?? 0
  if (active >= maxConcurrent) return rows
  pending.set(storage, active + 1)
  const proof = resolveInputs(storage, userId, rows[0]).finally(() => {
    pending.set(storage, (pending.get(storage) ?? 1) - 1)
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), 2500)
    })
    const inputBEEF = await Promise.race([proof, timeout])
    return inputBEEF == null ? rows : [{ ...rows[0], inputBEEF }]
  } catch {
    // An unavailable tracker or a rejected proof cannot certify any inputs.
    return rows
  } finally {
    clearTimeout(timer)
  }
}
