import { Transaction, UnlockingScript } from '@bsv/sdk'

/**
 * Identifies a unique transaction output by its `txid` and index `vout`
 */
export interface OutPoint {
  /**
   * Transaction double sha256 hash as big endian hex string
   */
  txid: string
  /**
   * zero based output index within the transaction
   */
  vout: number
}

export type Chain = 'main' | 'test' | 'stn' | 'ttn' | 'tstn' | 'regtest' | 'mock'

/**
 * Initial status (attempts === 0):
 *
 * nosend: transaction was marked 'noSend'. It is complete and signed. It may be sent by an external party. Proof should be sought as if 'unmined'. No error if it remains unknown by network.
 *
 * unprocessed: indicates req is about to be posted to network by non-acceptDelayedBroadcast application code, after posting status is normally advanced to 'sending'
 *
 * unsent: rawTx has not yet been sent to the network for processing. req is queued for delayed processing.
 *
 * sending: At least one attempt to send rawTx to transaction processors has occured without confirmation of acceptance.
 *
 * unknown: rawTx status is unknown but is believed to have been previously sent to the network.
 *
 * Attempts > 0 status, processing:
 *
 * unknown: Last status update received did not recognize txid or wasn't understood.
 *
 * nonfinal: rawTx has an un-expired nLockTime and is eligible for continuous updating by new transactions with additional outputs and incrementing sequence numbers.
 *
 * unmined: Last attempt has txid waiting to be mined, possibly just sent without callback
 *
 * callback: Waiting for proof confirmation callback from transaction processor.
 *
 * unconfirmed: Potential proof has not been confirmed by chaintracks
 *
 * Terminal status:
 *
 * doubleSpend: Transaction spends same input as another transaction.
 *
 * invalid: rawTx is structuraly invalid or was rejected by the network. Will never be re-attempted or completed.
 *
 * completed: proven_txs record added, and notifications are complete.
 *
 * unfail: asigned to force review of a currently invalid ProvenTxReq.
 */
export type ProvenTxReqStatus =
  | 'sending'
  | 'unsent'
  | 'nosend'
  | 'unknown'
  | 'nonfinal'
  | 'unprocessed'
  | 'unmined'
  | 'callback'
  | 'unconfirmed'
  | 'completed'
  | 'invalid'
  | 'doubleSpend'
  | 'unfail'

export const ProvenTxReqTerminalStatus: ProvenTxReqStatus[] = ['completed', 'invalid', 'doubleSpend']

export const ProvenTxReqNonTerminalStatus: ProvenTxReqStatus[] = [
  'sending',
  'unsent',
  'nosend',
  'unknown',
  'nonfinal',
  'unprocessed',
  'unmined',
  'callback',
  'unconfirmed'
]

export type TransactionStatus =
  'completed' | 'failed' | 'unprocessed' | 'sending' | 'unproven' | 'unsigned' | 'nosend' | 'nonfinal' | 'unfail'

export interface Paged {
  limit: number
  offset?: number
}

export interface KeyPair {
  privateKey: string
  publicKey: string
}

export interface StorageIdentity {
  /**
   * The identity key (public key) assigned to this storage
   */
  storageIdentityKey: string
  /**
   * The human readable name assigned to this storage.
   */
  storageName: string
}

export interface EntityTimeStamp {
  created_at: Date
  updated_at: Date
}

export interface ScriptTemplateUnlock {
  sign: (tx: Transaction, inputIndex: number) => Promise<UnlockingScript>
  estimateLength: (tx: Transaction, inputIndex: number) => Promise<number>
}

export interface WalletBalance {
  total: number
  utxos: Array<{ satoshis: number; outpoint: string }>
}

export interface ReqHistoryNote {
  when?: string
  what: string
  [key: string]: boolean | string | number | undefined
}

/**
 * The transaction status that a client will receive when subscribing to transaction updates in the Monitor.
 */
export interface ProvenTransactionStatus {
  txid: string
  txIndex: number
  blockHeight: number
  blockHash: string
  merklePath: number[]
  merkleRoot: string
}

/**
 * Why the network terminally rejected a transaction.
 *
 * - `doubleSpend`: the rejection evidence shows that another transaction spent one or more of the same inputs.
 * - `missingInputs`: the network cannot find one or more inputs. The inputs are spent, or their parent
 *   transaction is unknown to the network. The evidence does not show which.
 * - `invalid`: the network rejected the transaction for another reason.
 * - `ancestorFailed`: an unconfirmed parent transaction failed, so this transaction cannot confirm.
 *
 * The reason comes from the recorded evidence. It can differ from the status of
 * the stored request: that status is `doubleSpend` for each input conflict, and
 * `invalid` after a double spend review that found no proof.
 */
export type TransactionDisputeReason = 'doubleSpend' | 'missingInputs' | 'invalid' | 'ancestorFailed'

/**
 * Where the wallet learned of the rejection.
 *
 * - `arcSSE`: a pushed status event from the broadcast service.
 * - `reconcile`: a status poll by the monitor.
 * - `storage`: the durable request state. This includes a transaction that failed because the wallet
 *   failed its parent, and a rejection with no record of the delivery path.
 */
export type TransactionDisputeSource = 'arcSSE' | 'reconcile' | 'storage'

/**
 * A terminal rejection of a transaction that the wallet sent or received.
 *
 * The Monitor `onTransactionDisputed` callback delivers it when the verdict arrives.
 * `Wallet.listTransactionDisputes` returns the same data from storage.
 *
 * A dispute describes a rejection by the network. A transaction that the wallet
 * itself declared invalid, for example for a proof that never arrived, is not one.
 *
 * A dispute without `final` is open. A later valid proof, or the double spend
 * review of the monitor, can restore the transaction. No callback withdraws a
 * dispute: the transaction leaves `Wallet.listTransactionDisputes` when the
 * review starts, and `onTransactionProven` fires for its txid if a proof
 * arrives. If the review finds no proof, `onTransactionDisputed` fires again
 * with the original rejection.
 *
 * A dispute over an input ends in one of two ways. A valid proof of the
 * transaction ends it in favour of the transaction. The final verdict ends it
 * against the transaction: the monitor found another transaction that spends
 * one of the same inputs, and that transaction is mined at least
 * `MonitorOptions.disputeFinalDepth` blocks deep (100 by default). The monitor
 * then reports the dispute once more with `final: true` and `winnerTxid`.
 *
 * That depth is practical finality, not proof. A valid proof of the wallet's
 * transaction still restores it after a final verdict, and `onTransactionProven`
 * fires for its txid.
 */
export interface TransactionDispute {
  txid: string
  reason: TransactionDisputeReason
  source: TransactionDisputeSource
  /** The ARC status code of the rejection, when the broadcast service supplied one. 466 is an input conflict. */
  statusCode?: number
  /**
   * The transactions that spend the same inputs, when the network named them.
   * An empty array does not mean that no competing transaction exists.
   */
  competingTxs: string[]
  /** The rejection detail from the network. Diagnostic text; do not parse it. */
  detail?: string
  /** For `ancestorFailed`: a failed transaction that this transaction spends directly. */
  ancestorTxid?: string
  /** ISO 8601 time at which the wallet recorded the verdict. */
  when?: string
  /**
   * True when the wallet declared the rejection final: `winnerTxid` spends an
   * input of this transaction and is mined at least `MonitorOptions.disputeFinalDepth`
   * blocks deep. Absent while the dispute is open.
   */
  final?: true
  /**
   * With `final`: the mined transaction that spends an input of this
   * transaction. The wallet checked its bytes and its proof. It is also in
   * `competingTxs`.
   */
  winnerTxid?: string
}

/**
 * `listOutputs` special operation basket name value.
 *
 * Returns wallet's current change balance in the `totalOutputs` result property.
 * The `outputs` result property will always be an empty array.
 */
export const specOpWalletBalance = '893b7646de0e1c9f741bd6e9169b76a8847ae34adef7bef1e6a285371206d2e8'

/**
 * `listOutputs` special operation basket name value.
 *
 * Lists only spendable wallet-managed BRC-29 change from the `default`
 * basket. Raw administrative `listOutputs({ basket: 'default' })` remains
 * intentionally unfiltered so legacy incompatible rows stay discoverable
 * for recovery instead of being hidden or silently mutated.
 */
export const specOpWalletManagedUtxos = '284570a6213a74ba861c38b1cf790e1e400d9cf9324454b76ea98860b6031c1a'

/**
 * `listOutputs` special operation basket name value.
 *
 * Returns currently spendable wallet change outputs conclusively confirmed spent.
 * The operation rejects if any candidate cannot be classified conclusively.
 *
 * Optional tag value 'release'. If present, atomically updates only confirmed-spent change outputs to not spendable after rechecking current ownership and allocation state.
 *
 * Optional tag value 'all'. If present, processes all spendable true outputs, independent of baskets, but basket must be defined.
 */
export const specOpInvalidChange = '5a76fd430a311f8bc0553859061710a4475c19fed46e2ff95969aa918e612e57'

/**
 * `listOutputs` special operation basket name value.
 *
 * Updates the wallet's automatic change management parameters.
 *
 * Tag at index 0 is the new desired number of spendable change outputs to maintain.
 *
 * Tag at index 1 is the new target for minimum satoshis when creating new change outputs.
 */
export const specOpSetWalletChangeParams = 'a4979d28ced8581e9c1c92f1001cc7cb3aabf8ea32e10888ad898f0a509a3929'

/**
 * `listOutputs` special operation basket name value.
 *
 * Lists outputs from every basket in the namespace given by tag 0 (a basket matches when its
 * name is that tag followed by a space and more), for permission modules that keep one basket
 * per asset, such as `p color`. Includes unspent outputs of signed transactions, including those
 * awaiting broadcast, and outputs reserved as an input of a pending (`unsigned`, `unprocessed`,
 * `nosend` or `sending`) action with `spendable` false. Spent outputs are excluded. Results are
 * ordered by txid and vout and are not paged.
 */
export const specOpBasketPrefixOutputs = 'b9184a72141e6a4d3d148c67a6d0ad92864a4d85290579ea5bef8bd62eb01b6f'

/**
 * @param basket Output basket name value.
 * @returns true iff the `basket` name is a reserved `listOutputs` special operation identifier.
 */
export function isListOutputsSpecOp(basket: string): boolean {
  return [
    specOpWalletBalance,
    specOpWalletManagedUtxos,
    specOpInvalidChange,
    specOpSetWalletChangeParams,
    specOpBasketPrefixOutputs
  ].includes(basket)
}

/**
 * `listActions` special operation label name value.
 *
 * Processes only actions currently with status 'nosend'
 *
 * Optional label value 'abort'. If present, runs abortAction on all the actions returned.
 */
export const specOpNoSendActions = 'ac6b20a3bb320adafecd637b25c84b792ad828d3aa510d05dc841481f664277d'

/**
 * `listActions` special operation label name value.
 *
 * Processes only actions currently with status 'failed'
 *
 * Optional label value 'unfail'. If present, sets status to 'unfail', which queues them for attempted recovery by the Monitor.
 */
export const specOpFailedActions = '97d4eb1e49215e3374cc2c1939a7c43a55e95c7427bf2d45ed63e3b4e0c88153'

/**
 * @param label Action / Transaction label name value.
 * @returns true iff the `label` name is a reserved `listActions` special operation identifier.
 */
export function isListActionsSpecOp(label: string): boolean {
  return [specOpNoSendActions, specOpFailedActions].includes(label)
}

/**
 * `createAction` special operation label name value.
 *
 * Causes WERR_REVIEW_ACTIONS throw with dummy properties.
 *
 */
export const specOpThrowReviewActions = 'a496e747fc3ad5fabdd4ae8f91184e71f87539bd3d962aa2548942faaaf0047a'

/**
 * @param label Action / Transaction label name value.
 * @returns true iff the `label` name is a reserved `createAction` special operation identifier.
 */
export function isCreateActionSpecOp(label: string): boolean {
  return [specOpThrowReviewActions].includes(label)
}
