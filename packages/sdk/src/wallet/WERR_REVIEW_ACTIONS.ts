import {
  AtomicBEEF,
  OutpointString,
  ReviewActionResult,
  SendWithResult,
  TXIDHexString
} from './Wallet.interfaces.js'

/**
 * When `createAction`, `signAction`, or `internalizeAction` finishes an undelayed broadcast
 * unsuccessfully, the results are returned by this exception so the caller reviews them.
 * An `internalizeAction` review identifies the submitted transaction and does not include `tx`
 * or `noSendChange`.
 */
export class WERR_REVIEW_ACTIONS extends Error {
  code: number
  isError: boolean = true

  /**
   * All parameters correspond to their comparable `createAction`, `signAction`, or
   * `internalizeAction` results, with the exception of `reviewActionResults`,
   * which contains more details, particularly for double spend results.
   * `internalizeAction` supplies `txid` only.
   */
  constructor(
    public reviewActionResults: ReviewActionResult[],
    public sendWithResults: SendWithResult[],
    public txid?: TXIDHexString,
    public tx?: AtomicBEEF,
    public noSendChange?: OutpointString[]
  ) {
    super('Undelayed createAction or signAction results require review.')
    this.code = 5
    this.name = this.constructor.name
  }
}

export default WERR_REVIEW_ACTIONS
