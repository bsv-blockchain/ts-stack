import { withBrc38NativePackedWalletTransaction } from '../portable/Brc38NativePackedWalletNode'
import { hasBrc38NativePackedTextSchema } from '../portable/Brc38NativePackedTextSchemaNode'
import {
  prechargeBrc38NativePackedTextWalletRows,
  hydrateBrc38NativePackedTextWalletRows
} from '../portable/Brc38NativePackedTextWalletNode'
import type { Knex } from 'knex'
import { type ValidListActionsArgs } from '@bsv/sdk/wallet/validationHelpers'
import {
  Transaction as BsvTransaction,
  ActionStatus,
  ListActionsResult,
  WalletAction,
  WalletActionOutput,
  WalletActionInput
} from '@bsv/sdk'
import type { StorageKnex } from '../StorageKnex'
import { partitionActionLabels } from './ListActionsSpecOp'
import { AuthId } from '../../sdk/WalletStorage.interfaces'
import { TableTxLabel } from '../schema/tables/TableTxLabel'
import { TableTransaction } from '../schema/tables/TableTransaction'
import { verifyId, verifyOne } from '../../utility/utilityHelpers'
import { TableOutputX } from '../schema/tables/TableOutput'
import { asString } from '../../utility/utilityHelpers.noBuffer'
import { makeBrc114ActionTimeLabel, parseBrc114ActionTimeLabels } from '../../utility/brc114ActionTimeLabels'
import { applyBrc153ReferenceLabel, partitionBrc153ReferenceLabels } from '../../utility/brc153ReferenceLabels'
import { isOwnedNativeSqlite } from '../schema/ownedNativeSqliteRuntimeNode'

async function enrichActionLabels(
  storage: StorageKnex,
  tx: Partial<TableTransaction>,
  action: WalletAction,
  timeFilterRequested: boolean
): Promise<void> {
  action.labels = (await storage.getLabelsForTransactionId(tx.transactionId)).map(l => l.label)
  if (tx.reference != null && tx.reference !== '') {
    action.labels = applyBrc153ReferenceLabel(action.labels, tx.reference)
  }
  if (timeFilterRequested) {
    const ts = tx.created_at != null ? new Date(tx.created_at as any).getTime() : Number.NaN
    if (!Number.isNaN(ts)) {
      const timeLabel = makeBrc114ActionTimeLabel(ts)
      if (!action.labels.includes(timeLabel)) action.labels.push(timeLabel)
    }
  }
}

async function enrichActionOutputs(
  storage: StorageKnex,
  tx: Partial<TableTransaction>,
  action: WalletAction,
  includeOutputLockingScripts: boolean
): Promise<void> {
  const outputs: TableOutputX[] = await storage.findOutputs({
    partial: { transactionId: tx.transactionId },
    noScript: !includeOutputLockingScripts
  })
  action.outputs = []
  for (const o of outputs) {
    await storage.extendOutput(o, true, true)
    const wo: WalletActionOutput = {
      satoshis: o.satoshis || 0,
      spendable: !!o.spendable,
      tags: o.tags?.map(t => t.tag) || [],
      outputIndex: Number(o.vout),
      outputDescription: o.outputDescription || '',
      basket: o.basket?.name || ''
    }
    if (includeOutputLockingScripts) wo.lockingScript = asString(o.lockingScript || [])
    action.outputs.push(wo)
  }
}

async function enrichActionInputs(
  storage: StorageKnex,
  tx: Partial<TableTransaction>,
  action: WalletAction,
  includeSourceLockingScripts: boolean,
  includeUnlockingScripts: boolean
): Promise<void> {
  const inputs: TableOutputX[] = await storage.findOutputs({
    partial: { spentBy: tx.transactionId },
    noScript: !includeSourceLockingScripts
  })
  action.inputs = []
  if (inputs.length === 0) return
  const rawTx = await storage.getRawTxOfKnownValidTransaction(tx.txid)
  let bsvTx: BsvTransaction | undefined
  if (rawTx != null) bsvTx = BsvTransaction.fromBinary(rawTx)
  for (const o of inputs) {
    await storage.extendOutput(o, true, true)
    const input = bsvTx?.inputs.find(v => v.sourceTXID === o.txid && v.sourceOutputIndex === o.vout)
    const wo: WalletActionInput = {
      sourceOutpoint: `${o.txid}.${o.vout}`,
      sourceSatoshis: o.satoshis || 0,
      inputDescription: o.outputDescription || '',
      sequenceNumber: input?.sequence || 0
    }
    action.inputs.push(wo)
    if (includeSourceLockingScripts) wo.sourceLockingScript = asString(o.lockingScript || [])
    if (includeUnlockingScripts) wo.unlockingScript = input?.unlockingScript?.toHex()
  }
}

function storedLabelsCannotMatch(requireAll: boolean, storedLabelCount: number, requestedLabelCount: number): boolean {
  if (requireAll && storedLabelCount < requestedLabelCount) return true
  return !requireAll && storedLabelCount === 0 && requestedLabelCount > 0
}

export async function listActions(
  storage: StorageKnex,
  auth: AuthId,
  vargs: ValidListActionsArgs
): Promise<ListActionsResult> {
  const limit = vargs.limit
  const offset = vargs.offset
  const userId = verifyId(auth.userId)

  const k = storage.toDb()

  const r: ListActionsResult = {
    totalActions: 0,
    actions: []
  }

  const {
    from: actionTimeFrom,
    to: actionTimeTo,
    timeFilterRequested,
    remainingLabels: ordinaryLabelsPreSpecOp
  } = parseBrc114ActionTimeLabels(vargs.labels)

  const createdAtFrom = actionTimeFrom === undefined ? undefined : new Date(actionTimeFrom)
  const createdAtTo = actionTimeTo === undefined ? undefined : new Date(actionTimeTo)

  const { specOp, specOpLabels, labels: specOpRemainingLabels } = partitionActionLabels(ordinaryLabelsPreSpecOp)
  const referenceFilter = partitionBrc153ReferenceLabels(specOpRemainingLabels)
  // Two different reference labels cannot name one transaction.
  if (referenceFilter.conflict) return r
  const labels = referenceFilter.labels
  const actionReference = referenceFilter.reference

  let labelIds: number[] = []
  if (labels.length > 0) {
    const q = k<TableTxLabel>('tx_labels')
      .where({
        userId,
        isDeleted: false
      })
      .whereNotNull('txLabelId')
      .whereIn('label', labels)
      .select('txLabelId')
    const rows = await q
    labelIds = rows.map(r => r.txLabelId)
  }

  const isQueryModeAll = vargs.labelQueryMode === 'all'
  // Missing required labels cannot match, whether every label or any label is required.
  if (storedLabelsCannotMatch(isQueryModeAll, labelIds.length, labels.length)) return r

  const columns: string[] = [
    'created_at',
    'transactionId',
    'reference',
    'txid',
    'satoshis',
    'status',
    'isOutgoing',
    'description',
    'version',
    'lockTime'
  ]

  const stati: string[] =
    specOp?.setStatusFilter == null
      ? ['completed', 'unprocessed', 'sending', 'unproven', 'unsigned', 'nosend', 'nonfinal']
      : specOp.setStatusFilter()

  const noLabels = labelIds.length === 0

  const applyTimestampFilters = (q: any) => {
    if (!timeFilterRequested) return
    q.whereNotNull('created_at')
    if (createdAtFrom != null) q.where('created_at', '>=', storage.validateDateForWhere(createdAtFrom))
    if (createdAtTo != null) q.where('created_at', '<', storage.validateDateForWhere(createdAtTo))
  }

  const makeWithLabelsQueries = () => {
    // ?? quotes identifiers: Postgres lowercases unquoted names, so camelCase columns must be quoted.
    const cteq = k.raw(
      `
            SELECT ${columns.map(() => '??').join(',')},
                    (SELECT COUNT(*)
                    FROM tx_labels_map AS m
                    WHERE ?? = ??
                    AND ?? IN (${labelIds.map(() => '?').join(',')})
                    ) AS lc
            FROM transactions AS t
            WHERE ?? = ?
            ${actionReference == null ? '' : 'AND ?? = ?'}
            AND t.status in (${stati.map(() => '?').join(',')})
            `,
      [
        ...columns.map(c => 't.' + c),
        'm.transactionId',
        't.transactionId',
        'm.txLabelId',
        ...labelIds,
        't.userId',
        userId,
        ...(actionReference == null ? [] : ['t.reference', actionReference]),
        ...stati
      ]
    )

    const q = k.with('tlc', cteq)
    q.from('tlc')
    applyTimestampFilters(q)
    if (isQueryModeAll) q.where('lc', labelIds.length)
    else q.where('lc', '>', 0)
    const qcount = q.clone()
    q.select(columns)
    qcount.count('transactionId as total')
    return { q, qcount }
  }

  const makeWithoutLabelsQueries = () => {
    const q = k('transactions').where('userId', userId).whereIn('status', stati)
    if (actionReference != null) q.where('reference', actionReference)
    applyTimestampFilters(q)
    const qcount = q.clone().count('transactionId as total')
    // Native main rows contain internal packed markers. This metadata listing
    // selects its actual declared fields, as the labelled CTE already does;
    // binary enrichment uses the complete logical reader after this query.
    if (isOwnedNativeSqlite(k)) q.select(columns)
    return { q, qcount }
  }

  const { q, qcount } = noLabels ? makeWithoutLabelsQueries() : makeWithLabelsQueries()

  q.limit(limit).offset(offset).orderBy('transactionId', 'asc')

  const txs: Array<Partial<TableTransaction>> = await withBrc38NativePackedWalletTransaction(k, async (db, packed) => {
    const rows: Array<Partial<TableTransaction>> = await (db === k ? q : q.clone().transacting(db as Knex.Transaction))
    if (packed && (await hasBrc38NativePackedTextSchema(db as Knex.Transaction))) {
      await prechargeBrc38NativePackedTextWalletRows(db, 'transactions', rows)
      await hydrateBrc38NativePackedTextWalletRows(db, 'transactions', rows)
    }
    return rows
  })

  if (specOp?.postProcess != null) {
    await specOp.postProcess(storage, auth, vargs, specOpLabels, txs)
  }

  if (!limit) r.totalActions = txs.length
  else if (txs.length < limit) r.totalActions = (offset || 0) + txs.length
  else {
    const total = verifyOne(await qcount).total
    r.totalActions = Number(total)
  }

  for (const tx of txs) {
    r.actions.push({
      txid: tx.txid || '',
      satoshis: tx.satoshis || 0,
      status: tx.status! as ActionStatus,
      isOutgoing: !!tx.isOutgoing,
      description: tx.description || '',
      version: tx.version || 0,
      lockTime: tx.lockTime || 0
    })
  }

  if (vargs.includeLabels || vargs.includeInputs || vargs.includeOutputs) {
    await Promise.all(
      txs.map(async (tx, i) => {
        const action = r.actions[i]
        if (vargs.includeLabels) await enrichActionLabels(storage, tx, action, timeFilterRequested)
        if (vargs.includeOutputs) await enrichActionOutputs(storage, tx, action, !!vargs.includeOutputLockingScripts)
        if (vargs.includeInputs) {
          await enrichActionInputs(
            storage,
            tx,
            action,
            !!vargs.includeInputSourceLockingScripts,
            !!vargs.includeInputUnlockingScripts
          )
        }
      })
    )
  }
  return r
}
