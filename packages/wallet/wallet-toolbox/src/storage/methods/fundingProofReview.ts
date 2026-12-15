import { retainedOutpointLookup } from './retainedOutpointLookup'
import { outpointServicesForUser } from '../../services/providers/paidOutpoints'
import { runInSeries } from '../../utility/runInSeries'
import type { Beef } from '@bsv/sdk'
import { WERR_INVALID_MERKLE_ROOT, WERR_INVALID_OPERATION } from '../../sdk/WERR_errors'
import type { StorageProvider } from '../StorageProvider'
import type { StorageActiveWrite } from '../StorageActiveWrite'
import { MAX_OUTPOINT_BATCH, outpointBatches, type KnownOutpoint as Outpoint } from '../../services/outpointStatus'
import { repairBeefProofs } from './repairBeefProofs'
import { mapProofWork } from './proofWork'
import type { TableOutput } from '../schema/tables'
import { heldChangePurpose, isProofHeldChange, isManagedChangeOutput, managedChangeOutputFields } from './managedChange'

/** Follow only edges present in the submitted graph. A valid proven child
 * terminates the walk even if unneeded older ancestry was also supplied. */
function affectedFundingRoots(beef: Beef, ancestor: string): Set<string> {
  const children = new Map<string, string[]>()
  for (const tx of beef.txs) {
    if (tx.hasProof) continue
    for (const parent of tx.inputTxids) {
      const descendants = children.get(parent) ?? []
      descendants.push(tx.txid)
      children.set(parent, descendants)
    }
  }
  const affected = new Set<string>()
  const pending = [ancestor]
  while (pending.length > 0) {
    const txid = pending.pop()!
    if (affected.has(txid)) continue
    affected.add(txid)
    for (const child of children.get(txid) ?? []) pending.push(child)
  }
  return affected
}

/** Reuse the existing synchronized, indexed wallet output and its storage-owned
 * purpose. Only managed default change can enter this state. Preserve every
 * ownership, reservation, amount, basket, script and derivation field. */
export async function recordFundingProofFailure(
  storage: StorageProvider,
  userId: number,
  points: Outpoint[],
  beef: Beef,
  error: unknown,
  write: StorageActiveWrite
): Promise<void> {
  if (!(error instanceof WERR_INVALID_MERKLE_ROOT) || !error.txid) return
  const roots = affectedFundingRoots(beef, error.txid)
  const affected = points.filter(point => roots.has(point.txid))
  if (!affected.length) return
  await write.transaction(async trx => {
    const [basket] = await storage.findOutputBaskets({ partial: { userId, name: 'default' }, trx })
    const current = await storage.findOutputsByOutpointsForUpdate(userId, affected, trx)
    await runInSeries(Object.values(current), async output => {
      if (basket != null && output.basketId === basket.basketId && isManagedChangeOutput(output))
        await storage.updateOutput(output.outputId, { purpose: heldChangePurpose }, trx)
    })
  })
}

/** Revisit a bounded page of retained wallet outputs after insufficient funding. */
async function nextHeldFundingPage(storage: StorageProvider, userId: number, basketId: number): Promise<TableOutput[]> {
  const checkpoint = `HeldChangeReview-${userId}`
  const saved = Number((await storage.loadMonitorCheckpoint(checkpoint))[0] ?? 0)
  const offset = Number.isSafeInteger(saved) && saved >= 0 ? saved : 0
  const read = async (start: number) =>
    await storage.findOutputs({
      partial: { userId, basketId, ...managedChangeOutputFields, purpose: heldChangePurpose, spendable: true },
      noScript: true,
      txStatus: ['completed', 'unproven', 'sending'],
      paged: { limit: MAX_OUTPOINT_BATCH, offset: start }
    })
  let start = offset
  let rows = await read(start)
  if (rows.length === 0 && start > 0) {
    start = 0
    rows = await read(start)
  }
  const next = rows.length === MAX_OUTPOINT_BATCH ? start + rows.length : 0
  // Only scheduling progress lives here. Loss or duplication of this hint
  // rechecks a bounded page; the synchronized output owns the actual hold.
  if (next !== offset) await storage.saveMonitorCheckpoint(checkpoint, String(next))
  return rows
}

function eligibleForProofRecovery(output: TableOutput, basketId: number): boolean {
  return output.basketId === basketId && output.spendable && output.spentBy == null && isProofHeldChange(output)
}

async function qualifyHeldFunding(
  storage: StorageProvider,
  candidates: TableOutput[],
  basketId: number,
  identity?: string
) {
  const points = candidates.flatMap(out =>
    out.txid != null && eligibleForProofRecovery(out, basketId) ? [{ txid: out.txid, vout: out.vout }] : []
  )
  const proofs = await mapProofWork([...new Set(points.map(out => out.txid))], async txid => {
    try {
      const graph = await storage.getBeefForTransactions([txid], { ignoreServices: true, knownTxids: [] })
      await repairBeefProofs(storage, graph)
      return { txid }
    } catch (cause) {
      if (!(cause instanceof Error)) throw cause
      return { txid, error: cause }
    }
  })
  let error = proofs.find(proof => proof.error != null)?.error
  const current = new Set(proofs.filter(proof => proof.error == null).map(proof => proof.txid))
  const proven = points.filter(point => current.has(point.txid))
  const approved: Outpoint[] = []
  const lookup = retainedOutpointLookup(storage, outpointServicesForUser(storage.getServices(), identity))
  await runInSeries(outpointBatches(proven), async batch => {
    const states = await lookup?.(batch)
    for (const point of batch) {
      const observations = states?.filter(item => item.txid === point.txid && item.vout === point.vout)
      if (observations?.length === 1 && observations[0].status === 'unspent') approved.push(point)
      else
        error ??= new WERR_INVALID_OPERATION(
          `Funding ${point.txid}.${point.vout} requires current confirmed unspent evidence after an orphaned proof.`
        )
    }
  })
  if (!approved.length && error != null) throw error
  return approved
}

/** Observe the network outside the allocation writer. Recheck ownership and
 * reservations in its transaction before returning a held output to selection. */
export async function recoverHeldFunding(
  storage: StorageProvider,
  userId: number,
  basketId: number,
  write: StorageActiveWrite,
  requested?: Outpoint[],
  identity?: string
): Promise<boolean> {
  const candidates =
    requested == null
      ? await nextHeldFundingPage(storage, userId, basketId)
      : Object.values(await storage.findOutputsByOutpoints(userId, requested))
  const approved = await qualifyHeldFunding(storage, candidates, basketId, identity)
  if (!approved.length) return false
  return await write.transaction(async trx => {
    const current = await storage.findOutputsByOutpointsForUpdate(userId, approved, trx)
    let changed = false
    await runInSeries(Object.values(current), async output => {
      if (!eligibleForProofRecovery(output, basketId)) return
      await storage.updateOutput(output.outputId, { purpose: managedChangeOutputFields.purpose }, trx)
      changed = true
    })
    return changed
  })
}
