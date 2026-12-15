import type { PostTxResultForTxid } from '../../sdk/WalletServices.interfaces'
import type { ArcMinerGetTxData } from './ARC'
import { validateArcCompetitors, validateArcTxData } from './arcTxDataValidation'

export interface ArcadeLifecycleStatus {
  txid?: string
  txStatus: string
  status?: number
  extraInfo?: string
  competingTxs?: string[] | null
}

export interface ArcadeRejectionClassification {
  terminal: boolean
  inputConflict: boolean
  reqStatus: 'invalid' | 'doubleSpend'
  reason: string
}

export function isArcDoubleSpendTxStatus(txStatus: string | undefined): boolean {
  return txStatus === 'DOUBLE_SPEND_ATTEMPTED' || txStatus === 'SEEN_IN_ORPHAN_MEMPOOL'
}

export function isArcInvalidTxStatus(txStatus: string | undefined): boolean {
  return txStatus === 'INVALID' || txStatus === 'MALFORMED' || txStatus === 'REJECTED'
}

export function isNetworkAcceptance(txStatus: string): boolean {
  return (
    txStatus === 'ACCEPTED_BY_NETWORK' ||
    txStatus === 'SEEN_ON_NETWORK' ||
    txStatus === 'SEEN_MULTIPLE_NODES' ||
    txStatus === 'MINED' ||
    txStatus === 'IMMUTABLE'
  )
}

function pending(reason: string): ArcadeRejectionClassification {
  return { terminal: false, inputConflict: false, reqStatus: 'invalid', reason }
}

/** A retry worker can retain an older code when giving up without a network verdict.
 * Intake validation can overwrite a previously accepted row on a re-post.
 * Neither observation authorizes releasing inputs. Prose can only defer a verdict.
 */
export function classifyArcadeRejection(event: ArcadeLifecycleStatus): ArcadeRejectionClassification {
  if (isArcDoubleSpendTxStatus(event.txStatus)) {
    return {
      terminal: true,
      inputConflict: true,
      reqStatus: 'doubleSpend',
      reason: `Arcade reported ${event.txStatus}`
    }
  }
  if (!isArcInvalidTxStatus(event.txStatus)) return pending('Arcade supplied no rejection')
  const detail = event.extraInfo?.trim().toLowerCase() ?? ''
  if (
    detail.startsWith('no network verdict') ||
    event.status === 476 ||
    detail.startsWith('parent rejected') ||
    detail.includes('not final') ||
    detail.includes('non-final')
  ) {
    return pending('Arcade reported no final network verdict')
  }
  let competitors: string[] | null
  try {
    competitors = validateArcCompetitors(event.competingTxs, event.txid)
  } catch {
    return pending('Arcade supplied malformed competing transactions')
  }
  if (event.status === 466 || competitors?.length) {
    return {
      terminal: true,
      inputConflict: true,
      reqStatus: 'doubleSpend',
      reason: 'Arcade supplied structured conflict evidence'
    }
  }
  if (event.txStatus !== 'REJECTED' || event.status === 471) {
    return {
      terminal: true,
      inputConflict: false,
      reqStatus: 'invalid',
      reason: `Arcade reported terminal ${event.txStatus}`
    }
  }
  return pending('Arcade supplied no durable rejection evidence')
}

/** Score the submitted txid and every additional BEEF txid by the same network evidence. */
export function applyNetworkPostOutcome(
  result: PostTxResultForTxid,
  data: ArcMinerGetTxData,
  note: { name: string; when: string }
): void {
  const { txStatus, txid, competingTxs } = data
  const accepted = isNetworkAcceptance(txStatus) && data.status >= 200 && data.status < 300 && !competingTxs?.length
  result.data = txStatus
  result.status = accepted ? 'success' : 'error'
  if (!accepted) {
    const verdict = classifyArcadeRejection(data)
    if (verdict.inputConflict) {
      result.doubleSpend = true
      result.competingTxs = competingTxs ?? undefined
    } else {
      result.serviceError = !verdict.terminal
    }
  }
  result.notes!.push({ ...note, what: 'networkPostOutcome', txid, txStatus, status: data.status })
}

/** A 4xx can carry a transaction verdict. Unbound refusals stay service errors. */
export function applyNetworkPostResponse(
  result: PostTxResultForTxid,
  response: { ok: boolean; status: number | string; data?: unknown },
  note: { name: string; when: string }
): boolean {
  const status = Number(response.status)
  if (!response.ok && status !== 400 && !(status >= 460 && status <= 476)) return false
  const data = validateArcTxData(response.data, result.txid, status)
  if (!response.ok && !isArcInvalidTxStatus(data.txStatus) && !isArcDoubleSpendTxStatus(data.txStatus)) return false
  applyNetworkPostOutcome(result, data, note)
  return true
}
