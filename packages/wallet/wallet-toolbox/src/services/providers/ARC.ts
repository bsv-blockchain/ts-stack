import {
  Beef,
  BEEF_V1,
  BEEF_V2,
  HexString,
  HttpClient,
  HttpClientResponse,
  HttpClientRequestOptions,
  Random
} from '@bsv/sdk'
import { toArray, toHex } from '@bsv/sdk/primitives/utils'
import { PostBeefResult, PostTxResultForTxid, PostTxResultForTxidError } from '../../sdk/WalletServices.interfaces'
import { doubleSha256BE } from '../../utility/utilityHelpers'
import { ReqHistoryNote } from '../../sdk/types'
import { WalletError } from '../../sdk/WalletError'
import {
  MAX_POST_BEEF_BYTES,
  normalizePostRawHex,
  normalizePostTxids,
  snapshotPostBeefRequest,
  validatePostBeefResultOrServiceError,
  validatePostTxResultOrServiceError
} from '../validatePostBeefResult'
import { normalizeArcProviderConfig, type ArcConfig } from './arcProviderConfig'
import {
  applyNetworkPostOutcome,
  applyNetworkPostResponse,
  isArcDoubleSpendTxStatus,
  isArcInvalidTxStatus
} from './arcadeStatus'
import { validateArcTxData } from './arcTxDataValidation'
import { normalizeTxid } from '../validateMerklePathResult'
import { WERR_INVALID_OPERATION } from '../../sdk/WERR_errors'

export { isArcDoubleSpendTxStatus, isArcInvalidTxStatus } from './arcadeStatus'
export type { ArcConfig } from './arcProviderConfig'

function defaultDeploymentId(): string {
  return `ts-sdk-${toHex(Random(16))}`
}

const arcAcceptedTxStatuses = new Set([
  'RECEIVED',
  'SENT_TO_NETWORK',
  'ANNOUNCED_TO_NETWORK',
  'ACCEPTED_BY_NETWORK',
  'SEEN_ON_NETWORK',
  'STORED',
  'MINED',
  'IMMUTABLE'
])

export function isArcAcceptedTxStatus(txStatus: string | undefined): boolean {
  return txStatus != null && arcAcceptedTxStatuses.has(txStatus)
}

export function isArcServiceErrorStatus(status: number | undefined, detail?: string): boolean {
  if (status == null) return true
  if (status === 408 || status === 429 || status === 476 || status >= 500) return true
  if (detail == null) return false
  const d = detail.toLowerCase()
  return (
    d.includes('maximum batch size') ||
    d.includes('too many requests') ||
    d.includes('rate limit') ||
    d.includes('timeout') ||
    d.includes('temporarily') ||
    d.includes('backpressure') ||
    d.includes('unavailable')
  )
}

/**
 * An API-key protected ARC answers 401 before it reads the transaction: arc.taal.com and
 * arc-test.taal.com answer "Authentication error: no authorization token provided" without a key
 * and "Authentication error: authorization key not found" for an unknown one. A 403 from a gateway
 * refusing a key is decided the same way. Neither says anything about the transaction.
 */
function isArcAuthStatus(status: number | undefined): boolean {
  return status === 401 || status === 403
}

interface ArcPostNoteContext {
  nn: () => { name: string; when: string }
  nne: () => {
    rawTx: HexString
    txids: string
    url: string
    name: string
    when: string
  }
}

/**
 * Represents an ARC transaction broadcaster.

 */
class ARC {
  readonly name: string
  readonly URL: string
  readonly apiKey: string | undefined
  readonly deploymentId: string
  readonly callbackUrl: string | undefined
  readonly callbackToken: string | undefined
  readonly headers: Record<string, string> | undefined
  private readonly httpClient: HttpClient
  private readonly requireNetworkAcceptance: boolean

  /**
   * Constructs an instance of the ARC broadcaster.
   *
   * @param {string} URL - The URL endpoint for the ARC API.
   * @param {ArcConfig} config - Configuration options for the ARC broadcaster.
   */
  constructor(URL: string, config?: ArcConfig, name?: string)
  /**
   * Constructs an instance of the ARC broadcaster.
   *
   * @param {string} URL - The URL endpoint for the ARC API.
   * @param {string} apiKey - The API key used for authorization with the ARC API.
   */
  constructor(URL: string, apiKey?: string, name?: string)

  constructor(URL: string, config?: string | ArcConfig, name?: string) {
    this.name = name ?? 'ARC'
    this.URL = URL
    const normalized = normalizeArcProviderConfig(config, defaultDeploymentId)
    this.apiKey = normalized.apiKey
    this.httpClient = normalized.httpClient
    this.requireNetworkAcceptance = normalized.requireNetworkAcceptance
    this.deploymentId = normalized.deploymentId
    this.callbackToken = normalized.callbackToken
    this.callbackUrl = normalized.callbackUrl
    this.headers = normalized.headers
  }

  /**
   * Constructs a dictionary of the default & supplied request headers.
   */
  private requestHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'XDeployment-ID': this.deploymentId
    }

    if (this.apiKey != null && this.apiKey !== '') {
      headers.Authorization = `Bearer ${this.apiKey}`
    }

    if (this.callbackUrl != null && this.callbackUrl !== '') {
      headers['X-CallbackUrl'] = this.callbackUrl
    }

    if (this.callbackToken != null && this.callbackToken !== '') {
      headers['X-CallbackToken'] = this.callbackToken
    }

    if (this.headers != null) {
      for (const [key, value] of Object.entries(this.headers)) {
        headers[key] = value
      }
    }

    return headers
  }

  private applySuccessfulPostRawTx(result: PostTxResultForTxid, data: ArcResponse, notes: ArcPostNoteContext): void {
    const { txid, extraInfo, txStatus, competingTxs } = data
    result.data = `${txStatus} ${extraInfo}`
    if (result.txid !== txid) result.data += ` txid altered from ${result.txid} to ${txid}`
    result.txid = txid
    const responseNote = {
      txid,
      extraInfo,
      txStatus,
      competingTxs: competingTxs?.join(',')
    }
    if (isArcDoubleSpendTxStatus(txStatus)) {
      result.status = 'error'
      result.doubleSpend = true
      result.competingTxs = competingTxs
      result.notes!.push({ ...notes.nne(), ...responseNote, what: 'postRawTxDoubleSpend' })
      return
    }
    result.notes!.push({ ...notes.nn(), ...responseNote, what: 'postRawTxSuccess' })
  }

  private applyFailedPostRawTx(
    result: PostTxResultForTxid,
    response: Exclude<HttpClientResponse<ArcResponse>, { ok: true }>,
    data: ArcResponse,
    notes: ArcPostNoteContext
  ): void {
    result.status = 'error'
    const responseNote = {
      txid: data.txid,
      extraInfo: data.extraInfo,
      txStatus: data.txStatus,
      competingTxs: data.competingTxs?.join(',')
    }
    const note: ReqHistoryNote = {
      ...notes.nn(),
      ...notes.nne(),
      ...responseNote,
      what: 'postRawTxError'
    }
    const errorData: PostTxResultForTxidError = {}
    result.data = errorData
    const responseStatus: unknown = response.status
    let numericStatus: number | undefined
    if (typeof responseStatus === 'number' || typeof responseStatus === 'string') {
      note.status = responseStatus
      errorData.status = responseStatus.toString()
      const parsed = Number(responseStatus)
      if (Number.isFinite(parsed)) numericStatus = parsed
    } else {
      note.status = typeof responseStatus
      errorData.status = 'ERR_UNKNOWN'
    }

    const responseData: unknown = response.data
    if (typeof responseData === 'string' && responseData !== '') {
      note.data = responseData.slice(0, 128)
    } else if (responseData != null && typeof responseData === 'object') {
      errorData.more = responseData
      if ('detail' in responseData && typeof responseData.detail === 'string') {
        errorData.detail = responseData.detail
        note.detail = responseData.detail
      }
    }
    // A refused key must be a service error so the wallet fails over or retries instead of
    // marking the transaction invalid, as Arcade does for the same answers.
    const authRefused = isArcAuthStatus(numericStatus)
    if (authRefused) {
      const reason =
        this.apiKey != null && this.apiKey !== '' ? 'ARC refused the configured API key' : 'ARC requires an API key'
      errorData.detail ??= reason
      note.detail ??= reason
    }
    result.serviceError =
      this.requireNetworkAcceptance || authRefused || isArcServiceErrorStatus(numericStatus, errorData.detail)
    result.notes!.push(note)
  }

  private applyPostRawTxResponse(
    result: PostTxResultForTxid,
    response: HttpClientResponse<ArcResponse>,
    notes: ArcPostNoteContext
  ): void {
    if (this.requireNetworkAcceptance && applyNetworkPostResponse(result, response, notes.nn())) return
    if (response.ok) {
      this.applySuccessfulPostRawTx(result, response.data, notes)
    } else {
      this.applyFailedPostRawTx(result, response, response.data as ArcResponse, notes)
    }
  }

  private applyPostRawTxCatch(result: PostTxResultForTxid, error_: unknown, notes: ArcPostNoteContext): void {
    const error = WalletError.fromUnknown(error_)
    result.status = 'error'
    result.serviceError = true
    result.data = `${error.code} ${error.message}`
    result.notes!.push({
      ...notes.nne(),
      what: 'postRawTxCatch',
      code: error.code,
      description: error.description
    })
  }

  /**
   * The ARC '/v1/tx' endpoint, as of 2025-02-17 supports all of the following hex string formats:
   *   1. Single serialized raw transaction.
   *   2. Single EF serialized raw transaction (untested).
   *   3. V1 serialized Beef (results returned reflect only the last transaction in the beef)
   *
   * The ARC '/v1/tx' endpoint, as of 2025-02-17 DOES NOT support the following hex string formats:
   *   1. V2 serialized Beef
   *
   * @param rawTx
   * @param txids
   * @returns
   */
  async postRawTx(rawTx: HexString, txids?: string[]): Promise<PostTxResultForTxid> {
    rawTx = normalizePostRawHex(rawTx, MAX_POST_BEEF_BYTES)
    let txid = toHex(doubleSha256BE(toArray(rawTx, 'hex')))
    if (txids == null) {
      txids = [txid]
    } else {
      txids = normalizePostTxids(txids)
      txid = txids.at(-1)!
    }

    const requestOptions: HttpClientRequestOptions = {
      method: 'POST',
      headers: this.requestHeaders(),
      data: { rawTx },
      signal: AbortSignal.timeout(1000 * 30) // 30 seconds timeout, error.code will be 'ABORT_ERR'
    }

    const r: PostTxResultForTxid = {
      txid,
      status: 'success',
      notes: []
    }

    const url = `${this.URL}/v1/tx`
    const notes: ArcPostNoteContext = {
      nn: () => ({ name: this.name, when: new Date().toISOString() }),
      nne: () => ({
        name: this.name,
        when: new Date().toISOString(),
        rawTx,
        txids: txids.join(','),
        url
      })
    }

    try {
      const response = await this.httpClient.request<ArcResponse>(url, requestOptions)
      this.applyPostRawTxResponse(r, response, notes)
    } catch (error_: unknown) {
      this.applyPostRawTxCatch(r, error_, notes)
    }

    return validatePostTxResultOrServiceError(r, txid, this.name)
  }

  /**
   * ARC does not natively support a postBeef end-point aware of multiple txids of interest in the Beef.
   *
   * It does process multiple new transactions, however, which allows results for all txids of interest
   * to be collected by the `/v1/tx/${txid}` endpoint.
   *
   * @param beef
   * @param txids
   * @returns
   */
  async postBeef(beef: Beef, txids: string[]): Promise<PostBeefResult> {
    const request = snapshotPostBeefRequest(beef, txids)
    beef = Beef.fromBinaryStrict(request.beefBytes)
    txids = request.txids
    const r: PostBeefResult = {
      name: this.name,
      status: 'success',
      txidResults: [],
      notes: []
    }

    const nn = () => ({ name: this.name, when: new Date().toISOString() })

    if (beef.version === BEEF_V2 && beef.txs.every(btx => !btx.isTxidOnly)) {
      beef.version = BEEF_V1
      r.notes!.push({ ...nn(), what: 'postBeefV2ToV1' })
    }

    const beefHex = beef.toHex()

    const prtr = await this.postRawTx(beefHex, txids)

    r.status = prtr.status
    r.txidResults = [prtr]

    // Since postRawTx only returns results for a single txid,
    // replicate the basic results any additional txids.
    // Status reads run one at a time, in txid order, exactly as a sequential loop would.
    await txids
      .filter(txid => prtr.txid !== txid)
      .reduce(async (previous, txid) => {
        await previous
        const tr = await this.postBeefExtraTxidResult(txid)
        r.txidResults.push(tr)
        if (r.status === 'success' && tr.status === 'error') r.status = 'error'
      }, Promise.resolve())

    return validatePostBeefResultOrServiceError(r, txids, this.name)
  }

  /**
   * For an extra txid in a Beef, go back to the service for confirmation of its status.
   * A failed status read (a refused key, an outage) is no verdict on the txid and is scored as a service error.
   */
  private async postBeefExtraTxidResult(txid: string): Promise<PostTxResultForTxid> {
    const nn = () => ({ name: this.name, when: new Date().toISOString() })
    const tr: PostTxResultForTxid = {
      txid,
      status: 'success',
      notes: []
    }
    let dr: ArcMinerGetTxData
    try {
      dr = await this.getTxData(txid)
    } catch (error_: unknown) {
      const e = WalletError.fromUnknown(error_)
      tr.status = 'error'
      tr.serviceError = true
      tr.notes!.push({ ...nn(), what: 'postBeefGetTxDataCatch', txid, code: e.code, description: e.description })
      return tr
    }
    if (dr.txid !== txid) {
      tr.status = 'error'
      tr.data = 'internal error'
      tr.notes!.push({
        ...nn(),
        what: 'postBeefGetTxDataInternal',
        txid,
        returnedTxid: dr.txid
      })
    } else if (this.requireNetworkAcceptance) {
      applyNetworkPostOutcome(tr, dr, nn())
    } else if (isArcAcceptedTxStatus(dr.txStatus)) {
      tr.data = dr.txStatus
      tr.notes!.push({
        ...nn(),
        what: 'postBeefGetTxDataSuccess',
        txid,
        txStatus: dr.txStatus
      })
    } else {
      tr.status = 'error'
      tr.data = dr
      tr.serviceError = !isArcInvalidTxStatus(dr.txStatus)
      if (isArcDoubleSpendTxStatus(dr.txStatus)) {
        tr.doubleSpend = true
        tr.competingTxs = dr.competingTxs ?? undefined
        tr.serviceError = undefined
      }
      tr.notes!.push({
        ...nn(),
        what: 'postBeefGetTxDataError',
        txid,
        txStatus: dr.txStatus
      })
    }
    return tr
  }

  /**
   * This seems to only work for recently submitted txids...but that's all we need to complete postBeef!
   * @param txid
   * @returns
   */
  async getTxData(txid: string): Promise<ArcMinerGetTxData> {
    const normalizedTxid = normalizeTxid(txid)
    const requestOptions: HttpClientRequestOptions = {
      method: 'GET',
      headers: this.requestHeaders(),
      signal: AbortSignal.timeout(1000 * 30)
    }

    const response = await this.httpClient.request<ArcMinerGetTxData>(
      `${this.URL}/v1/tx/${normalizedTxid}`,
      requestOptions
    )

    if (!response.ok || Number(response.status) !== 200) {
      throw new WERR_INVALID_OPERATION(`ARC transaction data response ${String(response.status)}`)
    }
    return validateArcTxData(response.data, normalizedTxid, Number(response.status))
  }
}

interface ArcResponse {
  txid: string
  extraInfo: string
  txStatus: string
  competingTxs?: string[]
}

export interface ArcMinerGetTxData {
  status: number // 200
  title: string // OK
  blockHash: string
  blockHeight: number
  competingTxs: null | string[]
  extraInfo: string
  merklePath: string
  timestamp: string // ISO Z
  txid: string
  txStatus: string // 'SEEN_IN_ORPHAN_MEMPOOL'
}

/** @internal Implementation used by the compatibility adapter. */
export { ARC as ARCBackend }
export {
  /** @deprecated Retained for explicitly configured legacy integrations. */
  ARC
}
